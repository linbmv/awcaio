import { BusEvents } from '../../messaging/message-bus.js'
import { buildStatistics } from './statistics-service.js'

export class StatisticsOrchestrator {
  constructor({ db, messageBus } = {}) {
    this.db = db
    this.messageBus = messageBus
    this.groupActivity = new Map()
  }

  start() {
    this.messageBus.on(BusEvents.MESSAGE_RECEIVED, (msgInfo) => {
      this.onMessage(msgInfo).catch(err => {
        console.error('统计编排器处理消息失败:', err)
      })
    })
    console.log('✅ 统计编排器已启动')
  }

  async onMessage(messageInfo) {
    if (!messageInfo?.isGroup) return
    this.updateGroupActivity(messageInfo.chatId)
  }

  updateGroupActivity(groupId) {
    const current = this.groupActivity.get(groupId) || { messageCount: 0, lastActivity: null }
    current.messageCount += 1
    current.lastActivity = new Date().toISOString()
    this.groupActivity.set(groupId, current)
  }

  async generateAndSendStatistic(groupId) {
    const users = await this.db.getUsers()
    const groupMembers = await this.db.getGroupMemberSnapshot(groupId)
    const stats = buildStatistics(users, {
      groupId,
      groupMembers: groupMembers?.members || [],
    })
    if (!stats?.message) return null
    await this.messageBus.send(groupId, stats.message, { mentions: stats.mentionedJids || [] })
    return stats
  }
}
