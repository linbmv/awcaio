// 消息总线：核心层与通信层的解耦桥梁
// 通信层 emit 事件，核心层监听处理

import { EventEmitter } from 'node:events'

export const BusEvents = {
  MESSAGE_RECEIVED: 'message:received',
  MESSAGE_EDITED: 'message:edited',
  MESSAGE_REVOKED: 'message:revoked',
  CONNECTION_CHANGED: 'connection:changed',
  CHECKIN_DETECTED: 'checkin:detected',
  SEND_MESSAGE: 'send:message',
}

class MessageBus extends EventEmitter {
  constructor() {
    super()
    this.setMaxListeners(30)
    this._adapter = null
  }

  registerAdapter(adapter) {
    this._adapter = adapter
  }

  getAdapter() {
    return this._adapter
  }

  async send(to, text, options = {}) {
    if (!this._adapter) {
      throw new Error('消息总线未注册通信适配器')
    }
    return this._adapter.sendMessage(to, text, options)
  }

  async getGroupMembers(groupId, options = {}) {
    if (!this._adapter) {
      throw new Error('消息总线未注册通信适配器')
    }
    return this._adapter.getGroupMembers(groupId, options)
  }

  async fetchMessages(jid, limit, sinceMessageId) {
    if (!this._adapter) {
      throw new Error('消息总线未注册通信适配器')
    }
    return this._adapter.fetchMessages(jid, limit, sinceMessageId)
  }

  isConnected() {
    return this._adapter?.isConnected() ?? false
  }

  getConnectionStatus() {
    return this._adapter?.getConnectionStatus() ?? { phase: 'no_adapter', connected: false }
  }
}

export const messageBus = new MessageBus()
