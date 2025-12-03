// backend/backup-manager.js - 数据备份管理
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DATA_DIR = path.join(__dirname, '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

// 需要备份的重要文件
const IMPORTANT_FILES = [
  'local-data.json',
  'checkin-records.json',
  'reading-plans-2025.json',
  'saint-calendar-2025.json',
  'whatsapp-contacts.json',
  'scheduled-messages.json',
  'auto-checkin-config.json',
  'reading-report-config.json'
];

// 确保备份目录存在
if (!fsSync.existsSync(BACKUP_DIR)) {
  fsSync.mkdirSync(BACKUP_DIR, { recursive: true });
}

/**
 * 执行备份
 */
async function performBackup() {
  try {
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
async function cleanupOldBackups(keepDays = 7) {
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
  } catch (error) {
    console.error('清理旧备份失败:', error);
  }
}

/**
 * 恢复备份
 */
async function restoreBackup(backupPath) {
  try {
    // 安全验证：只允许 YYYY-MM-DD 或 YYYY-MM-DD/HH-mm-ss 格式
    const pathParts = backupPath.split(/[/\\]/);
    if (pathParts.length > 2 ||
        !pathParts.every(p => /^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{2})$/.test(p))) {
      throw new Error('无效的备份路径格式');
    }

    let backupSubDir = path.join(BACKUP_DIR, backupPath);

    // 如果只提供日期，自动选择最新的时间分片
    if (pathParts.length === 1) {
      const dateDir = path.join(BACKUP_DIR, backupPath);
      try {
        await fs.access(dateDir);
      } catch {
        throw new Error(`备份 ${backupPath} 不存在`);
      }
      const timeSlices = await fs.readdir(dateDir);
      const validTimes = timeSlices.filter(t => /^\d{2}-\d{2}-\d{2}$/.test(t));
      if (validTimes.length === 0) {
        throw new Error(`日期 ${backupPath} 下没有有效的备份`);
      }
      validTimes.sort().reverse(); // 最新的在前
      backupSubDir = path.join(dateDir, validTimes[0]);
      console.log(`自动选择最新备份: ${backupPath}/${validTimes[0]}`);
    }

    try {
      await fs.access(backupSubDir);
    } catch {
      throw new Error(`备份 ${backupPath} 不存在`);
    }

    const files = await fs.readdir(backupSubDir);
    let restoredCount = 0;

    for (const file of files) {
      const sourcePath = path.join(backupSubDir, file);
      const stat = await fs.stat(sourcePath);
      if (!stat.isFile()) continue; // 跳过目录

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
  stopScheduler
};
