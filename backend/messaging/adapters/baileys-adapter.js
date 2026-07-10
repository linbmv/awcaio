// Baileys 适配器：桥接现有 feature 分支的 WhatsApp 服务能力
// 不重写现有逻辑，仅将现有 service 暴露为统一适配器接口

import {
  getService,
  ensureConnected,
  disconnect,
  getConnectionStatus,
} from '../../services/whatsapp/connection-enhanced.js'

export class BaileysAdapter {
  constructor({ messageBus } = {}) {
    this.messageBus = messageBus
    this.platform = 'whatsapp'
  }

  async connect() {
    return ensureConnected(false, { reason: 'message-bus-adapter' })
  }

  async disconnect() {
    return disconnect({ reason: 'message-bus-adapter' })
  }

  async sendMessage(to, text, options = {}) {
    const service = await getService()
    // C4 修复：底层真实签名为 sendMessage(to, message, maxRetries, timeoutMs, mentionedJids)。
    // 此前误传对象 payload 到 message 位置、options 到 maxRetries 位置，导致重试逻辑收到对象、
    // 文本被 String() 成 "[object Object]"。此处解包为底层真实签名。
    const payload = typeof text === 'string' ? { text } : (text ?? {})
    const message = typeof payload.text === 'string' ? payload.text : String(payload.text ?? '')
    const mentionedJids = Array.isArray(options.mentions) ? options.mentions : []
    const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 3
    const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 60000
    return service.sendMessage(to, message, maxRetries, timeoutMs, mentionedJids)
  }

  async fetchMessages(jid, limit = 50, sinceMessageId = null) {
    const service = await ensureConnected(false, { reason: 'message-bus-fetch', ttlMs: 5 * 60 * 1000 })
    return service.fetchMessages(jid, limit, sinceMessageId)
  }

  async getGroupMembers(groupId, options = {}) {
    const service = await ensureConnected(false, { reason: 'message-bus-group-members', ttlMs: 5 * 60 * 1000 })
    return service.getGroupMembers(groupId, options)
  }

  isConnected() {
    const state = getConnectionStatus()
    return Boolean(state?.connected)
  }

  getConnectionStatus() {
    return getConnectionStatus()
  }
}
