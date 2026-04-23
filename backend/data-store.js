// backend/data-store.js
// 统一 JSON 读写 + 写入串行化 + 原子写入 + 可选内存缓存
import fs from 'fs/promises';
import path from 'path';

const writeQueues = new Map();           // filePath -> Promise 链，确保串行
const cache = new Map();                 // filePath -> { expireAt, value }
const DEFAULT_TTL_MS = 5_000;            // 复用 local-db 的 5s 缓存策略

const resolvePath = (p) => path.isAbsolute(p) ? p : path.join(process.cwd(), p);

function isMissingFileError(error) {
  return error?.code === 'ENOENT';
}

function shouldPreserveDefaultValue(value) {
  return value !== undefined;
}

// 内存缓存读
function getCache(filePath) {
  const entry = cache.get(filePath);
  if (entry && entry.expireAt > Date.now()) return entry.value;
  cache.delete(filePath);
  return null;
}

function setCache(filePath, value, ttlMs = DEFAULT_TTL_MS) {
  cache.set(filePath, { value, expireAt: Date.now() + ttlMs });
}

export async function readJSON(relPath, { useCache = true, ttlMs = DEFAULT_TTL_MS, defaultValue = null } = {}) {
  const filePath = resolvePath(relPath);
  if (useCache) {
    const cached = getCache(filePath);
    if (cached !== null) return cached;
  }
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (useCache) setCache(filePath, parsed, ttlMs);
    return parsed;
  } catch (err) {
    if (!isMissingFileError(err)) {
      throw err;
    }
    if (useCache) setCache(filePath, defaultValue, ttlMs);
    return defaultValue;
  }
}

export async function readJSONStrict(relPath, { useCache = true, ttlMs = DEFAULT_TTL_MS } = {}) {
  const filePath = resolvePath(relPath);
  if (useCache) {
    const cached = getCache(filePath);
    if (cached !== null) return cached;
  }

  const raw = await fs.readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (useCache) setCache(filePath, parsed, ttlMs);
  return parsed;
}

export async function readJSONIfMissing(relPath, defaultValue, { useCache = true, ttlMs = DEFAULT_TTL_MS } = {}) {
  try {
    return await readJSONStrict(relPath, { useCache, ttlMs });
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
    if (useCache && shouldPreserveDefaultValue(defaultValue)) {
      setCache(resolvePath(relPath), defaultValue, ttlMs);
    }
    return defaultValue;
  }
}

// 原子写：先写临时文件，再 rename，保证单文件串行
export async function writeJSON(relPath, data, { useCache = true, ttlMs = DEFAULT_TTL_MS } = {}) {
  const filePath = resolvePath(relPath);
  const dir = path.dirname(filePath);

  const task = async () => {
    const tempFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(tempFile, JSON.stringify(data, null, 2), 'utf8');
    try {
      await fs.rename(tempFile, filePath);
    } catch (error) {
      if (!['EPERM', 'EEXIST', 'EACCES'].includes(error?.code)) {
        throw error;
      }
      await fs.rm(filePath, { force: true });
      await fs.rename(tempFile, filePath);
    }
    if (useCache) setCache(filePath, data, ttlMs);
  };

  // 将写入串行化（同一文件按顺序执行）
  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev.then(task).catch((e) => {
    // 避免链断裂；错误向上抛
    throw e;
  });
  writeQueues.set(filePath, next.finally(() => {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath);
  }));
  return next;
}

// 清理缓存（可选，用于测试或手动刷新）
export function clearCache(relPath) {
  if (relPath) {
    const filePath = resolvePath(relPath);
    cache.delete(filePath);
  } else {
    cache.clear();
  }
}

// 兼容导出：对外暴露原 local-db 能力，便于平滑迁移
// 使用懒加载避免与 local-db.js 的循环 import
let _localDb = null;
async function getLocalDb() {
  if (!_localDb) _localDb = (await import('./local-db.js')).default;
  return _localDb;
}

export async function getDb() { return (await getLocalDb()).db; }
export async function getUpsertUserJid() { return (await getLocalDb()).upsertUserJid; }
export async function getListUserJids() { return (await getLocalDb()).listUserJids; }
export async function getCleanupOldReadingStatus() { return (await getLocalDb()).cleanupOldReadingStatus; }
export async function getStopLocalDbTasks() { return (await getLocalDb()).stopLocalDbTasks; }

// 同步兼容导出（供已直接 import data-store default 的调用方使用）
export default {
  readJSON,
  readJSONStrict,
  readJSONIfMissing,
  writeJSON,
  clearCache,
  get db() { throw new Error('Use: import localDb from "./local-db.js" directly to avoid circular dep'); },
};
