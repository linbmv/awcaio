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
  copyRegularFileNoFollow,
  isRestorableDataFile,
  listBackupCandidates,
  resolveFileDescriptorPath,
  resolveBackupDir,
  resolveDataDir,
  withRegularFileDescriptorPath,
} from './backup-protection.js';
import {
  cleanupOldContactProfileEditSnapshots,
  snapshotContactProfilesForEdit as snapshotContactProfileEdit,
} from './contact-profile-edit-snapshots.js';
import { runConfiguredOffsiteBackup } from './offsite-backup.js';

const DATA_DIR = resolveDataDir();
const BACKUP_DIR = resolveBackupDir(DATA_DIR);
const CONTACT_PROFILE_EDIT_SNAPSHOT_DIR = path.join(BACKUP_DIR, 'contact-profile-edits');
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
  const { DatabaseSync } = await import('node:sqlite');
  const result = await withRegularFileDescriptorPath(dbPath, descriptorPath => {
    const runtimeDb = new DatabaseSync(descriptorPath);
    try {
      runtimeDb.exec('PRAGMA busy_timeout = 5000;');
      runtimeDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      return true;
    } finally {
      runtimeDb.close?.();
    }
  });
  return result.exists ? result.value : false;
}

// 使用 VACUUM INTO 产出 runtime.db 的单文件一致快照，避免分次拷贝 db/-wal/-shm
// 造成的不一致窗口。VACUUM INTO 要求目标文件不存在，已存在时先删除。
async function vacuumRuntimeDbInto(targetPath) {
  const dbPath = path.join(DATA_DIR, 'runtime.db');
  const { DatabaseSync } = await import('node:sqlite');
  const result = await withRegularFileDescriptorPath(dbPath, async descriptorPath => {
    await fs.rm(targetPath, { force: true });
    const runtimeDb = new DatabaseSync(descriptorPath);
    try {
      runtimeDb.exec('PRAGMA busy_timeout = 5000;');
      runtimeDb.exec(`VACUUM INTO '${targetPath.replace(/'/g, "''")}';`);
      return true;
    } finally {
      runtimeDb.close?.();
    }
  });
  return result.exists ? result.value : false;
}

function isValidBackupPath(backupPath) {
  const pathParts = String(backupPath || '').split(/[/\\]/).filter(Boolean);
  return pathParts.length > 0
    && pathParts.length <= 5
    && pathParts.every(p => /^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{2}|critical-content|volatile-state|daily|hourly|prewrite)$/.test(p));
}

function isPathContained(rootPath, candidatePath) {
  const relative = path.relative(rootPath, candidatePath);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function resolveContainedBackupDirectory(candidatePath) {
  const [realBackupRoot, realCandidate] = await Promise.all([
    fs.realpath(BACKUP_DIR),
    fs.realpath(candidatePath),
  ]);
  if (!isPathContained(realBackupRoot, realCandidate)) {
    throw new Error('备份目录不在允许的备份根目录内');
  }
  const stat = await fs.lstat(realCandidate);
  if (!stat.isDirectory()) throw new Error('备份路径不是目录');
  return realCandidate;
}

async function openContainedBackupDirectory(candidatePath) {
  const realCandidate = await resolveContainedBackupDirectory(candidatePath);
  const pathStat = await fs.lstat(realCandidate, { bigint: true });
  let handle;
  try {
    handle = await fs.open(
      realCandidate,
      fsSync.constants.O_RDONLY
        | (fsSync.constants.O_DIRECTORY ?? 0)
        | (fsSync.constants.O_NOFOLLOW ?? 0),
    );
    const handleStat = await handle.stat({ bigint: true });
    if (!handleStat.isDirectory()
      || handleStat.dev !== pathStat.dev
      || handleStat.ino !== pathStat.ino) {
      throw new Error('备份目录在打开期间发生变化');
    }
    const descriptorPath = await resolveFileDescriptorPath(handle.fd);
    const [realBackupRoot, openedRealPath] = await Promise.all([
      fs.realpath(BACKUP_DIR),
      fs.realpath(descriptorPath),
    ]);
    if (!isPathContained(realBackupRoot, openedRealPath)) {
      throw new Error('已打开的备份目录不在允许的备份根目录内');
    }
    return { descriptorPath, handle, realPath: openedRealPath };
  } catch (error) {
    await handle?.close().catch(() => {});
    throw error;
  }
}

async function selectBackupDirectory(backupPath) {
  if (!isValidBackupPath(backupPath)) throw new Error('无效的备份路径格式');
  const parts = backupPath.split(/[/\\]/).filter(Boolean);
  if (parts.length === 2) return path.join(BACKUP_DIR, ...parts);
  if (parts.length === 4) return path.join(BACKUP_DIR, ...parts);

  const requestedDateDir = path.join(BACKUP_DIR, backupPath);
  if (!await fileExists(requestedDateDir)) throw new Error(`备份 ${backupPath} 不存在`);
  const openedDateDir = await openContainedBackupDirectory(requestedDateDir);
  let timeSlices;
  try {
    timeSlices = await fs.readdir(openedDateDir.descriptorPath);
  } finally {
    await openedDateDir.handle.close();
  }
  const validTimes = timeSlices.filter(t => /^\d{2}-\d{2}-\d{2}$/.test(t)).sort().reverse();
  if (validTimes.length === 0) throw new Error(`日期 ${backupPath} 下没有有效的备份`);
  console.log(`自动选择最新备份: ${backupPath}/${validTimes[0]}`);
  return path.join(openedDateDir.realPath, validTimes[0]);
}

async function listRestorableFiles(backupSubDir) {
  const files = await fs.readdir(backupSubDir);
  const restorable = [];
  for (const file of files) {
    if (!isRestorableDataFile(file)) continue;
    const sourcePath = path.join(backupSubDir, file);
    const stat = await fs.lstat(sourcePath);
    if (!stat.isFile()) throw new Error(`备份源不是普通文件: ${file}`);
    restorable.push(file);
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
        throw new Error(`备份文件 ${file} 失败: ${error.message}`, { cause: error });
      }
      continue;
    }
    try {
      const copied = await copyRegularFileNoFollow(sourcePath, destPath);
      if (!copied) {
        console.warn(`⚠️ 文件不存在，跳过备份: ${file}`);
        missingFiles.push(file);
        continue;
      }
      backedUpCount++;
    } catch (error) {
      throw new Error(`备份文件 ${file} 失败: ${error.message}`, { cause: error });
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
    const offsite = await runConfiguredOffsiteBackup({ snapshotDir: legacy.path, dataDir: DATA_DIR });
    console.log(`✅ 备份完成: ${legacy.count}/${IMPORTANT_FILES.length} 个文件已备份到 ${legacy.path}`);
    return { ...legacy, layered, offsite };
  } catch (error) {
    console.error('❌ 备份失败:', error);
    return { success: false, error: error.message };
  }
}

async function performRequiredBackup() {
  const result = await performBackup();
  if (!result.success) throw new Error(result.error || 'backup_failed');
  return result;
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
    deletedCount += await cleanupOldContactProfileEditSnapshots(CONTACT_PROFILE_EDIT_SNAPSHOT_DIR);
    if (deletedCount > 0) console.log(`🗑️ 清理了 ${deletedCount} 个旧备份`);
  } catch (error) {
    console.error('清理旧备份失败:', error);
  }
}

async function restoreBackup(backupPath) {
  let openedBackupDir;
  try {
    const selectedBackupDir = await selectBackupDirectory(backupPath);
    openedBackupDir = await openContainedBackupDirectory(selectedBackupDir);
    const files = await listRestorableFiles(openedBackupDir.descriptorPath);
    await clearStaleRuntimeDbFiles(files);
    for (const file of files) {
      const sourcePath = path.join(openedBackupDir.descriptorPath, file);
      const copied = await copyRegularFileNoFollow(sourcePath, path.join(DATA_DIR, file));
      if (!copied) throw new Error(`备份源不存在: ${file}`);
    }
    console.log(`✅ 恢复完成: ${files.length} 个文件已从 ${backupPath} 恢复`);
    return { success: true, count: files.length };
  } catch (error) {
    console.error('❌ 恢复失败:', error);
    return { success: false, error: error.message };
  } finally {
    await openedBackupDir?.handle.close().catch(() => {});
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
      await performRequiredBackup();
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
  performRequiredBackup()
    .then(() => cleanupOldBackups())
    .catch(error => console.error('启动备份失败:', error));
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
  return snapshotContactProfileEdit(CONTACT_PROFILE_EDIT_SNAPSHOT_DIR, args);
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
};
