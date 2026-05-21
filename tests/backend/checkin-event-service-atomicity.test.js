import { describe, expect, jest, test } from '@jest/globals';
import { ingestWhatsAppCheckinEvent } from '../../backend/domain/checkin/event-service.js';

function buildEvent(overrides = {}) {
  return {
    user: { id: 'user-1', name: 'Atomic User', isRead: false, unreadDays: 1 },
    mode: 'self',
    line: '读经完成',
    date: '2026-03-08',
    days: 1,
    parsedUserName: 'Atomic User',
    needsAdminReview: false,
    senderJid: '8613800000000@s.whatsapp.net',
    senderName: 'Atomic User',
    messageId: 'atomic-msg-1',
    chatId: 'group@g.us',
    timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
    source: 'whatsapp-auto',
    ...overrides,
  };
}

function buildSavedRecord(event, id) {
  return {
    id,
    userId: event.user?.id ?? null,
    userName: event.user?.name ?? null,
    whatsappId: event.senderJid,
    chatId: event.chatId,
    date: event.date,
    messageId: event.messageId,
    content: event.line,
    days: event.days,
    timestamp: event.timestamp,
    autoDetected: true,
    locked: Boolean(event.needsAdminReview),
  };
}

describe('checkin event service atomicity', () => {
  test('rolls back saved checkin record when post-save state update fails', async () => {
    const db = {
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      saveCheckinRecord: jest.fn().mockResolvedValue({ success: true, checkinId: 'record-1' }),
      deleteCheckinRecord: jest.fn().mockResolvedValue({ success: true, deletedCount: 1 }),
      listReadingStateEvents: jest.fn().mockResolvedValue([]),
      modifyUser: jest.fn().mockRejectedValue(new Error('state write failed')),
    };

    const result = await ingestWhatsAppCheckinEvent({
      db,
      event: buildEvent(),
      config: { maxUnreadDays: 7 },
    });

    expect(result).toEqual(expect.objectContaining({
      success: false,
      saved: false,
      userUpdated: false,
      reason: 'post_save_state_update_failed',
      error: 'state write failed',
      partial: false,
    }));
    expect(result.rollback).toEqual(expect.objectContaining({
      rolledBack: true,
      reason: 'checkin_record_deleted',
    }));
    expect(db.deleteCheckinRecord).toHaveBeenCalledWith('record-1');
  });
});

describe('checkin event service idempotency (multi-user)', () => {
  test('同一消息归一展开的多个 userId 应分别入账（文文爸妈回归用例）', async () => {
    // 模拟"文文爸妈"归一为"周玉花和梁兆广"后产生的两个事件，
    // 共享同一 messageId/chatId/content/date，仅 userId 不同。
    const messageId = '3A1E1D70CB103DB3689D';
    const chatId = '120363307329726249@g.us';
    const date = '2026-05-21';
    const content = '文文爸妈读经完成';
    const timestamp = Date.parse('2026-05-21T12:32:38.165Z');

    const eventA = buildEvent({
      user: { id: 1774537702741, name: '周玉花', isRead: false, unreadDays: 1 },
      line: content,
      date,
      messageId,
      chatId,
      timestamp,
      parsedUserName: '周玉花',
      senderName: 'Wendy Jiang',
    });
    const eventB = buildEvent({
      user: { id: 1774537702748, name: '梁兆广', isRead: false, unreadDays: 1 },
      line: content,
      date,
      messageId,
      chatId,
      timestamp,
      parsedUserName: '梁兆广',
      senderName: 'Wendy Jiang',
    });

    const records = [];
    let nextRecordId = 1;
    const db = {
      getCheckinRecords: jest.fn().mockImplementation(async (filters = {}) => {
        return records.filter(r => {
          if (filters.date && r.date !== filters.date) return false;
          if (filters.messageId && r.messageId !== filters.messageId) return false;
          return true;
        });
      }),
      saveCheckinRecord: jest.fn().mockImplementation(async (rec) => {
        const id = `record-${nextRecordId++}`;
        records.push({ ...rec, id });
        return { success: true, checkinId: id };
      }),
      listReadingStateEvents: jest.fn().mockResolvedValue([]),
      modifyUser: jest.fn().mockResolvedValue({ success: true }),
      deleteCheckinRecord: jest.fn().mockResolvedValue({ success: true, deletedCount: 1 }),
    };

    const resultA = await ingestWhatsAppCheckinEvent({ db, event: eventA, config: { maxUnreadDays: 7 } });
    const resultB = await ingestWhatsAppCheckinEvent({ db, event: eventB, config: { maxUnreadDays: 7 } });

    expect(resultA).toEqual(expect.objectContaining({ success: true, saved: true }));
    expect(resultB).toEqual(expect.objectContaining({ success: true, saved: true }));
    expect(resultB.reason).not.toBe('duplicate_message_event');
    expect(db.saveCheckinRecord).toHaveBeenCalledTimes(2);
    expect(records).toHaveLength(2);
    expect(records.map(r => r.userId).sort()).toEqual([1774537702741, 1774537702748].sort());
  });

  test('同一 (messageId, userId) 二次入账应被 duplicate_message_event 拦截', async () => {
    const event = buildEvent();
    const existingRecord = buildSavedRecord(event, 'record-existing');

    const db = {
      getCheckinRecords: jest.fn().mockResolvedValue([existingRecord]),
      saveCheckinRecord: jest.fn(),
      listReadingStateEvents: jest.fn().mockResolvedValue([]),
      modifyUser: jest.fn(),
    };

    const result = await ingestWhatsAppCheckinEvent({
      db,
      event,
      config: { maxUnreadDays: 7 },
    });

    expect(result).toEqual(expect.objectContaining({
      success: true,
      saved: false,
      reason: 'duplicate_message_event',
    }));
    expect(db.saveCheckinRecord).not.toHaveBeenCalled();
  });

  test('待审核（userId 为空）重复入账应被拦截', async () => {
    const pendingEvent = buildEvent({
      user: null,
      needsAdminReview: true,
    });
    const existingPending = {
      ...buildSavedRecord(pendingEvent, 'record-pending'),
      userId: null,
      locked: true,
    };

    const db = {
      getCheckinRecords: jest.fn().mockResolvedValue([existingPending]),
      saveCheckinRecord: jest.fn(),
      listReadingStateEvents: jest.fn().mockResolvedValue([]),
      modifyUser: jest.fn(),
    };

    const result = await ingestWhatsAppCheckinEvent({
      db,
      event: pendingEvent,
      config: { maxUnreadDays: 7 },
    });

    expect(result).toEqual(expect.objectContaining({
      success: true,
      saved: false,
      reason: 'duplicate_message_event',
    }));
    expect(db.saveCheckinRecord).not.toHaveBeenCalled();
  });

  test('已确认（带 userId）记录与新来的待审核（userId 为空）事件应视为不同主体', async () => {
    // 老的待审核记录已被管理员确认填了 userId；
    // 同 messageId 又冒出一个新的待审核事件（userId 为空），不应被旧记录拦截。
    const confirmedRecord = buildSavedRecord(buildEvent(), 'record-confirmed');
    const newPendingEvent = buildEvent({ user: null, needsAdminReview: true });

    const db = {
      getCheckinRecords: jest.fn().mockResolvedValue([confirmedRecord]),
      saveCheckinRecord: jest.fn().mockResolvedValue({ success: true, checkinId: 'record-new' }),
      listReadingStateEvents: jest.fn().mockResolvedValue([]),
      modifyUser: jest.fn(),
    };

    const result = await ingestWhatsAppCheckinEvent({
      db,
      event: newPendingEvent,
      config: { maxUnreadDays: 7 },
    });

    expect(result).toEqual(expect.objectContaining({ success: true, saved: true }));
    expect(db.saveCheckinRecord).toHaveBeenCalledTimes(1);
  });
});
