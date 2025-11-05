/* eslint-disable no-undef */
// 扩展的WhatsApp Baileys服务 - 支持群组监控和@用户功能
import * as baileys from 'baileys';
import path from 'path';
import { promises as fs } from 'fs';

// 解构导入的函数
const {
  makeWASocket,
  Browsers,
  DisconnectReason,
  useMultiFileAuthState,
  makeInMemoryStore,
  jidNormalizedUser,
  proto,
  getContentType
} = baileys;

// 扩展的WhatsApp服务类
class EnhancedWhatsAppService {
  constructor() {
    this.sock = null;
    this.isReady = false;
    this.authState = null;
    this.saveCreds = null; // 保存凭据更新函数
    this.groupChats = new Map(); // 存储群组聊天信息
    this.userMentionCounts = new Map(); // 存储@用户统计
    this.userMapping = new Map(); // 存储读经用户与WhatsApp用户关联
    this.messageHistory = []; // 存储消息历史用于分析
    this.qrCode = null; // 存储二维码
  }

  // 初始化连接
  async connect() {
    console.log('正在连接到WhatsApp (增强版)...');

    const authDir = './whatsapp_auth';
    try {
      await fs.access(authDir);
    } catch {
      await fs.mkdir(authDir, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    this.authState = state;
    this.saveCreds = saveCreds;

    this.sock = makeWASocket({
      auth: state,
      browser: ['Chrome', '114.0.0.0', 'Windows'],
      // 修复 decodeFrame 问题的简化配置
      connectTimeoutMs: 120000,
      defaultQueryTimeoutMs: 120000,
      keepAliveIntervalMs: 10000,
      printQRInTerminal: false,
      emitOwnEvents: false,
      syncFullHistory: false
    });

    // 设置事件监听器
    this.setupEventListeners();

    console.log('WhatsApp增强版服务初始化完成');
  }

  // 设置事件监听器
  setupEventListeners() {
    this.sock.ev.process(async (events) => {
      // 连接更新
      if (events['connection.update']) {
        const { connection, lastDisconnect, qr } = events['connection.update'];

        // 如果有二维码，保存它
        if (qr) {
          this.qrCode = qr;
          console.log('二维码已获取，等待扫描...');
        }

        if (connection === 'open') {
          console.log('✅ 已成功连接到WhatsApp');
          this.isReady = true;
          this.qrCode = null; // 连接成功后清除二维码
          await this.loadGroupChats();
        } else if (connection === 'close') {
          console.log('❌ 与WhatsApp断开连接');
          this.isReady = false;
          const shouldReconnect = (lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut);
          if (shouldReconnect) {
            setTimeout(() => this.connect(), 5000);
          }
        }
      }

      // 凭据更新
      if (events['creds.update']) {
        await this.saveCreds();
      }

      // 消息接收
      if (events['messages.upsert']) {
        await this.handleIncomingMessage(events['messages.upsert']);
      }

      // 群组更新
      if (events['groups.update']) {
        await this.handleGroupUpdate(events['groups.update']);
      }

      // 群组元数据更新
      if (events['group-metadata.update']) {
        console.log('📊 群组元数据更新');
      }
    });
  }

  // 处理接收到的消息
  async handleIncomingMessage(messageUpsert) {
    for (const message of messageUpsert.messages) {
      if (message.fromMe || message.isStatus) continue;

      try {
        const chat = await this.sock.chatById(message.key.remoteJid);
        if (!chat) continue;

        // 获取发消息的用户信息
        const sender = await message.getContact();
        const senderInfo = {
          id: sender.id._serialized,
          name: sender.notify || sender.pushname || sender.wid.user,
          number: sender.wid.user
        };

        // 保存消息信息
        const messageInfo = {
          id: message.key.id,
          from: senderInfo,
          chatId: chat.id._serialized,
          chatName: chat.name || '私聊',
          isGroup: chat.isGroup,
          message: message.message?.conversation || message.message?.extendedTextMessage?.text || '',
          timestamp: new Date(),
          mentionedUsers: await this.extractMentions(message)
        };

        this.messageHistory.push(messageInfo);

        // 如果是群组消息，进行特殊处理
        if (chat.isGroup) {
          await this.processGroupMessage(messageInfo);
        }

      } catch (error) {
        console.error('处理消息时出错:', error);
      }
    }
  }

  // 提取@用户
  async extractMentions(message) {
    const mentions = [];
    try {
      if (message.message?.extendedTextMessage?.mentionedJid) {
        for (const jid of message.message.extendedTextMessage.mentionedJid) {
          const contact = await this.sock.chatById(jid);
          if (contact) {
            const contactInfo = await contact.getContact();
            mentions.push({
              jid,
              name: contactInfo.notify || contactInfo.pushname || contactInfo.wid.user,
              number: contactInfo.wid.user
            });
          }
        }
      }

      // 也检查文本中的@提及
      const text = message.message?.conversation || message.message?.extendedTextMessage?.text || '';
      const mentionRegex = /@([^\\s\\n\\r]+)/g;
      let match;
      while ((match = mentionRegex.exec(text)) !== null) {
        const username = match[1];
        mentions.push({
          type: 'text',
          username,
          originalText: match[0]
        });
      }

    } catch (error) {
      console.error('提取@用户时出错:', error);
    }

    return mentions;
  }

  // 处理群组消息
  async processGroupMessage(messageInfo) {
    const { chatId, mentionedUsers, from } = messageInfo;

    // 更新群组活跃度统计
    this.updateGroupActivity(chatId);

    // 更新@用户统计
    for (const mention of mentionedUsers) {
      this.updateMentionStats(from, mention, chatId);
    }

    // 检查是否包含统计触发关键词
    if (this.isStatisticTrigger(messageInfo.message)) {
      await this.generateAndSendStatistic(chatId, messageInfo.from);
    }
  }

  // 检查是否为统计触发消息
  isStatisticTrigger(message) {
    const triggers = ['@统计', '@读经', '@admin', '@管理', '@状态'];
    return triggers.some(trigger => message.includes(trigger));
  }

  // 生成并发送统计
  async generateAndSendStatistic(groupId, requester) {
    try {
      const statistic = await this.generateGroupStatistic(groupId);
      const formattedMessage = this.formatStatisticMessage(statistic);

      await this.sock.sendMessage(groupId, { text: formattedMessage });
      console.log('✅ 群组统计已发送');
    } catch (error) {
      console.error('发送统计失败:', error);
    }
  }

  // 生成群组统计
  async generateGroupStatistic(groupId) {
    const groupMessages = this.messageHistory.filter(msg => msg.chatId === groupId);
    const recentMessages = groupMessages.slice(-100); // 最近100条消息

    // 计算用户活跃度
    const userActivity = {};
    recentMessages.forEach(msg => {
      const userId = msg.from.id;
      if (!userActivity[userId]) {
        userActivity[userId] = {
          name: msg.from.name,
          messageCount: 0,
          mentionCount: 0
        };
      }
      userActivity[userId].messageCount++;
    });

    // 计算@用户统计
    const mentionStats = {};
    recentMessages.forEach(msg => {
      msg.mentionedUsers.forEach(mention => {
        const userKey = mention.username || mention.name || mention.number;
        if (!mentionStats[userKey]) {
          mentionStats[userKey] = {
            mentioned: 0,
            lastMentioned: msg.timestamp
          };
        }
        mentionStats[userKey].mentioned++;
      });
    });

    return {
      groupId,
      totalMessages: recentMessages.length,
      userActivity,
      mentionStats,
      generatedAt: new Date()
    };
  }

  // 格式化统计消息
  formatStatisticMessage(statistic) {
    let message = `📊 *群组统计分析*\n\n`;

    // 用户活跃度排行
    const topUsers = Object.entries(statistic.userActivity)
      .sort(([,a], [,b]) => b.messageCount - a.messageCount)
      .slice(0, 5);

    message += `🏆 *活跃用户TOP5:*\n`;
    topUsers.forEach(([,user], index) => {
      message += `${index + 1}. ${user.name} - ${user.messageCount}条消息\n`;
    });

    // @用户统计
    const topMentioned = Object.entries(statistic.mentionStats)
      .sort(([,a], [,b]) => b.mentioned - a.mentioned)
      .slice(0, 5);

    if (topMentioned.length > 0) {
      message += `\n🏷️ *@用户统计:*\n`;
      topMentioned.forEach(([user, stats]) => {
        message += `@${user} - 被@ ${stats.mentioned}次\n`;
      });
    }

    message += `\n📈 总消息数: ${statistic.totalMessages}`;
    message += `\n⏰ 生成时间: ${statistic.generatedAt.toLocaleString()}`;

    return message;
  }

  // 更新群组活跃度
  updateGroupActivity(groupId) {
    if (!this.groupChats.has(groupId)) {
      this.groupChats.set(groupId, {
        messageCount: 0,
        lastActivity: new Date()
      });
    }

    const groupInfo = this.groupChats.get(groupId);
    groupInfo.messageCount++;
    groupInfo.lastActivity = new Date();
  }

  // 更新@用户统计
  updateMentionStats(sender, mention, groupId) {
    const key = `${groupId}_${mention.username || mention.name}`;
    if (!this.userMentionCounts.has(key)) {
      this.userMentionCounts.set(key, {
        sender: sender.name,
        mentioned: mention.username || mention.name,
        groupId,
        count: 0,
        lastMentioned: new Date()
      });
    }

    const stats = this.userMentionCounts.get(key);
    stats.count++;
    stats.lastMentioned = new Date();
  }

  // 加载群组聊天
  async loadGroupChats() {
    try {
      const chats = await this.sock.groupFetchAllParticipating();
      console.log(`📚 加载了 ${chats.length} 个群组`);
    } catch (error) {
      console.error('加载群组失败:', error);
    }
  }

  // 获取所有群组
  async getAllGroups() {
    if (!this.isConnected()) return [];

    try {
      const chats = await this.sock.groupFetchAllParticipating();
      return Object.values(chats).map(group => ({
        id: group.id,
        name: group.subject,
        participantCount: group.participants.length,
        isActive: this.isGroupActive(group.id),
        lastActivity: this.getGroupLastActivity(group.id)
      }));
    } catch (error) {
      console.error('获取群组失败:', error);
      return [];
    }
  }

  // 检查群组是否活跃
  isGroupActive(groupId) {
    const groupInfo = this.groupChats.get(groupId);
    if (!groupInfo) return false;

    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return groupInfo.lastActivity > oneDayAgo;
  }

  // 获取群组最后活动时间
  getGroupLastActivity(groupId) {
    const groupInfo = this.groupChats.get(groupId);
    return groupInfo?.lastActivity || null;
  }

  // 关联读经用户
  linkReadingUser(readingUserId, whatsappContactId) {
    this.userMapping.set(readingUserId, {
      whatsappId: whatsappContactId,
      linkedAt: new Date()
    });
    console.log(`🔗 读经用户 ${readingUserId} 已关联到 WhatsApp ${whatsappContactId}`);
  }

  // 获取统计报告
  async getStatisticsReport() {
    const report = {
      totalGroups: this.groupChats.size,
      totalMessages: this.messageHistory.length,
      mentionStats: Object.fromEntries(this.userMentionCounts),
      userMapping: Object.fromEntries(this.userMapping),
      generatedAt: new Date()
    };

    return report;
  }

  // 检查连接状态
  isConnected() {
    return this.isReady && this.sock !== null;
  }

  // 处理群组更新
  async handleGroupUpdate(groups) {
    if (!groups || !Array.isArray(groups)) return;

    for (const group of groups) {
      const existingGroup = this.groupChats.get(group.id);
      if (existingGroup) {
        existingGroup.lastActivity = new Date();
        this.groupChats.set(group.id, existingGroup);
      }
    }
  }

  // 获取二维码
  getQRCode() {
    return this.qrCode;
  }

  // 发送消息
  async sendMessage(to, message) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    const formattedNumber = this.formatPhoneNumber(to);
    return await this.sock.sendMessage(formattedNumber, { text: message });
  }

  // 格式化电话号码
  formatPhoneNumber(phoneNumber) {
    const cleanNumber = phoneNumber.replace(/\\D/g, '');
    if (cleanNumber.startsWith('0')) {
      return cleanNumber.replace(/^0/, '86') + '@s.whatsapp.net';
    }
    return cleanNumber + '@s.whatsapp.net';
  }

  // 获取联系人列表
  async getContacts() {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    try {
      // 从群组中提取联系人信息
      const contacts = new Map();

      // 遍历所有群组，提取参与者信息
      for (const [groupId, groupData] of this.groupChats.entries()) {
        if (groupData.participants && Array.isArray(groupData.participants)) {
          for (const participant of groupData.participants) {
            const contactId = participant.id;
            if (!contacts.has(contactId)) {
              contacts.set(contactId, {
                jid: contactId,
                notify: participant.notify || participant.name || contactId.split('@')[0],
                pushname: participant.pushname || participant.notify || '',
                waid: contactId.split('@')[0]
              });
            }
          }
        }
      }

      return Array.from(contacts.values());
    } catch (error) {
      console.error('获取联系人失败:', error);
      throw error;
    }
  }
}

// 创建并导出全局实例（单例模式）
let instance = null;

function getWhatsAppService() {
  if (!instance) {
    instance = new EnhancedWhatsAppService();
  }
  return instance;
}

export default getWhatsAppService();
