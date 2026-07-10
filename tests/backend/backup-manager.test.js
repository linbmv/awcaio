import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

async function loadBackupManager(dataDir) {
  process.env.ABREAD_DATA_DIR = dataDir;
  return import(`../../backend/backup-manager.js?test=${Date.now()}-${Math.random()}`);
}

async function loadDataStore(dataDir) {
  process.env.ABREAD_DATA_DIR = dataDir;
  process.env.DATA_DIR = dataDir;
  return import(`../../backend/data-store.js?test=${Date.now()}-${Math.random()}`);
}

async function makeTempDataDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-'));
}

describe('backup-manager', () => {
  let dataDir;
  let consoleSpies;

  beforeEach(async () => {
    dataDir = await makeTempDataDir();
    consoleSpies = ['log', 'warn', 'error'].map(method => jest.spyOn(console, method).mockImplementation(() => {}));
  });

  afterEach(async () => {
    delete process.env.ABREAD_DATA_DIR;
    delete process.env.DATA_DIR;
    for (const spy of consoleSpies) spy.mockRestore();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('备份 runtime.db 前会 checkpoint WAL，备份文件包含已提交数据', async () => {
    const { performBackup } = await loadBackupManager(dataDir);
    const dbPath = path.join(dataDir, 'runtime.db');
    const runtimeDb = new DatabaseSync(dbPath);
    runtimeDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE probe(id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO probe(name) VALUES ('wal-row');
    `);

    const result = await performBackup();
    runtimeDb.close();

    expect(result.success).toBe(true);
    const backupDb = new DatabaseSync(path.join(result.path, 'runtime.db'));
    const row = backupDb.prepare('SELECT name FROM probe WHERE id = 1').get();
    backupDb.close();
    expect(row.name).toBe('wal-row');
  });

  it('备份 runtime.db 使用 VACUUM INTO 产出单文件快照，不再拷贝 -wal/-shm', async () => {
    const { performBackup } = await loadBackupManager(dataDir);
    const dbPath = path.join(dataDir, 'runtime.db');
    const runtimeDb = new DatabaseSync(dbPath);
    runtimeDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE probe(id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO probe(name) VALUES ('vacuum-row');
    `);

    const result = await performBackup();
    runtimeDb.close();

    expect(result.success).toBe(true);
    // 备份目录内只应有单文件 runtime.db 快照，-wal/-shm 不再单独拷贝
    await expect(fs.access(path.join(result.path, 'runtime.db'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(result.path, 'runtime.db-wal'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(result.path, 'runtime.db-shm'))).rejects.toMatchObject({ code: 'ENOENT' });
    const backupDb = new DatabaseSync(path.join(result.path, 'runtime.db'));
    const row = backupDb.prepare('SELECT name FROM probe WHERE id = 1').get();
    backupDb.close();
    expect(row.name).toBe('vacuum-row');
  });

  it('恢复 runtime.db 时会清理备份中不存在的旧 WAL/SHM 文件', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const backupDir = path.join(dataDir, 'backups', '2026-05-14', '01-02-03');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'runtime.db'), 'backup-db');
    await fs.writeFile(path.join(dataDir, 'runtime.db-wal'), 'stale-wal');
    await fs.writeFile(path.join(dataDir, 'runtime.db-shm'), 'stale-shm');

    const result = await restoreBackup('2026-05-14/01-02-03');

    expect(result).toEqual({ success: true, count: 1 });
    await expect(fs.readFile(path.join(dataDir, 'runtime.db'), 'utf8')).resolves.toBe('backup-db');
    await expect(fs.access(path.join(dataDir, 'runtime.db-wal'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(dataDir, 'runtime.db-shm'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('恢复时只接受白名单中的备份文件', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const backupDir = path.join(dataDir, 'backups', '2026-05-14', '01-02-03');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'local-data.json'), '{"ok":true}');
    await fs.writeFile(path.join(backupDir, 'evil.js'), 'not allowed');

    const result = await restoreBackup('2026-05-14/01-02-03');

    expect(result).toEqual({ success: true, count: 1 });
    await expect(fs.readFile(path.join(dataDir, 'local-data.json'), 'utf8')).resolves.toBe('{"ok":true}');
    await expect(fs.access(path.join(dataDir, 'evil.js'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('恢复时接受年份化读经计划和圣徒日历文件', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const backupDir = path.join(dataDir, 'backups', 'critical-content', 'daily', '2026-05-14', '01-02-03');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'reading-plans-2025.json'), '[{"id":"1-1","content":"plan"}]');
    await fs.writeFile(path.join(backupDir, 'saint-calendar-2025.json'), '[{"id":"2025-01-01","content":"saint"}]');

    const result = await restoreBackup('critical-content/daily/2026-05-14/01-02-03');

    expect(result).toEqual({ success: true, count: 2 });
    await expect(fs.readFile(path.join(dataDir, 'reading-plans-2025.json'), 'utf8')).resolves.toContain('plan');
    await expect(fs.readFile(path.join(dataDir, 'saint-calendar-2025.json'), 'utf8')).resolves.toContain('saint');
  });

  it('日终备份会同时生成 critical-content 与 volatile-state 快照', async () => {
    const { performBackup } = await loadBackupManager(dataDir);
    await fs.writeFile(path.join(dataDir, 'local-data.json'), '{"users":[],"config":{}}');
    await fs.writeFile(path.join(dataDir, 'checkin-records.json'), '[]');
    await fs.writeFile(path.join(dataDir, 'reading-plans.json'), '[{"id":"1-1","content":"plan"}]');

    const result = await performBackup();

    expect(result.success).toBe(true);
    await expect(fs.access(path.join(result.layered.critical.path, 'reading-plans.json'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(result.layered.volatile.path, 'checkin-records.json'))).resolves.toBeUndefined();
    await expect(fs.readFile(path.join(result.layered.volatile.path, 'manifest.json'), 'utf8'))
      .resolves.toContain('"profile": "volatile-state"');
  });

  it('写 protected JSON 前会生成 prewrite 快照', async () => {
    const { writeJSON } = await loadDataStore(dataDir);
    const filePath = path.join(dataDir, 'local-data.json');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(filePath, '{"users":[{"id":1}],"config":{"resetHour":4}}');

    await writeJSON(filePath, { users: [{ id: 2 }], config: { resetHour: 5 } }, { useCache: false });

    const prewriteRoot = path.join(dataDir, 'backups', 'critical-content', 'prewrite');
    const dates = await fs.readdir(prewriteRoot);
    const times = await fs.readdir(path.join(prewriteRoot, dates[0]));
    await expect(fs.readFile(path.join(prewriteRoot, dates[0], times[0], 'local-data.json'), 'utf8'))
      .resolves.toContain('"id":1');
  });

  it('critical-content 校验失败时不覆盖原文件', async () => {
    const { writeJSON } = await loadDataStore(dataDir);
    const filePath = path.join(dataDir, 'reading-plans.json');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(filePath, '[{"id":"1-1","content":"plan"}]');

    await expect(writeJSON(filePath, [{ id: 'bad-date', content: 'x' }], { useCache: false }))
      .rejects.toThrow('protected_data_invalid_date:reading-plans.json');
    await expect(fs.readFile(filePath, 'utf8')).resolves.toContain('1-1');
  });

  it('清理 volatile-state 日终快照只保留最近 3 天', async () => {
    const { cleanupOldBackups } = await loadBackupManager(dataDir);
    const oldDir = path.join(dataDir, 'backups', 'volatile-state', 'daily', '2026-05-20');
    const freshDir = path.join(dataDir, 'backups', 'volatile-state', 'daily', '2999-01-01');
    await fs.mkdir(path.join(oldDir, '01-00-00'), { recursive: true });
    await fs.mkdir(path.join(freshDir, '01-00-00'), { recursive: true });

    await cleanupOldBackups(30);

    await expect(fs.access(oldDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(freshDir)).resolves.toBeUndefined();
  });
});
