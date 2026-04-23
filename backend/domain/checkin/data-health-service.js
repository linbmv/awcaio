import path from 'path';
import { DATA_DIR, fsSync, readJSONStrict } from '../../repositories/_shared.js';

const CRITICAL_FILES = Object.freeze([
  'local-data.json',
  'checkin-records.json',
  'reading-state-events.json',
  'whatsapp-messages.json',
]);

async function inspectJsonFile(fileName) {
  const filePath = path.join(DATA_DIR, fileName);
  const exists = fsSync.existsSync(filePath);
  if (!exists) {
    return {
      fileName,
      filePath,
      exists: false,
      healthy: false,
      error: 'missing',
    };
  }

  const stats = fsSync.statSync(filePath);
  try {
    const data = await readJSONStrict(filePath, { useCache: false });
    const itemCount = Array.isArray(data)
      ? data.length
      : data && typeof data === 'object'
        ? Object.keys(data).length
        : 0;

    return {
      fileName,
      filePath,
      exists: true,
      healthy: true,
      bytes: stats.size,
      updatedAt: stats.mtime.toISOString(),
      itemCount,
    };
  } catch (error) {
    return {
      fileName,
      filePath,
      exists: true,
      healthy: false,
      bytes: stats.size,
      updatedAt: stats.mtime.toISOString(),
      error: error?.message || 'invalid_json',
    };
  }
}

export async function inspectCriticalDevotionalFiles() {
  const files = [];
  for (const fileName of CRITICAL_FILES) {
    files.push(await inspectJsonFile(fileName));
  }

  return {
    success: true,
    checkedAt: new Date().toISOString(),
    healthy: files.every(file => file.healthy),
    files,
  };
}

export default {
  inspectCriticalDevotionalFiles,
};
