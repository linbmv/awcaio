// WhatsApp 消息存储仓库：消息保存、查询、清理
import {
  fs, path, fsSync,
  writeJSON,
  normalizeTimestamp,
  DATA_DIR,
} from './_shared.js';
import { randomUUID } from 'node:crypto';
import { updateJSON } from '../data-store.js';
import { getRuntimeDb } from '../runtime-db.js';
import { resolveOperationalDayWindow } from '../domain/checkin/recompute-service.js';
import { MESSAGE_RETENTION_BUSINESS_DAYS } from '../retention-policy.js';

// 默认值保持旧口径 2，不随保留期延长而静默变宽；当前唯一调用者
// resolveMessageRetentionStart 显式传入 MESSAGE_RETENTION_BUSINESS_DAYS，
// 无无参调用者（grep resolveRecentBusinessDateRangeLocal 可证）。
async function resolveRecentBusinessDateRangeLocal(days = 2) {
  const { resolveRecentBusinessDateRange } = await import('./checkin-repository.js');
  return resolveRecentBusinessDateRange(days);
}

// 保留起点：含当前业务日在内 MESSAGE_RETENTION_BUSINESS_DAYS 个业务日，
// 即 (当前业务日 - (保留天数 - 1)) 的窗口起点。DB 与 JSON 兼容副本共用同一值。
async function resolveMessageRetentionStart() {
  const { config, startDate } = await resolveRecentBusinessDateRangeLocal(MESSAGE_RETENTION_BUSINESS_DAYS);
  return resolveOperationalDayWindow(startDate, config).windowStart;
}

async function openRuntimeDb() {
  return await getRuntimeDb();
}

function normalizeStoredMessage(message = {}) {
  return {
    // 首次持久化生成稳定唯一内部标识（Astra P1-4）：无原消息 id
    // 时用 internal:<uuid>，不再用时间戳（同毫秒碰撞、非唯一）；
    // 调用方须只 normalize 一次并共用结果，DB 与 JSON 副本同 id。
    id: message.id || `internal:${randomUUID()}`, 
    chatId: message.chatId,
    from: message.from,
    message: message.message,
    timestamp: normalizeTimestamp(message.timestamp) ?? Date.now(),
    mentionedUsers: message.mentionedUsers || [],
    raw: message.raw || null,
  };
}

function mapRuntimeMessage(row = {}) {
  return {
    id: row.id,
    chatId: row.chat_id,
    from: row.from_json ? JSON.parse(row.from_json) : {},
    message: row.message,
    timestamp: Number(row.ts) || Date.now(),
    mentionedUsers: row.mentioned_users_json ? JSON.parse(row.mentioned_users_json) : [],
    raw: row.raw_json ? JSON.parse(row.raw_json) : null,
  };
}

// 编辑顺序判定（第九轮 R8-P1-1、第十轮 R10-P1-2）：新编辑
// 摘要已见（当前或历史）或上游编辑时间早于已存编辑时间，
// 判旧编辑重放拒绝覆盖；摘要绑定编辑版本（上游编辑时间）
// +内容，A→B→A 版本不同不误判。无摘要/无时间的存量行
// 按旧口径接受（无法证明乱序）。拒绝判定必须返回调用方
// （rejectedEdits），mapper 据此跳过编排器，流水与记录
// 不分叉。
function editSupersedes(existingRaw, nextRaw) {
  // fetch marker 原日由未知转已知（第十四轮 C-P0-7）：
  // 同 editHash 重存不是旧编辑重放，须接受以移回原日。
  if (existingRaw?.originalDayUnknown === true
    && Number.isFinite(nextRaw?.originalTimestamp)) return true;
  if (!existingRaw?.edited || !nextRaw?.editHash) return true;
  const seen = [existingRaw.editHash,
    ...(Array.isArray(existingRaw.editSeenHashes)
      ? existingRaw.editSeenHashes : [])];
  if (seen.includes(nextRaw.editHash)) return false;
  if (Number.isFinite(existingRaw.editTimestamp)
    && Number.isFinite(nextRaw.editTimestamp)
    && nextRaw.editTimestamp < existingRaw.editTimestamp) return false;
  return true;
}
// 拒绝条目形态（第十一轮 R10-P1-2）：除 id/原因外带
// 内容是否与当前流水不同、双方编辑时间，mapper 据此
// 判断无版本/同版本拒绝是否须落 gate 可见证据；不带
// 正文原文。
function rejectedEditEntry(message, existingMessage, existingRaw) {
  return {
    id: message.id,
    reason: 'stale_or_replayed_edit',
    contentDiffers: String(existingMessage ?? '')
      !== String(message.message ?? ''),
    editTimestamp: Number.isFinite(message.raw?.editTimestamp)
      ? message.raw.editTimestamp : null,
    existingEditTimestamp: Number.isFinite(existingRaw?.editTimestamp)
      ? existingRaw.editTimestamp : null,
  };
}
function mergedEditRaw(existingRaw, nextRaw) {
  const seen = [existingRaw?.editHash,
    ...(Array.isArray(existingRaw?.editSeenHashes)
      ? existingRaw.editSeenHashes : [])]
    .filter(hash => hash && hash !== nextRaw?.editHash);
  return { ...nextRaw, editSeenHashes: [...new Set(seen)].slice(-20) };
}

async function saveMessagesToRuntimeDb(messages = []) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) throw new Error('runtime_db_unavailable');

  // 编辑更新（第八轮 R8-P1-1）：raw.edited=true 的行按 id
  // 更新正文与 raw（已知无正文编辑落空正文+已知类型），
  // 保留原 ts/chat/from 不漂移业务日；普通重放（无 edited
  // 标记）仍 INSERT OR IGNORE，不以旧文本覆盖编辑后形态。
  // 例外（第十四轮 C-P0-7）：fetch 编辑 marker 带
  // raw.originalTimestamp 时 ts 以原行时间为准——marker
  // 先以编辑日落库（原行查不到）、后来查到原行重存时
  // 须移回原业务日，不得停在编辑日。
  const insert = runtimeDb.prepare(`
    INSERT INTO whatsapp_messages(id, chat_id, from_json, message, ts, mentioned_users_json, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      message = excluded.message,
      raw_json = excluded.raw_json,
      ts = CASE
        WHEN json_extract(excluded.raw_json, '$.originalTimestamp')
          IS NOT NULL
        THEN CAST(json_extract(
          excluded.raw_json, '$.originalTimestamp') AS INTEGER)
        ELSE whatsapp_messages.ts
      END
    WHERE json_extract(excluded.raw_json, '$.edited') = 1
  `);
  const selectRaw = runtimeDb.prepare(
    'SELECT message, raw_json FROM whatsapp_messages WHERE id = ?',
  );

  let saved = 0;
  const rejectedEdits = [];
  runtimeDb.exec('BEGIN IMMEDIATE');
  try {
    for (const rawMessage of messages) {
      const message = normalizeStoredMessage(rawMessage);
      if (message.raw?.edited === true) {
        const existingRow = selectRaw.get(String(message.id));
        const existingRaw = existingRow?.raw_json
          ? JSON.parse(existingRow.raw_json) : null;
        if (existingRow && !editSupersedes(existingRaw, message.raw)) {
          rejectedEdits.push(rejectedEditEntry(
            message, existingRow.message, existingRaw,
          ));
          continue;
        }
        if (existingRow) message.raw = mergedEditRaw(existingRaw, message.raw);
      }
      const result = insert.run(
        String(message.id),
        String(message.chatId || ''),
        JSON.stringify(message.from || {}),
        String(message.message || ''),
        Number(message.timestamp) || Date.now(),
        JSON.stringify(message.mentionedUsers || []),
        JSON.stringify(message.raw || null)
      );
      if (Number(result?.changes) > 0) {
        saved += 1;
      }
    }
    runtimeDb.exec('COMMIT');
  } catch (error) {
    runtimeDb.exec('ROLLBACK');
    throw error;
  }

  const totalRow = runtimeDb.prepare('SELECT COUNT(*) as count FROM whatsapp_messages').get();
  return {
    success: true, saved, total: Number(totalRow?.count) || 0,
    rejectedEdits,
  };
}

async function readMessagesFromRuntimeDb(filters = {}) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) throw new Error('runtime_db_unavailable');

  const conditions = [];
  const values = [];

  if (filters.chatId) {
    conditions.push('chat_id = ?');
    values.push(filters.chatId);
  }

  let fromMs = null;
  let toMs = null;
  if (filters.fromTimestamp !== undefined) {
    fromMs = normalizeTimestamp(filters.fromTimestamp);
  } else if (filters.fromDate) {
    fromMs = normalizeTimestamp(filters.fromDate);
  }
  if (filters.toTimestamp !== undefined) {
    toMs = normalizeTimestamp(filters.toTimestamp);
  } else if (filters.toDate) {
    toMs = normalizeTimestamp(filters.toDate);
  }

  if (fromMs !== null) {
    conditions.push('ts >= ?');
    values.push(fromMs);
  }
  if (toMs !== null) {
    conditions.push('ts <= ?');
    values.push(toMs);
  }

  if (fromMs === null && toMs === null) {
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    conditions.push('ts >= ?');
    values.push(oneDayAgo);
  }

  const limit = Number(filters.limit);
  const sql = `
    SELECT id, chat_id, from_json, message, ts, mentioned_users_json, raw_json
    FROM whatsapp_messages
    ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY ts ASC
    ${Number.isFinite(limit) && limit > 0 ? `LIMIT ${Math.floor(limit)}` : ''}
  `;

  return runtimeDb.prepare(sql).all(...values).map(mapRuntimeMessage);
}

async function readMessageHistoryFromRuntimeDb({ chatId, limit = 100 } = {}) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) throw new Error('runtime_db_unavailable');

  const normalizedChatId = typeof chatId === 'string' ? chatId.trim() : '';
  const normalizedLimit = Math.min(500, Math.max(1, Math.floor(Number(limit) || 100)));
  const whereClause = normalizedChatId ? 'WHERE chat_id = ?' : '';
  const values = normalizedChatId ? [normalizedChatId] : [];

  const totalRow = runtimeDb.prepare(`
    SELECT COUNT(*) AS count
    FROM whatsapp_messages
    ${whereClause}
  `).get(...values);
  const rows = runtimeDb.prepare(`
    SELECT id, chat_id, from_json, message, ts, mentioned_users_json, raw_json
    FROM whatsapp_messages
    ${whereClause}
    ORDER BY ts DESC, id DESC
    LIMIT ?
  `).all(...values, normalizedLimit);

  return {
    total: Number(totalRow?.count) || 0,
    messages: rows.map(mapRuntimeMessage),
  };
}

async function cleanupRuntimeMessages(retentionStart) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) throw new Error('runtime_db_unavailable');
  const beforeRow = runtimeDb.prepare('SELECT COUNT(*) as count FROM whatsapp_messages').get();
  runtimeDb.prepare('DELETE FROM whatsapp_messages WHERE ts < ?').run(retentionStart);
  const afterRow = runtimeDb.prepare('SELECT COUNT(*) as count FROM whatsapp_messages').get();
  return {
    success: true,
    deletedCount: Math.max(0, (Number(beforeRow?.count) || 0) - (Number(afterRow?.count) || 0))
  };
}

async function cleanupRuntimeMessagesBeforeTimestamp(chatId, beforeTimestamp) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) throw new Error('runtime_db_unavailable');
  const threshold = normalizeTimestamp(beforeTimestamp);
  if (threshold == null) {
    return { success: false, error: 'invalid_timestamp' };
  }
  const beforeRow = runtimeDb.prepare('SELECT COUNT(*) as count FROM whatsapp_messages WHERE chat_id = ? AND ts < ?').get(chatId, threshold);
  runtimeDb.prepare('DELETE FROM whatsapp_messages WHERE chat_id = ? AND ts < ?').run(chatId, threshold);
  return { success: true, deletedCount: Number(beforeRow?.count) || 0 };
}

async function saveMessagesJson(messages = []) {
  const messagesFile = path.join(DATA_DIR, 'whatsapp-messages.json');
  let saved = 0;
  let total = 0;
  const rejectedEdits = [];

  // 使用 updateJSON 将读取与写入合并进串行队列，避免并发追加互相覆盖
  await updateJSON(messagesFile, (raw) => {
    const existingMessages = Array.isArray(raw) ? raw : [];
    const byId = new Map(existingMessages.map(m => [m.id, m]));
    saved = 0;
    for (const rawMessage of messages) {
      const message = normalizeStoredMessage(rawMessage);
      const existing = byId.get(message.id);
      if (!existing) {
        existingMessages.push(message);
        byId.set(message.id, message);
        saved += 1;
      } else if (message.raw?.edited === true
        && editSupersedes(existing.raw, message.raw)) {
        // JSON 兼容副本同口径：编辑更新正文/raw，保留原时间；
        // fetch marker 带 originalTimestamp 时移回原业务日
        // （第十四轮，与 sqlite 同口径）；旧编辑重放不覆盖
        // （第九轮 R8-P1-1）。
        existing.message = message.message;
        existing.raw = mergedEditRaw(existing.raw, message.raw);
        if (Number.isFinite(message.raw.originalTimestamp)) {
          existing.timestamp = message.raw.originalTimestamp;
        }
        saved += 1;
      } else if (message.raw?.edited === true) {
        rejectedEdits.push(rejectedEditEntry(
          message, existing.message, existing.raw,
        ));
      }
    }
    total = existingMessages.length;
    return existingMessages;
  }, { defaultValue: [] });

  return { success: true, saved, total, rejectedEdits };
}

async function cleanupMessagesJson(retentionStart) {
  const messagesFile = path.join(DATA_DIR, 'whatsapp-messages.json');

  if (!fsSync.existsSync(messagesFile)) {
    return { success: true, deletedCount: 0 };
  }

  const content = await fs.readFile(messagesFile, 'utf-8');
  const rawMessages = JSON.parse(content);

  const messages = rawMessages.map(m => ({
    ...m,
    timestamp: normalizeTimestamp(m.timestamp) ?? Date.now()
  }));

  const originalCount = messages.length;

  const recentMessages = messages.filter(m =>
    typeof m.timestamp === 'number' && m.timestamp >= retentionStart
  );

  await writeJSON(messagesFile, recentMessages);
  return { success: true, deletedCount: originalCount - recentMessages.length };
}

async function cleanupMessagesJsonBeforeTimestamp(chatId, beforeTimestamp) {
  const messagesFile = path.join(DATA_DIR, 'whatsapp-messages.json');
  if (!fsSync.existsSync(messagesFile)) {
    return { success: true, deletedCount: 0 };
  }
  const content = await fs.readFile(messagesFile, 'utf-8');
  const rawMessages = JSON.parse(content);
  const threshold = normalizeTimestamp(beforeTimestamp);
  if (threshold == null) {
    return { success: false, error: 'invalid_timestamp' };
  }
  let deletedCount = 0;
  const kept = rawMessages.filter(m => {
    const ts = normalizeTimestamp(m.timestamp);
    if (m.chatId === chatId && typeof ts === 'number' && ts < threshold) {
      deletedCount++;
      return false;
    }
    return true;
  });
  if (deletedCount > 0) {
    await writeJSON(messagesFile, kept);
  }
  return { success: true, deletedCount };
}

async function runJsonCompatibilityWrite(task, action) {
  try {
    return await task();
  } catch (error) {
    console.warn(`WhatsApp 消息 JSON 兼容${action}失败，runtime DB 已作为主存储继续:`, error.message);
    return { success: false, error: error.message };
  }
}

async function saveWhatsAppMessage(message) {
  try {
    const normalized = normalizeStoredMessage(message);
    const saveResult = await saveMessagesToRuntimeDb([normalized]);
    const jsonResult = await runJsonCompatibilityWrite(() => saveMessagesJson([normalized]), '写入');
    return { success: true, messageId: normalized.id, saved: saveResult.saved, jsonSaved: jsonResult?.saved || 0, rejectedEdits: saveResult.rejectedEdits || [] };
  } catch (error) {
    console.error('保存WhatsApp消息失败:', error);
    throw error;
  }
}

async function saveWhatsAppMessages(messages) {
  try {
    const normalized = (Array.isArray(messages) ? messages : []).map(normalizeStoredMessage);
    const runtimeResult = await saveMessagesToRuntimeDb(normalized);
    const jsonResult = await runJsonCompatibilityWrite(() => saveMessagesJson(normalized), '写入');
    return {
      ...runtimeResult, jsonSaved: jsonResult?.saved || 0,
      jsonRejectedEdits: jsonResult?.rejectedEdits || [],
    };
  } catch (error) {
    console.error('批量保存WhatsApp消息失败:', error);
    throw error;
  }
}

async function getWhatsAppMessages(filters = {}) {
  try {
    return await readMessagesFromRuntimeDb(filters);
  } catch (error) {
    console.error('获取WhatsApp消息失败:', error);
    throw error;
  }
}

async function getWhatsAppMessageHistory(filters = {}) {
  try {
    return await readMessageHistoryFromRuntimeDb(filters);
  } catch (error) {
    console.error('获取WhatsApp消息历史失败:', error);
    throw error;
  }
}

async function cleanupOldMessages() {
  try {
    const retentionStart = await resolveMessageRetentionStart();
    const runtimeResult = await cleanupRuntimeMessages(retentionStart);
    await runJsonCompatibilityWrite(() => cleanupMessagesJson(retentionStart), '清理');
    const deletedCount = Number(runtimeResult?.deletedCount) || 0;
    console.log(`🗑️ 清理了 ${deletedCount} 条超出最近 ${MESSAGE_RETENTION_BUSINESS_DAYS} 个业务日的消息`);
    return { success: true, deletedCount };
  } catch (error) {
    console.error('清理旧消息失败:', error);
    return { success: false, error: error.message };
  }
}

async function cleanupMessagesBeforeTimestamp(chatId, beforeTimestamp) {
  try {
    // 保留下限：实际删除阈值不得越过保留起点，统计会话传入的近期阈值
    // （如上次报告时间）不能删掉保留期内的消息。DB 与 JSON 共用同一阈值。
    const threshold = normalizeTimestamp(beforeTimestamp);
    if (threshold == null) {
      // 无效阈值绝不删除，更不能把原始未封顶值传给 DB/JSON 删除：
      // 非数字字符串绑入 DELETE ... WHERE ts < ? 会因 SQLite 类型序
      // （INTEGER < TEXT）匹配该群全部消息，违反保留下限。
      return { success: true, deletedCount: 0 };
    }
    const effectiveThreshold = Math.min(threshold, await resolveMessageRetentionStart());
    const runtimeResult = await cleanupRuntimeMessagesBeforeTimestamp(chatId, effectiveThreshold);
    await runJsonCompatibilityWrite(() => cleanupMessagesJsonBeforeTimestamp(chatId, effectiveThreshold), '清理');
    return {
      success: true,
      deletedCount: Number(runtimeResult?.deletedCount) || 0
    };
  } catch (error) {
    console.error('按阈值清理消息失败:', error);
    return { success: false, error: error.message };
  }
}

export {
  saveWhatsAppMessage,
  saveWhatsAppMessages,
  getWhatsAppMessages,
  getWhatsAppMessageHistory,
  cleanupOldMessages,
  cleanupMessagesBeforeTimestamp,
};
