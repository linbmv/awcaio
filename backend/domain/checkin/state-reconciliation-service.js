import {
  expandRecordCoverageDates,
  normalizeOperationalDateString,
  resolveOperationalDayWindow,
} from './recompute-service.js';
import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js';

const INVALID_RECORD_LOG_LIMIT = 20;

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

async function resolveCandidateUsers(db, users = []) {
  if (Array.isArray(users) && users.length > 0) {
    return users;
  }
  return typeof db.getUsers === 'function' ? await db.getUsers() : [];
}

async function markUserReadForStatistics({ db, user, businessDate, source }) {
  const state = { isRead: true, unreadDays: 0, frozen: false };
  const updatedUser = typeof db.applyDerivedReadingState === 'function'
    ? await db.applyDerivedReadingState(user.id, state)
    : await db.updateUser(user.id, state);
  if (typeof db.updateUserReadingStatus === 'function') {
    await db.updateUserReadingStatus(user.id, businessDate, {
      is_read: true,
      completed: true,
      timestamp: Date.now(),
      read_time: new Date().toISOString(),
      source,
      messageId: null,
    });
  }
  return updatedUser;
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
  const fixedUsers = [];

  for (const user of candidateUsers) {
    if (!userNeedsReadRepair(user, readUserIds)) continue;
    const updatedUser = await markUserReadForStatistics({ db, user, businessDate: day, source });
    fixedUsers.push({ id: user.id, name: user.name, previous: {
      isRead: user.isRead,
      unreadDays: user.unreadDays,
      frozen: user.frozen,
    }, next: updatedUser });
  }

  if (fixedUsers.length > 0) {
    await appendReconcileAuditLog({
      type: 'state_reconciliation',
      phase: 'statistics_before_send',
      groupId,
      reason: 'record_state_mismatch_repaired',
      details: { businessDate: day, fixedUsers },
    });
  }

  return { businessDate: day, readUserIds, fixedUsers, records, invalidCoverageRecords };
}

export default {
  collectEffectiveReadUserIds,
  reconcileGroupReadingState,
};
