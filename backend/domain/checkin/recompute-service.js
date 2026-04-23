import { applyCheckinEvent } from './state-reducer.js';
import { publishCheckinLiveSync } from './live-sync-service.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

const SHANGHAI_PARTS_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

function normalizeMaxUnreadDays(config = {}) {
  const value = Number(config?.maxUnreadDays);
  if (Number.isInteger(value) && value > 0) return value;
  return 7;
}

function normalizeResetHour(config = {}) {
  const value = Number(config?.resetHour);
  if (Number.isInteger(value) && value >= 0 && value <= 23) return value;
  return 4;
}

function shiftDate(dateStr, deltaDays) {
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().split('T')[0];
}

export function shiftOperationalDate(dateStr, deltaDays) {
  return shiftDate(dateStr, deltaDays);
}

function buildShanghaiTimestamp(dateStr, hour = 0, minute = 0, second = 0, millisecond = 0) {
  const [year, month, day] = String(dateStr || '').split('-').map(Number);
  if (![year, month, day].every(Number.isInteger)) return null;
  return Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - SHANGHAI_UTC_OFFSET_MS;
}

function compareDateStrings(a, b) {
  return String(a || '').localeCompare(String(b || ''));
}

function getShanghaiParts(input = Date.now()) {
  const date = input instanceof Date ? input : new Date(input);
  const parts = SHANGHAI_PARTS_FORMATTER.formatToParts(date);
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: Number(map.hour || 0),
    minute: Number(map.minute || 0),
    second: Number(map.second || 0),
  };
}

export function resolveOperationalDate(input, config = {}) {
  if (input === null || input === undefined || input === '') return null;

  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }

  const timestamp = normalizeTimestamp(input);
  if (timestamp === null) return null;

  const parts = getShanghaiParts(timestamp);
  let dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  if (parts.hour < normalizeResetHour(config)) {
    dateStr = shiftDate(dateStr, -1);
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
      timezone: 'Asia/Shanghai',
    };
  }

  const resetHour = normalizeResetHour(config);
  const nextBusinessDate = shiftDate(businessDate, 1);
  const windowStart = buildShanghaiTimestamp(businessDate, resetHour, 0, 0, 0);
  const nextWindowStart = buildShanghaiTimestamp(nextBusinessDate, resetHour, 0, 0, 0);

  return {
    businessDate,
    windowStart,
    windowEnd: nextWindowStart === null ? null : nextWindowStart - 1,
    resetHour,
    timezone: 'Asia/Shanghai',
  };
}

function resolveOperationalDateForRecord(record, config = {}) {
  if (!record) return null;
  return resolveOperationalDate(record.timestamp, config)
    || (record.date ? String(record.date).slice(0, 10) : null);
}

function listDateRange(startDate, endDate) {
  const days = [];
  let current = startDate;
  while (compareDateStrings(current, endDate) <= 0) {
    days.push(current);
    current = shiftDate(current, 1);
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

function filterUnlockedRecords(records = [], userId) {
  return records.filter(record => String(record?.userId || '') === String(userId) && !record?.locked);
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

function simulateUserState({ baselineState, records = [], startDate, endDate, config = {} }) {
  const groupedRecords = new Map();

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

  let state = normalizeStateCandidate(baselineState, config);

  for (const day of listDateRange(startDate, endDate)) {
    const dayRecords = groupedRecords.get(day) || [];
    for (const record of dayRecords) {
      state = normalizeStateCandidate(
        applyCheckinEvent(state, { days: record?.days }, { maxUnreadDays: normalizeMaxUnreadDays(config) }),
        config,
      );
    }

    if (day !== endDate) {
      state = applyDailyReset(state, config);
    }
  }

  return normalizeStateCandidate(state, config);
}

function selectBaselineState({ currentUser, beforeRecords = [], startDate, endDate, config = {} }) {
  const targetState = normalizeStateCandidate(currentUser, config);

  for (const candidateState of enumerateCandidateStates(config)) {
    const simulated = simulateUserState({
      baselineState: candidateState,
      records: beforeRecords,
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

export function expandRecordCoverageDates(record = {}) {
  const endDate = record?.date ? String(record.date).slice(0, 10) : null;
  if (!endDate) return [];

  const days = normalizeRecordDays(record);
  return Array.from({ length: days }, (_, index) => shiftDate(endDate, -index));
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

async function syncReadingStatusFiles({ db, userId, records = [], affectedRecords = [] }) {
  if (typeof db?.updateUserReadingStatus !== 'function') return;

  const impactedDates = new Set();
  for (const record of affectedRecords) {
    for (const date of expandRecordCoverageDates(record)) {
      impactedDates.add(date);
    }
  }

  if (impactedDates.size === 0) return;

  const unlockedRecords = filterUnlockedRecords(records, userId);

  for (const impactedDate of impactedDates) {
    const coveringRecords = unlockedRecords.filter(record => expandRecordCoverageDates(record).includes(impactedDate));

    if (coveringRecords.length > 0) {
      const latestRecord = sortRecords(coveringRecords).at(-1);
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
  config = {},
  referenceTime = Date.now(),
}) {
  const effectiveUserId = userId || currentUser?.id;
  const todayOperationalDate = resolveOperationalDate(referenceTime, config);
  const lookbackStartDate = shiftDate(todayOperationalDate, -(normalizeMaxUnreadDays(config) + 2));
  const candidateDates = [lookbackStartDate];

  for (const record of [...beforeRecords, ...afterRecords, ...affectedRecords]) {
    const operationalDate = resolveOperationalDateForRecord(record, config);
    if (operationalDate) {
      candidateDates.push(operationalDate);
    }
  }

  const startDate = [...candidateDates].sort(compareDateStrings)[0] || lookbackStartDate;
  const filteredBeforeRecords = filterUnlockedRecords(beforeRecords, effectiveUserId);
  const filteredAfterRecords = filterUnlockedRecords(afterRecords, effectiveUserId);

  const { baselineState, baselineMatched } = selectBaselineState({
    currentUser,
    beforeRecords: filteredBeforeRecords,
    startDate,
    endDate: todayOperationalDate,
    config,
  });

  const updates = simulateUserState({
    baselineState,
    records: filteredAfterRecords,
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
    baselineMatched,
    window: {
      startDate,
      endDate: todayOperationalDate,
    },
  };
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

  const result = deriveUserStateFromRecordChange({
    currentUser: user,
    userId,
    beforeRecords,
    afterRecords,
    affectedRecords,
    config,
    referenceTime,
  });

  await db.updateUser(userId, result.updates);
  await syncReadingStatusFiles({ db, userId, records: afterRecords, affectedRecords });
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
  resolveOperationalDayWindow,
  shiftOperationalDate,
  expandRecordCoverageDates,
  deriveUserStateFromRecordChange,
  recomputeUserStateFromRecordChange,
};
