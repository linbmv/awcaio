import { jest } from '@jest/globals';

const registerCronMock = jest.fn();
const ensureConnectedMock = jest.fn();
const releaseConnectionMock = jest.fn();
const disconnectMock = jest.fn();
const sendReadingPackagesMock = jest.fn();

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  ensureConnected: ensureConnectedMock,
  releaseConnection: releaseConnectionMock,
  disconnect: disconnectMock,
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/messaging.js', () => ({
  sendReadingPackages: sendReadingPackagesMock,
}));

jest.unstable_mockModule('../../../backend/scheduler/registry.js', () => ({
  schedulerRegistry: {
    registerCron: registerCronMock,
  }
}));

const tasks = await import('../../../backend/services/whatsapp/tasks.js');

beforeEach(() => {
  jest.clearAllMocks();
  registerCronMock.mockImplementation(config => config);
});

describe('WhatsApp tasks', () => {
  test('scheduleConnectionWarmup registers 03:59 warmup cron and acquires lease', async () => {
    const job = tasks.scheduleConnectionWarmup();

    expect(registerCronMock).toHaveBeenCalledWith(expect.objectContaining({
      id: 'whatsapp-connection-warmup',
      cronTime: '59 3 * * *',
      timezone: 'Asia/Shanghai',
    }));

    await job.handler();

    expect(ensureConnectedMock).toHaveBeenCalledWith(false, {
      reason: 'scheduled-warmup',
      ttlMs: 12 * 60 * 1000,
      metadata: { source: 'scheduler-warmup' },
    });
    expect(releaseConnectionMock).not.toHaveBeenCalled();
  });

  test('scheduleConnectionWarmup releases lease when warmup fails', async () => {
    ensureConnectedMock.mockRejectedValueOnce(new Error('warmup failed'));
    const job = tasks.scheduleConnectionWarmup({ ttlMs: 60_000 });

    await expect(job.handler()).rejects.toThrow('warmup failed');

    expect(releaseConnectionMock).toHaveBeenCalledWith('scheduled-warmup');
  });

  test('scheduleDailyBroadcast delegates to sendReadingPackages', async () => {
    const db = {
      getBibleReadingPlan: jest.fn().mockResolvedValue({ content: '计划内容' }),
      getSaintCalendar: jest.fn().mockResolvedValue({ content: '日历内容' }),
    };

    const job = tasks.scheduleDailyBroadcast({
      db,
      groups: ['g1@g.us'],
      timezone: 'Asia/Shanghai',
      sendAt: '1 4 * * *'
    });

    await job.handler();

    expect(db.getSaintCalendar).toHaveBeenCalledWith(expect.any(String), { forSend: true });
    expect(sendReadingPackagesMock).toHaveBeenCalledWith({
      groups: ['g1@g.us'],
      planContent: '计划内容',
      calendarContent: '日历内容'
    });
  });
});
