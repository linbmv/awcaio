// 联系人资料编辑快照：用于兼容写入的追溯，不参与全量恢复白名单。
import fs from 'fs/promises';
import path from 'path';

const CONTACT_PROFILE_EDIT_SNAPSHOT_KEEP_DAYS = 30;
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

async function cleanupOldContactProfileEditSnapshots(snapshotDir) {
  if (!await fileExists(snapshotDir)) return 0;
  const cutoff = Date.now() - CONTACT_PROFILE_EDIT_SNAPSHOT_KEEP_DAYS * MS_PER_DAY;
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
    console.warn('contact-profile-edit 快照失败（不阻断写入）:', error?.message || error);
    return null;
  }
}

export {
  cleanupOldContactProfileEditSnapshots,
  snapshotContactProfilesForEdit,
};
