// 通信适配器协议定义
// 所有通信平台适配器（Baileys/Telegram/etc）必须实现此接口

/**
 * @typedef {Object} MessagingAdapter
 * @property {string} platform - 平台标识（'whatsapp' | 'telegram' | ...）
 * @property {() => Promise<void>} connect - 建立连接
 * @property {(options?: object) => Promise<void>} disconnect - 断开连接
 * @property {(to: string, text: string|object, options?: object) => Promise<object>} sendMessage - 发送消息
 * @property {(jid: string, limit: number, sinceMessageId?: string) => Promise<Array>} fetchMessages - 拉取历史消息
 * @property {(groupId: string, options?: object) => Promise<Array|object>} getGroupMembers - 获取群组成员
 * @property {() => boolean} isConnected - 是否已连接
 * @property {() => object} getConnectionStatus - 连接状态详情
 */

// 此文件仅做接口文档用途，不导出具体实现
// 具体适配器见 adapters/ 目录
