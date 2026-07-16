/**
 * @file tests/backend/whatsapp/messaging.test.js
 * 模拟 ensureConnected 与 sendMessage/ generateAndSendStatistic
 */
import { jest } from '@jest/globals';

const mockService = {
  sendMessage: jest.fn(),
  generateAndSendStatistic: jest.fn(),
  isConnected: jest.fn().mockReturnValue(true),
};

let leaseSequence = 0;
const leaseReleases = new Map();
const ensureConnectedWithLeaseMock = jest.fn(async () => {
  const leaseId = `messaging-lease-${++leaseSequence}`;
  const release = jest.fn();
  leaseReleases.set(leaseId, release);
  return { service: mockService, leaseId, release };
});

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  ensureConnectedWithLease: ensureConnectedWithLeaseMock,
}));

const messaging = await import('../../../backend/services/whatsapp/messaging.js');

beforeEach(() => {
  jest.clearAllMocks();
  leaseSequence = 0;
  leaseReleases.clear();
});

function expectLeaseReleased(leaseId = 'messaging-lease-1') {
  expect(leaseReleases.get(leaseId)).toHaveBeenCalledTimes(1);
}

describe('WhatsApp messaging helper', () => {
  it('broadcasts texts sequentially', async () => {
    await messaging.broadcastText(['g1@g.us', 'g2@g.us'], 'hello', 0);
    expect(ensureConnectedWithLeaseMock).toHaveBeenCalledWith(false, {
      reason: 'messaging:broadcast',
      ttlMs: 0,
    });
    expect(mockService.sendMessage).toHaveBeenNthCalledWith(1, 'g1@g.us', 'hello');
    expect(mockService.sendMessage).toHaveBeenNthCalledWith(2, 'g2@g.us', 'hello');
    expectLeaseReleased();
  });

  it('releases lease when broadcast fails', async () => {
    mockService.sendMessage.mockRejectedValueOnce(new Error('send failed'));

    await expect(messaging.broadcastText(['g1@g.us'], 'hello', 0)).rejects.toThrow('send failed');
    expectLeaseReleased();
  });

  it('ignores custom stats and uses the backend statistic generator', async () => {
    await messaging.sendStatistics({ groupId: 'g1@g.us', customStats: 'Custom' });
    expect(ensureConnectedWithLeaseMock).toHaveBeenCalledWith(false, { reason: 'messaging:statistics' });
    expect(mockService.generateAndSendStatistic).toHaveBeenCalledWith('g1@g.us', 'api-request');
    expectLeaseReleased();
  });

  it('falls back to generateAndSendStatistic', async () => {
    await messaging.sendStatistics({ groupId: 'g2@g.us' });
    expect(ensureConnectedWithLeaseMock).toHaveBeenCalledWith(false, { reason: 'messaging:statistics' });
    expect(mockService.generateAndSendStatistic).toHaveBeenCalledWith('g2@g.us', 'api-request');
    expectLeaseReleased();
  });

  it('statistics batch keeps its owned lease until finally instead of expiring mid-batch', async () => {
    mockService.generateAndSendStatistic.mockResolvedValue();

    await expect(messaging.sendStatisticsBatch({
      groupIds: ['g1@g.us', 'g2@g.us'],
      delayMs: 0,
    })).resolves.toEqual([
      { groupId: 'g1@g.us', success: true },
      { groupId: 'g2@g.us', success: true },
    ]);

    expect(ensureConnectedWithLeaseMock).toHaveBeenCalledWith(false, {
      reason: 'messaging:statistics-batch',
      ttlMs: 0,
    });
    expectLeaseReleased();
  });

  it('sends reading packages with delay', async () => {
    const delayMs = 100;
    const start = Date.now();

    await messaging.sendReadingPackages({
      groups: ['g1@g.us'],
      planContent: 'Plan content',
      calendarContent: 'Calendar content',
      delayMs
    });

    const duration = Date.now() - start;
    // 允许 5ms 的时间误差容忍（避免 CI 环境下的时序波动）
    expect(duration).toBeGreaterThanOrEqual(delayMs - 5);
    expect(ensureConnectedWithLeaseMock).toHaveBeenCalledWith(false, {
      reason: 'messaging:reading-packages',
      ttlMs: 0,
    });
    expect(mockService.sendMessage).toHaveBeenCalledWith('g1@g.us', 'Plan content');
    expect(mockService.sendMessage).toHaveBeenCalledWith('g1@g.us', 'Calendar content');
    expectLeaseReleased();
  });

  it('sends only plan when calendar not provided', async () => {
    await messaging.sendReadingPackages({
      groups: ['g1@g.us'],
      planContent: 'Plan content',
      calendarContent: ''
    });

    expect(mockService.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockService.sendMessage).toHaveBeenCalledWith('g1@g.us', 'Plan content');
    expectLeaseReleased();
  });

  it('replaces year placeholders before sending reading plan', async () => {
    const currentYear = String(new Date().getFullYear());

    await messaging.sendReadingPackages({
      groups: ['g1@g.us'],
      planContent: '❤️{YEAR}读经计划❤️ / {year} / {Year} / ${YEAR}',
      calendarContent: ''
    });

    expect(mockService.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockService.sendMessage).toHaveBeenCalledWith(
      'g1@g.us',
      `❤️${currentYear}读经计划❤️ / ${currentYear} / ${currentYear} / ${currentYear}`
    );
    expectLeaseReleased();
  });

  it('concurrent calls with the same reason release only their own handles', async () => {
    const firstSend = {};
    firstSend.promise = new Promise(resolve => { firstSend.resolve = resolve; });
    const secondSend = {};
    secondSend.promise = new Promise(resolve => { secondSend.resolve = resolve; });
    mockService.sendMessage
      .mockImplementationOnce(() => firstSend.promise)
      .mockImplementationOnce(() => secondSend.promise);

    const first = messaging.broadcastText(['g1@g.us'], 'first', 0);
    const second = messaging.broadcastText(['g2@g.us'], 'second', 0);
    await Promise.resolve();
    await Promise.resolve();

    firstSend.resolve();
    await first;
    expectLeaseReleased('messaging-lease-1');
    expect(leaseReleases.get('messaging-lease-2')).not.toHaveBeenCalled();

    secondSend.resolve();
    await second;
    expectLeaseReleased('messaging-lease-2');
  });
});
