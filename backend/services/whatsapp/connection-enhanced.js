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
const DEFAULT_IDLE_DISCONNECT_MS = parseInt(process.env.WHATSAPP_IDLE_DISCONNECT_MS ?? '600000', 10); // 10min
const DEFAULT_MANUAL_LEASE_MS = parseInt(process.env.WHATSAPP_MANUAL_LEASE_MS ?? '1800000', 10); // 30min

let serviceInstance = null;
let serviceInitPromise = null;
let heartbeatTimer = null;
let reconnecting = false;
let currentSocket = null;
let detachConnectionListener = null;
let intentionalDisconnect = false;

let disconnectRetryPromise = null;
let disconnectRetryAbortId = 0;
let idleDisconnectTimer = null;
let leaseSequence = 0;
const activeLeases = new Map();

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

function getLeaseCount() {
  return activeLeases.size;
}

function clearIdleDisconnectTimer() {
  if (idleDisconnectTimer) {
    clearTimeout(idleDisconnectTimer);
    idleDisconnectTimer = null;
  }
}

function touchActivity(source = 'unknown') {
  const now = Date.now();
  updateState({ lastActivityAt: now, idleDisconnectAt: null });
  logger.info('[WhatsApp] 活动时间已刷新', { source, activeLeases: getLeaseCount() });
}

function scheduleIdleDisconnect(reason = 'idle') {
  clearIdleDisconnectTimer();

  if (getLeaseCount() > 0) {
    updateState({ idleDisconnectAt: null });
    return;
  }

  const idleDisconnectAt = Date.now() + DEFAULT_IDLE_DISCONNECT_MS;
  updateState({ idleDisconnectAt });
  idleDisconnectTimer = setTimeout(async () => {
    if (getLeaseCount() > 0) {
      updateState({ idleDisconnectAt: null });
      return;
    }
    if (!serviceInstance?.isConnected?.()) {
      updateState({ idleDisconnectAt: null });
      return;
    }

    try {
      logger.info('[WhatsApp] 空闲断开触发', { reason, idleMs: DEFAULT_IDLE_DISCONNECT_MS });
      await disconnect({ reason: 'idle-timeout' });
    } catch (error) {
      logger.warn('[WhatsApp] 空闲断开失败', { reason: error.message });
    }
  }, DEFAULT_IDLE_DISCONNECT_MS);
}

function acquireConnectionLease(reason = 'general', { ttlMs = null, metadata = null } = {}) {
  clearIdleDisconnectTimer();
  const leaseId = `lease-${++leaseSequence}`;
  const createdAt = Date.now();
  const expiresAt = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
    ? createdAt + Number(ttlMs)
    : null;

  const leaseRecord = {
    leaseId,
    reason,
    metadata,
    createdAt,
    expiresAt,
  };
  activeLeases.set(leaseId, leaseRecord);
  updateState({ activeLeaseCount: getLeaseCount(), idleDisconnectAt: null });
  touchActivity(`lease:${reason}`);

  if (expiresAt) {
    leaseRecord.timer = setTimeout(() => {
      releaseConnectionLease(leaseId, 'lease-expired');
    }, Math.max(1, expiresAt - Date.now()));
  }

  logger.info('[WhatsApp] 已申请连接使用权', { leaseId, reason, activeLeases: getLeaseCount(), expiresAt });
  return leaseId;
}

function releaseConnectionLease(leaseId, releaseReason = 'completed') {
  const leaseRecord = activeLeases.get(leaseId);
  if (!leaseRecord) return false;

  if (leaseRecord.timer) {
    clearTimeout(leaseRecord.timer);
  }
  activeLeases.delete(leaseId);
  updateState({ activeLeaseCount: getLeaseCount() });
  logger.info('[WhatsApp] 已释放连接使用权', {
    leaseId,
    reason: leaseRecord.reason,
    releaseReason,
    activeLeases: getLeaseCount(),
  });
  scheduleIdleDisconnect(releaseReason);
  return true;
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
    clearIdleDisconnectTimer();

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

    // 可重试断线：后台指数退避重试
    if (disconnectRetryPromise) return;
    const abortId = ++disconnectRetryAbortId;

    const service = serviceInstance;
    if (!service) return;

    disconnectRetryPromise = (async () => {
      for (let attempt = 1; attempt <= MAX_DISCONNECT_RETRIES; attempt++) {
        const delayMs = Math.min(computeBackoffMs(attempt - 1), MAX_BACKOFF_MS);
        logger.info(`[WhatsApp] 断线重试 ${attempt}/${MAX_DISCONNECT_RETRIES}，等待 ${delayMs}ms`);

        if (attempt === 1) {
          await sendAlert({
            title: 'WhatsApp 连接断开',
            message: `检测到连接断开，正在尝试重连（${attempt}/${MAX_DISCONNECT_RETRIES}）`,
            severity: 'warning',
          });
        }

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
          await sendAlert({
            title: 'WhatsApp 重连成功',
            message: `第 ${attempt} 次重试成功，连接已恢复`,
            severity: 'info',
          });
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
  lastActivityAt: null,
  idleDisconnectAt: null,
  activeLeaseCount: 0,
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
export async function ensureConnected(force = false, options = {}) {
  const service = await getService();
  attachServiceHandlers(service);

  const reason = options.reason || (force ? 'force-connect' : 'general');
  const leaseId = acquireConnectionLease(reason, {
    ttlMs: options.ttlMs ?? null,
    metadata: options.metadata ?? null,
  });

  try {
    if (!service.isConnected() || force) {
      await connectWithRetry(service);
    } else {
      touchActivity(`ensureConnected:${reason}`);
      scheduleIdleDisconnect('ensure-connected');
    }

    return service;
  } catch (error) {
    releaseConnectionLease(leaseId, 'ensure-connected-failed');
    throw error;
  }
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
  const now = Date.now();
  updateState({
    phase: 'ready_for_send',
    since: now,
    reconnectAttempts: 0,
    lastError: null,
    lastActivityAt: now,
  });
  incrementCounter('whatsapp_connection_success_total');
  resetHeartbeat();
  scheduleIdleDisconnect('connected');
}

/**
 * 主动断开连接
 */
export function refreshConnectionActivity(source = 'manual-refresh') {
  touchActivity(source);
  scheduleIdleDisconnect(source);
}

export function releaseConnection(reasonOrLeaseId = 'general') {
  let released = false;

  if (activeLeases.has(reasonOrLeaseId)) {
    released = releaseConnectionLease(reasonOrLeaseId, 'explicit-release');
  } else {
    for (const [leaseId, lease] of activeLeases.entries()) {
      if (lease.reason === reasonOrLeaseId) {
        released = releaseConnectionLease(leaseId, 'explicit-release') || released;
      }
    }
  }

  if (!released) {
    scheduleIdleDisconnect('explicit-release-miss');
  }
  return released;
}

export async function disconnect(options = {}) {
  if (!serviceInstance) return;
  intentionalDisconnect = true;
  clearIdleDisconnectTimer();
  try {
    if (options.logout && typeof serviceInstance.sock?.logout === 'function') {
      await serviceInstance.sock.logout();
    } else {
      await serviceInstance.sock?.end();
    }
  } catch (err) {
    intentionalDisconnect = false;
    throw err;
  } finally {
    if (!serviceInstance.sock) intentionalDisconnect = false;
    updateState({ phase: 'disconnected', since: Date.now(), idleDisconnectAt: null });
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
    activeLeases.clear();
    updateState({ activeLeaseCount: 0 });
  }
}

/**
 * 注册定时连接/断开任务
 */
export function scheduleConnectionWindows() {
  logger.info('[WhatsApp] 已禁用固定连接窗口，改为按需连接 + 空闲断开');
  return [];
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