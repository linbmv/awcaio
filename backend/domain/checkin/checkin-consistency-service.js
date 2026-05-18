import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js';
import { expandRecordCoverageDates } from './recompute-service.js';
import { applyMutation, MUTATION_TYPES } from './reading-state-write-service.js';
import { normalizeReadingStateSnapshot } from './reading-state-event-model.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

export const CHECKIN_CONSISTENCY_REPAIR_ACTION = 'auto_checkin_consistency_repair';
export const CHECKIN_CONSISTENCY_REPAIR_SOURCE = 'auto_checkin_consistency';

const ADMIN_DECISION_SOURCES = new Set(['admin_card', 'audit_panel']);

function normalizeState(state = {}) {
  return normalizeReadingStateSnapshot(state);
}

function statesEqual(left = {}, right = {}) {
  const a = normalizeState(left);
  const b = normalizeState(right);
  return a.isRead === b.isRead && a.frozen === b.frozen && a.unreadDays === b.unreadDays;
}

function isReadStatus(status = {}) {
  return Boolean(status?.is_read) || Boolean(status?.completed);
}

function buildMismatchReason(expectedState = {}) {
  return expectedState?.isRead
    ? 'checkin_record_saved_but_user_card_not_green'
    : 'checkin_record_saved_but_user_card_state_mismatch';
}

function isSameRecord(record = {}, target = {}) {
  if (target?.messageId && record?.messageId !== target.messageId) return false;
  if (target?.content && record?.content !== target.content) return false;
  if (target?.chatId && record?.chatId && record.chatId !== target.chatId) return false;
  return String(record?.userId || '') === String(target?.userId || '')
    && String(record?.date || '') === String(target?.date || '');
}

function hasAdminDecisionAfterRecord(stateEvents = [], record = {}) {
  const recordTimestamp = normalizeTimestamp(record?.timestamp) ?? 0;
  return stateEvents.some(event => {
    const eventTimestamp = normalizeTimestamp(event?.timestamp) ?? 0;
    const source = String(event?.source || '').trim();
    if (event?.final === false || eventTimestamp <= recordTimestamp) return false;
    return ADMIN_DECISION_SOURCES.has(source) || event?.operatorRole === 'admin';
  });
}

function buildStatusPayload(record = {}) {
  const timestamp = normalizeTimestamp(record?.timestamp) ?? Date.now();
  return {
    is_read: true,
    completed: true,
    timestamp,
    read_time: new Date(timestamp).toISOString(),
    source: record?.source || null,
    messageId: record?.messageId || null,
  };
}

async function syncReadingStatusFiles({ db, userId, record, config = {} }) {
  if (!userId || !record || typeof db?.updateUserReadingStatus !== 'function') return;
  const payload = buildStatusPayload(record);
  for (const date of expandRecordCoverageDates(record, config)) {
    await db.updateUserReadingStatus(userId, date, payload);
  }
}

async function findPersistedRecord({ db, userId, record }) {
  if (typeof db?.getCheckinRecords !== 'function') return null;
  const records = await db.getCheckinRecords({ userId, date: record?.date });
  return Array.isArray(records) ? records.find(item => isSameRecord(item, record)) || null : null;
}

async function appendConsistencyLog({ record, userId, userName, result, reason, details = {} }) {
  await appendAutoCheckinAuditLog({
    type: 'reading_state_consistency',
    phase: 'post_checkin',
    groupId: record?.chatId || null,
    messageId: record?.messageId || null,
    senderId: record?.whatsappId || null,
    senderName: userName || record?.userName || null,
    rawText: record?.content || null,
    userId,
    userName: userName || record?.userName || null,
    result,
    reason,
    details,
  });
}

export async function applyCheckinRecordToUserState({
  db,
  userId,
  record,
  stateEvents = [],
  config = {},
  referenceTime = Date.now(),
} = {}) {
  if (!userId || !record || typeof db?.modifyUser !== 'function') {
    return { changed: false, reason: 'modify_user_unavailable' };
  }

  const mutation = await applyMutation({
    db,
    type: MUTATION_TYPES.CHECKIN_RECORD_SAVED,
    payload: { userId, record, stateEvents },
    source: record?.source || 'checkin_record',
    referenceTime,
    config,
  });

  if (!mutation.success) {
    return { changed: false, reason: mutation.reason || 'modify_user_unavailable' };
  }

  const result = {
    changed: Boolean(mutation.changed),
    user: mutation.user,
    previousState: mutation.previousState,
    nextState: mutation.nextState,
    reason: mutation.reason,
    referenceTime,
  };
  if (mutation.skipped) result.skipped = true;
  return result;
}

async function readConsistencySources({ db, userId, record, config = {} }) {
  const persistedRecord = await findPersistedRecord({ db, userId, record });
  const statusDate = expandRecordCoverageDates(record, config)[0] || record?.date;
  const status = typeof db?.getUserReadingStatus === 'function'
    ? await db.getUserReadingStatus(userId, statusDate)
    : null;
  const currentUser = typeof db?.getUserById === 'function' ? await db.getUserById(userId) : null;
  return { persistedRecord, status, currentUser };
}

async function logMissingConsistencySources({ record, userId, persistedRecord, status }) {
  await appendConsistencyLog({
    record,
    userId,
    result: 'inconsistent',
    reason: 'missing_consistency_source',
    details: { hasRecord: Boolean(persistedRecord), hasReadStatus: isReadStatus(status) },
  });
}

export async function ensureCheckinStateConsistency({
  db,
  userId,
  record,
  stateEvents = [],
  expectedState = null,
  previousState = null,
  config = {},
  referenceTime = Date.now(),
} = {}) {
  if (!userId || !record || record.locked) {
    return { checked: false, repaired: false, reason: 'not_repairable_record' };
  }

  await syncReadingStatusFiles({ db, userId, record, config });
  const { persistedRecord, status, currentUser } = await readConsistencySources({ db, userId, record, config });

  if (!persistedRecord || !isReadStatus(status) || !currentUser) {
    await logMissingConsistencySources({ record, userId, persistedRecord, status });
    return { checked: true, repaired: false, reason: 'missing_consistency_source' };
  }

  if (!expectedState || statesEqual(currentUser, expectedState)) {
    return { checked: true, repaired: false, reason: 'consistent' };
  }
  if (hasAdminDecisionAfterRecord(stateEvents, record)) {
    return { checked: true, repaired: false, reason: 'admin_final_after_record' };
  }

  const reason = buildMismatchReason(expectedState);
  const repairPreviousState = previousState || normalizeState(currentUser);
  const mutation = await applyMutation({
    db,
    type: MUTATION_TYPES.CONSISTENCY_REPAIR,
    payload: {
      userId,
      record,
      expectedState,
      previousState: repairPreviousState,
    },
    source: CHECKIN_CONSISTENCY_REPAIR_SOURCE,
    auditContext: { reason, recordId: record?.id || null },
    referenceTime,
    config,
  });

  await appendConsistencyLog({
    record,
    userId,
    userName: currentUser?.name,
    result: mutation.changed ? 'repaired' : 'consistent',
    reason,
    details: {
      previousState: mutation.previousState || repairPreviousState,
      nextState: mutation.nextState || expectedState,
    },
  });

  return {
    checked: true,
    repaired: Boolean(mutation.changed),
    reason,
    user: mutation.user,
    previousState: mutation.previousState || repairPreviousState,
    nextState: mutation.nextState || expectedState,
  };
}
