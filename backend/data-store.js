// backend/data-store.js
// 统一 JSON 读写 + 写入串行化 + 原子写入 + 可选内存缓存
import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'node:crypto';
import {
  snapshotBeforeProtectedDataWrite,
  validateProtectedDataWrite,
} from './backup-protection.js';

const writeQueues = new Map();           // filePath -> Promise 链，确保串行
const cache = new Map();                 // filePath -> { expireAt, value }
const DEFAULT_TTL_MS = 5_000;            // 复用 local-db 的 5s 缓存策略
// rename 退避：Windows + 杀毒/索引服务在高并发下可能短暂持有文件句柄。
// CI 全量并发测试会放大该窗口，累计 ~9.5s 后仍失败才暴露真实写入错误。
const RENAME_RETRY_DELAY_MS = 50;
const RENAME_MAX_ATTEMPTS = 20;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

const resolvePath = (p) => path.isAbsolute(p) ? p : path.join(process.cwd(), p);

function isMissingFileError(error) {
  return error?.code === 'ENOENT';
}

function shouldPreserveDefaultValue(value) {
  return value !== undefined;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isRetryableRenameError(error) {
  return RETRYABLE_RENAME_CODES.has(error?.code);
}

function buildTempFilePath(filePath) {
  const dir = path.dirname(filePath);
  const fileName = path.basename(filePath);
  return path.join(dir, `.${fileName}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
}

async function renameWithRetry(tempFile, filePath) {
  for (let attempt = 1; attempt <= RENAME_MAX_ATTEMPTS; attempt += 1) {
    try {
      await fs.rename(tempFile, filePath);
      return;
    } catch (error) {
      if (!isRetryableRenameError(error) || attempt === RENAME_MAX_ATTEMPTS) {
        throw error;
      }
      await delay(RENAME_RETRY_DELAY_MS * attempt);
    }
  }
}

async function cleanupTempFile(tempFile, cause) {
  try {
    await fs.rm(tempFile, { force: true });
  } catch (cleanupError) {
    cause.cleanupError = cleanupError;
  }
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
    validateProtectedDataWrite(filePath, data);
    await snapshotBeforeProtectedDataWrite(filePath, { reason: 'writeJSON' });
    const tempFile = buildTempFilePath(filePath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(tempFile, JSON.stringify(data, null, 2), 'utf8');
    try {
      await renameWithRetry(tempFile, filePath);
    } catch (error) {
      await cleanupTempFile(tempFile, error);
      throw error;
    }
    if (useCache) setCache(filePath, data, ttlMs);
  };

  // 将写入串行化（同一文件按顺序执行）
  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  writeQueues.set(filePath, next);

  try {
    return await next;
  } finally {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath);
  }
}

// 原子读-改-写：mutator 串行执行，文件读取与写入合并为单步骤
// - 同一文件的 updateJSON / writeJSON 共用 writeQueues，串行不竞态
// - mutator 抛错时不写文件，队列保持可用
// - mutator 可同步或异步返回下一份值
export async function updateJSON(relPath, mutator, {
  defaultValue = null,
  useCache = true,
  ttlMs = DEFAULT_TTL_MS
} = {}) {
  const filePath = resolvePath(relPath);
  const dir = path.dirname(filePath);

  const task = async () => {
    let current;
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      current = JSON.parse(raw);
    } catch (err) {
      if (!isMissingFileError(err)) throw err;
      current = defaultValue;
    }

    const nextValue = await mutator(current);
    validateProtectedDataWrite(filePath, nextValue);
    await snapshotBeforeProtectedDataWrite(filePath, { reason: 'updateJSON' });

    const tempFile = buildTempFilePath(filePath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(tempFile, JSON.stringify(nextValue, null, 2), 'utf8');
    try {
      await renameWithRetry(tempFile, filePath);
    } catch (error) {
      await cleanupTempFile(tempFile, error);
      throw error;
    }
    if (useCache) setCache(filePath, nextValue, ttlMs);
    return nextValue;
  };

  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  writeQueues.set(filePath, next);

  try {
    return await next;
  } finally {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath);
  }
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
  updateJSON,
  clearCache,
  get db() { throw new Error('Use: import localDb from "./local-db.js" directly to avoid circular dep'); },
};
