import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { DatabaseSync } from 'node:sqlite'
import { isRestorableDataFile } from './backup-protection.js'

const MAGIC = Buffer.from('AWCAIOB1')
const IV_LENGTH = 12
const TAG_LENGTH = 16
const HEADER_LENGTH = MAGIC.length + IV_LENGTH

function parseEncryptionKey(value = process.env.BACKUP_ENCRYPTION_KEY || '') {
  const normalized = String(value).trim()
  let key
  if (/^[a-f0-9]{64}$/i.test(normalized)) {
    key = Buffer.from(normalized, 'hex')
  } else if (/^[A-Za-z0-9+/]{43}=$/.test(normalized) || /^[A-Za-z0-9+/]{44}$/.test(normalized)) {
    key = Buffer.from(normalized, 'base64')
  }
  if (!key || key.length !== 32) {
    throw new Error('BACKUP_ENCRYPTION_KEY 必须是 32 字节密钥（64 位十六进制或标准 Base64）')
  }
  return key
}

function isContained(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

async function assertOffsiteRoot(offsiteDir, dataDir) {
  await fs.mkdir(offsiteDir, { recursive: true, mode: 0o700 })
  const [realOffsite, realData] = await Promise.all([
    fs.realpath(offsiteDir),
    fs.realpath(dataDir),
  ])
  if (isContained(realData, realOffsite)) {
    throw new Error('BACKUP_OFFSITE_DIR 必须位于 DATA_DIR 之外')
  }
  const stat = await fs.lstat(realOffsite)
  if (!stat.isDirectory()) throw new Error('BACKUP_OFFSITE_DIR 不是目录')
  return realOffsite
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  await pipeline(fsSync.createReadStream(filePath), hash)
  return hash.digest('hex')
}

async function encryptReadable(input, targetPath, key) {
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const output = fsSync.createWriteStream(targetPath, { flags: 'wx', mode: 0o600 })
  output.write(Buffer.concat([MAGIC, iv]))
  try {
    await pipeline(input, cipher, output)
    await fs.appendFile(targetPath, cipher.getAuthTag())
    await fs.chmod(targetPath, 0o600)
  } catch (error) {
    await fs.rm(targetPath, { force: true }).catch(() => {})
    throw error
  }
}

async function encryptFile(sourcePath, targetPath, key) {
  await encryptReadable(fsSync.createReadStream(sourcePath), targetPath, key)
}

async function decryptFile(sourcePath, targetPath, key) {
  const stat = await fs.lstat(sourcePath)
  if (!stat.isFile() || stat.size <= HEADER_LENGTH + TAG_LENGTH) {
    throw new Error(`无效的加密备份对象: ${path.basename(sourcePath)}`)
  }
  const handle = await fs.open(sourcePath, 'r')
  const header = Buffer.alloc(HEADER_LENGTH)
  const tag = Buffer.alloc(TAG_LENGTH)
  try {
    await handle.read(header, 0, header.length, 0)
    await handle.read(tag, 0, tag.length, stat.size - TAG_LENGTH)
  } finally {
    await handle.close()
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error(`加密备份对象 magic 不匹配: ${path.basename(sourcePath)}`)
  }
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length))
  decipher.setAuthTag(tag)
  await pipeline(
    fsSync.createReadStream(sourcePath, { start: HEADER_LENGTH, end: stat.size - TAG_LENGTH - 1 }),
    decipher,
    fsSync.createWriteStream(targetPath, { flags: 'wx', mode: 0o600 }),
  )
}

async function listSnapshotFiles(snapshotDir) {
  const names = (await fs.readdir(snapshotDir)).sort()
  const files = []
  for (const name of names) {
    if (!isRestorableDataFile(name)) continue
    if (path.basename(name) !== name) throw new Error(`非法快照文件名: ${name}`)
    const filePath = path.join(snapshotDir, name)
    const stat = await fs.lstat(filePath)
    if (!stat.isFile()) throw new Error(`异地备份源不是普通文件: ${name}`)
    files.push({ name, filePath, size: stat.size, sha256: await sha256File(filePath) })
  }
  if (files.length === 0) throw new Error('快照中没有可异地备份的文件')
  return files
}

async function cleanupOffsiteBundles(offsiteDir, keep = 14) {
  const limit = Math.min(365, Math.max(1, Math.floor(Number(keep) || 14)))
  const names = (await fs.readdir(offsiteDir))
    .filter(name => /^awcaio-\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(name))
    .sort()
    .reverse()
  for (const name of names.slice(limit)) {
    await fs.rm(path.join(offsiteDir, name), { recursive: true, force: true })
  }
}

async function createEncryptedOffsiteBackup({ snapshotDir, offsiteDir, dataDir, key, now = new Date(), keep } = {}) {
  const encryptionKey = key || parseEncryptionKey()
  const sourceRoot = await fs.realpath(snapshotDir)
  const realOffsite = await assertOffsiteRoot(path.resolve(offsiteDir), path.resolve(dataDir))
  const sourceStat = await fs.lstat(sourceRoot)
  if (!sourceStat.isDirectory()) throw new Error('本地备份快照不是目录')

  const files = await listSnapshotFiles(sourceRoot)
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const bundleName = `awcaio-${stamp}-${randomUUID().slice(0, 8)}`
  const tempDir = path.join(realOffsite, `.${bundleName}.tmp`)
  const finalDir = path.join(realOffsite, bundleName)
  await fs.mkdir(path.join(tempDir, 'objects'), { recursive: true, mode: 0o700 })

  try {
    const manifestFiles = []
    for (const [index, file] of files.entries()) {
      const object = `${String(index + 1).padStart(6, '0')}.enc`
      await encryptFile(file.filePath, path.join(tempDir, 'objects', object), encryptionKey)
      manifestFiles.push({ name: file.name, object, size: file.size, sha256: file.sha256 })
    }
    const manifest = {
      version: 1,
      algorithm: 'aes-256-gcm',
      createdAt: now.toISOString(),
      files: manifestFiles,
    }
    await encryptReadable(
      Readable.from(Buffer.from(JSON.stringify(manifest), 'utf8')),
      path.join(tempDir, 'manifest.enc'),
      encryptionKey,
    )
    await fs.rename(tempDir, finalDir)
    await cleanupOffsiteBundles(realOffsite, keep ?? process.env.BACKUP_OFFSITE_KEEP)
    return { bundleName, path: finalDir, fileCount: files.length }
  } catch (error) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

function validateManifest(manifest) {
  if (manifest?.version !== 1 || manifest?.algorithm !== 'aes-256-gcm' || !Array.isArray(manifest.files)) {
    throw new Error('异地备份 manifest 格式无效')
  }
  const names = new Set()
  for (const file of manifest.files) {
    if (!file || path.basename(file.name || '') !== file.name || !isRestorableDataFile(file.name)) {
      throw new Error('异地备份 manifest 包含非法文件名')
    }
    if (names.has(file.name)) throw new Error('异地备份 manifest 包含重复文件')
    names.add(file.name)
    if (!/^\d{6}\.enc$/.test(file.object || '') || !/^[a-f0-9]{64}$/.test(file.sha256 || '')) {
      throw new Error('异地备份 manifest 对象元数据无效')
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0) throw new Error('异地备份 manifest 文件大小无效')
  }
  return manifest
}

async function verifyEncryptedOffsiteBackup({ bundleDir, key } = {}) {
  const encryptionKey = key || parseEncryptionKey()
  const bundleStat = await fs.lstat(bundleDir)
  if (!bundleStat.isDirectory()) throw new Error('异地备份 bundle 不是目录')
  const restoreDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-offsite-restore-'))
  try {
    const manifestPath = path.join(restoreDir, 'manifest.json')
    await decryptFile(path.join(bundleDir, 'manifest.enc'), manifestPath, encryptionKey)
    const manifest = validateManifest(JSON.parse(await fs.readFile(manifestPath, 'utf8')))

    for (const file of manifest.files) {
      const targetPath = path.join(restoreDir, file.name)
      await decryptFile(path.join(bundleDir, 'objects', file.object), targetPath, encryptionKey)
      const stat = await fs.stat(targetPath)
      if (stat.size !== file.size || await sha256File(targetPath) !== file.sha256) {
        throw new Error(`异地恢复校验失败: ${file.name}`)
      }
      if (file.name.endsWith('.json')) JSON.parse(await fs.readFile(targetPath, 'utf8'))
      if (file.name === 'runtime.db') {
        const db = new DatabaseSync(targetPath, { readOnly: true })
        try {
          const result = db.prepare('PRAGMA quick_check').get()
          if (!result || Object.values(result)[0] !== 'ok') throw new Error('runtime.db quick_check 失败')
        } finally {
          db.close()
        }
      }
    }
    return { success: true, fileCount: manifest.files.length, createdAt: manifest.createdAt }
  } finally {
    await fs.rm(restoreDir, { recursive: true, force: true })
  }
}

async function runConfiguredOffsiteBackup({ snapshotDir, dataDir } = {}) {
  if (process.env.BACKUP_OFFSITE_ENABLED !== 'true') return null
  const offsiteDir = String(process.env.BACKUP_OFFSITE_DIR || '').trim()
  if (!offsiteDir) throw new Error('BACKUP_OFFSITE_ENABLED=true 时必须配置 BACKUP_OFFSITE_DIR')
  const created = await createEncryptedOffsiteBackup({ snapshotDir, offsiteDir, dataDir })
  const drill = await verifyEncryptedOffsiteBackup({ bundleDir: created.path })
  return { ...created, drill }
}

export {
  createEncryptedOffsiteBackup,
  parseEncryptionKey,
  runConfiguredOffsiteBackup,
  verifyEncryptedOffsiteBackup,
}
