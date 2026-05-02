import { jest } from '@jest/globals';

const { default: AutoCheckinService } = await import('../../../backend/auto-checkin-service.js');

describe('AutoCheckinService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('start 不再注册批量补扫计划任务', async () => {
    const db = {
      getAutoCheckinConfig: jest.fn().mockResolvedValue({
        enabled: true,
        scheduleTime: '03:50',
        monitoredGroups: ['group-1@g.us'],
      }),
    };

    const service = new AutoCheckinService(db, null);
    await service.start();

    expect(db.getAutoCheckinConfig).toHaveBeenCalledTimes(1);
  });

  test('processGroupIncrementalMessages 已停用，不扫描旧消息也不更新游标', async () => {
    const db = {
      getConfig: jest.fn().mockResolvedValue({ resetHour: 4, timezone: 'Asia/Shanghai' }),
      saveWhatsAppMessages: jest.fn(),
      updateBatchProcessState: jest.fn(),
    };
    const whatsappService = {
      isConnected: jest.fn().mockReturnValue(true),
      fetchMessages: jest.fn(),
      linkReadingUser: jest.fn(),
    };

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

    expect(result).toMatchObject({
      success: false,
      disabled: true,
      reason: 'batch_backfill_removed',
      fetched: 0,
      processed: 0,
      detected: 0,
      skipped: 0,
      businessDate: '2026-03-10',
    });
    expect(whatsappService.fetchMessages).not.toHaveBeenCalled();
    expect(whatsappService.linkReadingUser).not.toHaveBeenCalled();
    expect(db.saveWhatsAppMessages).not.toHaveBeenCalled();
    expect(db.updateBatchProcessState).not.toHaveBeenCalled();
  });

  test('runCheckinDetection 已停用，不申请 WhatsApp 批量连接 lease', async () => {
    const db = {
      getAutoCheckinConfig: jest.fn(),
      saveAutoCheckinConfig: jest.fn(),
    };

    const service = new AutoCheckinService(db, null);
    const result = await service.runCheckinDetection();

    expect(result).toMatchObject({
      success: false,
      disabled: true,
      reason: 'batch_backfill_removed',
    });
    expect(db.getAutoCheckinConfig).not.toHaveBeenCalled();
    expect(db.saveAutoCheckinConfig).not.toHaveBeenCalled();
  });

  test('fetchAllMonitoredGroups 也保持停用', async () => {
    const service = new AutoCheckinService({}, null);
    await expect(service.fetchAllMonitoredGroups()).resolves.toMatchObject({
      success: false,
      disabled: true,
      reason: 'batch_backfill_removed',
    });
  });
});
