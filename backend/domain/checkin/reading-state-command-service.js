import { deriveUserStateFromRecordChange } from './recompute-service.js';
import { applyMutation, MUTATION_TYPES } from './reading-state-write-service.js';
import { READING_STATE_ACTIONS } from './reading-state-event-model.js';
export { READING_STATE_ACTIONS };

function buildOperatorInfo(operator = {}) {
  return {
    operatorId: operator?.operatorId || operator?.sub || operator?.username || operator?.name || null,
    operatorRole: operator?.operatorRole || operator?.role || null,
  };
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

  const result = await applyMutation({
    db,
    type: MUTATION_TYPES.ADMIN_COMMAND,
    payload: {
      userId: normalizedUserId,
      action,
      ...payload,
      businessDate,
      recordId: payload?.recordId || null,
    },
    source,
    auditContext: buildOperatorInfo(operator),
    referenceTime,
  });
  if (!result.success) return result;

  return {
    success: true,
    updates: result.nextState,
    user: result.user,
    event: result.event,
    audit: result.audit,
    changed: result.changed,
    previousState: result.previousState,
    nextState: result.nextState,
    affectedDates: result.affectedDates,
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
