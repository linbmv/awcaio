// 分层数据保护：critical-content 强保护，volatile-state 短周期滚动快照。
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const BACKUP_PROFILES = Object.freeze({
  CRITICAL_CONTENT: 'critical-content',
  VOLATILE_STATE: 'volatile-state',
});

const VOLATILE_DAILY_KEEP_DAYS = 3;
const VOLATILE_ROLLING_KEEP_DAYS = 3;
const CRITICAL_ROLLING_KEEP_DAYS = 30;
const SNAPSHOT_MANIFEST_FILE = 'manifest.json';

const RUNTIME_DB_FILES = ['runtime.db', 'runtime.db-wal', 'runtime.db-shm'];

const CRITICAL_CONTENT_FILES = [
  'local-data.json',
  'contacts.json',
  'user-jids.json',
  'whatsapp-contacts.json',
  'contact-profiles.json',
  'group-memberships.json',
  'reading-plans.json',
  'saint-calendar.json',
  'devotional-books.json',
  'scheduled-messages.json',
  ...RUNTIME_DB_FILES,
];

const VOLATILE_STATE_FILES = [
  'local-data.json',
  'checkin-records.json',
  'reading-state-events.json',
  'reading-state-audit-log.json',
  'auto-checkin-config.json',
  'reading-report-config.json',
  'batch-process-state.json',
  'daily-reset-state.json',
  'whatsapp-messages.json',
  ...RUNTIME_DB_FILES,
];

const RESTORABLE_FILES = [...new Set([
  ...CRITICAL_CONTENT_FILES,
  ...VOLATILE_STATE_FILES,
])];

function resolveDataDir() {
  const configured = process.env.ABREAD_DATA_DIR || process.env.DATA_DIR || 'data';
  return path.isAbsolute(configured)
    ? path.resolve(configured)
    : path.resolve(process.cwd(), configured);
}

function resolveBackupDir(dataDir = resolveDataDir()) {
  return path.join(dataDir, 'backups');
}

function normalizeDateParts(date = new Date()) {
  const iso = date.toISOString();
  return {
    date: iso.slice(0, 10),
    time: iso.slice(11).replace(/[:.]/g, '-'),
    iso,
  };
}

function isSafeCadence(value) {
  return /^[a-z0-9-]+$/.test(String(value || ''));
}

function dataFileNameFromPath(filePath, dataDir = resolveDataDir()) {
  const absolute = path.resolve(filePath);
  const relative = path.relative(dataDir, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  if (relative.includes(path.sep)) return null;
  return relative;
}

function isReadingPlanFile(fileName) {
  return /^reading-plans(?:-\d{4})?\.json$/.test(fileName);
}

function isSaintCalendarFile(fileName) {
  return /^saint-calendar(?:-\d{4})?\.json$/.test(fileName);
}

function isDevotionalCalendarFile(fileName) {
  return /^[A-Za-z0-9_-]+-calendar\.json$/.test(fileName);
}

function isReadingStatusFile(fileName) {
  return /^reading-status_[^/\\]+_\d{4}-\d{2}-\d{2}\.json$/.test(fileName);
}

function getProfilesForDataFileName(fileName) {
  const profiles = [];
  if (isCriticalContentFile(fileName)) profiles.push(BACKUP_PROFILES.CRITICAL_CONTENT);
  if (isVolatileStateFile(fileName)) profiles.push(BACKUP_PROFILES.VOLATILE_STATE);
  return profiles;
}

function isCriticalContentFile(fileName) {
  return CRITICAL_CONTENT_FILES.includes(fileName)
    || isReadingPlanFile(fileName)
    || isSaintCalendarFile(fileName)
    || isDevotionalCalendarFile(fileName);
}

function isVolatileStateFile(fileName) {
  return VOLATILE_STATE_FILES.includes(fileName) || isReadingStatusFile(fileName);
}

function isRestorableDataFile(fileName) {
  return RESTORABLE_FILES.includes(fileName)
    || isCriticalContentFile(fileName)
    || isVolatileStateFile(fileName);
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// 使用 VACUUM INTO 产出 runtime.db 的单文件一致快照。
// VACUUM INTO 要求目标不存在，已存在时先删除；返回是否成功产出。
async function vacuumRuntimeDbInto(sourceDbPath, targetPath) {
  if (!await fileExists(sourceDbPath)) return false;
  await fs.rm(targetPath, { force: true });
  const { DatabaseSync } = await import('node:sqlite');
  const runtimeDb = new DatabaseSync(sourceDbPath);
  try {
    runtimeDb.exec('PRAGMA busy_timeout = 5000;');
    runtimeDb.exec(`VACUUM INTO '${targetPath.replace(/'/g, "''")}';`);
    return true;
  } finally {
    runtimeDb.close?.();
  }
}

async function listBackupCandidates(profile, { dataDir = resolveDataDir() } = {}) {
  const baseFiles = profile === BACKUP_PROFILES.CRITICAL_CONTENT
    ? CRITICAL_CONTENT_FILES
    : VOLATILE_STATE_FILES;
  const candidates = new Set(baseFiles);

  if (!fsSync.existsSync(dataDir)) return [...candidates];
  const entries = await fs.readdir(dataDir);
  for (const entry of entries) {
    if (profile === BACKUP_PROFILES.CRITICAL_CONTENT && isCriticalContentFile(entry)) {
      candidates.add(entry);
    }
    if (profile === BACKUP_PROFILES.VOLATILE_STATE && isVolatileStateFile(entry)) {
      candidates.add(entry);
    }
  }
  return [...candidates].sort();
}

async function copyFilesToSnapshot({ profile, cadence, files, reason = 'manual', dataDir = resolveDataDir() }) {
  if (!Object.values(BACKUP_PROFILES).includes(profile)) throw new Error('invalid_backup_profile');
  if (!isSafeCadence(cadence)) throw new Error('invalid_backup_cadence');

  const { date, time, iso } = normalizeDateParts();
  const backupDir = resolveBackupDir(dataDir);
  const snapshotDir = path.join(backupDir, profile, cadence, date, time);
  await fs.mkdir(snapshotDir, { recursive: true });

  const copied = [];
  const missing = [];
  for (const file of files) {
    const sourcePath = path.join(dataDir, file);
    if (!await fileExists(sourcePath)) {
      missing.push(file);
      continue;
    }
    // runtime.db 用 VACUUM INTO 产出单文件一致快照，避免分次拷贝 db/-wal/-shm 的不一致窗口；
    // -wal/-shm 无需单独备份（VACUUM 快照已含全部已提交数据），直接跳过。
    if (file === 'runtime.db') {
      const snapshotted = await vacuumRuntimeDbInto(sourcePath, path.join(snapshotDir, file));
      if (snapshotted) copied.push(file);
      else missing.push(file);
      continue;
    }
    if (file === 'runtime.db-wal' || file === 'runtime.db-shm') {
      continue;
    }
    await fs.copyFile(sourcePath, path.join(snapshotDir, file));
    copied.push(file);
  }

  const manifest = { version: 1, profile, cadence, reason, createdAt: iso, files: copied, missing };
  await fs.writeFile(path.join(snapshotDir, SNAPSHOT_MANIFEST_FILE), JSON.stringify(manifest, null, 2), 'utf8');
  return { success: true, count: copied.length, missing, path: snapshotDir, profile, cadence };
}

async function snapshotBeforeProtectedDataWrite(filePath, { reason = 'data-store-write' } = {}) {
  const dataDir = resolveDataDir();
  const fileName = dataFileNameFromPath(filePath, dataDir);
  if (!fileName) return null;

  const profiles = getProfilesForDataFileName(fileName);
  if (profiles.length === 0) return null;
  if (!await fileExists(path.join(dataDir, fileName))) {
    return { skipped: 'missing-source', fileName, profiles };
  }

  const snapshots = [];
  for (const profile of profiles) {
    snapshots.push(await copyFilesToSnapshot({
      profile,
      cadence: 'prewrite',
      files: [fileName],
      reason,
      dataDir,
    }));
  }
  return { fileName, snapshots };
}

function extractDataArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  return null;
}

function isValidMonthDay(month, day) {
  return Number.isInteger(month) && Number.isInteger(day) && month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function isValidDateKey(value) {
  const text = String(value || '').trim();
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return isValidMonthDay(Number(match[2]), Number(match[3]));
  match = text.match(/^(\d{1,2})-(\d{1,2})$/);
  return Boolean(match && isValidMonthDay(Number(match[1]), Number(match[2])));
}

function assertUniqueDateEntries(items, fileName) {
  const seen = new Set();
  for (const item of items) {
    const key = String(item?.id || item?.date || '').trim();
    if (!key || !isValidDateKey(key)) throw new Error(`protected_data_invalid_date:${fileName}`);
    if (seen.has(key)) throw new Error(`protected_data_duplicate_date:${fileName}:${key}`);
    seen.add(key);
    if (!String(item?.content || '').trim()) throw new Error(`protected_data_empty_content:${fileName}:${key}`);
  }
}

function validateCriticalContent(fileName, data) {
  if (fileName === 'local-data.json') {
    if (!data || !Array.isArray(data.users) || typeof data.config !== 'object') {
      throw new Error('protected_data_invalid_local_data');
    }
    return;
  }
  if (fileName === 'scheduled-messages.json' && !Array.isArray(data?.messages)) {
    throw new Error('protected_data_invalid_scheduled_messages');
  }
  if (isReadingPlanFile(fileName) || isSaintCalendarFile(fileName) || isDevotionalCalendarFile(fileName)) {
    const items = extractDataArray(data);
    if (!items) throw new Error(`protected_data_invalid_calendar_payload:${fileName}`);
    assertUniqueDateEntries(items, fileName);
  }
}

function validateProtectedDataWrite(filePath, data) {
  const fileName = dataFileNameFromPath(filePath);
  if (!fileName || !isCriticalContentFile(fileName)) return;
  validateCriticalContent(fileName, data);
}

async function cleanupBackupCadence({ profile, cadence, keepDays, dataDir = resolveDataDir() }) {
  const root = path.join(resolveBackupDir(dataDir), profile, cadence);
  if (!await fileExists(root)) return 0;
  const cutoff = new Date(Date.now() - keepDays * MS_PER_DAY);
  const dateDirs = await fs.readdir(root);
  let deleted = 0;
  for (const dateDir of dateDirs) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateDir)) continue;
    const fullPath = path.join(root, dateDir);
    if (new Date(dateDir) < cutoff) {
      await fs.rm(fullPath, { recursive: true, force: true });
      deleted++;
    }
  }
  return deleted;
}

async function cleanupLayeredBackups() {
  const results = await Promise.all([
    cleanupBackupCadence({ profile: BACKUP_PROFILES.VOLATILE_STATE, cadence: 'daily', keepDays: VOLATILE_DAILY_KEEP_DAYS }),
    cleanupBackupCadence({ profile: BACKUP_PROFILES.VOLATILE_STATE, cadence: 'hourly', keepDays: VOLATILE_ROLLING_KEEP_DAYS }),
    cleanupBackupCadence({ profile: BACKUP_PROFILES.VOLATILE_STATE, cadence: 'prewrite', keepDays: VOLATILE_ROLLING_KEEP_DAYS }),
    cleanupBackupCadence({ profile: BACKUP_PROFILES.CRITICAL_CONTENT, cadence: 'prewrite', keepDays: CRITICAL_ROLLING_KEEP_DAYS }),
  ]);
  return results.reduce((sum, count) => sum + count, 0);
}

export {
  BACKUP_PROFILES,
  CRITICAL_CONTENT_FILES,
  VOLATILE_STATE_FILES,
  RESTORABLE_FILES,
  RUNTIME_DB_FILES,
  VOLATILE_DAILY_KEEP_DAYS,
  resolveDataDir,
  resolveBackupDir,
  listBackupCandidates,
  copyFilesToSnapshot,
  snapshotBeforeProtectedDataWrite,
  validateProtectedDataWrite,
  cleanupLayeredBackups,
  isRestorableDataFile,
};
