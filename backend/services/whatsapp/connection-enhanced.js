import cron from 'node-cron';
import EventEmitter from 'events';
import { setTimeout as sleep } from 'timers/promises';
import { DisconnectReason } from 'baileys';

import logger from '../../observability/logger/index.js';
import { incrementCounter } from '../../observability/metrics/counter.js';
import { sendAlert } from '../../observability/alerts/notifier.js';

const statusEmitter = new EventEmitter();

const DEFAULT_HEARTBEAT_INTERVAL = parseInt(process.env.WHATSAPP_HEARTBEAT_MS ?? '300000', 10); // 5min
const RETRY_BASE_MS = parseInt(process.env.WHATSAPP_RETRY_BASE_MS ?? '1000', 10);
const MAX_RETRY_ATTEMPTS = parseInt(process.env.WHATSAPP_MAX_RETRY ?? '10', 10);
const MAX_BACKOFF_MS = parseInt(process.env.WHATSAPP_MAX_BACKOFF_MS ?? '600000', 10); // 10min

let serviceInstance = null;
let injectedDeps = null;
let heartbeatTimer = null;
let reconnecting = false;
let connectPromise = null;
let currentSocket = null;
let detachConnectionListener = null;
let intentionalDisconnect = false; // 标记是否为有意断开

function getStatusCode(error) {
  return error?.output?.statusCode;
}

function isLoggedOutError(error) {
  return getStatusCode(error) === DisconnectReason.loggedOut;
}

function computeBackoffMs(attempt) {
  const exponent = Math.min(MAX_BACKOFF_MS, RETRY_BASE_MS * (2 ** Math.max(0, attempt)));
  const jittered = Math.floor(exponent * (0.5 + Math.random() * 0.5));
  return Math.max(RETRY_BASE_MS, jittered);
}

const handleConnectionUpdate = async (update) => {
  if (update.connection === 'close') {
    const reason = update.lastDisconnect?.error?.message;
    logger.warn('[WhatsApp] Connection closed', { reason, intentional: intentionalDisconnect });
    incrementCounter('whatsapp_connection_closed_total');

    // 只有非有意断开才尝试重连
    if (!intentionalDisconnect) {
      await attemptReconnect(update.lastDisconnect?.error);
    } else {
      // 重置有意断开标志
      intentionalDisconnect = false;
    }
  }
  if (update.connection === 'open') {
    onConnected();
    intentionalDisconnect = false; // 连接成功后重置标志
  }
};

const connectionState = {
  status: 'disconnected', // 'connecting' | 'connected' | 'disconnected'
  since: null,
  lastHeartbeat: null,
  reconnectAttempts: 0,
  lastError: null
};

const updateState = (partial) => {
  Object.assign(connectionState, partial);
  statusEmitter.emit('status', { ...connectionState });
};

const resetHeartbeat = () => {
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  heartbeatTimer = setTimeout(async () => {
    try {
      const service = await ensureConnected();
      if (!service.isConnected()) throw new Error('Heartbeat detected offline state');
      connectionState.lastHeartbeat = Date.now();
      incrementCounter('whatsapp_heartbeat_success_total');
    } catch (err) {
      incrementCounter('whatsapp_heartbeat_failure_total');
      logger.warn('[WhatsApp] Heartbeat failed', { error: err.message });
      try {
        await attemptReconnect(err);
      } catch (reconnectError) {
        logger.error('[WhatsApp] Heartbeat reconnect failed', { error: reconnectError.message });
      }
    } finally {
      // Always reset heartbeat regardless of success/failure
      resetHeartbeat();
    }
  }, DEFAULT_HEARTBEAT_INTERVAL);
};

/**
 * 动态导入增强 WhatsApp 服务并保持单例
 */
export async function getService() {
  if (!serviceInstance) {
    // 使用相对路径和import.meta.url实现跨平台兼容
    const moduleUrl = new URL('../../../api/whatsapp-enhanced.js', import.meta.url);
    const module = await import(moduleUrl.href);
    serviceInstance = module.default || module;
    patchServiceConnect(serviceInstance);
    attachServiceHandlers(serviceInstance);
  }
  return serviceInstance;
}

function patchServiceConnect(service) {
  if (service.__connectionEnhancedPatched) return;
  const originalConnect = service.connect.bind(service);
  service.connect = async (...args) => {
    const result = await originalConnect(...args);
    attachServiceHandlers(service);
    return result;
  };
  service.__connectionEnhancedPatched = true;
}

function attachServiceHandlers(service) {
  const sock = service?.sock;
  if (!sock?.ev) return false;
  if (currentSocket === sock) return true;

  if (detachConnectionListener) {
    detachConnectionListener();
    detachConnectionListener = null;
  }

  sock.ev.on('connection.update', handleConnectionUpdate);
  detachConnectionListener = () => {
    if (typeof sock.ev.off === 'function') {
      sock.ev.off('connection.update', handleConnectionUpdate);
    } else if (typeof sock.ev.removeListener === 'function') {
      sock.ev.removeListener('connection.update', handleConnectionUpdate);
    }
    if (currentSocket === sock) currentSocket = null;
  };

  currentSocket = sock;
  return true;
}

/**
 * 依赖注入（db、reportParser、scheduler 等）
 */
export async function injectDependencies(deps = {}) {
  const service = await getService();
  injectedDeps = { ...(injectedDeps || {}), ...deps };

  if (deps.readingReportParser) {
    service.readingReportParser = deps.readingReportParser;
  }
  if (deps.messageScheduler) {
    deps.messageScheduler.setDependencies(service, deps.db);
  }
  if (deps.autoCheckinService) {
    deps.autoCheckinService.setDependencies(deps.db, service);
  }
}

/**
 * 确保连接（可传入强制重连 flag）
 */
let autoDisconnectTimer = null;

export async function ensureConnected(force = false) {
  const service = await getService();
  attachServiceHandlers(service);

  if (!service.isConnected() || force) {
    await connectWithRetry(service);

    // 清除旧的自动断开定时器
    if (autoDisconnectTimer) {
      clearTimeout(autoDisconnectTimer);
    }

    // 15分钟后自动断开
    autoDisconnectTimer = setTimeout(async () => {
      try {
        if (service.isConnected()) {
          console.log('⏰ 15分钟连接窗口结束，自动断开');
          await disconnect();
        }
      } catch (error) {
        console.error('❌ 自动断开失败:', error);
      }
    }, 15 * 60 * 1000);
  }

  return service;
}

async function connectWithRetry(service) {
  if (reconnecting) return service;
  reconnecting = true;

  let attempt = 0;
  let delay = 1000;

  updateState({ status: 'connecting', since: Date.now(), reconnectAttempts: attempt });

  while (attempt < (parseInt(process.env.WHATSAPP_MAX_RETRY ?? '10', 10))) {
    try {
      logger.info('[WhatsApp] Attempting to connect', { attempt: attempt + 1 });
      await service.connect();
      onConnected();
      reconnecting = false;
      return service;
    } catch (err) {
      attempt += 1;
      connectionState.reconnectAttempts = attempt;
      connectionState.lastError = err.message;
      incrementCounter('whatsapp_connection_retry_total');
      logger.error('[WhatsApp] Connect failed', { attempt, error: err.message });
      await sleep(Math.min(delay, MAX_BACKOFF_MS));
      delay *= 2; // 指数退避
    }
  }

  reconnecting = false;
  const error = new Error('WhatsApp connection failed after retries');
  updateState({ status: 'disconnected', lastError: error.message });
  await sendAlert({
    title: 'WhatsApp 连接失败',
    message: error.message,
    severity: 'critical',
    metadata: { attempts: connectionState.reconnectAttempts }
  });
  throw error;
}

async function attemptReconnect(lastError) {
  if (reconnecting) return;
  updateState({ status: 'disconnected', lastError: lastError?.message });
  incrementCounter('whatsapp_connection_reconnect_total');
  await sendAlert({
    title: 'WhatsApp 断开，尝试重连',
    message: lastError?.message || '未知原因',
    severity: 'warning'
  });
  await ensureConnected(true);
}

function onConnected() {
  updateState({ status: 'connected', since: Date.now(), reconnectAttempts: 0, lastError: null });
  incrementCounter('whatsapp_connection_success_total');
  resetHeartbeat();
}

/**
 * 主动断开连接
 */
export async function disconnect() {
  if (!serviceInstance) return;
  try {
    // 标记为有意断开
    intentionalDisconnect = true;
    await serviceInstance.sock?.end();
  } finally {
    updateState({ status: 'disconnected', since: Date.now() });
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
  }
}

/**
 * 注册定时连接/断开任务
 */
export function scheduleConnectionWindows(windows = [], timezone = 'Asia/Shanghai') {
  windows.forEach(({ connectAt, disconnectAt }) => {
    if (connectAt) {
      cron.schedule(connectAt, async () => {
        try {
          console.log(`[WhatsApp] 定时连接任务: ${connectAt}`);
          await ensureConnected();
        } catch (err) {
          console.error('[WhatsApp] 连接任务失败:', err);
        }
      }, { timezone });
    }
    if (disconnectAt) {
      cron.schedule(disconnectAt, async () => {
        try {
          console.log(`[WhatsApp] 定时断开任务: ${disconnectAt}`);
          await disconnect();
        } catch (err) {
          console.error('[WhatsApp] 断开任务失败:', err);
        }
      }, { timezone });
    }
  });
}

// 状态查询
export function getConnectionStatus() {
  return { ...connectionState };
}

// 监听状态变化
export function onStatusChange(listener) {
  statusEmitter.on('status', listener);
  return () => statusEmitter.off('status', listener);
}