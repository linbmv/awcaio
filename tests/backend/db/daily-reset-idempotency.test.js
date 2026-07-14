import fs from 'fs/promises';
import path from 'path';

// 真实 SQLite 集成测试：验证 modifyUserOnceDaily 的每用户/每业务日幂等性，
// 以及日志插入与状态更新的事务原子性。
const tempDir = path.join(process.cwd(), 'tests', 'data-daily-reset');
process.env.DATA_DIR = tempDir;
process.env.AWCAIO_RUNTIME_DB = path.join(tempDir, 'runtime.db');

const { db, stopLocalDbTasks } = await import('../../../backend/local-db.js');
const { getRuntimeDb } = await import('../../../backend/runtime-db.js');

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

beforeEach(async () => {
  await fs.mkdir(tempDir, { recursive: true });
  const runtimeDb = await getRuntimeDb();
  runtimeDb?.exec?.(`
    DELETE FROM contacts;
    DELETE FROM daily_reset_log;
  `);
});

afterAll(async () => {
  stopLocalDbTasks();
  try {
    await fs.rm(tempDir, { recursive: true, force: true });
  } catch (error) {
    if (error?.code !== 'EBUSY') throw error;
  }
});

const BIZ_DATE = '2026-07-14';
const incrementUnread = (user) => ({ unreadDays: (user.unreadDays || 0) + 1 });

describe('modifyUserOnceDaily 幂等性（真实 SQLite）', () => {
  test('同一业务日重复调用只累加一次 unreadDays', async () => {
    const user = await db.addUser({ name: '幂等用户', isRead: false, unreadDays: 2 });

    const first = await db.modifyUserOnceDaily(user.id, BIZ_DATE, incrementUnread);
    expect(first.skipped).toBe(false);
    expect(first.user.unreadDays).toBe(3);

    const second = await db.modifyUserOnceDaily(user.id, BIZ_DATE, incrementUnread);
    expect(second.skipped).toBe(true);

    const reloaded = await db.getUserById(user.id);
    expect(reloaded.unreadDays).toBe(3); // 仍为 3，未重复累加
  });

  test('不同业务日各累加一次', async () => {
    const user = await db.addUser({ name: '跨日用户', isRead: false, unreadDays: 0 });

    await db.modifyUserOnceDaily(user.id, '2026-07-14', incrementUnread);
    await db.modifyUserOnceDaily(user.id, '2026-07-15', incrementUnread);

    const reloaded = await db.getUserById(user.id);
    expect(reloaded.unreadDays).toBe(2);
  });

  test('force=true 无视日志强制再次执行', async () => {
    const user = await db.addUser({ name: '强制用户', isRead: false, unreadDays: 1 });

    await db.modifyUserOnceDaily(user.id, BIZ_DATE, incrementUnread);
    const forced = await db.modifyUserOnceDaily(user.id, BIZ_DATE, incrementUnread, { force: true });
    expect(forced.skipped).toBe(false);

    const reloaded = await db.getUserById(user.id);
    expect(reloaded.unreadDays).toBe(3); // 1 -> 2（首次） -> 3（force）
  });

  test('transformFn 抛错时日志与状态一起回滚（事务原子性）', async () => {
    const user = await db.addUser({ name: '回滚用户', isRead: false, unreadDays: 5 });

    await expect(
      db.modifyUserOnceDaily(user.id, BIZ_DATE, () => { throw new Error('模拟写入失败'); })
    ).rejects.toThrow('模拟写入失败');

    // 状态未变
    const reloaded = await db.getUserById(user.id);
    expect(reloaded.unreadDays).toBe(5);

    // 日志也未留下：修复后重跑应能正常处理（不被误判为已处理）
    const retry = await db.modifyUserOnceDaily(user.id, BIZ_DATE, incrementUnread);
    expect(retry.skipped).toBe(false);
    expect(retry.user.unreadDays).toBe(6);
  });

  test('用户不存在时不写日志', async () => {
    const result = await db.modifyUserOnceDaily('nonexistent-user', BIZ_DATE, incrementUnread);
    expect(result.skipped).toBe(false);
    expect(result.user).toBeNull();

    const runtimeDb = await getRuntimeDb();
    const row = runtimeDb.prepare('SELECT COUNT(*) AS c FROM daily_reset_log WHERE user_id = ?').get('nonexistent-user');
    expect(row.c).toBe(0);
  });
});
