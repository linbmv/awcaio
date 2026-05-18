import { publishCheckinLiveSync } from './live-sync-service.js';
import {
  deriveUserStateFromRecordChange,
  expandRecordCoverageDates,
  resolveOperationalDayWindow,
} from './recompute-service.js';
import {
  buildReadingStateSnapshot,
  normalizeReadingStateSnapshot,
  READING_STATE_ACTIONS,
} from './reading-state-event-model.js';
import { applyCheckinRecordToCard, applyDailyUnreadProgress } from './checkin-state-engine.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

export const MUTATION_TYPES = Object.freeze({
  ADMIN_COMMAND: 'admin_command',
  CHECKIN_RECORD_SAVED: 'checkin_record_saved',
  RECORD_LOCKED_CHANGED: 'record_locked_changed',
  DAILY_RESET: 'daily_reset',
  RECORD_RECOMPUTED: 'record_recomputed',
  CONSISTENCY_REPAIR: 'consistency_repair',
});

const CHECKIN_CONSISTENCY_REPAIR_ACTION = 'auto_checkin_consistency_repair';
const CHECKIN_CONSISTENCY_REPAIR_SOURCE = 'auto_checkin_consistency';
const ADMIN_DECISION_SOURCES = new Set(['admin_card', 'audit_panel']);

const SOURCE_DEFAULTS = Object.freeze({
  [MUTATION_TYPES.ADMIN_COMMAND]: 'manual',
  [MUTATION_TYPES.CHECKIN_RECORD_SAVED]: 'checkin_record',
  [MUTATION_TYPES.RECORD_LOCKED_CHANGED]: 'audit_panel',
  [MUTATION_TYPES.DAILY_RESET]: 'daily_reset',
  [MUTATION_TYPES.RECORD_RECOMPUTED]: 'record_recomputed',
  [MUTATION_TYPES.CONSISTENCY_REPAIR]: CHECKIN_CONSISTENCY_REPAIR_SOURCE,
});

function normalizeState(state = {}) {
  return normalizeReadingStateSnapshot(state);
}

function statesEqual(left = {}, right = {}) {
  const a = normalizeState(left);
  const b = normalizeState(right);
  return a.isRead === b.isRead && a.frozen === b.frozen && a.unreadDays === b.unreadDays;
}

function buildFailure(type, reason) {
  return { success: false, type, changed: false, reason, affectedDates: [] };
}

function buildOperatorInfo(auditContext = {}) {
  return {
    operatorId: auditContext?.operatorId
      || auditContext?.sub
      || auditContext?.username
      || auditContext?.name
      || null,
    operatorRole: auditContext?.operatorRole || auditContext?.role || null,
  };
}

function resolveValue(value, data) {
  return typeof value === 'function' ? value(data) : value;
}

async function resolveConfig(db, config) {
  if (config) return config;
  return typeof db?.getConfig === 'function' ? await db.getConfig() || {} : {};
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

function buildMismatchReason(expectedState = {}) {
  return expectedState?.isRead
    ? 'checkin_record_saved_but_user_card_not_green'
    : 'checkin_record_saved_but_user_card_state_mismatch';
}

function buildReadStatusPayload({ record = {}, source, referenceTime }) {
  const timestamp = normalizeTimestamp(record?.timestamp) ?? referenceTime;
  return {
    is_read: true,
    completed: true,
    timestamp,
    read_time: new Date(timestamp).toISOString(),
    source,
    messageId: record?.messageId || null,
  };
}

function buildStateStatusPayload({ state = {}, source, recordId, referenceTime }) {
  const isRead = Boolean(state?.isRead) && !Boolean(state?.frozen);
  return {
    is_read: isRead,
    completed: isRead,
    timestamp: referenceTime,
    read_time: isRead ? new Date(referenceTime).toISOString() : null,
    source,
    messageId: recordId || null,
  };
}

function collectRecordDates(records = [], config = {}) {
  const dates = new Set();
  for (const record of records) {
    for (const date of expandRecordCoverageDates(record, config)) {
      if (date) dates.add(date);
    }
  }
  return [...dates];
}

function findCoveringRecord(records = [], date, config = {}) {
  return records.find(record => {
    if (record?.locked) return false;
    return expandRecordCoverageDates(record, config).includes(date);
  }) || null;
}

async function syncBusinessDateStatus({ ctx, nextState, businessDate, recordId }) {
  if (!businessDate || typeof ctx.db?.updateUserReadingStatus !== 'function') return [];
  await ctx.db.updateUserReadingStatus(ctx.userId, businessDate, buildStateStatusPayload({
    state: nextState,
    source: ctx.source,
    recordId,
    referenceTime: ctx.referenceTime,
  }));
  return [businessDate];
}

async function syncRecordReadStatuses({ ctx, record }) {
  if (!record || typeof ctx.db?.updateUserReadingStatus !== 'function') return [];
  const dates = expandRecordCoverageDates(record, ctx.config);
  const payload = buildReadStatusPayload({
    record,
    source: ctx.source,
    referenceTime: ctx.referenceTime,
  });
  for (const date of dates) {
    await ctx.db.updateUserReadingStatus(ctx.userId, date, payload);
  }
  return dates;
}

async function syncAffectedRecordStatuses({ ctx, affectedRecords = [], afterRecords = [] }) {
  if (typeof ctx.db?.updateUserReadingStatus !== 'function') return [];
  const dates = collectRecordDates(affectedRecords, ctx.config);
  for (const date of dates) {
    const coveringRecord = findCoveringRecord(afterRecords, date, ctx.config);
    const payload = coveringRecord
      ? buildReadStatusPayload({
        record: coveringRecord,
        source: coveringRecord.source || ctx.source,
        referenceTime: ctx.referenceTime,
      })
      : buildStateStatusPayload({
        state: { isRead: false, unreadDays: 0, frozen: false },
        source: ctx.source,
        referenceTime: ctx.referenceTime,
      });
    await ctx.db.updateUserReadingStatus(ctx.userId, date, payload);
  }
  return dates;
}

async function appendMutationEvent({ ctx, action, state, payload, businessDate, recordId }) {
  if (typeof ctx.db?.appendReadingStateEvent !== 'function') return null;
  return ctx.db.appendReadingStateEvent({
    userId: ctx.userId,
    action,
    state,
    payload,
    source: ctx.source,
    businessDate: businessDate || null,
    timestamp: ctx.referenceTime,
    ...buildOperatorInfo(ctx.auditContext),
    recordId: recordId || ctx.auditContext?.recordId || null,
    final: true,
  }, ctx.config);
}

async function appendMutationAudit({
  ctx, action, event, previousState, nextState, businessDate, recordId, reason,
}) {
  if (typeof ctx.db?.appendReadingStateAuditEntry !== 'function') return null;
  return ctx.db.appendReadingStateAuditEntry({
    userId: ctx.userId,
    action,
    source: ctx.source,
    timestamp: ctx.referenceTime,
    businessDate: businessDate || null,
    eventId: event?.id || null,
    recordId: recordId || ctx.auditContext?.recordId || null,
    previousState,
    nextState,
    reason,
    ...buildOperatorInfo(ctx.auditContext),
  });
}

function publishMutationLiveSync({
  ctx, action, user, businessDate, recordId, reason, liveSync,
}) {
  if (liveSync === false) return;
  const profile = liveSync || {};
  publishCheckinLiveSync({
    type: profile.type || 'reading_state_command_applied',
    scope: 'devotional_checkin',
    reason: profile.reason || reason || action,
    userId: ctx.userId,
    userName: user?.name || null,
    businessDate: businessDate || null,
    source: ctx.source,
    action,
    recordId: recordId || null,
    groupIds: [],
    ...profile,
  });
}

async function buildNoChangeResult(ctx, reason, extra = {}) {
  const user = ctx.currentUser
    || (typeof ctx.db?.getUserById === 'function' ? await ctx.db.getUserById(ctx.userId) : null);
  const state = normalizeState(user);
  return {
    success: true,
    type: ctx.type,
    changed: false,
    user,
    previousState: state,
    nextState: state,
    affectedDates: [],
    reason,
    ...extra,
  };
}

async function runWriteEnvelope(ctx, deriveNextState, options = {}) {
  const existingUser = ctx.currentUser
    || (typeof ctx.db?.getUserById === 'function' ? await ctx.db.getUserById(ctx.userId) : null);
  if (!existingUser && typeof ctx.db?.getUserById === 'function') {
    return buildFailure(ctx.type, 'user_not_found');
  }

  let changed = false;
  let meta = {};
  let previousState = normalizeState(existingUser);
  let nextState = previousState;

  const updatedUser = await ctx.db.modifyUser(ctx.userId, (freshUser, currentConfig) => {
    const activeConfig = currentConfig || ctx.config;
    previousState = normalizeState(freshUser);
    const derived = deriveNextState(freshUser, activeConfig);
    if (derived && Object.hasOwn(derived, 'state')) {
      nextState = normalizeState(derived.state);
      meta = derived.meta || {};
    } else {
      nextState = normalizeState(derived);
      meta = {};
    }
    if (statesEqual(previousState, nextState)) return null;
    changed = true;
    return nextState;
  });

  const resultUser = updatedUser || existingUser;
  const visiblePreviousState = options.previousState
    ? normalizeState(options.previousState)
    : previousState;
  const data = {
    ctx,
    previousState: visiblePreviousState,
    nextState,
    meta,
    user: resultUser,
  };
  const businessDate = resolveValue(options.businessDate, data);
  const recordId = resolveValue(options.recordId, data);
  const reason = resolveValue(options.auditReason, data)
    || ctx.auditContext?.reason
    || options.action;

  if (!changed) {
    const noChangeAffectedDates = options.syncWhenUnchanged && typeof options.syncStatus === 'function'
      ? await options.syncStatus({ ...data, businessDate, recordId })
      : [];
    if (options.publishWhenUnchanged) {
      const liveSync = resolveValue(options.liveSync, {
        ...data,
        businessDate,
        recordId,
        affectedDates: noChangeAffectedDates,
      });
      publishMutationLiveSync({
        ctx,
        action: options.action,
        user: resultUser,
        businessDate,
        recordId,
        reason,
        liveSync,
      });
    }
    return {
      success: true,
      type: ctx.type,
      changed: false,
      user: resultUser,
      previousState: visiblePreviousState,
      nextState,
      updates: nextState,
      affectedDates: noChangeAffectedDates,
      reason: 'state_already_current',
      derived: meta,
      window: meta?.window,
    };
  }

  const eventPayload = resolveValue(options.eventPayload, { ...data, businessDate, recordId })
    || { state: nextState };
  const event = await appendMutationEvent({
    ctx,
    action: options.action,
    state: nextState,
    payload: eventPayload,
    businessDate,
    recordId,
  });
  const audit = await appendMutationAudit({
    ctx,
    action: options.action,
    event,
    previousState: visiblePreviousState,
    nextState,
    businessDate,
    recordId,
    reason,
  });
  const affectedDates = typeof options.syncStatus === 'function'
    ? await options.syncStatus({ ...data, businessDate, recordId })
    : [];
  const liveSync = resolveValue(options.liveSync, {
    ...data,
    businessDate,
    recordId,
    affectedDates,
  });
  publishMutationLiveSync({
    ctx,
    action: options.action,
    user: resultUser,
    businessDate,
    recordId,
    reason,
    liveSync,
  });

  return {
    success: true,
    type: ctx.type,
    changed: true,
    user: resultUser,
    previousState: visiblePreviousState,
    nextState,
    updates: nextState,
    event,
    audit,
    affectedDates,
    reason: 'state_updated',
    derived: meta,
    window: meta?.window,
  };
}

async function handleAdminCommand(ctx) {
  const action = ctx.payload?.action;
  if (!action) return buildFailure(ctx.type, 'invalid_input');
  const businessDate = ctx.payload?.businessDate
    || resolveOperationalDayWindow(ctx.referenceTime, ctx.config).businessDate;
  const recordId = ctx.payload?.recordId || ctx.auditContext?.recordId || null;
  const commandPayload = { ...ctx.payload, recordId };

  return runWriteEnvelope(
    ctx,
    (freshUser, config) => buildReadingStateSnapshot({ action, payload: commandPayload, config }),
    {
      action,
      businessDate,
      recordId,
      auditReason: action,
      eventPayload: ({ nextState }) => ({ ...commandPayload, state: nextState }),
      syncStatus: syncBusinessDateStatus,
      liveSync: { type: 'reading_state_command_applied', reason: action },
    },
  );
}

async function handleCheckinRecordSaved(ctx) {
  const record = ctx.payload?.record;
  if (!record) return buildFailure(ctx.type, 'invalid_input');
  const stateEvents = Array.isArray(ctx.payload?.stateEvents) ? ctx.payload.stateEvents : [];
  if (hasAdminDecisionAfterRecord(stateEvents, record)) {
    return buildNoChangeResult(ctx, 'admin_final_after_record', { skipped: true });
  }

  const scopedCtx = { ...ctx, source: ctx.explicitSource || record?.source || ctx.source };
  return runWriteEnvelope(
    scopedCtx,
    (freshUser, config) => applyCheckinRecordToCard(freshUser, record, config),
    {
      action: READING_STATE_ACTIONS.APPLY_RECORD_STATE,
      businessDate: record?.date || null,
      recordId: record?.id || null,
      auditReason: 'checkin_record_applied',
      eventPayload: ({ nextState }) => ({
        state: nextState,
        recordId: record?.id || null,
        messageId: record?.messageId || null,
      }),
      syncStatus: data => syncRecordReadStatuses({ ctx: data.ctx, record }),
      liveSync: {
        type: 'reading_state_command_applied',
        reason: READING_STATE_ACTIONS.APPLY_RECORD_STATE,
        groupIds: record?.chatId ? [record.chatId] : [],
      },
    },
  );
}

async function handleDailyReset(ctx) {
  const businessDate = resolveOperationalDayWindow(ctx.referenceTime, ctx.config).businessDate;
  return runWriteEnvelope(
    ctx,
    (freshUser, config) => applyDailyUnreadProgress(freshUser, config),
    {
      action: READING_STATE_ACTIONS.APPLY_RECORD_STATE,
      businessDate,
      auditReason: 'daily_reset',
      eventPayload: ({ nextState }) => ({ state: nextState, reason: 'daily_reset' }),
      liveSync: { type: 'devotional_state_reconciled', reason: 'daily_reset' },
    },
  );
}

async function handleRecordChange(ctx, reason) {
  const beforeRecords = Array.isArray(ctx.payload?.beforeRecords) ? ctx.payload.beforeRecords : [];
  const afterRecords = Array.isArray(ctx.payload?.afterRecords) ? ctx.payload.afterRecords : [];
  const affectedRecords = Array.isArray(ctx.payload?.affectedRecords)
    ? ctx.payload.affectedRecords
    : [];
  const stateEvents = Array.isArray(ctx.payload?.stateEvents)
    ? ctx.payload.stateEvents
    : await ctx.db.listReadingStateEvents?.({ userId: ctx.userId, final: true }) || [];
  const firstRecord = affectedRecords[0] || null;
  const eventSource = reason === 'record_locked_changed'
    ? ctx.explicitSource || 'audit_panel'
    : ctx.explicitSource || firstRecord?.source || ctx.source;
  const scopedCtx = { ...ctx, source: eventSource };

  return runWriteEnvelope(
    scopedCtx,
    (freshUser, config) => {
      const derived = deriveUserStateFromRecordChange({
        currentUser: freshUser,
        userId: ctx.userId,
        beforeRecords,
        afterRecords,
        affectedRecords,
        stateEvents,
        config,
        referenceTime: ctx.referenceTime,
      });
      return { state: derived.updates, meta: derived };
    },
    {
      action: READING_STATE_ACTIONS.APPLY_RECORD_STATE,
      businessDate: ({ meta }) => meta?.window?.businessDate
        || meta?.window?.endDate
        || resolveOperationalDayWindow(ctx.referenceTime, ctx.config).businessDate,
      recordId: ctx.payload?.lockChange?.recordId || firstRecord?.id || null,
      auditReason: reason,
      eventPayload: ({ nextState }) => ({
        state: nextState,
        affectedRecordIds: affectedRecords.map(record => record?.id).filter(Boolean),
        lockChange: ctx.payload?.lockChange || null,
      }),
      syncStatus: data => syncAffectedRecordStatuses({
        ctx: data.ctx,
        affectedRecords,
        afterRecords,
      }),
      syncWhenUnchanged: true,
      publishWhenUnchanged: true,
      liveSync: ctx.payload?.suppressLiveSync
        ? false
        : ({ businessDate, recordId }) => ({
          type: 'user_state_recomputed',
          reason,
          recordId,
          businessDate,
          groupIds: affectedRecords.map(record => record?.chatId).filter(Boolean),
        }),
    },
  );
}

async function handleConsistencyRepair(ctx) {
  const record = ctx.payload?.record;
  const expectedState = ctx.payload?.expectedState;
  if (!record || !expectedState) return buildFailure(ctx.type, 'invalid_input');
  const reason = buildMismatchReason(expectedState);

  return runWriteEnvelope(
    ctx,
    () => expectedState,
    {
      action: CHECKIN_CONSISTENCY_REPAIR_ACTION,
      businessDate: record?.date || null,
      recordId: record?.id || null,
      auditReason: reason,
      previousState: ctx.payload?.previousState || null,
      eventPayload: ({ nextState }) => ({
        state: nextState,
        reason,
        recordId: record?.id || null,
        messageId: record?.messageId || null,
      }),
      syncStatus: data => syncRecordReadStatuses({ ctx: data.ctx, record }),
      liveSync: {
        type: 'reading_state_consistency_repaired',
        reason,
        groupId: record?.chatId || null,
      },
    },
  );
}

const HANDLERS = Object.freeze({
  [MUTATION_TYPES.ADMIN_COMMAND]: handleAdminCommand,
  [MUTATION_TYPES.CHECKIN_RECORD_SAVED]: handleCheckinRecordSaved,
  [MUTATION_TYPES.RECORD_LOCKED_CHANGED]: ctx => handleRecordChange(ctx, 'record_locked_changed'),
  [MUTATION_TYPES.DAILY_RESET]: handleDailyReset,
  [MUTATION_TYPES.RECORD_RECOMPUTED]: ctx => handleRecordChange(ctx, 'record_recomputed'),
  [MUTATION_TYPES.CONSISTENCY_REPAIR]: handleConsistencyRepair,
});

export async function applyMutation({
  db,
  type,
  payload = {},
  source = null,
  auditContext = {},
  referenceTime = Date.now(),
  config = null,
} = {}) {
  const userId = String(payload?.userId ?? '').trim();
  if (!db || !type || !userId || typeof db.modifyUser !== 'function') {
    return buildFailure(type, 'invalid_input');
  }
  const handler = HANDLERS[type];
  if (!handler) return buildFailure(type, 'unsupported_mutation_type');
  const resolvedConfig = await resolveConfig(db, config);
  return handler({
    db,
    type,
    payload: { ...payload, userId },
    userId,
    source: source || SOURCE_DEFAULTS[type] || 'unknown',
    explicitSource: source,
    auditContext,
    referenceTime,
    config: resolvedConfig,
    currentUser: payload?.currentUser || null,
  });
}

export default { applyMutation, MUTATION_TYPES };
