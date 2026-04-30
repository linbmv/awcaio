import { applyCheckinEvent } from './state-reducer.js';
import { expandRecordCoverageDates } from './recompute-service.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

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
  return {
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
  };
}

function findLaterAdminDecision({ events = [], audits = [], userId, record = {} }) {
  const recordTimestamp = normalizeTimestamp(record?.timestamp) ?? 0;
  return [...events, ...audits].find(entry => {
    if (String(entry?.userId || '') !== String(userId)) return false;
    const entryTimestamp = normalizeTimestamp(entry?.timestamp) ?? 0;
    if (entryTimestamp <= recordTimestamp) return false;
    return entry?.operatorRole === 'admin'
      || ['admin_card', 'audit_panel'].includes(String(entry?.source || ''));
  }) || null;
}

function buildExpectedState({ user = {}, record = {}, config = {} }) {
  return normalizeUserState(applyCheckinEvent(user, { days: record.days }, config));
}

function classifyConsistencyIssue({ currentState, expectedState, status, adminDecision }) {
  if (adminDecision) return 'admin_final_after_record';
  if (!isReadStatus(status)) return 'record_saved_but_status_file_not_read';
  if (expectedState.isRead && !currentState.isRead) {
    return 'record_saved_but_user_card_not_green';
  }
  return 'record_saved_but_user_card_state_mismatch';
}

function statesEqual(left = {}, right = {}) {
  return left.isRead === right.isRead
    && left.unreadDays === right.unreadDays
    && left.frozen === right.frozen;
}

function recordCoversDate(record = {}, date, config = {}) {
  return expandRecordCoverageDates(record, config).includes(date);
}

function buildConsistencyIssue({
  user,
  record,
  status,
  readingStateEvents,
  readingStateAudits,
  config,
}) {
  if (!user) return null;
  const currentState = normalizeUserState(user);
  const expectedState = buildExpectedState({ user, record, config });
  if (statesEqual(currentState, expectedState) && isReadStatus(status)) return null;
  const adminDecision = findLaterAdminDecision({
    events: readingStateEvents,
    audits: readingStateAudits,
    userId: user.id,
    record,
  });
  return {
    type: classifyConsistencyIssue({ currentState, expectedState, status, adminDecision }),
    userId: user.id,
    userName: user.name,
    currentState,
    expectedState,
    readingStatus: status || null,
    record: summarizeRecord(record),
    administratorDecisionAfterRecord: adminDecision || null,
    possibleResetOverwrite: null,
  };
}

export function buildConsistencyIssues({
  users = [],
  records = [],
  date,
  statusFiles = [],
  readingStateEvents = [],
  readingStateAudits = [],
  config = {},
}) {
  const userMap = new Map(users.map(user => [String(user.id), user]));
  const statusMap = new Map(statusFiles.map(item => [String(item.userId), item.data]));
  return records
    .filter(record => recordCoversDate(record, date, config) && !record.locked && record.userId)
    .map(record => buildConsistencyIssue({
      user: userMap.get(String(record.userId)),
      record,
      status: statusMap.get(String(record.userId)),
      readingStateEvents,
      readingStateAudits,
      config,
    }))
    .filter(Boolean);
}

export default {
  buildConsistencyIssues,
};
