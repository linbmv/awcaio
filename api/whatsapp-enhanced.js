// 扩展的WhatsApp Baileys服务 - 支持群组监控和@用户功能
import { createConnectionControllerMethods } from './whatsapp-enhanced/connection-controller.js';
import { createMessageEventMapperMethods } from './whatsapp-enhanced/message-event-mapper.js';
import { createCheckinEventPublisherMethods } from './whatsapp-enhanced/checkin-event-publisher.js';
import { createStatisticsSenderMethods } from './whatsapp-enhanced/statistics-sender.js';
import { createIdentityMappingMethods } from './whatsapp-enhanced/identity-mapping.js';
import { createHistoryCacheMethods } from './whatsapp-enhanced/history-cache.js';
import { createDeliveryControllerMethods } from './whatsapp-enhanced/delivery-controller.js';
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
const DEFAULT_MAX_SEND_QUEUE_SIZE = 500;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

function parsePositiveInteger(value, fallback) {
  const normalized = String(value ?? '').trim();
  if (!/^\d+$/.test(normalized)) return fallback;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const MAX_SEND_QUEUE_SIZE = parsePositiveInteger(
  process.env.MAX_SEND_QUEUE_SIZE,
  DEFAULT_MAX_SEND_QUEUE_SIZE,
);
const MAX_PUSH_NAME_CACHE_SIZE = parseInt(process.env.MAX_PUSH_NAME_CACHE_SIZE ?? '10000', 10);
const MAX_LID_PHONE_CACHE_SIZE = parseInt(process.env.MAX_LID_PHONE_CACHE_SIZE ?? '5000', 10);
const MAX_GROUP_CACHE_SIZE = parseInt(process.env.MAX_GROUP_CACHE_SIZE ?? '500', 10);
const RETRYABLE_SEND_CONNECTION_CODES = new Set([
  'CONNECTION_CLOSED',
  'STREAM_ERRORED',
  'XML_NOT_WELL_FORMED',
]);
const SEND_TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'ERR_TIMEOUT',
  'TIMEOUT',
  'DELIVERY_STATUS_UNKNOWN',
]);
const RETRYABLE_SEND_CONNECTION_MESSAGE = /xml-not-well-formed|stream errored|connection closed/i;
const SEND_TIMEOUT_MESSAGE = /(?:time(?:d)?\s*out|timeout|超时)/i;

function createDeliveryError(code, message, deliveryStatus) {
  const error = new Error(message);
  error.name = 'DeliveryError';
  error.code = code;
  error.deliveryStatus = deliveryStatus;
  error.retryable = false;
  return error;
}

function createInvalidSendOptionsError(maxRetries, timeoutMs) {
  const details = [];
  if (!Number.isSafeInteger(maxRetries) || maxRetries <= 0) {
    details.push({
      path: 'maxRetries',
      code: 'INVALID_MAX_RETRIES',
      message: 'maxRetries 必须是正安全整数',
    });
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    details.push({
      path: 'timeoutMs',
      code: 'INVALID_TIMEOUT_MS',
      message: 'timeoutMs 必须是正有限数',
    });
  }
  if (details.length === 0) return null;

  const error = createDeliveryError(
    'INVALID_SEND_OPTIONS',
    'WhatsApp 发送参数无效',
    'not_sent',
  );
  error.details = details;
  error.safeToRetry = false;
  return error;
}

function assertValidSendOptions(maxRetries, timeoutMs) {
  const error = createInvalidSendOptionsError(maxRetries, timeoutMs);
  if (error) throw error;
}

function createQueueDeadlineError(message = '消息在开始投递前已超过发送截止时间') {
  const error = createDeliveryError(
    'SEND_QUEUE_DEADLINE_EXCEEDED',
    message,
    'not_sent',
  );
  error.safeToRetry = true;
  error.retryable = true;
  return error;
}

function createConfirmedNotSentError(code, message) {
  const error = createDeliveryError(code, message, 'not_sent');
  error.safeToRetry = true;
  error.retryable = true;
  return error;
}

function scheduleDeadline(deadlineAt, callback) {
  let timeoutId = null;
  let cancelled = false;

  const arm = () => {
    if (cancelled) return;
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      callback();
      return;
    }
    timeoutId = setTimeout(arm, Math.min(remainingMs, MAX_TIMER_DELAY_MS));
  };

  arm();
  return () => {
    cancelled = true;
    if (timeoutId !== null) clearTimeout(timeoutId);
  };
}

async function waitForOperationUntilDeadline(operationFactory, deadlineAt, deadlineErrorFactory) {
  if (deadlineAt - Date.now() <= 0) {
    throw deadlineErrorFactory();
  }

  let deadlineFired = false;
  const operationPromise = Promise.resolve().then(operationFactory);
  const observedOperation = operationPromise.then(
    result => result,
    error => {
      if (deadlineFired) return undefined;
      throw error;
    },
  );
  let cancelDeadline = () => {};
  const deadlinePromise = new Promise((_, reject) => {
    cancelDeadline = scheduleDeadline(deadlineAt, () => {
      deadlineFired = true;
      reject(deadlineErrorFactory());
    });
  });

  try {
    return await Promise.race([observedOperation, deadlinePromise]);
  } finally {
    cancelDeadline();
  }
}

function isSendTimeoutError(error) {
  const code = typeof error?.code === 'string' ? error.code.toUpperCase() : '';
  return SEND_TIMEOUT_CODES.has(code) || SEND_TIMEOUT_MESSAGE.test(error?.message || '');
}

function isRetryableSendConnectionError(error) {
  if (!error || error.deliveryStatus === 'unknown') return false;
  const code = typeof error.code === 'string'
    ? error.code.toUpperCase().replace(/[\s-]+/g, '_')
    : '';
  if (RETRYABLE_SEND_CONNECTION_CODES.has(code)) return true;
  if (error.output?.statusCode === DisconnectReason.connectionClosed) return true;
  return RETRYABLE_SEND_CONNECTION_MESSAGE.test(error.message || '');
}

async function waitForSendResult(sendPromise, timeoutMs) {
  let timeoutFired = false;
  const deadlineAt = Date.now() + timeoutMs;

  // Promise.race 不会取消底层发送。为 loser 显式安装 rejection handler，
  // 避免超时返回后底层 Promise 的 late rejection 变成 unhandledRejection。
  const observedSendPromise = Promise.resolve(sendPromise).then(
    result => result,
    error => {
      if (timeoutFired) return undefined;
      throw error;
    },
  );
  let cancelDeadline = () => {};
  const timeoutPromise = new Promise((_, reject) => {
    cancelDeadline = scheduleDeadline(deadlineAt, () => {
      timeoutFired = true;
      reject(createDeliveryError(
        'DELIVERY_STATUS_UNKNOWN',
        `等待 WhatsApp 投递确认超过 ${timeoutMs}ms，实际投递状态未知`,
        'unknown',
      ));
    });
  });

  try {
    return await Promise.race([observedSendPromise, timeoutPromise]);
  } finally {
    cancelDeadline();
  }
}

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

// 导入数据库模块（自托管环境统一使用本地数据库）
const localDbModule = await import('../backend/local-db.js');
const db = localDbModule.db;

// 导入统一打卡检测引擎
const { detectAndSave } = await import('../backend/checkin-detector.js');
const { buildStatistics, filterUsersByGroupMembership } = await import('../backend/domain/reporting/statistics-service.js');
const { appendAutoCheckinAuditLog } = await import('../backend/domain/checkin/auto-checkin-audit-log-service.js');

// 解构导入的函数
const {
  makeWASocket,
  Browsers,
  DisconnectReason,
  useMultiFileAuthState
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


  // 通过 LID JID 获取真实手机号（如有映射）


  // 向后兼容：代理旧属性到 _mappingManager
  get userMapping() { return this._mappingManager.userMapping; }
  get usernameToJidMap() { return this._mappingManager.usernameToJidMap; }
  get jidToUserIdMap() { return this._mappingManager.jidToUserIdMap; }





  // 初始化连接 - 添加连接禁用检查


  // 设置事件监听器


  // 处理接收到的消息


  // 处理消息编辑事件


  // 降级路径：编辑事件到达时，先撤销该 messageId 派生的旧打卡记录并回滚用户状态，
  // 随后由调用方按最新文本重新打卡。返回 { shouldRebuild, anchorTimestamp }：
  // 存在锁定/窗口外旧记录时不重建（保护人工裁决与历史统计）。


  // 提取@用户


  // 处理读经报告




  // 自动打卡执行函数


  // 实时自动打卡处理


  // 检查是否为统计触发消息


  // 构建带@提及的用户名列表（仅对群内成员进行@）


  // 生成并发送统计


  // 根据用户名查找联系人JID


  // 更新群组活跃度


  // 更新@用户统计










  // 加载群组聊天 - 添加频率限制保护


  // 获取所有群组- 添加频率限制保护


  // 检查群组是否活跃


  // 获取群组最后活动时间


  // 从数据库加载用户关联信息


  // 关联读经用户


  // 向后兼容：委托到导入的函数


  // 取消关联读经用户


  // 获取统计报告


  // 检查连接状态


  // 暴露统一连接状态，区分 qr_ready 与 ready_for_send


  // 检查连接健康状态
  // 启动保活机制


  // 停止保活机制


  // 重连补扫已删除：离线期间同步到的群消息仍走实时消息事件，禁止再批量扫描旧消息。


  // 处理群组更新


  // 获取二维码


  // 重置连接（删除认证文件并重新连接）










  // 队列处理


  // 发送消息（入队，自动唤醒）


  // 尝试将LID格式转换为标准JID格式


  // 解析目标 JID（支持回退机制）


  // 查找联系人的电话号码 JID


  // 直接发送消息（内部方法）


  // 重连方法


  // 从多个数据源构建 JID/LID → 姓名映射，用于补齐联系人姓名


  // 判断名称是否为纯数字（即未获取到真实姓名）


  // 保存联系人和群组信息到本地（带防抖优化）


  // 加载持久化的 pushName 缓存


  // 持久化 pushName 缓存到文件


  // 辅助方法：延时


  // 编码处理函数：确保消息编码正确


  // 向后兼容：委托到导入的函数


  // 向后兼容：委托到导入的函数


  // 获取联系人列表


  // 将 Baileys 原始消息格式转为统一结构


  // 按需获取聊天记录（双路径：store 优先 → 协议层兜底）


  // 标记消息为已读（存储最后读取的消息ID）


  // 获取最后已读消息ID


  // 增量获取消息（获取自上次标记后的新消息）


  // 获取所有群组的最新消息


}

const serviceDependencies = {
  baileys,
  path,
  fs,
  qrcodeTerminal,
  normalizeJid,
  normalizePhoneForMapping,
  formatPhoneNumber,
  isLidFormat,
  buildUserLookupMap,
  refreshConnectionActivity,
  resolvePreferredGroupMemberSnapshot,
  registry,
  messageBus,
  BusEvents,
  resolveOperationalDayWindow,
  shiftOperationalDate,
  recomputeUserStateFromRecordChange,
  MAX_HISTORY_MESSAGES,
  MAX_MENTION_STATS_ENTRIES,
  MAX_SEND_QUEUE_SIZE,
  MAX_PUSH_NAME_CACHE_SIZE,
  MAX_LID_PHONE_CACHE_SIZE,
  MAX_GROUP_CACHE_SIZE,
  createDeliveryError,
  assertValidSendOptions,
  createQueueDeadlineError,
  createConfirmedNotSentError,
  waitForOperationUntilDeadline,
  isSendTimeoutError,
  isRetryableSendConnectionError,
  waitForSendResult,
  scheduleDeadline,
  trimMapToSize,
  localDbModule,
  db,
  detectAndSave,
  buildStatistics,
  filterUsersByGroupMembership,
  appendAutoCheckinAuditLog,
  makeWASocket,
  Browsers,
  DisconnectReason,
  useMultiFileAuthState,
  makeInMemoryStore,
};

Object.assign(
  EnhancedWhatsAppService.prototype,
  createConnectionControllerMethods(serviceDependencies),
  createMessageEventMapperMethods(serviceDependencies),
  createCheckinEventPublisherMethods(serviceDependencies),
  createStatisticsSenderMethods(serviceDependencies),
  createIdentityMappingMethods(serviceDependencies),
  createHistoryCacheMethods(serviceDependencies),
  createDeliveryControllerMethods(serviceDependencies),
);

// 创建并导出全局实例（单例模式）
let instance = null;

function getWhatsAppService() {
  if (!instance) {
    instance = new EnhancedWhatsAppService();
  }
  return instance;
}

export default getWhatsAppService();
