import { setTimeout as sleep } from 'timers/promises';
import { DisconnectReason } from 'baileys';

import logger from '../../observability/logger/index.js';
import { incrementCounter } from '../../observability/metrics/counter.js';
import { sendAlert } from '../../observability/alerts/notifier.js';

const DEFAULT_HEARTBEAT_INTERVAL = parseInt(process.env.WHATSAPP_HEARTBEAT_MS ?? '300000', 10); // 5min
const RETRY_BASE_MS = parseInt(process.env.WHATSAPP_RETRY_BASE_MS ?? '1000', 10);
const MAX_RETRY_ATTEMPTS = parseInt(process.env.WHATSAPP_MAX_RETRY ?? '10', 10);
const MAX_BACKOFF_MS = parseInt(process.env.WHATSAPP_MAX_BACKOFF_MS ?? '600000', 10); // 10min
// M10: lease 默认 TTL 安全网，防止调用方崩溃/忘记 release 导致的连接泄漏。
// 调用方仍可通过 options.ttlMs 显式指定（如 whatsapp-ops 的 30min 手动连接），
// 或传 ttlMs: 0 完全禁用 TTL（极少情况）。
const DEFAULT_LEASE_TTL_MS = parseInt(process.env.WHATSAPP_DEFAULT_LEASE_TTL_MS ?? '300000', 10); // 5min

let serviceInstance = null;
let serviceInitPromise = null;
let heartbeatTimer = null;
let connectPromise = null;
let currentSocket = null;
let detachConnectionListener = null;
let intentionalDisconnect = false;

let disconnectRetryPromise = null;
let disconnectRetryAbortId = 0;
let idleDisconnectTimer = null;
let leaseSequence = 0;
const activeLeases = new Map();

let recoveryProbeTimer = null;

// P1-3：断线重连预算改为 env 可配，默认由 3 提升至 10，退避沿用现有指数+抖动逻辑。
const MAX_DISCONNECT_RETRIES = parseInt(process.env.WHATSAPP_DISCONNECT_MAX_RETRIES ?? '10', 10);
// P1-3：重试彻底放弃后，启动低频恢复探测定时器，避免连接"死透"。
const RECOVERY_PROBE_MS = parseInt(process.env.WHATSAPP_RECOVERY_PROBE_MS ?? '300000', 10); // 5min

const NON_RETRYABLE_CODES = new Set([
  DisconnectReason.loggedOut,           // 401
  DisconnectReason.forbidden,           // 403
  DisconnectReason.connectionReplaced,  // 440
  405,                                  // Connection Failure / session invalid
]);

const NON_RETRYABLE_REASON_PATTERN = /\b(conflict|replaced|logged\s*out|bad\s*session)\b/i;

function getStatusCode(error) {
  return error?.output?.statusCode;
}

function isNonRetryableError(error) {
  const statusCode = getStatusCode(error);
  if (NON_RETRYABLE_CODES.has(statusCode)) return true;
  if (statusCode === DisconnectReason.badSession) {
    return NON_RETRYABLE_REASON_PATTERN.test(String(error?.message || ''));
  }
  return false;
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

// P1-3：清除恢复探测定时器。
function clearRecoveryProbeTimer() {
  if (recoveryProbeTimer) {
    clearInterval(recoveryProbeTimer);
    recoveryProbeTimer = null;
  }
}

// P1-3：后台重试彻底放弃后启动低频恢复探测。
// 与后台重试循环互斥：仅在重试已放弃（disconnectRetryPromise 已清空）后才启动，
// 探测到未连接时重新走 connect 流程；恢复成功或有意断开时清除。
function startRecoveryProbe() {
  if (recoveryProbeTimer) return; // 幂等，避免重复调度
  if (!Number.isFinite(RECOVERY_PROBE_MS) || RECOVERY_PROBE_MS <= 0) return;

  logger.info('[WhatsApp] 启动断线恢复探测', { intervalMs: RECOVERY_PROBE_MS });
  recoveryProbeTimer = setInterval(async () => {
    // 有意断开或后台重试正在进行时不介入，避免并发互踩
    if (intentionalDisconnect || disconnectRetryPromise) return;

    const service = serviceInstance;
    if (!service) return;
    if (service.isConnected?.()) {
      clearRecoveryProbeTimer();
      return;
    }

    logger.info('[WhatsApp] 恢复探测：检测到未连接，尝试重新连接');
    try {
      await service.connect();
      attachServiceHandlers(service);
      syncPhaseFromService(service);
      if (service.isConnected?.()) {
        logger.info('[WhatsApp] 恢复探测：重连成功');
        clearRecoveryProbeTimer();
        await sendAlert({
          title: 'WhatsApp 连接已自愈',
          message: '恢复探测重连成功，连接已恢复',
          severity: 'info',
        });
      }
    } catch (err) {
      logger.warn('[WhatsApp] 恢复探测重连失败，将在下个周期重试', { error: err.message });
    }
  }, RECOVERY_PROBE_MS);

  if (typeof recoveryProbeTimer.unref === 'function') {
    recoveryProbeTimer.unref();
  }
}

function touchActivity(source = 'unknown') {
  const now = Date.now();
  updateState({ lastActivityAt: now, idleDisconnectAt: null });
  logger.info('[WhatsApp] 活动时间已刷新', { source, activeLeases: getLeaseCount() });
}

// 持续在线策略：不再因空闲而主动断开，保持长连接以避免消息漏收
function scheduleIdleDisconnect(_reason = 'idle') {
  clearIdleDisconnectTimer();
  updateState({ idleDisconnectAt: null });
}

function acquireConnectionLease(reason = 'general', { ttlMs, metadata = null } = {}) {
  clearIdleDisconnectTimer();
  const leaseId = `lease-${++leaseSequence}`;
  const createdAt = Date.now();
  const resolvedTtlMs = ttlMs === undefined || ttlMs === null ? DEFAULT_LEASE_TTL_MS : Number(ttlMs);
  const expiresAt = Number.isFinite(resolvedTtlMs) && resolvedTtlMs > 0
    ? createdAt + resolvedTtlMs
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
      clearRecoveryProbeTimer(); // 有意断开时不再自动恢复
      return;
    }

    updateState({ phase: 'disconnected', since: Date.now(), lastError: reason });

    if (isNonRetryableError(error)) {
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
    // 后台重试循环即将接管，先停掉恢复探测避免并发互踩
    clearRecoveryProbeTimer();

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
          if (isNonRetryableError(err)) {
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
      // P1-3：放弃后显式告警，并启动低频恢复探测，避免连接永久"死透"
      await sendAlert({
        title: 'WhatsApp 断线，无法重连',
        message: `重试 ${MAX_DISCONNECT_RETRIES} 次后仍无法连接，已进入低频恢复探测（每 ${Math.round(RECOVERY_PROBE_MS / 60000)} 分钟）`,
        severity: 'error',
      });
      startRecoveryProbe();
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
      const module = await import('../../../api/whatsapp-enhanced.js');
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
 * 依赖注入（db、scheduler 等）
 */
export async function injectDependencies(deps = {}) {
  const service = await getService();

  if (deps.messageScheduler) {
    deps.messageScheduler.setDependencies(service, deps.db);
  }
  if (deps.autoCheckinService) {
    deps.autoCheckinService.setDependencies(deps.db, service);
  }
}

function createConnectionLeaseHandle(service, leaseId) {
  return Object.freeze({
    service,
    leaseId,
    release(releaseReason = 'lease-handle-release') {
      return releaseConnectionLease(leaseId, releaseReason);
    },
  });
}

/**
 * 确保连接并返回本次调用独占的 lease handle。
 * 新的并发调用方应在 finally 中调用 handle.release()，避免按 reason 误释放其他调用的 lease。
 */
export async function ensureConnectedWithLease(force = false, options = {}) {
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

    return createConnectionLeaseHandle(service, leaseId);
  } catch (error) {
    releaseConnectionLease(leaseId, 'ensure-connected-failed');
    throw error;
  }
}

/**
 * 旧版兼容入口：仍返回 service。
 * 旧调用方可继续使用 releaseConnection(reason)，但每次只会释放一个同 reason lease。
 */
export async function ensureConnected(force = false, options = {}) {
  const leaseHandle = await ensureConnectedWithLease(force, options);
  return leaseHandle.service;
}

async function connectWithRetry(service) {
  if (connectPromise) return connectPromise;
  connectPromise = runConnectWithRetry(service).finally(() => {
    connectPromise = null;
  });
  return connectPromise;
}

async function runConnectWithRetry(service) {
  let attempt = 0;
  let delay = 1000;

  updateState({ phase: 'connecting', since: Date.now(), reconnectAttempts: attempt });

  while (attempt < MAX_RETRY_ATTEMPTS) {
    try {
      logger.info('[WhatsApp] Attempting to connect', { attempt: attempt + 1 });
      await service.connect();
      attachServiceHandlers(service);
      syncPhaseFromService(service, { reconnectAttempts: attempt });
      return service;
    } catch (err) {
      attempt += 1;
      connectionState.reconnectAttempts = attempt;
      connectionState.lastError = err.message;
      incrementCounter('whatsapp_connection_retry_total');
      logger.error('[WhatsApp] Connect failed', { attempt, error: err.message });
      if (isNonRetryableError(err)) {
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
  clearRecoveryProbeTimer(); // 恢复成功后停止探测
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
        released = releaseConnectionLease(leaseId, 'explicit-release');
        break;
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
  clearRecoveryProbeTimer(); // 有意断开，停止自动恢复探测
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
    for (const leaseId of [...activeLeases.keys()]) {
      releaseConnectionLease(leaseId, 'disconnect');
    }
    updateState({ activeLeaseCount: 0 });
  }
}

/**
 * 注册定时连接/断开任务
 */
export function scheduleConnectionWindows() {
  logger.info('[WhatsApp] 持续在线模式，已禁用空闲断开');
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
