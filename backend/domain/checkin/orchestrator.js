import { createHash } from 'crypto'
import { BusEvents } from '../../messaging/message-bus.js'
import { buildUserLookupMap } from '../../../api/_lib/user-mapping.js'
import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js'
import {
  recomputeUserStateFromRecordChange,
  resolveOperationalDayWindow,
  shiftOperationalDate,
} from './recompute-service.js'
import { publishCheckinLiveSync } from './live-sync-service.js'
import { appendMessageFailureEvidence } from '../../message-failure-evidence.js'

const { detectAndSave, hasKeyword, buildPendingReviewCandidate } = await import('../../checkin-detector.js')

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
        .catch(err => {
          console.error('编辑打卡处理失败:', err)
          // 保存成功、编排器失败（第十轮 R9-P1-2）：流水已
          // 更新而记录未撤销，落 gate 可见持久证据（同群
          // 同原业务日阻塞），不静默不一致；人工核对后
          // 删除证据行解除。
          try {
            appendMessageFailureEvidence({
              groupId: msgInfo?.chatId,
              timestamp: msgInfo?.raw?.originalTimestamp
                || msgInfo?.timestamp,
              markerId: msgInfo?.id,
              kind: 'edit_orchestrator_failed',
            })
          } catch { /* 证据文件不可写时保留日志告警 */ }
        })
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

    // 审计 await 落盘：零余额忽略决定须在处理返回前持久化，
    // gate 随后消费决定不重推断（B-P1-2）。审计失败且带零余额
    // 决定时不吞错（双模第三轮）：决定未持久化就返回成功会让
    // gate 无决定 fail-closed 或误判，抛错使上层可重试（零余额
    // 忽略无状态变更，重试安全）。rawTextHash 绑定文本版本，
    // 长文本 rawText 截断 1000 字仍可核对闭环。
    try {
    await appendAutoCheckinAuditLog({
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
      reason: result?.pendingReview?.[0]?.reason || result?.reason || result?.results?.[0]?.reason || null,
      details: {
        saved: result?.saved || 0,
        skipped: result?.skipped || 0,
        userUpdated: Boolean(result?.userUpdated),
        results: result?.results || [],
        // 未完整入账进待审：审计必须能关联到待审条目与卡点 reason
        reason: result?.pendingReview?.[0]?.reason || result?.reason
          || result?.results?.find(item => item?.reason)?.reason || null,
        pendingReviewIds: result?.pendingReviewIds || [],
        pendingReview: result?.pendingReview || [],
        pendingReviewPersisted: result?.pendingReviewPersisted !== false,
        ...(result?.pendingReviewError ? { pendingReviewError: result.pendingReviewError } : {}),
        ...(result?.idempotentIgnoredDecisions?.length
          ? { idempotentIgnoredDecisions: result.idempotentIgnoredDecisions } : {}),
        rawTextHash: createHash('sha256')
          .update(String(messageInfo.message || '')).digest('hex'),
      },
    })
    } catch (err) {
      if (result?.idempotentIgnoredDecisions?.length) throw err
      console.warn('写入自动统计诊断日志失败:', err.message)
    }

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
      // await 落盘（双模第四轮 B-P1-2）：不留未处理 rejection；
      // 无零余额决定时 _appendEditAudit 内部吞错只告警。
      await this._appendEditAudit(messageInfo, {
        result: 'ignored',
        reason: 'edit_out_of_window',
        details: { skipped: outOfWindowOld.map(record => record.id) },
      })
    }
    if (lockedOld.length > 0) {
      await this._appendEditAudit(messageInfo, {
        result: 'ignored',
        reason: 'edit_skipped_locked',
        details: { skipped: lockedOld.map(record => record.id) },
      })
    }

    const hasKw = hasKeyword(messageInfo.message, config)
    const protectedOld = lockedOld.length > 0 || outOfWindowOld.length > 0
    const shouldRebuild = hasKw && !protectedOld
    let rebuildResult = null
    let closedPending = { closedIds: [] }

    if (protectedOld) {
      // 受保护旧记录（锁定/窗口外）编辑不重建，但绝不静默丢弃：
      // 先按新文本重新入队待审（挡 gate），入队成功后才关旧待审；
      // 入队失败则保留旧待审，gate 继续被挡。旧待审与新条目同键时
      // append 返回既有 id，close 时排除该 id，不把刚保留的条目关掉。
      const anchorTimestamp = oldRecords[0]?.timestamp ?? messageInfo.timestamp ?? Date.now()
      const protectedRecord = lockedOld[0] || outOfWindowOld[0]
      const candidate = buildPendingReviewCandidate({
        id: messageId,
        chatId,
        from: { id: messageInfo.from?.id, name: messageInfo.from?.name },
        message: messageInfo.message,
        timestamp: anchorTimestamp,
      }, {
        line: messageInfo.message,
        reason: 'edit_protected_record',
        user: protectedRecord?.userId
          ? { id: protectedRecord.userId, name: protectedRecord.userName || null }
          : null,
        parsedUserName: protectedRecord?.parsedUserName || null,
        config,
        details: {
          protectedRecordIds: [...lockedOld, ...outOfWindowOld].map(record => record.id),
          locked: lockedOld.length > 0,
          outOfWindow: outOfWindowOld.length > 0,
        },
      })
      let queuedIds = []
      let queuePersisted = false
      if (typeof this.db.appendNoKeywordInbox === 'function') {
        const appendResult = await this.db.appendNoKeywordInbox([candidate])
          .catch(() => null)
        queuedIds = (appendResult?.results || [])
          .filter(item => item?.persisted && item.id).map(item => item.id)
        if (!queuedIds.length && appendResult?.success !== false && appendResult?.ids?.[0]) {
          queuedIds = [appendResult.ids[0]]
        }
        queuePersisted = queuedIds.length > 0
      }
      if (queuePersisted && typeof this.db.closePendingReviewInbox === 'function') {
        closedPending = await this.db.closePendingReviewInbox({
          groupId: chatId, messageId, closedBy: 'edit', excludeIds: queuedIds,
        }).catch(() => ({ closedIds: [] }))
      }
      rebuildResult = {
        success: true,
        saved: 0,
        reason: 'edit_protected_record',
        pendingReviewIds: queuedIds,
        pendingReview: queuedIds.map(id => ({
          id, type: 'pending_review', reason: 'edit_protected_record',
          userId: candidate.userId, rawText: candidate.rawText, persisted: true,
        })),
        pendingReviewPersisted: queuePersisted,
      }
      // 可删旧记录仍按编辑撤销（与受保护记录并存的部分入账情形）
      await this._revokeOldCheckinRecords({
        deletableOld,
        chatId,
        config,
        reason: 'edit_protected_record',
      })
    } else {
      // 以最新文本为准：旧待审条目先关闭（superseded），重建失败再按新文本入队，
      // 不得旧新两条待审并存、不得重复入账
      closedPending = typeof this.db.closePendingReviewInbox === 'function'
        ? await this.db.closePendingReviewInbox({ groupId: chatId, messageId, closedBy: 'edit' })
          .catch(() => ({ closedIds: [] }))
        : { closedIds: [] }

      // 第一步：撤销可删的旧记录（删除 + 回滚用户状态）
      await this._revokeOldCheckinRecords({
        deletableOld,
        chatId,
        config,
        reason: hasKw ? 'edit_rebuilt' : 'edit_revoked',
      })

      // 第二步：重建。失关键词不重建（即撤销），疑似汇报仍进待审。
      if (!hasKw) {
        const anchorTimestamp = oldRecords[0]?.timestamp ?? messageInfo.timestamp ?? Date.now()
        rebuildResult = await detectAndSave({
          id: messageId,
          chatId,
          from: { id: messageInfo.from?.id, name: messageInfo.from?.name },
          message: messageInfo.message,
          timestamp: anchorTimestamp,
        }, config, this.db, new Map()).catch(() => null)
      }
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
    }

    await this._appendEditAudit(messageInfo, {
      result: 'processed',
      reason: protectedOld ? 'edit_protected_record' : (shouldRebuild ? 'edit_rebuilt' : 'edit_revoked'),
      userId: rebuildResult?.user?.id || rebuildResult?.results?.[0]?.userId || null,
      userName: rebuildResult?.userName || null,
      details: {
        revoked: deletableOld.map(record => record.id),
        rebuilt: shouldRebuild,
        saved: rebuildResult?.saved || 0,
        // 逐行结果（含零余额忽略行 rowKey）随编辑审计落盘，
        // gate 决定与审计行逐行对应（第六轮 B-P1-2）。
        results: rebuildResult?.results || [],
        reason: rebuildResult?.reason || rebuildResult?.pendingReview?.[0]?.reason || null,
        closedPendingIds: closedPending.closedIds || [],
        pendingReviewIds: rebuildResult?.pendingReviewIds || [],
        pendingReview: rebuildResult?.pendingReview || [],
        pendingReviewPersisted: rebuildResult?.pendingReviewPersisted !== false,
        ...(rebuildResult?.idempotentIgnoredDecisions?.length
          ? { idempotentIgnoredDecisions: rebuildResult.idempotentIgnoredDecisions } : {}),
        rawTextHash: createHash('sha256')
          .update(String(messageInfo.message || '')).digest('hex'),
      },
    })

    // 清理原始消息处理时写入的去重键，保持缓存一致
    if (chatId) this.dedupCache.delete(`${chatId}:${messageId}`)

    return { success: true, revoked: deletableOld.length, rebuilt: shouldRebuild, closedPendingIds: closedPending.closedIds || [], pendingReviewIds: rebuildResult?.pendingReviewIds || [] }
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
    // 撤回以最新状态为准：旧待审条目关闭，不再挡 gate（撤回汇报本身由
    // message-events revoked 分类挡发送，见审计 details.revoked/protected）
    const closedPending = typeof this.db.closePendingReviewInbox === 'function'
      ? await this.db.closePendingReviewInbox({ groupId: chatId, messageId, closedBy: 'revoke' })
        .catch(() => ({ closedIds: [] }))
      : { closedIds: [] }
    // 撤回审计 await 落盘（第五轮 B-P1-2）：不留未处理
    // rejection，gate 随后读审计分类不竞态。
    await appendAutoCheckinAuditLog({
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
        closedPendingIds: closedPending.closedIds || [],
      },
    }).catch(err => console.warn('写入撤回打卡诊断日志失败:', err.message))
    if (chatId) this.dedupCache.delete(`${chatId}:${messageId}`)
    return { success: true, revoked: deletableOld.length, closedPendingIds: closedPending.closedIds || [] }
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
    return appendAutoCheckinAuditLog({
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
    }).catch(err => {
      // 带零余额决定的编辑审计失败不吞错（同 applyAutoCheckin）。
      if (details?.idempotentIgnoredDecisions?.length) throw err
      console.warn('写入编辑打卡诊断日志失败:', err.message)
    })
  }
}
