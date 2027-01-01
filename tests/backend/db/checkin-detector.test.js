import { jest } from '@jest/globals';
import { parseMessage, extractCheckinEvents, resolveCheckinDate, detectAndSave, resolveUser } from '../../../backend/checkin-detector.js';

// P1-8：姓名匹配歧义转人工，避免代报文本（如“文文爸妈”）误绑本人用户
describe('resolveUser 姓名匹配歧义处理', () => {
  test('“文文爸妈”存在多个子串候选时不自动绑定，转人工', async () => {
    const db = { getUsers: async () => [{ id: 'u1', name: '文文' }, { id: 'u2', name: '文文妈' }] };
    const { users, ambiguous } = await resolveUser('sender@lid', '文文爸妈', new Map(), db);
    expect(users).toHaveLength(0);
    expect(ambiguous).toBe(true);
  });

  test('仅反向包含（“文文爸妈”含单个用户“文文”）也不自动绑定', async () => {
    const db = { getUsers: async () => [{ id: 'u1', name: '文文' }] };
    const { users, ambiguous } = await resolveUser('sender@lid', '文文爸妈', new Map(), db);
    expect(users).toHaveLength(0);
    expect(ambiguous).toBe(true);
  });

  test('唯一精确匹配仍正常绑定', async () => {
    const db = { getUsers: async () => [{ id: 'u1', name: '文文' }, { id: 'u2', name: '张三' }] };
    const { users, mode, ambiguous } = await resolveUser('sender@lid', '文文', new Map(), db);
    expect(users).toHaveLength(1);
    expect(users[0].id).toBe('u1');
    expect(mode).toBe('proxy');
    expect(ambiguous).toBeFalsy();
  });

  test('唯一正向子串匹配仍正常绑定', async () => {
    const db = { getUsers: async () => [{ id: 'u1', name: '王小明' }, { id: 'u2', name: '张三' }] };
    const { users, ambiguous } = await resolveUser('sender@lid', '小明', new Map(), db);
    expect(users).toHaveLength(1);
    expect(users[0].id).toBe('u1');
    expect(ambiguous).toBeFalsy();
  });

  test('歧义姓名的打卡事件进入待审核（user:null + needsAdminReview）', async () => {
    const db = { getUsers: async () => [{ id: 'u1', name: '文文' }, { id: 'u2', name: '文文妈' }] };
    const messageObj = {
      id: 'm-ambiguous',
      chatId: 'group@g.us',
      from: { id: 'sender@lid', name: '代报人' },
      message: '文文爸妈读经完成',
      timestamp: Date.now(),
    };
    const events = await extractCheckinEvents(messageObj, {}, db, new Map(), { skipKeywordCheck: true });
    expect(events).toHaveLength(1);
    expect(events[0].user).toBeNull();
    expect(events[0].needsAdminReview).toBe(true);
  });
});


describe('checkin-detector parse rules', () => {
  test('treats "28日读经完成" as 1 day', () => {
    const result = parseMessage('28日读经完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
    expect(result.needsAdminReview).toBe(false);
  });

  test('does not block "3日补读完成" by default', () => {
    const result = parseMessage('3日补读完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(3);
    expect(result.needsAdminReview).toBe(false);
  });

  test('does not block "3天读经完成" even if custom admin review keywords exist', () => {
    const result = parseMessage('3天读经完成', {
      adminReviewKeywords: ['读经完成']
    });
    expect(result).not.toBeNull();
    expect(result.days).toBe(3);
    expect(result.needsAdminReview).toBe(false);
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

  test('parses remaining unread hint without changing checkin days', () => {
    const result = parseMessage('三日读经完成，还有一日未读', {});
    expect(result).toEqual(expect.objectContaining({
      userName: null,
      days: 3,
      remainingUnreadDays: 1,
      isProxy: false,
    }));
  });

  test('parses colloquial proxy day-count report', () => {
    const result = parseMessage('杨起圣读了三日', {});
    expect(result).toEqual(expect.objectContaining({
      userName: '杨起圣',
      days: 3,
      isProxy: true,
    }));
  });

  test('parses colloquial already-read day-count report', () => {
    const result = parseMessage('杨起圣已读三日', {});
    expect(result).toEqual(expect.objectContaining({
      userName: '杨起圣',
      days: 3,
      isProxy: true,
    }));
  });

  test.each([
    ['三日已读', null, 3, false],
    ['李霞三日已读', '李霞', 3, true],
    ['唯牧三日已读', '唯牧', 3, true],
  ])('parses day-first already-read report "%s"', (message, userName, days, isProxy) => {
    const result = parseMessage(message, {});
    expect(result).toEqual(expect.objectContaining({
      userName,
      days,
      isProxy,
    }));
  });

  test('does not treat remaining unread text alone as checkin', () => {
    expect(parseMessage('还有一日未读', {})).toBeNull();
    expect(parseMessage('没读三日', {})).toBeNull();
    expect(parseMessage('三日读经计划', {})).toBeNull();
  });

  test('treats "\u4e24\u65e5\u8bfb\u7ecf\u5b8c\u6210" as sender self checkin', async () => {
    const parsed = parseMessage('\u4e24\u65e5\u8bfb\u7ecf\u5b8c\u6210', {});
    expect(parsed).toEqual(expect.objectContaining({
      userName: null,
      days: 2,
      isProxy: false,
      needsAdminReview: false,
    }));

    const user = { id: 'u-two-day-self', name: '\u4e24\u65e5\u7528\u6237' };
    const events = await extractCheckinEvents({
      id: 'm-two-day-self',
      chatId: 'group@g.us',
      from: { id: '8613800000200@s.whatsapp.net', name: user.name },
      message: '\u4e24\u65e5\u8bfb\u7ecf\u5b8c\u6210',
      timestamp: Date.parse('2026-04-25T10:00:00+08:00'),
    }, { resetHour: 4 }, null, new Map([
      ['8613800000200@s.whatsapp.net', user],
    ]));

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({
      user,
      mode: 'self',
      parsedUserName: null,
      days: 2,
      date: '2026-04-25',
      needsAdminReview: false,
    }));
  });

  test.each([
    ['两日读经完成', 2],
    ['二日读经完成', 2],
    ['2日读经完成', 2],
    ['两天读经完成', 2],
  ])('treats "%s" as sender self day-count checkin', (message, days) => {
    const parsed = parseMessage(message, {});
    expect(parsed).toEqual(expect.objectContaining({
      userName: null,
      days,
      isProxy: false,
      needsAdminReview: false,
    }));
  });

  test('keeps explicit name before day count as proxy checkin', () => {
    const parsed = parseMessage('李四两日读经完成', {});
    expect(parsed).toEqual(expect.objectContaining({
      userName: '李四',
      days: 2,
      isProxy: true,
      needsAdminReview: false,
    }));
  });

  test('treats relative-date prefix as sender self checkin date', async () => {
    const parsed = parseMessage('昨天的读经已完成', {});
    expect(parsed).toEqual(expect.objectContaining({
      userName: null,
      days: 1,
      isProxy: false,
      relativeDateOffset: -1,
    }));

    const user = { id: 'u-relative-date-self', name: '相对日期用户' };
    const events = await extractCheckinEvents({
      id: 'm-relative-date-self',
      chatId: 'group@g.us',
      from: { id: '8613800000201@s.whatsapp.net', name: user.name },
      message: '昨天的读经已完成',
      timestamp: Date.parse('2026-04-25T10:00:00+08:00'),
    }, { resetHour: 4 }, null, new Map([
      ['8613800000201@s.whatsapp.net', user],
    ]));

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({
      mode: 'self',
      parsedUserName: null,
      days: 1,
      date: '2026-04-24',
      needsAdminReview: false,
    }));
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

  test.each([
    ['12月27-31日补读完成', '2026-12-31', 5],
    ['12月29-31日补读完成', '2026-12-31', 3],
    ['12/27-31补读完成', '2026-12-31', 5],
    ['12月27日至31日补读完成', '2026-12-31', 5],
    ['12月27日-12月31日补读完成', '2026-12-31', 5],
    ['27-31日补读完成', '2026-12-31', 5],
  ])('parses date-range backfill "%s" as end date with span days', (message, date, days) => {
    const parsed = parseMessage(message, {}, {
      timestamp: Date.parse('2026-12-31T17:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      userName: null,
      date,
      days,
      isProxy: false,
      needsAdminReview: false,
    }));
  });

  test('parses previous-year December range reported in January', () => {
    const parsed = parseMessage('12月27-31日补读完成', {}, {
      timestamp: Date.parse('2027-01-02T10:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({ date: '2026-12-31', days: 5 }));
  });

  test('keeps proxy name before a date-range backfill', () => {
    const parsed = parseMessage('张三12月27-31日补读完成', {}, {
      timestamp: Date.parse('2026-12-31T17:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      userName: '张三', date: '2026-12-31', days: 5, isProxy: true,
    }));
  });

  test('single December date reported in January rolls back a year', () => {
    const parsed = parseMessage('12月31日补读完成', {}, {
      timestamp: Date.parse('2027-01-02T10:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date: '2026-12-31', days: 1, needsAdminReview: false,
    }));
  });

  test('cross-year range reported after end date parses', () => {
    const parsed = parseMessage('12月30日-1月2日补读完成', {}, {
      timestamp: Date.parse('2027-01-02T10:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date: '2027-01-02', days: 4, needsAdminReview: false,
    }));
  });

  test('future date range routes to admin review', () => {
    const parsed = parseMessage('12月27-31日补读完成', {}, {
      timestamp: Date.parse('2026-07-01T10:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date: null, needsAdminReview: true,
    }));
  });

  test('explicit end year in Chinese range parses', () => {
    const parsed = parseMessage('2026年12月27日至2027年1月2日补读完成', {}, {
      timestamp: Date.parse('2027-01-02T10:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date: '2027-01-02', days: 7, needsAdminReview: false,
    }));
  });

  test.each([
    '诗篇23-25读经完成',
    '出埃及记12-14章读经完成',
    '创1-3读经完成',
    '出埃及记12-14读经完成',
    '约3-16读经完成',
  ])('chapter range "%s" is not treated as a date', (message) => {
    const parsed = parseMessage(message, {}, {
      timestamp: Date.parse('2026-12-31T17:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date: null, days: 1, needsAdminReview: false,
    }));
  });

  test.each([
    '12月31-27日补读完成',
    '13月1-5日补读完成',
    '13月40日补读完成',
  ])('routes invalid explicit date "%s" to admin review instead of dropping it', (message) => {
    const parsed = parseMessage(message, {}, {
      timestamp: Date.parse('2026-12-31T17:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date: null,
      needsAdminReview: true,
    }));
  });

  test('January 1st reported on Dec 31 advances a year, not back', () => {
    const parsed = parseMessage('1月1日读经完成', {}, {
      timestamp: Date.parse('2026-12-31T22:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date: '2027-01-01', needsAdminReview: false,
    }));
  });

  test.each([
    ['12月27日至12月31日完成', '2026-12-31', 5],
    ['2026年12月27日至2026年12月31日完成', '2026-12-31', 5],
    ['2026-12-27至2026-12-31补读完成', '2026-12-31', 5],
    ['27日至31日补读完成', '2026-12-31', 5],
    ['１２月２７～３１日补读完成', '2026-12-31', 5],
    ['3天12月27-31日补读完成', '2026-12-31', 5],
  ])('range form "%s" parses to end date with span days', (message, date, days) => {
    const parsed = parseMessage(message, {}, {
      timestamp: Date.parse('2026-12-31T17:00:00+08:00'),
    });
    expect(parsed).toEqual(expect.objectContaining({
      date, days, needsAdminReview: false,
    }));
  });

  test('treats "7天读经完成" as 7 days', () => {
    const result = parseMessage('7天读经完成', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(7);
    expect(result.needsAdminReview).toBe(false);
  });

  test('keeps multi-day catch-up events auto-applicable', async () => {
    const messageObj = {
      id: 'm1',
      chatId: 'group@g.us',
      from: { id: '8613800000000@s.whatsapp.net', name: '测试用户' },
      message: '3日补读完成',
      timestamp: Date.now()
    };

    const events = await extractCheckinEvents(messageObj, {}, null, new Map(), { skipKeywordCheck: true });
    expect(events).toHaveLength(1);
    expect(events[0].days).toBe(3);
    expect(events[0].needsAdminReview).toBe(false);
  });

  test('does not block "4日读经完成" during event extraction', async () => {
    const messageObj = {
      id: 'm1b',
      chatId: 'group@g.us',
      from: { id: '8613800000000@s.whatsapp.net', name: '测试用户' },
      message: '4日读经完成',
      timestamp: Date.now()
    };

    const events = await extractCheckinEvents(messageObj, {}, null, new Map(), { skipKeywordCheck: true });
    expect(events).toHaveLength(1);
    expect(events[0].days).toBe(4);
    expect(events[0].needsAdminReview).toBe(false);
  });

  test('resolveCheckinDate 在 resetHour 前回退到上一业务日', () => {
    const result = resolveCheckinDate('2026-03-08T03:30:00+08:00', { resetHour: 4 });
    expect(result).toBe('2026-03-07');
  });

  test('extracts self completion hint and colloquial proxy report from one message', async () => {
    const sender = { id: 'u-self-combo', name: '孙莉' };
    const proxy = { id: 'u-proxy-combo', name: '杨起圣' };
    const db = { getUsers: async () => [sender, proxy] };
    const events = await extractCheckinEvents({
      id: 'm-combo-semantic',
      chatId: 'group@g.us',
      from: { id: '8613800000300@s.whatsapp.net', name: sender.name },
      message: '三日读经完成，还有一日未读；杨起圣读了三日',
      timestamp: Date.parse('2026-05-10T20:00:00+08:00'),
    }, { resetHour: 4, resetMinute: 5 }, db, new Map([
      ['8613800000300@s.whatsapp.net', sender],
    ]));

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual(expect.objectContaining({
      user: sender,
      mode: 'self',
      days: 3,
      remainingUnreadDays: 1,
      line: '三日读经完成，还有一日未读',
    }));
    expect(events[1]).toEqual(expect.objectContaining({
      user: proxy,
      mode: 'proxy',
      parsedUserName: '杨起圣',
      days: 3,
      line: '杨起圣读了三日',
    }));
  });

  test('extracts day-first self and proxy already-read reports from one message', async () => {
    const sender = { id: 'u-lixia', name: '李霞', whatsapp_lid: '98144398352405@lid' };
    const proxy = { id: 'u-weimu', name: '唯牧' };
    const db = { getUsers: async () => [sender, proxy] };
    const events = await extractCheckinEvents({
      id: 'm-day-first-combo',
      chatId: 'group@g.us',
      from: { id: '98144398352405@lid', name: sender.name },
      message: '三日已读；唯牧三日已读',
      timestamp: Date.parse('2026-05-27T20:00:00+08:00'),
    }, { resetHour: 4, resetMinute: 5 }, db, new Map([
      ['98144398352405@lid', sender],
    ]));

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual(expect.objectContaining({
      user: sender,
      mode: 'self',
      parsedUserName: null,
      days: 3,
      line: '三日已读',
    }));
    expect(events[1]).toEqual(expect.objectContaining({
      user: proxy,
      mode: 'proxy',
      parsedUserName: '唯牧',
      days: 3,
      line: '唯牧三日已读',
    }));
  });

  test('resolveCheckinDate 以 04:05 作为业务日分界', () => {
    const config = { resetHour: 4, resetMinute: 5 };

    expect(resolveCheckinDate('2026-04-30T00:13:55+08:00', config)).toBe('2026-04-29');
    expect(resolveCheckinDate('2026-04-29T04:04:59+08:00', config)).toBe('2026-04-28');
    expect(resolveCheckinDate('2026-04-29T04:05:00+08:00', config)).toBe('2026-04-29');
  });

  test('extractCheckinEvents 使用业务日而不是自然日', async () => {
    const messageObj = {
      id: 'm2',
      chatId: 'group@g.us',
      from: { id: '8613800000001@s.whatsapp.net', name: '凌晨用户' },
      message: '读经完成',
      timestamp: '2026-03-08T03:30:00+08:00'
    };

    const events = await extractCheckinEvents(messageObj, { resetHour: 4 }, null, new Map(), { skipKeywordCheck: true });
    expect(events).toHaveLength(1);
    expect(events[0].date).toBe('2026-03-07');
  });

  test('00:02 打卡归入 04:05 分界前的上一业务日', async () => {
    const messageObj = {
      id: 'm-boundary',
      chatId: 'group@g.us',
      from: { id: '8613800000001@s.whatsapp.net', name: '凌晨用户' },
      message: '读经完成',
      timestamp: '2026-04-29T00:02:06+08:00',
    };

    const events = await extractCheckinEvents(
      messageObj,
      { resetHour: 4, resetMinute: 5 },
      null,
      new Map(),
      { skipKeywordCheck: true },
    );

    expect(events).toHaveLength(1);
    expect(events[0].date).toBe('2026-04-28');
    expect(events[0].dateSource).toBe('timestamp');
  });

  test('parses "今天补上了" as 1 day checkin', () => {
    const result = parseMessage('今天补上了', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
  });

  test('parses "已读完" as completion', () => {
    const result = parseMessage('已读完', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
  });

  test('parses emoji short message "✅" as self checkin', () => {
    const result = parseMessage('✅', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
    expect(result.isProxy).toBe(false);
  });

  test('parses fuzzy chapter message "读了创世记1-3章" as self checkin', () => {
    const result = parseMessage('读了创世记1-3章', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(1);
    expect(result.isProxy).toBe(false);
  });

  test('parses "全部已读" as all-catch-up completion', () => {
    const result = parseMessage('全部已读', {});
    expect(result).not.toBeNull();
    expect(result.allCatchUp).toBe(true);
    expect(result.days).toBe(1);
    expect(result.userName).toBeNull();
  });

  test('parses "补完2天了" as 2 day makeup', () => {
    const result = parseMessage('补完2天了', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
  });

  test('extractCheckinEvents turns "全部已读" into all-catch-up event days', async () => {
    const messageObj = {
      id: 'm-catchup-1',
      chatId: 'group@g.us',
      from: { id: '8613800000000@s.whatsapp.net', name: '测试用户' },
      message: '全部已读',
      timestamp: Date.now()
    };

    const userMap = new Map();
    userMap.set('8613800000000@s.whatsapp.net', { id: 'u-1', name: '测试用户', unreadDays: 4, frozen: false, isRead: false });

    const events = await extractCheckinEvents(messageObj, {}, null, userMap, { skipKeywordCheck: true });
    expect(events).toHaveLength(1);
    expect(events[0].days).toBe(4);
  });

  test('detectAndSave 会将“全部已读”补读直接落到当前用户状态', async () => {
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue({
        jid: '8613800000000@s.whatsapp.net',
        displayName: '冻结用户',
        lastSeenAt: Date.now(),
      }),
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue(null),
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      saveCheckinRecord: jest.fn().mockResolvedValue({ checkinId: 'c-freeze-1' }),
      modifyUser: jest.fn().mockImplementation(async (userId, modifier) => {
        const current = { id: userId, name: '冻结用户', frozen: true, unreadDays: 7, isRead: false };
        const updates = modifier(current);
        return { ...current, ...updates };
      }),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUsers: jest.fn().mockResolvedValue([]),
    };

    const userMap = new Map();
    userMap.set('8613800000000@s.whatsapp.net', { id: 'u-frozen', name: '冻结用户', frozen: true, unreadDays: 7, isRead: false });

    const result = await detectAndSave({
      id: 'm-freeze-1',
      chatId: 'group@g.us',
      from: { id: '8613800000000@s.whatsapp.net', name: '冻结用户' },
      message: '全部已读',
      timestamp: Date.now(),
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, userMap);

    expect(result.success).toBe(true);
    expect(db.modifyUser).toHaveBeenCalled();
    expect(db.saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-frozen',
      locked: false,
      days: 7,
    }));
    expect(result.results[0].userUpdated).toBe(true);
  });

  test('parses "3月11日 完成" date-style message', () => {
    const result = parseMessage('补完2天了', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
  });

  test('parses "3月11日 完成" date-style message', () => {
    const result = parseMessage('3月11日 完成', {}, {
      timestamp: Date.parse('2026-03-11T10:00:00+08:00'),
    });
    expect(result).not.toBeNull();
    expect(result.date).toBe('2026-03-11');
  });

  test('extracts multi-user events from "我和张三都完成"', async () => {
    const messageObj = {
      id: 'm3',
      chatId: 'group@g.us',
      from: { id: '8613800000002@s.whatsapp.net', name: '李四' },
      message: '我和张三都完成',
      timestamp: Date.now()
    };

    const userMap = new Map();
    userMap.set('8613800000002@s.whatsapp.net', { id: 'u-self', name: '李四' });

    const events = await extractCheckinEvents(messageObj, {}, {
      getUsers: async () => [{ id: 'u-self', name: '李四' }, { id: 'u-zs', name: '张三' }]
    }, userMap, { skipKeywordCheck: true });

    expect(events).toHaveLength(2);
    const names = events.map(e => e.parsedUserName).filter(Boolean);
    expect(names).toContain('我');
    expect(names).toContain('张三');
  });

  test('detectAndSave 在 self-report 未命中读经成员时创建联系人并进入待审核', async () => {
    const pendingContact = {
      id: 'c-new',
      displayName: '新成员',
      linkedUserIds: [],
    };
    const upsertUserJid = jest.fn().mockResolvedValue({
      jid: '8613900000000@s.whatsapp.net',
      displayName: '新成员',
      lastSeenAt: Date.now(),
    });
    const createOrPromoteDevotionalUser = jest.fn();
    const ensureContactFromWhatsAppSender = jest.fn().mockResolvedValue({
      contact: pendingContact,
      created: true,
      updated: false,
    });
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c1' });

    const db = {
      upsertUserJid,
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue({
        groupId: 'group@g.us',
        members: [
          {
            jid: '8613900000000@s.whatsapp.net',
            displayName: '新成员',
            phone: '8613900000000',
          }
        ],
      }),
      createOrPromoteDevotionalUser,
      ensureContactFromWhatsAppSender,
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUserById: jest.fn().mockResolvedValue(null),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUsers: jest.fn().mockResolvedValue([]),
    };

    const userMap = new Map();
    const onAutoPromote = jest.fn().mockResolvedValue(undefined);
    const result = await detectAndSave({
      id: 'm-auto-1',
      chatId: 'group@g.us',
      from: { id: '8613900000000@s.whatsapp.net', name: '新成员' },
      message: '\u4e24\u65e5\u8bfb\u7ecf\u5b8c\u6210',
      timestamp: Date.now(),
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, userMap, { onAutoPromote });

    expect(result.success).toBe(true);
    expect(result.autoPromoted).toBe(false);
    expect(result.pendingActivation).toBe(true);
    expect(result.user).toBeNull();
    expect(createOrPromoteDevotionalUser).not.toHaveBeenCalled();
    expect(ensureContactFromWhatsAppSender).toHaveBeenCalledWith(expect.objectContaining({
      jid: '8613900000000@s.whatsapp.net',
      name: '新成员',
      phone: '8613900000000',
      source: 'checkin_pending_activation',
    }));
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: null,
      userName: '新成员',
      whatsappId: '8613900000000@s.whatsapp.net',
      days: 2,
      locked: true,
      source: 'whatsapp-auto-pending-activation',
      semanticHints: expect.objectContaining({
        pendingActivation: true,
        contactId: 'c-new',
        defaultPrimaryGroupId: 'group@g.us',
      }),
    }));
    expect(onAutoPromote).not.toHaveBeenCalled();
    expect(userMap.get('8613900000000@s.whatsapp.net')).toBeUndefined();
  });

  test('detectAndSave 给未设置统计归属的 active 用户默认使用报告所在 WhatsApp 群', async () => {
    const user = {
      id: 'u-active',
      name: '已启用成员',
      whatsapp_contact_id: '8613900000300@s.whatsapp.net',
      isDevotionalUser: true,
      primaryGroupId: null,
    };
    const updateUser = jest.fn().mockResolvedValue({ ...user, primaryGroupId: 'evening@g.us' });
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-active' });
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue(null),
      listUserJids: jest.fn().mockResolvedValue([]),
      updateUser,
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUsers: jest.fn().mockResolvedValue([user]),
    };
    const userMap = new Map([['8613900000300@s.whatsapp.net', user]]);

    const result = await detectAndSave({
      id: 'm-active-1',
      chatId: 'evening@g.us',
      from: { id: '8613900000300@s.whatsapp.net', name: '已启用成员' },
      message: '读经完成',
      timestamp: Date.now(),
    }, { monitoredGroups: ['morning@g.us', 'evening@g.us'] }, db, userMap);

    expect(result.success).toBe(true);
    expect(result.pendingActivation).toBe(false);
    expect(updateUser).toHaveBeenCalledWith('u-active', { primaryGroupId: 'evening@g.us' });
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-active',
      locked: false,
    }));
    expect(result.results[0]).toEqual(expect.objectContaining({
      primaryGroupAssigned: true,
    }));
  });

  test('detectAndSave 对已存在但非 active 读经成员也进入待审核', async () => {
    const inactiveUser = {
      id: 'u-inactive',
      name: '暂停成员',
      whatsapp_contact_id: '8613900000200@s.whatsapp.net',
      isDevotionalUser: false,
    };
    const createOrPromoteDevotionalUser = jest.fn();
    const ensureContactFromWhatsAppSender = jest.fn().mockResolvedValue({
      contact: { id: 'c-inactive', displayName: '暂停成员' },
      created: false,
      updated: true,
    });
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-inactive' });
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue(null),
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue(null),
      createOrPromoteDevotionalUser,
      ensureContactFromWhatsAppSender,
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUsers: jest.fn().mockResolvedValue([inactiveUser]),
    };
    const userMap = new Map([['8613900000200@s.whatsapp.net', inactiveUser]]);

    const result = await detectAndSave({
      id: 'm-inactive-1',
      chatId: 'group@g.us',
      from: { id: '8613900000200@s.whatsapp.net', name: '暂停成员' },
      message: '读经完成',
      timestamp: Date.now(),
    }, { monitoredGroups: ['group@g.us'] }, db, userMap);

    expect(result.success).toBe(true);
    expect(result.pendingActivation).toBe(true);
    expect(createOrPromoteDevotionalUser).not.toHaveBeenCalled();
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: null,
      locked: true,
      semanticHints: expect.objectContaining({
        existingUserId: 'u-inactive',
        pendingActivation: true,
      }),
    }));
  });

  test('detectAndSave 对“我读经完成”这类首报进入待审核', async () => {
    const createOrPromoteDevotionalUser = jest.fn();
    const ensureContactFromWhatsAppSender = jest.fn().mockResolvedValue({
      contact: { id: 'c-self-pronoun', displayName: '首报用户' },
      created: true,
    });
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-self-pronoun' });

    const db = {
      upsertUserJid: jest.fn().mockResolvedValue({
        jid: '8613900000100@s.whatsapp.net',
        displayName: '首报用户',
        lastSeenAt: Date.now(),
      }),
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue(null),
      createOrPromoteDevotionalUser,
      ensureContactFromWhatsAppSender,
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUserById: jest.fn().mockResolvedValue(null),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUsers: jest.fn().mockResolvedValue([]),
    };

    const result = await detectAndSave({
      id: 'm-self-pronoun',
      chatId: 'group@g.us',
      from: { id: '8613900000100@s.whatsapp.net', name: '首报用户' },
      message: '我读经完成',
      timestamp: Date.now(),
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, new Map());

    expect(result.success).toBe(true);
    expect(result.autoPromoted).toBe(false);
    expect(result.pendingActivation).toBe(true);
    expect(createOrPromoteDevotionalUser).not.toHaveBeenCalled();
    expect(ensureContactFromWhatsAppSender).toHaveBeenCalledWith(expect.objectContaining({
      jid: '8613900000100@s.whatsapp.net',
      name: '首报用户',
    }));
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: null,
      locked: true,
      source: 'whatsapp-auto-pending-activation',
      semanticHints: expect.objectContaining({
        pendingActivation: true,
        evidence: expect.objectContaining({
          reportedName: '我',
          matchedBy: expect.objectContaining({ selfAlias: true }),
        }),
      }),
    }));
  });

  test('detectAndSave 对“带自己名字的首报”也进入待审核', async () => {
    const createOrPromoteDevotionalUser = jest.fn();
    const ensureContactFromWhatsAppSender = jest.fn().mockResolvedValue({
      contact: { id: 'c-self-name', displayName: '林小芳' },
      created: true,
    });
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-self-name' });

    const db = {
      upsertUserJid: jest.fn().mockResolvedValue({
        jid: '8613900000101@s.whatsapp.net',
        displayName: '林小芳',
        lastSeenAt: Date.now(),
      }),
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue({
        groupId: 'group@g.us',
        members: [
          {
            jid: '8613900000101@s.whatsapp.net',
            displayName: '林小芳',
            phone: '8613900000101',
          }
        ],
      }),
      createOrPromoteDevotionalUser,
      ensureContactFromWhatsAppSender,
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUserById: jest.fn().mockResolvedValue(null),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUsers: jest.fn().mockResolvedValue([]),
    };

    const result = await detectAndSave({
      id: 'm-self-name',
      chatId: 'group@g.us',
      from: { id: '8613900000101@s.whatsapp.net', name: '林小芳' },
      message: '林小芳读经完成',
      timestamp: Date.now(),
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, new Map());

    expect(result.success).toBe(true);
    expect(result.autoPromoted).toBe(false);
    expect(result.pendingActivation).toBe(true);
    expect(createOrPromoteDevotionalUser).not.toHaveBeenCalled();
    expect(ensureContactFromWhatsAppSender).toHaveBeenCalledWith(expect.objectContaining({
      jid: '8613900000101@s.whatsapp.net',
      name: '林小芳',
    }));
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userName: '林小芳',
      locked: true,
      source: 'whatsapp-auto-pending-activation',
      semanticHints: expect.objectContaining({
        evidence: expect.objectContaining({
          reportedName: '林小芳',
          matchedBy: expect.objectContaining({
            selfAlias: true,
            groupSnapshot: true,
          }),
        }),
      }),
    }));
  });

  test('detectAndSave 对 proxy 代打卡不自动升级陌生用户', async () => {
    const createOrPromoteDevotionalUser = jest.fn();
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c2' });

    const db = {
      upsertUserJid: jest.fn().mockResolvedValue({
        jid: '8613900000001@s.whatsapp.net',
        displayName: '代报人',
        lastSeenAt: Date.now(),
      }),
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue(null),
      createOrPromoteDevotionalUser,
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUserById: jest.fn().mockResolvedValue(null),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUsers: jest.fn().mockResolvedValue([]),
    };

    const result = await detectAndSave({
      id: 'm-auto-2',
      chatId: 'group@g.us',
      from: { id: '8613900000001@s.whatsapp.net', name: '代报人' },
      message: '张三读经完成',
      timestamp: Date.now(),
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, new Map());

    expect(result.success).toBe(true);
    expect(result.autoPromoted).toBe(false);
    expect(createOrPromoteDevotionalUser).not.toHaveBeenCalled();
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: null,
      userName: '代报人',
      source: 'whatsapp-auto-proxy',
    }));
  });

  test('detectAndSave 待审核首报不会补写共享 userMap 进入正式统计', async () => {
    const createOrPromoteDevotionalUser = jest.fn();
    const ensureContactFromWhatsAppSender = jest.fn().mockResolvedValue({
      contact: { id: 'c-followup', displayName: '连续消息用户' },
      created: false,
      updated: true,
    });
    const getUserById = jest.fn().mockResolvedValue(null);
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c3' });

    const db = {
      upsertUserJid: jest.fn().mockResolvedValue({
        jid: '8613900000002@s.whatsapp.net',
        displayName: '连续消息用户',
        lastSeenAt: Date.now(),
      }),
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue(null),
      createOrPromoteDevotionalUser,
      ensureContactFromWhatsAppSender,
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUserById,
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUsers: jest.fn().mockResolvedValue([]),
    };

    const userMap = new Map();
    const first = await detectAndSave({
      id: 'm-auto-3',
      chatId: 'group@g.us',
      from: { id: '8613900000002@s.whatsapp.net', name: '连续消息用户' },
      message: '读经完成',
      timestamp: Date.now(),
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, userMap);

    const second = await detectAndSave({
      id: 'm-auto-4',
      chatId: 'group@g.us',
      from: { id: '8613900000002@s.whatsapp.net', name: '连续消息用户' },
      message: '今天读经完成',
      timestamp: Date.now() + 1000,
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, userMap);

    expect(first.autoPromoted).toBe(false);
    expect(first.pendingActivation).toBe(true);
    expect(second.autoPromoted).toBe(false);
    expect(second.pendingActivation).toBe(true);
    expect(createOrPromoteDevotionalUser).not.toHaveBeenCalled();
    expect(ensureContactFromWhatsAppSender).toHaveBeenCalledTimes(2);
    expect(second.user).toBeNull();
    expect(userMap.get('8613900000002@s.whatsapp.net')).toBeUndefined();
  });

  test('发送者已绑定用户时，带名字但未命中姓名的报告仍回退到已绑定用户', async () => {
    const existingUser = {
      id: 'u-bound-fallback',
      name: '魏木英',
      whatsapp_lid: '87909625499810@lid',
      whatsapp_contact_id: '6588888888@s.whatsapp.net',
      whatsapp_phone: '6588888888',
      isRead: false,
      unreadDays: 1,
      frozen: false,
    };
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-bound-fallback' });
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue({
        jid: '87909625499810@lid',
        displayName: 'Muying Wei',
        lastSeenAt: Date.now(),
      }),
      listUserJids: jest.fn().mockResolvedValue([]),
      getGroupMemberSnapshot: jest.fn().mockResolvedValue(null),
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      saveCheckinRecord,
      modifyUser: jest.fn().mockImplementation((id, fn) => ({ ...existingUser, ...fn(existingUser) })),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(existingUser),
      getUsers: jest.fn().mockResolvedValue([existingUser]),
    };

    const { buildUserLookupMap } = await import('../../../api/_lib/user-mapping.js');
    const userMap = buildUserLookupMap([existingUser]);

    const result = await detectAndSave({
      id: 'm-bound-fallback',
      chatId: 'group@g.us',
      from: { id: '87909625499810@lid', name: 'Muying Wei' },
      message: 'Muying Wei读经完成',
      timestamp: Date.now(),
    }, { monitoredGroups: ['group@g.us'] }, db, userMap);

    expect(result.success).toBe(true);
    expect(result.saved).toBe(1);
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-bound-fallback',
      userName: '魏木英',
      whatsappId: '87909625499810@lid',
    }));
  });
});

describe('LID + 手机号 JID 双索引集成测试', () => {
  test('用户只有 whatsapp_lid，消息用 LID 发来，userMap 能命中', async () => {
    const user = { id: 'u-lid', name: 'LID用户', whatsapp_lid: '1234567890@lid' };
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-lid' });
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue(null),
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      saveCheckinRecord,
      modifyUser: jest.fn().mockImplementation((id, fn) => ({ ...user, ...fn(user) })),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      getUsers: jest.fn().mockResolvedValue([user]),
    };

    const { buildUserLookupMap } = await import('../../../api/_lib/user-mapping.js');
    const userMap = buildUserLookupMap([user]);

    const result = await detectAndSave({
      id: 'm-lid-1',
      chatId: 'group@g.us',
      from: { id: '1234567890@lid', name: 'LID用户' },
      message: '读经完成',
      timestamp: Date.now(),
    }, { monitoredGroups: ['group@g.us'] }, db, userMap);

    expect(result.success).toBe(true);
    expect(result.saved).toBe(1);
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-lid',
      userName: 'LID用户',
    }));
  });

  test('用户只有 whatsapp_contact_id（手机号），消息用手机号 JID 发来，userMap 能命中', async () => {
    const user = { id: 'u-phone', name: '手机号用户', whatsapp_contact_id: '6596119621@s.whatsapp.net' };
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-phone' });
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue(null),
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      saveCheckinRecord,
      modifyUser: jest.fn().mockImplementation((id, fn) => ({ ...user, ...fn(user) })),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      getUsers: jest.fn().mockResolvedValue([user]),
    };

    const { buildUserLookupMap } = await import('../../../api/_lib/user-mapping.js');
    const userMap = buildUserLookupMap([user]);

    const result = await detectAndSave({
      id: 'm-phone-1',
      chatId: 'group@g.us',
      from: { id: '6596119621@s.whatsapp.net', name: '手机号用户' },
      message: '读经完成',
      timestamp: Date.now(),
    }, { monitoredGroups: ['group@g.us'] }, db, userMap);

    expect(result.success).toBe(true);
    expect(result.saved).toBe(1);
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-phone',
      userName: '手机号用户',
    }));
  });

  test('用户同时有 whatsapp_contact_id 和 whatsapp_lid，两种格式消息都能命中', async () => {
    const user = {
      id: 'u-dual',
      name: '双格式用户',
      whatsapp_contact_id: '6596119621@s.whatsapp.net',
      whatsapp_lid: '9876543210@lid',
      whatsapp_phone: '6596119621',
    };

    const { buildUserLookupMap } = await import('../../../api/_lib/user-mapping.js');
    const userMap = buildUserLookupMap([user]);

    // 通过手机号 JID 查找
    expect(userMap.get('6596119621@s.whatsapp.net')).toEqual([
      expect.objectContaining({ id: 'u-dual' }),
    ]);
    // 通过 LID 查找
    expect(userMap.get('9876543210@lid')).toEqual([
      expect.objectContaining({ id: 'u-dual' }),
    ]);
    // 通过 whatsapp_phone 推算的 JID 查找
    expect(userMap.get('6596119621@s.whatsapp.net')).toEqual([
      expect.objectContaining({ id: 'u-dual' }),
    ]);
  });

  test('同一个 WhatsApp 绑定多个用户时为每个用户生成独立打卡', async () => {
    const users = [
      { id: 'u-zaixi', name: '在熙', whatsapp_contact_id: '8613800011111@s.whatsapp.net' },
      { id: 'u-linlilin', name: '林黎临', whatsapp_contact_id: '8613800011111@s.whatsapp.net' },
    ];
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'checkin' });
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue(null),
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      saveCheckinRecord,
      modifyUser: jest.fn().mockImplementation((id, fn) => {
        const current = users.find(user => user.id === id);
        return { ...current, ...fn(current) };
      }),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(null),
      getUsers: jest.fn().mockResolvedValue(users),
    };

    const { buildUserLookupMap } = await import('../../../api/_lib/user-mapping.js');
    const userMap = buildUserLookupMap(users);

    const result = await detectAndSave({
      id: 'multi-user-1',
      chatId: 'group@g.us',
      from: { id: '8613800011111@s.whatsapp.net', name: '共享号码' },
      message: '读经完成',
      timestamp: Date.now(),
    }, { monitoredGroups: ['group@g.us'] }, db, userMap);

    expect(result.success).toBe(true);
    expect(result.saved).toBe(2);
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-zaixi' }));
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-linlilin' }));
  });

  test('userMap 未命中时 DB fallback 能查到用户（LID 格式）', async () => {
    const existingUser = {
      id: 'u-db-fallback',
      name: 'DB回落用户',
      whatsapp_lid: '1111111111@lid',
      whatsapp_contact_id: '6581234567@s.whatsapp.net',
    };
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c-fb' });
    const db = {
      upsertUserJid: jest.fn().mockResolvedValue(null),
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      saveCheckinRecord,
      modifyUser: jest.fn().mockImplementation((id, fn) => ({ ...existingUser, ...fn(existingUser) })),
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUserByWhatsappContactId: jest.fn().mockResolvedValue(existingUser),
      getUsers: jest.fn().mockResolvedValue([existingUser]),
    };

    // 故意传空 userMap，模拟 userMap 未命中
    const userMap = new Map();

    const result = await detectAndSave({
      id: 'm-fb-1',
      chatId: 'group@g.us',
      from: { id: '1111111111@lid', name: 'DB回落用户' },
      message: '读经完成',
      timestamp: Date.now(),
    }, { monitoredGroups: ['group@g.us'] }, db, userMap);

    expect(result.success).toBe(true);
    expect(result.saved).toBe(1);
    expect(db.getUserByWhatsappContactId).toHaveBeenCalledWith('1111111111@lid');
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-db-fallback',
      userName: 'DB回落用户',
    }));
  });

  test('UserMappingManager.loadFromUsers 同时索引 whatsapp_lid 和 whatsapp_contact_id', async () => {
    const { UserMappingManager } = await import('../../../api/_lib/user-mapping.js');
    const manager = new UserMappingManager();

    const users = [
      { id: 'u1', name: '用户A', whatsapp_contact_id: '6281234567@s.whatsapp.net', whatsapp_lid: '99887766@lid', whatsapp_phone: '6281234567' },
      { id: 'u2', name: '用户B', whatsapp_lid: '11223344@lid' },
    ];

    const count = manager.loadFromUsers(users);
    expect(count).toBe(2);

    // 用户A：手机号 JID 和 LID 都能查到
    expect(manager.jidToUserIdMap.get('6281234567@s.whatsapp.net')).toEqual(['u1']);
    expect(manager.jidToUserIdMap.get('6281234567@lid')).toEqual(['u1']);
    expect(manager.jidToUserIdMap.get('99887766@lid')).toEqual(['u1']);

    // 用户B：只有 LID
    expect(manager.jidToUserIdMap.get('11223344@lid')).toEqual(['u2']);
  });

  test('UserMappingManager.linkUser 处理 LID 格式', async () => {
    const { UserMappingManager } = await import('../../../api/_lib/user-mapping.js');
    const manager = new UserMappingManager();

    manager.linkUser('u3', '55667788@lid', { username: '用户C' });

    expect(manager.jidToUserIdMap.get('55667788@lid')).toEqual(['u3']);
    expect(manager.usernameToJidMap.get('用户C')).toBe('55667788@lid');

    const mapping = manager.userMapping.get('u3');
    expect(mapping.lid).toBe('55667788@lid');
    expect(mapping.whatsappId).toBeNull();
  });

  test('UserMappingManager.unlinkUser 清除 LID 索引', async () => {
    const { UserMappingManager } = await import('../../../api/_lib/user-mapping.js');
    const manager = new UserMappingManager();

    manager.linkUser('u4', '44556677@lid', { username: '用户D' });
    expect(manager.jidToUserIdMap.get('44556677@lid')).toEqual(['u4']);

    manager.unlinkUser('u4');
    expect(manager.jidToUserIdMap.get('44556677@lid')).toBeUndefined();
    expect(manager.usernameToJidMap.get('用户D')).toBeUndefined();
  });
});
