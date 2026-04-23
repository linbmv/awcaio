import { db, stopLocalDbTasks } from '../backend/local-db.js';
import { deriveUserStateFromRecordChange } from '../backend/domain/checkin/recompute-service.js';
import { READING_STATE_ACTIONS } from '../backend/domain/checkin/reading-state-event-model.js';

function hasSameReadingState(currentUser = {}, nextState = {}) {
  return Boolean(currentUser?.isRead) === Boolean(nextState?.isRead)
    && Boolean(currentUser?.frozen) === Boolean(nextState?.frozen)
    && Number(currentUser?.unreadDays) === Number(nextState?.unreadDays);
}

async function main() {
  const users = await db.getUsers();
  const config = await db.getConfig?.() || {};
  const migrated = [];

  for (const user of users) {
    const records = await db.getCheckinRecords({ userId: user.id });
    const existingEvents = typeof db.listReadingStateEvents === 'function'
      ? await db.listReadingStateEvents({ userId: user.id, final: true })
      : [];
    const derived = deriveUserStateFromRecordChange({
      currentUser: user,
      userId: user.id,
      beforeRecords: records,
      afterRecords: records,
      affectedRecords: records,
      stateEvents: [],
      config,
      referenceTime: Date.now(),
    });

    if (hasSameReadingState(user, derived.updates) || existingEvents.length > 0) {
      continue;
    }

    const savedEvent = await db.appendReadingStateEvent({
      userId: user.id,
      action: READING_STATE_ACTIONS.LEGACY_SNAPSHOT,
      state: {
        isRead: user.isRead,
        unreadDays: user.unreadDays,
        frozen: user.frozen,
      },
      payload: {
        previousDerivedState: derived.updates,
      },
      source: 'legacy_user_snapshot',
      businessDate: derived?.window?.endDate || null,
      timestamp: Date.now(),
      operatorId: 'migration-script',
      operatorRole: 'system',
      final: true,
    }, config);

    if (typeof db.appendReadingStateAuditEntry === 'function') {
      await db.appendReadingStateAuditEntry({
        userId: user.id,
        action: 'legacy_snapshot_migrated',
        source: 'legacy_user_snapshot',
        eventId: savedEvent.id,
        previousState: derived.updates,
        nextState: savedEvent.state,
        timestamp: Date.now(),
      });
    }

    migrated.push({
      userId: user.id,
      userName: user.name || null,
      state: savedEvent.state,
    });
  }

  console.log(JSON.stringify({
    success: true,
    migrated: migrated.length,
    items: migrated,
  }, null, 2));
}

main()
  .catch((error) => {
    console.error('迁移历史用户状态裁定失败:', error);
    process.exitCode = 1;
  })
  .finally(() => {
    stopLocalDbTasks?.();
  });
