import { buildConsistencyIssues } from '../../../backend/domain/checkin/checkin-diagnostics-issue-service.js';

const config = { resetHour: 4, resetMinute: 5, maxUnreadDays: 7 };

function readStatus(record) {
  return {
    is_read: true,
    completed: true,
    messageId: record.messageId,
    timestamp: record.timestamp,
  };
}

function applyEntry(record, nextState, previousState = { isRead: false, unreadDays: 1, frozen: false }) {
  return {
    id: `apply-${record.id}`,
    userId: record.userId,
    action: 'apply_record_state',
    source: record.source || 'whatsapp-auto',
    businessDate: record.date,
    timestamp: record.timestamp,
    recordId: record.id,
    state: nextState,
    payload: {
      state: nextState,
      recordId: record.id,
      messageId: record.messageId,
    },
    previousState,
    nextState,
    final: true,
  };
}

function baseRecord(overrides = {}) {
  return {
    id: 'rec-1',
    userId: 'u1',
    userName: '用户一',
    date: '2026-05-10',
    days: 1,
    messageId: 'msg-1',
    timestamp: Date.parse('2026-05-10T12:00:00+08:00'),
    source: 'whatsapp-auto',
    locked: false,
    ...overrides,
  };
}

describe('checkin diagnostics consistency issues', () => {
  test('不记录可由欠读余额和次日重置解释的历史状态', () => {
    const record = baseRecord({ days: 3, messageId: 'msg-sun' });
    const users = [{ id: 'u1', name: '孙莉', isRead: false, unreadDays: 2, frozen: false }];
    const issues = buildConsistencyIssues({
      users,
      records: [record],
      date: '2026-05-10',
      statusFiles: [{ userId: 'u1', name: '孙莉', data: readStatus(record) }],
      readingStateEvents: [
        applyEntry(record, { isRead: false, unreadDays: 1, frozen: false }, {
          isRead: false, unreadDays: 4, frozen: false,
        }),
      ],
      config,
      referenceTime: Date.parse('2026-05-11T09:00:00+08:00'),
    });

    expect(issues).toEqual([]);
  });

  test('记录有打卡记录但 reading-status 缺失的真正异常', () => {
    const record = baseRecord();
    const issues = buildConsistencyIssues({
      users: [{ id: 'u1', name: '用户一', isRead: true, unreadDays: 0, frozen: false }],
      records: [record],
      date: '2026-05-10',
      statusFiles: [{ userId: 'u1', name: '用户一', data: null }],
      readingStateEvents: [applyEntry(record, { isRead: true, unreadDays: 0, frozen: false })],
      config,
      referenceTime: Date.parse('2026-05-10T13:00:00+08:00'),
    });

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('record_saved_but_status_file_not_read');
  });

  test('记录有打卡记录但缺少 apply_record_state 的真正异常', () => {
    const record = baseRecord();
    const issues = buildConsistencyIssues({
      users: [{ id: 'u1', name: '用户一', isRead: true, unreadDays: 0, frozen: false }],
      records: [record],
      date: '2026-05-10',
      statusFiles: [{ userId: 'u1', name: '用户一', data: readStatus(record) }],
      readingStateEvents: [],
      config,
      referenceTime: Date.parse('2026-05-10T13:00:00+08:00'),
    });

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('record_saved_but_apply_event_missing');
  });

  test('记录 reading-status 已读但找不到对应记录的真正异常', () => {
    const issues = buildConsistencyIssues({
      users: [{ id: 'u1', name: '用户一', isRead: true, unreadDays: 0, frozen: false }],
      records: [],
      date: '2026-05-10',
      statusFiles: [{ userId: 'u1', name: '用户一', data: { is_read: true, messageId: 'missing' } }],
      config,
      referenceTime: Date.parse('2026-05-10T13:00:00+08:00'),
    });

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('reading_status_record_missing');
  });

  test('记录 apply_record_state 存在但找不到对应记录的真正异常', () => {
    const record = baseRecord({ id: 'missing-rec' });
    const issues = buildConsistencyIssues({
      users: [{ id: 'u1', name: '用户一', isRead: true, unreadDays: 0, frozen: false }],
      records: [],
      date: '2026-05-10',
      statusFiles: [],
      readingStateEvents: [applyEntry(record, { isRead: true, unreadDays: 0, frozen: false })],
      config,
      referenceTime: Date.parse('2026-05-10T13:00:00+08:00'),
    });

    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('apply_event_record_missing');
  });

  test('记录当前卡片无法由记录、重置或后续事件解释的真正异常', () => {
    const record = baseRecord();
    const issues = buildConsistencyIssues({
      users: [{ id: 'u1', name: '用户一', isRead: false, unreadDays: 5, frozen: false }],
      records: [record],
      date: '2026-05-10',
      statusFiles: [{ userId: 'u1', name: '用户一', data: readStatus(record) }],
      readingStateEvents: [applyEntry(record, { isRead: true, unreadDays: 0, frozen: false })],
      config,
      referenceTime: Date.parse('2026-05-11T09:00:00+08:00'),
    });

    expect(issues).toHaveLength(1);
    expect(issues[0]).toEqual(expect.objectContaining({
      type: 'user_card_state_unexplained',
      expectedState: { isRead: false, unreadDays: 1, frozen: false },
    }));
  });
});
