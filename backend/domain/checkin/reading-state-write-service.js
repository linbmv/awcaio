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
import {
  normalizeReadingStateBusinessDate,
  normalizeReadingStateUserId,
  ReadingStateInputError,
} from './reading-state-input.js';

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

function normalizeRecordBusinessDate(record, field) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record;
  return {
    ...record,
    date: normalizeReadingStateBusinessDate(record.date, { field: `${field}.date` }),
  };
}

function normalizeRecordList(records, field) {
  if (!Array.isArray(records)) return records;
  return records.map((record, index) => normalizeRecordBusinessDate(record, `${field}[${index}]`));
}

function normalizeMutationPayload(type, payload = {}) {
  const normalized = {
    ...payload,
    userId: normalizeReadingStateUserId(payload?.userId),
  };

  if (payload?.businessDate !== undefined && payload?.businessDate !== null) {
    normalized.businessDate = normalizeReadingStateBusinessDate(payload.businessDate);
  }

  if (type === MUTATION_TYPES.CHECKIN_RECORD_SAVED
    || type === MUTATION_TYPES.CONSISTENCY_REPAIR) {
    if (payload?.record) {
      normalized.record = normalizeRecordBusinessDate(payload.record, 'record');
    }
  }

  if (type === MUTATION_TYPES.RECORD_LOCKED_CHANGED
    || type === MUTATION_TYPES.RECORD_RECOMPUTED) {
    normalized.beforeRecords = normalizeRecordList(payload?.beforeRecords, 'beforeRecords');
    normalized.afterRecords = normalizeRecordList(payload?.afterRecords, 'afterRecords');
    normalized.affectedRecords = normalizeRecordList(payload?.affectedRecords, 'affectedRecords');
  }

  return normalized;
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

function buildStatusProjection(businessDate, status) {
  if (businessDate === undefined || businessDate === null || !status) return null;
  const normalizedDate = normalizeReadingStateBusinessDate(businessDate);
  return { businessDate: normalizedDate, status };
}

function buildBusinessDateStatusProjections({
  businessDate, state, source, recordId, referenceTime,
}) {
  const projection = buildStatusProjection(businessDate, buildStateStatusPayload({
    state,
    source,
    recordId,
    referenceTime,
  }));
  return projection ? [projection] : [];
}

function buildRecordReadStatusProjections({ record, config, source, referenceTime }) {
  if (!record) return [];
  const status = buildReadStatusPayload({ record, source, referenceTime });
  return expandRecordCoverageDates(record, config)
    .map(date => buildStatusProjection(date, status))
    .filter(Boolean);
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

function buildAffectedRecordStatusProjections({
  affectedRecords = [], afterRecords = [], config = {}, source, referenceTime,
}) {
  return collectRecordDates(affectedRecords, config).map(date => {
    const coveringRecord = findCoveringRecord(afterRecords, date, config);
    const status = coveringRecord
      ? buildReadStatusPayload({
        record: coveringRecord,
        source: coveringRecord.source || source,
        referenceTime,
      })
      : buildStateStatusPayload({
        state: { isRead: false, unreadDays: 0, frozen: false },
        source,
        referenceTime,
      });
    return buildStatusProjection(date, status);
  }).filter(Boolean);
}

async function persistStatusProjections(ctx, projections = []) {
  if (typeof ctx.db?.updateUserReadingStatus !== 'function') return [];
  for (const projection of projections) {
    await ctx.db.updateUserReadingStatus(
      ctx.userId,
      projection.businessDate,
      projection.status,
    );
  }
  return projections.map(projection => projection.businessDate);
}

function durableProjectionDates(event) {
  if (event?.payload?.readingStatusProjectionVersion !== 1
    || !Array.isArray(event.payload.readingStatuses)) {
    return null;
  }
  return event.payload.readingStatuses.map(projection => (
    normalizeReadingStateBusinessDate(projection?.businessDate)
  ));
}

async function syncBusinessDateStatus({ ctx, nextState, businessDate, recordId }) {
  const projections = buildBusinessDateStatusProjections({
    businessDate,
    state: nextState,
    source: ctx.source,
    recordId,
    referenceTime: ctx.referenceTime,
  });
  return persistStatusProjections(ctx, projections);
}

async function syncRecordReadStatuses({ ctx, record }) {
  const projections = buildRecordReadStatusProjections({
    record,
    config: ctx.config,
    source: ctx.source,
    referenceTime: ctx.referenceTime,
  });
  return persistStatusProjections(ctx, projections);
}

async function syncAffectedRecordStatuses({ ctx, affectedRecords = [], afterRecords = [] }) {
  const projections = buildAffectedRecordStatusProjections({
    affectedRecords,
    afterRecords,
    config: ctx.config,
    source: ctx.source,
    referenceTime: ctx.referenceTime,
  });
  return persistStatusProjections(ctx, projections);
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

  let meta = {};
  let previousState = normalizeState(existingUser);
  let nextState = previousState;
  // 事务内确认 changed 后，用于构建事件/审计的派生上下文（businessDate/recordId/reason）
  let mutationContext = null;

  const transformFn = (freshUser, currentConfig) => {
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
    return nextState;
  };

  // 事务内、确认 changed 后构建事件/审计负载。此时 previousState/nextState/meta 已就绪。
  const buildEvent = (resultUser) => {
    const visiblePreviousState = options.previousState
      ? normalizeState(options.previousState)
      : previousState;
    const data = { ctx, previousState: visiblePreviousState, nextState, meta, user: resultUser };
    const rawBusinessDate = resolveValue(options.businessDate, data);
    const businessDate = rawBusinessDate == null
      ? null
      : normalizeReadingStateBusinessDate(rawBusinessDate);
    const recordId = resolveValue(options.recordId, data);
    const reason = resolveValue(options.auditReason, data)
      || ctx.auditContext?.reason
      || options.action;
    mutationContext = { visiblePreviousState, businessDate, recordId, reason, user: resultUser };

    if (typeof ctx.db?.appendReadingStateEvent !== 'function'
      && typeof ctx.db?.applyReadingStateMutation !== 'function') {
      return null;
    }
    const eventPayload = resolveValue(options.eventPayload, { ...data, businessDate, recordId })
      || { state: nextState };
    return {
      // 处置执行标识确定化事件 id：同 dispositionId 重放撞主键，
      // 事务回滚，状态层去重（Astra P0-2）。
      ...(ctx.executionId ? { id: `disp-state:${ctx.executionId}` } : {}),
      userId: ctx.userId,
      action: options.action,
      state: nextState,
      payload: eventPayload,
      source: ctx.source,
      businessDate: businessDate || null,
      timestamp: ctx.referenceTime,
      ...buildOperatorInfo(ctx.auditContext),
      recordId: recordId || ctx.auditContext?.recordId || null,
      final: true,
    };
  };

  const buildAudit = (resultUser, event) => {
    if (!mutationContext) return null;
    const { visiblePreviousState, businessDate, recordId, reason } = mutationContext;
    return {
      // 处置执行确定化审计 id（双模第三轮 P0-2）：与状态+事件同
      // 事务落盘，uncertain 窗口内审计凭证按设计存在可查；与路由
      // finalize 的 disp-audit: 分开，两笔审计各表其事。
      ...(ctx.executionId ? { id: `disp-state-audit:${ctx.executionId}` } : {}),
      userId: ctx.userId,
      action: options.action,
      source: ctx.source,
      timestamp: ctx.referenceTime,
      businessDate: businessDate || null,
      eventId: event?.id || null,
      recordId: recordId || ctx.auditContext?.recordId || null,
      previousState: visiblePreviousState,
      nextState,
      reason,
      ...buildOperatorInfo(ctx.auditContext),
    };
  };

  // 统一事务：用户状态 + 事件 + 审计原子提交（若 db 提供事务协调器）；
  // 否则回退到旧的分步写入（兼容仅提供 modifyUser 的测试桩）。
  let changed = false;
  let resultUser = existingUser;
  let event = null;
  let audit = null;

  if (typeof ctx.db?.applyReadingStateMutation === 'function') {
    const outcome = await ctx.db.applyReadingStateMutation(ctx.userId, transformFn, {
      buildEvent,
      buildAudit,
      config: ctx.config,
      // 凭证必达断言（双模第四轮 C-P0-2）：带 executionId 的
      // 处置执行，确定化事件/审计必须同事务落盘，协调器在
      // COMMIT 前校验 id，不符整事务回滚，杜绝已执行无凭证。
      expectedCredentialIds: ctx.executionId ? {
        eventId: `disp-state:${ctx.executionId}`,
        auditId: `disp-state-audit:${ctx.executionId}`,
      } : null,
    });
    changed = outcome.changed;
    resultUser = outcome.user || existingUser;
    event = outcome.event;
    audit = outcome.audit;
    if (!mutationContext) {
      // no-change 时 buildEvent 未被调用，补齐派生上下文用于返回值
      mutationContext = {
        visiblePreviousState: options.previousState ? normalizeState(options.previousState) : previousState,
        businessDate: (() => {
          const value = resolveValue(
            options.businessDate,
            { ctx, previousState, nextState, meta, user: resultUser },
          );
          return value == null ? null : normalizeReadingStateBusinessDate(value);
        })(),
        recordId: resolveValue(options.recordId, { ctx, previousState, nextState, meta, user: resultUser }),
        reason: null,
      };
    }
  } else if (ctx.guard || ctx.executionId) {
    // 原子边界（双模第三轮 P0-3）：带 guard/executionId 的处置
    // 执行禁止分步回退——modifyUser 先提交、事件审计后写会留下
    // 已执行无凭证窗口，凭证核实无法证明。无事务协调器直接抛错，
    // 调用方按未执行/不可用处理，不静默降级。
    throw Object.assign(
      new Error('reading state atomic mutation coordinator unavailable'),
      { code: 'READING_STATE_ATOMIC_UNAVAILABLE' },
    );
  } else {
    // 回退路径：modifyUser 独立事务 + 分步事件/审计（仅无 guard/
    // executionId 的普通命令兼容测试桩）
    const updatedUser = await ctx.db.modifyUser(ctx.userId, transformFn);
    changed = !statesEqual(previousState, nextState) && Boolean(updatedUser);
    resultUser = updatedUser || existingUser;
    if (changed) {
      const eventPayload = buildEvent(resultUser);
      event = eventPayload && typeof ctx.db?.appendReadingStateEvent === 'function'
        ? await ctx.db.appendReadingStateEvent(eventPayload, ctx.config)
        : null;
      const auditPayload = buildAudit(resultUser, event);
      audit = auditPayload && typeof ctx.db?.appendReadingStateAuditEntry === 'function'
        ? await ctx.db.appendReadingStateAuditEntry(auditPayload)
        : null;
    } else {
      // 触发 buildEvent 以填充 mutationContext（用于 no-change 返回值）
      buildEvent(resultUser);
    }
  }

  const { visiblePreviousState, businessDate, recordId, reason } = mutationContext;
  const data = { ctx, previousState: visiblePreviousState, nextState, meta, user: resultUser };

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

  // 事务已提交。以下为提交后的派生视图同步与实时推送（外部副作用，失败不回滚事实）。
  let affectedDates = [];
  let derivedSync = { status: 'not_applicable', code: null, pendingDates: [] };
  if (typeof options.syncStatus === 'function') {
    try {
      affectedDates = await options.syncStatus({ ...data, businessDate, recordId });
      derivedSync = { status: 'synchronized', code: null, pendingDates: [] };
    } catch (error) {
      const pendingDates = durableProjectionDates(event);
      if (pendingDates === null) throw error;
      // SQLite 事实、事件和审计已经原子提交；v1 事件足以让启动对账重建派生文件。
      // 返回明确 pending，避免把已生效命令伪装成整体失败并诱导重复提交。
      affectedDates = pendingDates;
      derivedSync = {
        status: 'pending_reconciliation',
        code: 'READING_STATUS_SYNC_PENDING',
        pendingDates,
      };
      console.error('reading-status 派生同步失败，已保留事件等待对账:', error);
    }
  }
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
    derivedSync,
    reason: 'state_updated',
    derived: meta,
    window: meta?.window,
  };
}

async function handleAdminCommand(ctx) {
  const action = ctx.payload?.action;
  if (!action) return buildFailure(ctx.type, 'invalid_input');
  const businessDate = normalizeReadingStateBusinessDate(
    ctx.payload?.businessDate
      || resolveOperationalDayWindow(ctx.referenceTime, ctx.config).businessDate,
  );
  const recordId = ctx.payload?.recordId || ctx.auditContext?.recordId || null;
  const commandPayload = { ...ctx.payload, recordId };

  return runWriteEnvelope(
    ctx,
    (freshUser, config) => {
      // guard 在事务内对新鲜用户状态同步校验（当前值/所有权），
      // 抛错回滚，过期执行者与过期算式都不得提交。
      if (typeof ctx.guard === 'function') ctx.guard(freshUser);
      return buildReadingStateSnapshot({ action, payload: commandPayload, config });
    },
    {
      action,
      businessDate,
      recordId,
      auditReason: action,
      eventPayload: ({ nextState }) => ({
        ...commandPayload,
        ...(ctx.executionId ? { dispositionId: ctx.executionId } : {}),
        state: nextState,
        readingStatusProjectionVersion: 1,
        readingStatuses: buildBusinessDateStatusProjections({
          businessDate,
          state: nextState,
          source: ctx.source,
          recordId,
          referenceTime: ctx.referenceTime,
        }),
      }),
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
        readingStatusProjectionVersion: 1,
        readingStatuses: buildRecordReadStatusProjections({
          record,
          config: scopedCtx.config,
          source: scopedCtx.source,
          referenceTime: scopedCtx.referenceTime,
        }),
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
  const businessDate = normalizeReadingStateBusinessDate(
    resolveOperationalDayWindow(ctx.referenceTime, ctx.config).businessDate,
  );
  return runWriteEnvelope(
    ctx,
    (freshUser, config) => applyDailyUnreadProgress(freshUser, config),
    {
      action: READING_STATE_ACTIONS.APPLY_RECORD_STATE,
      businessDate,
      auditReason: 'daily_reset',
      eventPayload: ({ nextState }) => ({
        state: nextState,
        reason: 'daily_reset',
        readingStatusProjectionVersion: 1,
        readingStatuses: [],
      }),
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
      businessDate: ({ meta }) => normalizeReadingStateBusinessDate(
        meta?.window?.businessDate
          || meta?.window?.endDate
          || resolveOperationalDayWindow(ctx.referenceTime, ctx.config).businessDate,
      ),
      recordId: ctx.payload?.lockChange?.recordId || firstRecord?.id || null,
      auditReason: reason,
      eventPayload: ({ nextState }) => ({
        state: nextState,
        affectedRecordIds: affectedRecords.map(record => record?.id).filter(Boolean),
        lockChange: ctx.payload?.lockChange || null,
        readingStatusProjectionVersion: 1,
        readingStatuses: buildAffectedRecordStatusProjections({
          affectedRecords,
          afterRecords,
          config: scopedCtx.config,
          source: scopedCtx.source,
          referenceTime: scopedCtx.referenceTime,
        }),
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
        readingStatusProjectionVersion: 1,
        readingStatuses: buildRecordReadStatusProjections({
          record,
          config: ctx.config,
          source: ctx.source,
          referenceTime: ctx.referenceTime,
        }),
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
  guard = null,
  executionId = null,
} = {}) {
  if (!db || !type || typeof db.modifyUser !== 'function') {
    return buildFailure(type, 'invalid_input');
  }
  const handler = HANDLERS[type];
  if (!handler) return buildFailure(type, 'unsupported_mutation_type');
  let normalizedPayload;
  try {
    normalizedPayload = normalizeMutationPayload(type, payload);
  } catch (error) {
    if (error instanceof ReadingStateInputError) {
      return {
        ...buildFailure(type, 'invalid_input'),
        code: error.code,
        field: error.field,
      };
    }
    throw error;
  }
  const userId = normalizedPayload.userId;
  const resolvedConfig = await resolveConfig(db, config);
  return handler({
    db,
    type,
    payload: normalizedPayload,
    userId,
    source: source || SOURCE_DEFAULTS[type] || 'unknown',
    explicitSource: source,
    auditContext,
    referenceTime,
    config: resolvedConfig,
    currentUser: payload?.currentUser || null,
    guard,
    executionId,
  });
}

export default { applyMutation, MUTATION_TYPES };
