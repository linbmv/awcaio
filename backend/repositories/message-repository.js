// WhatsApp 消息存储仓库：消息保存、查询、清理
import {
  fs, path, fsSync,
  writeJSON,
  normalizeTimestamp,
  DATA_DIR,
} from './_shared.js';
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
    id: message.id || Date.now().toString(),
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

async function saveMessagesToRuntimeDb(messages = []) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) throw new Error('runtime_db_unavailable');

  const insert = runtimeDb.prepare(`
    INSERT OR IGNORE INTO whatsapp_messages(id, chat_id, from_json, message, ts, mentioned_users_json, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  let saved = 0;
  runtimeDb.exec('BEGIN IMMEDIATE');
  try {
    for (const rawMessage of messages) {
      const message = normalizeStoredMessage(rawMessage);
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
  return { success: true, saved, total: Number(totalRow?.count) || 0 };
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

  // 使用 updateJSON 将读取与写入合并进串行队列，避免并发追加互相覆盖
  await updateJSON(messagesFile, (raw) => {
    const existingMessages = Array.isArray(raw) ? raw : [];
    const existingIds = new Set(existingMessages.map(m => m.id));
    const newMessages = messages.filter(m => !existingIds.has(m.id));
    saved = newMessages.length;
    if (newMessages.length > 0) {
      existingMessages.push(...newMessages.map(normalizeStoredMessage));
    }
    total = existingMessages.length;
    return existingMessages;
  }, { defaultValue: [] });

  return { success: true, saved, total };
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
    const saveResult = await saveMessagesToRuntimeDb([message]);
    const jsonResult = await runJsonCompatibilityWrite(() => saveMessagesJson([message]), '写入');
    return { success: true, messageId: message.id, saved: saveResult.saved, jsonSaved: jsonResult?.saved || 0 };
  } catch (error) {
    console.error('保存WhatsApp消息失败:', error);
    throw error;
  }
}

async function saveWhatsAppMessages(messages) {
  try {
    const runtimeResult = await saveMessagesToRuntimeDb(messages);
    const jsonResult = await runJsonCompatibilityWrite(() => saveMessagesJson(messages), '写入');
    return { ...runtimeResult, jsonSaved: jsonResult?.saved || 0 };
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
