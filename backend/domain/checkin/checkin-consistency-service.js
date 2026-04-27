import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js';
import { publishCheckinLiveSync } from './live-sync-service.js';
import { expandRecordCoverageDates } from './recompute-service.js';
import { applyCheckinEvent } from './state-reducer.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

export const CHECKIN_CONSISTENCY_REPAIR_ACTION = 'auto_checkin_consistency_repair';
export const CHECKIN_CONSISTENCY_REPAIR_SOURCE = 'auto_checkin_consistency';

const ADMIN_DECISION_SOURCES = new Set(['admin_card', 'audit_panel']);

function normalizeState(state = {}) {
  return {
    isRead: Boolean(state?.isRead) && !Boolean(state?.frozen),
    unreadDays: Number.isFinite(Number(state?.unreadDays)) ? Number(state.unreadDays) : 0,
    frozen: Boolean(state?.frozen),
  };
}

function statesEqual(left = {}, right = {}) {
  const normalizedLeft = normalizeState(left);
  const normalizedRight = normalizeState(right);
  return normalizedLeft.isRead === normalizedRight.isRead
    && normalizedLeft.frozen === normalizedRight.frozen
    && normalizedLeft.unreadDays === normalizedRight.unreadDays;
}

function isReadStatus(status = {}) {
  return Boolean(status?.is_read) || Boolean(status?.completed);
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

async function syncReadingStatusFiles({ db, userId, record }) {
  if (!userId || !record || typeof db?.updateUserReadingStatus !== 'function') return;
  const payload = buildStatusPayload(record);
  for (const date of expandRecordCoverageDates(record)) {
    await db.updateUserReadingStatus(userId, date, payload);
  }
}

async function findPersistedRecord({ db, userId, record }) {
  if (typeof db?.getCheckinRecords !== 'function') return null;
  const records = await db.getCheckinRecords({ userId, date: record?.date });
  return Array.isArray(records) ? records.find(item => isSameRecord(item, record)) || null : null;
}

function buildAppliedState(user = {}, record = {}, config = {}) {
  return normalizeState(applyCheckinEvent(user, { days: record?.days }, config));
}

async function appendRepairAudit({ db, userId, record, previousState, nextState, referenceTime }) {
  const payload = {
    state: nextState,
    reason: 'checkin_record_saved_but_user_card_not_green',
    recordId: record?.id || null,
    messageId: record?.messageId || null,
  };
  const event = typeof db?.appendReadingStateEvent === 'function'
    ? await db.appendReadingStateEvent({
      userId,
      action: CHECKIN_CONSISTENCY_REPAIR_ACTION,
      state: nextState,
      payload,
      source: CHECKIN_CONSISTENCY_REPAIR_SOURCE,
      businessDate: record?.date || null,
      timestamp: referenceTime,
      recordId: record?.id || null,
      final: true,
    })
    : null;

  if (typeof db?.appendReadingStateAuditEntry !== 'function') return event;
  await db.appendReadingStateAuditEntry({
    userId,
    action: CHECKIN_CONSISTENCY_REPAIR_ACTION,
    source: CHECKIN_CONSISTENCY_REPAIR_SOURCE,
    businessDate: record?.date || null,
    eventId: event?.id || null,
    recordId: record?.id || null,
    previousState,
    nextState,
    reason: payload.reason,
  });
  return event;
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
  if (hasAdminDecisionAfterRecord(stateEvents, record)) {
    return { changed: false, skipped: true, reason: 'admin_final_after_record' };
  }

  let previousState = null;
  let nextState = null;
  let changed = false;
  const updatedUser = await db.modifyUser(userId, (freshUser, currentConfig) => {
    previousState = normalizeState(freshUser);
    nextState = buildAppliedState(freshUser, record, currentConfig || config);
    if (statesEqual(previousState, nextState)) return null;
    changed = true;
    return nextState;
  });

  return {
    changed,
    user: updatedUser,
    previousState,
    nextState,
    reason: changed ? 'state_updated' : 'state_already_current',
    referenceTime,
  };
}

async function readConsistencySources({ db, userId, record }) {
  const persistedRecord = await findPersistedRecord({ db, userId, record });
  const status = typeof db?.getUserReadingStatus === 'function'
    ? await db.getUserReadingStatus(userId, record.date)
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

async function repairUserCardState({
  db,
  userId,
  record,
  currentUser,
  previousState,
  expectedState,
  referenceTime,
}) {
  const repairPreviousState = previousState || normalizeState(currentUser);
  const repairedUser = typeof db?.applyDerivedReadingState === 'function'
    ? await db.applyDerivedReadingState(userId, expectedState)
    : await db.updateUser?.(userId, expectedState);

  await appendRepairAudit({
    db,
    userId,
    record,
    previousState: repairPreviousState,
    nextState: expectedState,
    referenceTime,
  });
  await appendConsistencyLog({
    record,
    userId,
    userName: currentUser?.name,
    result: 'repaired',
    reason: 'checkin_record_saved_but_user_card_not_green',
    details: { previousState: repairPreviousState, nextState: expectedState },
  });
  return { repairedUser, repairPreviousState };
}

function publishRepairEvent({ userId, currentUser, record }) {
  publishCheckinLiveSync({
    type: 'reading_state_consistency_repaired',
    scope: 'devotional_checkin',
    reason: 'checkin_record_saved_but_user_card_not_green',
    userId,
    userName: currentUser?.name || null,
    recordId: record?.id || null,
    groupId: record?.chatId || null,
    businessDate: record?.date || null,
    source: CHECKIN_CONSISTENCY_REPAIR_SOURCE,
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

  await syncReadingStatusFiles({ db, userId, record });
  const { persistedRecord, status, currentUser } = await readConsistencySources({ db, userId, record });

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

  const { repairedUser, repairPreviousState } = await repairUserCardState({
    db,
    userId,
    record,
    currentUser,
    previousState,
    expectedState,
    referenceTime,
  });
  publishRepairEvent({ userId, currentUser, record });

  return {
    checked: true,
    repaired: true,
    reason: 'checkin_record_saved_but_user_card_not_green',
    user: repairedUser,
    previousState: repairPreviousState,
    nextState: expectedState,
  };
}
