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
let serviceInitPromise = null;
let heartbeatTimer = null;
let reconnecting = false;
let currentSocket = null;
let detachConnectionListener = null;
let intentionalDisconnect = false;

let disconnectRetryPromise = null;
let disconnectRetryAbortId = 0;

const MAX_DISCONNECT_RETRIES = 3;

const NON_RETRYABLE_CODES = new Set([
  DisconnectReason.loggedOut,           // 401
  DisconnectReason.forbidden,           // 403
  DisconnectReason.badSession,          // 500
  DisconnectReason.connectionReplaced,  // 440
  405,                                  // Connection Failure / session invalid
]);

function getStatusCode(error) {
  return error?.output?.statusCode;
}

function computeBackoffMs(attempt) {
  const exponent = Math.min(MAX_BACKOFF_MS, RETRY_BASE_MS * (2 ** Math.max(0, attempt)));
  const jittered = Math.floor(exponent * (0.5 + Math.random() * 0.5));
  return Math.max(RETRY_BASE_MS, jittered);
}

const handleConnectionUpdate = async (update) => {
  if (update.connection === 'connecting') {
    updateState({
      phase: update.qr ? 'qr_ready' : 'connecting',
      since: Date.now(),
      lastError: null
    });
  }

  if (update.qr) {
    updateState({ phase: 'qr_ready', since: Date.now(), lastError: null });
  }

  if (update.connection === 'close') {
    const error = update.lastDisconnect?.error;
    const reason = error?.message;
    const statusCode = getStatusCode(error);
    logger.warn('[WhatsApp] Connection closed', { reason, statusCode, intentional: intentionalDisconnect });
    incrementCounter('whatsapp_connection_closed_total');

    if (heartbeatTimer) { clearTimeout(heartbeatTimer); heartbeatTimer = null; }

    if (intentionalDisconnect) {
      intentionalDisconnect = false;
      disconnectRetryAbortId++; // 中止任何正在进行的重试
      return;
    }

    updateState({ phase: 'disconnected', since: Date.now(), lastError: reason });

    if (NON_RETRYABLE_CODES.has(statusCode)) {
      disconnectRetryAbortId++;
      await sendAlert({
        title: 'WhatsApp 连接已终止',
        message: reason || `断开原因码: ${statusCode}，请重新扫码登录`,
        severity: 'critical',
      });
      return;
    }

    // 可重试断线：后台指数退避重试，不通知用户
    if (disconnectRetryPromise) return; // 已有重试在进行
    const abortId = ++disconnectRetryAbortId;

    const service = serviceInstance;
    if (!service) return;

    disconnectRetryPromise = (async () => {
      for (let attempt = 1; attempt <= MAX_DISCONNECT_RETRIES; attempt++) {
        const delayMs = Math.min(computeBackoffMs(attempt - 1), MAX_BACKOFF_MS);
        logger.info(`[WhatsApp] 断线重试 ${attempt}/${MAX_DISCONNECT_RETRIES}，等待 ${delayMs}ms`);
        await sleep(delayMs);

        if (disconnectRetryAbortId !== abortId) {
          logger.info('[WhatsApp] 断线重试已中止（新断线或有意断开）');
          return;
        }

        try {
          await service.connect();
          attachServiceHandlers(service);
          syncPhaseFromService(service, { reconnectAttempts: attempt });
          logger.info('[WhatsApp] 断线重试成功');
          return;
        } catch (err) {
          const errCode = getStatusCode(err);
          if (NON_RETRYABLE_CODES.has(errCode)) {
            if (disconnectRetryAbortId === abortId) {
              await sendAlert({
                title: 'WhatsApp 连接已终止',
                message: err.message || `断开原因码: ${errCode}，请重新扫码登录`,
                severity: 'critical',
              });
            }
            return;
          }
          logger.warn(`[WhatsApp] 断线重试 ${attempt} 失败`, { error: err.message });
        }
      }

      if (disconnectRetryAbortId !== abortId) return;
      if (heartbeatTimer) { clearTimeout(heartbeatTimer); heartbeatTimer = null; }
      await sendAlert({
        title: 'WhatsApp 断线，无法重连',
        message: `重试 ${MAX_DISCONNECT_RETRIES} 次后仍无法连接，请手动重新扫码`,
        severity: 'critical',
      });
    })().catch(err => logger.error('[WhatsApp] 断线重试异常', { error: err.message }))
      .finally(() => {
        // 仅当此次重试仍是最新一次时才清空（防止覆盖新启动的重试）
        if (disconnectRetryAbortId === abortId) disconnectRetryPromise = null;
      });
  }

  if (update.connection === 'open') {
    disconnectRetryAbortId++; // 中止任何正在进行的重试
    disconnectRetryPromise = null;
    onConnected();
    intentionalDisconnect = false;
  }
};

const connectionState = {
  status: 'disconnected', // 'connecting' | 'connected' | 'disconnected'
  phase: 'disconnected', // 'disconnected' | 'connecting' | 'qr_ready' | 'ready_for_send'
  since: null,
  lastHeartbeat: null,
  reconnectAttempts: 0,
  lastError: null
};

const phaseToStatus = (phase) => {
  if (phase === 'ready_for_send') return 'connected';
  if (phase === 'disconnected') return 'disconnected';
  return 'connecting';
};

const statusToPhase = (status) => {
  if (status === 'connected') return 'ready_for_send';
  if (status === 'disconnected') return 'disconnected';
  return 'connecting';
};

const updateState = (partial) => {
  const normalized = { ...partial };

  if (Object.prototype.hasOwnProperty.call(normalized, 'phase') && !Object.prototype.hasOwnProperty.call(normalized, 'status')) {
    normalized.status = phaseToStatus(normalized.phase);
  }

  if (Object.prototype.hasOwnProperty.call(normalized, 'status') && !Object.prototype.hasOwnProperty.call(normalized, 'phase')) {
    normalized.phase = statusToPhase(normalized.status);
  }

  Object.assign(connectionState, normalized);
  statusEmitter.emit('status', { ...connectionState });
};

const resetHeartbeat = () => {
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  heartbeatTimer = setTimeout(async () => {
    try {
      if (!serviceInstance?.isConnected()) throw new Error('Heartbeat detected offline state');
      connectionState.lastHeartbeat = Date.now();
      incrementCounter('whatsapp_heartbeat_success_total');
      resetHeartbeat(); // 仅成功时继续调度
    } catch (err) {
      incrementCounter('whatsapp_heartbeat_failure_total');
      logger.warn('[WhatsApp] Heartbeat failed', { error: err.message });
      // 心跳失败时主动触发断线重试（Baileys 不一定会发出 close 事件）
      handleConnectionUpdate({
        connection: 'close',
        lastDisconnect: { error: err }
      });
    }
  }, DEFAULT_HEARTBEAT_INTERVAL);
};

/**
 * 动态导入增强 WhatsApp 服务并保持单例
 */
export async function getService() {
  if (serviceInstance) return serviceInstance;
  if (!serviceInitPromise) {
    serviceInitPromise = (async () => {
      const moduleUrl = new URL('../../../api/whatsapp-enhanced.js', import.meta.url);
      const module = await import(moduleUrl.href);
      serviceInstance = module.default || module;
      patchServiceConnect(serviceInstance);
      attachServiceHandlers(serviceInstance);
    })().finally(() => { serviceInitPromise = null; });
  }
  await serviceInitPromise;
  return serviceInstance;
}

function syncPhaseFromService(service, { reconnectAttempts } = {}) {
  if (!service) return;

  const serviceState = typeof service.getConnectionStatus === 'function'
    ? service.getConnectionStatus()
    : null;

  const phase = serviceState?.phase
    || (service.isConnected?.()
      ? 'ready_for_send'
      : (service.getQRCode?.() ? 'qr_ready' : 'connecting'));

  if (phase === 'ready_for_send') {
    onConnected();
    return;
  }

  updateState({
    phase,
    since: Date.now(),
    reconnectAttempts: typeof reconnectAttempts === 'number' ? reconnectAttempts : connectionState.reconnectAttempts,
    lastError: null
  });
}

function patchServiceConnect(service) {
  if (service.__connectionEnhancedPatched) return;
  const originalConnect = service.connect.bind(service);
  service.connect = async (...args) => {
    const result = await originalConnect(...args);
    attachServiceHandlers(service);
    syncPhaseFromService(service);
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

  updateState({ phase: 'connecting', since: Date.now(), reconnectAttempts: attempt });

  while (attempt < MAX_RETRY_ATTEMPTS) {
    try {
      logger.info('[WhatsApp] Attempting to connect', { attempt: attempt + 1 });
      await service.connect();
      attachServiceHandlers(service);
      syncPhaseFromService(service, { reconnectAttempts: attempt });
      reconnecting = false;
      return service;
    } catch (err) {
      attempt += 1;
      connectionState.reconnectAttempts = attempt;
      connectionState.lastError = err.message;
      incrementCounter('whatsapp_connection_retry_total');
      logger.error('[WhatsApp] Connect failed', { attempt, error: err.message });
      if (NON_RETRYABLE_CODES.has(getStatusCode(err))) {
        reconnecting = false;
        updateState({ phase: 'disconnected', lastError: err.message });
        await sendAlert({
          title: 'WhatsApp 连接已终止',
          message: err.message || `连接失败，请重新扫码登录`,
          severity: 'critical',
        });
        throw err;
      }
      await sleep(Math.min(delay, MAX_BACKOFF_MS));
      delay *= 2; // 指数退避
    }
  }

  reconnecting = false;
  const error = new Error('WhatsApp connection failed after retries');
  updateState({ phase: 'disconnected', lastError: error.message });
  await sendAlert({
    title: 'WhatsApp 连接失败',
    message: error.message,
    severity: 'critical',
    metadata: { attempts: connectionState.reconnectAttempts }
  });
  throw error;
}

function onConnected() {
  updateState({ phase: 'ready_for_send', since: Date.now(), reconnectAttempts: 0, lastError: null });
  incrementCounter('whatsapp_connection_success_total');
  resetHeartbeat();
}

/**
 * 主动断开连接
 */
export async function disconnect() {
  if (!serviceInstance) return;
  intentionalDisconnect = true;
  try {
    await serviceInstance.sock?.end();
  } catch (err) {
    intentionalDisconnect = false; // 若 end() 抛出，重置标志避免下次 close 被静默
    throw err;
  } finally {
    // 无 socket 时不会有 close 事件，确保标志被重置
    if (!serviceInstance.sock) intentionalDisconnect = false;
    if (autoDisconnectTimer) { clearTimeout(autoDisconnectTimer); autoDisconnectTimer = null; }
    updateState({ phase: 'disconnected', since: Date.now() });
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
  return {
    ...connectionState,
    connected: connectionState.phase === 'ready_for_send',
    qrReady: connectionState.phase === 'qr_ready',
    isConnecting: connectionState.phase === 'connecting' || connectionState.phase === 'qr_ready'
  };
}

// 监听状态变化
export function onStatusChange(listener) {
  statusEmitter.on('status', listener);
  return () => statusEmitter.off('status', listener);
}