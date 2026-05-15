import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

async function loadBackupManager(dataDir) {
  process.env.ABREAD_DATA_DIR = dataDir;
  return import(`../../backend/backup-manager.js?test=${Date.now()}-${Math.random()}`);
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
});
