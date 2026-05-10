import { applyDailyUnreadProgress } from './checkin-state-engine.js';
import {
  expandRecordCoverageDates,
  resolveOperationalDate,
  shiftOperationalDate,
} from './recompute-service.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

const APPLY_RECORD_STATE = 'apply_record_state';

function normalizeUserState(user = {}) {
  return {
    isRead: Boolean(user?.isRead) && !Boolean(user?.frozen),
    unreadDays: Number.isFinite(Number(user?.unreadDays)) ? Number(user.unreadDays) : 0,
    frozen: Boolean(user?.frozen),
  };
}

function isReadStatus(status = {}) {
  return Boolean(status?.is_read) || Boolean(status?.completed);
}

function summarizeRecord(record = {}) {
  return record ? {
    id: record.id || null,
    date: record.date || null,
    dateSource: record.dateSource || null,
    content: record.content || null,
    days: record.days ?? null,
    messageId: record.messageId || null,
    timestamp: record.timestamp || null,
    createdAt: record.createdAt || null,
    source: record.source || null,
    locked: Boolean(record.locked),
    chatId: record.chatId || null,
  } : null;
}

function statesEqual(left = {}, right = {}) {
  const normalizedLeft = normalizeUserState(left);
  const normalizedRight = normalizeUserState(right);
  return normalizedLeft.isRead === normalizedRight.isRead
    && normalizedLeft.unreadDays === normalizedRight.unreadDays
    && normalizedLeft.frozen === normalizedRight.frozen;
}

function recordCoversDate(record = {}, date, config = {}) {
  return expandRecordCoverageDates(record, config).includes(date);
}

function entryTimestamp(entry = {}) {
  return normalizeTimestamp(entry?.timestamp)
    ?? normalizeTimestamp(entry?.createdAt)
    ?? 0;
}

function entryBusinessDate(entry = {}, config = {}) {
  return String(entry?.businessDate || '').slice(0, 10)
    || resolveOperationalDate(entryTimestamp(entry), config);
}

function entryState(entry = {}) {
  const state = entry?.nextState || entry?.state || entry?.payload?.state;
  return state ? normalizeUserState(state) : null;
}

function entryRecordId(entry = {}) {
  return String(entry?.recordId || entry?.payload?.recordId || '').trim();
}

function entryMessageId(entry = {}) {
  return String(entry?.messageId || entry?.payload?.messageId || '').trim();
}

function summarizeEntry(entry = {}) {
  return entry ? {
    id: entry.id || null,
    action: entry.action || null,
    source: entry.source || null,
    businessDate: entry.businessDate || null,
    timestamp: entry.timestamp || null,
    createdAt: entry.createdAt || null,
    recordId: entryRecordId(entry) || null,
    messageId: entryMessageId(entry) || null,
    state: entryState(entry),
  } : null;
}

function isApplyRecordEntry(entry = {}) {
  return entry?.action === APPLY_RECORD_STATE && Boolean(entryState(entry));
}

function findApplyEntry({ entries = [], userId, record = {} }) {
  return entries
    .filter(entry => String(entry?.userId || '') === String(userId))
    .filter(isApplyRecordEntry)
    .filter(entry => entryRecordId(entry) === String(record.id || '')
      || entryMessageId(entry) === String(record.messageId || ''))
    .sort((left, right) => entryTimestamp(right) - entryTimestamp(left))[0] || null;
}

function applyResetsUntil(state, fromDate, toDate, config = {}) {
  let currentDate = fromDate;
  let nextState = normalizeUserState(state);
  while (currentDate && toDate) {
    const nextDate = shiftOperationalDate(currentDate, 1);
    if (!nextDate || String(nextDate).localeCompare(String(toDate)) > 0) break;
    nextState = normalizeUserState(applyDailyUnreadProgress(nextState, config));
    currentDate = nextDate;
  }
  return nextState;
}

function laterStateEntries({ entries = [], userId, afterEntry, config = {} }) {
  const afterTime = entryTimestamp(afterEntry);
  return entries
    .filter(entry => String(entry?.userId || '') === String(userId))
    .filter(entry => entryState(entry) && entryTimestamp(entry) > afterTime)
    .sort((left, right) => {
      const leftDate = entryBusinessDate(left, config) || '';
      const rightDate = entryBusinessDate(right, config) || '';
      if (leftDate !== rightDate) return leftDate.localeCompare(rightDate);
      return entryTimestamp(left) - entryTimestamp(right);
    });
}

function simulateCurrentState({ baseEntry, entries, userId, date, config, referenceTime }) {
  const currentDate = resolveOperationalDate(referenceTime, config) || date;
  let expectedState = entryState(baseEntry);
  let stateDate = entryBusinessDate(baseEntry, config) || date;

  for (const entry of laterStateEntries({ entries, userId, afterEntry: baseEntry, config })) {
    const eventDate = entryBusinessDate(entry, config) || stateDate;
    expectedState = applyResetsUntil(expectedState, stateDate, eventDate, config);
    expectedState = entryState(entry);
    stateDate = eventDate;
  }

  return applyResetsUntil(expectedState, stateDate, currentDate, config);
}

function buildIssue({ type, user, record = null, status = null, applyEntry = null, expectedState = null }) {
  return {
    type,
    userId: user?.id ?? record?.userId ?? null,
    userName: user?.name || record?.userName || null,
    currentState: user ? normalizeUserState(user) : null,
    expectedState,
    readingStatus: status || null,
    record: summarizeRecord(record),
    applyStateEvent: summarizeEntry(applyEntry),
    administratorDecisionAfterRecord: null,
    possibleResetOverwrite: null,
  };
}

function buildRecordIssues({ dayRecords, entries, userMap, statusMap, date, config, referenceTime }) {
  return dayRecords.map(record => {
    const user = userMap.get(String(record.userId));
    if (!user) return null;
    const status = statusMap.get(String(record.userId));
    const applyEntry = findApplyEntry({ entries, userId: record.userId, record });
    if (!isReadStatus(status)) {
      return buildIssue({ type: 'record_saved_but_status_file_not_read', user, record, status, applyEntry });
    }
    if (!applyEntry) {
      return buildIssue({ type: 'record_saved_but_apply_event_missing', user, record, status });
    }
    const expectedState = simulateCurrentState({
      baseEntry: applyEntry, entries, userId: record.userId, date, config, referenceTime,
    });
    if (statesEqual(user, expectedState)) return null;
    return buildIssue({ type: 'user_card_state_unexplained', user, record, status, applyEntry, expectedState });
  }).filter(Boolean);
}

function statusHasMatchingRecord(status = {}, records = []) {
  const messageId = String(status?.messageId || '').trim();
  if (!messageId) return records.length > 0;
  return records.some(record => String(record?.messageId || '') === messageId);
}

function buildStatusRecordMissingIssues({ statusFiles, recordsByUser, userMap, groupId }) {
  if (groupId) return [];
  return statusFiles
    .filter(item => isReadStatus(item?.data))
    .filter(item => !statusHasMatchingRecord(item.data, recordsByUser.get(String(item.userId)) || []))
    .map(item => buildIssue({
      type: 'reading_status_record_missing',
      user: userMap.get(String(item.userId)) || { id: item.userId, name: item.name },
      status: item.data,
    }));
}

function buildApplyRecordMissingIssues({ entries, dayRecords, userMap, date, config, groupId }) {
  if (groupId) return [];
  const recordIds = new Set(dayRecords.map(record => String(record.id || '')).filter(Boolean));
  const messageIds = new Set(dayRecords.map(record => String(record.messageId || '')).filter(Boolean));
  const seen = new Set();
  return entries
    .filter(isApplyRecordEntry)
    .filter(entry => entryBusinessDate(entry, config) === date && entryRecordId(entry))
    .filter(entry => !recordIds.has(entryRecordId(entry)) && !messageIds.has(entryMessageId(entry)))
    .filter(entry => {
      const key = `${entry?.userId || ''}:${entryRecordId(entry)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(entry => buildIssue({
      type: 'apply_event_record_missing',
      user: userMap.get(String(entry.userId)) || { id: entry.userId, name: null },
      applyEntry: entry,
      expectedState: entryState(entry),
    }));
}

function groupRecordsByUser(records = []) {
  return records.reduce((map, record) => {
    const userId = String(record?.userId || '');
    if (!userId) return map;
    if (!map.has(userId)) map.set(userId, []);
    map.get(userId).push(record);
    return map;
  }, new Map());
}

export function buildConsistencyIssues({
  users = [],
  records = [],
  date,
  statusFiles = [],
  readingStateEvents = [],
  readingStateAudits = [],
  config = {},
  groupId = '',
  referenceTime = Date.now(),
}) {
  const userMap = new Map(users.map(user => [String(user.id), user]));
  const statusMap = new Map(statusFiles.map(item => [String(item.userId), item.data]));
  const entries = [...readingStateEvents, ...readingStateAudits];
  const dayRecords = records
    .filter(record => recordCoversDate(record, date, config) && !record.locked && record.userId);
  const recordsByUser = groupRecordsByUser(dayRecords);
  return [
    ...buildRecordIssues({ dayRecords, entries, userMap, statusMap, date, config, referenceTime }),
    ...buildStatusRecordMissingIssues({ statusFiles, recordsByUser, userMap, groupId }),
    ...buildApplyRecordMissingIssues({ entries, dayRecords, userMap, date, config, groupId }),
  ];
}

export default {
  buildConsistencyIssues,
};
