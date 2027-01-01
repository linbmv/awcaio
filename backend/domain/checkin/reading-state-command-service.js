import { deriveUserStateFromRecordChange } from './recompute-service.js';
import { applyMutation, MUTATION_TYPES } from './reading-state-write-service.js';
import { READING_STATE_ACTIONS } from './reading-state-event-model.js';
import {
  normalizeReadingStateUserId,
  ReadingStateInputError,
} from './reading-state-input.js';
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
  // 处置执行守卫（Astra P0-2/P0-3/P0-5）：guard(freshUser) 在状态
  // 提交事务内、写入前同步执行，抛错即整事务回滚；executionId 使
  // 状态事件 id 确定化，同一处置重放撞主键去重、不二次改状态。
  guard = null,
  executionId = null,
}) {
  if (!db || !action) {
    return { success: false, reason: 'invalid_input' };
  }
  let normalizedUserId;
  try {
    normalizedUserId = normalizeReadingStateUserId(userId);
  } catch (error) {
    if (error instanceof ReadingStateInputError) {
      return { success: false, reason: 'invalid_input', code: error.code, field: error.field };
    }
    throw error;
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
    guard,
    executionId,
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
    derivedSync: result.derivedSync,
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
  if (!db || !record) {
    return { success: false, reason: 'invalid_input' };
  }
  let normalizedUserId;
  try {
    normalizedUserId = normalizeReadingStateUserId(userId);
  } catch (error) {
    if (error instanceof ReadingStateInputError) {
      return { success: false, reason: 'invalid_input', code: error.code, field: error.field };
    }
    throw error;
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
