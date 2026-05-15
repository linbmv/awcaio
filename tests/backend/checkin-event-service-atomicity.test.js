import { describe, expect, jest, test } from '@jest/globals';
import { ingestWhatsAppCheckinEvent } from '../../backend/domain/checkin/event-service.js';

function buildEvent() {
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
