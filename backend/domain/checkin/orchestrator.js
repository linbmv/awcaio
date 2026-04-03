import { BusEvents } from '../../messaging/message-bus.js'
import { buildUserLookupMap } from '../../../api/_lib/user-mapping.js'

const { detectAndSave } = await import('../../checkin-detector.js')

export class CheckinOrchestrator {
  constructor({ db, messageBus, linkReadingUser } = {}) {
    this.db = db
    this.messageBus = messageBus
    this.linkReadingUser = linkReadingUser
    this.dedupCache = new Map()
    this.dedupTTL = 6 * 60 * 60 * 1000
  }

  start() {
    this.messageBus.on(BusEvents.MESSAGE_RECEIVED, (msgInfo) => {
      this.processAutoCheckin(msgInfo).catch(err => {
        console.error('自动打卡处理失败:', err)
      })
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
    await this.applyAutoCheckin(messageInfo, '事件驱动')
    this.markProcessed(key)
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
}
