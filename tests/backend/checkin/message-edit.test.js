// 消息编辑打卡处理集成测试
// 验证 orchestrator.applyEditedCheckin 的“撤销旧的 + 重新应用”语义：
// 编辑生效、重复编辑收敛、失关键词撤销、锁定保护、归一多用户、proxy 代打卡、业务日窗口。
import fs from 'fs/promises';
import path from 'path';
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';

const tempDir = path.join(process.cwd(), 'tests', 'data-message-edit');
process.env.DATA_DIR = tempDir;
process.env.AWCAIO_RUNTIME_DB = path.join(tempDir, 'runtime.db');
jest.setTimeout(20000);

const { db, stopLocalDbTasks } = await import('../../../backend/local-db.js');
const { CheckinOrchestrator } = await import('../../../backend/domain/checkin/orchestrator.js');
const { resolveOperationalDate } = await import('../../../backend/domain/checkin/recompute-service.js');

const GROUP = 'group@g.us';
const CONFIG_BASE = { enabled: true, monitoredGroups: [GROUP], maxUnreadDays: 7, resetHour: 4 };

// 以“今天”的业务日构造数据，保证始终落在当前业务日窗口内
const TODAY = resolveOperationalDate(Date.now(), CONFIG_BASE);
const NOW = Date.now();

function makeOrchestrator() {
  // applyEditedCheckin 不依赖 messageBus 投递，仅用真实 db + detectAndSave + live-sync
  return new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
}

function editMessage({ id, message, senderId, senderName }) {
  return {
    id,
    chatId: GROUP,
    from: { id: senderId, name: senderName },
    message,
    timestamp: NOW, // 模拟 handleMessageUpdate 把编辑时间设为当前时刻
  };
}

async function seedConfig() {
  await db.saveAutoCheckinConfig(CONFIG_BASE);
}

async function getRecordsByMessage(messageId) {
  return (await db.getCheckinRecords({ messageId })).filter(Boolean);
}

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

beforeEach(async () => {
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  await Promise.all(files.map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true })));
  await seedConfig();
});

afterAll(async () => {
  stopLocalDbTasks();
  // 等待审计日志等异步写入完成，避免删除目录时与写入竞态（ENOTEMPTY）
  await new Promise(resolve => setTimeout(resolve, 200));
  await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// 用正常实时打卡路径先落一条原始记录，模拟“编辑前”的状态
async function ingestOriginal({ messageId, message, senderId, senderName }) {
  const orchestrator = makeOrchestrator();
  const result = await orchestrator.applyAutoCheckin(
    {
      id: messageId,
      chatId: GROUP,
      from: { id: senderId, name: senderName },
      message,
      timestamp: NOW,
    },
    '实时',
    true,
  );
  return result;
}

describe('消息编辑打卡处理', () => {
  test('主场景：读经完成(1天) 编辑为 二日读经完成(2天)，记录覆盖、天数与状态重算', async () => {
    const jid = '8613800000010@s.whatsapp.net';
    const user = await db.addUser({
      name: '杨起圣',
      isRead: false,
      unreadDays: 2,
      frozen: false,
      whatsapp_contact_id: jid,
      isDevotionalUser: true,
      primaryGroupId: GROUP,
    });

    await ingestOriginal({ messageId: 'edit-1', message: '读经完成', senderId: jid, senderName: user.name });
    let records = await getRecordsByMessage('edit-1');
    expect(records).toHaveLength(1);
    expect(records[0].content).toBe('读经完成');
    expect(records[0].days).toBe(1);

    const orchestrator = makeOrchestrator();
    await orchestrator.applyEditedCheckin(
      editMessage({ id: 'edit-1', message: '二日读经完成', senderId: jid, senderName: user.name }),
    );

    records = await getRecordsByMessage('edit-1');
    expect(records).toHaveLength(1);
    expect(records[0].content).toBe('二日读经完成');
    expect(records[0].days).toBe(2);
  });

  test('重复编辑3次：最终只反映最后一次文本，不叠加不残留', async () => {
    const jid = '8613800000011@s.whatsapp.net';
    const user = await db.addUser({
      name: '重复编辑用户', isRead: false, unreadDays: 3, frozen: false,
      whatsapp_contact_id: jid, isDevotionalUser: true, primaryGroupId: GROUP,
    });

    await ingestOriginal({ messageId: 'edit-2', message: '读经完成', senderId: jid, senderName: user.name });

    for (const text of ['二日读经完成', '三日读经完成', '读经完成']) {
      const orchestrator = makeOrchestrator();
      await orchestrator.applyEditedCheckin(
        editMessage({ id: 'edit-2', message: text, senderId: jid, senderName: user.name }),
      );
    }

    const records = await getRecordsByMessage('edit-2');
    expect(records).toHaveLength(1);
    expect(records[0].content).toBe('读经完成');
    expect(records[0].days).toBe(1);
  });

  test('失关键词撤销：编辑为无关文本，删除记录不重建', async () => {
    const jid = '8613800000012@s.whatsapp.net';
    const user = await db.addUser({
      name: '撤销用户', isRead: false, unreadDays: 1, frozen: false,
      whatsapp_contact_id: jid, isDevotionalUser: true, primaryGroupId: GROUP,
    });

    await ingestOriginal({ messageId: 'edit-3', message: '读经完成', senderId: jid, senderName: user.name });
    expect(await getRecordsByMessage('edit-3')).toHaveLength(1);

    const orchestrator = makeOrchestrator();
    await orchestrator.applyEditedCheckin(
      editMessage({ id: 'edit-3', message: '哈哈打错了', senderId: jid, senderName: user.name }),
    );

    expect(await getRecordsByMessage('edit-3')).toHaveLength(0);
  });

  test('锁定保护：locked=true 记录编辑不覆盖', async () => {
    const jid = '8613800000013@s.whatsapp.net';
    const user = await db.addUser({
      name: '锁定用户', isRead: false, unreadDays: 1, frozen: false,
      whatsapp_contact_id: jid, isDevotionalUser: true, primaryGroupId: GROUP,
    });

    await ingestOriginal({ messageId: 'edit-4', message: '读经完成', senderId: jid, senderName: user.name });
    const before = await getRecordsByMessage('edit-4');
    expect(before).toHaveLength(1);
    await db.updateCheckinRecordLockById(before[0].id, true);

    const orchestrator = makeOrchestrator();
    await orchestrator.applyEditedCheckin(
      editMessage({ id: 'edit-4', message: '二日读经完成', senderId: jid, senderName: user.name }),
    );

    const after = await getRecordsByMessage('edit-4');
    expect(after).toHaveLength(1);
    expect(after[0].content).toBe('读经完成');
    expect(after[0].locked).toBe(true);
  });

  test('编辑事件先到/原始未入库：getCheckinRecords 为空时直接重建', async () => {
    const jid = '8613800000014@s.whatsapp.net';
    const user = await db.addUser({
      name: '先到用户', isRead: false, unreadDays: 1, frozen: false,
      whatsapp_contact_id: jid, isDevotionalUser: true, primaryGroupId: GROUP,
    });

    expect(await getRecordsByMessage('edit-5')).toHaveLength(0);

    const orchestrator = makeOrchestrator();
    await orchestrator.applyEditedCheckin(
      editMessage({ id: 'edit-5', message: '二日读经完成', senderId: jid, senderName: user.name }),
    );

    const records = await getRecordsByMessage('edit-5');
    expect(records).toHaveLength(1);
    expect(records[0].content).toBe('二日读经完成');
    expect(records[0].days).toBe(2);
  });

  test('proxy 代打卡编辑：归属保持一致，内容与天数被更新', async () => {
    const senderJid = '8613800000015@s.whatsapp.net';
    const sender = await db.addUser({
      name: '代报人', isRead: false, unreadDays: 1, frozen: false,
      whatsapp_contact_id: senderJid, isDevotionalUser: true, primaryGroupId: GROUP,
    });
    const target = await db.addUser({
      name: '李明', isRead: false, unreadDays: 2, frozen: false,
      isDevotionalUser: true, primaryGroupId: GROUP,
    });

    await ingestOriginal({ messageId: 'edit-6', message: '李明读经完成', senderId: senderJid, senderName: sender.name });
    let records = await getRecordsByMessage('edit-6');
    expect(records).toHaveLength(1);
    const originalUserId = records[0].userId;

    const orchestrator = makeOrchestrator();
    await orchestrator.applyEditedCheckin(
      editMessage({ id: 'edit-6', message: '李明二日读经完成', senderId: senderJid, senderName: sender.name }),
    );

    records = await getRecordsByMessage('edit-6');
    expect(records).toHaveLength(1);
    // 编辑不改变归属：仍是原记录所属用户
    expect(records[0].userId).toBe(originalUserId);
    expect(records[0].content).toBe('李明二日读经完成');
    expect(records[0].days).toBe(2);
  });

  test('业务日窗口：编辑落在已结算历史日的记录不被改动', async () => {
    const jid = '8613800000016@s.whatsapp.net';
    const user = await db.addUser({
      name: '历史用户', isRead: true, unreadDays: 0, frozen: false,
      whatsapp_contact_id: jid, isDevotionalUser: true, primaryGroupId: GROUP,
    });

    // 直接落一条 10 天前的历史记录（超出 yesterday+today 窗口）
    const historyDate = '2026-01-01';
    await db.saveCheckinRecord({
      userId: user.id,
      userName: user.name,
      whatsappId: jid,
      chatId: GROUP,
      date: historyDate,
      messageId: 'edit-7',
      content: '读经完成',
      days: 1,
      timestamp: Date.parse('2026-01-01T14:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
    });

    const orchestrator = makeOrchestrator();
    await orchestrator.applyEditedCheckin(
      editMessage({ id: 'edit-7', message: '二日读经完成', senderId: jid, senderName: user.name }),
    );

    const records = await getRecordsByMessage('edit-7');
    expect(records).toHaveLength(1);
    expect(records[0].content).toBe('读经完成'); // 历史记录未被改动
    expect(records[0].date).toBe(historyDate);
  });
});
