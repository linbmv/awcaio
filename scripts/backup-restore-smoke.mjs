import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-backup-restore-smoke-'))
process.env.DATA_DIR = dataDir
process.env.ABREAD_DATA_DIR = dataDir
process.env.AWCAIO_RUNTIME_DB = path.join(dataDir, 'runtime.db')
process.env.BACKUP_OFFSITE_ENABLED = 'false'

try {
  const original = '{"users":[{"id":"smoke-user"}],"config":{"resetHour":4}}'
  await fs.writeFile(path.join(dataDir, 'local-data.json'), original)
  const db = new DatabaseSync(path.join(dataDir, 'runtime.db'))
  db.exec("CREATE TABLE smoke(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO smoke(value) VALUES ('backup-value');")
  db.close()

  const manager = await import(`../backend/backup-manager.js?smoke=${Date.now()}`)
  const backup = await manager.performBackup()
  if (!backup.success) throw new Error(backup.error || 'backup smoke failed')
  await fs.writeFile(path.join(dataDir, 'local-data.json'), '{"mutated":true}')
  const relativeBackupPath = path.relative(path.join(dataDir, 'backups'), backup.path)
  const restored = await manager.restoreBackup(relativeBackupPath)
  if (!restored.success) throw new Error(restored.error || 'restore smoke failed')
  if (await fs.readFile(path.join(dataDir, 'local-data.json'), 'utf8') !== original) throw new Error('restored JSON mismatch')
  const restoredDb = new DatabaseSync(path.join(dataDir, 'runtime.db'), { readOnly: true })
  try {
    if (restoredDb.prepare('SELECT value FROM smoke WHERE id = 1').get()?.value !== 'backup-value') {
      throw new Error('restored SQLite mismatch')
    }
    if (Object.values(restoredDb.prepare('PRAGMA quick_check').get())[0] !== 'ok') throw new Error('restored SQLite quick_check failed')
  } finally {
    restoredDb.close()
  }
  console.log('backup restore smoke passed')
} finally {
  await fs.rm(dataDir, { recursive: true, force: true })
}
