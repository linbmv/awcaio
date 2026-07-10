// backend/backup-manager.js - 数据备份管理
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';
import { closeRuntimeDb } from './runtime-db.js';
import {
  BACKUP_PROFILES,
  RESTORABLE_FILES,
  RUNTIME_DB_FILES,
  VOLATILE_DAILY_KEEP_DAYS,
  cleanupLayeredBackups,
  copyFilesToSnapshot,
  isRestorableDataFile,
  listBackupCandidates,
  resolveBackupDir,
  resolveDataDir,
} from './backup-protection.js';
import {
  cleanupOldDirectoryEditSnapshots as cleanupDirectoryEditSnapshots,
  isSafeSnapshotFileName,
  listDirectoryEditSnapshots as listDirectorySnapshots,
  readDirectoryEditSnapshot as readDirectorySnapshot,
  snapshotContactProfilesForEdit as snapshotDirectoryEdit,
} from './directory-edit-snapshots.js';

const DATA_DIR = resolveDataDir();
const BACKUP_DIR = resolveBackupDir(DATA_DIR);
const DIRECTORY_EDIT_SNAPSHOT_DIR = path.join(BACKUP_DIR, 'directory-edits');
const IMPORTANT_FILES = RESTORABLE_FILES;
const RUNTIME_DB_FILE_SET = new Set(RUNTIME_DB_FILES);
const MS_PER_DAY = 24 * 60 * 60 * 1000, HOURLY_BACKUP_INTERVAL_MS = 60 * 60 * 1000;

if (!fsSync.existsSync(BACKUP_DIR)) {
  fsSync.mkdirSync(BACKUP_DIR, { recursive: true });
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function checkpointRuntimeDbIfPresent() {
  const dbPath = path.join(DATA_DIR, 'runtime.db');
  if (!await fileExists(dbPath)) return false;

  const { DatabaseSync } = await import('node:sqlite');
  const runtimeDb = new DatabaseSync(dbPath);
  try {
    runtimeDb.exec('PRAGMA busy_timeout = 5000;');
    runtimeDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    return true;
  } finally {
    runtimeDb.close?.();
  }
}

// 使用 VACUUM INTO 产出 runtime.db 的单文件一致快照，避免分次拷贝 db/-wal/-shm
// 造成的不一致窗口。VACUUM INTO 要求目标文件不存在，已存在时先删除。
async function vacuumRuntimeDbInto(targetPath) {
  const dbPath = path.join(DATA_DIR, 'runtime.db');
  if (!await fileExists(dbPath)) return false;

  await fs.rm(targetPath, { force: true });
  const { DatabaseSync } = await import('node:sqlite');
  const runtimeDb = new DatabaseSync(dbPath);
  try {
    runtimeDb.exec('PRAGMA busy_timeout = 5000;');
    runtimeDb.exec(`VACUUM INTO '${targetPath.replace(/'/g, "''")}';`);
    return true;
  } finally {
    runtimeDb.close?.();
  }
}

function isValidBackupPath(backupPath) {
  const pathParts = String(backupPath || '').split(/[/\\]/).filter(Boolean);
  return pathParts.length > 0
    && pathParts.length <= 5
    && pathParts.every(p => /^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{2}|critical-content|volatile-state|daily|hourly|prewrite)$/.test(p));
}

async function selectBackupDirectory(backupPath) {
  if (!isValidBackupPath(backupPath)) throw new Error('无效的备份路径格式');
  const parts = backupPath.split(/[/\\]/).filter(Boolean);
  if (parts.length === 2) return path.join(BACKUP_DIR, ...parts);
  if (parts.length === 4) return path.join(BACKUP_DIR, ...parts);

  const dateDir = path.join(BACKUP_DIR, backupPath);
  if (!await fileExists(dateDir)) throw new Error(`备份 ${backupPath} 不存在`);
  const timeSlices = await fs.readdir(dateDir);
  const validTimes = timeSlices.filter(t => /^\d{2}-\d{2}-\d{2}$/.test(t)).sort().reverse();
  if (validTimes.length === 0) throw new Error(`日期 ${backupPath} 下没有有效的备份`);
  console.log(`自动选择最新备份: ${backupPath}/${validTimes[0]}`);
  return path.join(dateDir, validTimes[0]);
}

async function listRestorableFiles(backupSubDir) {
  const files = await fs.readdir(backupSubDir);
  const restorable = [];
  for (const file of files) {
    if (!isRestorableDataFile(file)) continue;
    const sourcePath = path.join(backupSubDir, file);
    const stat = await fs.stat(sourcePath);
    if (stat.isFile()) restorable.push(file);
  }
  return restorable;
}

async function clearStaleRuntimeDbFiles(restorableFiles) {
  if (!restorableFiles.some(file => RUNTIME_DB_FILE_SET.has(file))) return;
  await closeRuntimeDb();
  for (const file of RUNTIME_DB_FILES) {
    if (!restorableFiles.includes(file)) await fs.rm(path.join(DATA_DIR, file), { force: true });
  }
}

function timestampParts(date = new Date()) {
  const iso = date.toISOString();
  return {
    date: iso.slice(0, 10),
    time: iso.slice(11, 19).replace(/:/g, '-'),
  };
}

async function copyLegacyBackupFiles(backupSubDir) {
  let backedUpCount = 0;
  const missingFiles = [];
  for (const file of IMPORTANT_FILES) {
    const sourcePath = path.join(DATA_DIR, file);
    const destPath = path.join(backupSubDir, file);
    // runtime.db 使用 VACUUM INTO 产出单文件一致快照；
    // -wal/-shm 无需单独备份（快照已包含全部已提交数据），直接跳过。
    if (RUNTIME_DB_FILE_SET.has(file)) {
      if (file !== 'runtime.db') continue;
      try {
        const snapshotted = await vacuumRuntimeDbInto(destPath);
        if (snapshotted) {
          backedUpCount++;
        } else {
          console.warn(`⚠️ 文件不存在，跳过备份: ${file}`);
          missingFiles.push(file);
        }
      } catch (error) {
        console.error(`备份文件 ${file} 失败:`, error.message);
      }
      continue;
    }
    try {
      await fs.access(sourcePath);
      await fs.copyFile(sourcePath, destPath);
      backedUpCount++;
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.warn(`⚠️ 文件不存在，跳过备份: ${file}`);
        missingFiles.push(file);
      } else {
        console.error(`备份文件 ${file} 失败:`, error.message);
      }
    }
  }
  return { count: backedUpCount, missing: missingFiles };
}

async function performLegacyBackup() {
  const { date, time } = timestampParts();
  const backupSubDir = path.join(BACKUP_DIR, date, time);
  await fs.mkdir(backupSubDir, { recursive: true });
  const result = await copyLegacyBackupFiles(backupSubDir);
  if (result.missing.length > 0) {
    console.warn(`⚠️ ${result.missing.length} 个文件未找到: ${result.missing.join(', ')}`);
  }
  return { success: true, count: result.count, missing: result.missing, path: backupSubDir };
}

async function performProfileBackup(profile, cadence = 'daily') {
  const files = await listBackupCandidates(profile, { dataDir: DATA_DIR });
  return copyFilesToSnapshot({ profile, cadence, files, reason: 'scheduled-backup', dataDir: DATA_DIR });
}

async function performLayeredBackup(cadence = 'daily') {
  await checkpointRuntimeDbIfPresent();
  const critical = await performProfileBackup(BACKUP_PROFILES.CRITICAL_CONTENT, cadence);
  const volatile = await performProfileBackup(BACKUP_PROFILES.VOLATILE_STATE, cadence);
  return { success: true, critical, volatile };
}

async function performVolatileBackup(cadence = 'hourly') {
  await checkpointRuntimeDbIfPresent();
  const volatile = await performProfileBackup(BACKUP_PROFILES.VOLATILE_STATE, cadence);
  return { success: true, volatile };
}

async function performBackup() {
  try {
    await checkpointRuntimeDbIfPresent();
    const legacy = await performLegacyBackup();
    const layered = await performLayeredBackup('daily');
    console.log(`✅ 备份完成: ${legacy.count}/${IMPORTANT_FILES.length} 个文件已备份到 ${legacy.path}`);
    return { ...legacy, layered };
  } catch (error) {
    console.error('❌ 备份失败:', error);
    return { success: false, error: error.message };
  }
}

async function cleanupOldBackups(keepDays = 30) {
  try {
    const backups = await fs.readdir(BACKUP_DIR);
    const cutoffDate = new Date(Date.now() - keepDays * MS_PER_DAY);
    let deletedCount = 0;
    for (const backup of backups) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(backup)) continue;
      const backupDate = new Date(backup);
      if (backupDate < cutoffDate) {
        await fs.rm(path.join(BACKUP_DIR, backup), { recursive: true, force: true });
        deletedCount++;
      }
    }
    deletedCount += await cleanupLayeredBackups();
    deletedCount += await cleanupDirectoryEditSnapshots(DIRECTORY_EDIT_SNAPSHOT_DIR);
    if (deletedCount > 0) console.log(`🗑️ 清理了 ${deletedCount} 个旧备份`);
  } catch (error) {
    console.error('清理旧备份失败:', error);
  }
}

async function restoreBackup(backupPath) {
  try {
    const backupSubDir = await selectBackupDirectory(backupPath);
    if (!await fileExists(backupSubDir)) throw new Error(`备份 ${backupPath} 不存在`);
    const files = await listRestorableFiles(backupSubDir);
    await clearStaleRuntimeDbFiles(files);
    for (const file of files) {
      await fs.copyFile(path.join(backupSubDir, file), path.join(DATA_DIR, file));
    }
    console.log(`✅ 恢复完成: ${files.length} 个文件已从 ${backupPath} 恢复`);
    return { success: true, count: files.length };
  } catch (error) {
    console.error('❌ 恢复失败:', error);
    return { success: false, error: error.message };
  }
}

async function listBackups() {
  try {
    const backups = await fs.readdir(BACKUP_DIR);
    return backups.filter(b => /^\d{4}-\d{2}-\d{2}$/.test(b)).sort().reverse();
  } catch (error) {
    console.error('列出备份失败:', error);
    return [];
  }
}

let dailySchedulerTimer = null;
let hourlySchedulerTimer = null;

function scheduleDailyBackup() {
  const now = new Date();
  const next2AM = new Date(now);
  next2AM.setHours(2, 0, 0, 0);
  if (next2AM <= now) next2AM.setDate(next2AM.getDate() + 1);

  dailySchedulerTimer = setTimeout(async () => {
    try {
      await performBackup();
      await cleanupOldBackups();
    } catch (error) {
      console.error('定时备份失败:', error);
    }
    scheduleDailyBackup();
  }, next2AM - now);

  console.log(`📅 下次日终备份时间: ${next2AM.toLocaleString()}，volatile-state 日终保留 ${VOLATILE_DAILY_KEEP_DAYS} 天`);
}

function scheduleHourlyVolatileBackup() {
  hourlySchedulerTimer = setTimeout(async () => {
    try {
      await performVolatileBackup('hourly');
      await cleanupOldBackups();
    } catch (error) {
      console.error('小时滚动备份失败:', error);
    }
    scheduleHourlyVolatileBackup();
  }, HOURLY_BACKUP_INTERVAL_MS);
}

function startScheduler() {
  if (dailySchedulerTimer || hourlySchedulerTimer) {
    console.log('⚠️ 备份调度器已在运行');
    return;
  }
  performBackup().then(() => cleanupOldBackups());
  scheduleDailyBackup();
  scheduleHourlyVolatileBackup();
}

function stopScheduler() {
  if (dailySchedulerTimer) clearTimeout(dailySchedulerTimer);
  if (hourlySchedulerTimer) clearTimeout(hourlySchedulerTimer);
  dailySchedulerTimer = null;
  hourlySchedulerTimer = null;
  console.log('⏹️ 备份调度器已停止');
}

function snapshotContactProfilesForEdit(args) {
  return snapshotDirectoryEdit(DIRECTORY_EDIT_SNAPSHOT_DIR, args);
}

function listDirectoryEditSnapshots(args) {
  return listDirectorySnapshots(DIRECTORY_EDIT_SNAPSHOT_DIR, args);
}

function readDirectoryEditSnapshot(fileName) {
  return readDirectorySnapshot(DIRECTORY_EDIT_SNAPSHOT_DIR, fileName);
}

export {
  performBackup,
  performLayeredBackup,
  performVolatileBackup,
  cleanupOldBackups,
  restoreBackup,
  listBackups,
  startScheduler,
  stopScheduler,
  snapshotContactProfilesForEdit,
  listDirectoryEditSnapshots,
  readDirectoryEditSnapshot,
  isSafeSnapshotFileName,
};
