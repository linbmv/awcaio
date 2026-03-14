import { jest } from '@jest/globals';
import { parseMessage, extractCheckinEvents, resolveCheckinDate, detectAndSave } from '../../../backend/checkin-detector.js';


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

  test('parses "补完2天了" as 2 day makeup', () => {
    const result = parseMessage('补完2天了', {});
    expect(result).not.toBeNull();
    expect(result.days).toBe(2);
  });

  test('parses "3月11日 完成" date-style message', () => {
    const result = parseMessage('3月11日 完成', {});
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
    }, userMap);

    expect(events).toHaveLength(2);
    const names = events.map(e => e.parsedUserName).filter(Boolean);
    expect(names).toContain('我');
    expect(names).toContain('张三');
  });

  test('detectAndSave 在 self-report 未命中旧用户时自动升级为读经用户', async () => {
    const createdUser = {
      id: 'u-new',
      name: '新成员',
      whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      whatsapp_phone: '8613900000000',
      isDevotionalUser: true,
    };
    const upsertUserJid = jest.fn().mockResolvedValue({
      jid: '8613900000000@s.whatsapp.net',
      displayName: '新成员',
      lastSeenAt: Date.now(),
    });
    const createOrPromoteDevotionalUser = jest.fn().mockResolvedValue(createdUser);
    const saveCheckinRecord = jest.fn().mockResolvedValue({ checkinId: 'c1' });
    const updateUser = jest.fn().mockResolvedValue(createdUser);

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
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUserById: jest.fn().mockResolvedValue(createdUser),
      updateUser,
      updateUserReadingStatus: jest.fn().mockResolvedValue(true),
      getUsers: jest.fn().mockResolvedValue([]),
    };

    const userMap = new Map();
    const onAutoPromote = jest.fn().mockResolvedValue(undefined);
    const result = await detectAndSave({
      id: 'm-auto-1',
      chatId: 'group@g.us',
      from: { id: '8613900000000@s.whatsapp.net', name: '新成员' },
      message: '读经完成',
      timestamp: Date.now(),
    }, {
      monitoredGroups: ['group@g.us'],
    }, db, userMap, { onAutoPromote });

    expect(result.success).toBe(true);
    expect(result.autoPromoted).toBe(true);
    expect(result.user).toEqual(expect.objectContaining({ id: 'u-new', isDevotionalUser: true }));
    expect(createOrPromoteDevotionalUser).toHaveBeenCalledWith(expect.objectContaining({
      jid: '8613900000000@s.whatsapp.net',
      name: '新成员',
      source: 'self-checkin-auto',
      markedBy: 'auto-checkin',
      evidence: expect.objectContaining({
        type: 'self-checkin-auto',
        groupId: 'group@g.us',
        matchedBy: expect.objectContaining({ groupSnapshot: true }),
      }),
    }));
    expect(saveCheckinRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-new',
      userName: '新成员',
      whatsappId: '8613900000000@s.whatsapp.net',
      source: 'whatsapp-auto',
    }));
    expect(onAutoPromote).toHaveBeenCalledWith(createdUser, expect.objectContaining({ id: 'm-auto-1' }));
    expect(userMap.get('8613900000000@s.whatsapp.net')).toEqual(createdUser);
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

  test('detectAndSave 自动升级后会补写共享 userMap 供后续消息复用', async () => {
    const createdUser = {
      id: 'u-followup',
      name: '连续消息用户',
      whatsapp_contact_id: '8613900000002@s.whatsapp.net',
      whatsapp_phone: '8613900000002',
      isDevotionalUser: true,
    };
    const createOrPromoteDevotionalUser = jest.fn().mockResolvedValue(createdUser);
    const getUserById = jest.fn().mockResolvedValue(createdUser);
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
      saveCheckinRecord,
      getCheckinRecords: jest.fn().mockResolvedValue([]),
      getUserById,
      updateUser: jest.fn().mockResolvedValue(createdUser),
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

    expect(first.autoPromoted).toBe(true);
    expect(second.autoPromoted).toBe(false);
    expect(createOrPromoteDevotionalUser).toHaveBeenCalledTimes(1);
    expect(second.user).toEqual(expect.objectContaining({ id: 'u-followup' }));
  });
});
