import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// P1-1 并发追加回归测试：验证 appendReadingStateEvent 走 updateJSON 串行队列后，
// 20 路并发追加不会互相覆盖，最终条数精确等于 20。
async function loadRepository(dataDir) {
  process.env.DATA_DIR = dataDir;
  const suffix = `${Date.now()}-${Math.random()}`;
  const { clearCache } = await import(`../../../backend/data-store.js?test=${suffix}`);
  clearCache();
  return import(`../../../backend/repositories/reading-state-event-repository.js?test=${suffix}`);
}

describe('reading-state-event-repository 并发追加原子性', () => {
  let dataDir;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-rse-'));
  });

  afterEach(async () => {
    delete process.env.DATA_DIR;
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
