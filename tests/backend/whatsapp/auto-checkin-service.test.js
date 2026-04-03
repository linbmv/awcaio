import { jest } from '@jest/globals';

const registerCronMock = jest.fn();

jest.unstable_mockModule('../../../backend/scheduler/registry.js', () => ({
  schedulerRegistry: {
    registerCron: registerCronMock,
    stopTask: jest.fn(),
  }
}));

const ensureConnectedMock = jest.fn();
const releaseConnectionMock = jest.fn();

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  ensureConnected: ensureConnectedMock,
  releaseConnection: releaseConnectionMock,
}));

const detectAndSaveMock = jest.fn();

jest.unstable_mockModule('../../../backend/checkin-detector.js', () => ({
  default: {
    detectAndSave: detectAndSaveMock,
  }
}));

const { default: AutoCheckinService } = await import('../../../backend/auto-checkin-service.js');

describe('AutoCheckinService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('start 使用配置时间注册自动打卡任务', async () => {
    const db = {
      getAutoCheckinConfig: jest.fn().mockResolvedValue({
        enabled: true,
        scheduleTime: '03:50',
        monitoredGroups: ['group-1@g.us'],
      }),
    };

    const service = new AutoCheckinService(db, null);
    await service.start();

    expect(registerCronMock).toHaveBeenCalledWith(expect.objectContaining({
      id: 'auto-checkin',
      cronTime: '50 03 * * *',
      timezone: 'Asia/Shanghai',
      handler: expect.any(Function),
    }));
  });

  test('fetchAndSaveMessages 使用群组游标作为远端拉取锚点并写回新游标', async () => {
    const updateBatchProcessState = jest.fn();
    const saveWhatsAppMessages = jest.fn().mockResolvedValue({ success: true, saved: 2, total: 2 });
    const db = {
      saveWhatsAppMessages,
      updateBatchProcessState,
      upsertUserJid: jest.fn(),
      getConfig: jest.fn().mockResolvedValue({ resetHour: 4, timezone: 'Asia/Shanghai' }),
    };

    const fetchMessages = jest.fn().mockResolvedValue([
      {
        id: 'msg-1',
        timestamp: Date.UTC(2026, 2, 10, 0, 10, 0),
        from: { id: 'u1@s.whatsapp.net', name: '用户1' },
      },
      {
        id: 'msg-2',
        timestamp: Date.UTC(2026, 2, 10, 0, 20, 0),
        from: { id: 'u2@s.whatsapp.net', name: '用户2' },
      }
    ]);

    const whatsappService = {
      isConnected: jest.fn().mockReturnValue(true),
      fetchMessages,
    };

    const service = new AutoCheckinService(db, whatsappService);
    const operationalContext = {
      businessDate: '2026-03-10',
      windowStart: Date.UTC(2026, 2, 9, 20, 0, 0),
      windowStartWithOverlap: Date.UTC(2026, 2, 9, 19, 30, 0),
      windowEnd: Date.UTC(2026, 2, 10, 19, 59, 59, 999),
    };

    const result = await service.fetchAndSaveMessages('group-1@g.us', {
      service: whatsappService,
      limit: 500,
      cursor: {
        lastMessageId: 'cursor-1',
        lastTimestamp: Date.UTC(2026, 2, 9, 23, 59, 0),
        lastBusinessDate: '2026-03-10',
      },
      operationalContext,
    });

    expect(fetchMessages).toHaveBeenCalledWith('group-1@g.us', 500, 'cursor-1');
    expect(saveWhatsAppMessages).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ id: 'msg-1' }),
      expect.objectContaining({ id: 'msg-2' }),
    ]));
    expect(updateBatchProcessState).toHaveBeenCalledWith({
      groups: {
        'group-1@g.us': expect.objectContaining({
          lastMessageId: 'msg-2',
          lastTimestamp: Date.UTC(2026, 2, 10, 0, 20, 0),
          lastBusinessDate: '2026-03-10',
          lastScanAt: expect.any(String),
        })
      }
    });
    expect(result).toMatchObject({
      success: true,
      fetched: 2,
      saved: 2,
      messages: [
        expect.objectContaining({ id: 'msg-1' }),
        expect.objectContaining({ id: 'msg-2' }),
      ],
    });
  });

  test('processGroupIncrementalMessages 仅检测增量消息并汇总结果', async () => {
    const db = {
      getAutoCheckinConfig: jest.fn().mockResolvedValue({ enabled: true, monitoredGroups: ['group-1@g.us'] }),
      getUsers: jest.fn().mockResolvedValue([{ id: 1, name: '张三' }]),
      getBatchProcessState: jest.fn().mockResolvedValue({
        groups: {
          'group-1@g.us': {
            lastMessageId: 'cursor-1',
            lastTimestamp: Date.UTC(2026, 2, 9, 23, 59, 0),
            lastBusinessDate: '2026-03-10',
          }
        }
      }),
      getConfig: jest.fn().mockResolvedValue({ resetHour: 4, timezone: 'Asia/Shanghai' }),
      saveWhatsAppMessages: jest.fn().mockResolvedValue({ success: true, saved: 1, total: 1 }),
      updateBatchProcessState: jest.fn(),
      upsertUserJid: jest.fn(),
    };

    const whatsappService = {
      isConnected: jest.fn().mockReturnValue(true),
      fetchMessages: jest.fn().mockResolvedValue([
        {
          id: 'msg-2',
          timestamp: Date.UTC(2026, 2, 10, 0, 20, 0),
          chatId: 'group-1@g.us',
          from: { id: 'u1@s.whatsapp.net', name: '张三' },
          message: '读经完成',
        }
      ]),
    };

    detectAndSaveMock.mockResolvedValue({
      success: true,
      saved: 1,
      skipped: 0,
      days: 1,
      userName: '张三',
      mode: 'self',
    });

    const service = new AutoCheckinService(db, whatsappService);
    const result = await service.processGroupIncrementalMessages('group-1@g.us', {
      service: whatsappService,
      operationalContext: {
        businessDate: '2026-03-10',
        windowStart: Date.UTC(2026, 2, 9, 20, 0, 0),
        windowStartWithOverlap: Date.UTC(2026, 2, 9, 19, 30, 0),
        windowEnd: Date.UTC(2026, 2, 10, 19, 59, 59, 999),
      },
      referenceTime: Date.UTC(2026, 2, 10, 1, 0, 0),
    });

    expect(detectAndSaveMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      success: true,
      processed: 1,
      detected: 1,
      skipped: 0,
      businessDate: '2026-03-10',
    });
  });

  test('processGroupIncrementalMessages 在自动升级后刷新 WhatsApp 内存映射', async () => {
    const db = {
      getAutoCheckinConfig: jest.fn().mockResolvedValue({ enabled: true, monitoredGroups: ['group-1@g.us'] }),
      getUsers: jest.fn().mockResolvedValue([]),
      getBatchProcessState: jest.fn().mockResolvedValue({ groups: {} }),
      getConfig: jest.fn().mockResolvedValue({ resetHour: 4, timezone: 'Asia/Shanghai' }),
      saveWhatsAppMessages: jest.fn().mockResolvedValue({ success: true, saved: 1, total: 1 }),
      updateBatchProcessState: jest.fn(),
      upsertUserJid: jest.fn(),
    };

    const whatsappService = {
      isConnected: jest.fn().mockReturnValue(true),
      fetchMessages: jest.fn().mockResolvedValue([
        {
          id: 'msg-auto-promote',
          timestamp: Date.UTC(2026, 2, 10, 0, 30, 0),
          chatId: 'group-1@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '自动升级用户' },
          message: '读经完成',
        }
      ]),
      linkReadingUser: jest.fn().mockResolvedValue(undefined),
    };

    detectAndSaveMock.mockImplementation(async (_message, _config, _db, _userMap, options) => {
      await options.onAutoPromote({
        id: 'u-auto',
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
        whatsapp_phone: '8613900000000',
      });
      return {
        success: true,
        saved: 1,
        skipped: 0,
        days: 1,
        userName: '自动升级用户',
        mode: 'self',
        autoPromoted: true,
      };
    });

    const service = new AutoCheckinService(db, whatsappService);
    const result = await service.processGroupIncrementalMessages('group-1@g.us', {
      service: whatsappService,
      operationalContext: {
        businessDate: '2026-03-10',
        windowStart: Date.UTC(2026, 2, 9, 20, 0, 0),
        windowStartWithOverlap: Date.UTC(2026, 2, 9, 19, 30, 0),
        windowEnd: Date.UTC(2026, 2, 10, 19, 59, 59, 999),
      },
    });

    expect(result).toMatchObject({ success: true, detected: 1, skipped: 0 });
    expect(whatsappService.linkReadingUser).toHaveBeenCalledWith('u-auto', '8613900000000@s.whatsapp.net', '8613900000000');
  });

  test('runCheckinDetection 使用统一 lease 执行增量补偿', async () => {
    const db = {
      getAutoCheckinConfig: jest.fn().mockResolvedValue({
        enabled: true,
        monitoredGroups: ['group-1@g.us'],
        lastRun: null,
      }),
      getUsers: jest.fn().mockResolvedValue([{ id: 1, name: '张三' }]),
      getBatchProcessState: jest.fn().mockResolvedValue({ groups: {} }),
      saveAutoCheckinConfig: jest.fn().mockResolvedValue(true),
      getConfig: jest.fn().mockResolvedValue({ resetHour: 4, timezone: 'Asia/Shanghai' }),
      saveWhatsAppMessages: jest.fn().mockResolvedValue({ success: true, saved: 0, total: 0 }),
      updateBatchProcessState: jest.fn(),
      upsertUserJid: jest.fn(),
    };

    const whatsappService = {
      isConnected: jest.fn().mockReturnValue(true),
      fetchMessages: jest.fn().mockResolvedValue([]),
    };

    ensureConnectedMock.mockResolvedValue(whatsappService);

    const service = new AutoCheckinService(db, whatsappService);
    await service.runCheckinDetection();

    expect(ensureConnectedMock).toHaveBeenCalledWith(false, { reason: 'auto-checkin-batch' });
    expect(releaseConnectionMock).toHaveBeenCalledWith('auto-checkin-batch');
    expect(db.saveAutoCheckinConfig).toHaveBeenCalledWith(expect.objectContaining({
      lastRun: expect.any(String),
    }));
  });
});
