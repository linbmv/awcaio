import { jest } from '@jest/globals';
import { createMessageEventMapperMethods } from '../../../api/whatsapp-enhanced/message-event-mapper.js';

// 合成边界测试：内存历史保留 now - 7×24h，须覆盖 7 个业务日保留窗
// （保留起点 = 当前业务日 - 6 的 04:05+08）。
describe('message-event-mapper in-memory history retention boundary', () => {
  // 当前业务日 2026-12-31（04:05 切分），保留起点 2026-12-25T04:05+08，
  // 内存下限 = now - 7×24h = 2026-12-24T12:00+08，不晚于保留起点。
  const FIXED_NOW = Date.parse('2026-12-31T12:00:00+08:00');
  const RETENTION_START = Date.parse('2026-12-25T04:05:00+08:00');
  const MEMORY_FLOOR = FIXED_NOW - 7 * 24 * 60 * 60 * 1000;

  function makeHost() {
    const methods = createMessageEventMapperMethods({
      refreshConnectionActivity: jest.fn(),
      registry: { get: jest.fn(() => ({})) },
      messageBus: { emit: jest.fn() },
      BusEvents: { MESSAGE_RECEIVED: 'message.received' },
      // businessDate 为空时不启用入站历史过滤，本测试只验内存保留过滤
      resolveOperationalDayWindow: jest.fn(() => ({ businessDate: null })),
      shiftOperationalDate: jest.fn(),
      recomputeUserStateFromRecordChange: jest.fn(),
      MAX_HISTORY_MESSAGES: 1000,
      MAX_PUSH_NAME_CACHE_SIZE: 1000,
      trimMapToSize: jest.fn(),
      db: { saveWhatsAppMessages: jest.fn(async () => ({ success: true, saved: 1 })) },
    });
    return {
      ...methods,
      messageHistory: [],
      pushNameCache: new Map(),
      _pushNameDirty: false,
      extractMentions: jest.fn(async () => []),
      processGroupMessage: jest.fn(async () => {}),
      processAutoCheckin: jest.fn(async () => {}),
      _savePushNameCache: jest.fn(async () => {}),
    };
  }

  it('恰在内存下限与保留起点保留、下限前 1ms 删除', async () => {
    expect(MEMORY_FLOOR).toBeLessThanOrEqual(RETENTION_START);
    const host = makeHost();
    host.messageHistory = [
      { id: 'dropped-before-floor', timestamp: MEMORY_FLOOR - 1 },
      { id: 'kept-at-floor', timestamp: MEMORY_FLOOR },
      { id: 'kept-at-retention-start', timestamp: RETENTION_START },
      { id: 'kept-recent', timestamp: FIXED_NOW - 1000 },
    ];

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    try {
      // 一条新消息入站触发内存历史过滤
      await host.handleIncomingMessage({
        messages: [{
          key: { id: 'fresh', fromMe: false, remoteJid: 'group@g.us', participant: 'user@s.whatsapp.net' },
          pushName: 'User',
          messageTimestamp: String(Math.floor(FIXED_NOW / 1000)),
          message: { conversation: 'synthetic' },
        }],
      });
    } finally {
      nowSpy.mockRestore();
    }

    expect(host.messageHistory.map(message => message.id)).toEqual([
      'kept-at-floor', 'kept-at-retention-start', 'kept-recent', 'fresh',
    ]);
  });
});
