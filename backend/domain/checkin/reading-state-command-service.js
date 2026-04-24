import { publishCheckinLiveSync } from './live-sync-service.js';
import { deriveUserStateFromRecordChange, resolveOperationalDayWindow } from './recompute-service.js';
import {
  buildReadingStateSnapshot,
  READING_STATE_ACTIONS,
} from './reading-state-event-model.js';
export { READING_STATE_ACTIONS };

function buildOperatorInfo(operator = {}) {
  return {
    operatorId: operator?.operatorId || operator?.sub || operator?.username || operator?.name || null,
    operatorRole: operator?.operatorRole || operator?.role || null,
  };
}

async function syncReadingStateStatusFile({ db, userId, businessDate, state = {}, source = null, recordId = null }) {
  if (!businessDate || typeof db?.updateUserReadingStatus !== 'function') {
    return;
  }

  const isRead = Boolean(state?.isRead) && !Boolean(state?.frozen);
  await db.updateUserReadingStatus(userId, businessDate, {
    is_read: isRead,
    completed: isRead,
    timestamp: Date.now(),
    read_time: isRead ? new Date().toISOString() : null,
    source,
    messageId: recordId,
  });
}

async function appendAuditEntry(db, payload = {}) {
  if (typeof db?.appendReadingStateAuditEntry !== 'function') {
    return null;
  }
  return db.appendReadingStateAuditEntry(payload);
}

export async function executeReadingStateCommand({
  db,
  userId,
  action,
  payload = {},
  source = 'manual',
  businessDate = null,
  referenceTime = Date.now(),
  operator = {},
}) {
  const normalizedUserId = String(userId ?? '').trim();
  if (!db || !normalizedUserId || !action) {
    return { success: false, reason: 'invalid_input' };
  }

  const user = await db.getUserById?.(normalizedUserId);
  if (!user) {
    return { success: false, reason: 'user_not_found' };
  }

  const config = await db.getConfig?.() || {};
  const previousState = {
    isRead: Boolean(user.isRead),
    unreadDays: Number(user.unreadDays || 0),
    frozen: Boolean(user.frozen),
  };
  const state = buildReadingStateSnapshot({ action, payload, config });
  const event = await db.appendReadingStateEvent({
    userId: normalizedUserId,
    action,
    state,
    payload,
    source,
    businessDate: businessDate || resolveOperationalDayWindow(referenceTime, config).businessDate,
    timestamp: referenceTime,
    ...buildOperatorInfo(operator),
    recordId: payload?.recordId || null,
    final: true,
  }, config);

  const updatedUser = typeof db.applyDerivedReadingState === 'function'
    ? await db.applyDerivedReadingState(normalizedUserId, state)
    : await db.updateUser(normalizedUserId, state);

  await appendAuditEntry(db, {
    userId: normalizedUserId,
    action,
    source,
    businessDate: event.businessDate,
    operatorId: event.operatorId,
    operatorRole: event.operatorRole,
    eventId: event.id,
    recordId: payload?.recordId || null,
    previousState,
    nextState: state,
  });

  await syncReadingStateStatusFile({
    db,
    userId: normalizedUserId,
    businessDate: event.businessDate,
    state,
    source,
    recordId: payload?.recordId || null,
  });

  publishCheckinLiveSync({
    type: 'reading_state_command_applied',
    scope: 'devotional_checkin',
    reason: action,
    userId: normalizedUserId,
    userName: user.name || null,
    businessDate: event.businessDate,
    source,
    action,
    groupIds: [],
  });

  return {
    success: true,
    updates: state,
    user: updatedUser,
    event,
  };
}

export async function applyReadingStateFromRecord({
  db,
  userId,
  record,
  source = 'audit_panel',
  businessDate = null,
  referenceTime = Date.now(),
  operator = {},
}) {
  const normalizedUserId = String(userId ?? '').trim();
  if (!db || !normalizedUserId || !record) {
    return { success: false, reason: 'invalid_input' };
  }

  const user = await db.getUserById?.(normalizedUserId);
  if (!user) {
    return { success: false, reason: 'user_not_found' };
  }

  const config = await db.getConfig?.() || {};
  const records = await db.getCheckinRecords({ userId: normalizedUserId });
  const stateEvents = typeof db.listReadingStateEvents === 'function'
    ? await db.listReadingStateEvents({ userId: normalizedUserId, final: true })
    : [];

  const derived = deriveUserStateFromRecordChange({
    currentUser: user,
    userId: normalizedUserId,
    beforeRecords: records,
    afterRecords: records,
    affectedRecords: [record],
    stateEvents,
    config,
    referenceTime,
  });

  return executeReadingStateCommand({
    db,
    userId: normalizedUserId,
    action: READING_STATE_ACTIONS.APPLY_RECORD_STATE,
    payload: {
      state: derived.updates,
      recordId: record.id || null,
    },
    source,
    businessDate: businessDate || record.date || null,
    referenceTime,
    operator,
  });
}

export default {
  executeReadingStateCommand,
  applyReadingStateFromRecord,
  READING_STATE_ACTIONS,
};
