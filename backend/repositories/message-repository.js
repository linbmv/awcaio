// WhatsApp 消息存储仓库：消息保存、查询、清理
import {
  fs, path, fsSync,
  writeJSON,
  normalizeTimestamp,
  DATA_DIR,
} from './_shared.js';
import { getRuntimeDb } from '../runtime-db.js';
import {
  resolveOperationalDayWindow,
  shiftOperationalDate,
} from '../domain/checkin/recompute-service.js';

async function resolveRecentBusinessDateRangeLocal(days = 2) {
  const { resolveRecentBusinessDateRange } = await import('./checkin-repository.js');
  return resolveRecentBusinessDateRange(days);
}

async function openRuntimeDb() {
  try {
    return await getRuntimeDb();
  } catch {
    return null;
  }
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
  if (!runtimeDb) return null;

  const insert = runtimeDb.prepare(`
    INSERT OR IGNORE INTO whatsapp_messages(id, chat_id, from_json, message, ts, mentioned_users_json, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  let saved = 0;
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

  const totalRow = runtimeDb.prepare('SELECT COUNT(*) as count FROM whatsapp_messages').get();
  return { success: true, saved, total: Number(totalRow?.count) || 0 };
}

async function readMessagesFromRuntimeDb(filters = {}) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return null;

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

async function cleanupRuntimeMessages() {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return null;
  const { config, businessDate } = await resolveRecentBusinessDateRangeLocal(2);
  const retentionStart = resolveOperationalDayWindow(shiftOperationalDate(businessDate, -1), config).windowStart;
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
  if (!runtimeDb) return null;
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
  let existingMessages = [];

  if (fsSync.existsSync(messagesFile)) {
    const content = await fs.readFile(messagesFile, 'utf-8');
    existingMessages = JSON.parse(content);
  }

  const existingIds = new Set(existingMessages.map(m => m.id));
  const newMessages = messages.filter(m => !existingIds.has(m.id));

  if (newMessages.length > 0) {
    existingMessages.push(...newMessages.map(normalizeStoredMessage));
    await writeJSON(messagesFile, existingMessages);
  }

  return { success: true, saved: newMessages.length, total: existingMessages.length };
}

async function readMessagesJson(filters = {}) {
  const messagesFile = path.join(DATA_DIR, 'whatsapp-messages.json');

  if (!fsSync.existsSync(messagesFile)) {
    return [];
  }

  const content = await fs.readFile(messagesFile, 'utf-8');
  let messages = JSON.parse(content);

  messages = messages.map(m => ({
    ...m,
    timestamp: normalizeTimestamp(m.timestamp) ?? Date.now()
  }));

  if (filters.chatId) {
    messages = messages.filter(m => m.chatId === filters.chatId);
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

  if (fromMs !== null || toMs !== null) {
    if (fromMs !== null) {
      messages = messages.filter(m => m.timestamp >= fromMs);
    }
    if (toMs !== null) {
      messages = messages.filter(m => m.timestamp <= toMs);
    }
  } else {
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    messages = messages.filter(m =>
      typeof m.timestamp === 'number' && m.timestamp >= oneDayAgo
    );
  }

  if (filters.limit) {
    const limit = parseInt(filters.limit, 10);
    if (Number.isFinite(limit) && limit > 0) {
      messages = messages.slice(-limit);
    }
  }

  return messages;
}

async function cleanupMessagesJson() {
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

  const { config, businessDate } = await resolveRecentBusinessDateRangeLocal(2);
  const retentionStart = resolveOperationalDayWindow(shiftOperationalDate(businessDate, -1), config).windowStart;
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
async function saveWhatsAppMessage(message) {
  try {
    const saveResult = await saveMessagesToRuntimeDb([message]);
    await saveMessagesJson([message]);
    return { success: true, messageId: message.id, saved: saveResult?.saved ?? 1 };
  } catch (error) {
    console.error('保存WhatsApp消息失败:', error);
    throw error;
  }
}

async function saveWhatsAppMessages(messages) {
  try {
    const runtimeResult = await saveMessagesToRuntimeDb(messages);
    const jsonResult = await saveMessagesJson(messages);
    return runtimeResult || jsonResult;
  } catch (error) {
    console.error('批量保存WhatsApp消息失败:', error);
    throw error;
  }
}

async function getWhatsAppMessages(filters = {}) {
  try {
    const runtimeMessages = await readMessagesFromRuntimeDb(filters);
    if (Array.isArray(runtimeMessages)) {
      return runtimeMessages;
    }
    return await readMessagesJson(filters);
  } catch (error) {
    console.error('获取WhatsApp消息失败:', error);
    return [];
  }
}

async function cleanupOldMessages() {
  try {
    const runtimeResult = await cleanupRuntimeMessages();
    const jsonResult = await cleanupMessagesJson();
    const deletedCount = Math.max(Number(runtimeResult?.deletedCount) || 0, Number(jsonResult?.deletedCount) || 0);
    console.log(`🗑️ 清理了 ${deletedCount} 条超出最近两个业务日的消息`);
    return { success: true, deletedCount };
  } catch (error) {
    console.error('清理旧消息失败:', error);
    return { success: false, error: error.message };
  }
}

async function cleanupMessagesBeforeTimestamp(chatId, beforeTimestamp) {
  try {
    const runtimeResult = await cleanupRuntimeMessagesBeforeTimestamp(chatId, beforeTimestamp);
    const jsonResult = await cleanupMessagesJsonBeforeTimestamp(chatId, beforeTimestamp);
    return {
      success: true,
      deletedCount: Math.max(Number(runtimeResult?.deletedCount) || 0, Number(jsonResult?.deletedCount) || 0)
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
  cleanupOldMessages,
  cleanupMessagesBeforeTimestamp,
};
