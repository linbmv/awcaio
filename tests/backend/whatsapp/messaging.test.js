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

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  ensureConnected: jest.fn(async () => mockService)
}));

const messaging = await import('../../../backend/services/whatsapp/messaging.js');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('WhatsApp messaging helper', () => {
  it('broadcasts texts sequentially', async () => {
    await messaging.broadcastText(['g1@g.us', 'g2@g.us'], 'hello', 0);
    expect(mockService.sendMessage).toHaveBeenNthCalledWith(1, 'g1@g.us', 'hello');
    expect(mockService.sendMessage).toHaveBeenNthCalledWith(2, 'g2@g.us', 'hello');
  });

  it('sends custom stats via sendText', async () => {
    const sendTextMock = jest.fn();
    jest.unstable_mockModule('../../../api/_lib/message-sender.js', () => ({
      default: () => {},
      sendText: sendTextMock
    }));

    await messaging.sendStatistics({ groupId: 'g1@g.us', customStats: 'Custom' });
    expect(sendTextMock).toHaveBeenCalledWith('g1@g.us', 'Custom');
  });

  it('falls back to generateAndSendStatistic', async () => {
    await messaging.sendStatistics({ groupId: 'g2@g.us' });
    expect(mockService.generateAndSendStatistic).toHaveBeenCalledWith('g2@g.us', 'api-request');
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
    expect(duration).toBeGreaterThanOrEqual(delayMs);
    expect(mockService.sendMessage).toHaveBeenCalledWith('g1@g.us', 'Plan content');
    expect(mockService.sendMessage).toHaveBeenCalledWith('g1@g.us', 'Calendar content');
  });

  it('sends only plan when calendar not provided', async () => {
    await messaging.sendReadingPackages({
      groups: ['g1@g.us'],
      planContent: 'Plan content',
      calendarContent: ''
    });

    expect(mockService.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockService.sendMessage).toHaveBeenCalledWith('g1@g.us', 'Plan content');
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
  });
});