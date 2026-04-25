import {
  expandRecordCoverageDates,
  resolveOperationalDayWindow,
} from './recompute-service.js';
import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js';

function sameGroup(record = {}, groupId = '') {
  return !groupId || !record.chatId || record.chatId === groupId;
}

function coversBusinessDate(record = {}, businessDate) {
  if (!businessDate || record?.locked || !record?.userId) return false;
  return expandRecordCoverageDates(record).includes(businessDate);
}

export function collectEffectiveReadUserIds(records = [], businessDate, { groupId = '' } = {}) {
  return new Set(records
    .filter(record => sameGroup(record, groupId) && coversBusinessDate(record, businessDate))
    .map(record => String(record.userId)));
}

function userNeedsReadRepair(user = {}, readUserIds = new Set()) {
  return readUserIds.has(String(user.id))
    && (!user.isRead || Number(user.unreadDays || 0) > 0 || user.frozen);
}

async function resolveCandidateUsers(db, users = []) {
  if (Array.isArray(users) && users.length > 0) {
    return users;
  }
  return typeof db.getUsers === 'function' ? await db.getUsers() : [];
}

async function markUserReadForStatistics({ db, user, businessDate, source }) {
  const state = { isRead: true, unreadDays: 0, frozen: false };
  const updatedUser = typeof db.applyDerivedReadingState === 'function'
    ? await db.applyDerivedReadingState(user.id, state)
    : await db.updateUser(user.id, state);
  if (typeof db.updateUserReadingStatus === 'function') {
    await db.updateUserReadingStatus(user.id, businessDate, {
      is_read: true,
      completed: true,
      timestamp: Date.now(),
      read_time: new Date().toISOString(),
      source,
      messageId: null,
    });
  }
  return updatedUser;
}

export async function reconcileGroupReadingState({
  db,
  users = [],
  groupId = '',
  businessDate = null,
  referenceTime = Date.now(),
  source = 'statistics_reconcile',
} = {}) {
  const day = businessDate || resolveOperationalDayWindow(referenceTime, await db.getConfig?.()).businessDate;
  const records = await db.getCheckinRecords(groupId ? { chatId: groupId } : {});
  const readUserIds = collectEffectiveReadUserIds(records, day, { groupId });
  const candidateUsers = await resolveCandidateUsers(db, users);
  const fixedUsers = [];

  for (const user of candidateUsers) {
    if (!userNeedsReadRepair(user, readUserIds)) continue;
    const updatedUser = await markUserReadForStatistics({ db, user, businessDate: day, source });
    fixedUsers.push({ id: user.id, name: user.name, previous: {
      isRead: user.isRead,
      unreadDays: user.unreadDays,
      frozen: user.frozen,
    }, next: updatedUser });
  }

  if (fixedUsers.length > 0) {
    await appendAutoCheckinAuditLog({
      type: 'state_reconciliation',
      phase: 'statistics_before_send',
      groupId,
      reason: 'record_state_mismatch_repaired',
      details: { businessDate: day, fixedUsers },
    });
  }

  return { businessDate: day, readUserIds, fixedUsers, records };
}

export default {
  collectEffectiveReadUserIds,
  reconcileGroupReadingState,
};
