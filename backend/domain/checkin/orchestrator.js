import { BusEvents } from '../../messaging/message-bus.js'
import { buildUserLookupMap } from '../../../api/_lib/user-mapping.js'
import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js'
import {
  recomputeUserStateFromRecordChange,
  resolveOperationalDayWindow,
  shiftOperationalDate,
} from './recompute-service.js'
import { publishCheckinLiveSync } from './live-sync-service.js'

const { detectAndSave, hasKeyword } = await import('../../checkin-detector.js')

export class CheckinOrchestrator {
  constructor({ db, messageBus, linkReadingUser } = {}) {
    this.db = db
    this.messageBus = messageBus
    this.linkReadingUser = linkReadingUser
    this.dedupCache = new Map()
    this.dedupTTL = 6 * 60 * 60 * 1000
    // 主链路串行队列：MESSAGE_RECEIVED 与 MESSAGE_EDITED 共用同一条队列，
    // 兑现“编辑串到主链路之后”的承诺，避免与快速连编竞态
    this._editQueue = Promise.resolve()
    // 处理中（in-flight）Promise 表：按去重键登记，拦截同一 messageId 的重复投递
    //（Baileys 重连回放会重复派发同一消息），处理失败后仍可重试
    this._inFlight = new Map()
  }

  start() {
    this.messageBus.on(BusEvents.MESSAGE_RECEIVED, (msgInfo) => {
      this._editQueue = this._editQueue
        .then(() => this.processAutoCheckin(msgInfo))
        .catch(err => console.error('自动打卡处理失败:', err))
    })
    this.messageBus.on(BusEvents.MESSAGE_EDITED, (msgInfo) => {
      this._editQueue = this._editQueue
        .then(() => this.applyEditedCheckin(msgInfo))
        .catch(err => console.error('编辑打卡处理失败:', err))
    })
    this.messageBus.on(BusEvents.MESSAGE_REVOKED, (msgInfo) => {
      this._editQueue = this._editQueue
        .then(() => this.applyRevokedCheckin(msgInfo))
        .catch(err => console.error('撤回打卡处理失败:', err))
    })
    console.log('✅ 打卡编排器已启动')
  }

  buildKey(messageInfo = {}) {
    if (messageInfo.id) {
      return `${messageInfo.chatId || 'unknown'}:${messageInfo.id}`
    }
    const sender = messageInfo.from?.id || 'unknown'
    const snippet = String(messageInfo.message || '').slice(0, 32)
    return `${messageInfo.chatId || 'unknown'}:${sender}:${snippet}`
  }

  isDuplicate(key) {
    const now = Date.now()
    for (const [k, t] of this.dedupCache.entries()) {
      if (now - t > this.dedupTTL) this.dedupCache.delete(k)
    }
    return this.dedupCache.has(key)
  }

  markProcessed(key) {
    this.dedupCache.set(key, Date.now())
  }

  async processAutoCheckin(messageInfo) {
    const key = this.buildKey(messageInfo)
    if (this.isDuplicate(key)) return
    // 并发去重：同一去重键处理期间收到重复投递时，复用同一个处理 Promise，
    // 保证 applyAutoCheckin 只执行一次；不提前 markProcessed，失败仍可重试
    const inFlight = this._inFlight.get(key)
    if (inFlight) return inFlight
    const task = (async () => {
      const result = await this.applyAutoCheckin(messageInfo, '事件驱动')
      this.markProcessed(key)
      return result
    })().finally(() => {
      this._inFlight.delete(key)
    })
    this._inFlight.set(key, task)
    return task
  }

  async applyAutoCheckin(messageInfo, source = '事件驱动', skipEnabledCheck = false) {
    const config = await this.db.getAutoCheckinConfig()
    if (!skipEnabledCheck && (!config || !config.enabled)) {
      return { success: false, reason: 'disabled' }
    }

    const users = await this.db.getUsers()
    const userMap = buildUserLookupMap(users)

    const result = await detectAndSave(messageInfo, config || {}, this.db, userMap, {
      onAutoPromote: async (user) => {
        if (!user?.id || typeof this.linkReadingUser !== 'function') return
        await this.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null)
      }
    })

    appendAutoCheckinAuditLog({
      type: 'auto_checkin_message',
      phase: 'event_driven',
      groupId: messageInfo.chatId,
      messageId: messageInfo.id || null,
      senderId: messageInfo.from?.id || null,
      senderName: messageInfo.from?.name || null,
      rawText: messageInfo.message || null,
      userId: result?.user?.id || result?.results?.[0]?.userId || null,
      userName: result?.userName || result?.results?.[0]?.userName || null,
      result: result?.success ? 'processed' : 'ignored',
      reason: result?.reason || result?.results?.[0]?.reason || null,
      details: {
        saved: result?.saved || 0,
        skipped: result?.skipped || 0,
        userUpdated: Boolean(result?.userUpdated),
        results: result?.results || [],
      },
    }).catch(err => console.warn('写入自动统计诊断日志失败:', err.message))

    if (result?.success) {
      this.messageBus.emit(BusEvents.CHECKIN_DETECTED, {
        chatId: messageInfo.chatId,
        saved: result.saved || 0,
        skipped: result.skipped || 0,
        userName: result.userName || null,
        source,
      })
    }

    return result
  }

  // 处理消息编辑：以 messageId 为锚做“撤销旧的 + 重新应用”，
  // 保证重复编辑收敛到最新文本，且不叠加、不残留旧版本。
  async applyEditedCheckin(messageInfo) {
    const messageId = messageInfo?.id
    const chatId = messageInfo?.chatId || null
    if (!messageId) return { success: false, reason: 'missing_message_id' }

    const config = await this.db.getAutoCheckinConfig()
    if (!config || !config.enabled) return { success: false, reason: 'disabled' }

    const oldRecords = await this.db.getCheckinRecords({ messageId, chatId: chatId || undefined })

    // 业务日窗口：仅处理 yesterday+today 之内的记录，已结算历史不动统计
    const todayWindow = resolveOperationalDayWindow(Date.now(), config)
    const floorDate = todayWindow.businessDate
      ? shiftOperationalDate(todayWindow.businessDate, -1)
      : null
    const inWindow = (record) => {
      if (!floorDate) return true
      const recordDate = record?.date || null
      return recordDate ? recordDate >= floorDate : true
    }

    const outOfWindowOld = oldRecords.filter(record => !inWindow(record))
    const inWindowOld = oldRecords.filter(inWindow)
    const lockedOld = inWindowOld.filter(record => record.locked)
    const deletableOld = inWindowOld.filter(record => !record.locked)

    if (outOfWindowOld.length > 0) {
      this._appendEditAudit(messageInfo, {
        result: 'ignored',
        reason: 'edit_out_of_window',
        details: { skipped: outOfWindowOld.map(record => record.id) },
      })
    }
    if (lockedOld.length > 0) {
      this._appendEditAudit(messageInfo, {
        result: 'ignored',
        reason: 'edit_skipped_locked',
        details: { skipped: lockedOld.map(record => record.id) },
      })
    }

    const hasKw = hasKeyword(messageInfo.message, config)

    // 第一步：撤销可删的旧记录（删除 + 回滚用户状态）
    await this._revokeOldCheckinRecords({
      deletableOld,
      chatId,
      config,
      reason: hasKw ? 'edit_rebuilt' : 'edit_revoked',
    })

    // 第二步：重建。存在锁定/窗口外旧记录时不重建——这些是受保护的人工裁决或
    // 已结算历史，编辑不得绕过保护新增记录。失关键词同样不重建（即撤销）。
    const protectedOld = lockedOld.length > 0 || outOfWindowOld.length > 0
    const shouldRebuild = hasKw && !protectedOld
    let rebuildResult = null
    if (shouldRebuild) {
      // 以旧记录时间为锚避免业务日漂移；全新消息（无旧记录）用编辑事件时间
      const anchorTimestamp = oldRecords[0]?.timestamp ?? messageInfo.timestamp ?? Date.now()
      const messageObj = {
        id: messageId,
        chatId,
        from: { id: messageInfo.from?.id, name: messageInfo.from?.name },
        message: messageInfo.message,
        timestamp: anchorTimestamp,
      }
      const users = await this.db.getUsers()
      const userMap = buildUserLookupMap(users)
      rebuildResult = await detectAndSave(messageObj, config, this.db, userMap, {
        onAutoPromote: async (user) => {
          if (!user?.id || typeof this.linkReadingUser !== 'function') return
          await this.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null)
        },
      })
    }

    this._appendEditAudit(messageInfo, {
      result: 'processed',
      reason: shouldRebuild ? 'edit_rebuilt' : 'edit_revoked',
      userId: rebuildResult?.user?.id || rebuildResult?.results?.[0]?.userId || null,
      userName: rebuildResult?.userName || null,
      details: {
        revoked: deletableOld.map(record => record.id),
        rebuilt: shouldRebuild,
        saved: rebuildResult?.saved || 0,
      },
    })

    // 清理原始消息处理时写入的去重键，保持缓存一致
    if (chatId) this.dedupCache.delete(`${chatId}:${messageId}`)

    return { success: true, revoked: deletableOld.length, rebuilt: shouldRebuild }
  }

  // 处理消息撤回（delete for everyone）：以原 messageId 撤销未锁定记录并
  // 回滚用户状态，写 revoke 审计供 message-events 对账分类；锁定/窗口外
  // 记录受保护不动，审计仍落，gate 会以 recorded_partial/revoked 挡发送。
  async applyRevokedCheckin(messageInfo) {
    const messageId = messageInfo?.id
    const chatId = messageInfo?.chatId || null
    if (!messageId) return { success: false, reason: 'missing_message_id' }
    const config = await this.db.getAutoCheckinConfig()
    const oldRecords = await this.db.getCheckinRecords({ messageId, chatId: chatId || undefined })
    const todayWindow = resolveOperationalDayWindow(Date.now(), config || {})
    const floorDate = todayWindow.businessDate
      ? shiftOperationalDate(todayWindow.businessDate, -1)
      : null
    const deletableOld = oldRecords.filter(record =>
      !record.locked && (!floorDate || !record.date || record.date >= floorDate))
    await this._revokeOldCheckinRecords({
      deletableOld, chatId, config: config || {}, reason: 'message_revoked',
    })
    appendAutoCheckinAuditLog({
      type: 'auto_checkin_message',
      phase: 'revoke',
      groupId: chatId,
      messageId,
      senderId: messageInfo?.from?.id || null,
      senderName: messageInfo?.from?.name || null,
      rawText: null,
      userId: oldRecords[0]?.userId || null,
      userName: oldRecords[0]?.userName || null,
      result: 'processed',
      reason: 'message_revoked',
      details: {
        revoked: deletableOld.map(record => record.id),
        protected: oldRecords.filter(record => !deletableOld.includes(record)).map(record => record.id),
      },
    }).catch(err => console.warn('写入撤回打卡诊断日志失败:', err.message))
    if (chatId) this.dedupCache.delete(`${chatId}:${messageId}`)
    return { success: true, revoked: deletableOld.length }
  }

  // 删除旧打卡记录并按用户回滚状态；userId=null 的待审核记录仅删除并刷新前端
  async _revokeOldCheckinRecords({ deletableOld, chatId, config, reason }) {
    if (!Array.isArray(deletableOld) || deletableOld.length === 0) return

    const byUser = new Map()
    for (const record of deletableOld) {
      const key = record.userId || '__null__'
      if (!byUser.has(key)) byUser.set(key, [])
      byUser.get(key).push(record)
    }

    for (const [userKey, records] of byUser.entries()) {
      const deleteIds = new Set(records.map(record => record.id))

      if (userKey === '__null__') {
        for (const id of deleteIds) await this.db.deleteCheckinRecord(id)
        publishCheckinLiveSync({
          type: 'checkin_record_edited',
          scope: 'devotional_checkin',
          reason,
          groupId: chatId,
          groupIds: chatId ? [chatId] : [],
          source: 'whatsapp-edit',
        })
        continue
      }

      const userId = userKey
      const beforeRecords = await this.db.getCheckinRecords({ userId })
      for (const id of deleteIds) await this.db.deleteCheckinRecord(id)
      const afterRecords = beforeRecords.filter(record => !deleteIds.has(record.id))

      await recomputeUserStateFromRecordChange({
        db: this.db,
        userId,
        beforeRecords,
        afterRecords,
        affectedRecords: records,
        config,
        referenceTime: Date.now(),
      })

      publishCheckinLiveSync({
        type: 'checkin_record_edited',
        scope: 'devotional_checkin',
        reason,
        userId,
        userName: records[0]?.userName || null,
        groupId: chatId,
        groupIds: chatId ? [chatId] : [],
        businessDate: records[0]?.date || null,
        source: 'whatsapp-edit',
      })
    }
  }

  _appendEditAudit(messageInfo, { result, reason, userId = null, userName = null, details = {} }) {
    appendAutoCheckinAuditLog({
      type: 'auto_checkin_message',
      phase: 'edit',
      groupId: messageInfo?.chatId || null,
      messageId: messageInfo?.id || null,
      senderId: messageInfo?.from?.id || null,
      senderName: messageInfo?.from?.name || null,
      rawText: messageInfo?.message || null,
      userId,
      userName,
      result,
      reason,
      details,
    }).catch(err => console.warn('写入编辑打卡诊断日志失败:', err.message))
  }
}
