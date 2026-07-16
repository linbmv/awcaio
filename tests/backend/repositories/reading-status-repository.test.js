import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let dataDir;
let repository;
let previousDataDir;

const UUID_USER_ID = 'ct_user_88c09061-7b7d-4ac0-9ce7-7e9f03144bb1';

function statusFilePath(userId, businessDate) {
  return path.join(dataDir, `reading-status_${userId}_${businessDate}.json`);
}

async function writeRawStatus(userId, businessDate, raw) {
  await fs.writeFile(statusFilePath(userId, businessDate), raw, 'utf8');
}

beforeAll(async () => {
  previousDataDir = process.env.DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-status-repository-'));
  process.env.DATA_DIR = dataDir;
  repository = await import(`../../../backend/repositories/reading-plan-repository.js?reading-status=${Date.now()}`);
});

beforeEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.mkdir(dataDir, { recursive: true });
});

afterAll(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previousDataDir;
});

describe('reading-status repository path and I/O safety', () => {
  test('兼容 UUID、ct_user legacy 后缀、纯数字和历史安全短 ID', async () => {
    const cases = [
      [UUID_USER_ID, '2026-07-15', { is_read: true, source: 'uuid' }],
      ['ct_user_legacy-123_A', '2026-07-16', { is_read: false, source: 'legacy' }],
      ['12345678901234567890', '2026-07-17', { is_read: true, source: 'numeric' }],
      [12345, '2026-07-18', { is_read: true, source: 'numeric-number' }],
      ['u1', '2026-07-19', { is_read: true, source: 'short' }],
      ['u-1', '2026-07-20', { is_read: true, source: 'hyphenated-short' }],
      ['reader-history_1', '2026-07-21', { is_read: true, source: 'reader-legacy' }],
    ];

    for (const [userId, date, status] of cases) {
      await expect(repository.updateUserReadingStatus(userId, date, status)).resolves.toEqual(status);
      await expect(repository.getUserReadingStatus(userId, date)).resolves.toEqual(status);
      await expect(fs.access(statusFilePath(userId, date))).resolves.toBeUndefined();
    }
  });

  test('repository 兼容严格 ISO timestamp，并按显式日期前缀落盘', async () => {
    const cases = [
      ['2026-07-22T08:09:10.123Z', '2026-07-22'],
      ['2026-07-23T08:09:10+08:00', '2026-07-23'],
    ];

    for (const [timestamp, businessDate] of cases) {
      const status = { is_read: true, timestamp };
      await expect(repository.updateUserReadingStatus(UUID_USER_ID, timestamp, status))
        .resolves.toEqual(status);
      await expect(repository.getUserReadingStatus(UUID_USER_ID, timestamp)).resolves.toEqual(status);
      await expect(fs.access(statusFilePath(UUID_USER_ID, businessDate))).resolves.toBeUndefined();
    }
  });

  test('同一用户同一天并发更新保持有效 JSON，最后排队写入获胜', async () => {
    const writes = Array.from({ length: 20 }, (_, sequence) => (
      repository.updateUserReadingStatus(UUID_USER_ID, '2026-07-15', {
        is_read: sequence % 2 === 0,
        sequence,
      })
    ));

    await Promise.all(writes);

    const persisted = await repository.getUserReadingStatus(UUID_USER_ID, '2026-07-15');
    expect(persisted).toEqual({ is_read: false, sequence: 19 });
    expect(JSON.parse(await fs.readFile(statusFilePath(UUID_USER_ID, '2026-07-15'), 'utf8')))
      .toEqual(persisted);
  });

  test.each([
    ['', '空 ID'],
    ['../escape', '相对路径'],
    ['/tmp/escape', '绝对路径'],
    ['ct_user_safe/../../escape', '正斜杠'],
    ['ct_user_safe\\..\\escape', '反斜杠'],
    ['ct_user_safe\0escape', 'NUL'],
    ['ct_user_safe\nescape', '控制字符'],
    ['ct_user_has.dot', '点号'],
    ['ct_user_has space', '空白'],
    ['ct_user_', '空后缀'],
    [`ct_user_${'a'.repeat(81)}`, '超长 ct_user 后缀'],
    ['1'.repeat(89), '超长数字 ID'],
  ])('拒绝不安全 userId：%s（%s）', async (userId) => {
    const status = { is_read: true };

    await expect(repository.updateUserReadingStatus(userId, '2026-07-15', status)).rejects.toMatchObject({
      code: 'INVALID_READING_STATUS_USER_ID',
      statusCode: 400,
    });
    await expect(repository.getUserReadingStatus(userId, '2026-07-15')).rejects.toMatchObject({
      code: 'INVALID_READING_STATUS_USER_ID',
      statusCode: 400,
    });
    expect(await fs.readdir(dataDir)).toEqual([]);
  });

  test.each([
    '../2026-07-15',
    '2026/07/15',
    '2026-02-30',
    '2026-07-15.json',
    '2026-07-15\0escape',
    '2026-07-15 08:00:00',
    '2026-07-15T25:00:00Z',
    'x'.repeat(300),
  ])('拒绝不安全或无效 date：%s', async (date) => {
    await expect(repository.updateUserReadingStatus(UUID_USER_ID, date, { is_read: true }))
      .rejects.toMatchObject({ code: 'INVALID_READING_STATUS_DATE', statusCode: 400 });
    await expect(repository.getUserReadingStatus(UUID_USER_ID, date))
      .rejects.toMatchObject({ code: 'INVALID_READING_STATUS_DATE', statusCode: 400 });
    expect(await fs.readdir(dataDir)).toEqual([]);
  });

  test('非字符串 date 失败关闭，合法闰日可读写', async () => {
    await expect(repository.updateUserReadingStatus(UUID_USER_ID, new Date(), { is_read: true }))
      .rejects.toMatchObject({ code: 'INVALID_READING_STATUS_DATE', statusCode: 400 });

    const status = { is_read: true, completed: true };
    await repository.updateUserReadingStatus(UUID_USER_ID, '2028-02-29', status);
    await expect(repository.getUserReadingStatus(UUID_USER_ID, '2028-02-29')).resolves.toEqual(status);
  });

  test('get 仅在 ENOENT 时返回 null，损坏 JSON 显式上抛', async () => {
    await expect(repository.getUserReadingStatus(UUID_USER_ID, '2026-07-15')).resolves.toBeNull();
    await writeRawStatus(UUID_USER_ID, '2026-07-15', '{ damaged json');

    await expect(repository.getUserReadingStatus(UUID_USER_ID, '2026-07-15'))
      .rejects.toBeInstanceOf(SyntaxError);
  });

  test('update 拒绝非对象、循环引用和非 JSON 值；get 拒绝合法 JSON 中的错误顶层 shape', async () => {
    const circular = { is_read: true };
    circular.self = circular;
    for (const status of [null, [], 'read', circular, { value: 1n }, { value: Infinity }]) {
      await expect(repository.updateUserReadingStatus(UUID_USER_ID, '2026-07-15', status))
        .rejects.toMatchObject({ code: 'INVALID_READING_STATUS_PAYLOAD', statusCode: 400 });
    }

    for (const raw of ['null', '[]', 'true', '"text"']) {
      await writeRawStatus(UUID_USER_ID, '2026-07-15', raw);
      await expect(repository.getUserReadingStatus(UUID_USER_ID, '2026-07-15'))
        .rejects.toMatchObject({ code: 'READING_STATUS_SOURCE_INVALID', statusCode: 500 });
    }
  });

  test('get/update 拒绝 DATA_DIR 内指向外部 JSON 的合法名 symlink', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-status-read-outside-'));
    const outsideTarget = path.join(outsideDir, 'outside.json');
    const outsideStatus = { is_read: true, protected: true };
    await fs.writeFile(outsideTarget, JSON.stringify(outsideStatus), 'utf8');
    const symlinkPath = statusFilePath(UUID_USER_ID, '2026-07-15');
    await fs.symlink(outsideTarget, symlinkPath);

    await expect(repository.getUserReadingStatus(UUID_USER_ID, '2026-07-15'))
      .rejects.toMatchObject({ code: 'READING_STATUS_SOURCE_UNSAFE', statusCode: 500 });
    await expect(repository.updateUserReadingStatus(UUID_USER_ID, '2026-07-15', { is_read: false }))
      .rejects.toMatchObject({ code: 'READING_STATUS_SOURCE_UNSAFE', statusCode: 500 });
    expect(JSON.parse(await fs.readFile(outsideTarget, 'utf8'))).toEqual(outsideStatus);

    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  test('get 的 EACCES 等读取错误上抛，不伪装成文件不存在', async () => {
    const targetPath = statusFilePath(UUID_USER_ID, '2026-07-15');
    await writeRawStatus(UUID_USER_ID, '2026-07-15', JSON.stringify({ is_read: true }));
    const originalOpen = fs.open.bind(fs);
    const openSpy = jest.spyOn(fs, 'open').mockImplementation(async (filePath, ...args) => {
      if (path.resolve(filePath) === targetPath) {
        const error = new Error('injected permission failure');
        error.code = 'EACCES';
        throw error;
      }
      return await originalOpen(filePath, ...args);
    });

    try {
      await expect(repository.getUserReadingStatus(UUID_USER_ID, '2026-07-15'))
        .rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      openSpy.mockRestore();
    }
  });

  test('update 的 EIO 写失败上抛且不返回假成功或残留目标文件', async () => {
    const targetPath = statusFilePath(UUID_USER_ID, '2026-07-15');
    const originalRename = fs.rename.bind(fs);
    const renameSpy = jest.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (path.resolve(destination) === targetPath) {
        const error = new Error('injected status write failure');
        error.code = 'EIO';
        throw error;
      }
      return await originalRename(source, destination);
    });

    try {
      await expect(repository.updateUserReadingStatus(
        UUID_USER_ID,
        '2026-07-15',
        { is_read: true },
      )).rejects.toMatchObject({ code: 'EIO' });
    } finally {
      renameSpy.mockRestore();
    }
    await expect(fs.access(targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('cleanup 只删除旧的严格普通文件，保留最近日期/未来日期且不跟随 symlink', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-status-outside-'));
    const outsideTarget = path.join(outsideDir, 'outside.json');
    await fs.writeFile(outsideTarget, JSON.stringify({ protected: true }), 'utf8');
    const files = [
      ['123', '2026-07-12'],
      [UUID_USER_ID, '2026-07-13'],
      [UUID_USER_ID, '2026-07-14'],
      [UUID_USER_ID, '2026-07-15'],
      [UUID_USER_ID, '2026-07-16'],
    ];
    for (const [userId, date] of files) {
      await writeRawStatus(userId, date, JSON.stringify({ date }));
    }
    await writeRawStatus('user.has.dot', '2026-07-01', '{}');
    await fs.writeFile(path.join(dataDir, 'reading-status_ct_user_bad_2026-99-99.json'), '{}');
    await fs.mkdir(statusFilePath('ct_user_directory', '2026-07-01'));
    const symlinkPath = statusFilePath('ct_user_symlink', '2026-07-01');
    await fs.symlink(outsideTarget, symlinkPath);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    let result;
    try {
      result = await repository.cleanupOldReadingStatus({
        dataDir,
        businessDate: '2026-07-15',
      });
    } finally {
      logSpy.mockRestore();
    }

    expect(result).toEqual({
      scanned: 9,
      eligible: 7,
      retained: 3,
      deleted: 2,
      skippedInvalid: 2,
      skippedSymlink: 1,
      skippedNonFile: 1,
      disappeared: 0,
    });
    await expect(fs.access(statusFilePath('123', '2026-07-12'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(statusFilePath(UUID_USER_ID, '2026-07-13'))).rejects.toMatchObject({ code: 'ENOENT' });
    for (const date of ['2026-07-14', '2026-07-15', '2026-07-16']) {
      await expect(fs.access(statusFilePath(UUID_USER_ID, date))).resolves.toBeUndefined();
    }
    await expect(fs.lstat(symlinkPath)).resolves.toMatchObject({});
    expect(JSON.parse(await fs.readFile(outsideTarget, 'utf8'))).toEqual({ protected: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  test('cleanup 的 unlink EIO 上抛，不吞掉清理失败', async () => {
    const targetPath = statusFilePath(UUID_USER_ID, '2026-07-01');
    await writeRawStatus(UUID_USER_ID, '2026-07-01', '{}');
    const originalUnlink = fs.unlink.bind(fs);
    const unlinkSpy = jest.spyOn(fs, 'unlink').mockImplementation(async (filePath, ...args) => {
      if (path.resolve(filePath) === targetPath) {
        const error = new Error('injected cleanup failure');
        error.code = 'EIO';
        throw error;
      }
      return await originalUnlink(filePath, ...args);
    });

    try {
      await expect(repository.cleanupOldReadingStatus({
        dataDir,
        businessDate: '2026-07-15',
      })).rejects.toMatchObject({ code: 'EIO' });
    } finally {
      unlinkSpy.mockRestore();
    }
    await expect(fs.access(targetPath)).resolves.toBeUndefined();
  });
});
