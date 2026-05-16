import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let dataDir;
let repository;

beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-checkin-atomic-'));
  process.env.DATA_DIR = dataDir;
  repository = await import('../../../backend/repositories/checkin-repository.js');
});

afterAll(async () => {
  if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await fs.rm(path.join(dataDir, 'checkin-records.json'), { force: true });
  const { clearCache } = await import('../../../backend/data-store.js');
  clearCache();
});

function record(idx) {
  return {
    userId: `user-${idx % 5}`,
    userName: `用户${idx}`,
    whatsappId: `1888${String(idx).padStart(4, '0')}@s.whatsapp.net`,
    date: '2026-05-17',
    messageId: `msg-${idx}`,
    content: `打卡 ${idx} 天`,
    days: idx,
    chatId: 'group@g.us',
    timestamp: Date.now() + idx,
    autoDetected: false,
  };
}

describe('M6 checkin-repository atomic writes', () => {
  test('20 concurrent saveCheckinRecord calls all persist (no lost writes)', async () => {
    const tasks = Array.from({ length: 20 }, (_, i) =>
      repository.saveCheckinRecord(record(i))
    );
    const results = await Promise.all(tasks);

    expect(results.every(r => r.success)).toBe(true);
    const stored = await repository.getCheckinRecords();
    expect(stored).toHaveLength(20);
    const ids = new Set(results.map(r => r.checkinId));
    expect(stored.every(r => ids.has(r.id))).toBe(true);
  });

  test('concurrent saveCheckinRecord + deleteCheckinRecord stays consistent', async () => {
    const initial = await Promise.all(
      Array.from({ length: 5 }, (_, i) => repository.saveCheckinRecord(record(i)))
    );
    const deletes = initial.map(({ checkinId }) =>
      repository.deleteCheckinRecord(checkinId)
    );
    const inserts = Array.from({ length: 5 }, (_, i) =>
      repository.saveCheckinRecord(record(i + 100))
    );

    await Promise.all([...deletes, ...inserts]);
    const stored = await repository.getCheckinRecords();
    expect(stored).toHaveLength(5);
    expect(stored.every(r => r.days >= 100)).toBe(true);
  });

  test('deduplicateCheckins serialises with concurrent saves', async () => {
    await Promise.all([
      repository.saveCheckinRecord({ ...record(1), userId: 'dup-user' }),
      repository.saveCheckinRecord({ ...record(2), userId: 'dup-user' }),
      repository.saveCheckinRecord({ ...record(3), userId: 'dup-user' }),
    ]);

    const dedupePromise = repository.deduplicateCheckins('dup-user', '2026-05-17');
    const extraSave = repository.saveCheckinRecord({ ...record(4), userId: 'dup-user' });
    const [dedupeResult] = await Promise.all([dedupePromise, extraSave]);

    expect(dedupeResult.success).toBe(true);
    expect(dedupeResult.deletedCount).toBeGreaterThanOrEqual(2);
    const remaining = await repository.getCheckinRecords({ userId: 'dup-user' });
    expect(remaining.length).toBeGreaterThanOrEqual(1);
  });

  test('lock toggles serialise without losing concurrent saves', async () => {
    const saved = await repository.saveCheckinRecord(record(50));
    const operations = [
      repository.updateCheckinRecordLockById(saved.checkinId, true),
      repository.saveCheckinRecord(record(51)),
      repository.saveCheckinRecord(record(52)),
      repository.updateCheckinRecordLockById(saved.checkinId, false),
      repository.saveCheckinRecord(record(53)),
    ];

    const results = await Promise.all(operations);
    expect(results.every(r => r.success)).toBe(true);

    const stored = await repository.getCheckinRecords();
    expect(stored).toHaveLength(4);
    const target = stored.find(r => r.id === saved.checkinId);
    expect(target.locked).toBe(false);
  });
});
