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
  if (filters.id) {
    conditions.push('id = ?');
    params.push(String(filters.id));
  }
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

  // disp- 确定化处置审计豁免 5000 条裁剪（双模第三轮 P0-2）：
  // 执行凭证被裁掉会使 uncertain 核实失去完整性；处置量级小，
  // 保留期随处置账本 365 天口径人工/后续清理，不在此截断。
  db.prepare(`
    DELETE FROM reading_state_audit WHERE id NOT LIKE 'disp-%' AND id IN (
      SELECT id FROM reading_state_audit WHERE id NOT LIKE 'disp-%'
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
    // 确定化 id 幂等去重（双模第二轮 C-P1-2）：id 为主键唯一
    // 约束，同 id 重试（审计已落、账本确认失败后补写/并发重试）
    // 返回既有行，不重复插入；同 id 属其他用户是冲突、照抛。
    const isUniqueConflict = /UNIQUE constraint failed/i.test(String(error?.message || ''));
    if (isUniqueConflict && entry?.id) {
      const row = db.prepare('SELECT * FROM reading_state_audit WHERE id = ?')
        .get(String(entry.id));
      const existing = rowToEntry(row);
      // ID 冲突全字段比对（双模第三轮 N-P1-3）：同 id 同用户但
      // 业务内容不同不是幂等重试，是冲突，照抛不冒领既有行。
      // timestamp/createdAt 为写入时刻、重试可不同，不参与比对。
      const sameField = (a, b) => String(a ?? '') === String(b ?? '');
      const sameState = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
      if (existing
        && sameField(existing.userId, entry.userId)
        && sameField(existing.action, entry.action)
        && sameField(existing.source, entry.source)
        && sameField(existing.businessDate, entry.businessDate)
        && sameField(existing.eventId, entry.eventId)
        && sameField(existing.recordId, entry.recordId)
        && sameState(existing.previousState, entry.previousState)
        && sameState(existing.nextState, entry.nextState)
        && sameField(existing.reason, entry.reason)
        && sameField(existing.operatorId, entry.operatorId)
        && sameField(existing.operatorRole, entry.operatorRole)) {
        return existing;
      }
      if (existing) {
        throw Object.assign(
          new Error('reading_state_audit_id_conflict'),
          { code: 'READING_STATE_AUDIT_ID_CONFLICT', cause: error },
        );
      }
    }
    throw error;
  }
  return result;
}

// 处置凭证保留期（第五轮 C-P0-2）：disp- 审计豁免 5000 裁剪
// 但不永久保留——与处置账本 365 天同口径到期清理，核实窗口
// 内凭证必达、窗口外随账本一并到期。事件凭证同事务清理。
export const DISPOSITION_CREDENTIAL_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
export async function pruneExpiredDispositionCredentials({
  now = Date.now(), protectedDispositionIds = [],
} = {}) {
  const db = await getRuntimeDb();
  const cutoff = now - DISPOSITION_CREDENTIAL_RETENTION_MS;
  // 凭证清理与账本生命周期绑定（第六轮 C-P0-2）：仍被非终态
  // 账本条目引用的 dispositionId 凭证永不按自身时间单独删除，
  // 否则核实路径双空误判未执行重复执行。调用方（muse 路由
  // 清理链）扫描账本传入受保护 id；账本条目到期隔离/删除后
  // 下一轮清理才释放凭证。
  const protectedIds = [...new Set((Array.isArray(protectedDispositionIds)
    ? protectedDispositionIds : []).map(id => String(id)).filter(Boolean))];
  const auditProtected = protectedIds.flatMap(id => [
    `disp-audit:${id}`, `disp-state-audit:${id}`,
  ]);
  const eventProtected = protectedIds.map(id => `disp-state:${id}`);
  const notIn = ids => (ids.length
    ? ` AND id NOT IN (${ids.map(() => '?').join(', ')})` : '');
  db.exec('BEGIN IMMEDIATE');
  try {
    const audit = db.prepare(
      `DELETE FROM reading_state_audit WHERE id LIKE 'disp-%' AND timestamp < ?${notIn(auditProtected)}`,
    ).run(cutoff, ...auditProtected);
    const events = db.prepare(
      `DELETE FROM reading_state_events WHERE id LIKE 'disp-state:%' AND timestamp < ?${notIn(eventProtected)}`,
    ).run(cutoff, ...eventProtected);
    db.exec('COMMIT');
    return {
      auditRemoved: Number(audit?.changes) || 0,
      eventRemoved: Number(events?.changes) || 0,
    };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 原错误优先 */ }
    throw error;
  }
}

export default {
  listReadingStateAuditEntries,
  appendReadingStateAuditEntry,
  pruneExpiredDispositionCredentials,
};
