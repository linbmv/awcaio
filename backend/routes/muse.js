// [MUSE-ROLE] BEGIN: 受限操作与保守的统计发送检查；不承诺统计绝对准确。
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { requireKnownAuth } from '../middleware/auth.js';
import {
  FLEXIBLE_SCHEDULE_ALLOWED_FIELDS, getMuseStatsSendMode, isMuseRoleEnabled,
  PROTECTED_SCHEDULE_IDS, RESTRICTED_SCHEDULE_ALLOWED_FIELDS, RESTRICTED_SCHEDULE_IDS,
} from '../middleware/muse-policy.js';
import { resolveOperationalDate } from '../domain/checkin/recompute-service.js';
import { JSON_NO_CHANGE, updateJSON } from '../data-store.js';

const LEDGER_OPTIONS = { defaultValue: {}, mode: 0o600, useCache: false };
const GROUP_PATTERN = /^[^@\s|]+@g\.us$/u;
const SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000;

async function defaultStatus() {
  return (await import('../services/whatsapp/connection-enhanced.js')).getConnectionStatus();
}
async function defaultDiagnostics(options) {
  return (await import('../domain/checkin/auto-checkin-audit-log-service.js')).buildAutoCheckinDiagnostics(options);
}
async function defaultAlert(payload) {
  return (await import('../observability/alerts/notifier.js')).sendAlert(payload);
}
async function defaultPreview({ groupId, authorization }) {
  const port = Number(process.env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('本地端口配置无效');
  const response = await fetch(
    'http://127.0.0.1:' + port + '/api/statistics-preview?groupId=' + encodeURIComponent(groupId),
    { headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(15000) },
  );
  if (!response.ok) throw new Error('统计预览读取失败');
  return await response.json();
}

// 必须发送刚刚校验的文本和真实 mentions，不调用会重新生成内容的旧统计入口。
export async function sendMuseSnapshot({ groupId, text, mentionedJids }, acquireLease) {
  const acquire = acquireLease
    || (await import('../services/whatsapp/connection-enhanced.js')).ensureConnectedWithLease;
  const lease = await acquire(false, { reason: 'muse-reviewed-statistics' });
  try {
    if (!lease.service?.isConnected?.()) throw new Error('WhatsApp 未连接');
    // 不自动重试可能已送达的请求；失败后交由管理员核对。
    return await lease.service.sendMessage(groupId, text, 1, 60000, mentionedJids);
  } finally {
    lease.release();
  }
}

function requireLedger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('统计发送账本损坏');
  for (const entry of Object.values(raw)) {
    if (!entry || typeof entry !== 'object'
      || !['sending', 'sent', 'failed_manual_review'].includes(entry.status)) {
      throw new Error('统计发送账本记录无效');
    }
  }
  return raw;
}
function ledgerPath() {
  return path.resolve(process.env.DATA_DIR || 'data', 'muse-stats-sends.json');
}
async function claimSend(file, key, now, previewHash) {
  let existing = null;
  await updateJSON(file, raw => {
    const current = requireLedger(raw);
    if (Object.hasOwn(current, key)) {
      existing = current[key];
      return JSON_NO_CHANGE;
    }
    // 未确认送达的记录永不自动清理，避免重试造成重复群发。
    const cutoff = now.getTime() - 14 * 86400000;
    const next = Object.fromEntries(Object.entries(current).filter(([, entry]) =>
      entry.status !== 'sent' || !Number.isFinite(Date.parse(entry.sentAt))
        || Date.parse(entry.sentAt) >= cutoff));
    next[key] = { status: 'sending', claimedAt: now.toISOString(), previewHash };
    return next;
  }, LEDGER_OPTIONS);
  return existing;
}
async function finishSend(file, key, fields) {
  await updateJSON(file, raw => {
    const current = requireLedger(raw);
    if (!Object.hasOwn(current, key)) throw new Error('统计发送预占记录缺失');
    return { ...current, [key]: { ...current[key], ...fields } };
  }, LEDGER_OPTIONS);
}
function validResetAt(value, now, config, businessDate) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && timestamp <= now.getTime()
    && resolveOperationalDate(timestamp, config) === businessDate;
}

export async function evaluateMuseStatisticsReadiness({
  db, schedulerRegistry, getConnectionStatus = defaultStatus, getDiagnostics = defaultDiagnostics,
  fetchPreview = defaultPreview, groupId, authorization = '', now = new Date(),
}) {
  const [config, autoConfig] = await Promise.all([db.getConfig(), db.getAutoCheckinConfig()]);
  const businessDate = resolveOperationalDate(now.getTime(), config);
  if (!businessDate) throw new Error('业务日期无效');
  const groups = [
    process.env.WHATSAPP_GROUP_1, process.env.WHATSAPP_GROUP_2, process.env.WHATSAPP_GROUP_3,
    ...(Array.isArray(autoConfig?.monitoredGroups) ? autoConfig.monitoredGroups : []),
  ].filter(value => typeof value === 'string').map(value => value.trim());
  const allowed = GROUP_PATTERN.test(groupId) && groups.includes(groupId);
  const checks = [{ name: 'group_allowed', pass: allowed, detail: allowed ? '目标群组已配置' : '目标群组未获授权' }];
  if (!allowed) {
    return { ready: false, businessDate, groupId, checks, previewHash: null, text: '', mentionedJids: [], generatedAt: now.toISOString() };
  }

  let status = null;
  try { status = await getConnectionStatus(); } catch { /* 缺少状态证据不得放行。 */ }
  checks.push({ name: 'whatsapp_ready', pass: status?.connected === true && status?.phase === 'ready_for_send', detail: '必须明确处于 ready_for_send' });
  const lastSuccess = schedulerRegistry?.getTask?.('daily-reset')?.lastSuccessAt;
  const resetDone = validResetAt(lastSuccess, now, config, businessDate)
    || validResetAt(config?.lastResetTime, now, config, businessDate);
  checks.push({ name: 'daily_reset_done', pass: resetDone, detail: resetDone ? '存在本业务日的成功重置记录' : '缺少成功重置证据；进程重启不能视为重置成功' });

  let pending = null;
  try { pending = await db.listNoKeywordInbox({ groupId, date: businessDate, status: 'pending', limit: 1000 }); } catch { /* 失败关闭。 */ }
  checks.push({ name: 'no_keyword_inbox_clear', pass: Array.isArray(pending) && pending.length === 0, detail: Array.isArray(pending) ? '待处理消息数：' + pending.length : '待处理队列不可验证' });

  let issues = null;
  try { issues = (await getDiagnostics({ db, date: businessDate, groupId }))?.dayHealth?.consistencyIssues; } catch { /* 失败关闭。 */ }
  checks.push({ name: 'consistency_issues_clear', pass: Array.isArray(issues) && issues.length === 0, detail: Array.isArray(issues) ? '已检测一致性异常数：' + issues.length : '一致性检查不可验证' });

  let preview = null;
  try { preview = await fetchPreview({ groupId, authorization }); } catch { /* 失败关闭。 */ }
  const text = typeof preview?.text === 'string' ? preview.text : '';
  const snapshotTime = Date.parse(preview?.snapshot?.syncedAt || '');
  const age = now.getTime() - snapshotTime;
  const snapshotValid = preview?.snapshot?.groupId === groupId
    && Number(preview?.snapshot?.memberCount) > 0
    && Number.isFinite(age) && age >= 0 && age <= SNAPSHOT_MAX_AGE_MS;
  const mentionable = preview?.mentionableUsers;
  const mentionsValid = Array.isArray(mentionable)
    && mentionable.every(user => typeof user?.mentionJid === 'string'
      && /^[^@\s]+@(lid|s\.whatsapp\.net)$/u.test(user.mentionJid));
  const mentionedJids = mentionsValid ? [...new Set(mentionable.map(user => user.mentionJid))].sort() : [];
  checks.push({
    name: 'preview_non_empty',
    pass: Boolean(text.trim()) && snapshotValid && mentionsValid,
    detail: '需要非空预览、15 分钟内的目标群成员快照及有效 mentions',
  });
  const previewHash = text ? createHash('sha256')
    .update(JSON.stringify({ groupId, businessDate, text, mentionedJids })).digest('hex') : null;
  return {
    ready: checks.every(check => check.pass), businessDate, groupId, checks,
    previewHash, text, mentionedJids, summary: preview?.summary || null,
    generatedAt: now.toISOString(),
    limitation: '检查通过仅表示未发现已知问题，不证明消息完整或统计百分之百准确',
  };
}

export function buildMuseRouter({
  db, schedulerRegistry, getConnectionStatus = defaultStatus, getDiagnostics = defaultDiagnostics,
  fetchPreview = defaultPreview, sendStats = sendMuseSnapshot, notify = defaultAlert,
  nowProvider = () => new Date(),
}) {
  const router = Router();
  const evaluate = (req, groupId) => evaluateMuseStatisticsReadiness({
    db, schedulerRegistry, getConnectionStatus, getDiagnostics, fetchPreview, groupId,
    authorization: req.headers.authorization || '', now: nowProvider(),
  });
  router.get('/users', requireKnownAuth, async (req, res) => {
    try {
      const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
      const users = (await db.getUsers()).filter(user => !groupId || user.primaryGroupId === groupId).map(user => ({
        id: user.id,
        name: user.name,
        primaryGroupId: user.primaryGroupId ?? null,
        isRead: Boolean(user.isRead),
        unreadDays: Number(user.unreadDays || 0),
        frozen: Boolean(user.frozen),
        maxUnreadDays: user.maxUnreadDays ?? null,
      }));
      return res.json({ success: true, total: users.length, users });
    } catch {
      return res.status(503).json({ success: false, error: '用户摘要不可用' });
    }
  });
  router.get('/capabilities', requireKnownAuth, (_req, res) => res.json({
    enabled: isMuseRoleEnabled(), statsSendMode: getMuseStatsSendMode(),
    protectedScheduleIds: PROTECTED_SCHEDULE_IDS, restrictedScheduleIds: RESTRICTED_SCHEDULE_IDS,
    restrictedScheduleAllowedFields: RESTRICTED_SCHEDULE_ALLOWED_FIELDS,
    flexibleScheduleAllowedFields: FLEXIBLE_SCHEDULE_ALLOWED_FIELDS,
    desensitizedUsersEndpoint: '/api/muse/users', contactWriteAllowed: false,
    readingStateWriteAllowed: false, accuracyGuarantee: false,
  }));
  router.get('/statistics/readiness', requireKnownAuth, async (req, res) => {
    const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
    if (!GROUP_PATTERN.test(groupId)) return res.status(400).json({ error: '必须提供有效的 groupId' });
    try {
      return res.json({ success: true, mode: getMuseStatsSendMode(), ...await evaluate(req, groupId) });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_STATS_CHECK_FAILED', error: '统计核验不可用，不得发送' });
    }
  });
  router.post('/statistics/send', requireKnownAuth, async (req, res) => {
    if (getMuseStatsSendMode() !== 'gated') {
      return res.status(403).json({ success: false, code: 'MUSE_STATS_SEND_DISABLED', error: 'Muse 统计群发尚未开放' });
    }
    const { groupId, previewHash } = req.body || {};
    if (typeof groupId !== 'string' || !GROUP_PATTERN.test(groupId)
      || typeof previewHash !== 'string' || !/^[a-f0-9]{64}$/u.test(previewHash)
      || Object.keys(req.body).some(key => !['groupId', 'previewHash'].includes(key))) {
      return res.status(400).json({ success: false, code: 'INVALID_MUSE_STATS_REQUEST' });
    }
    try {
      const readiness = await evaluate(req, groupId);
      if (!readiness.ready || readiness.previewHash !== previewHash) {
        const code = readiness.ready ? 'MUSE_STATS_HASH_MISMATCH' : 'MUSE_STATS_NOT_READY';
        await notify({ title: 'Muse 统计发送已拦截', message: code, severity: 'error' }).catch(() => {});
        return res.status(409).json({ success: false, code, checks: readiness.checks });
      }
      const file = ledgerPath();
      const key = readiness.businessDate + '|' + groupId;
      const existing = await claimSend(file, key, nowProvider(), previewHash);
      if (existing) return res.status(409).json({ success: false, code: 'MUSE_STATS_ALREADY_SENT', status: existing.status });
      try {
        await sendStats({ groupId, text: readiness.text, mentionedJids: readiness.mentionedJids });
        await finishSend(file, key, { status: 'sent', sentAt: nowProvider().toISOString() });
      } catch {
        // 包括发送后落盘失败：不确定是否已送达，不得自动删除记录或重试。
        await finishSend(file, key, { status: 'failed_manual_review', failedAt: nowProvider().toISOString() }).catch(() => {});
        await notify({ title: 'Muse 统计发送结果待核查', message: '已锁定本业务日发送，请人工核对，禁止自动重试', severity: 'error' }).catch(() => {});
        return res.status(503).json({ success: false, code: 'MUSE_STATS_DELIVERY_UNCERTAIN' });
      }
      return res.json({ success: true, groupId, businessDate: readiness.businessDate, previewHash });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_STATS_CHECK_FAILED', error: '发送检查或账本不可用' });
    }
  });
  return router;
}
// [MUSE-ROLE] END
