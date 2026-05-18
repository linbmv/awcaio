// backend/backup-manager.js - 数据备份管理
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { closeRuntimeDb } from './runtime-db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DATA_DIR = process.env.ABREAD_DATA_DIR
  ? path.resolve(process.env.ABREAD_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DIRECTORY_EDIT_SNAPSHOT_DIR = path.join(BACKUP_DIR, 'directory-edits');
const DIRECTORY_EDIT_SNAPSHOT_KEEP_DAYS = 30;
const RUNTIME_DB_FILES = new Set(['runtime.db', 'runtime.db-wal', 'runtime.db-shm']);

// 需要备份的重要文件
const IMPORTANT_FILES = [
  'local-data.json',
  'checkin-records.json',
  'reading-plans.json',
  'saint-calendar.json',
  'whatsapp-contacts.json',
  'runtime.db',
  'runtime.db-wal',
  'runtime.db-shm',
  'contact-profiles.json',
  'scheduled-messages.json',
  'auto-checkin-config.json',
  'reading-report-config.json'
];
const IMPORTANT_FILE_SET = new Set(IMPORTANT_FILES);

// 确保备份目录存在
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

function isValidBackupPath(backupPath) {
  const pathParts = String(backupPath || '').split(/[/\\]/).filter(Boolean);
  return pathParts.length > 0
    && pathParts.length <= 2
    && pathParts.every(p => /^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{2})$/.test(p));
}

async function selectBackupDirectory(backupPath) {
  if (!isValidBackupPath(backupPath)) throw new Error('无效的备份路径格式');
  const pathParts = backupPath.split(/[/\\]/).filter(Boolean);
  if (pathParts.length === 2) return path.join(BACKUP_DIR, ...pathParts);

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
    if (!IMPORTANT_FILE_SET.has(file)) continue;
    const sourcePath = path.join(backupSubDir, file);
    const stat = await fs.stat(sourcePath);
    if (stat.isFile()) restorable.push(file);
  }
  return restorable;
}

async function clearStaleRuntimeDbFiles(restorableFiles) {
  if (!restorableFiles.some(file => RUNTIME_DB_FILES.has(file))) return;
  await closeRuntimeDb();
  for (const file of RUNTIME_DB_FILES) {
    if (!restorableFiles.includes(file)) {
      await fs.rm(path.join(DATA_DIR, file), { force: true });
    }
  }
}

/**
 * 执行备份
 */
async function performBackup() {
  try {
    // WAL 模式下先 checkpoint，避免只复制 runtime.db 时遗漏 WAL 中的已提交数据。
    await checkpointRuntimeDbIfPresent();

    const now = new Date();
    const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD
    const timeStr = now.toTimeString().split(' ')[0].replace(/:/g, '-'); // HH-mm-ss
    const backupSubDir = path.join(BACKUP_DIR, dateStr, timeStr);

    await fs.mkdir(backupSubDir, { recursive: true });

    let backedUpCount = 0;
    const missingFiles = [];
    for (const file of IMPORTANT_FILES) {
      const sourcePath = path.join(DATA_DIR, file);
      const destPath = path.join(backupSubDir, file);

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

    if (missingFiles.length > 0) {
      console.warn(`⚠️ ${missingFiles.length} 个文件未找到: ${missingFiles.join(', ')}`);
    }
    console.log(`✅ 备份完成: ${backedUpCount}/${IMPORTANT_FILES.length} 个文件已备份到 ${backupSubDir}`);
    return { success: true, count: backedUpCount, missing: missingFiles, path: backupSubDir };
  } catch (error) {
    console.error('❌ 备份失败:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 清理旧备份（保留最近 N 天）
 */
async function cleanupOldBackups(keepDays = 30) {
  try {
    const backups = await fs.readdir(BACKUP_DIR);
    const today = new Date();
    const cutoffDate = new Date(today.getTime() - keepDays * 86400000);

    let deletedCount = 0;
    for (const backup of backups) {
      // 检查是否是日期格式的目录 (YYYY-MM-DD)
      if (/^\d{4}-\d{2}-\d{2}$/.test(backup)) {
        const backupDate = new Date(backup);
        if (backupDate < cutoffDate) {
          const backupPath = path.join(BACKUP_DIR, backup);
          await fs.rm(backupPath, { recursive: true, force: true });
          deletedCount++;
        }
      }
    }

    if (deletedCount > 0) {
      console.log(`🗑️ 清理了 ${deletedCount} 个旧备份`);
    }
    await cleanupOldDirectoryEditSnapshots();
  } catch (error) {
    console.error('清理旧备份失败:', error);
  }
}

async function cleanupOldDirectoryEditSnapshots() {
  if (!await fileExists(DIRECTORY_EDIT_SNAPSHOT_DIR)) return;
  const cutoff = Date.now() - DIRECTORY_EDIT_SNAPSHOT_KEEP_DAYS * 86400000;
  const entries = await fs.readdir(DIRECTORY_EDIT_SNAPSHOT_DIR);
  let deleted = 0;
  for (const entry of entries) {
    const entryPath = path.join(DIRECTORY_EDIT_SNAPSHOT_DIR, entry);
    try {
      const stat = await fs.stat(entryPath);
      if (stat.mtimeMs < cutoff) {
        await fs.rm(entryPath, { force: true });
        deleted++;
      }
    } catch {
      // 单个条目读取失败不应中断整体清理
    }
  }
  if (deleted > 0) {
    console.log(`🗑️ 清理了 ${deleted} 个 directory-edit 快照`);
  }
}

function sanitizeForFileName(value) {
  return String(value || '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80);
}

function isSafeSnapshotFileName(fileName) {
  if (typeof fileName !== 'string' || !fileName) return false;
  if (!fileName.endsWith('.json')) return false;
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) return false;
  if (fileName.length > 256) return false;
  return true;
}

function parseSnapshotFileName(fileName) {
  const baseName = fileName.replace(/\.json$/, '');
  const parts = baseName.split('__');
  return {
    timestamp: parts[0] || '',
    role: parts[1] || 'unknown',
    action: parts[2] || 'edit',
    contactId: parts.slice(3).join('__') || 'unknown',
  };
}

async function snapshotContactProfilesForEdit({ role, contactId, action, data }) {
  try {
    if (!data || typeof data !== 'object') return null;
    await fs.mkdir(DIRECTORY_EDIT_SNAPSHOT_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = [
      stamp,
      sanitizeForFileName(role || 'unknown'),
      sanitizeForFileName(action || 'edit'),
      sanitizeForFileName(contactId || 'unknown'),
    ].join('__') + '.json';
    const destPath = path.join(DIRECTORY_EDIT_SNAPSHOT_DIR, fileName);
    await fs.writeFile(destPath, JSON.stringify(data, null, 2), 'utf8');
    return { fileName, path: destPath };
  } catch (error) {
    console.warn('directory-edit 快照失败（不阻断写入）:', error?.message || error);
    return null;
  }
}

async function listDirectoryEditSnapshots({ page = 1, pageSize = 100, search = '' } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(Math.max(1, Number(pageSize) || 100), 500);

  if (!await fileExists(DIRECTORY_EDIT_SNAPSHOT_DIR)) {
    return { items: [], total: 0, page: safePage, pageSize: safePageSize };
  }

  const entries = await fs.readdir(DIRECTORY_EDIT_SNAPSHOT_DIR);
  const all = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const fullPath = path.join(DIRECTORY_EDIT_SNAPSHOT_DIR, entry);
    try {
      const stat = await fs.stat(fullPath);
      if (!stat.isFile()) continue;
      all.push({
        fileName: entry,
        ...parseSnapshotFileName(entry),
        size: stat.size,
        mtime: stat.mtimeMs,
      });
    } catch {
      // 单个条目读取失败不阻断整体
    }
  }

  all.sort((a, b) => b.mtime - a.mtime);

  const q = String(search || '').trim().toLowerCase();
  const filtered = q
    ? all.filter(item =>
      item.fileName.toLowerCase().includes(q)
      || item.role.toLowerCase().includes(q)
      || item.action.toLowerCase().includes(q)
      || item.contactId.toLowerCase().includes(q))
    : all;

  const total = filtered.length;
  const start = (safePage - 1) * safePageSize;
  return {
    items: filtered.slice(start, start + safePageSize),
    total,
    page: safePage,
    pageSize: safePageSize,
  };
}

async function readDirectoryEditSnapshot(fileName) {
  if (!isSafeSnapshotFileName(fileName)) {
    const error = new Error('快照文件名无效');
    error.statusCode = 400;
    throw error;
  }
  const snapshotPath = path.join(DIRECTORY_EDIT_SNAPSHOT_DIR, fileName);
  if (!await fileExists(snapshotPath)) {
    const error = new Error('快照文件不存在');
    error.statusCode = 404;
    throw error;
  }
  const content = await fs.readFile(snapshotPath, 'utf8');
  return JSON.parse(content);
}

/**
 * 恢复备份
 */
async function restoreBackup(backupPath) {
  try {
    const backupSubDir = await selectBackupDirectory(backupPath);
    if (!await fileExists(backupSubDir)) throw new Error(`备份 ${backupPath} 不存在`);

    const files = await listRestorableFiles(backupSubDir);
    await clearStaleRuntimeDbFiles(files);
    let restoredCount = 0;

    for (const file of files) {
      const sourcePath = path.join(backupSubDir, file);
      const destPath = path.join(DATA_DIR, file);
      await fs.copyFile(sourcePath, destPath);
      restoredCount++;
    }

    console.log(`✅ 恢复完成: ${restoredCount} 个文件已从 ${backupPath} 恢复`);
    return { success: true, count: restoredCount };
  } catch (error) {
    console.error('❌ 恢复失败:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 列出所有可用的备份
 */
async function listBackups() {
  try {
    const backups = await fs.readdir(BACKUP_DIR);
    const validBackups = backups.filter(b => /^\d{4}-\d{2}-\d{2}$/.test(b));
    validBackups.sort().reverse(); // 最新的在前
    return validBackups;
  } catch (error) {
    console.error('列出备份失败:', error);
    return [];
  }
}

let schedulerTimer = null;

/**
 * 启动备份调度器
 */
function startScheduler() {
  if (schedulerTimer) {
    console.log('⚠️ 备份调度器已在运行');
    return;
  }

  // 启动时执行一次备份
  performBackup().then(() => cleanupOldBackups());

  const scheduleNext = () => {
    const now = new Date();
    const next2AM = new Date(now);
    next2AM.setHours(2, 0, 0, 0);

    if (next2AM <= now) {
      next2AM.setDate(next2AM.getDate() + 1);
    }

    const timeUntilBackup = next2AM - now;

    schedulerTimer = setTimeout(async () => {
      try {
        await performBackup();
        await cleanupOldBackups();
      } catch (error) {
        console.error('定时备份失败:', error);
      }
      scheduleNext(); // 重新计算下次执行时间
    }, timeUntilBackup);

    console.log(`📅 下次备份时间: ${next2AM.toLocaleString()}`);
  };

  scheduleNext();
}

/**
 * 停止备份调度器
 */
function stopScheduler() {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
    console.log('⏹️ 备份调度器已停止');
  }
}

export {
  performBackup,
  cleanupOldBackups,
  restoreBackup,
  listBackups,
  startScheduler,
  stopScheduler,
  snapshotContactProfilesForEdit,
  listDirectoryEditSnapshots,
  readDirectoryEditSnapshot,
  isSafeSnapshotFileName
};
