import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  createEncryptedOffsiteBackup,
  parseEncryptionKey,
  verifyEncryptedOffsiteBackup,
} from '../../backend/offsite-backup.js'

describe('encrypted offsite backup and restore drill', () => {
  let root
  let dataDir
  let snapshotDir
  let offsiteDir
  let key

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-offsite-test-'))
    dataDir = path.join(root, 'data')
    snapshotDir = path.join(dataDir, 'backups', '2026-07-16', '01-00-00')
    offsiteDir = path.join(root, 'remote-mount')
    key = randomBytes(32)
    await fs.mkdir(snapshotDir, { recursive: true })
    await fs.writeFile(path.join(snapshotDir, 'local-data.json'), '{"users":[],"config":{}}')
    const db = new DatabaseSync(path.join(snapshotDir, 'runtime.db'))
    db.exec('CREATE TABLE probe(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO probe(value) VALUES (\'ok\');')
    db.close()
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  test('creates an encrypted bundle and completes an isolated restore drill', async () => {
    const created = await createEncryptedOffsiteBackup({ snapshotDir, offsiteDir, dataDir, key })
    const entries = await fs.readdir(created.path)

    expect(entries.sort()).toEqual(['manifest.enc', 'objects'])
    await expect(fs.access(path.join(created.path, 'local-data.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(verifyEncryptedOffsiteBackup({ bundleDir: created.path, key }))
      .resolves.toEqual(expect.objectContaining({ success: true, fileCount: 2 }))
  })

  test('authenticated encryption rejects tampered objects', async () => {
    const created = await createEncryptedOffsiteBackup({ snapshotDir, offsiteDir, dataDir, key })
    const objectPath = path.join(created.path, 'objects', '000001.enc')
    const content = await fs.readFile(objectPath)
    content[Math.floor(content.length / 2)] ^= 0xff
    await fs.writeFile(objectPath, content)

    await expect(verifyEncryptedOffsiteBackup({ bundleDir: created.path, key })).rejects.toThrow()
  })

  test('rejects an offsite target contained inside DATA_DIR', async () => {
    await expect(createEncryptedOffsiteBackup({
      snapshotDir,
      offsiteDir: path.join(dataDir, 'remote'),
      dataDir,
      key,
    })).rejects.toThrow('DATA_DIR 之外')
  })

  test('requires an exact 32-byte key', () => {
    expect(parseEncryptionKey(Buffer.alloc(32, 1).toString('hex'))).toHaveLength(32)
    expect(() => parseEncryptionKey('short')).toThrow('32 字节密钥')
  })
})
