import { parseMessage, extractCheckinEvents, resolveCheckinDate } from '../../../backend/checkin-detector.js';

describe('checkin-detector parse rules', () => {
  test('treats "28日读经完成" as 1 day', () => {
    const result = parseMessage('28日读经完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
    expect(result.needsAdminReview).toBe(false);
  });

  test('uses default admin review keywords for "3日补读完成"', () => {
    const result = parseMessage('3日补读完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(3);
    expect(result.needsAdminReview).toBe(true);
  });

  test('supports custom admin review keywords', () => {
    const result = parseMessage('3天读经完成', {
      adminReviewKeywords: ['读经完成']
    });
    expect(result).not.toBeNull();
    expect(result.days).toBe(3);
    expect(result.needsAdminReview).toBe(true);
  });

  test('respects adminReviewMinDays threshold', () => {
    const result = parseMessage('3日补读完成', {
      adminReviewMinDays: 4
    });
    expect(result).not.toBeNull();
    expect(result.days).toBe(3);
    expect(result.needsAdminReview).toBe(false);
  });

  test('parses typo variant "2日读经以完成" as 2 days', () => {
    const result = parseMessage('2日读经以完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
    expect(result.needsAdminReview).toBe(false);
  });

  test('parses whitelist typo variant "2日读经己完成" as 2 days', () => {
    const result = parseMessage('2日读经己完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
    expect(result.needsAdminReview).toBe(false);
  });

  test('parses "2日读経完成" as 2 days', () => {
    const result = parseMessage('2日读経完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
    expect(result.needsAdminReview).toBe(false);
  });

  test('parses "二日读経完成" as 2 days', () => {
    const result = parseMessage('二日读経完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
    expect(result.needsAdminReview).toBe(false);
  });

  test('parses "两日读経完成" as 2 days', () => {
    const result = parseMessage('两日读経完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
    expect(result.needsAdminReview).toBe(false);
  });

  test('treats "7日读经完成" as 1 day (date-like)', () => {
    const result = parseMessage('7日读经完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
    expect(result.needsAdminReview).toBe(false);
  });

  test('treats "8日读经完成" as 1 day (date-like)', () => {
    const result = parseMessage('8日读经完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
    expect(result.needsAdminReview).toBe(false);
  });

  test('treats "7天读经完成" as 7 days', () => {
    const result = parseMessage('7天读经完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(7);
    expect(result.needsAdminReview).toBe(false);
  });

  test('propagates admin review flag into extracted events', async () => {
    const messageObj = {
      id: 'm1',
      chatId: 'group@g.us',
      from: { id: '8613800000000@s.whatsapp.net', name: '测试用户' },
      message: '3日补读完成',
      timestamp: Date.now()
    };

    const events = await extractCheckinEvents(messageObj, {}, null, new Map());
    expect(events).toHaveLength(1);
    expect(events[0].days).toBe(3);
    expect(events[0].needsAdminReview).toBe(true);
  });

  test('resolveCheckinDate 在 resetHour 前回退到上一业务日', () => {
    const result = resolveCheckinDate('2026-03-08T03:30:00+08:00', { resetHour: 4 });
    expect(result).toBe('2026-03-07');
  });

  test('extractCheckinEvents 使用业务日而不是自然日', async () => {
    const messageObj = {
      id: 'm2',
      chatId: 'group@g.us',
      from: { id: '8613800000001@s.whatsapp.net', name: '凌晨用户' },
      message: '读经完成',
      timestamp: '2026-03-08T03:30:00+08:00'
    };

    const events = await extractCheckinEvents(messageObj, { resetHour: 4 }, null, new Map());
    expect(events).toHaveLength(1);
    expect(events[0].date).toBe('2026-03-07');
  });
});
