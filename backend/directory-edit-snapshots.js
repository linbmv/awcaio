// 通讯录编辑快照：用于人工编辑前后追溯，不参与全量恢复白名单。
import fs from 'fs/promises';
import path from 'path';

const DIRECTORY_EDIT_SNAPSHOT_KEEP_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function sanitizeForFileName(value) {
  return String(value || '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80);
}

function isSafeSnapshotFileName(fileName) {
  if (typeof fileName !== 'string' || !fileName) return false;
  if (!fileName.endsWith('.json')) return false;
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) return false;
  return fileName.length <= 256;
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

async function cleanupOldDirectoryEditSnapshots(snapshotDir) {
  if (!await fileExists(snapshotDir)) return 0;
  const cutoff = Date.now() - DIRECTORY_EDIT_SNAPSHOT_KEEP_DAYS * MS_PER_DAY;
  const entries = await fs.readdir(snapshotDir);
  let deleted = 0;
  for (const entry of entries) {
    const entryPath = path.join(snapshotDir, entry);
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
  return deleted;
}

async function snapshotContactProfilesForEdit(snapshotDir, { role, contactId, action, data }) {
  try {
    if (!data || typeof data !== 'object') return null;
    await fs.mkdir(snapshotDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = [
      stamp,
      sanitizeForFileName(role || 'unknown'),
      sanitizeForFileName(action || 'edit'),
      sanitizeForFileName(contactId || 'unknown'),
    ].join('__') + '.json';
    const destPath = path.join(snapshotDir, fileName);
    await fs.writeFile(destPath, JSON.stringify(data, null, 2), 'utf8');
    return { fileName, path: destPath };
  } catch (error) {
    console.warn('directory-edit 快照失败（不阻断写入）:', error?.message || error);
    return null;
  }
}

async function listDirectoryEditSnapshots(snapshotDir, { page = 1, pageSize = 100, search = '' } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(Math.max(1, Number(pageSize) || 100), 500);
  if (!await fileExists(snapshotDir)) return { items: [], total: 0, page: safePage, pageSize: safePageSize };

  const all = await readSnapshotIndex(snapshotDir);
  const q = String(search || '').trim().toLowerCase();
  const filtered = q ? all.filter(item => matchesSnapshotSearch(item, q)) : all;
  const start = (safePage - 1) * safePageSize;
  return { items: filtered.slice(start, start + safePageSize), total: filtered.length, page: safePage, pageSize: safePageSize };
}

async function readSnapshotIndex(snapshotDir) {
  const entries = await fs.readdir(snapshotDir);
  const all = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    try {
      const fullPath = path.join(snapshotDir, entry);
      const stat = await fs.stat(fullPath);
      if (stat.isFile()) all.push({ fileName: entry, ...parseSnapshotFileName(entry), size: stat.size, mtime: stat.mtimeMs });
    } catch {
      // 单个条目读取失败不阻断整体
    }
  }
  return all.sort((a, b) => b.mtime - a.mtime);
}

function matchesSnapshotSearch(item, q) {
  return item.fileName.toLowerCase().includes(q)
    || item.role.toLowerCase().includes(q)
    || item.action.toLowerCase().includes(q)
    || item.contactId.toLowerCase().includes(q);
}

async function readDirectoryEditSnapshot(snapshotDir, fileName) {
  if (!isSafeSnapshotFileName(fileName)) {
    const error = new Error('快照文件名无效');
    error.statusCode = 400;
    throw error;
  }
  const snapshotPath = path.join(snapshotDir, fileName);
  if (!await fileExists(snapshotPath)) {
    const error = new Error('快照文件不存在');
    error.statusCode = 404;
    throw error;
  }
  return JSON.parse(await fs.readFile(snapshotPath, 'utf8'));
}

export {
  cleanupOldDirectoryEditSnapshots,
  snapshotContactProfilesForEdit,
  listDirectoryEditSnapshots,
  readDirectoryEditSnapshot,
  isSafeSnapshotFileName,
};
