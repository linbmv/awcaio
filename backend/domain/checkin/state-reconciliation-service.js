import {
  expandRecordCoverageDates,
  normalizeOperationalDateString,
  resolveOperationalDayWindow,
} from './recompute-service.js';
import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js';

const INVALID_RECORD_LOG_LIMIT = 20;
const EXPECTED_READ_STATE = Object.freeze({
  isRead: true,
  unreadDays: 0,
  frozen: false,
});

function sameGroup(record = {}, groupId = '') {
  return !groupId || !record.chatId || record.chatId === groupId;
}

function shouldInspectRecordCoverage(record = {}) {
  return Boolean(record?.userId) && !record?.locked;
}

function isInvalidCoverageRecord(record = {}) {
  return shouldInspectRecordCoverage(record)
    && Boolean(record?.date)
    && !normalizeOperationalDateString(record.date);
}

function coversBusinessDate(record = {}, businessDate) {
  if (!businessDate || record?.locked || !record?.userId) return false;
  return expandRecordCoverageDates(record).includes(businessDate);
}

function summarizeInvalidCoverageRecord(record = {}) {
  return {
    id: record.id || null,
    userId: record.userId || null,
    userName: record.userName || null,
    date: record.date ?? null,
    days: record.days ?? null,
    messageId: record.messageId || null,
    chatId: record.chatId || null,
  };
}

function collectInvalidCoverageRecords(records = [], groupId = '') {
  return records
    .filter(record => sameGroup(record, groupId) && isInvalidCoverageRecord(record))
    .map(summarizeInvalidCoverageRecord);
}

async function appendReconcileAuditLog(entry = {}) {
  try {
    await appendAutoCheckinAuditLog(entry);
  } catch (error) {
    console.warn('写入统计校准诊断日志失败:', error?.message || error);
  }
}

async function logInvalidCoverageRecords({ records = [], groupId = '', businessDate = null } = {}) {
  if (records.length === 0) return;
  console.warn(`[statistics_reconcile] 跳过 ${records.length} 条非法日期打卡记录，不阻断管理员发送统计`);
  await appendReconcileAuditLog({
    type: 'state_reconciliation',
    phase: 'statistics_before_send',
    groupId,
    reason: 'invalid_record_date_skipped',
    details: {
      businessDate,
      totalSkipped: records.length,
      skippedRecords: records.slice(0, INVALID_RECORD_LOG_LIMIT),
    },
  });
}

export function collectEffectiveReadUserIds(records = [], businessDate, { groupId = '' } = {}) {
  return new Set(records
    .filter(record => sameGroup(record, groupId) && coversBusinessDate(record, businessDate))
    .map(record => String(record.userId)));
}

function userNeedsReadRepair(user = {}, readUserIds = new Set()) {
  return readUserIds.has(String(user.id))
    && (!user.isRead || Number(user.unreadDays || 0) > 0 || user.frozen);
}

function buildStateMismatch(user = {}) {
  return {
    id: user.id,
    name: user.name || null,
    current: {
      isRead: Boolean(user.isRead),
      unreadDays: Number(user.unreadDays || 0),
      frozen: Boolean(user.frozen),
    },
    expected: { ...EXPECTED_READ_STATE },
  };
}

function collectStateMismatches(users = [], readUserIds = new Set()) {
  return users
    .filter(user => userNeedsReadRepair(user, readUserIds))
    .map(buildStateMismatch);
}

async function resolveCandidateUsers(db, users = []) {
  if (Array.isArray(users) && users.length > 0) {
    return users;
  }
  return typeof db.getUsers === 'function' ? await db.getUsers() : [];
}

async function logStateMismatches({ mismatches = [], groupId = '', businessDate = null } = {}) {
  if (mismatches.length === 0) return;
  console.warn(`[statistics_reconcile] 发现 ${mismatches.length} 个记录/卡片状态不一致，仅记录诊断，不覆盖管理员裁定`);
  await appendReconcileAuditLog({
    type: 'state_reconciliation',
    phase: 'statistics_before_send',
    groupId,
    reason: 'record_state_mismatch_detected',
    details: { businessDate, mismatches },
  });
}

export async function reconcileGroupReadingState({
  db,
  users = [],
  groupId = '',
  businessDate = null,
  referenceTime = Date.now(),
  source = 'statistics_reconcile',
} = {}) {
  const day = businessDate || resolveOperationalDayWindow(referenceTime, await db.getConfig?.()).businessDate;
  const records = await db.getCheckinRecords(groupId ? { chatId: groupId } : {});
  const invalidCoverageRecords = collectInvalidCoverageRecords(records, groupId);
  await logInvalidCoverageRecords({ records: invalidCoverageRecords, groupId, businessDate: day });
  const readUserIds = collectEffectiveReadUserIds(records, day, { groupId });
  const candidateUsers = await resolveCandidateUsers(db, users);
  const stateMismatches = collectStateMismatches(candidateUsers, readUserIds);
  await logStateMismatches({ mismatches: stateMismatches, groupId, businessDate: day });

  return {
    businessDate: day,
    readUserIds,
    fixedUsers: [],
    stateMismatches,
    records,
    invalidCoverageRecords,
    source,
  };
}

export default {
  collectEffectiveReadUserIds,
  reconcileGroupReadingState,
};
