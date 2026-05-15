import { describe, expect, jest, test } from '@jest/globals';
import { detectAndSave } from '../../backend/checkin-detector.js';

describe('checkin detector error context', () => {
  test('logs trace and message context when detection throws', async () => {
    const logger = { error: jest.fn() };
    const messageObj = {
      id: 'msg-1',
      chatId: 'group-1@g.us',
      traceId: 'msg-trace',
      from: { id: 'sender-1@s.whatsapp.net', name: 'Sender One' },
      message: '读经完成',
      timestamp: Date.now(),
    };

    const result = await detectAndSave(messageObj, {}, {}, null, {
      logger,
      traceId: 'trace-1',
    });

    expect(result).toMatchObject({
      success: false,
      reason: 'exception',
    });
    expect(logger.error).toHaveBeenCalledWith(
      '[checkin-detector] detection failed',
      expect.objectContaining({
        traceId: 'trace-1',
        messageId: 'msg-1',
        groupJid: 'group-1@g.us',
        senderJid: 'sender-1@s.whatsapp.net',
        senderName: 'Sender One',
        error: expect.stringContaining('get'),
        stack: expect.any(String),
      })
    );
  });
});
