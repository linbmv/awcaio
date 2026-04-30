import { applyCheckinEvent } from './state-reducer.js';
import { publishCheckinLiveSync } from './live-sync-service.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';
import { normalizeReadingStateSnapshot } from './reading-state-event-model.js';

const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DEFAULT_RESET_HOUR = 4;
const DEFAULT_RESET_MINUTE = 5;
const AUTHORITATIVE_STATE_SOURCES = new Set(['admin_card', 'audit_panel']);

export function normalizeOperationalDateString(value) {
  const text = String(value || '').trim();
  const candidate = text.length > 10 ? text.slice(0, 10) : text;
  const match = candidate.match(ISO_DATE_PATTERN);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid = date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
  return valid ? candidate : null;
}

function normalizeMaxUnreadDays(config = {}) {
  const value = Number(config?.maxUnreadDays);
  if (Number.isInteger(value) && value > 0) return value;
  return 7;
}

function normalizeResetHour(config = {}) {
  const value = Number(config?.resetHour);
  if (Number.isInteger(value) && value >= 0 && value <= 23) return value;
  return DEFAULT_RESET_HOUR;
}

function normalizeResetMinute(config = {}) {
  const value = Number(config?.resetMinute);
  if (Number.isInteger(value) && value >= 0 && value <= 59) return value;
  return DEFAULT_RESET_MINUTE;
}

function isBeforeResetBoundary(parts = {}, config = {}) {
  const resetHour = normalizeResetHour(config);
  const resetMinute = normalizeResetMinute(config);
  if (parts.hour < resetHour) return true;
  if (parts.hour > resetHour) return false;
  return Number(parts.minute || 0) < resetMinute;
}

function shiftDate(dateStr, deltaDays) {
  const normalizedDate = normalizeOperationalDateString(dateStr);
  if (!normalizedDate) return null;
  const date = new Date(`${normalizedDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().split('T')[0];
}

export function shiftOperationalDate(dateStr, deltaDays) {
  return shiftDate(dateStr, deltaDays);
}

function buildShanghaiTimestamp(dateStr, hour = 0, minute = 0, second = 0, millisecond = 0) {
  const normalizedDate = normalizeOperationalDateString(dateStr);
  if (!normalizedDate) return null;
  const [year, month, day] = normalizedDate.split('-').map(Number);
  if (![year, month, day].every(Number.isInteger)) return null;
  return Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - SHANGHAI_UTC_OFFSET_MS;
}

function compareDateStrings(a, b) {
  return String(a || '').localeCompare(String(b || ''));
}

function getShanghaiParts(input = Date.now()) {
  const timestamp = normalizeTimestamp(input) ?? Date.now();
  const date = new Date(timestamp + SHANGHAI_UTC_OFFSET_MS);

  return {
    year: String(date.getUTCFullYear()),
    month: String(date.getUTCMonth() + 1).padStart(2, '0'),
    day: String(date.getUTCDate()).padStart(2, '0'),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

export function resolveOperationalDate(input, config = {}) {
  if (input === null || input === undefined || input === '') return null;

  if (typeof input === 'string' && ISO_DATE_PATTERN.test(input.trim())) {
    return normalizeOperationalDateString(input);
  }

  const timestamp = normalizeTimestamp(input);
  if (timestamp === null) return null;

  const parts = getShanghaiParts(timestamp);
  let dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  if (isBeforeResetBoundary(parts, config)) {
    dateStr = shiftDate(dateStr, -1) || dateStr;
  }
  return dateStr;
}

export function resolveOperationalDayWindow(input = Date.now(), config = {}) {
  const businessDate = resolveOperationalDate(input, config);
  if (!businessDate) {
    return {
      businessDate: null,
      windowStart: null,
      windowEnd: null,
      resetHour: normalizeResetHour(config),
      resetMinute: normalizeResetMinute(config),
      timezone: 'Asia/Shanghai',
    };
  }

  const resetHour = normalizeResetHour(config);
  const resetMinute = normalizeResetMinute(config);
  const nextBusinessDate = shiftDate(businessDate, 1);
  const windowStart = buildShanghaiTimestamp(businessDate, resetHour, resetMinute, 0, 0);
  const nextWindowStart = buildShanghaiTimestamp(nextBusinessDate, resetHour, resetMinute, 0, 0);

  return {
    businessDate,
    windowStart,
    windowEnd: nextWindowStart === null ? null : nextWindowStart - 1,
    resetHour,
    resetMinute,
    timezone: 'Asia/Shanghai',
  };
}

function shouldUseRecordTimestamp(record = {}) {
  const dateSource = String(record?.dateSource || '').trim();
  return dateSource === 'timestamp' || !normalizeOperationalDateString(record?.date);
}

function resolveOperationalDateForRecord(record, config = {}) {
  if (!record) return null;
  if (shouldUseRecordTimestamp(record)) {
    return resolveOperationalDate(record.timestamp, config)
      || normalizeOperationalDateString(record.date);
  }
  return normalizeOperationalDateString(record.date)
    || resolveOperationalDate(record.timestamp, config);
}

function listDateRange(startDate, endDate) {
  const days = [];
  let current = startDate;
  while (compareDateStrings(current, endDate) <= 0) {
    days.push(current);
    current = shiftDate(current, 1);
    if (!current) break;
  }
  return days;
}

function normalizeStateCandidate(candidate = {}, config = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  const frozen = Boolean(candidate?.frozen);
  let unreadDays = Number(candidate?.unreadDays);
  unreadDays = Number.isFinite(unreadDays) ? Math.max(0, Math.floor(unreadDays)) : 0;
  unreadDays = Math.min(unreadDays, maxUnreadDays);

  if (frozen) {
    unreadDays = maxUnreadDays;
  }

  return {
    unreadDays,
    isRead: frozen ? false : Boolean(candidate?.isRead),
    frozen,
    maxUnreadDays,
  };
}

function applyDailyReset(state, config = {}) {
  const current = normalizeStateCandidate(state, config);
  const maxUnreadDays = normalizeMaxUnreadDays(config);

  if (current.frozen) {
    return {
      unreadDays: maxUnreadDays,
      isRead: false,
      frozen: true,
      maxUnreadDays,
    };
  }

  if (!current.isRead) {
    const nextUnreadDays = Math.min(maxUnreadDays, current.unreadDays + 1);
    return {
      unreadDays: nextUnreadDays,
      isRead: false,
      frozen: nextUnreadDays >= maxUnreadDays,
      maxUnreadDays,
    };
  }

  return {
    unreadDays: 1,
    isRead: false,
    frozen: false,
    maxUnreadDays,
  };
}

function sortRecords(records = [], config = {}) {
  return [...records].sort((left, right) => {
    const leftDay = resolveOperationalDateForRecord(left, config) || '';
    const rightDay = resolveOperationalDateForRecord(right, config) || '';
    if (leftDay !== rightDay) {
      return compareDateStrings(leftDay, rightDay);
    }

    const leftTimestamp = normalizeTimestamp(left?.timestamp) ?? 0;
    const rightTimestamp = normalizeTimestamp(right?.timestamp) ?? 0;
    if (leftTimestamp !== rightTimestamp) {
      return leftTimestamp - rightTimestamp;
    }

    return String(left?.id || left?.messageId || '').localeCompare(String(right?.id || right?.messageId || ''));
  });
}

function resolveOperationalDateForStateEvent(event, config = {}) {
  if (!event) return null;
  if (event.businessDate) return String(event.businessDate).slice(0, 10);
  return resolveOperationalDate(event.timestamp, config);
}

function filterUnlockedRecords(records = [], userId) {
  return records.filter(record => String(record?.userId || '') === String(userId) && !record?.locked);
}

function isAuthoritativeStateEvent(event = {}) {
  const source = String(event?.source || '').trim();
  return event?.final !== false
    && (AUTHORITATIVE_STATE_SOURCES.has(source) || event?.operatorRole === 'admin');
}

function filterFinalStateEvents(events = [], userId, config = {}) {
  return [...events]
    .filter(event => String(event?.userId || '') === String(userId) && isAuthoritativeStateEvent(event))
    .sort((left, right) => {
      const leftDay = resolveOperationalDateForStateEvent(left, config) || '';
      const rightDay = resolveOperationalDateForStateEvent(right, config) || '';
      if (leftDay !== rightDay) {
        return compareDateStrings(leftDay, rightDay);
      }
      const leftTimestamp = Number(left?.timestamp || 0);
      const rightTimestamp = Number(right?.timestamp || 0);
      if (leftTimestamp !== rightTimestamp) {
        return leftTimestamp - rightTimestamp;
      }
      return String(left?.id || '').localeCompare(String(right?.id || ''));
    });
}

function statesEqual(left = {}, right = {}) {
  return Boolean(left?.frozen) === Boolean(right?.frozen)
    && Boolean(left?.isRead) === Boolean(right?.isRead)
    && Number(left?.unreadDays) === Number(right?.unreadDays);
}

function enumerateCandidateStates(config = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  const states = [];

  for (let unreadDays = 0; unreadDays <= maxUnreadDays; unreadDays += 1) {
    states.push({ unreadDays, isRead: false, frozen: false });
    states.push({ unreadDays, isRead: true, frozen: false });
  }

  states.push({ unreadDays: maxUnreadDays, isRead: false, frozen: true });
  return states;
}

function simulateUserState({
  baselineState,
  records = [],
  stateEvents = [],
  userId = null,
  startDate,
  endDate,
  config = {},
}) {
  const groupedRecords = new Map();
  const groupedStateEvents = new Map();

  for (const record of sortRecords(records, config)) {
    const day = resolveOperationalDateForRecord(record, config);
    if (!day || compareDateStrings(day, startDate) < 0 || compareDateStrings(day, endDate) > 0) {
      continue;
    }

    if (!groupedRecords.has(day)) {
      groupedRecords.set(day, []);
    }
    groupedRecords.get(day).push(record);
  }

  for (const event of filterFinalStateEvents(stateEvents, userId, config)) {
    const day = resolveOperationalDateForStateEvent(event, config);
    if (!day || compareDateStrings(day, startDate) < 0 || compareDateStrings(day, endDate) > 0) {
      continue;
    }

    if (!groupedStateEvents.has(day)) {
      groupedStateEvents.set(day, []);
    }
    groupedStateEvents.get(day).push(event);
  }

  let state = normalizeStateCandidate(baselineState, config);

  for (const day of listDateRange(startDate, endDate)) {
    const dayEntries = [
      ...(groupedRecords.get(day) || []).map(record => ({
        kind: 'record',
        timestamp: normalizeTimestamp(record?.timestamp) ?? 0,
        sortKey: 0,
        payload: record,
      })),
      ...(groupedStateEvents.get(day) || []).map(event => ({
        kind: 'decision',
        timestamp: Number(event?.timestamp || 0),
        sortKey: 1,
        payload: event,
      })),
    ].sort((left, right) => {
      if (left.timestamp !== right.timestamp) {
        return left.timestamp - right.timestamp;
      }
      return left.sortKey - right.sortKey;
    });

    for (const entry of dayEntries) {
      if (entry.kind === 'record') {
        state = normalizeStateCandidate(
          applyCheckinEvent(state, { days: entry.payload?.days }, { maxUnreadDays: normalizeMaxUnreadDays(config) }),
          config,
        );
        continue;
      }

      state = normalizeStateCandidate(
        normalizeReadingStateSnapshot(entry.payload?.state || entry.payload?.updates || entry.state, config),
        config,
      );
    }

    if (day !== endDate) {
      state = applyDailyReset(state, config);
    }
  }

  return normalizeStateCandidate(state, config);
}

function collectReplayStartDates({ records = [], stateEvents = [], config = {} }) {
  const dates = [];
  for (const record of records) {
    const date = resolveOperationalDateForRecord(record, config);
    if (date) dates.push(date);
  }
  for (const event of stateEvents) {
    const date = resolveOperationalDateForStateEvent(event, config);
    if (date) dates.push(date);
  }
  return dates;
}

function resolveSimulationStartDate({
  currentUser,
  todayOperationalDate,
  config = {},
  records = [],
  stateEvents = [],
}) {
  const lookbackStartDate = shiftDate(todayOperationalDate, -(normalizeMaxUnreadDays(config) + 2));
  const replayStartDate = collectReplayStartDates({ records, stateEvents, config })
    .filter(date => compareDateStrings(date, todayOperationalDate) <= 0)
    .sort(compareDateStrings)[0];
  if (replayStartDate) {
    return compareDateStrings(replayStartDate, lookbackStartDate) > 0
      ? replayStartDate
      : lookbackStartDate;
  }

  const createdAtOperationalDate = resolveOperationalDate(currentUser?.createdAt, config);
  if (!createdAtOperationalDate || compareDateStrings(createdAtOperationalDate, todayOperationalDate) > 0) {
    return lookbackStartDate;
  }
  return compareDateStrings(createdAtOperationalDate, lookbackStartDate) > 0
    ? createdAtOperationalDate
    : lookbackStartDate;
}

function selectBaselineState({
  currentUser,
  beforeRecords = [],
  stateEvents = [],
  userId = null,
  startDate,
  endDate,
  config = {},
}) {
  const targetState = normalizeStateCandidate(currentUser, config);

  for (const candidateState of enumerateCandidateStates(config)) {
    const simulated = simulateUserState({
      baselineState: candidateState,
      records: beforeRecords,
      stateEvents,
      userId,
      startDate,
      endDate,
      config,
    });

    if (statesEqual(simulated, targetState)) {
      return {
        baselineState: candidateState,
        baselineMatched: true,
      };
    }
  }

  return {
    baselineState: targetState,
    baselineMatched: false,
  };
}

function normalizeRecordDays(record = {}) {
  const value = Number(record?.days);
  if (Number.isFinite(value) && value > 0) return Math.floor(value);
  return 1;
}

export function expandRecordCoverageDates(record = {}, config = {}) {
  const endDate = resolveOperationalDateForRecord(record, config);
  if (!endDate) return [];

  const days = normalizeRecordDays(record);
  const dates = [];
  for (let index = 0; index < days; index += 1) {
    const coveredDate = shiftDate(endDate, -index);
    if (!coveredDate) break;
    dates.push(coveredDate);
  }
  return dates;
}

function buildReadingStatusPayload(record = {}) {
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

async function syncReadingStatusFiles({
  db,
  userId,
  records = [],
  affectedRecords = [],
  config = {},
}) {
  if (typeof db?.updateUserReadingStatus !== 'function') return;

  const impactedDates = new Set();
  for (const record of affectedRecords) {
    for (const date of expandRecordCoverageDates(record, config)) {
      impactedDates.add(date);
    }
  }

  if (impactedDates.size === 0) return;

  const unlockedRecords = filterUnlockedRecords(records, userId);

  for (const impactedDate of impactedDates) {
    const coveringRecords = unlockedRecords
      .filter(record => expandRecordCoverageDates(record, config).includes(impactedDate));

    if (coveringRecords.length > 0) {
      const latestRecord = sortRecords(coveringRecords, config).at(-1);
      await db.updateUserReadingStatus(userId, impactedDate, buildReadingStatusPayload(latestRecord));
      continue;
    }

    await db.updateUserReadingStatus(userId, impactedDate, {
      is_read: false,
      completed: false,
      source: null,
      messageId: null,
    });
  }
}

// 纯函数：基于记录推导用户应有状态，不做持久化
// 供重复消息补偿路径和完整重算路径共用
export function deriveUserStateFromRecordChange({
  currentUser,
  userId,
  beforeRecords = [],
  afterRecords = [],
  affectedRecords = [],
  stateEvents = [],
  config = {},
  referenceTime = Date.now(),
}) {
  const effectiveUserId = userId || currentUser?.id;
  const todayOperationalDate = resolveOperationalDate(referenceTime, config);
  const startDate = resolveSimulationStartDate({
    currentUser,
    todayOperationalDate,
    config,
    records: [...beforeRecords, ...afterRecords, ...affectedRecords],
    stateEvents,
  });
  const filteredAfterRecords = filterUnlockedRecords(afterRecords, effectiveUserId);
  const filteredBeforeRecords = filterUnlockedRecords(beforeRecords, effectiveUserId);
  const filteredStateEvents = filterFinalStateEvents(stateEvents, effectiveUserId, config)
    .filter(event => {
      const operationalDate = resolveOperationalDateForStateEvent(event, config);
      return operationalDate && compareDateStrings(operationalDate, startDate) >= 0;
    });
  const baseline = selectBaselineState({
    currentUser,
    beforeRecords: filteredBeforeRecords,
    stateEvents: filteredStateEvents,
    userId: effectiveUserId,
    startDate,
    endDate: todayOperationalDate,
    config,
  });

  const updates = simulateUserState({
    baselineState: baseline.baselineState,
    records: filteredAfterRecords,
    stateEvents: filteredStateEvents,
    userId: effectiveUserId,
    startDate,
    endDate: todayOperationalDate,
    config,
  });

  return {
    updates: {
      isRead: updates.isRead,
      unreadDays: updates.unreadDays,
      frozen: updates.frozen,
      maxUnreadDays: updates.maxUnreadDays,
    },
    baselineMatched: baseline.baselineMatched,
    window: {
      startDate,
      endDate: todayOperationalDate,
    },
  };
}

export function deriveOutstandingUnreadDaysFromHistory({
  currentUser,
  userId,
  records = [],
  stateEvents = [],
  config = {},
  referenceTime = Date.now(),
}) {
  const hasHistory = Array.isArray(records) && records.length > 0
    || Array.isArray(stateEvents) && stateEvents.length > 0;
  if (!hasHistory) {
    const snapshotUnreadDays = Number(currentUser?.unreadDays);
    if (Number.isFinite(snapshotUnreadDays) && snapshotUnreadDays > 0) {
      return snapshotUnreadDays;
    }
  }

  const result = deriveUserStateFromRecordChange({
    currentUser,
    userId,
    beforeRecords: records,
    afterRecords: records,
    affectedRecords: [],
    stateEvents,
    config,
    referenceTime,
  });

  const unreadDays = Number(result?.updates?.unreadDays);
  if (!Number.isFinite(unreadDays)) {
    return 1;
  }
  return Math.max(1, unreadDays || 0);
}

export async function recomputeUserStateFromRecordChange({
  db,
  userId,
  currentUser,
  beforeRecords = [],
  afterRecords = [],
  affectedRecords = [],
  config = {},
  referenceTime = Date.now(),
}) {
  if (!db || !userId) {
    return { success: false, reason: 'invalid_input' };
  }

  const user = currentUser || await db.getUserById?.(userId);
  if (!user) {
    return { success: false, reason: 'user_not_found' };
  }
  const latestStateEvents = typeof db.listReadingStateEvents === 'function'
    ? await db.listReadingStateEvents({ userId, final: true })
    : [];

  const result = deriveUserStateFromRecordChange({
    currentUser: user,
    userId,
    beforeRecords,
    afterRecords,
    affectedRecords,
    stateEvents: latestStateEvents,
    config,
    referenceTime,
  });

  if (typeof db.applyDerivedReadingState === 'function') {
    await db.applyDerivedReadingState(userId, result.updates);
  } else {
    await db.updateUser(userId, result.updates);
  }
  await syncReadingStatusFiles({ db, userId, records: afterRecords, affectedRecords, config });
  publishCheckinLiveSync({
    type: 'user_state_recomputed',
    scope: 'devotional_checkin',
    reason: 'record_recomputed',
    userId,
    recordId: affectedRecords[0]?.id || null,
    source: affectedRecords[0]?.source || null,
    businessDate: resolveOperationalDayWindow(referenceTime, config).businessDate,
    groupIds: affectedRecords.map(record => record?.chatId).filter(Boolean),
  });

  return {
    success: true,
    ...result,
  };
}

export default {
  resolveOperationalDate,
  normalizeOperationalDateString,
  resolveOperationalDayWindow,
  shiftOperationalDate,
  expandRecordCoverageDates,
  deriveUserStateFromRecordChange,
  deriveOutstandingUnreadDaysFromHistory,
  recomputeUserStateFromRecordChange,
};
