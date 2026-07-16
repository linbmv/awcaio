import { randomUUID } from 'crypto';
import { getRuntimeDb } from '../runtime-db.js';
import { normalizeReadingStateEvent } from '../domain/checkin/reading-state-event-model.js';
import { normalizeTimestamp } from '../utils/normalize-timestamp.js';

// 读经状态事件仓储（SQLite）。
// 事实源为 reading_state_events 表；历史 JSON 已由启动迁移一次性导入，不再写入。
// list/append 的签名、过滤与排序语义与旧 JSON 实现保持一致。

function rowToEvent(row) {
  if (!row) return null;
  return normalizeReadingStateEvent({
    id: row.id,
    userId: row.user_id,
    action: row.action,
    state: safeParse(row.state_json, {}),
    payload: safeParse(row.payload_json, {}),
    source: row.source,
    timestamp: row.timestamp,
    createdAt: row.created_at,
    businessDate: row.business_date,
    operatorId: row.operator_id,
    operatorRole: row.operator_role,
    recordId: row.record_id,
    final: row.final === 1,
  });
}

function safeParse(text, fallback) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : fallback;
  } catch {
    return fallback;
  }
}

export async function listReadingStateEvents(filters = {}) {
  const db = await getRuntimeDb();
  const conditions = [];
  const params = [];
  if (filters.userId) {
    conditions.push('user_id = ?');
    params.push(String(filters.userId));
  }
  if (filters.final === true) {
    conditions.push('final = 1');
  }
  if (filters.businessDate) {
    conditions.push("COALESCE(business_date, '') = ?");
    params.push(String(filters.businessDate));
  }
  if (filters.fromTimestamp) {
    conditions.push('timestamp >= ?');
    params.push(Number(filters.fromTimestamp));
  }
  if (filters.toTimestamp) {
    conditions.push('timestamp <= ?');
    params.push(Number(filters.toTimestamp));
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT * FROM reading_state_events ${where}
    ORDER BY timestamp ASC, id ASC
  `).all(...params);
  return rows.map(rowToEvent).filter(Boolean);
}

// 事务内插入：由调用方（applyReadingStateMutationTx 或独立 append）管理事务，
// 本函数不得自行 BEGIN/COMMIT。
// 仅当新事件 final=true 且有业务日时，才将同 (user_id, business_date) 旧 final 置 false；
// final=false 的事件不影响既有 final（uq_rse_final_per_day 唯一索引兜底双 final）。
export function insertReadingStateEventInTx(db, event = {}, config = {}) {
  const timestamp = normalizeTimestamp(event?.timestamp) ?? Date.now();
  const nextEvent = normalizeReadingStateEvent({
    ...event,
    id: event?.id || randomUUID(),
    timestamp,
    createdAt: event?.createdAt || new Date(timestamp).toISOString(),
    final: event?.final !== false,
  }, config);

  if (!nextEvent) {
    throw new Error('invalid_reading_state_event');
  }

  if (nextEvent.final && nextEvent.userId && nextEvent.businessDate) {
    db.prepare(`
      UPDATE reading_state_events SET final = 0
      WHERE user_id = ? AND business_date = ? AND final = 1 AND id != ?
    `).run(nextEvent.userId, nextEvent.businessDate, nextEvent.id);
  }

  db.prepare(`
    INSERT INTO reading_state_events(
      id, user_id, action, state_json, payload_json, source, timestamp, created_at,
      business_date, operator_id, operator_role, record_id, final
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    nextEvent.id,
    nextEvent.userId,
    nextEvent.action,
    JSON.stringify(nextEvent.state || {}),
    JSON.stringify(nextEvent.payload || {}),
    nextEvent.source,
    nextEvent.timestamp,
    nextEvent.createdAt,
    nextEvent.businessDate,
    nextEvent.operatorId,
    nextEvent.operatorRole,
    nextEvent.recordId,
    nextEvent.final ? 1 : 0,
  );

  return nextEvent;
}

export async function appendReadingStateEvent(event = {}, config = {}) {
  const db = await getRuntimeDb();
  let result;
  db.exec('BEGIN IMMEDIATE');
  try {
    result = insertReadingStateEventInTx(db, event, config);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  }
  return result;
}

export default {
  listReadingStateEvents,
  appendReadingStateEvent,
};
