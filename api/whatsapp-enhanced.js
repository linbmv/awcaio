/* eslint-disable no-undef */
// 扩展的WhatsApp Baileys服务 - 支持群组监控和@用户功能
import * as baileys from 'baileys';
import path from 'path';
import { promises as fs } from 'fs';

// 内存缓存限制配置
const MAX_HISTORY_MESSAGES = parseInt(process.env.MAX_HISTORY_MESSAGES ?? '5000', 10);
const MAX_MENTION_STATS_ENTRIES = parseInt(process.env.MAX_MENTION_STATS_ENTRIES ?? '5000', 10);

// 导入数据库模块
const isVercel = process.env.VERCEL_ENV || process.env.VERCEL || process.env.EDGE_CONFIG; // Vercel环境变量
let db;
if (isVercel) {
  // Vercel环境使用Edge Config
  const dbModule = await import('../backend/db.js');
  db = dbModule.db;
} else {
  // 本地开发环境使用本地数据库
  const localDbModule = await import('../backend/local-db.js');
  db = localDbModule.db;
}

// 导入统一打卡检测引擎
const { detectAndSave } = await import('../backend/checkin-detector.js');

// 解构导入的函数
const {
  makeWASocket,
  Browsers,
  DisconnectReason,
  useMultiFileAuthState,
  jidNormalizedUser,
  proto,
  getContentType
} = baileys;

// 尝试从baileys的默认导出中获取makeInMemoryStore
const makeInMemoryStore = baileys.default?.makeInMemoryStore || baileys.makeInMemoryStore;

// 扩展的WhatsApp服务类
class EnhancedWhatsAppService {
  constructor() {
    this.sock = null;
    this.store = null; // Baileys内存存储，用于管理消息历史
    this.isReady = false;
    this.authState = null;
    this.saveCreds = null; // 保存凭据更新函数
    this.authDir = './whatsapp_auth'; // 认证目录路径
    this.groupChats = new Map(); // 存储群组聊天信息
    this.userMentionCounts = new Map(); // 存储@用户统计
    this.userMapping = new Map(); // 存储读经用户ID与WhatsApp用户关联
    this.usernameToJidMap = new Map(); // 存储用户名到WhatsApp JID的映射
    this.jidToUserIdMap = new Map(); // 存储WhatsApp JID到用户ID的映射
    this.messageHistory = []; // 存储消息历史用于分析
    this.qrCode = null; // 存储二维码
    this.keepAliveInterval = null; // 保活定时器
    this.retryCount = 0; // 重连次数
    this.sendQueue = []; // 发送队列
    this.isProcessingQueue = false; // 队列处理标志
    this.readingReportParser = null; // 读经报告解析器
    // 添加频率限制相关属性
    this._loadingGroups = false; // 是否正在加载群组
    this._nextGroupLoadAllowed = 0; // 下次允许加载群组的时间
    this._connectionDisabled = false; // 是否禁用连接
    this._disableUntil = 0; // 禁用连接直到某时间
    this._connecting = false; // 连接中标志
    this.autoCheckinDedupCache = new Map(); // 自动打卡去重缓存
    this.autoCheckinDedupTTL = 6 * 60 * 60 * 1000; // 自动打卡去重TTL（6小时）
    this._incomingMessageQueue = Promise.resolve(); // 串行化 messages.upsert，避免并发导致的丢处理/竞态
    this._autoCheckinConfigCache = null;
    this._autoCheckinConfigCacheAt = 0;
    this._userMapCache = null;
    this._userMapCacheAt = 0;
  }

  // 初始化连接 - 添加连接禁用检查
  async connect() {
    // 防重入保护
    if (this._connecting) {
      console.log('⏳ 连接正在进行中，跳过重复调用');
      return;
    }

    if (this.isConnected()) {
      console.log('✅ 已连接，跳过');
      return;
    }

    // 检查是否被禁用连接
    const now = Date.now();
    if (this._connectionDisabled && now < this._disableUntil) {
      const remainingMinutes = Math.ceil((this._disableUntil - now) / 60000);
      console.log(`⏸️ WhatsApp连接已禁用，${remainingMinutes}分钟后自动重试`);
      return;
    } else if (this._connectionDisabled && now >= this._disableUntil) {
      console.log('🔄 连接禁用时间已过，重新启用连接');
      this._connectionDisabled = false;
      this.retryCount = 0;
    }

    this._connecting = true;
    console.log('正在连接到WhatsApp (增强版)...');

    try {
      // 从数据库加载用户关联信息
      await this.loadUserMappingsFromDatabase();

    const authDir = './whatsapp_auth';
    try {
      await fs.access(authDir);
    } catch {
      await fs.mkdir(authDir, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    this.authState = state;
    this.saveCreds = saveCreds;

    // 创建内存存储实例（如果函数存在）
    if (typeof makeInMemoryStore === 'function') {
      this.store = makeInMemoryStore({ logger: baileys.logger });
    } else {
      console.warn('⚠️ makeInMemoryStore 函数不可用，跳过store初始化');
      // 在Baileys v7中，可能需要直接从sock访问联系人数据
      this.store = null;
    }

    this.sock = makeWASocket({
      auth: state,
      browser: Browsers.baileys('Desktop'), // 使用Baileys推荐的桌面浏览器标识
      // 优化网络配置以确保稳定性
      connectTimeoutMs: 60000,           // 连接超时（1分钟）
      defaultQueryTimeoutMs: 60000,      // 默认查询超时（1分钟）
      keepAliveIntervalMs: 30000,        // 保活间隔（30秒）
      emitOwnEvents: false,              // 不发送自有事件
      syncFullHistory: true,             // 同步完整历史以获取联系人数据
      markOnlineOnConnect: false,        // 连接时不标记在线（避免被检测）
      // 优化网络性能
      retryRequestDelayMs: 250,          // 请求重试延迟
      maxMsgRetryCount: 4,               // 最大消息重试次数
      maxMsgRetryCountPreKeys: 4,        // 预密钥消息最大重试次数
      // 优化连接稳定性
      connectCooldownMs: 5000,           // 连接冷却时间
      shouldSyncHistoryMessage: (msg) => true, // 同步历史消息以获取联系人
      // 跳过预密钥验证以提高稳定性
      skipValidation: false,
      // XML解析错误处理
      patchMessageBeforeSending: (message) => {
        const deviceIdentity = message.deviceSentMessage?.deviceListMetadata;
        if (deviceIdentity && !deviceIdentity.identity) {
          deviceIdentity.identity = null; // 修复身份验证问题
        }
        return message;
      }
    });

    // 将store绑定到socket
    if (this.store) {
      this.store.bind(this.sock.ev);
      console.log('内存存储已绑定到socket');
    }

    // 设置事件监听器
    this.setupEventListeners();

    console.log('WhatsApp增强版服务初始化完成');
    } catch (error) {
      console.error('❌ WhatsApp连接失败:', error);
      throw error;
    } finally {
      this._connecting = false;
    }
  }

  // 设置事件监听器
  setupEventListeners() {
    this.sock.ev.process(async (events) => {
      try {

      // 连接更新
      if (events['connection.update']) {
        const { connection, lastDisconnect, qr } = events['connection.update'];

        // 如果有二维码，保存它
        if (qr) {
          this.qrCode = qr;
          console.log('二维码已获取，等待扫码...');
        }

        if (connection === 'open') {
          console.log('✅ 已成功连接到WhatsApp');
          this.isReady = true;
          this._connecting = false;
          this.qrCode = null; // 连接成功后清除二维码
          this.retryCount = 0; // 重置重连计数
          await this.loadGroupChats();
          // 保存联系人和群组信息到本地
          await this.saveContactsAndGroups();
          // 启动保活机制
          this.startKeepAlive();
        } else if (connection === 'close') {
          console.log('⚠️ 与WhatsApp断开连接');
          this.isReady = false;
          this._connecting = false;
          // 清除保活定时器
          this.stopKeepAlive();

          // 检查断开连接的具体原因
          const lastDisconnectError = lastDisconnect?.error;
          const statusCode = lastDisconnectError?.output?.statusCode;
          const errorMessage = lastDisconnectError?.message || lastDisconnectError?.toString?.() || 'Unknown error';

          // 特别处理xml-not-well-formed错误
          if (errorMessage.includes('xml-not-well-formed') || errorMessage.includes('Stream Errored')) {
            console.log('⚠️ 检测到XML解析错误，准备重连...');
          }

          const shouldReconnect = (statusCode !== DisconnectReason.loggedOut);
          if (shouldReconnect) {
            // 智能重连：指数退避策略，针对不同错误使用不同延迟
            const retryCount = this.retryCount || 0;
            let delay;

            // QR码超时错误，使用更长延迟
            if (errorMessage.includes('QR refs attempts ended')) {
              delay = Math.min(300000, 60000 * Math.pow(1.5, retryCount)); // 最长5分钟，起始60秒
            }
            // XML解析错误
            else if (errorMessage.includes('xml-not-well-formed') || errorMessage.includes('Stream Errored')) {
              delay = Math.min(60000, 10000 * Math.pow(1.5, retryCount)); // 最长60秒，起始10秒
            }
            // 其他错误
            else {
              delay = Math.min(30000, 5000 * Math.pow(1.5, retryCount)); // 最长30秒
            }

            // 限制最大重试次数，避免无限循环
            if (retryCount >= 10) {
              console.log('⚠️ 已达到最大重试次数，禁用连接30分钟以避免频率限制');
              this.retryCount = 0; // 重置计数
              this._connectionDisabled = true;
              this._disableUntil = Date.now() + 1800000; // 30分钟后重试
              // 添加自动重连调度
              setTimeout(() => {
                console.log('🔄 30分钟禁用期已过，尝试重新连接...');
                this.connect();
              }, 1800000);
              return;
            }

            console.log(`🔄 将在 ${delay/1000} 秒后重连... (重试次数: ${retryCount + 1}, 原因: ${errorMessage})`);
            this.retryCount = retryCount + 1;
            setTimeout(() => this.connect(), delay);
          } else {
            console.log('ℹ️ 账户已登出，需要重新扫描二维码');
            this.retryCount = 0; // 重置重连计数
            // 删除认证文件并重连以生成新的二维码
            const authDir = './whatsapp_auth';
            try {
              await fs.rm(authDir, { recursive: true, force: true });
              console.log('✅ 已清除旧的认证文件');
            } catch (error) {
              console.warn('清除认证文件失败:', error.message);
            }
            setTimeout(() => this.connect(), 2000);
          }
        }
      }

      // 凭据更新
      if (events['creds.update']) {
        await this.saveCreds();
      }

      // 联系人更新 - 获取所有联系人信息
      if (events['contacts.set']) {
        const contacts = events['contacts.set'];
        console.log(`📞 联系人数据已更新，共 ${contacts.length} 个联系人`);

        // 如果store存在，数据会自动存储在store中
        // 如果store不存在，我们仍然需要处理contacts数据
        if (!this.store && contacts && Array.isArray(contacts)) {
          console.log('📞 Store不可用，但收到联系人数据，尝试保存到内部变量');
          // 为兼容性考虑，保存联系人数据到内部变量
          if (!this.internalContacts) {
            this.internalContacts = new Map();
          }

          for (const contact of contacts) {
            if (contact && contact.id) {
              const id = contact.id._serialized || contact.id;
              this.internalContacts.set(id, contact);
            }
          }
        }

        // 联系人更新后保存到本地缓存
        await this.saveContactsAndGroups();
      }

      // 消息接收 - 使用队列串行化处理
      if (events['messages.upsert']) {
        this._incomingMessageQueue = this._incomingMessageQueue.then(async () => {
          try {
            await this.handleIncomingMessage(events['messages.upsert']);
          } catch (error) {
            console.error('处理消息时出错', error.message);
            // 如果是XML解析错误，记录并继续
            if (error.message?.includes('xml-not-well-formed')) {
              console.warn('忽略XML解析错误，继续处理其他消息');
            }
          }
        }).catch(err => console.error('消息队列处理失败:', err));
      }

      // 消息编辑 - messages.update 事件包含编辑后的消息
      if (events['messages.update']) {
        this._incomingMessageQueue = this._incomingMessageQueue.then(async () => {
          try {
            await this.handleMessageUpdate(events['messages.update']);
          } catch (error) {
            console.error('处理编辑消息时出错', error.message);
          }
        }).catch(err => console.error('编辑消息队列处理失败:', err));
      }

      // 群组更新
      if (events['groups.update']) {
        try {
          await this.handleGroupUpdate(events['groups.update']);
          // 群组更新后保存到本地缓存
          await this.saveContactsAndGroups();
        } catch (error) {
          console.error('处理群组更新时出错', error.message);
        }
      }

      // 群组元数据更新
      if (events['group-metadata.update']) {
        console.log('📊 群组元数据更新');
      }

      // 添加对messaging-history.set事件的监听，用于获取历史消息和联系人
      if (events['messaging-history.set']) {
        console.log('📋 消息历史已设置');
        // 检查是否有联系人数据
        const historyContacts = events['messaging-history.set'].contacts;
        if (historyContacts && Array.isArray(historyContacts)) {
          console.log(`📞 从消息历史获取了 ${historyContacts.length} 个联系人`);
          // 将联系人数据保存到内部存储
          if (!this.internalContacts) {
            this.internalContacts = new Map();
          }

          for (const contact of historyContacts) {
            if (contact && contact.id) {
              const id = contact.id._serialized || contact.id;
              this.internalContacts.set(id, contact);
            }
          }
        }
      }
      } catch (error) {
        console.error('❌ 事件处理失败:', error);
      }
    });
  }

  // 处理接收到的消息
  async handleIncomingMessage(messageUpsert) {
    for (const message of messageUpsert.messages) {
      if (message.fromMe || message.isStatus) continue;

      try {
        const jid = message.key.remoteJid;
        const isGroup = jid.endsWith('@g.us');
        const senderId = isGroup ? message.key.participant : jid;

        // 获取发消息的用户信息
        const senderInfo = {
          id: senderId,
          name: message.pushName || senderId.split('@')[0],
          number: senderId.split('@')[0]
        };

        // 解包装消息（处理 ephemeral、viewOnce、编辑消息等包装类型）
        const unwrapMessage = (msg, depth = 0) => {
          if (!msg || depth > 5) return msg;
          // 编辑消息：protocolMessage.editedMessage 本身即 IMessage
          if (msg.protocolMessage?.editedMessage) {
            return unwrapMessage(msg.protocolMessage.editedMessage, depth + 1);
          }
          return (
            msg.ephemeralMessage?.message ||
            msg.viewOnceMessage?.message ||
            msg.viewOnceMessageV2?.message ||
            msg.viewOnceMessageV2Extension?.message ||
            msg.documentWithCaptionMessage?.message ||
            msg.editedMessage?.message ||
            msg
          );
        };

        // UTF-8 安全转换
        const toUtf8String = (value) => {
          if (value == null) return '';
          if (typeof value === 'string') return value;
          if (Buffer.isBuffer(value)) return value.toString('utf8');
          if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
          return String(value);
        };

        // 检测 mojibake（UTF-8 被当作 latin1 解码的乱码）
        // 检测典型的 UTF-8 mojibake 序列（如 Ã¤ Ã© 等），避免误判正常重音字符
        const looksLikeMojibake = (s) =>
          /Ã[\x80-\xBF]|Â[\x80-\xBF]/.test(s);

        // 修复 UTF-8 编码问题
        const preferUtf8 = (value) => {
          const str = toUtf8String(value);
          if (!str || !looksLikeMojibake(str)) return str;
          // 修复"UTF-8 被当作 latin1 解码"导致的中文乱码
          try {
            const repaired = Buffer.from(str, 'latin1').toString('utf8');
            const hanCount = (x) => (x.match(/\p{Script=Han}/gu) || []).length;
            // 只有当修复后中文字符数量明显增加时才使用修复结果
            return hanCount(repaired) > hanCount(str) ? repaired : str;
          } catch {
            return str;
          }
        };

        // 解包装并提取文本消息
        const unwrappedMsg = unwrapMessage(message.message);
        const textContent =
          preferUtf8(unwrappedMsg?.conversation) ||
          preferUtf8(unwrappedMsg?.extendedTextMessage?.text) ||
          '';

        // 调试：输出原始消息结构（用于排查编码问题）
        if (process.env.DEBUG_MESSAGE_DECODE) {
          console.log('[DEBUG] 原始消息结构:', JSON.stringify(message.message, null, 2));
          if (textContent) {
            console.log('[DEBUG] 文本内容字节:', Buffer.from(textContent, 'utf8').toString('hex'));
          }
        }

        // 只处理文本消息
        if (!textContent) continue;

        // 提取结构化的 mentions 数据
        const mentionedUsers = await this.extractMentions(message);

        // 保存消息信息
        const messageInfo = {
          id: message.key.id,
          from: senderInfo,
          chatId: jid,
          chatName: isGroup ? '群组' : '私聊',
          isGroup: isGroup,
          message: textContent,
          timestamp: message.messageTimestamp ? parseInt(message.messageTimestamp) * 1000 : Date.now(),
          mentionedUsers
        };

        this.messageHistory.push(messageInfo);

        // 保留最近2天的消息（用于验证打卡记录）
        const twoDaysAgo = Date.now() - (2 * 24 * 60 * 60 * 1000);
        this.messageHistory = this.messageHistory.filter(msg => msg.timestamp >= twoDaysAgo);

        // 强制限制消息历史数量，防止内存无界增长
        if (this.messageHistory.length > MAX_HISTORY_MESSAGES) {
          this.messageHistory = this.messageHistory.slice(-MAX_HISTORY_MESSAGES);
        }

        // 保存到数据库
        try {
          await db.saveWhatsAppMessages([messageInfo]);
        } catch (dbError) {
          console.warn('保存消息到数据库失败:', dbError.message);
        }

        // 输出消息到日志
        console.log('📨 收到消息:');
        console.log(`  来自: ${senderInfo.name} (${senderId})`);
        console.log(`  ${isGroup ? '群组' : '私聊'}: ${jid}`);
        console.log(`  内容: ${messageInfo.message}`);
        if (messageInfo.mentionedUsers.length > 0) {
          const mentionPreview = messageInfo.mentionedUsers
            .map(m => m.username || m.name || m.number || m.jid)
            .join(', ');
          console.log(`  @提及: ${mentionPreview}`);
        }

        // 如果是群组消息，进行特殊处理
        if (isGroup) {
          await this.processGroupMessage(messageInfo);
        }

        // 实时处理自动打卡
        await this.processAutoCheckin(messageInfo);

      } catch (error) {
        console.error('处理消息时出错', error);
      }
    }
  }

  // 处理消息编辑事件
  async handleMessageUpdate(updates) {
    for (const update of updates) {
      try {
        const protocolMsg = update.update?.message?.protocolMessage;
        if (!protocolMsg?.editedMessage) continue;

        // 检查消息类型：3 = MESSAGE_EDIT，其他类型（如 MESSAGE_REVOKE）应忽略
        // 参考：Baileys WAProto.ProtocolMessage.Type
        if (protocolMsg.type !== undefined && protocolMsg.type !== 3) {
          console.log(`⏭️ 跳过非编辑类型的 protocolMessage (type=${protocolMsg.type})`);
          continue;
        }

        const key = update.key;
        if (key.fromMe) continue;

        const jid = key.remoteJid;
        const isGroup = jid?.endsWith('@g.us');
        const senderId = isGroup ? key.participant : jid;
        if (!senderId || !jid) continue;

        const editedMsg = protocolMsg.editedMessage;
        const textContent =
          editedMsg?.conversation ||
          editedMsg?.extendedTextMessage?.text ||
          '';

        if (!textContent) continue;

        const messageInfo = {
          id: key.id,
          from: { id: senderId, name: update.pushName || senderId.split('@')[0] },
          chatId: jid,
          chatName: isGroup ? '群组' : '私聊',
          isGroup,
          message: textContent,
          timestamp: Date.now(),
          mentionedUsers: []
        };

        console.log('✏️ 收到编辑消息:');
        console.log(`  来自: ${messageInfo.from.name} (${senderId})`);
        console.log(`  内容: ${textContent}`);

        await this.processAutoCheckin(messageInfo);
      } catch (error) {
        console.error('处理编辑消息时出错', error);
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
      console.error('提取@用户时出错', error);
    }

    return mentions;
  }

  // 处理读经报告
  async processGroupMessage(messageInfo) {
    const { chatId, mentionedUsers, from, message } = messageInfo;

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

    // 注意：打卡处理已由 processAutoCheckin() 统一处理
    // readingReportParser 已废弃，使用 checkin-detector 统一检测引擎
  }

  // 核心打卡分析与创建函数（可重用）
  async analyzeAndCreateCheckin(messageInfo, source = '实时', skipEnabledCheck = false) {
    return this.applyAutoCheckin(messageInfo, source, skipEnabledCheck);
  }

  // 自动打卡执行函数
  async applyAutoCheckin(messageInfo, source = '实时', skipEnabledCheck = false) {
    try {
      const config = await db.getAutoCheckinConfig();
      if (!skipEnabledCheck && source === '实时' && (!config || !config.enabled)) {
        console.log(`[调试] analyzeAndCreateCheckin - 自动打卡未启用，跳过实时分析`);
        return;
      }

      const { chatId, from, message, id: messageId, timestamp } = messageInfo;
      const senderId = from?.id;
      const processedTimestamp = typeof timestamp === 'number' ? timestamp : Number(timestamp) || Date.now();

      if (!senderId || !message) {
        console.warn(`[自动打卡分析 - ${source}] 消息缺少必要字段`);
        return;
      }

      // 构建消息对象
      const messageObj = {
        id: messageId,
        chatId: chatId,
        from: { id: senderId, name: from?.name },
        message: message,
        timestamp: processedTimestamp
      };

      // 构建用户映射（支持多种 JID 格式匹配）
      const users = await db.getUsers();
      const userMap = new Map();
      users.forEach(u => {
        // 主键：whatsapp_contact_id（可能是 @lid 或 @s.whatsapp.net 格式）
        if (u.whatsapp_contact_id) {
          userMap.set(u.whatsapp_contact_id, u);
        }
        // 备用键：whatsapp_phone 转换为 @s.whatsapp.net 格式
        if (u.whatsapp_phone) {
          const phoneJid = `${u.whatsapp_phone}@s.whatsapp.net`;
          if (!userMap.has(phoneJid)) {
            userMap.set(phoneJid, u);
          }
        }
      });

      // 使用统一检测引擎
      const result = await detectAndSave(messageObj, config || {}, db, userMap);

      if (result.success) {
        console.log(`✅[自动打卡分析 - ${source}] 成功处理 ${result.saved} 条打卡记录`);

        // 自动补充 whatsapp_phone：如果用户通过 @s.whatsapp.net 格式发送消息
        // 且该用户的 whatsapp_phone 为空，则自动保存电话号码
        if (result.user && senderId.includes('@s.whatsapp.net')) {
          const phone = senderId.split('@')[0];
          if (phone && !result.user.whatsapp_phone) {
            try {
              await db.updateUser(result.user.id, { whatsapp_phone: phone });
              console.log(`📱 自动补充用户 ${result.user.name} 的电话号码: ${phone}`);
            } catch (e) {
              console.warn('自动补充电话号码失败:', e.message);
            }
          }
        }
      } else {
        console.log(`[自动打卡分析 - ${source}] 未处理 ${result.reason}`);
      }

    } catch (error) {
      console.error(`❌[自动打卡分析 - ${source}] 处理失败:`, error);
    }
  }

  // 实时自动打卡处理
  async processAutoCheckin(messageInfo) {
    await this.applyAutoCheckin(messageInfo, '实时');
  }

  // 构建自动打卡去重缓存
  buildAutoCheckinKey(messageInfo) {
    if (messageInfo.id) {
      return `${messageInfo.chatId || 'unknown'}:${messageInfo.id}`;
    }
    const sender = messageInfo.from?.id || 'unknown';
    const snippet = (messageInfo.message || '').slice(0, 32);
    return `${messageInfo.chatId || 'unknown'}:${sender}:${snippet}`;
  }

  // 判断是否命中去重缓存
  isDuplicateAutoCheckin(key, timestamp) {
    const now = Date.now();
    this.purgeExpiredAutoCheckins(now);
    const cached = this.autoCheckinDedupCache.get(key);
    return Boolean(cached && now - cached < this.autoCheckinDedupTTL);
  }

  // 记录最新的自动打卡
  markAutoCheckinProcessed(key, timestamp) {
    const now = Date.now();
    this.purgeExpiredAutoCheckins(now);
    this.autoCheckinDedupCache.set(key, now);
  }

  // 清理过期的去重记录
  purgeExpiredAutoCheckins(now = Date.now()) {
    for (const [cacheKey, cacheTime] of this.autoCheckinDedupCache.entries()) {
      if (now - cacheTime > this.autoCheckinDedupTTL) {
        this.autoCheckinDedupCache.delete(cacheKey);
      }
    }
  }

  // 检查是否为统计触发消息
  isStatisticTrigger(message) {
    const triggers = ['@统计', '@读经', '@admin', '@管理', '@状态'];
    return triggers.some(trigger => message.includes(trigger));
  }

  // 批量补录打卡记录
  async processBatchCheckins(groupId, endTimestamp) {
    console.log(`[批量处理] 开始为群组 ${groupId} 进行打卡记录补录...`);
    try {
      // 1. 使用最近24小时作为时间范围（忽略lastReportTimestamp，避免时间窗口过小）
      const startTimestamp = Date.now() - 24 * 3600 * 1000; // 固定追溯24小时

      console.log(`[调试] 批量处理 - 时间范围: ${new Date(startTimestamp).toISOString()} 至 ${new Date(endTimestamp).toISOString()}`);
      console.log(`[调试] 批量处理 - 时间戳范围: ${startTimestamp} 至 ${endTimestamp}`);

      // 2. 从数据库获取此时间段内的所有消息
      const messages = await db.getWhatsAppMessages({
        chatId: groupId,
        fromTimestamp: startTimestamp,
        toTimestamp: endTimestamp
      });

      console.log(`[调试] 批量处理 - 查询到的消息数量: ${messages ? messages.length : 0}`);

      if (!messages || messages.length === 0) {
        console.log('[批量处理] 在指定时间范围内没有需要处理的消息');
        // 尝试不带时间限制查询，看看有多少消息
        const allMessages = await db.getWhatsAppMessages({ chatId: groupId });
        console.log(`[调试] 批量处理 - 该群组总消息数: ${allMessages.length}`);
        if (allMessages.length > 0) {
          console.log(`[调试] 批量处理 - 最新消息时间: ${new Date(allMessages[0].timestamp).toISOString()}`);
          console.log(`[调试] 批量处理 - 最旧消息时间: ${new Date(allMessages[allMessages.length-1].timestamp).toISOString()}`);
        }
        return;
      }

      console.log(`[批量处理] 找到 ${messages.length} 条消息进行分析..`);

      // 3. 遍历消息并进行分析（跳过启用检查，批量处理总是执行）
      for (const msg of messages) {
        await this.analyzeAndCreateCheckin(msg, '批量', true);
      }

      console.log(`[批量处理] 群组 ${groupId} 的打卡记录补录完成。`);

    } catch (error) {
      console.error('❌[批量处理] 执行过程中发生错误', error);
    }
  }

  // 构建带@提及的用户名列表（仅对群内成员进行@）
  buildNamesAndMentionsForUsers(users, groupId) {
    const names = [];
    const mentioned = new Set();

    // 群成员JID集合，用于过滤只能@群成员
    const group = this.groupChats?.get(groupId);
    const participantJids = new Set(
      (group?.participants || []).map(p => p.id)
    );

    for (const u of users) {
      let jid = null;
      const mapping = this.userMapping?.get(u.id);

      // 优先使用 @lid 格式
      if (mapping?.whatsappId) {
        jid = this.normalizeJid(mapping.whatsappId);
      } else if (u.whatsapp_contact_id) {
        jid = this.normalizeJid(u.whatsapp_contact_id);
      } else if (u.name && this.usernameToJidMap?.has(u.name)) {
        jid = this.normalizeJid(this.usernameToJidMap.get(u.name));
      }

      // 如果 @lid 不在群成员中，尝试使用电话号码格式
      if (jid && !participantJids.has(jid) && mapping?.phone) {
        const phoneJid = `${mapping.phone}@s.whatsapp.net`;
        if (participantJids.has(phoneJid)) {
          jid = phoneJid;
        }
      }

      // 仅当是群成员时才进行真实@mention
      if (jid && participantJids.has(jid)) {
        names.push(`@${jid.split('@')[0]}`);
        mentioned.add(jid);
      } else {
        names.push(u.name);
      }
    }

    return {
      text: names.join(', ') || '暂无',
      mentionedJids: Array.from(mentioned)
    };
  }

  // 验证并清理打卡记录
  async validateAndCleanupCheckins(groupId) {
    try {
      console.log(`🔍 开始验证和清理打卡记录 (群组: ${groupId})`);

      // 1. 获取最近2天的打卡记录
      const recentCheckins = await db.getRecentCheckins(2);
      console.log(`📊 找到最近2天的打卡记录: ${recentCheckins.length} 条`);

      if (recentCheckins.length === 0) {
        return { validated: 0, deleted: 0, deduplicated: 0 };
      }

      // 2. 验证消息是否仍存在
      let deletedCount = 0;
      for (const checkin of recentCheckins) {
        // 跳过审核记录（source='audit-fix'）
        if (checkin.source === 'audit-fix') {
          continue;
        }

        if (!checkin.messageId) {
          continue; // 跳过没有 messageId 的记录（可能是手动打卡）
        }

        // 检查消息是否在 messageHistory 中
        const messageExists = this.messageHistory.some(msg => msg.id === checkin.messageId);

        if (!messageExists) {
          console.log(`🚫 消息已撤回/删除，删除打卡记录 用户 ${checkin.userName}, 日期 ${checkin.date}, messageId: ${checkin.messageId}`);
          await db.deleteCheckinRecord(checkin.id);
          deletedCount++;
        }
      }

      // 3. 去重：同一用户同一天只保留最早的记录
      const userDateMap = new Map();
      for (const checkin of recentCheckins) {
        const key = `${checkin.userId}-${checkin.date}`;
        if (!userDateMap.has(key)) {
          userDateMap.set(key, []);
        }
        userDateMap.get(key).push(checkin);
      }

      let deduplicatedCount = 0;
      for (const [key, records] of userDateMap.entries()) {
        if (records.length > 1) {
          const [userId, date] = key.split('-');
          const result = await db.deduplicateCheckins(parseInt(userId), date);
          if (result.success) {
            deduplicatedCount += result.deletedCount;
          }
        }
      }

      console.log(`✅ 验证和清理完成 删除 ${deletedCount} 条撤回消息的记录, 去重 ${deduplicatedCount} 条重复记录`);

      return {
        validated: recentCheckins.length,
        deleted: deletedCount,
        deduplicated: deduplicatedCount
      };
    } catch (error) {
      console.error('验证和清理打卡记录失败', error);
      return { validated: 0, deleted: 0, deduplicated: 0 };
    }
  }

  // 生成并发送统计
  async generateAndSendStatistic(groupId, requester) {
    console.log('📊 调用 generateAndSendStatistic 方法（批量分析并发送统计）');
    try {
      // 0. 验证并清理打卡记录（在批量补录之前）
      await this.validateAndCleanupCheckins(groupId);

      // 1. 核心流程: 执行批量补录
      await this.processBatchCheckins(groupId, Date.now());

      // 2. 更新批量处理状态（记录本次分析时间）
      await db.updateBatchProcessState({
        lastReportMessageId: null,
        lastReportTimestamp: Date.now()
      });
      console.log('[批量处理] 已更新处理状态锚点，准备发送统计消息');

      // 3. 生成统计文案并构建mentions
      const statistic = await this.generateGroupStatistic(groupId);
      if (!statistic || !statistic.totalMessages) {
        console.warn(`📊 群组 ${groupId} 暂无统计数据，发送提示消息`);
        await this.sendMessage(groupId, '📊 暂无统计数据，请稍后再试');
        return;
      }

      const { message, mentionedJids } = this.formatStatisticMessageWithMentions(statistic);
      await this.sendMessage(groupId, message, 3, 60000, mentionedJids);
      console.log(`✅ 已向 ${groupId} 发送带提及的统计报告(请求人 ${requester || '未知'})`);

    } catch (error) {
      console.error('批量分析失败:', error);
      throw error;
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
          id: userId, // 保存用户JID用于mentions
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

    // 用户活跃度排序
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
    message += `\n⏱️ 生成时间: ${statistic.generatedAt.toLocaleString()}`;

    return message;
  }

  // 格式化统计消息并收集提及的用户JID
  formatStatisticMessageWithMentions(statistic) {
    let message = `📊 *群组统计分析*\n\n`;
    const mentionedJids = new Set();

    // 用户活跃度排序- 使用回退机制
    const topUsers = Object.entries(statistic.userActivity)
      .sort(([,a], [,b]) => b.messageCount - a.messageCount)
      .slice(0, 5);

    const topUserRecords = topUsers.map(([userId, user]) => ({
      id: this.jidToUserIdMap.get(userId) || userId,
      name: user.name || userId.split('@')[0],
      whatsapp_contact_id: userId
    }));
    const topUserMentions = this.buildNamesAndMentionsForUsers(topUserRecords, statistic.groupId);
    topUserMentions.mentionedJids.forEach(jid => mentionedJids.add(jid));

    message += `🏆 *活跃用户TOP5:*\n`;
    topUsers.forEach(([userId, user], index) => {
      const jid = this.normalizeJid(userId);
      if (jid) {
        mentionedJids.add(jid);
        message += `${index + 1}. @${jid.split('@')[0]} - ${user.messageCount}条消息\n`;
      } else {
        message += `${index + 1}. ${user.name} - ${user.messageCount}条消息\n`;
      }
    });

    // @用户统计 - 使用回退机制
    const topMentioned = Object.entries(statistic.mentionStats)
      .sort(([,a], [,b]) => b.mentioned - a.mentioned)
      .slice(0, 5);

    if (topMentioned.length > 0) {
      const mentionUsers = topMentioned.map(([user]) => {
        const contact = this.findContactByUsername(user);
        return {
          id: contact?.contact?.id || user,
          name: user,
          whatsapp_contact_id: contact?.jid || user
        };
      });
      const mentionFallback = this.buildNamesAndMentionsForUsers(mentionUsers, statistic.groupId);
      mentionFallback.mentionedJids.forEach(jid => mentionedJids.add(jid));

      message += `\n🏷️ *@用户统计:*\n`;
      topMentioned.forEach(([user, stats]) => {
        const matchingContact = this.findContactByUsername(user);
        if (matchingContact) {
          mentionedJids.add(matchingContact.jid);
          message += `@${user} - 被@ ${stats.mentioned}次\n`;
        } else {
          message += `@${user} - 被@ ${stats.mentioned}次\n`;
        }
      });
    }

    message += `\n📈 总消息数: ${statistic.totalMessages}`;
    message += `\n⏱️ 生成时间: ${statistic.generatedAt.toLocaleString()}`;

    return { message, mentionedJids: Array.from(mentionedJids) };
  }

  // 根据用户名查找联系人JID
  findContactByUsername(username) {
    // 首先尝试通过用户名到JID的映射查找（优先使用已关联的用户）
    // 这是基于数据库中保存的关联关系，应该优先使用
    if (this.usernameToJidMap && this.usernameToJidMap.has(username)) {
      const jid = this.usernameToJidMap.get(username);
      return { jid, contact: { name: username, id: jid } };
    }

    // 如果在用户名映射中没找到，再检查其他联系人
    if (!this.internalContacts && (!this.store || !this.store.contacts)) {
      return null;
    }

    // 首先在内部联系人中查找
    if (this.internalContacts) {
      for (const [jid, contact] of this.internalContacts.entries()) {
        if (contact.notify === username || contact.name === username || contact.pushName === username) {
          return { jid, contact };
        }
      }
    }

    // 如果在内部联系人中没找到，尝试在store中查找
    if (this.store && this.store.contacts) {
      for (const [jid, contact] of Object.entries(this.store.contacts)) {
        if (contact.notify === username || contact.name === username || contact.pushName === username) {
          return { jid, contact };
        }
      }
    }

    // 如果仍没找到，尝试从群组成员中查找
    for (const [groupId, groupData] of this.groupChats.entries()) {
      if (groupData.participants && Array.isArray(groupData.participants)) {
        for (const participant of groupData.participants) {
          if (participant.notify === username || participant.name === username || participant.pushname === username) {
            return { jid: participant.id, contact: participant };
          }
        }
      }
    }

    return null;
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

    // 限制提及统计条目数量，防止内存无界增长
    if (this.userMentionCounts.size > MAX_MENTION_STATS_ENTRIES) {
      // 删除最旧的条目（Map 保持插入顺序）
      const oldestKey = this.userMentionCounts.keys().next().value;
      this.userMentionCounts.delete(oldestKey);
    }
  }

  // 加载群组聊天 - 添加频率限制保护
  async loadGroupChats() {
    // 检查是否正在加载或距离上次加载时间太短
    const now = Date.now();
    if (this._loadingGroups) {
      console.log('ℹ️ 群组正在加载中，跳过重复请求');
      return;
    }
    // 检查是否在频率限制冷却期内
    if (this._nextGroupLoadAllowed && now < this._nextGroupLoadAllowed) {
      const remainingSeconds = Math.ceil((this._nextGroupLoadAllowed - now) / 1000);
      console.log(`⌛ 频率限制冷却中，${remainingSeconds}秒后可重试`);
      return;
    }

    this._loadingGroups = true;
    try {
      console.log('📥 开始加载群组聊天..');
      const chats = await this.sock.groupFetchAllParticipating();
      console.log(`📚 加载了${Object.keys(chats).length} 个群组`);

      // 将群组数据存储到this.groupChats中，以便getContacts方法可以使用
      for (const [groupId, groupData] of Object.entries(chats)) {
        this.groupChats.set(groupId, {
          id: groupData.id,
          name: groupData.subject,
          participants: groupData.participants,
          participantCount: groupData.participants?.length || 0,
          isActive: this.isGroupActive(groupData.id),
          lastActivity: this.getGroupLastActivity(groupData.id)
        });
      }
      // 成功后设置1分钟冷却
      this._nextGroupLoadAllowed = now + 60000;
    } catch (error) {
      if (error.data === 429) {
        console.warn('⚠️ WhatsApp API频率限制，将1分钟后重试');
        // 遇到429错误，设置1分钟冷却
        this._nextGroupLoadAllowed = now + 300000;
      } else {
        console.error('加载群组失败:', error);
      }
    } finally {
      this._loadingGroups = false;
    }
  }

  // 获取所有群组- 添加频率限制保护
  async getAllGroups() {
    if (!this.isConnected()) return [];

    // 检查频率限制
    const now = Date.now();
    if (this._loadingGroups) {
      // 群组正在加载中，返回缓存数据
      return Array.from(this.groupChats.values());
    }
    // 检查是否在频率限制冷却期内
    if (this._nextGroupLoadAllowed && now < this._nextGroupLoadAllowed) {
      const remainingSeconds = Math.ceil((this._nextGroupLoadAllowed - now) / 1000);
      // 频率限制冷却中，使用缓存数据
      return Array.from(this.groupChats.values());
    }

    try {
      this._loadingGroups = true;
      console.log('📥 获取群组列表...');
      const chats = await this.sock.groupFetchAllParticipating();
      const groups = Object.values(chats).map(group => ({
        id: group.id,
        name: group.subject,
        participantCount: group.participants.length,
        isActive: this.isGroupActive(group.id),
        lastActivity: this.getGroupLastActivity(group.id)
      }));

      // 更新缓存
      this.groupChats.clear();
      for (const group of groups) {
        this.groupChats.set(group.id, group);
      }
      // 成功后设置1分钟冷却
      this._nextGroupLoadAllowed = now + 60000;

      return groups;
    } catch (error) {
      if (error.data === 429) {
        console.warn('⚠️ WhatsApp API频率限制，使用缓存数据');
        // 遇到429错误，设置1分钟冷却
        this._nextGroupLoadAllowed = now + 300000;
        return Array.from(this.groupChats.values());
      } else {
        console.error('获取群组失败:', error);
        return Array.from(this.groupChats.values());
      }
    } finally {
      this._loadingGroups = false;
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

  // 从数据库加载用户关联信息
  async loadUserMappingsFromDatabase() {
    try {
      console.log('🔄 从数据库加载用户关联信息...');
      const allUsers = await db.getUsers();

      // 清空当前的内存映射
      this.userMapping.clear();
      this.usernameToJidMap.clear(); // 清空用户名到JID的映射
      this.jidToUserIdMap.clear(); // 清空JID到用户ID的映射

      // 只加载有whatsapp_contact_id的用户
      const mappedUsers = allUsers.filter(user => user.whatsapp_contact_id);

      for (const user of mappedUsers) {
        const rawJid = user.whatsapp_contact_id;
        // 规范化JID
        const jid = this.normalizeJid(rawJid);
        if (!jid) {
          console.warn(`⚠️ 用户 ${user.id} 的 whatsapp_contact_id 无效: ${rawJid}`);
          continue;
        }

        // 提取并规范化电话号码
        const phone = this.normalizePhoneForMapping(
          user.whatsapp_phone ||
          (!jid.includes('@lid') ? jid.split('@')[0] : null)
        );

        this.userMapping.set(user.id, {
          whatsappId: jid,
          phone: phone,
          linkedAt: new Date()
        });

        // 同时建立用户名到JID的映射，用于mentions功能
        if (user.name) {
          this.usernameToJidMap.set(user.name, jid);
        }

        // 建立JID到用户ID的反向映射，用于读经报告识别
        // 同时存储原始JID和规范化后的JID
        this.jidToUserIdMap.set(jid, user.id);
        if (rawJid !== jid) {
          this.jidToUserIdMap.set(rawJid, user.id);
        }

        // 如果有电话号码，也建立电话号码格式的映射
        if (phone) {
          const phoneJid = `${phone}@s.whatsapp.net`;
          this.jidToUserIdMap.set(phoneJid, user.id);
        }

        // 已加载用户关联
      }

      console.log(`📊 总共加载了${mappedUsers.length} 个用户关联`);
    } catch (error) {
      console.error('❌ 从数据库加载用户关联信息失败:', error);
    }
  }

  // 关联读经用户
  async linkReadingUser(readingUserId, whatsappContactId, phoneOverride = null) {
    // 从数据库获取用户信息以获取用户名
    const user = await db.getUserById(readingUserId);

    // 规范化JID
    const jid = this.normalizeJid(whatsappContactId);
    if (!jid) {
      console.error(`❌ 无效的 whatsappContactId: ${whatsappContactId}`);
      return;
    }

    // 提取或推导电话号码
    const derivedPhone = this.normalizePhoneForMapping(
      phoneOverride ||
      user?.whatsapp_phone ||
      (!jid.includes('@lid') ? jid.split('@')[0] : null)
    );

    this.userMapping.set(readingUserId, {
      whatsappId: jid,
      phone: derivedPhone,
      linkedAt: new Date()
    });

    // 如果获取到用户信息，同时更新用户名到JID的映射
    if (user && user.name) {
      this.usernameToJidMap.set(user.name, jid);
    }

    // **立即更新JID到用户ID的反向映射**
    this.jidToUserIdMap.set(jid, readingUserId);
    if (derivedPhone) {
      const phoneJid = `${derivedPhone}@s.whatsapp.net`;
      this.jidToUserIdMap.set(phoneJid, readingUserId);
    }

    console.log(`🔗 读经用户 ${readingUserId} 已关联到 WhatsApp ${jid}${derivedPhone ? ` (phone: ${derivedPhone})` : ''}`);
  }

  // 规范化电话号码用于映射
  normalizePhoneForMapping(input) {
    if (!input) return null;
    const digits = String(input).replace(/\D/g, '');
    return digits || null;
  }

  // 取消关联读经用户
  unlinkReadingUser(readingUserId) {
    // 从用户映射中获取当前的WhatsApp ID，以便从用户名映射中移除
    const mapping = this.userMapping.get(readingUserId);
    if (mapping) {
      // 需要从数据库获取用户信息以获取用户名
      // 由于这是同步方法，我们无法异步获取用户信息
      // 因此我们暂时只移除ID映射，用户名映射的清理可能需要其他机制
      this.userMapping.delete(readingUserId);
    }

    console.log(`.unlink 读经用户 ${readingUserId} 的WhatsApp关联已取消`);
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
    // 主要检查isReady 标志和socket 是否存在
    // ws.readyState 检查在新版本中可能不稳定
    return this.isReady && this.sock !== null;
  }

  // 检查连接健康状态
  async isConnectionHealthy() {
    // 仅检查连接状态，不实际发送ping（避免兼容性问题）
    return this.isConnected();
  }

  // 启动保活机制
  startKeepAlive() {
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
    }
    if (this.cacheRefreshInterval) {
      clearInterval(this.cacheRefreshInterval);
    }

    // 每30秒检查一次连接状态（保活机制）
    this.keepAliveInterval = setInterval(async () => {
      if (this.isConnected()) {
        try {
          // 重置重连计数
          this.retryCount = 0;
        } catch (error) {
          console.warn('保活检查失败', error.message);
        }
      }
    }, 30000);

    // 每5分钟自动保存联系人和群组到本地缓存
    this.cacheRefreshInterval = setInterval(async () => {
      if (this.isConnected()) {
        try {
          // 自动刷新本地缓存
          await this.saveContactsAndGroups();
        } catch (error) {
          console.warn('自动刷新缓存失败:', error.message);
        }
      }
    }, 5 * 60 * 1000); // 5分钟

    // 保活机制已启动
  }

  // 停止保活机制
  stopKeepAlive() {
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
      this.keepAliveInterval = null;
      // 保活机制已停止
    }
    if (this.cacheRefreshInterval) {
      clearInterval(this.cacheRefreshInterval);
      this.cacheRefreshInterval = null;
      // 缓存自动刷新已停止
    }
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

  // 重置连接（删除认证文件并重新连接）
  async resetConnection() {
    try {
      console.log('正在重置WhatsApp连接...');

      // 停止当前连接
      this.stopKeepAlive();
      this.isReady = false;

      // 删除认证文件
      const authDir = './whatsapp_auth';
      try {
        await fs.rm(authDir, { recursive: true, force: true });
        console.log('✅ 认证文件已删除');
      } catch (error) {
        console.warn('删除认证文件失败:', error.message);
      }

      // 重新连接
      await this.connect();

      return {
        success: true,
        message: '连接已重置，请扫描新二维码'
      };
    } catch (error) {
      console.error('重置连接失败:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }

  // 队列处理
  async processQueue() {
    if (this.isProcessingQueue || this.sendQueue.length === 0) return;

    this.isProcessingQueue = true;
    while (this.sendQueue.length > 0) {
      const task = this.sendQueue.shift();
      try {
        const result = await this._sendMessageDirect(task.to, task.message, task.maxRetries, task.timeoutMs, task.mentionedJids);
        task.resolve(result);
      } catch (error) {
        task.reject(error);
      }
      await this.sleep(2000 + Math.random() * 1000); // 限速：2-3秒
    }
    this.isProcessingQueue = false;
  }

  // 发送消息（入队，自动唤醒）
  async sendMessage(to, message, maxRetries = 3, timeoutMs = 60000, mentionedJids = []) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接，请先调用ensureConnected()');
    }

    return new Promise((resolve, reject) => {
      this.sendQueue.push({ to, message, maxRetries, timeoutMs, mentionedJids, resolve, reject });
      this.processQueue();
    });
  }

  // 尝试将LID格式转换为标准JID格式
  async tryConvertLidToStandardJid(jid) {
    // 如果不是LID格式，直接返回
    if (!jid.includes('@lid')) {
      return jid;
    }

    try {
      console.log(`🔍 检测到LID格式: ${jid}，尝试查找标准JID...`);

      // 从联系人列表中查找是否有对应的标准JID
      const contacts = await this.getContacts();
      for (const contact of contacts) {
        // 检查联系人是否有LID字段且匹配
        if (contact.lid === jid || contact.id === jid) {
          // 如果联系人有标准JID（@s.whatsapp.net格式），使用它
          if (contact.id && contact.id.includes('@s.whatsapp.net')) {
            console.log(`✅ 找到标准JID: ${contact.id}`);
            return contact.id;
          }
        }
      }

      console.warn(`⚠️ 无法找到LID对应的标准JID`);
      console.warn(`💡 建议：在前端\"手机号管理\"中为此联系人添加真实手机号`);
      // 返回null表示无法转换
      return null;
    } catch (error) {
      console.error(`❌ 转换LID失败:`, error.message);
      return null;
    }
  }

  // 解析目标 JID（支持回退机制）
  async resolveTargetJid(jid) {
    const converted = await this.tryConvertLidToStandardJid(jid);
    if (converted) return converted;

    if (jid.includes('@lid')) {
      const phoneJid = this.findPhoneJidForContact(jid);
      if (phoneJid) {
        console.log(`🔁 使用 phone JID 作为 ${jid} 的回退: ${phoneJid}`);
        return phoneJid;
      }
    }

    return jid;
  }

  // 查找联系人的电话号码 JID
  findPhoneJidForContact(jid) {
    const userId = this.jidToUserIdMap.get(jid);
    if (userId) {
      const mapping = this.userMapping.get(userId);
      if (mapping?.phone) {
        return `${mapping.phone}@s.whatsapp.net`;
      }
    }

    for (const mapping of this.userMapping.values()) {
      if (mapping.whatsappId === jid && mapping.phone) {
        return `${mapping.phone}@s.whatsapp.net`;
      }
    }
    return null;
  }

  // 通过 userId 发送消息（支持 phone 或 whatsapp_contact_id）
  async sendMessageToUser(userId, message) {
    const user = await db.getUserById(userId);
    if (!user) {
      console.warn(`发送消息失败：用户 ${userId} 不存在`);
      return;
    }

    // 优先使用 whatsapp_contact_id
    let targetJid = user.whatsapp_contact_id;

    // 回退：使用 phone 构建 JID
    if (!targetJid && user.phone) {
      targetJid = `${user.phone}@s.whatsapp.net`;
    }

    if (targetJid) {
      await this.sendMessage(targetJid, message);
      console.log(`✅ 已向用户 ${user.name} (${targetJid}) 发送消息`);
    } else {
      console.warn(`发送消息失败：用户 ${user.name} 没有 phone 或 whatsapp_contact_id`);
    }
  }

  // 直接发送消息（内部方法）
  async _sendMessageDirect(to, message, maxRetries = 3, timeoutMs = 60000, mentionedJids = []) {
    console.log('🔥 发送消息', { to, message });

    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    // 解析目标 JID（支持@lid 回退）
    const targetJid = await this.resolveTargetJid(to);

    if (targetJid !== to) {
      console.log(`🔄 JID已转换 ${to} -> ${targetJid}`);
    } else if (to.includes('@lid')) {
      console.warn(`⚠️ 未找到${to} 的标准JID，回退使用原始LID`);
    }

    const formattedNumber = this.formatPhoneNumber(targetJid);
    const cleanMessage = this.encodeMessage(message);

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      let timeoutId;
      try {
        // 使用Promise.race实现超时控制，并保存timeoutId以便清理
        const timeoutPromise = new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('发送消息超时')), timeoutMs);
        });

        // 准备消息选项，支持提及用户
        const messageOptions = {
          text: cleanMessage
        };

        // 如果有提及的用户ID，添加到消息选项中
        if (mentionedJids && mentionedJids.length > 0) {
          messageOptions.mentions = mentionedJids;
          console.log(`📝 准备提及 ${mentionedJids.length} 个用户`, mentionedJids);
        }

        const sendPromise = this.sock.sendMessage(formattedNumber, messageOptions);
        const result = await Promise.race([sendPromise, timeoutPromise]);

        // 清理超时定时器
        if (timeoutId) clearTimeout(timeoutId);

        // 检查发送结果
        if (result && result.key) {
          console.log(`✅ 消息发送成功(尝试 ${attempt}/${maxRetries})`);
          console.log(`📝 消息ID: ${result.key.id}`);
          console.log(`📤 发送者JID: ${result.key.fromMe ? '自己' : '其他'}`);
          console.log(`📥 接收者JID: ${result.key.remoteJid || '未知'}`);
          console.log(`📊 消息状态 ${result.key.ack ? 'ACK确认' : '等待ACK'}`);

          // 如果是LID格式，额外警告
          if (to.includes('@lid')) {
            console.warn(`⚠️ 发送到LID格式联系人，可能无法收到消息`);
            console.log(`💡 建议：使用@s.whatsapp.net 或@c.us 格式的联系人`);
          }
        } else {
          console.warn(`⚠️ 消息发送可能失败(尝试 ${attempt}/${maxRetries}):`, result);
        }
        return result;
      } catch (error) {
        // 清理超时定时器
        if (timeoutId) clearTimeout(timeoutId);

        console.error(`❌ 发送消息失败(尝试 ${attempt}/${maxRetries}):`, error.message);

        // 只有非可重试错误或最后一次尝试失败时才抛出
        // 可重试错误包括：timeout、xml-not-well-formed、Stream Errored、Connection Closed
        if (attempt === maxRetries) {
          throw error;
        }

        // 检查是否是可重试的错误类型
        const isRetryableError =
          error.message?.includes('timeout') ||
          error.message?.includes('xml-not-well-formed') ||
          error.message?.includes('Stream Errored') ||
          error.message?.includes('Connection Closed');

        // 如果不是可重试的错误，直接抛出
        if (!isRetryableError) {
          throw error;
        }

        // 如果是连接问题，触发重连
        if (error.message?.includes('xml-not-well-formed') ||
            error.message?.includes('Stream Errored') ||
            error.message?.includes('Connection Closed')) {
          console.log('🔄 检测到连接问题，尝试重连..');
          this.isReady = false;

          try {
            await this.reconnect();
            console.log('✅ 重连成功');
          } catch (reconnectError) {
            console.error('❌ 重连失败:', reconnectError.message);
          }
        }

        // 等待一段时间后重试
        if (attempt < maxRetries) {
          const delayMs = 2000 * attempt; // 指数退避
          console.log(`⌛ 等待 ${delayMs}ms 后重试..`);
          await this.sleep(delayMs);
        }
      }
    }

    throw new Error(`消息发送失败，已重试${maxRetries} 次`);
  }

  // 重连方法
  async reconnect() {
    console.log('🔄 开始重连..');
    this.isReady = false;

    try {
      // 关闭现有连接
      if (this.sock) {
        try {
          this.sock.ws?.close();
        } catch (e) {
          // 忽略关闭错误
        }
        this.sock = null;
      }

      // 等待一段时间让连接完全关闭
      await this.sleep(2000);

      // 重新创建连接
      await this.connect();

      // 等待连接稳定
      await this.sleep(3000);

      console.log('✅ 重连完成');
    } catch (error) {
      console.error('❌ 重连失败:', error.message);
      throw error;
    }
  }

  // 保存联系人和群组信息到本地
  async saveContactsAndGroups() {
    try {
      const fs = await import('fs/promises');
      const path = await import('path');

      const dataDir = path.join(process.cwd(), 'data');
      const contactsFile = path.join(dataDir, 'whatsapp-contacts.json');

      // 确保目录存在
      await fs.mkdir(dataDir, { recursive: true });

      // 获取所有群组
      const groups = Array.from(this.groupChats.values()).map(g => ({
        id: g.id,
        name: g.name || g.subject,
        participants: g.participants?.length || 0
      }));

      // 收集联系人（优先级：store > internalContacts > 群组参与者）
      let contacts = [];
      if (this.store && this.store.contacts) {
        contacts = Object.values(this.store.contacts)
          .filter(c => c && c.id)
          .map(c => {
            const id = c.id._serialized || c.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
            return {
              jid: id,
              id,
              name: c.name || number,
              notify: c.notify,
              pushname: c.pushName,
              waid: number
            };
          });
      } else if (this.internalContacts && this.internalContacts.size) {
        contacts = Array.from(this.internalContacts.entries()).map(([id, c]) => {
          const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
          return {
            jid: id,
            id,
            name: c.name || number,
            notify: c.notify,
            pushname: c.pushName,
            waid: number
          };
        });
      } else if (this.groupChats.size) {
        const map = new Map();
        for (const g of this.groupChats.values()) {
          for (const p of g.participants || []) {
            if (!map.has(p.id)) {
              const num = p.id.split('@')[0];
              map.set(p.id, {
                jid: p.id,
                id: p.id,
                name: p.name || num,
                notify: p.notify,
                pushname: p.pushName,
                waid: num
              });
            }
          }
        }
        contacts = [...map.values()];
      }

      // 保存到文件
      await fs.writeFile(contactsFile, JSON.stringify({
        groups,
        contacts,
        lastUpdate: new Date().toISOString()
      }, null, 2));

      // 已保存联系人和群组到本地
    } catch (error) {
      console.error('保存联系人信息失败', error);
    }
  }

  // 辅助方法：延时
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // 编码处理函数：确保消息编码正确
  encodeMessage(message) {
    try {
      // 如果消息不是字符串，转换为字符串
      if (typeof message !== 'string') {
        return String(message);
      }

      // 移除控制字符但保留所有可见字符（包括中文、emoji等）
      return message.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    } catch (error) {
      console.warn('消息编码处理失败，使用原始消息', error.message);
      return String(message);
    }
  }

  // 规范化JID（用于群组）
  normalizeJid(input) {
    if (!input) return null;
    const v = String(input).trim();
    // 如果已经是完整JID（包含@g.us、@s.whatsapp.net或@lid），直接返回
    if (v.includes('@g.us') || v.includes('@s.whatsapp.net') || v.includes('@lid')) return v;
    // 提取纯数字
    const digits = v.replace(/\D/g, '');
    return digits ? `${digits}@s.whatsapp.net` : null;
  }

  // 格式化电话号码
  formatPhoneNumber(phoneNumber) {
    const v = String(phoneNumber || '').trim();
    if (!v) throw new Error('Invalid recipient');
    // 如果已经包含@符号，说明是完整的JID（可能是群组@g.us或个人@s.whatsapp.net），直接返回
    if (v.includes('@')) return v;
    // 否则按照原逻辑处理纯数字
    const cleanNumber = v.replace(/\D/g, '');
    if (!cleanNumber) throw new Error('Invalid recipient');
    // 处理国内号码0开头转换为86
    const withCc = cleanNumber.startsWith('0')
      ? cleanNumber.replace(/^0/, '86')
      : cleanNumber;
    return `${withCc}@s.whatsapp.net`;
  }

  // 获取联系人列表
  async getContacts() {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    try {
      // 首先尝试从store获取所有联系人
      let allContacts = [];

      if (this.store && this.store.contacts) {
        // 从store中获取所有联系人
        const storeContacts = this.store.contacts;
        allContacts = Object.values(storeContacts)
          .filter(contact => contact && contact.id) // 确保联系人数据有�?
          .map(contact => {
            const id = contact.id._serialized || contact.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '').replace('@lid', '');
            return {
              jid: id,
              id: id,
              lid: contact.lid || null, // 包含LID字段
              notify: contact.notify || contact.name || contact.pushName || number,
              name: contact.name || contact.pushName || contact.notify || number,
              pushname: contact.pushName || contact.name || contact.notify || number,
              waid: number,
              verifiedName: contact.verifiedName || null,
              imgUrl: contact.imgUrl || null
            };
          });

        console.log(`📞 从store获取了${allContacts.length} 个联系人`);
      } else {
        // 如果store不可用，尝试从socket直接获取联系人
        console.log('📞 Store不可用，尝试从socket获取联系人');
        try {
          // 在Baileys v7中，联系人可能存储在socket的其他位�?
          if (this.sock && this.sock.contacts) {
            const socketContacts = this.sock.contacts;
            allContacts = Object.values(socketContacts)
              .filter(contact => contact && contact.id) // 确保联系人数据有�?
              .map(contact => {
                const id = contact.id._serialized || contact.id;
                const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
                return {
                  jid: id,
                  id: id,
                  notify: contact.notify || contact.name || contact.pushName || number,
                  name: contact.name || contact.pushName || contact.notify || number,
                  pushname: contact.pushName || contact.name || contact.notify || number,
                  waid: number,
                  verifiedName: contact.verifiedName || null,
                  imgUrl: contact.imgUrl || null
                };
              });

            console.log(`📞 从socket获取了${allContacts.length} 个联系人`);
          }
        } catch (error) {
          console.warn('从socket获取联系人失败', error.message);
        }
      }

      // 如果仍然没有联系人，尝试从内部存储获取（从contacts.set事件收集的）
      if (allContacts.length === 0 && this.internalContacts && this.internalContacts.size > 0) {
        console.log('📞 尝试从内部联系人存储获取联系人');
        allContacts = Array.from(this.internalContacts.values())
          .filter(contact => contact && contact.id) // 确保联系人数据有�?
          .map(contact => {
            const id = contact.id._serialized || contact.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
            return {
              jid: id,
              id: id,
              notify: contact.notify || contact.name || contact.pushName || number,
              name: contact.name || contact.pushName || contact.notify || number,
              pushname: contact.pushName || contact.name || contact.notify || number,
              waid: number,
              verifiedName: contact.verifiedName || null,
              imgUrl: contact.imgUrl || null
            };
          });

        console.log(`📞 从内部存储获取了 ${allContacts.length} 个联系人`);
      }

      // 如果仍然没有联系人，回退到从群组获取
      if (allContacts.length === 0) {
        console.log('📞 从socket和内部存储也未获取到联系人，回退到从群组获取');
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

        allContacts = Array.from(contacts.values());
      }

      return allContacts;
    } catch (error) {
      console.error('获取联系人失败', error);
      // 发生错误时，回退到从群组获取
      try {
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
      } catch (fallbackError) {
        console.error('回退获取联系人也失败:', fallbackError);
        return []; // 最终回退到空数组
      }
    }
  }

  // 按需获取聊天记录
  async fetchMessages(jid, limit = 50, sinceMessageId = null) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    try {
      console.log(`📨 开始获取聊天记录 ${jid}, 限制: ${limit}`);

      const history = await this.sock.fetchMessageHistory(jid, limit, sinceMessageId);

      if (!history || !history.messages) {
        console.log('⚠️ 未获取到消息历史');
        return [];
      }

      const messagesArray = history.messages.map(msg => ({
        id: msg.key.id,
        from: {
          id: msg.key.participant || msg.key.remoteJid,
          name: msg.pushName || '',
          pushName: msg.pushName || ''
        },
        message: msg.message?.conversation ||
                 msg.message?.extendedTextMessage?.text ||
                 '[媒体消息]',
        timestamp: msg.messageTimestamp ? parseInt(msg.messageTimestamp) * 1000 : Date.now(),
        chatId: jid
      }));

      console.log(`✅ 成功获取 ${messagesArray.length} 条消息`);

      const lastMessage = history.messages[history.messages.length - 1];
      if (lastMessage && lastMessage.key && lastMessage.key.id) {
          await this.markMessagesAsRead(jid, lastMessage.key.id);
      }

      return messagesArray;
    } catch (error) {
      console.error('获取聊天记录失败:', error);
      throw error;
    }
  }

  // 标记消息为已读（存储最后读取的消息ID）
  async markMessagesAsRead(jid, messageId) {
    try {
      // 从认证目录读取消息标记
      const marksFile = path.join(this.authDir, 'message-marks.json');

      let marks = {};
      try {
        const data = await fs.readFile(marksFile, 'utf8');
        marks = JSON.parse(data);
      } catch (error) {
        // 文件不存在或解析失败，使用默认空对象
        marks = {};
      }

      // 更新该聊天的最后已读消息ID
      marks[jid] = {
        lastReadMessageId: messageId,
        timestamp: new Date().toISOString()
      };

      // 写回文件
      await fs.writeFile(marksFile, JSON.stringify(marks, null, 2), 'utf8');
      console.log(`📌 已标记${jid} 的最后消息 ${messageId}`);
    } catch (error) {
      console.error('标记消息失败:', error);
      // 不抛出错误，避免影响主流程
    }
  }

  // 获取最后已读消息ID
  async getLastReadMessageId(jid) {
    try {
      const marksFile = path.join(this.authDir, 'message-marks.json');
      const data = await fs.readFile(marksFile, 'utf8');
      const marks = JSON.parse(data);
      return marks[jid]?.lastReadMessageId || null;
    } catch (error) {
      // 文件不存在或解析失败，返回null
      return null;
    }
  }

  // 增量获取消息（获取自上次标记后的新消息）
  async fetchNewMessages(jid, limit = 50) {
    const lastMessageId = await this.getLastReadMessageId(jid);
    return this.fetchMessages(jid, limit, lastMessageId);
  }

  // 获取所有群组的最新消息
  async fetchAllGroupsNewMessages(limit = 50) {
    const results = {};

    for (const [groupId, groupData] of this.groupChats.entries()) {
      try {
        const messages = await this.fetchNewMessages(groupId, limit);
        if (messages.length > 0) {
          results[groupId] = {
            groupName: groupData.subject || groupId,
            messageCount: messages.length,
            messages: messages
          };
        }
      } catch (error) {
        console.warn(`获取群组 ${groupId} 消息失败:`, error.message);
      }
    }

    return results;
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

