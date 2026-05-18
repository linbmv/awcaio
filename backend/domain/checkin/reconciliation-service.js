import { applyMutation, MUTATION_TYPES } from './reading-state-write-service.js';
import { publishCheckinLiveSync } from './live-sync-service.js';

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

    const mutation = await applyMutation({
      db,
      type: MUTATION_TYPES.RECORD_RECOMPUTED,
      payload: {
        userId: user.id,
        currentUser: user,
        beforeRecords: records,
        afterRecords: records,
        affectedRecords: records,
        stateEvents,
        suppressLiveSync: true,
      },
      source,
      auditContext: { reason: 'reconcile_snapshot' },
      referenceTime,
      config,
    });

    if (!mutation.success || !mutation.changed) {
      continue;
    }

    fixes.push({
      userId: user.id,
      userName: user.name || null,
      previousState: mutation.previousState,
      nextState: mutation.nextState,
      updatedUser: mutation.user,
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
