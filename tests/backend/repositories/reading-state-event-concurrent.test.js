import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeRuntimeDb } from '../../../backend/runtime-db.js';

// P1-1 并发追加回归测试：验证 appendReadingStateEvent（SQLite BEGIN IMMEDIATE）
// 20 路并发追加不会互相覆盖，最终条数精确等于 20。
// 事件已迁至 SQLite，隔离改为独立的 AWCAIO_RUNTIME_DB 临时库。
async function loadRepository(dataDir) {
  process.env.DATA_DIR = dataDir;
  process.env.AWCAIO_RUNTIME_DB = path.join(dataDir, 'runtime.db');
  const suffix = `${Date.now()}-${Math.random()}`;
  return import(`../../../backend/repositories/reading-state-event-repository.js?test=${suffix}`);
}

describe('reading-state-event-repository 并发追加原子性', () => {
  let dataDir;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-rse-'));
  });

  afterEach(async () => {
    closeRuntimeDb(); // 先关闭数据库连接
    delete process.env.DATA_DIR;
    delete process.env.AWCAIO_RUNTIME_DB;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  test('20 路并发 appendReadingStateEvent 最终条数精确为 20', async () => {
    const repo = await loadRepository(dataDir);
    const tasks = Array.from({ length: 20 }, (_, index) =>
      repo.appendReadingStateEvent({
        userId: `user-${index}`,
        action: 'mark_read',
        businessDate: '2026-05-14',
        timestamp: Date.now() + index,
        state: { isRead: true, unreadDays: 0, frozen: false },
      }));

    await Promise.all(tasks);

    const events = await repo.listReadingStateEvents();
    expect(events).toHaveLength(20);
    const ids = new Set(events.map(event => event.id));
    expect(ids.size).toBe(20);
  });
});
