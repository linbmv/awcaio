/* eslint-disable no-undef */
// 扩展的WhatsApp Baileys服务 - 支持群组监控和@用户功能
import * as baileys from 'baileys';
import path from 'path';
import { promises as fs } from 'fs';
import qrcodeTerminal from 'qrcode-terminal';
import {
  normalizeJid,
  normalizePhoneForMapping,
  formatPhoneNumber,
  isLidFormat,
  UserMappingManager,
  buildUserLookupMap
} from './_lib/user-mapping.js';
import { refreshConnectionActivity } from '../backend/services/whatsapp/connection-enhanced.js';
import { resolvePreferredGroupMemberSnapshot } from '../backend/services/whatsapp/group-members.js';
import { registry } from '../backend/service-registry.js';
import { messageBus, BusEvents } from '../backend/messaging/message-bus.js';
import {
  resolveOperationalDayWindow,
  shiftOperationalDate,
  recomputeUserStateFromRecordChange,
} from '../backend/domain/checkin/recompute-service.js';

// 内存缓存限制配置
const MAX_HISTORY_MESSAGES = parseInt(process.env.MAX_HISTORY_MESSAGES ?? '5000', 10);
const MAX_MENTION_STATS_ENTRIES = parseInt(process.env.MAX_MENTION_STATS_ENTRIES ?? '5000', 10);
const MAX_SEND_QUEUE_SIZE = parseInt(process.env.MAX_SEND_QUEUE_SIZE ?? '500', 10);
const MAX_PUSH_NAME_CACHE_SIZE = parseInt(process.env.MAX_PUSH_NAME_CACHE_SIZE ?? '10000', 10);
const MAX_LID_PHONE_CACHE_SIZE = parseInt(process.env.MAX_LID_PHONE_CACHE_SIZE ?? '5000', 10);
const MAX_GROUP_CACHE_SIZE = parseInt(process.env.MAX_GROUP_CACHE_SIZE ?? '500', 10);

// 裁剪 Map 到指定上限（保留最早插入的 keepSize 条）
function trimMapToSize(map, maxSize) {
  if (map.size <= maxSize) return;
  const toDelete = map.size - maxSize;
  let count = 0;
  for (const key of map.keys()) {
    if (count >= toDelete) break;
    map.delete(key);
    count++;
  }
}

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
const { buildStatistics, filterUsersByGroupMembership } = await import('../backend/domain/reporting/statistics-service.js');
const { appendAutoCheckinAuditLog } = await import('../backend/domain/checkin/auto-checkin-audit-log-service.js');

// 解构导入的函数
const {
  makeWASocket,
  Browsers,
  DisconnectReason,
  useMultiFileAuthState,
  jidNormalizedUser,
  proto,
  getContentType,
  toBuffer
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
    this.groupChats = new Map(); // 存储带 participants 的群成员快照
    this.groupMemberSnapshots = this.groupChats; // 向后兼容旧调用方
    this.groupSummaries = new Map(); // 存储仅用于列表展示的群摘要
    this.userMentionCounts = new Map(); // 存储@用户统计
    this._mappingManager = new UserMappingManager(); // 用户映射管理器
    this.messageHistory = []; // 存储消息历史用于分析
    this.qrCode = null; // 存储二维码
    this.connectionPhase = 'disconnected'; // disconnected | connecting | qr_ready | ready_for_send
    this.keepAliveInterval = null; // 保活定时器
    this.sendQueue = []; // 发送队列
    this.maxSendQueueSize = MAX_SEND_QUEUE_SIZE; // 发送队列上限
    this.isProcessingQueue = false; // 队列处理标志
    this._loadingGroups = false; // 是否正在加载群组
    this._nextGroupLoadAllowed = 0; // 下次允许加载群组的时间
    this._connecting = false; // 连接中标志
    this._connectionResolver = null; // connect() Promise resolver
    this._incomingMessageQueue = Promise.resolve(); // 串行化 messages.upsert，避免并发导致的丢处理/竞态
    this._savePending = false; // 是否有待保存的数据
    this._lastSaveTime = 0; // 上次保存时间
    this.pushNameCache = new Map(); // 从消息 pushName 采集的 JID→姓名 映射
    this._pushNameDirty = false; // pushNameCache 是否有未持久化的变更
    this._lidPhoneCache = new Map(); // LID用户部分 → 真实手机号 缓存
    this._hasConnectedBefore = false; // 是否曾经成功连接过（区分首次连接与重连）
    this._disconnectedAt = null; // 上次断连时间戳（用于重连补拉决策）
    this._reconnectBackfillTimer = null; // 重连补拉延时定时器
    this._authAutoResetAttempted = false; // 每次启动最多自动重置 auth 一次
  }

  // 从 Baileys auth 目录加载 LID ↔ 手机号映射数据
  async _loadLidPhoneMappings() {
    try {
      const authDir = this.authDir || './whatsapp_auth';
      const files = await fs.readdir(authDir);
      const reverseFiles = files.filter(f => f.startsWith('lid-mapping-') && f.endsWith('_reverse.json'));
      for (const file of reverseFiles) {
        const lidUser = file.replace('lid-mapping-', '').replace('_reverse.json', '');
        const content = await fs.readFile(path.join(authDir, file), 'utf8');
        const phoneNumber = JSON.parse(content);
        if (lidUser && phoneNumber) {
          this._lidPhoneCache.set(lidUser, String(phoneNumber));
          trimMapToSize(this._lidPhoneCache, MAX_LID_PHONE_CACHE_SIZE);
        }
      }
    } catch {
      // auth 目录不可用时忽略
    }
  }

  // 通过 LID JID 获取真实手机号（如有映射）
  resolvePhoneFromLid(lidJid) {
    if (!lidJid || !String(lidJid).includes('@lid')) return null;
    const lidUser = String(lidJid).split('@')[0].split(':')[0];
    return this._lidPhoneCache.get(lidUser) || null;
  }

  // 向后兼容：代理旧属性到 _mappingManager
  get userMapping() { return this._mappingManager.userMapping; }
  get usernameToJidMap() { return this._mappingManager.usernameToJidMap; }
  get jidToUserIdMap() { return this._mappingManager.jidToUserIdMap; }

  async _hasExistingAuth() {
    try {
      await fs.access(path.join(this.authDir, 'creds.json'));
      return true;
    } catch {
      return false;
    }
  }

  async _backupAndClearAuth() {
    const authDir = this.authDir;
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupDir = path.join('data', 'backups', `whatsapp-auth-auto-reset-${timestamp}`);
    try {
      await fs.mkdir(backupDir, { recursive: true });
      const files = await fs.readdir(authDir);
      for (const file of files) {
        await fs.copyFile(path.join(authDir, file), path.join(backupDir, file));
      }
      console.log(`✅ 旧认证已备份到 ${backupDir}`);
    } catch (err) {
      console.warn('⚠️ 备份旧认证失败:', err.message);
    }
    try {
      await fs.rm(authDir, { recursive: true, force: true });
      await fs.mkdir(authDir, { recursive: true });
      console.log('✅ 认证目录已重置，将生成新二维码');
    } catch (err) {
      console.warn('⚠️ 清空认证目录失败:', err.message);
    }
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

    this._connecting = true;
    this.connectionPhase = 'connecting';
    console.log('正在连接到WhatsApp (增强版)...');

    try {
      // 从数据库加载用户关联信息
      await this.loadUserMappingsFromDatabase();
      // 加载 LID ↔ 手机号映射（Baileys 通信过程中自动积累）
      await this._loadLidPhoneMappings();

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

    // 设置事件监听器（必须在 Promise 前，因为 ev.process 是独占的）
    this.setupEventListeners();

    // 等待 QR 码或连接建立
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('连接超时：60秒内未生成二维码或建立连接'));
      }, 60000);

      // 使用 _connectionResolver 在 setupEventListeners 中触发
      this._connectionResolver = () => {
        clearTimeout(timeout);
        resolve();
      };
    });

    console.log('WhatsApp增强版服务初始化完成');
    } catch (error) {
      this.connectionPhase = 'disconnected';
      this._connecting = false;

      const hadAuth = await this._hasExistingAuth();
      const noQrGenerated = !this.qrCode;
      const isTimeout = error?.message?.includes('连接超时');

      if (hadAuth && noQrGenerated && isTimeout && !this._authAutoResetAttempted) {
        this._authAutoResetAttempted = true;
        console.warn('⚠️ 检测到旧登录凭据疑似失效（有 creds 但无法生成二维码），自动备份并重置...');
        await this._backupAndClearAuth();
        return this.connect();
      }

      console.error('❌ WhatsApp连接失败:', error);
      throw error;
    } finally {
      this._connecting = false;
      if (this.connectionPhase === 'connecting') {
        this.connectionPhase = this.isReady ? 'ready_for_send' : (this.qrCode ? 'qr_ready' : 'disconnected');
      }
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
          this.connectionPhase = 'qr_ready';
          console.log('✅ 二维码已获取，等待扫码...');

          // 尝试在终端打印二维码
          try {
            qrcodeTerminal.generate(qr, { small: true });
            console.log('✅ 请使用 WhatsApp 扫描上方二维码');
          } catch (err) {
            console.error('❌ 终端打印二维码失败:', err.message);
          }

          // 触发 connect() 的 Promise resolver
          if (this._connectionResolver) {
            this._connectionResolver();
            this._connectionResolver = null;
          }
        }

        if (connection === 'open') {
          console.log('✅ 已成功连接到WhatsApp');
          this.isReady = true;
          this._connecting = false;
          this.qrCode = null; // 连接成功后清除二维码
          this.connectionPhase = 'ready_for_send';
          // 触发 connect() 的 Promise resolver（如果还未触发）
          if (this._connectionResolver) {
            this._connectionResolver();
            this._connectionResolver = null;
          }
          // 加载持久化的 pushName 缓存（在加载群组前，确保姓名补齐可用）
          await this._loadPushNameCache();
          await this.loadGroupChats();
          // 保存联系人和群组信息到本地
          await this.saveContactsAndGroups();
          // 启动保活机制
          this.startKeepAlive();

          // 重连后主动补拉监控群组消息（补偿 syncFullHistory 可能遗漏的消息）
          if (this._hasConnectedBefore) {
            const disconnectDuration = this._disconnectedAt
              ? Math.round((Date.now() - this._disconnectedAt) / 1000)
              : '未知';
            console.log(`🔄 检测到重连（断连 ${disconnectDuration} 秒），将在 15 秒后主动补拉监控群组消息`);
            this._scheduleReconnectBackfill();
          }
          this._hasConnectedBefore = true;
          this._disconnectedAt = null;
        } else if (connection === 'close') {
          console.log('⚠️ 与WhatsApp断开连接');
          this.isReady = false;
          this._connecting = false;
          this._disconnectedAt = Date.now();
          this.connectionPhase = 'disconnected';
          this.stopKeepAlive();
          // 取消待执行的重连补拉
          if (this._reconnectBackfillTimer) {
            clearTimeout(this._reconnectBackfillTimer);
            this._reconnectBackfillTimer = null;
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

        // 从 contacts.set 事件中提取 notify/name 到 pushNameCache
        if (Array.isArray(contacts)) {
          for (const contact of contacts) {
            if (!contact) continue;
            const id = contact.id?._serialized || contact.id;
            const name = contact.notify || contact.name || contact.pushName || contact.pushname;
            if (id && name && !/^\d+$/.test(name)) {
              const existing = this.pushNameCache.get(id);
              if (existing !== name) {
                this.pushNameCache.set(id, name);
                trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
                this._pushNameDirty = true;
              }
            }
          }
        }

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

      // 联系人增量更新（对方修改显示名等）
      if (events['contacts.update']) {
        for (const contact of events['contacts.update']) {
          if (!contact) continue;
          const id = contact.id?._serialized || contact.id;
          const name = contact.notify || contact.name || contact.pushName || contact.pushname;
          if (id && name && !/^\d+$/.test(name)) {
            this.pushNameCache.set(id, name);
            trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
            this._pushNameDirty = true;
          }
          // 更新 internalContacts
          if (id && this.internalContacts) {
            const existing = this.internalContacts.get(id) || {};
            this.internalContacts.set(id, { ...existing, ...contact });
          }
        }
        if (this._pushNameDirty) {
          this._savePushNameCache().catch(e => console.warn('pushName 缓存保存失败:', e.message));
        }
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
    // M9: 业务日窗口过滤 — Baileys 同步时会经 messages.upsert 投递大量历史消息，
    // 保留 yesterday + today 之内的消息，把更早的丢弃以避免污染统计窗口
    const filterEnabled = process.env.BAILEYS_HISTORY_FILTER !== 'off';
    let filterFloor = null;
    if (filterEnabled) {
      const todayWindow = resolveOperationalDayWindow(Date.now(), {});
      if (todayWindow.businessDate) {
        const yesterdayDate = shiftOperationalDate(todayWindow.businessDate, -1);
        filterFloor = resolveOperationalDayWindow(yesterdayDate, {}).windowStart;
      }
    }
    let filteredHistoryCount = 0;

    for (const message of messageUpsert.messages) {
      const messageKey = message.key || {};
      if (messageKey.fromMe || message.isStatus) continue;

      if (filterFloor !== null && message.messageTimestamp) {
        const tsMs = parseInt(message.messageTimestamp) * 1000;
        if (Number.isFinite(tsMs) && tsMs < filterFloor) {
          filteredHistoryCount++;
          continue;
        }
      }

      try {
        const jid = messageKey.remoteJid;
        if (!jid) continue;
        const isGroup = jid.endsWith('@g.us');
        const senderId = isGroup ? messageKey.participant : jid;
        if (!senderId) continue;

        // 采集 pushName：消息中的 pushName 是获取 LID 用户真实姓名的唯一可靠来源
        if (message.pushName && senderId) {
          const existing = this.pushNameCache.get(senderId);
          if (existing !== message.pushName) {
            this.pushNameCache.set(senderId, message.pushName);
            trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
            this._pushNameDirty = true;
          }
        }

        // 获取发消息的用户信息
        const senderInfo = {
          id: senderId,
          name: message.pushName || this.pushNameCache.get(senderId) || senderId.split('@')[0],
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
          id: messageKey.id,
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

        // 如果是群组消息，进行特殊处理
        if (isGroup) {
          await this.processGroupMessage(messageInfo);
        }

        // 事件驱动优先：存在编排器时走 messageBus，否则回落旧链路
        if (registry.get('checkinOrchestrator')) {
          messageBus.emit(BusEvents.MESSAGE_RECEIVED, messageInfo);
        } else {
          await this.processAutoCheckin(messageInfo);
        }
        refreshConnectionActivity('incoming-message');

      } catch (error) {
        console.error('处理消息时出错', error);
      }
    }

    // 消息批次处理完毕后，异步持久化 pushName 缓存（利用防抖，不阻塞消息流）
    if (this._pushNameDirty) {
      this._savePushNameCache().catch(e => console.warn('pushName 缓存保存失败:', e.message));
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

        const key = update.key || {};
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

        if (registry.get('checkinOrchestrator')) {
          // 编辑事件交由编排器做“撤销旧的 + 重新应用”，不再发 MESSAGE_RECEIVED
          // （同 messageId 会被编排器去重缓存丢弃，导致编辑不生效）
          messageBus.emit(BusEvents.MESSAGE_EDITED, messageInfo);
        } else {
          // 降级路径：先清理该 messageId 的旧记录，再按最新文本重新打卡，避免追加重复
          const { shouldRebuild, anchorTimestamp } = await this.revokeEditedCheckinRecords(messageInfo);
          if (shouldRebuild) {
            // 以旧记录时间为锚重建，避免编辑事件的 Date.now() 把打卡漂移到当前业务日
            if (anchorTimestamp) messageInfo.timestamp = anchorTimestamp;
            await this.processAutoCheckin(messageInfo);
          }
        }
        refreshConnectionActivity('incoming-message-update');
      } catch (error) {
        console.error('处理编辑消息时出错', error);
      }
    }
  }

  // 降级路径：编辑事件到达时，先撤销该 messageId 派生的旧打卡记录并回滚用户状态，
  // 随后由调用方按最新文本重新打卡。返回 { shouldRebuild, anchorTimestamp }：
  // 存在锁定/窗口外旧记录时不重建（保护人工裁决与历史统计）。
  async revokeEditedCheckinRecords(messageInfo) {
    const messageId = messageInfo?.id;
    if (!messageId) return { shouldRebuild: false, anchorTimestamp: null };
    const chatId = messageInfo?.chatId || null;

    try {
      const config = await db.getAutoCheckinConfig();
      const oldRecords = await db.getCheckinRecords({ messageId, chatId: chatId || undefined });
      const anchorTimestamp = oldRecords[0]?.timestamp ?? null;

      const todayWindow = resolveOperationalDayWindow(Date.now(), config);
      const floorDate = todayWindow.businessDate
        ? shiftOperationalDate(todayWindow.businessDate, -1)
        : null;
      const inWindow = (record) => !floorDate || !record.date || record.date >= floorDate;

      const outOfWindowOld = oldRecords.filter(record => !inWindow(record));
      const inWindowOld = oldRecords.filter(inWindow);
      const lockedOld = inWindowOld.filter(record => record.locked);
      const deletableOld = inWindowOld.filter(record => !record.locked);

      const byUser = new Map();
      for (const record of deletableOld) {
        const key = record.userId || '__null__';
        if (!byUser.has(key)) byUser.set(key, []);
        byUser.get(key).push(record);
      }

      for (const [userKey, records] of byUser.entries()) {
        const deleteIds = new Set(records.map(record => record.id));
        if (userKey === '__null__') {
          for (const id of deleteIds) await db.deleteCheckinRecord(id);
          continue;
        }
        const userId = userKey;
        const beforeRecords = await db.getCheckinRecords({ userId });
        for (const id of deleteIds) await db.deleteCheckinRecord(id);
        const afterRecords = beforeRecords.filter(record => !deleteIds.has(record.id));
        await recomputeUserStateFromRecordChange({
          db,
          userId,
          beforeRecords,
          afterRecords,
          affectedRecords: records,
          config,
          referenceTime: Date.now(),
        });
      }

      // 存在受保护旧记录（锁定或窗口外）时不重建，避免绕过保护新增记录
      const protectedOld = lockedOld.length > 0 || outOfWindowOld.length > 0;
      return { shouldRebuild: !protectedOld, anchorTimestamp };
    } catch (error) {
      console.warn('撤销编辑前旧打卡记录失败:', error.message);
      return { shouldRebuild: false, anchorTimestamp: null };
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
    const { chatId, mentionedUsers, from } = messageInfo;

    // 更新群组活跃度统计
    this.updateGroupActivity(chatId);

    // 更新@用户统计
    for (const mention of mentionedUsers) {
      this.updateMentionStats(from, mention, chatId);
    }

    // 管理员卡片页才是统计发送入口；群消息触发只留诊断，不自动发报告。
    if (this.isStatisticTrigger(messageInfo.message)) {
      this.recordIgnoredStatisticTrigger(messageInfo);
    }
  }

  recordIgnoredStatisticTrigger(messageInfo = {}) {
    const sender = messageInfo.from || {};
    console.warn(`[统计触发] 已忽略群消息统计触发，需由管理员卡片页点击发送: ${messageInfo.chatId}`);
    appendAutoCheckinAuditLog({
      type: 'statistics',
      phase: 'message_trigger',
      groupId: messageInfo.chatId || null,
      messageId: messageInfo.id || null,
      senderId: sender.id || null,
      senderName: sender.name || null,
      rawText: messageInfo.message || null,
      result: 'ignored',
      reason: 'admin_card_required_for_statistics',
      details: {
        policy: 'admin_card_is_authoritative',
      },
    }).catch(err => console.warn('写入统计触发诊断日志失败:', err.message));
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

      // 构建统一用户映射（集中复用 user-mapping）
      const users = await db.getUsers();
      const userMap = buildUserLookupMap(users);

      // 使用统一检测引擎
      const result = await detectAndSave(messageObj, config || {}, db, userMap, {
        onAutoPromote: async (user) => {
          if (!user?.id || typeof this.linkReadingUser !== 'function') {
            return;
          }
          await this.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null);
        }
      });

      const logTime = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).format(new Date(processedTimestamp));

      if (result.success) {
        const coveredDays = Number.isFinite(Number(result.days)) ? Number(result.days) : 1;
        console.log(`✅[自动打卡分析 - ${source}] [${logTime}] chat=${chatId} messageId=${messageId} user=${result.userName} mode=${result.mode || 'self'} records=${result.saved || 0} days=${coveredDays}`);

        const shouldBackfillSenderIdentity = result.user && result.mode === 'self';
        // 自动补充 whatsapp_phone：如果用户通过 @s.whatsapp.net 格式发送消息
        // 且该用户的 whatsapp_phone 为空，则自动保存电话号码。代报不能写到被代报人身上。
        if (shouldBackfillSenderIdentity && senderId.includes('@s.whatsapp.net')) {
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
        // 自动补充 whatsapp_lid：如果用户通过 @lid 格式发送消息且数据库中尚未存 LID
        if (shouldBackfillSenderIdentity && senderId.includes('@lid') && !result.user.whatsapp_lid) {
          try {
            const updates = { whatsapp_lid: senderId };
            const resolvedPhone = this.resolvePhoneFromLid(senderId);
            if (resolvedPhone && !result.user.whatsapp_phone) {
              updates.whatsapp_phone = resolvedPhone;
            }
            if (resolvedPhone && !result.user.whatsapp_contact_id) {
              updates.whatsapp_contact_id = `${resolvedPhone}@s.whatsapp.net`;
            }
            await db.updateUser(result.user.id, updates);
            console.log(`🔗 自动补充用户 ${result.user.name} 的 LID: ${senderId}`);
          } catch (e) {
            console.warn('自动补充 LID 失败:', e.message);
          }
        }
        // 自动补充 whatsapp_contact_id：如果用户通过手机号 JID 发送消息且数据库中尚未存
        if (shouldBackfillSenderIdentity && senderId.includes('@s.whatsapp.net') && !result.user.whatsapp_contact_id) {
          try {
            await db.updateUser(result.user.id, { whatsapp_contact_id: senderId });
            console.log(`📲 自动补充用户 ${result.user.name} 的手机号 JID: ${senderId}`);
          } catch (e) {
            console.warn('自动补充手机号 JID 失败:', e.message);
          }
        }
      } else {
        console.log(`ℹ️[自动打卡分析 - ${source}] [${logTime}] chat=${chatId} messageId=${messageId} sender=${senderId} reason=${result.reason || 'unknown'}`);
      }

    } catch (error) {
      console.error(`❌[自动打卡分析 - ${source}] 处理失败:`, error);
    }
  }

  // 实时自动打卡处理
  async processAutoCheckin(messageInfo) {
    await this.applyAutoCheckin(messageInfo, '实时');
  }

  // 检查是否为统计触发消息
  isStatisticTrigger(message) {
    const triggers = ['@统计', '@读经', '@admin', '@管理', '@状态'];
    const text = String(message || '');
    return triggers.some(trigger => text.includes(trigger));
  }

  // 批量补扫已删除：自动打卡只由实时群消息驱动。
  async processBatchCheckins(groupId, referenceTime = Date.now()) {
    console.log(`[批量处理] 已停用：群组 ${groupId} 不再扫描旧消息`);
    return {
      success: false,
      disabled: true,
      reason: 'batch_backfill_removed',
      error: '批量补扫已删除；自动打卡只处理实时群消息',
      groupId,
      referenceTime,
      fetched: 0,
      processed: 0,
      detected: 0,
      skipped: 0,
    };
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

  // 去重清理打卡记录（仅去重，不做撤回判定）
  async validateAndCleanupCheckins(groupId) {
    try {
      console.log(`🔍 开始去重清理打卡记录 (群组: ${groupId})`);

      const recentCheckins = await db.getRecentCheckins(2);
      console.log(`📊 找到最近2天的打卡记录: ${recentCheckins.length} 条`);

      if (recentCheckins.length === 0) {
        return { validated: 0, deleted: 0, deduplicated: 0 };
      }

      // 去重：同一用户同一天只保留最早的记录
      const userDateMap = new Map();
      for (const checkin of recentCheckins) {
        const key = `${checkin.userId}-${checkin.date}`;
        if (!userDateMap.has(key)) {
          userDateMap.set(key, []);
        }
        userDateMap.get(key).push(checkin);
      }

      let deduplicatedCount = 0;
      for (const [, records] of userDateMap.entries()) {
        if (records.length > 1) {
          const ref = records[0];
          const result = await db.deduplicateCheckins(ref.userId, ref.date);
          if (result.success) {
            deduplicatedCount += result.deletedCount;
          }
        }
      }

      console.log(`✅ 去重清理完成, 去重 ${deduplicatedCount} 条重复记录`);

      return {
        validated: recentCheckins.length,
        deleted: 0,
        deduplicated: deduplicatedCount
      };
    } catch (error) {
      console.error('验证和清理打卡记录失败', error);
      return { validated: 0, deleted: 0, deduplicated: 0 };
    }
  }

  // 生成并发送统计
  async generateAndSendStatistic(groupId, requester) {
    console.log('📊 调用 generateAndSendStatistic 方法（按管理员卡片最终状态发送统计）');
    try {
      // 基于当前用户卡片状态生成提醒文本与 mentions。
      const allUsers = await db.getUsers();
      const { groupMembers } = await resolvePreferredGroupMemberSnapshot({
        groupId,
        db,
        service: this
      });

      // 按群组过滤用户：与 routes/statistics.js#/statistics-preview 共用
      // filterUsersByGroupMembership，避免预览人数与实际发送 mention 不一致。
      const users = filterUsersByGroupMembership({
        users: allUsers,
        groupId,
        groupMembers,
        normalizeJid,
      });

      const statistics = buildStatistics(users, { groupMembers });
      appendAutoCheckinAuditLog({
        type: 'statistics',
        phase: 'before_send',
        groupId,
        result: 'generated',
        reason: 'admin_card_authoritative',
        details: {
          remindableUsers: statistics.summary?.remindableUsers || 0,
          requester: requester || null,
          automaticMutationSkipped: true,
          preSendReconcileRemoved: true,
        },
      }).catch(err => console.warn('写入统计诊断日志失败:', err.message));

      const mentionedJids = statistics.mentionableUsers
        .map(user => user.mentionJid)
        .filter(Boolean);

      await this.sendMessage(groupId, statistics.text, 3, 60000, mentionedJids);
      console.log(`✅ 已向 ${groupId} 发送读经提醒(请求人 ${requester || '未知'}, mentions=${mentionedJids.length})`);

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


  buildGroupSummary(group) {
    if (!group) return null;
    const id = group.id;
    if (!id) return null;
    return {
      id,
      name: group.name || group.subject || id,
      participantCount: Array.isArray(group.participants)
        ? group.participants.length
        : (group.participantCount || 0),
      isActive: this.isGroupActive(id),
      lastActivity: this.getGroupLastActivity(id)
    };
  }

  async persistGroupMemberSnapshot(groupId, groupData = {}) {
    if (!groupId) return null;
    const participants = Array.isArray(groupData.participants) ? groupData.participants : [];
    const snapshot = await db.saveGroupMemberSnapshot({
      groupId,
      groupName: groupData.name || groupData.subject || groupId,
      syncedAt: new Date().toISOString(),
      members: participants.map(participant => ({
        jid: participant.id,
        displayName: participant.name || participant.notify || participant.pushName || participant.id?.split('@')[0],
        notify: participant.notify || null,
        pushName: participant.pushName || participant.pushname || null,
        phone: this.resolvePhoneFromLid(participant.id) || (!isLidFormat(participant.id) ? participant.id?.split('@')[0] : null) || null,
        isAdmin: participant.admin === 'admin' || participant.admin === 'superadmin',
        isSuperAdmin: participant.admin === 'superadmin',
        lastSeenAt: new Date().toISOString(),
        source: 'whatsapp-sync'
      }))
    });
    return snapshot;
  }

  async syncGroupMembers(groupId) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    const chats = await this.sock.groupFetchAllParticipating();
    const groupData = chats?.[groupId];
    if (!groupData) {
      throw new Error('群组不存在或无法访问');
    }

    const runtimeGroup = {
      id: groupData.id,
      name: groupData.subject,
      participants: groupData.participants || [],
      participantCount: groupData.participants?.length || 0,
      isActive: this.isGroupActive(groupData.id),
      lastActivity: this.getGroupLastActivity(groupData.id)
    };

    this.groupChats.set(groupId, runtimeGroup);
    trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
    this.groupSummaries.set(groupId, this.buildGroupSummary(runtimeGroup));
    trimMapToSize(this.groupSummaries, MAX_GROUP_CACHE_SIZE);
    const snapshot = await this.persistGroupMemberSnapshot(groupId, runtimeGroup);
    this._savePending = true;
    return snapshot;
  }

  async getGroupMembers(groupId, { allowCache = true } = {}) {
    if (!groupId) {
      throw new Error('缺少 groupId');
    }

    if (this.isConnected() && !allowCache) {
      return await this.syncGroupMembers(groupId);
    }

    const runtimeGroup = this.groupChats.get(groupId);
    if (runtimeGroup?.participants?.length) {
      return {
        groupId,
        groupName: runtimeGroup.name || groupId,
        syncedAt: new Date().toISOString(),
        memberCount: runtimeGroup.participants.length,
        members: runtimeGroup.participants.map(participant => ({
          jid: participant.id,
          displayName: participant.name || participant.notify || participant.pushName || participant.id?.split('@')[0],
          notify: participant.notify || null,
          pushName: participant.pushName || participant.pushname || null,
          phone: this.resolvePhoneFromLid(participant.id) || (!isLidFormat(participant.id) ? participant.id?.split('@')[0] : null) || null,
          isAdmin: participant.admin === 'admin' || participant.admin === 'superadmin',
          isSuperAdmin: participant.admin === 'superadmin',
          lastSeenAt: new Date().toISOString(),
          source: 'runtime-cache'
        }))
      };
    }

    const cached = await db.getGroupMemberSnapshot(groupId);
    if (cached) {
      return cached;
    }

    if (this.isConnected()) {
      return await this.syncGroupMembers(groupId);
    }

    return null;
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
        const runtimeGroup = {
          id: groupData.id,
          name: groupData.subject,
          participants: groupData.participants,
          participantCount: groupData.participants?.length || 0,
          isActive: this.isGroupActive(groupData.id),
          lastActivity: this.getGroupLastActivity(groupData.id)
        };
        this.groupChats.set(groupId, runtimeGroup);
        trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
        this.groupSummaries.set(groupId, this.buildGroupSummary(runtimeGroup));
        trimMapToSize(this.groupSummaries, MAX_GROUP_CACHE_SIZE);
        await this.persistGroupMemberSnapshot(groupId, runtimeGroup);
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
      // 群组正在加载中，返回摘要缓存数据
      return Array.from(this.groupSummaries.values());
    }
    // 检查是否在频率限制冷却期内
    if (this._nextGroupLoadAllowed && now < this._nextGroupLoadAllowed) {
      // 频率限制冷却中，使用缓存数据
      return Array.from(this.groupSummaries.values());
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

      // 更新摘要缓存，不覆盖带 participants 的运行时快照
      for (const group of groups) {
        this.groupSummaries.set(group.id, group);
        trimMapToSize(this.groupSummaries, MAX_GROUP_CACHE_SIZE);
        const existing = this.groupChats.get(group.id);
        if (!existing && Array.isArray(chats[group.id]?.participants)) {
          this.groupChats.set(group.id, {
            id: group.id,
            name: group.name,
            participants: chats[group.id].participants,
            participantCount: group.participantCount,
            isActive: group.isActive,
            lastActivity: group.lastActivity,
          });
          trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
        }
      }
      // 成功后设置1分钟冷却
      this._nextGroupLoadAllowed = now + 60000;

      return groups;
    } catch (error) {
      if (error.data === 429) {
        console.warn('⚠️ WhatsApp API频率限制，使用缓存数据');
        // 遇到429错误，设置1分钟冷却
        this._nextGroupLoadAllowed = now + 300000;
        return Array.from(this.groupSummaries.values());
      }

      console.error('获取群组失败:', error);
      return Array.from(this.groupSummaries.values());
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
      const count = this._mappingManager.loadFromUsers(allUsers);
      console.log(`📊 总共加载了${count} 个用户关联`);
    } catch (error) {
      console.error('❌ 从数据库加载用户关联信息失败:', error);
    }
  }

  // 关联读经用户
  async linkReadingUser(readingUserId, whatsappContactId, phoneOverride = null) {
    const user = await db.getUserById(readingUserId);
    const success = this._mappingManager.linkUser(readingUserId, whatsappContactId, {
      username: user?.name,
      phoneOverride: phoneOverride || user?.whatsapp_phone
    });
    if (success) {
      const mapping = this._mappingManager.userMapping.get(readingUserId);
      console.log(`🔗 读经用户 ${readingUserId} 已关联到 WhatsApp ${mapping.whatsappId}${mapping.phone ? ` (phone: ${mapping.phone})` : ''}`);
    } else {
      console.error(`❌ 无效的 whatsappContactId: ${whatsappContactId}`);
    }
  }

  // 向后兼容：委托到导入的函数
  normalizePhoneForMapping(input) {
    return normalizePhoneForMapping(input);
  }

  // 取消关联读经用户
  unlinkReadingUser(readingUserId) {
    this._mappingManager.unlinkUser(readingUserId);
    console.log(`🔓 读经用户 ${readingUserId} 的WhatsApp关联已取消`);
  }

  // 获取统计报告
  async getStatisticsReport() {
    return {
      totalGroups: this.groupChats.size,
      totalMessages: this.messageHistory.length,
      mentionStats: Object.fromEntries(this.userMentionCounts),
      ...this._mappingManager.exportMappings(),
      generatedAt: new Date()
    };
  }

  // 检查连接状态
  isConnected() {
    // 主要检查isReady 标志和socket 是否存在
    // ws.readyState 检查在新版本中可能不稳定
    return this.isReady && this.sock !== null;
  }

  // 暴露统一连接状态，区分 qr_ready 与 ready_for_send
  getConnectionStatus() {
    const connected = this.isConnected();
    const hasQR = Boolean(this.qrCode);
    const phase = connected
      ? 'ready_for_send'
      : (this._connecting
        ? (hasQR ? 'qr_ready' : 'connecting')
        : (hasQR ? 'qr_ready' : 'disconnected'));

    return {
      phase,
      connected,
      hasQR,
      isConnecting: this._connecting,
      isReady: this.isReady
    };
  }

  // 检查连接健康状态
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
          // no-op: 连接正常
        } catch (error) {
          console.warn('保活检查失败', error.message);
        }
      }
    }, 30000);

    // 每5分钟自动保存联系人和群组到本地缓存
    this.cacheRefreshInterval = setInterval(async () => {
      if (this.isConnected()) {
        try {
          // 如果有待保存的数据，强制保存
          if (this._savePending) {
            this._lastSaveTime = 0; // 重置时间，强制保存
            await this.saveContactsAndGroups();
          }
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
    }
    if (this.cacheRefreshInterval) {
      clearInterval(this.cacheRefreshInterval);
      this.cacheRefreshInterval = null;
    }
  }

  // 重连补扫已删除：离线期间同步到的群消息仍走实时消息事件，禁止再批量扫描旧消息。
  _scheduleReconnectBackfill() {
    if (this._reconnectBackfillTimer) {
      clearTimeout(this._reconnectBackfillTimer);
      this._reconnectBackfillTimer = null;
    }
    console.log('ℹ️ 重连补扫已停用：自动打卡只处理 WhatsApp 实时群消息事件');
  }

  // 处理群组更新
  async handleGroupUpdate(groups) {
    if (!groups || !Array.isArray(groups)) return;

    for (const group of groups) {
      const existingGroup = this.groupChats.get(group.id);
      if (existingGroup) {
        existingGroup.lastActivity = new Date();
        this.groupChats.set(group.id, existingGroup);
        trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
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
      if (this.sendQueue.length >= MAX_SEND_QUEUE_SIZE) {
        const err = new Error(`发送队列已满（上限 ${MAX_SEND_QUEUE_SIZE}），请稍后重试`);
        err.code = 'SEND_QUEUE_FULL';
        return reject(err);
      }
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
    return this._mappingManager.findPhoneJidForContact(jid);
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
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    // 解析目标 JID（支持@lid 回退）
    const targetJid = await this.resolveTargetJid(to);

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
        }

        const sendPromise = this.sock.sendMessage(formattedNumber, messageOptions);
        const result = await Promise.race([sendPromise, timeoutPromise]);

        // 清理超时定时器
        if (timeoutId) clearTimeout(timeoutId);

        // 检查发送结果
        if (result && result.key) {
          console.log(`✅ 消息发送成功`);
        } else {
          console.warn(`⚠️ 消息发送可能失败(尝试 ${attempt}/${maxRetries}):`, result);
        }
        refreshConnectionActivity('send-message-direct');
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
      // 干净地关闭现有连接
      if (this.sock) {
        try {
          // 先调用 end() 清理事件监听器和内部状态
          this.sock.end(undefined);
          // 再关闭 WebSocket
          this.sock.ws?.close();
        } catch (e) {
          console.warn('⚠️ 关闭旧连接时出错:', e.message);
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

  // 从多个数据源构建 JID/LID → 姓名映射，用于补齐联系人姓名
  async _buildParticipantNameMap() {
    const nameMap = new Map();
    // 来源 0：数据库用户表反查（最低优先级兜底）
    try {
      const users = await db.getUsers();
      for (const user of users) {
        if (user.name && user.whatsapp_contact_id) {
          nameMap.set(user.whatsapp_contact_id, user.name);
        }
      }
    } catch {
      // 数据库不可用时忽略
    }
    // 来源 1：消息中采集的 pushName
    for (const [jid, name] of this.pushNameCache) {
      nameMap.set(jid, name);
    }
    // 来源 2：群参与者数据（最高优先级）
    for (const group of this.groupChats.values()) {
      for (const p of (group.participants || [])) {
        const pushName = p.pushname || p.notify || p.pushName;
        if (!pushName) continue;
        if (p.id) nameMap.set(p.id, pushName);
        if (p.lid) nameMap.set(p.lid, pushName);
      }
    }
    return nameMap;
  }

  // 判断名称是否为纯数字（即未获取到真实姓名）
  _isNumericName(name) {
    return /^\d+$/.test(String(name || ''));
  }

  // 保存联系人和群组信息到本地（带防抖优化）
  async saveContactsAndGroups() {
    // 防抖：60秒内最多保存一次
    const now = Date.now();
    const minInterval = 60000; // 1分钟

    if (now - this._lastSaveTime < minInterval) {
      // 标记有待保存的数据，稍后再保存
      this._savePending = true;
      return;
    }

    try {
      this._lastSaveTime = now;
      this._savePending = false;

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
      const participantNames = await this._buildParticipantNameMap();
      let contacts = [];
      if (this.store && this.store.contacts) {
        contacts = Object.values(this.store.contacts)
          .filter(c => c && c.id)
          .map(c => {
            const id = c.id._serialized || c.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '').replace('@lid', '');
            const rawName = c.name || c.pushName || c.pushname || c.notify;
            const resolvedName = (rawName && !this._isNumericName(rawName))
              ? rawName
              : (participantNames.get(id) || number);
            return {
              jid: id,
              id,
              name: resolvedName,
              notify: c.notify,
              pushname: c.pushName || c.pushname,
              phone: this.resolvePhoneFromLid(id) || null,
              waid: this.resolvePhoneFromLid(id) || number
            };
          });
      } else if (this.internalContacts && this.internalContacts.size) {
        contacts = Array.from(this.internalContacts.entries()).map(([id, c]) => {
          const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '').replace('@lid', '');
          const rawName = c.name || c.pushName || c.pushname || c.notify;
          const resolvedName = (rawName && !this._isNumericName(rawName))
            ? rawName
            : (participantNames.get(id) || number);
          return {
            jid: id,
            id,
            name: resolvedName,
            notify: c.notify,
            pushname: c.pushName || c.pushname,
            phone: this.resolvePhoneFromLid(id) || null,
            waid: this.resolvePhoneFromLid(id) || number
          };
        });
      } else if (this.groupChats.size) {
        const map = new Map();
        for (const g of this.groupChats.values()) {
          for (const p of g.participants || []) {
            if (!map.has(p.id)) {
              const num = p.id.split('@')[0];
              const rawName = p.name || p.pushName || p.pushname || p.notify;
              const resolvedName = (rawName && !this._isNumericName(rawName))
                ? rawName
                : (participantNames.get(p.id) || num);
              map.set(p.id, {
                jid: p.id,
                id: p.id,
                name: resolvedName,
                notify: p.notify,
                pushname: p.pushName || p.pushname,
                phone: this.resolvePhoneFromLid(p.id) || null,
                waid: this.resolvePhoneFromLid(p.id) || num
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

      // 同步持久化 pushNameCache（如有变更）
      if (this._pushNameDirty) {
        await this._savePushNameCache();
      }

      // 已保存联系人和群组到本地
    } catch (error) {
      console.error('保存联系人信息失败', error);
    }
  }

  // 加载持久化的 pushName 缓存
  async _loadPushNameCache() {
    try {
      const filePath = path.join(process.cwd(), 'data', 'pushname-cache.json');
      const raw = await fs.readFile(filePath, 'utf-8');
      const data = JSON.parse(raw);
      if (data && typeof data.entries === 'object') {
        for (const [jid, name] of Object.entries(data.entries)) {
          this.pushNameCache.set(jid, name);
        }
        trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
        console.log(`📇 已加载 ${this.pushNameCache.size} 条 pushName 缓存（上限 ${MAX_PUSH_NAME_CACHE_SIZE}）`);
      }
    } catch {
      // 文件不存在或解析失败，忽略
    }
  }

  // 持久化 pushName 缓存到文件
  async _savePushNameCache() {
    try {
      const dataDir = path.join(process.cwd(), 'data');
      await fs.mkdir(dataDir, { recursive: true });
      const filePath = path.join(dataDir, 'pushname-cache.json');
      const data = {
        entries: Object.fromEntries(this.pushNameCache),
        updatedAt: new Date().toISOString(),
        count: this.pushNameCache.size,
      };
      await fs.writeFile(filePath, JSON.stringify(data, null, 2));
      this._pushNameDirty = false;
    } catch (error) {
      console.error('保存 pushName 缓存失败', error.message);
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

  // 向后兼容：委托到导入的函数
  normalizeJid(input) {
    return normalizeJid(input);
  }

  // 向后兼容：委托到导入的函数
  formatPhoneNumber(phoneNumber) {
    return formatPhoneNumber(phoneNumber);
  }

  // 获取联系人列表
  async getContacts() {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    // 从多数据源构建 LID → 姓名 映射，用于补齐纯数字姓名
    const participantNames = await this._buildParticipantNameMap();
    const resolveName = (contact, id, number) => {
      const raw = contact.name || contact.pushName || contact.pushname || contact.notify || '';
      if (raw && !this._isNumericName(raw)) return raw;
      return participantNames.get(id) || participantNames.get(contact.lid) || raw || number;
    };

    try {
      // 首先尝试从store获取所有联系人
      let allContacts = [];

      if (this.store && this.store.contacts) {
        const storeContacts = this.store.contacts;
        allContacts = Object.values(storeContacts)
          .filter(contact => contact && contact.id)
          .map(contact => {
            const id = contact.id._serialized || contact.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '').replace('@lid', '');
            const name = resolveName(contact, id, number);
            return {
              jid: id,
              id: id,
              lid: contact.lid || null,
              notify: name,
              name,
              pushname: name,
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
          if (this.sock && this.sock.contacts) {
            const socketContacts = this.sock.contacts;
            allContacts = Object.values(socketContacts)
              .filter(contact => contact && contact.id)
              .map(contact => {
                const id = contact.id._serialized || contact.id;
                const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
                const name = resolveName(contact, id, number);
                return {
                  jid: id,
                  id: id,
                  notify: name,
                  name,
                  pushname: name,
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
          .filter(contact => contact && contact.id)
          .map(contact => {
            const id = contact.id._serialized || contact.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
            const name = resolveName(contact, id, number);
            return {
              jid: id,
              id: id,
              notify: name,
              name,
              pushname: name,
              waid: number,
              verifiedName: contact.verifiedName || null,
              imgUrl: contact.imgUrl || null
            };
          });

        console.log(`📞 从内部存储获取了 ${allContacts.length} 个联系人`);
      }

      // 如果仍然没有联系人，回退到从群组获取
      if (allContacts.length === 0) {
        console.log('📞 所有数据源为空，回退到从群组参与者获取');
        const contacts = new Map();

        for (const [, groupData] of this.groupChats.entries()) {
          for (const p of (groupData.participants || [])) {
            const contactId = p.id;
            if (!contactId || contacts.has(contactId)) continue;
            const pushName = p.pushname || p.notify || p.pushName || '';
            contacts.set(contactId, {
              jid: contactId,
              notify: pushName || contactId.split('@')[0],
              name: pushName || contactId.split('@')[0],
              pushname: pushName,
              waid: contactId.split('@')[0]
            });
          }
        }

        allContacts = Array.from(contacts.values());
      }

      // 利用 LID 映射填充真实手机号
      for (const c of allContacts) {
        const phone = this.resolvePhoneFromLid(c.jid);
        if (phone) {
          c.phone = phone;
          c.waid = phone;
        }
      }

      return allContacts;
    } catch (error) {
      console.error('获取联系人失败', error);
      // 发生错误时，回退到从群组获取
      try {
        const contacts = new Map();

        for (const [, groupData] of this.groupChats.entries()) {
          for (const p of (groupData.participants || [])) {
            const contactId = p.id;
            if (!contactId || contacts.has(contactId)) continue;
            const pushName = p.pushname || p.notify || p.pushName || '';
            contacts.set(contactId, {
              jid: contactId,
              notify: pushName || contactId.split('@')[0],
              name: pushName || contactId.split('@')[0],
              pushname: pushName,
              waid: contactId.split('@')[0]
            });
          }
        }

        return Array.from(contacts.values());
      } catch (fallbackError) {
        console.error('回退获取联系人也失败:', fallbackError);
        return []; // 最终回退到空数组
      }
    }
  }

  // 将 Baileys 原始消息格式转为统一结构
  _normalizeMessages(rawMessages, jid) {
    return rawMessages
      .filter(msg => msg?.key?.id)
      .map(msg => ({
        id: msg.key.id,
        from: {
          id: msg.key.participant || msg.key.remoteJid || jid,
          name: msg.pushName || '',
          pushName: msg.pushName || '',
        },
        message: msg.message?.conversation
          || msg.message?.extendedTextMessage?.text
          || '[媒体消息]',
        timestamp: msg.messageTimestamp
          ? parseInt(msg.messageTimestamp) * 1000
          : Date.now(),
        chatId: jid,
      }));
  }

  // 按需获取聊天记录（双路径：store 优先 → 协议层兜底）
  async fetchMessages(jid, limit = 50, sinceMessageId = null) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    try {
      console.log(`📨 开始获取聊天记录 ${jid}, 限制: ${limit}`);

      // 路径 1：从 store 读取已同步消息
      if (this.store && typeof this.store.loadMessages === 'function') {
        try {
          const storeMessages = await this.store.loadMessages(jid, limit);
          if (storeMessages && storeMessages.length > 0) {
            const messagesArray = this._normalizeMessages(storeMessages, jid);
            console.log(`✅ 从 store 获取 ${messagesArray.length} 条消息`);
            if (messagesArray.length > 0) {
              const lastMsg = storeMessages[storeMessages.length - 1];
              if (lastMsg?.key?.id) {
                await this.markMessagesAsRead(jid, lastMsg.key.id);
              }
              return messagesArray;
            }
          }
        } catch (storeError) {
          console.warn('⚠️ store 读取消息失败，回退到协议层:', storeError.message);
        }
      }

      // 路径 2：协议层直接获取
      if (typeof this.sock.fetchMessageHistory === 'function') {
        const history = await this.sock.fetchMessageHistory(jid, limit, sinceMessageId);
        if (history?.messages?.length) {
          const messagesArray = this._normalizeMessages(history.messages, jid);
          console.log(`✅ 从协议层获取 ${messagesArray.length} 条消息`);
          const lastMsg = history.messages[history.messages.length - 1];
          if (lastMsg?.key?.id) {
            await this.markMessagesAsRead(jid, lastMsg.key.id);
          }
          return messagesArray;
        }
      }

      // 路径 3：从本地数据库读取已存储的消息（实时监听已入库的消息）
      if (typeof db.getWhatsAppMessages === 'function') {
        try {
          const dbMessages = await db.getWhatsAppMessages({ chatId: jid });
          if (dbMessages && dbMessages.length > 0) {
            const sorted = dbMessages.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, limit);
            console.log(`✅ 从本地数据库获取 ${sorted.length} 条消息`);
            return sorted;
          }
        } catch (dbError) {
          console.warn('⚠️ 数据库读取消息失败:', dbError.message);
        }
      }

      console.log('⚠️ 三种路径均未获取到消息');
      return [];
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

  // 只读运行时健康快照：用于监控与排查长时间运行问题
  getRuntimeHealth() {
    return {
      connected: this.isConnected(),
      sendQueue: {
        size: this.sendQueue.length,
        maxSize: this.maxSendQueueSize,
        isProcessing: this.isProcessingQueue,
      },
      caches: {
        pushNameCache: this.pushNameCache.size,
        pushNameCacheMax: MAX_PUSH_NAME_CACHE_SIZE,
        lidPhoneCache: this._lidPhoneCache.size,
        lidPhoneCacheMax: MAX_LID_PHONE_CACHE_SIZE,
        groupChats: this.groupChats.size,
        groupSummaries: this.groupSummaries.size,
        groupCacheMax: MAX_GROUP_CACHE_SIZE,
        mentionStats: this.userMentionCounts.size,
        mentionStatsMax: MAX_MENTION_STATS_ENTRIES,
        messageHistory: this.messageHistory.length,
        messageHistoryMax: MAX_HISTORY_MESSAGES,
      },
      timestamps: {
        lastActivity: this._disconnectedAt ? null : Date.now(),
        disconnectedAt: this._disconnectedAt || null,
      },
    };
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

