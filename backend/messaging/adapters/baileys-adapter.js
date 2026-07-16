// Baileys 适配器：桥接现有 feature 分支的 WhatsApp 服务能力
// 不重写现有逻辑，仅将现有 service 暴露为统一适配器接口

import {
  ensureConnectedWithLease,
  disconnect,
  getConnectionStatus,
} from '../../services/whatsapp/connection-enhanced.js'

export class BaileysAdapter {
  constructor({ messageBus } = {}) {
    this.messageBus = messageBus
    this.platform = 'whatsapp'
    this.connectionLease = null
    this.connectionLeasePromise = null
  }

  async connect() {
    if (this.connectionLease) {
      const { service } = this.connectionLease
      if (typeof service?.isConnected !== 'function' || service.isConnected()) return service

      // 外部 logout/disconnect 会清空连接层 lease；丢弃本实例的陈旧 handle 后重新申请。
      this.connectionLease.release()
      this.connectionLease = null
    }

    if (!this.connectionLeasePromise) {
      this.connectionLeasePromise = ensureConnectedWithLease(false, {
        reason: 'message-bus-adapter',
        ttlMs: 0,
      })
    }

    const pendingLease = this.connectionLeasePromise
    try {
      const lease = await pendingLease
      if (!this.connectionLease) {
        this.connectionLease = lease
      } else if (this.connectionLease !== lease) {
        lease.release()
      }
      return this.connectionLease.service
    } finally {
      if (this.connectionLeasePromise === pendingLease) {
        this.connectionLeasePromise = null
      }
    }
  }

  async disconnect() {
    if (this.connectionLeasePromise) {
      try {
        await this.connectionLeasePromise
      } catch {
        // connect 失败时没有可释放 handle，仍继续执行显式 disconnect。
      }
    }

    const lease = this.connectionLease
    this.connectionLease = null
    lease?.release()
    return disconnect({ reason: 'message-bus-adapter' })
  }

  async withOperationLease(reason, operation) {
    const lease = await ensureConnectedWithLease(false, { reason })
    try {
      return await operation(lease.service)
    } finally {
      lease.release()
    }
  }

  async sendMessage(to, text, options = {}) {
    // C4 修复：底层真实签名为 sendMessage(to, message, maxRetries, timeoutMs, mentionedJids)。
    // 此前误传对象 payload 到 message 位置、options 到 maxRetries 位置，导致重试逻辑收到对象、
    // 文本被 String() 成 "[object Object]"。此处解包为底层真实签名。
    const payload = typeof text === 'string' ? { text } : (text ?? {})
    const message = typeof payload.text === 'string' ? payload.text : String(payload.text ?? '')
    const mentionedJids = Array.isArray(options.mentions) ? options.mentions : []
    const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 3
    const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 60000
    return this.withOperationLease(
      'message-bus-send',
      service => service.sendMessage(to, message, maxRetries, timeoutMs, mentionedJids),
    )
  }

  async fetchMessages(jid, limit = 50, sinceMessageId = null) {
    return this.withOperationLease(
      'message-bus-fetch',
      service => service.fetchMessages(jid, limit, sinceMessageId),
    )
  }

  async getGroupMembers(groupId, options = {}) {
    return this.withOperationLease(
      'message-bus-group-members',
      service => service.getGroupMembers(groupId, options),
    )
  }

  isConnected() {
    const state = getConnectionStatus()
    return Boolean(state?.connected)
  }

  getConnectionStatus() {
    return getConnectionStatus()
  }
}
