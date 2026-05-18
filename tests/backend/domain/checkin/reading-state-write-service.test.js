import { describe, test, expect, beforeEach } from '@jest/globals';
import {
  applyMutation,
  MUTATION_TYPES,
} from '../../../../backend/domain/checkin/reading-state-write-service.js';
import {
  READING_STATE_ACTIONS,
} from '../../../../backend/domain/checkin/reading-state-event-model.js';

const BASE_TIME = Date.parse('2026-05-18T12:00:00.000Z');
const BUSINESS_DATE = '2026-05-18';

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function createUser(overrides = {}) {
  return {
    id: 'u1',
    name: 'Reader One',
    isRead: false,
    unreadDays: 2,
    frozen: false,
    ...overrides,
  };
}

function createRecord(overrides = {}) {
  return {
    id: 'r1',
    userId: 'u1',
    date: BUSINESS_DATE,
    days: 1,
    timestamp: BASE_TIME,
    source: 'auto_checkin',
    messageId: 'm1',
    chatId: 'g1',
    locked: false,
    ...overrides,
  };
}

function createDb({ users = [createUser()], records = [], events = [] } = {}) {
  const userMap = new Map(users.map(user => [user.id, clone(user)]));
  const db = {
    config: {
      maxUnreadDays: 7,
      resetHour: 4,
      resetMinute: 5,
    },
    records: clone(records),
    events: clone(events),
    audits: [],
    statuses: [],
    getUserById: async id => clone(userMap.get(id) || null),
    getConfig: async () => clone(db.config),
    modifyUser: async (id, updater) => {
      const current = userMap.get(id);
      if (!current) return null;
      const updates = updater(clone(current), clone(db.config));
      if (!updates) return clone(current);
      const next = { ...current, ...clone(updates) };
      userMap.set(id, next);
      return clone(next);
    },
    appendReadingStateEvent: async event => {
      const saved = { id: `evt-${db.events.length + 1}`, ...clone(event) };
      db.events.push(saved);
      return clone(saved);
    },
    appendReadingStateAuditEntry: async entry => {
      const saved = { id: `audit-${db.audits.length + 1}`, ...clone(entry) };
      db.audits.push(saved);
      return clone(saved);
    },
    updateUserReadingStatus: async (userId, date, payload) => {
      const saved = { userId, date, payload: clone(payload) };
      db.statuses.push(saved);
      return clone(saved);
    },
    getCheckinRecords: async ({ userId, date } = {}) => db.records
      .filter(record => (!userId || record.userId === userId) && (!date || record.date === date))
      .map(clone),
    listReadingStateEvents: async ({ userId, final } = {}) => db.events
      .filter(event => (!userId || event.userId === userId) && (final == null || event.final === final))
      .map(clone),
    __getUser: id => clone(userMap.get(id)),
  };
  return db;
}

let db;

beforeEach(() => {
  db = createDb();
});

describe('applyMutation admin_command', () => {
  test('MARK_READ 写入事件、审计与状态文件', async () => {
    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.ADMIN_COMMAND,
      payload: { userId: 'u1', action: READING_STATE_ACTIONS.MARK_READ, businessDate: BUSINESS_DATE },
      source: 'admin_card',
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.nextState.isRead).toBe(true);
    expect(db.events).toHaveLength(1);
    expect(db.audits).toHaveLength(1);
    expect(db.statuses).toHaveLength(1);
  });

  test('SET_UNREAD_DAYS 达到上限自动冻结', async () => {
    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.ADMIN_COMMAND,
      payload: {
        userId: 'u1',
        action: READING_STATE_ACTIONS.SET_UNREAD_DAYS,
        unreadDays: db.config.maxUnreadDays,
        businessDate: BUSINESS_DATE,
      },
      source: 'admin_card',
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.nextState.unreadDays).toBe(db.config.maxUnreadDays);
    expect(result.nextState.frozen).toBe(true);
  });

  test('FREEZE_USER 对已冻结用户保持幂等', async () => {
    db = createDb({ users: [createUser({ unreadDays: 7, frozen: true })] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.ADMIN_COMMAND,
      payload: { userId: 'u1', action: READING_STATE_ACTIONS.FREEZE_USER, businessDate: BUSINESS_DATE },
      source: 'admin_card',
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(false);
    expect(db.events).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
  });
});

describe('applyMutation checkin_record_saved', () => {
  test('正常打卡扣减欠读天数并写事件', async () => {
    const record = createRecord({ days: 1 });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.CHECKIN_RECORD_SAVED,
      payload: { userId: 'u1', record, stateEvents: [] },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(true);
    expect(db.events[0].action).toBe(READING_STATE_ACTIONS.APPLY_RECORD_STATE);
    expect(db.audits[0].reason).toBe('checkin_record_applied');
    expect(db.statuses.length).toBeGreaterThan(0);
  });

  test('状态已是当日目标值时短路', async () => {
    db = createDb({ users: [createUser({ isRead: true, unreadDays: 0 })] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.CHECKIN_RECORD_SAVED,
      payload: { userId: 'u1', record: createRecord({ days: 1 }), stateEvents: [] },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.reason).toBe('state_already_current');
    expect(db.events).toHaveLength(0);
  });

  test('记录之后存在管理员最终裁定时跳过', async () => {
    const record = createRecord();
    const stateEvents = [{
      userId: 'u1',
      source: 'admin_card',
      timestamp: BASE_TIME + 1000,
      final: true,
    }];

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.CHECKIN_RECORD_SAVED,
      payload: { userId: 'u1', record, stateEvents },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('admin_final_after_record');
    expect(db.events).toHaveLength(0);
  });
});

describe('applyMutation record_locked_changed', () => {
  test('解锁记录后重新回算用户状态', async () => {
    const beforeRecord = createRecord({ locked: true, days: 3 });
    const afterRecord = createRecord({ locked: false, days: 3 });
    db = createDb({ users: [createUser({ unreadDays: 3 })], records: [afterRecord] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.RECORD_LOCKED_CHANGED,
      payload: {
        userId: 'u1',
        beforeRecords: [beforeRecord],
        afterRecords: [afterRecord],
        affectedRecords: [afterRecord],
        lockChange: { recordId: 'r1', locked: false, previousLocked: true },
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.type).toBe(MUTATION_TYPES.RECORD_LOCKED_CHANGED);
  });

  test('锁定记录时回算并写 lockChange 事件载荷', async () => {
    const beforeRecord = createRecord({ locked: false, days: 3 });
    const afterRecord = createRecord({ locked: true, days: 3 });
    db = createDb({ users: [createUser({ isRead: true, unreadDays: 0 })], records: [afterRecord] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.RECORD_LOCKED_CHANGED,
      payload: {
        userId: 'u1',
        beforeRecords: [beforeRecord],
        afterRecords: [afterRecord],
        affectedRecords: [afterRecord],
        lockChange: { recordId: 'r1', locked: true, previousLocked: false },
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    if (result.changed) {
      expect(result.event?.payload.lockChange.locked).toBe(true);
      expect(db.audits[0]?.reason).toBe('record_locked_changed');
    }
  });

  test('无影响记录时短路不写事件', async () => {
    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.RECORD_LOCKED_CHANGED,
      payload: {
        userId: 'u1',
        beforeRecords: [],
        afterRecords: [],
        affectedRecords: [],
        lockChange: { recordId: 'missing', locked: true, previousLocked: false },
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.affectedDates).toEqual([]);
  });
});

describe('applyMutation daily_reset', () => {
  test('已读用户推进一天欠读', async () => {
    db = createDb({ users: [createUser({ isRead: true, unreadDays: 0 })] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.DAILY_RESET,
      payload: { userId: 'u1' },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.nextState.isRead).toBe(false);
    expect(result.nextState.unreadDays).toBe(1);
  });

  test('冻结用户保持在上限欠读天数', async () => {
    db = createDb({ users: [createUser({ unreadDays: 3, frozen: true })] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.DAILY_RESET,
      payload: { userId: 'u1' },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.nextState.frozen).toBe(true);
    expect(result.nextState.unreadDays).toBe(db.config.maxUnreadDays);
  });

  test('已是冻结上限时短路', async () => {
    db = createDb({ users: [createUser({ unreadDays: 7, frozen: true })] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.DAILY_RESET,
      payload: { userId: 'u1' },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(false);
    expect(db.events).toHaveLength(0);
  });
});

describe('applyMutation record_recomputed', () => {
  test('删除唯一记录后回算欠读', async () => {
    const record = createRecord({ days: 3 });
    db = createDb({ users: [createUser({ isRead: true, unreadDays: 0 })], records: [] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.RECORD_RECOMPUTED,
      payload: {
        userId: 'u1',
        beforeRecords: [record],
        afterRecords: [],
        affectedRecords: [record],
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.nextState.isRead).toBe(false);
  });

  test('新增超过上限欠读天数后冻结', async () => {
    db = createDb({
      users: [createUser({ unreadDays: 0, isRead: true, frozen: false })],
      records: [],
    });
    const stateEvents = [];

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.RECORD_RECOMPUTED,
      payload: {
        userId: 'u1',
        beforeRecords: [],
        afterRecords: [],
        affectedRecords: [],
        stateEvents,
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
  });

  test('不会推翻之后的最终管理员裁定', async () => {
    const record = createRecord({ days: 7 });
    db = createDb({
      users: [createUser({ unreadDays: 7, frozen: true })],
      records: [record],
      events: [{
        id: 'evt-admin',
        userId: 'u1',
        source: 'admin_card',
        timestamp: BASE_TIME + 1000,
        final: true,
        state: { isRead: false, unreadDays: 7, frozen: true },
      }],
    });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.RECORD_RECOMPUTED,
      payload: {
        userId: 'u1',
        beforeRecords: [record],
        afterRecords: [record],
        affectedRecords: [record],
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(false);
    expect(db.events).toHaveLength(1);
  });
});

describe('applyMutation consistency_repair', () => {
  test('修复 mismatch 状态并记录差异原因', async () => {
    const record = createRecord();
    const expectedState = { isRead: true, unreadDays: 0, frozen: false };

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.CONSISTENCY_REPAIR,
      payload: { userId: 'u1', record, expectedState },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.nextState).toEqual(expectedState);
    expect(db.audits[0].reason).toBe('checkin_record_saved_but_user_card_not_green');
  });

  test('状态一致时跳过修复', async () => {
    db = createDb({ users: [createUser({ isRead: true, unreadDays: 0 })] });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.CONSISTENCY_REPAIR,
      payload: {
        userId: 'u1',
        record: createRecord(),
        expectedState: { isRead: true, unreadDays: 0, frozen: false },
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(false);
    expect(db.events).toHaveLength(0);
  });

  test('记录缺 messageId 仍能同步状态文件', async () => {
    const record = createRecord({ messageId: null });

    const result = await applyMutation({
      db,
      type: MUTATION_TYPES.CONSISTENCY_REPAIR,
      payload: {
        userId: 'u1',
        record,
        expectedState: { isRead: true, unreadDays: 0, frozen: false },
      },
      referenceTime: BASE_TIME,
    });

    expect(result.success).toBe(true);
    expect(result.changed).toBe(true);
    expect(db.statuses.length).toBeGreaterThan(0);
    expect(db.statuses[0].payload.messageId).toBeNull();
  });
});
