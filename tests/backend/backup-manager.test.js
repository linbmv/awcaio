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
  let externalDirs;

  beforeEach(async () => {
    dataDir = await makeTempDataDir();
    externalDirs = [];
    consoleSpies = ['log', 'warn', 'error'].map(method => jest.spyOn(console, method).mockImplementation(() => {}));
  });

  afterEach(async () => {
    delete process.env.ABREAD_DATA_DIR;
    delete process.env.DATA_DIR;
    delete process.env.BACKUP_OFFSITE_ENABLED;
    delete process.env.BACKUP_OFFSITE_DIR;
    delete process.env.BACKUP_ENCRYPTION_KEY;
    delete process.env.BACKUP_OFFSITE_KEEP;
    for (const spy of consoleSpies) spy.mockRestore();
    await fs.rm(dataDir, { recursive: true, force: true });
    await Promise.all(externalDirs.map(dir => fs.rm(dir, { recursive: true, force: true })));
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
    await fs.writeFile(path.join(backupDir, 'devotional-settings.json'), JSON.stringify({
      version: 1,
      activeBookKey: 'kuangye',
    }));
    await fs.writeFile(path.join(backupDir, 'evil.js'), 'not allowed');

    const result = await restoreBackup('2026-05-14/01-02-03');

    expect(result).toEqual({ success: true, count: 2 });
    await expect(fs.readFile(path.join(dataDir, 'local-data.json'), 'utf8')).resolves.toBe('{"ok":true}');
    expect(JSON.parse(await fs.readFile(path.join(dataDir, 'devotional-settings.json'), 'utf8')))
      .toEqual({ version: 1, activeBookKey: 'kuangye' });
    await expect(fs.access(path.join(dataDir, 'evil.js'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('恢复时接受闰年覆盖、年份化读经计划和圣徒日历文件', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const backupDir = path.join(dataDir, 'backups', 'critical-content', 'daily', '2026-05-14', '01-02-03');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'reading-plans-leap.json'), '[{"id":"2-29","content":"leap"}]');
    await fs.writeFile(path.join(backupDir, 'reading-plans-2025.json'), '[{"id":"1-1","content":"plan"}]');
    await fs.writeFile(path.join(backupDir, 'saint-calendar-2025.json'), '[{"id":"2025-01-01","content":"saint"}]');

    const result = await restoreBackup('critical-content/daily/2026-05-14/01-02-03');

    expect(result).toEqual({ success: true, count: 3 });
    await expect(fs.readFile(path.join(dataDir, 'reading-plans-leap.json'), 'utf8')).resolves.toContain('leap');
    await expect(fs.readFile(path.join(dataDir, 'reading-plans-2025.json'), 'utf8')).resolves.toContain('plan');
    await expect(fs.readFile(path.join(dataDir, 'saint-calendar-2025.json'), 'utf8')).resolves.toContain('saint');
  });

  it('日终备份会同时生成 critical-content 与 volatile-state 快照', async () => {
    const { performBackup } = await loadBackupManager(dataDir);
    await fs.writeFile(path.join(dataDir, 'local-data.json'), '{"users":[],"config":{}}');
    await fs.writeFile(path.join(dataDir, 'checkin-records.json'), '[]');
    await fs.writeFile(path.join(dataDir, 'reading-plans.json'), '[{"id":"1-1","content":"plan"}]');
    await fs.writeFile(path.join(dataDir, 'reading-plans-leap.json'), '[{"id":"2-29","content":"leap"}]');
    await fs.writeFile(path.join(dataDir, 'devotional-settings.json'), JSON.stringify({
      version: 1,
      activeBookKey: 'kuangye',
    }));

    const result = await performBackup();

    expect(result.success).toBe(true);
    await expect(fs.access(path.join(result.layered.critical.path, 'reading-plans.json'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(result.layered.critical.path, 'reading-plans-leap.json'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(result.layered.critical.path, 'devotional-settings.json'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(result.layered.volatile.path, 'checkin-records.json'))).resolves.toBeUndefined();
    await expect(fs.readFile(path.join(result.layered.volatile.path, 'manifest.json'), 'utf8'))
      .resolves.toContain('"profile": "volatile-state"');
  });

  it('显式启用异地备份时会加密发布并自动完成隔离恢复演练', async () => {
    const offsiteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-offsite-target-'));
    externalDirs.push(offsiteDir);
    process.env.BACKUP_OFFSITE_ENABLED = 'true';
    process.env.BACKUP_OFFSITE_DIR = offsiteDir;
    process.env.BACKUP_ENCRYPTION_KEY = '11'.repeat(32);
    const { performBackup } = await loadBackupManager(dataDir);
    await fs.writeFile(path.join(dataDir, 'local-data.json'), '{"users":[],"config":{}}');

    const result = await performBackup();

    expect(result.success).toBe(true);
    expect(result.offsite).toEqual(expect.objectContaining({
      fileCount: 1,
      drill: expect.objectContaining({ success: true, fileCount: 1 }),
    }));
    expect(await fs.readdir(result.offsite.path)).toEqual(expect.arrayContaining(['manifest.enc', 'objects']));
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

  it('prewrite 拒绝 reading-status 源 symlink，且不会泄露或改写外部内容', async () => {
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-external-'));
    externalDirs.push(externalDir);
    const externalFile = path.join(externalDir, 'outside-reading-status.json');
    const secret = '{"secret":"outside-data-dir"}';
    await fs.writeFile(externalFile, secret);

    const filePath = path.join(dataDir, 'reading-status_ct_user_safe_2026-05-14.json');
    await fs.symlink(externalFile, filePath);
    const { writeJSON } = await loadDataStore(dataDir);

    await expect(writeJSON(filePath, { status: 'read' }, { useCache: false }))
      .rejects.toThrow('unsafe_backup_source');
    await expect(fs.readFile(externalFile, 'utf8')).resolves.toBe(secret);
    expect((await fs.lstat(filePath)).isSymbolicLink()).toBe(true);
    await expect(fs.access(path.join(dataDir, 'backups', 'volatile-state', 'prewrite')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('定时 volatile 备份遇到 reading-status 源 symlink 会失败关闭', async () => {
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-external-'));
    externalDirs.push(externalDir);
    const externalFile = path.join(externalDir, 'outside-reading-status.json');
    await fs.writeFile(externalFile, '{"secret":"do-not-copy"}');
    await fs.symlink(
      externalFile,
      path.join(dataDir, 'reading-status_ct_user_safe_2026-05-14.json'),
    );
    const { performVolatileBackup } = await loadBackupManager(dataDir);

    await expect(performVolatileBackup('hourly')).rejects.toThrow('unsafe_backup_source');
  });

  it('runtime.db 为 symlink 时不会交给 SQLite 打开或进入备份', async () => {
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-external-'));
    externalDirs.push(externalDir);
    const externalDb = path.join(externalDir, 'outside.db');
    const db = new DatabaseSync(externalDb);
    db.exec('CREATE TABLE secret(value TEXT); INSERT INTO secret VALUES (\'outside-db\');');
    db.close();
    await fs.symlink(externalDb, path.join(dataDir, 'runtime.db'));
    const { performBackup } = await loadBackupManager(dataDir);

    const result = await performBackup();

    expect(result).toEqual(expect.objectContaining({ success: false }));
    expect(result.error).toContain('unsafe_backup_source');
    const checkDb = new DatabaseSync(externalDb);
    expect(checkDb.prepare('SELECT value FROM secret').get().value).toBe('outside-db');
    checkDb.close();
  });

  it('恢复拒绝指向外部文件的白名单源 symlink', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const backupDir = path.join(dataDir, 'backups', '2026-05-14', '01-02-03');
    await fs.mkdir(backupDir, { recursive: true });
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-external-'));
    externalDirs.push(externalDir);
    const externalFile = path.join(externalDir, 'outside-local-data.json');
    await fs.writeFile(externalFile, '{"secret":"outside-backup"}');
    await fs.symlink(externalFile, path.join(backupDir, 'local-data.json'));
    await fs.writeFile(path.join(dataDir, 'local-data.json'), '{"keep":"current"}');

    const result = await restoreBackup('2026-05-14/01-02-03');

    expect(result).toEqual(expect.objectContaining({ success: false }));
    expect(result.error).toContain('备份源不是普通文件');
    await expect(fs.readFile(path.join(dataDir, 'local-data.json'), 'utf8'))
      .resolves.toBe('{"keep":"current"}');
  });

  it('恢复拒绝真实路径逃出 BACKUP_DIR 的备份目录 symlink', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-external-'));
    externalDirs.push(externalDir);
    await fs.mkdir(path.join(externalDir, '01-02-03'), { recursive: true });
    await fs.writeFile(path.join(externalDir, '01-02-03', 'local-data.json'), '{"outside":true}');
    await fs.symlink(externalDir, path.join(dataDir, 'backups', '2026-05-15'));

    const result = await restoreBackup('2026-05-15/01-02-03');

    expect(result).toEqual(expect.objectContaining({ success: false }));
    expect(result.error).toContain('备份目录不在允许的备份根目录内');
    await expect(fs.access(path.join(dataDir, 'local-data.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('恢复会原子替换目标 symlink 本身，不改写其外部目标', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const backupDir = path.join(dataDir, 'backups', '2026-05-16', '01-02-03');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'local-data.json'), '{"from":"backup"}');

    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-external-'));
    externalDirs.push(externalDir);
    const externalFile = path.join(externalDir, 'outside-target.json');
    await fs.writeFile(externalFile, '{"keep":"outside"}');
    const targetPath = path.join(dataDir, 'local-data.json');
    await fs.symlink(externalFile, targetPath);

    const result = await restoreBackup('2026-05-16/01-02-03');

    expect(result).toEqual({ success: true, count: 1 });
    expect((await fs.lstat(targetPath)).isFile()).toBe(true);
    await expect(fs.readFile(targetPath, 'utf8')).resolves.toBe('{"from":"backup"}');
    await expect(fs.readFile(externalFile, 'utf8')).resolves.toBe('{"keep":"outside"}');
    const tempEntries = (await fs.readdir(dataDir)).filter(name => name.includes('.tmp'));
    expect(tempEntries).toEqual([]);
  });

  it('恢复目标无法原子替换时会删除同目录临时文件', async () => {
    const { restoreBackup } = await loadBackupManager(dataDir);
    const backupDir = path.join(dataDir, 'backups', '2026-05-17', '01-02-03');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'local-data.json'), '{"from":"backup"}');
    const targetPath = path.join(dataDir, 'local-data.json');
    await fs.mkdir(targetPath);

    const result = await restoreBackup('2026-05-17/01-02-03');

    expect(result).toEqual(expect.objectContaining({ success: false }));
    expect((await fs.lstat(targetPath)).isDirectory()).toBe(true);
    const tempEntries = (await fs.readdir(dataDir)).filter(name => name.includes('.tmp'));
    expect(tempEntries).toEqual([]);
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

  it('拒绝损坏的属灵书籍当前设置，避免备份或写入无效活动源', async () => {
    const { writeJSON } = await loadDataStore(dataDir);
    const filePath = path.join(dataDir, 'devotional-settings.json');
    await fs.writeFile(filePath, JSON.stringify({ version: 1, activeBookKey: 'kuangye' }));

    await expect(writeJSON(filePath, { version: 0, activeBookKey: '../unsafe' }, { useCache: false }))
      .rejects.toThrow('protected_data_invalid_devotional_settings');
    await expect(fs.readFile(filePath, 'utf8')).resolves.toContain('"activeBookKey":"kuangye"');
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
