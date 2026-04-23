import { publishCheckinLiveSync } from './live-sync-service.js';
import { deriveUserStateFromRecordChange } from './recompute-service.js';

function hasSameReadingState(currentUser = {}, nextState = {}) {
  return Boolean(currentUser?.isRead) === Boolean(nextState?.isRead)
    && Boolean(currentUser?.frozen) === Boolean(nextState?.frozen)
    && Number(currentUser?.unreadDays) === Number(nextState?.unreadDays);
}

export async function reconcileDevotionalUserStates({
  db,
  referenceTime = Date.now(),
  source = 'daily_reconcile',
} = {}) {
  if (!db || typeof db.getUsers !== 'function') {
    return { success: false, reason: 'invalid_input' };
  }

  const users = await db.getUsers();
  const config = await db.getConfig?.() || {};
  const fixes = [];

  for (const user of users) {
    const records = typeof db.getCheckinRecords === 'function'
      ? await db.getCheckinRecords({ userId: user.id })
      : [];
    const stateEvents = typeof db.listReadingStateEvents === 'function'
      ? await db.listReadingStateEvents({ userId: user.id, final: true })
      : [];
    const derived = deriveUserStateFromRecordChange({
      currentUser: user,
      userId: user.id,
      beforeRecords: records,
      afterRecords: records,
      affectedRecords: records,
      stateEvents,
      config,
      referenceTime,
    });

    if (hasSameReadingState(user, derived.updates)) {
      continue;
    }

    const updatedUser = typeof db.applyDerivedReadingState === 'function'
      ? await db.applyDerivedReadingState(user.id, derived.updates)
      : await db.updateUser(user.id, derived.updates);

    if (typeof db.appendReadingStateAuditEntry === 'function') {
      await db.appendReadingStateAuditEntry({
        userId: user.id,
        action: 'reconcile_snapshot',
        source,
        timestamp: referenceTime,
        businessDate: derived?.window?.endDate || null,
        previousState: {
          isRead: user.isRead,
          unreadDays: user.unreadDays,
          frozen: user.frozen,
        },
        nextState: derived.updates,
      });
    }

    fixes.push({
      userId: user.id,
      userName: user.name || null,
      previousState: {
        isRead: user.isRead,
        unreadDays: user.unreadDays,
        frozen: user.frozen,
      },
      nextState: derived.updates,
      updatedUser,
    });
  }

  if (fixes.length > 0) {
    publishCheckinLiveSync({
      type: 'devotional_state_reconciled',
      scope: 'devotional_checkin',
      reason: source,
      source,
      groupIds: [],
    });
  }

  return {
    success: true,
    fixed: fixes.length,
    fixes,
  };
}

export default {
  reconcileDevotionalUserStates,
};
