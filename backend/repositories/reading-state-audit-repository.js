import { randomUUID } from 'crypto';
import { getRuntimeDb } from '../runtime-db.js';
import { normalizeTimestamp } from '../utils/normalize-timestamp.js';

// 读经状态审计仓储（SQLite）。
// 保留旧 JSON 实现的语义：全局最多 5000 条，按 timestamp 降序（同时间戳按 id 降序）返回。
// 裁剪在插入的同一事务内按 (timestamp, id) 稳定排序执行。

const AUDIT_RETENTION_LIMIT = 5000;

function safeParse(text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function rowToEntry(row) {
  if (!row) return null;
  const entry = {
    id: row.id,
    userId: row.user_id,
    action: row.action || undefined,
    source: row.source || undefined,
    timestamp: row.timestamp,
    createdAt: row.created_at,
    businessDate: row.business_date,
    eventId: row.event_id,
    recordId: row.record_id,
    previousState: safeParse(row.previous_state_json),
    nextState: safeParse(row.next_state_json),
    reason: row.reason,
    operatorId: row.operator_id,
    operatorRole: row.operator_role,
  };
  // 与旧 JSON 结构一致：action/source 缺失时不携带 undefined 字段
  if (entry.action === undefined) delete entry.action;
  if (entry.source === undefined) delete entry.source;
  return entry;
}

export async function listReadingStateAuditEntries(filters = {}) {
  const db = await getRuntimeDb();
  const conditions = [];
  const params = [];
  if (filters.userId) {
    conditions.push('user_id = ?');
    params.push(String(filters.userId));
  }
  if (filters.action) {
    conditions.push("COALESCE(action, '') = ?");
    params.push(String(filters.action));
  }
  if (filters.source) {
    conditions.push("COALESCE(source, '') = ?");
    params.push(String(filters.source));
  }
  // 按记录/业务日过滤（第七轮 P3）：累计判定的日初还原只需同日
  // 已 applied 记录对应的审计行，避免全历史加载。空数组视为
  // 未提供该过滤（调用方仍按 recordId 内存核对）。
  if (Array.isArray(filters.recordIds) && filters.recordIds.length > 0) {
    const recordIds = [...new Set(filters.recordIds.map(id => String(id)).filter(Boolean))];
    if (recordIds.length > 0) {
      conditions.push(`record_id IN (${recordIds.map(() => '?').join(', ')})`);
      params.push(...recordIds);
    }
  }
  if (filters.businessDate) {
    conditions.push('business_date = ?');
    params.push(String(filters.businessDate));
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT * FROM reading_state_audit ${where}
    ORDER BY timestamp DESC, id DESC
  `).all(...params);
  return rows.map(rowToEntry).filter(Boolean);
}

// 事务内插入 + 同事务稳定裁剪；不得自行 BEGIN/COMMIT。
export function insertReadingStateAuditEntryInTx(db, entry = {}) {
  const timestamp = normalizeTimestamp(entry?.timestamp) ?? Date.now();
  const nextEntry = {
    ...entry,
    id: entry?.id || randomUUID(),
    timestamp,
    createdAt: entry?.createdAt || new Date(timestamp).toISOString(),
  };
  const userId = String(nextEntry?.userId || '').trim();
  if (!userId) {
    throw new Error('invalid_reading_state_audit_entry');
  }

  db.prepare(`
    INSERT INTO reading_state_audit(
      id, user_id, action, source, timestamp, created_at, business_date,
      event_id, record_id, previous_state_json, next_state_json, reason, operator_id, operator_role
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(nextEntry.id),
    userId,
    nextEntry.action ? String(nextEntry.action) : null,
    nextEntry.source ? String(nextEntry.source) : null,
    nextEntry.timestamp,
    nextEntry.createdAt,
    nextEntry.businessDate ? String(nextEntry.businessDate) : null,
    nextEntry.eventId ? String(nextEntry.eventId) : null,
    nextEntry.recordId ? String(nextEntry.recordId) : null,
    nextEntry.previousState != null ? JSON.stringify(nextEntry.previousState) : null,
    nextEntry.nextState != null ? JSON.stringify(nextEntry.nextState) : null,
    nextEntry.reason ? String(nextEntry.reason) : null,
    nextEntry.operatorId ? String(nextEntry.operatorId) : null,
    nextEntry.operatorRole ? String(nextEntry.operatorRole) : null,
  );

  db.prepare(`
    DELETE FROM reading_state_audit WHERE id IN (
      SELECT id FROM reading_state_audit
      ORDER BY timestamp DESC, id DESC
      LIMIT -1 OFFSET ?
    )
  `).run(AUDIT_RETENTION_LIMIT);

  return nextEntry;
}

export async function appendReadingStateAuditEntry(entry = {}) {
  const db = await getRuntimeDb();
  let result;
  db.exec('BEGIN IMMEDIATE');
  try {
    result = insertReadingStateAuditEntryInTx(db, entry);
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
  listReadingStateAuditEntries,
  appendReadingStateAuditEntry,
};
