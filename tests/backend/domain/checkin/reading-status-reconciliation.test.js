import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { jest } from '@jest/globals';
import {
  reconcileReadingStatusProjections,
} from '../../../../backend/domain/checkin/reading-status-reconciliation.js';

const BASE_TIME = Date.parse('2026-05-18T12:00:00.000Z');

function makeStatus({
  is_read = true,
  completed = is_read,
  timestamp = BASE_TIME,
  read_time = is_read ? new Date(timestamp).toISOString() : null,
  source = 'test_projection',
  messageId = 'message-1',
} = {}) {
  return {
    is_read,
    completed,
    timestamp,
    read_time,
    source,
    messageId,
  };
}

function makeProjection(businessDate, status = makeStatus()) {
  return { businessDate, status };
}

function makeEventRow({
  id = 'event-1',
  userId = 'reader-1',
  timestamp = BASE_TIME,
  commitOrder = null,
  final = 1,
  payload = {
    readingStatusProjectionVersion: 1,
    readingStatuses: [makeProjection('2026-05-18')],
  },
} = {}) {
  return {
    id,
    user_id: userId,
    timestamp,
    commit_order: commitOrder,
    final,
    payload_json: typeof payload === 'string' ? payload : JSON.stringify(payload),
  };
}

function createRuntimeDb(rows = []) {
  const all = jest.fn(() => rows);
  const prepare = jest.fn(() => ({ all }));
  return { prepare, __all: all };
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

describe('reading-status reconciliation', () => {
  let dataDir;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-status-'));
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  test('显式投影写入现有读取链使用的扁平文件路径', async () => {
    const status = makeStatus();
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        userId: 'reader-flat',
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [makeProjection('2026-05-18', status)],
        },
      }),
    ]);

    const result = await reconcileReadingStatusProjections({ runtimeDb, dataDir });

    const flatPath = path.join(dataDir, 'reading-status_reader-flat_2026-05-18.json');
    expect(await readJson(flatPath)).toEqual(status);
    await expect(fs.access(path.join(dataDir, 'reading-status', 'reader-flat', '2026-05-18.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(result).toEqual({
      checkedEvents: 1,
      projectedCount: 1,
      writtenCount: 1,
      unchangedCount: 0,
      unreconstructable: 0,
      expiredProjectionCount: 0,
      totalUsers: 1,
    });
    // 每条显式 projection 都代表一次已经提交的派生视图写入；即使事件后来在其
    // 主业务日被降为 non-final，它对其他覆盖日期的最新投影仍必须可恢复。
    expect(runtimeDb.prepare.mock.calls[0][0]).not.toMatch(/WHERE\s+final\s*=\s*1/i);
    expect(runtimeDb.prepare.mock.calls[0][0]).toMatch(/rowid\s+AS\s+commit_order/i);
    expect(runtimeDb.prepare.mock.calls[0][0]).toMatch(/ORDER BY\s+timestamp\s+ASC,\s*commit_order\s+ASC/i);
  });

  test('多日期显式投影逐日落盘，daily reset 空投影不会臆造状态文件', async () => {
    const currentStatus = makeStatus({ messageId: 'multi-day-message' });
    const previousStatus = makeStatus({ messageId: 'multi-day-message' });
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        id: 'event-multi-day',
        userId: 'reader-multi',
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [
            makeProjection('2026-05-18', currentStatus),
            makeProjection('2026-05-17', previousStatus),
          ],
        },
      }),
      makeEventRow({
        id: 'event-daily-reset',
        userId: 'reader-multi',
        timestamp: BASE_TIME + 1_000,
        payload: {
          state: { isRead: false, unreadDays: 1, frozen: false },
          reason: 'daily_reset',
          readingStatusProjectionVersion: 1,
          readingStatuses: [],
        },
      }),
    ]);

    const result = await reconcileReadingStatusProjections({ runtimeDb, dataDir });

    expect(await readJson(path.join(dataDir, 'reading-status_reader-multi_2026-05-18.json')))
      .toEqual(currentStatus);
    expect(await readJson(path.join(dataDir, 'reading-status_reader-multi_2026-05-17.json')))
      .toEqual(previousStatus);
    expect((await fs.readdir(dataDir)).sort()).toEqual([
      'reading-status_reader-multi_2026-05-17.json',
      'reading-status_reader-multi_2026-05-18.json',
    ]);
    expect(result).toEqual(expect.objectContaining({
      checkedEvents: 2,
      projectedCount: 2,
      writtenCount: 2,
      unreconstructable: 0,
    }));
  });

  test('旧事件缺少显式 projection 时不根据 state 猜测或覆盖现有文件', async () => {
    const existingStatus = makeStatus({
      is_read: false,
      completed: false,
      read_time: null,
      source: 'legacy_file',
      messageId: null,
    });
    const filePath = path.join(dataDir, 'reading-status_reader-legacy_2026-05-18.json');
    await fs.writeFile(filePath, JSON.stringify(existingStatus), 'utf8');
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        id: 'legacy-event',
        userId: 'reader-legacy',
        payload: {
          state: { isRead: true, unreadDays: 0, frozen: false },
          messageId: 'must-not-be-projected',
        },
      }),
    ]);

    const result = await reconcileReadingStatusProjections({ runtimeDb, dataDir });

    expect(await readJson(filePath)).toEqual(existingStatus);
    expect(result).toEqual({
      checkedEvents: 1,
      projectedCount: 0,
      writtenCount: 0,
      unchangedCount: 0,
      unreconstructable: 1,
      expiredProjectionCount: 0,
      totalUsers: 0,
    });
  });

  test.each([
    '1234567890',
    'ct_user_88c09061-7b7d-4ac0-9ce7-7e9f03144bb1',
    'u1',
    'u-1',
    'reader-history_1',
  ])('共享契约兼容历史安全 userId：%s', async (userId) => {
    const runtimeDb = createRuntimeDb([makeEventRow({ userId })]);

    await expect(reconcileReadingStatusProjections({ runtimeDb, dataDir }))
      .resolves.toEqual(expect.objectContaining({ writtenCount: 1, totalUsers: 1 }));
    await expect(fs.access(path.join(dataDir, `reading-status_${userId}_2026-05-18.json`)))
      .resolves.toBeUndefined();
  });

  test.each([
    undefined,
    null,
    {},
    'not-an-array',
  ])('projectionVersion=1 的 readingStatuses 损坏时失败关闭：%p', async (readingStatuses) => {
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        id: 'event-damaged-v1',
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses,
        },
      }),
    ]);

    await expect(reconcileReadingStatusProjections({ runtimeDb, dataDir }))
      .rejects.toThrow(/readingStatuses must be an array/);
    expect(await fs.readdir(dataDir)).toEqual([]);
  });

  test('重复运行保持不变，派生文件丢失后下一次运行会恢复', async () => {
    const runtimeDb = createRuntimeDb([
      makeEventRow({ userId: 'reader-recover' }),
    ]);
    const filePath = path.join(dataDir, 'reading-status_reader-recover_2026-05-18.json');

    const first = await reconcileReadingStatusProjections({ runtimeDb, dataDir });
    const second = await reconcileReadingStatusProjections({ runtimeDb, dataDir });
    await fs.rm(filePath);
    const afterDeletion = await reconcileReadingStatusProjections({ runtimeDb, dataDir });

    expect(first).toEqual(expect.objectContaining({ writtenCount: 1, unchangedCount: 0 }));
    expect(second).toEqual(expect.objectContaining({ writtenCount: 0, unchangedCount: 1 }));
    expect(afterDeletion).toEqual(expect.objectContaining({ writtenCount: 1, unchangedCount: 0 }));
    expect(await readJson(filePath)).toEqual(makeStatus());
  });

  test('已有 reading-status symlink 即使内容匹配也必须失败关闭且不得读取为有效状态', async () => {
    const status = makeStatus({ source: 'outside-target' });
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        userId: 'reader-symlink',
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [makeProjection('2026-05-18', status)],
        },
      }),
    ]);
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-status-outside-'));
    const outsideFile = path.join(outsideDir, 'outside.json');
    const outsideBytes = JSON.stringify(status);
    await fs.writeFile(outsideFile, outsideBytes, 'utf8');
    await fs.symlink(
      outsideFile,
      path.join(dataDir, 'reading-status_reader-symlink_2026-05-18.json'),
    );

    try {
      await expect(reconcileReadingStatusProjections({ runtimeDb, dataDir }))
        .rejects.toMatchObject({ code: 'READING_STATUS_SOURCE_UNSAFE' });
      await expect(fs.readFile(outsideFile, 'utf8')).resolves.toBe(outsideBytes);
      await expect(fs.access(path.join(dataDir, 'backups')))
        .rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  test('启动保留窗口只重建最近日期，不再创建随后立即清理的历史文件', async () => {
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        id: 'event-retention-window',
        userId: 'reader-retention',
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [
            makeProjection('2026-05-16', makeStatus({ source: 'expired' })),
            makeProjection('2026-05-17', makeStatus({ source: 'retained-yesterday' })),
            makeProjection('2026-05-18', makeStatus({ source: 'retained-today' })),
          ],
        },
      }),
    ]);

    const result = await reconcileReadingStatusProjections({
      runtimeDb,
      dataDir,
      oldestRetainedDate: '2026-05-17',
    });

    expect(result).toEqual(expect.objectContaining({
      checkedEvents: 1,
      projectedCount: 2,
      writtenCount: 2,
      expiredProjectionCount: 1,
    }));
    await expect(fs.access(path.join(dataDir, 'reading-status_reader-retention_2026-05-16.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(dataDir, 'reading-status_reader-retention_2026-05-17.json')))
      .resolves.toBeUndefined();
    await expect(fs.access(path.join(dataDir, 'reading-status_reader-retention_2026-05-18.json')))
      .resolves.toBeUndefined();
  });

  test.each([
    ['../escape', '2026-05-18', /invalid reading-status userId/],
    ['reader/escape', '2026-05-18', /invalid reading-status userId/],
    ['reader\\escape', '2026-05-18', /invalid reading-status userId/],
    ['reader.has-dot', '2026-05-18', /invalid reading-status userId/],
    ['reader\nescape', '2026-05-18', /invalid reading-status userId/],
    ['r'.repeat(89), '2026-05-18', /invalid reading-status userId/],
    ['', '2026-05-18', /invalid reading-status userId/],
    ['reader-safe', '2026-02-30', /invalid businessDate/],
    ['reader-safe', '2026\/05\/18', /invalid businessDate/],
  ])('拒绝非法 userId/date：userId=%s date=%s', async (userId, businessDate, expectedError) => {
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        userId,
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [makeProjection(businessDate)],
        },
      }),
    ]);

    await expect(reconcileReadingStatusProjections({ runtimeDb, dataDir }))
      .rejects.toThrow(expectedError);
    expect(await fs.readdir(dataDir)).toEqual([]);
  });

  test('写后读回校验失败会向上冒泡，不会被计作成功', async () => {
    const runtimeDb = createRuntimeDb([makeEventRow()]);
    const realOpen = fs.open.bind(fs);
    let targetOpenCount = 0;
    const openSpy = jest.spyOn(fs, 'open').mockImplementation(async (filePath, ...args) => {
      const handle = await realOpen(filePath, ...args);
      if (!path.basename(String(filePath)).startsWith('reading-status_reader-1_')) {
        return handle;
      }
      targetOpenCount += 1;
      // 目标写入前不存在，因此唯一一次安全 open 是 writeJSON 完成后的读回校验。
      return {
        stat: handle.stat.bind(handle),
        readFile: jest.fn(async () => JSON.stringify(makeStatus({ source: 'corrupted-after-write' }))),
        close: handle.close.bind(handle),
      };
    });

    try {
      await expect(reconcileReadingStatusProjections({ runtimeDb, dataDir }))
        .rejects.toThrow('reading-status read-back mismatch');
      expect(targetOpenCount).toBe(1);
    } finally {
      openSpy.mockRestore();
    }
  });

  test('同一用户日期存在多个显式投影时选择时间最新事件，同时间以提交顺序决胜', async () => {
    const oldStatus = makeStatus({
      is_read: false,
      completed: false,
      read_time: null,
      source: 'old-event',
    });
    const sameTimeLowerIdStatus = makeStatus({ source: 'same-time-lower-id' });
    const winningStatus = makeStatus({ source: 'latest-winning-event', messageId: 'winner' });
    const targetDate = '2026-05-18';
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        id: 'event-old',
        timestamp: BASE_TIME,
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [makeProjection(targetDate, oldStatus)],
        },
      }),
      makeEventRow({
        id: 'event-z-random-id',
        timestamp: BASE_TIME + 1_000,
        commitOrder: 20,
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [makeProjection(targetDate, sameTimeLowerIdStatus)],
        },
      }),
      makeEventRow({
        id: 'event-a-random-id',
        timestamp: BASE_TIME + 1_000,
        commitOrder: 21,
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [makeProjection(targetDate, winningStatus)],
        },
      }),
    ]);

    const result = await reconcileReadingStatusProjections({ runtimeDb, dataDir });

    expect(await readJson(path.join(dataDir, `reading-status_reader-1_${targetDate}.json`)))
      .toEqual(winningStatus);
    expect(result).toEqual(expect.objectContaining({ projectedCount: 1, writtenCount: 1 }));
  });

  test('后来被降为 non-final 的多日事件仍为未被覆盖的日期提供显式投影', async () => {
    const originalMultiDayStatus = makeStatus({
      source: 'original-multi-day-event',
      messageId: 'multi-day-message',
    });
    const latestCurrentDayStatus = makeStatus({
      is_read: false,
      completed: false,
      read_time: null,
      source: 'latest-final-event',
      messageId: null,
    });
    const runtimeDb = createRuntimeDb([
      makeEventRow({
        id: 'event-original-multi-day',
        timestamp: BASE_TIME,
        final: 0,
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [
            makeProjection('2026-05-18', originalMultiDayStatus),
            makeProjection('2026-05-17', originalMultiDayStatus),
          ],
        },
      }),
      makeEventRow({
        id: 'event-latest-final',
        timestamp: BASE_TIME + 1_000,
        final: 1,
        payload: {
          readingStatusProjectionVersion: 1,
          readingStatuses: [makeProjection('2026-05-18', latestCurrentDayStatus)],
        },
      }),
    ]);

    const result = await reconcileReadingStatusProjections({ runtimeDb, dataDir });

    expect(await readJson(path.join(dataDir, 'reading-status_reader-1_2026-05-18.json')))
      .toEqual(latestCurrentDayStatus);
    expect(await readJson(path.join(dataDir, 'reading-status_reader-1_2026-05-17.json')))
      .toEqual(originalMultiDayStatus);
    expect(result).toEqual(expect.objectContaining({
      checkedEvents: 2,
      projectedCount: 2,
      writtenCount: 2,
    }));
  });

  test.each([
    ['not-a-number'],
    [Number.NaN],
    [0],
  ])('事件 timestamp 非法时失败关闭且不写任何投影：%s', async (timestamp) => {
    const runtimeDb = createRuntimeDb([
      makeEventRow({ id: 'event-invalid-timestamp', timestamp }),
    ]);

    await expect(reconcileReadingStatusProjections({ runtimeDb, dataDir }))
      .rejects.toThrow(/invalid.*timestamp/i);
    expect(await fs.readdir(dataDir)).toEqual([]);
  });
});
