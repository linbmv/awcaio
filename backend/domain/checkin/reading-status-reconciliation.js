// SQLite reading_state_events -> reading-status JSON 兼容派生视图校验/修复。
//
// 只消费 readingStatusProjectionVersion=1 的显式投影；历史事件没有足够信息
// 重建多日覆盖状态，绝不能根据 state/payload 猜测并覆盖现有文件。
// 每次启动重新校验显式投影，不使用永久 marker，因此文件丢失或恢复不一致后可自愈。

import path from 'node:path';
import { getRuntimeDb } from '../../runtime-db.js';
import {
  DATA_DIR,
  fs,
  fsSync,
  writeJSON,
} from '../../repositories/_shared.js';
import {
  normalizeReadingStateBusinessDate,
  normalizeReadingStateUserId,
  ReadingStateInputError,
} from './reading-state-input.js';
import { shiftOperationalDate } from './recompute-service.js';

const PROJECTION_VERSION = 1;
const STATUS_KEYS = [
  'is_read',
  'completed',
  'timestamp',
  'read_time',
  'source',
  'messageId',
];

function normalizeUserId(value) {
  try {
    return normalizeReadingStateUserId(value);
  } catch (error) {
    if (error instanceof ReadingStateInputError) {
      const wrapped = new Error(`invalid reading-status userId: ${String(value || '') || '<empty>'}`);
      wrapped.cause = error;
      throw wrapped;
    }
    throw error;
  }
}

function normalizeBusinessDate(value, context = 'reading-status projection') {
  try {
    return normalizeReadingStateBusinessDate(value, { field: `${context}.businessDate` });
  } catch (error) {
    if (error instanceof ReadingStateInputError) {
      const wrapped = new Error(`${context} has invalid businessDate: ${String(value || '') || '<empty>'}`);
      wrapped.cause = error;
      throw wrapped;
    }
    throw error;
  }
}

function normalizeStatus(value, context = 'reading status') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${context} must be an object`);
  }
  if (typeof value.is_read !== 'boolean' || typeof value.completed !== 'boolean') {
    throw new Error(`${context} must contain boolean is_read/completed`);
  }
  if (value.is_read !== value.completed) {
    throw new Error(`${context} is_read/completed mismatch`);
  }

  const timestamp = Number(value.timestamp);
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    throw new Error(`${context} has invalid timestamp`);
  }

  const readTime = value.read_time == null ? null : String(value.read_time);
  if (readTime !== null && Number.isNaN(new Date(readTime).getTime())) {
    throw new Error(`${context} has invalid read_time`);
  }
  if (!value.is_read && readTime !== null) {
    throw new Error(`${context} unread status must not contain read_time`);
  }

  return {
    is_read: value.is_read,
    completed: value.completed,
    timestamp,
    read_time: readTime,
    source: String(value.source || '').trim() || 'reading_state_event',
    messageId: value.messageId == null ? null : String(value.messageId),
  };
}

function normalizeProjection(value, userId, context) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${context} must be an object`);
  }
  const businessDate = normalizeBusinessDate(value.businessDate, context);
  return {
    userId: normalizeUserId(userId),
    businessDate,
    status: normalizeStatus(value.status, `${context}.status`),
  };
}

function parsePayload(row) {
  let payload;
  try {
    payload = JSON.parse(row.payload_json);
  } catch (error) {
    const wrapped = new Error(`invalid reading-state payload JSON for event ${row.id}`);
    wrapped.cause = error;
    throw wrapped;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`reading-state payload for event ${row.id} must be an object`);
  }
  return payload;
}

function statusFilePath(dataDir, userId, businessDate) {
  const fileName = `reading-status_${normalizeUserId(userId)}_${normalizeBusinessDate(businessDate)}.json`;
  const root = path.resolve(dataDir);
  const filePath = path.resolve(root, fileName);
  if (path.dirname(filePath) !== root) {
    throw new Error(`reading-status path escaped data dir: ${fileName}`);
  }
  return filePath;
}

function statusesEqual(left, right) {
  if (!left || !right) return false;
  return STATUS_KEYS.every(key => left[key] === right[key]);
}

function unsafeStatusSource(filePath, reason = 'not-regular-file') {
  const error = new Error(`unsafe reading-status source: ${path.basename(filePath)} (${reason})`);
  error.code = 'READING_STATUS_SOURCE_UNSAFE';
  error.statusCode = 500;
  return error;
}

async function readExistingStatus(filePath) {
  let handle;
  try {
    const pathStat = await fs.lstat(filePath, { bigint: true });
    if (!pathStat.isFile()) throw unsafeStatusSource(filePath);

    handle = await fs.open(
      filePath,
      fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW ?? 0),
    );
    const handleStat = await handle.stat({ bigint: true });
    if (!handleStat.isFile()
      || handleStat.dev !== pathStat.dev
      || handleStat.ino !== pathStat.ino) {
      throw unsafeStatusSource(filePath, 'changed-during-open');
    }

    return normalizeStatus(
      JSON.parse(await handle.readFile('utf8')),
      `existing ${path.basename(filePath)}`,
    );
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null;
    if (error?.code === 'ELOOP') throw unsafeStatusSource(filePath, 'symbolic-link');
    // 已存在但结构损坏的派生文件可由显式投影修复；I/O/权限错误必须上抛。
    if (/^existing .* (must|has|is_read|unread)/.test(error?.message || '')) return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

async function writeAndVerifyStatus(filePath, status) {
  await writeJSON(filePath, status, { useCache: false });
  const persisted = await readExistingStatus(filePath);
  if (!statusesEqual(persisted, status)) {
    throw new Error(`reading-status read-back mismatch: ${path.basename(filePath)}`);
  }
}

function buildProjectionPlan(rows = [], { oldestRetainedDate = null } = {}) {
  const latestByTarget = new Map();
  let unreconstructable = 0;
  let expiredProjectionCount = 0;
  const normalizedOldestRetainedDate = oldestRetainedDate == null
    ? null
    : normalizeBusinessDate(oldestRetainedDate, 'retention window');

  for (const [rowIndex, row] of rows.entries()) {
    const payload = parsePayload(row);
    if (payload.readingStatusProjectionVersion !== PROJECTION_VERSION) {
      unreconstructable += 1;
      continue;
    }
    if (!Array.isArray(payload.readingStatuses)) {
      throw new Error(`reading-state projection event ${row.id} readingStatuses must be an array`);
    }

    const eventId = String(row.id || '').trim();
    const eventTimestamp = Number(row.timestamp);
    if (!eventId) {
      throw new Error('reading-state projection event is missing an id');
    }
    if (!Number.isFinite(eventTimestamp) || eventTimestamp <= 0) {
      throw new Error(`reading-state projection event ${eventId} has invalid timestamp`);
    }
    const rawCommitOrder = row.commit_order ?? row.rowid;
    const commitOrder = rawCommitOrder == null ? rowIndex + 1 : Number(rawCommitOrder);
    if (!Number.isSafeInteger(commitOrder) || commitOrder <= 0) {
      throw new Error(`reading-state projection event ${eventId} has invalid commit order`);
    }

    const seenInEvent = new Set();
    for (const [index, rawProjection] of payload.readingStatuses.entries()) {
      const projection = normalizeProjection(
        rawProjection,
        row.user_id,
        `event ${row.id} readingStatuses[${index}]`,
      );
      const key = JSON.stringify([projection.userId, projection.businessDate]);
      if (seenInEvent.has(key)) {
        throw new Error(`duplicate reading-status projection in event ${row.id}: ${projection.businessDate}`);
      }
      seenInEvent.add(key);
      if (normalizedOldestRetainedDate
        && projection.businessDate < normalizedOldestRetainedDate) {
        expiredProjectionCount += 1;
        continue;
      }

      const candidate = {
        ...projection,
        eventId,
        eventTimestamp,
        commitOrder,
      };
      const current = latestByTarget.get(key);
      if (!current
        || candidate.eventTimestamp > current.eventTimestamp
        || (candidate.eventTimestamp === current.eventTimestamp
          && candidate.commitOrder > current.commitOrder)) {
        latestByTarget.set(key, candidate);
      }
    }
  }

  return {
    projections: [...latestByTarget.values()],
    unreconstructable,
    expiredProjectionCount,
  };
}

export async function reconcileReadingStatusProjections({
  runtimeDb,
  dataDir = DATA_DIR,
  readStatus = readExistingStatus,
  writeStatus = writeAndVerifyStatus,
  oldestRetainedDate = null,
} = {}) {
  if (!runtimeDb) throw new Error('runtimeDb is required');

  const rows = runtimeDb.prepare(`
    SELECT rowid AS commit_order, id, user_id, payload_json, timestamp
    FROM reading_state_events
    ORDER BY timestamp ASC, commit_order ASC
  `).all();
  const { projections, unreconstructable, expiredProjectionCount } = buildProjectionPlan(rows, {
    oldestRetainedDate,
  });

  let writtenCount = 0;
  let unchangedCount = 0;
  const users = new Set();
  for (const projection of projections) {
    users.add(projection.userId);
    const filePath = statusFilePath(dataDir, projection.userId, projection.businessDate);
    const current = await readStatus(filePath);
    if (statusesEqual(current, projection.status)) {
      unchangedCount += 1;
      continue;
    }
    await writeStatus(filePath, projection.status);
    writtenCount += 1;
  }

  return {
    checkedEvents: rows.length,
    projectedCount: projections.length,
    writtenCount,
    unchangedCount,
    unreconstructable,
    expiredProjectionCount,
    totalUsers: users.size,
  };
}

export async function rebuildReadingStatusFromEvents(options = {}) {
  const runtimeDb = options.runtimeDb || await getRuntimeDb();
  let retentionBusinessDate = options.retentionBusinessDate;
  let oldestRetainedDate = options.oldestRetainedDate;
  if (oldestRetainedDate === undefined) {
    const { resolveRecentBusinessDateRange } = await import('../../repositories/checkin-repository.js');
    const range = await resolveRecentBusinessDateRange(2);
    retentionBusinessDate = normalizeBusinessDate(range.businessDate, 'retention window');
    oldestRetainedDate = shiftOperationalDate(retentionBusinessDate, -1);
  }
  const result = await reconcileReadingStatusProjections({
    ...options,
    runtimeDb,
    oldestRetainedDate,
  });
  return {
    ...result,
    retentionBusinessDate: retentionBusinessDate || null,
    oldestRetainedDate: oldestRetainedDate || null,
  };
}

export default {
  rebuildReadingStatusFromEvents,
  reconcileReadingStatusProjections,
};
