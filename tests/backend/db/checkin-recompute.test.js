import fs from 'fs/promises';
import path from 'path';
import { jest } from '@jest/globals';

const tempDir = path.join(process.cwd(), 'tests', 'data-checkin-recompute');
process.env.DATA_DIR = tempDir;
jest.setTimeout(15000);

const { db, stopLocalDbTasks } = await import('../../../backend/local-db.js');
const { ingestWhatsAppCheckinEvent, ingestManualCheckinEvent } = await import('../../../backend/domain/checkin/event-service.js');
const { ensureCheckinStateConsistency } = await import('../../../backend/domain/checkin/checkin-consistency-service.js');
const { executeReadingStateCommand } = await import('../../../backend/domain/checkin/reading-state-command-service.js');
const {
  recomputeUserStateFromRecordChange,
  expandRecordCoverageDates,
  resolveOperationalDayWindow,
  resolveOperationalDate,
} = await import('../../../backend/domain/checkin/recompute-service.js');
const {
  collectEffectiveReadUserIds,
  reconcileGroupReadingState,
} = await import('../../../backend/domain/checkin/state-reconciliation-service.js');

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

beforeEach(async () => {
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  await Promise.all(files.map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true })));
});

afterAll(async () => {
  stopLocalDbTasks();
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe('checkin recompute service', () => {
  test('同步自动摄取覆盖日期的 reading-status 文件', async () => {
    const user = await db.addUser({ name: '自动用户', isRead: false, unreadDays: 3, frozen: false, whatsapp_contact_id: '8613800000000@s.whatsapp.net' });

    const ingestResult = await ingestWhatsAppCheckinEvent({
      db,
      config: { maxUnreadDays: 7 },
      event: {
        user,
        mode: 'self',
        line: '2日读经完成',
        date: '2026-03-08',
        days: 2,
        parsedUserName: user.name,
        needsAdminReview: false,
        senderJid: '8613800000000@s.whatsapp.net',
        senderName: user.name,
        messageId: 'auto-msg-1',
        chatId: 'group@g.us',
        timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        source: 'whatsapp-auto',
      },
    });

    expect(ingestResult.success).toBe(true);
    expect(ingestResult.saved).toBe(true);

    const currentDay = await db.getUserReadingStatus(user.id, '2026-03-08');
    const previousDay = await db.getUserReadingStatus(user.id, '2026-03-07');
    expect(currentDay).toEqual(expect.objectContaining({ is_read: true, completed: true, messageId: 'auto-msg-1' }));
    expect(previousDay).toEqual(expect.objectContaining({ is_read: true, completed: true, messageId: 'auto-msg-1' }));
  });

  test('重置后一天未读用户自动打卡会立即转为已读', async () => {
    const user = await db.addUser({
      name: '重置后一日未读用户',
      isRead: false,
      unreadDays: 1,
      frozen: false,
      whatsapp_contact_id: '8613800000001@s.whatsapp.net',
    });

    const ingestResult = await ingestWhatsAppCheckinEvent({
      db,
      config: { maxUnreadDays: 7, resetHour: 4 },
      event: {
        user,
        mode: 'self',
        line: '读经完成',
        date: '2026-03-08',
        days: 1,
        parsedUserName: user.name,
        needsAdminReview: false,
        senderJid: '8613800000001@s.whatsapp.net',
        senderName: user.name,
        messageId: 'reset-day-checkin-1',
        chatId: 'group@g.us',
        timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        source: 'whatsapp-auto',
      },
    });

    expect(ingestResult).toEqual(expect.objectContaining({
      success: true,
      saved: true,
      userUpdated: true,
    }));
    const updatedUser = await db.getUserById(user.id);
    expect(updatedUser).toEqual(expect.objectContaining({
      isRead: true,
      unreadDays: 0,
      frozen: false,
    }));
  });

  test('记录与 reading-status 已读但卡片未转绿时自动修复并留痕', async () => {
    const user = await db.addUser({
      name: '一致性修复用户',
      isRead: false,
      unreadDays: 1,
      frozen: false,
      whatsapp_contact_id: '8613800000002@s.whatsapp.net',
    });
    const record = {
      userId: user.id,
      userName: user.name,
      whatsappId: '8613800000002@s.whatsapp.net',
      chatId: 'group@g.us',
      date: '2026-03-08',
      messageId: 'consistency-repair-1',
      content: '读经完成',
      days: 1,
      timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: false,
    };
    const saveResult = await db.saveCheckinRecord(record);
    record.id = saveResult.checkinId;
    await db.updateUserReadingStatus(user.id, '2026-03-08', {
      is_read: true,
      completed: true,
      messageId: record.messageId,
    });

    const result = await ensureCheckinStateConsistency({
      db,
      userId: user.id,
      record,
      expectedState: { isRead: true, unreadDays: 0, frozen: false },
      previousState: { isRead: false, unreadDays: 1, frozen: false },
      config: { maxUnreadDays: 7 },
      referenceTime: Date.parse('2026-03-08T14:00:01.000Z'),
    });

    expect(result).toEqual(expect.objectContaining({
      checked: true,
      repaired: true,
      reason: 'checkin_record_saved_but_user_card_not_green',
    }));
    expect(await db.getUserById(user.id)).toEqual(expect.objectContaining({
      isRead: true,
      unreadDays: 0,
      frozen: false,
    }));
    const auditEntries = await db.listReadingStateAuditEntries({ userId: user.id });
    expect(auditEntries[0]).toEqual(expect.objectContaining({
      action: 'auto_checkin_consistency_repair',
      source: 'auto_checkin_consistency',
    }));
  });

  test('管理员在打卡后裁定为未读时一致性检查不覆盖最终结果', async () => {
    const user = await db.addUser({
      name: '管理员后续裁定用户',
      isRead: false,
      unreadDays: 1,
      frozen: false,
    });
    const record = {
      userId: user.id,
      userName: user.name,
      whatsappId: '8613800000003@s.whatsapp.net',
      chatId: 'group@g.us',
      date: '2026-03-08',
      messageId: 'admin-final-after-record-1',
      content: '读经完成',
      days: 1,
      timestamp: Date.parse('2026-03-08T10:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: false,
    };
    const saveResult = await db.saveCheckinRecord(record);
    record.id = saveResult.checkinId;
    await db.updateUserReadingStatus(user.id, '2026-03-08', {
      is_read: true,
      completed: true,
      messageId: record.messageId,
    });
    await executeReadingStateCommand({
      db,
      userId: user.id,
      action: 'set_unread_days',
      payload: { unreadDays: 3 },
      source: 'admin_card',
      businessDate: '2026-03-08',
      referenceTime: Date.parse('2026-03-08T11:00:00.000Z'),
      operator: { operatorId: 'admin-1', operatorRole: 'admin' },
    });

    const stateEvents = await db.listReadingStateEvents({ userId: user.id, final: true });
    const result = await ensureCheckinStateConsistency({
      db,
      userId: user.id,
      record,
      stateEvents,
      expectedState: { isRead: true, unreadDays: 0, frozen: false },
      config: { maxUnreadDays: 7 },
      referenceTime: Date.parse('2026-03-08T11:01:00.000Z'),
    });

    expect(result).toEqual(expect.objectContaining({
      checked: true,
      repaired: false,
      reason: 'admin_final_after_record',
    }));
    expect(await db.getUserById(user.id)).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 3,
      frozen: false,
    }));
  });

  test('重复上报只做幂等跳过，不再作为补偿修复路径', async () => {
    const user = await db.addUser({
      name: '冻结补偿用户',
      isRead: false,
      unreadDays: 7,
      frozen: true,
      whatsapp_contact_id: '8613811111111@s.whatsapp.net',
    });

    await db.saveCheckinRecord({
      userId: user.id,
      userName: user.name,
      whatsappId: '8613811111111@s.whatsapp.net',
      chatId: 'group@g.us',
      date: '2026-03-08',
      messageId: 'dup-msg-1',
      content: '读经完成',
      days: 1,
      timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: false,
    });

    const ingestResult = await ingestWhatsAppCheckinEvent({
      db,
      config: { maxUnreadDays: 7 },
      event: {
        user: await db.getUserById(user.id),
        mode: 'self',
        line: '读经完成',
        date: '2026-03-08',
        days: 1,
        parsedUserName: user.name,
        needsAdminReview: false,
        senderJid: '8613811111111@s.whatsapp.net',
        senderName: user.name,
        messageId: 'dup-msg-1',
        chatId: 'group@g.us',
        timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        source: 'whatsapp-auto',
      },
    });

    expect(ingestResult).toEqual(expect.objectContaining({
      success: true,
      saved: false,
      userUpdated: false,
      compensated: false,
      reason: 'duplicate_message_event',
    }));

    const updatedUser = await db.getUserById(user.id);
    expect(updatedUser).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 7,
      frozen: true,
    }));
  });

  test('待审核未关联记录确认后同一消息不会追溯入账', async () => {
    const whatsappId = '8613811111222@s.whatsapp.net';
    await db.saveCheckinRecord({
      userId: null,
      userName: '待确认成员',
      whatsappId,
      chatId: 'group@g.us',
      date: '2026-03-08',
      messageId: 'pending-msg-1',
      content: '读经完成',
      days: 1,
      timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto-pending-activation',
      locked: true,
    });
    const user = await db.addUser({
      name: '待确认成员',
      isRead: false,
      unreadDays: 3,
      frozen: false,
      whatsapp_contact_id: whatsappId,
      isDevotionalUser: true,
    });

    const ingestResult = await ingestWhatsAppCheckinEvent({
      db,
      config: { maxUnreadDays: 7 },
      event: {
        user: await db.getUserById(user.id),
        mode: 'self',
        line: '读经完成',
        date: '2026-03-08',
        days: 1,
        parsedUserName: user.name,
        needsAdminReview: false,
        senderJid: whatsappId,
        senderName: user.name,
        messageId: 'pending-msg-1',
        chatId: 'group@g.us',
        timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        source: 'whatsapp-auto',
      },
    });

    expect(ingestResult).toEqual(expect.objectContaining({
      success: true,
      saved: false,
      userUpdated: false,
      reason: 'duplicate_message_event',
    }));
    await expect(db.getUserById(user.id)).resolves.toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 3,
    }));
  });

  test('锁定记录后按未锁定记录重新计算用户状态与 reading-status', async () => {
    const user = await db.addUser({ name: '回算用户', isRead: true, unreadDays: 0, frozen: false });
    const config = { maxUnreadDays: 7, resetHour: 4 };

    const first = await ingestManualCheckinEvent({
      db,
      user,
      config,
      event: {
        date: '2026-03-07',
        days: 1,
        source: 'manual',
        timestamp: Date.parse('2026-03-07T14:00:00.000Z'),
        line: '1日读经完成',
        messageId: 'manual-1',
      },
    });
    expect(first.success).toBe(true);

    const second = await ingestManualCheckinEvent({
      db,
      user: await db.getUserById(user.id),
      config,
      event: {
        date: '2026-03-08',
        days: 1,
        source: 'manual-extra',
        timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        line: '1日补录完成',
        messageId: 'manual-2',
      },
    });
    expect(second.success).toBe(true);

    const records = await db.getCheckinRecords({ userId: user.id });
    const secondRecord = records.find(record => record.messageId === 'manual-2');
    expect(secondRecord).toBeTruthy();

    const beforeRecords = records.map(record => ({ ...record }));
    const afterRecords = records.map(record => record.id === secondRecord.id
      ? { ...record, locked: true }
      : { ...record });

    const recomputeResult = await recomputeUserStateFromRecordChange({
      db,
      userId: user.id,
      beforeRecords,
      afterRecords,
      affectedRecords: [{ ...secondRecord, locked: true }],
      config,
      referenceTime: Date.parse('2026-03-08T15:00:00.000Z'),
    });

    expect(recomputeResult.success).toBe(true);
    expect(recomputeResult.updates).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 1,
      frozen: false,
    }));

    const updatedUser = await db.getUserById(user.id);
    expect(updatedUser).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 1,
      frozen: false,
    }));

    const lockedDayStatus = await db.getUserReadingStatus(user.id, '2026-03-08');
    expect(lockedDayStatus).toEqual(expect.objectContaining({ is_read: false, completed: false }));
  });

  test('历史切锁按当前 referenceTime 回放到当前业务日', async () => {
    const user = await db.addUser({ name: '历史回算用户', isRead: true, unreadDays: 0, frozen: false });
    const config = { maxUnreadDays: 7, resetHour: 4 };

    const first = await ingestManualCheckinEvent({
      db,
      user,
      config,
      event: {
        date: '2026-03-07',
        days: 1,
        source: 'manual',
        timestamp: Date.parse('2026-03-07T14:00:00.000Z'),
        line: '1日读经完成',
        messageId: 'history-1',
      },
    });
    expect(first.success).toBe(true);

    const second = await ingestManualCheckinEvent({
      db,
      user: await db.getUserById(user.id),
      config,
      event: {
        date: '2026-03-08',
        days: 1,
        source: 'manual-history',
        timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        line: '1日补录完成',
        messageId: 'history-2',
      },
    });
    expect(second.success).toBe(true);

    const records = await db.getCheckinRecords({ userId: user.id });
    const secondRecord = records.find(record => record.messageId === 'history-2');
    expect(secondRecord).toBeTruthy();

    const beforeRecords = records.map(record => ({ ...record }));
    const afterRecords = records.map(record => record.id === secondRecord.id
      ? { ...record, locked: true }
      : { ...record });

    const recomputeResult = await recomputeUserStateFromRecordChange({
      db,
      userId: user.id,
      beforeRecords,
      afterRecords,
      affectedRecords: [{ ...secondRecord, locked: true }],
      config,
      referenceTime: Date.parse('2026-03-10T12:00:00.000Z'),
    });

    expect(recomputeResult.success).toBe(true);
    expect(recomputeResult.window).toEqual(expect.objectContaining({ endDate: '2026-03-10' }));
    expect(recomputeResult.updates).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 3,
      frozen: false,
    }));

    const updatedUser = await db.getUserById(user.id);
    expect(updatedUser).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 3,
      frozen: false,
    }));
  });

  test('04:04:59 与 04:05:00 落入不同统计周期窗口', () => {
    const config = { resetHour: 4, resetMinute: 5 };

    expect(resolveOperationalDate('2026-03-09T20:04:59.000Z', config)).toBe('2026-03-09');
    expect(resolveOperationalDate('2026-03-09T20:05:00.000Z', config)).toBe('2026-03-10');

    expect(resolveOperationalDayWindow('2026-03-09T20:04:59.000Z', config)).toEqual(expect.objectContaining({
      businessDate: '2026-03-09',
    }));
    expect(resolveOperationalDayWindow('2026-03-09T20:05:00.000Z', config)).toEqual(expect.objectContaining({
      businessDate: '2026-03-10',
    }));
  });

  test('expandRecordCoverageDates 返回连续覆盖日期', () => {
    expect(expandRecordCoverageDates({ date: '2026-03-08', days: 3 })).toEqual([
      '2026-03-08',
      '2026-03-07',
      '2026-03-06',
    ]);
  });

  test('timestamp 来源记录按 04:05 分界展开覆盖日期', () => {
    expect(expandRecordCoverageDates({
      date: '2026-04-30',
      dateSource: 'timestamp',
      days: 1,
      timestamp: Date.parse('2026-04-29T16:13:55.000Z'),
    }, { resetHour: 4, resetMinute: 5 })).toEqual(['2026-04-29']);
  });

  test('非法历史日期不会阻断覆盖日期展开', () => {
    expect(() => expandRecordCoverageDates({ date: '2026-99-99', days: 3 })).not.toThrow();
    expect(expandRecordCoverageDates({ date: '2026-99-99', days: 3 })).toEqual([]);
    expect(expandRecordCoverageDates({ date: '2026/03/08', days: 1 })).toEqual([]);
  });

  test('统计有效已读用户时跳过非法日期历史记录', () => {
    const records = [
      { userId: 'bad-date', chatId: 'group@g.us', date: '2026-99-99', days: 1 },
      { userId: 'read-user', chatId: 'group@g.us', date: '2026-03-08', days: 1 },
      { userId: 'other-group', chatId: 'other@g.us', date: '2026-03-08', days: 1 },
    ];

    const readUserIds = collectEffectiveReadUserIds(records, '2026-03-08', {
      groupId: 'group@g.us',
    });

    expect(readUserIds.has('read-user')).toBe(true);
    expect(readUserIds.has('bad-date')).toBe(false);
    expect(readUserIds.has('other-group')).toBe(false);
  });

  test('发送统计前校准只诊断，不覆盖管理员卡片最终状态', async () => {
    const user = await db.addUser({
      name: '管理员已确认用户',
      isRead: false,
      unreadDays: 1,
      frozen: false,
    });

    await db.saveCheckinRecord({
      userId: user.id,
      userName: user.name,
      whatsappId: '8613866666666@s.whatsapp.net',
      chatId: 'group@g.us',
      date: '2026-99-99',
      messageId: 'dirty-date-1',
      content: '历史脏日期',
      days: 1,
      timestamp: Date.parse('2026-03-08T10:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: false,
    });
    await db.saveCheckinRecord({
      userId: user.id,
      userName: user.name,
      whatsappId: '8613866666666@s.whatsapp.net',
      chatId: 'group@g.us',
      date: '2026-03-08',
      messageId: 'valid-date-1',
      content: '读经完成',
      days: 1,
      timestamp: Date.parse('2026-03-08T11:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: false,
    });

    const result = await reconcileGroupReadingState({
      db,
      groupId: 'group@g.us',
      businessDate: '2026-03-08',
    });

    expect(result.readUserIds.has(String(user.id))).toBe(true);
    expect(result.invalidCoverageRecords).toHaveLength(1);
    expect(result.fixedUsers).toEqual([]);
    expect(result.stateMismatches).toEqual([]);

    const unchangedUser = await db.getUserById(user.id);
    expect(unchangedUser).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 1,
      frozen: false,
    }));
  });

  test('正式人工裁定事件会覆盖记录推导并持久化为最终结果', async () => {
    const user = await db.addUser({
      name: '人工裁定用户',
      isRead: true,
      unreadDays: 0,
      frozen: false,
      whatsapp_contact_id: '8613822222222@s.whatsapp.net',
    });

    await ingestManualCheckinEvent({
      db,
      user,
      config: { maxUnreadDays: 7, resetHour: 4 },
      event: {
        date: '2026-03-08',
        days: 1,
        source: 'manual',
        timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        line: '读经完成',
        messageId: 'manual-final-1',
      },
    });

    const commandResult = await executeReadingStateCommand({
      db,
      userId: user.id,
      action: 'set_unread_days',
      payload: { unreadDays: 3 },
      source: 'admin_card',
      businessDate: '2026-03-08',
      referenceTime: Date.parse('2026-03-08T15:00:00.000Z'),
      operator: { operatorId: 'admin-1', operatorRole: 'admin' },
    });

    expect(commandResult.success).toBe(true);
    expect(commandResult.updates).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 3,
      frozen: false,
    }));

    const savedEvents = await db.listReadingStateEvents({ userId: user.id, final: true });
    expect(savedEvents).toHaveLength(1);
    expect(savedEvents[0]).toEqual(expect.objectContaining({
      action: 'set_unread_days',
      source: 'admin_card',
      state: expect.objectContaining({ unreadDays: 3 }),
    }));

    const updatedUser = await db.getUserById(user.id);
    expect(updatedUser).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 3,
      frozen: false,
    }));
  });

  test('管理员手动设为未读后，新消息仍按完成天数继续增量修正', async () => {
    const user = await db.addUser({
      name: '夜间继续统计用户',
      isRead: false,
      unreadDays: 4,
      frozen: false,
      whatsapp_contact_id: '8613833333333@s.whatsapp.net',
    });

    const commandResult = await executeReadingStateCommand({
      db,
      userId: user.id,
      action: 'set_unread_days',
      payload: { unreadDays: 4 },
      source: 'admin_card',
      businessDate: '2026-03-08',
      referenceTime: Date.parse('2026-03-08T10:00:00.000Z'),
      operator: { operatorId: 'admin-1', operatorRole: 'admin' },
    });
    expect(commandResult.success).toBe(true);

    const ingestResult = await ingestWhatsAppCheckinEvent({
      db,
      config: { maxUnreadDays: 7, resetHour: 4 },
      event: {
        user: await db.getUserById(user.id),
        mode: 'self',
        line: '2日读经完成',
        date: '2026-03-08',
        days: 2,
        parsedUserName: user.name,
        needsAdminReview: false,
        senderJid: '8613833333333@s.whatsapp.net',
        senderName: user.name,
        messageId: 'night-followup-1',
        chatId: 'group@g.us',
        timestamp: Date.parse('2026-03-08T12:00:00.000Z'),
        source: 'whatsapp-auto',
      },
    });

    expect(ingestResult).toEqual(expect.objectContaining({
      success: true,
      saved: true,
      userUpdated: true,
    }));

    const updatedUser = await db.getUserById(user.id);
    expect(updatedUser).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 2,
      frozen: false,
    }));
  });
});
