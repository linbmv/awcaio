// WhatsApp 消息存储仓库：消息保存、查询、清理
import {
  fs, path, fsSync,
  writeJSON,
  normalizeTimestamp,
  DATA_DIR,
} from './_shared.js';
import {
  resolveOperationalDayWindow,
  shiftOperationalDate,
} from '../domain/checkin/recompute-service.js';

async function resolveRecentBusinessDateRangeLocal(days = 2) {
  const { resolveRecentBusinessDateRange } = await import('./checkin-repository.js');
  return resolveRecentBusinessDateRange(days);
}

async function saveWhatsAppMessage(message) {
  try {
    const messagesFile = path.join(DATA_DIR, 'whatsapp-messages.json');
    let messages = [];

    if (fsSync.existsSync(messagesFile)) {
      const content = await fs.readFile(messagesFile, 'utf-8');
      messages = JSON.parse(content);
    }

    messages.push({
      id: message.id || Date.now().toString(),
      chatId: message.chatId,
      from: message.from,
      message: message.message,
      timestamp: normalizeTimestamp(message.timestamp) ?? Date.now(),
      mentionedUsers: message.mentionedUsers || [],
      raw: message.raw || null
    });

    await writeJSON(messagesFile, messages);
    return { success: true, messageId: message.id };
  } catch (error) {
    console.error('保存WhatsApp消息失败:', error);
    throw error;
  }
}

async function saveWhatsAppMessages(messages) {
  try {
    const messagesFile = path.join(DATA_DIR, 'whatsapp-messages.json');
    let existingMessages = [];

    if (fsSync.existsSync(messagesFile)) {
      const content = await fs.readFile(messagesFile, 'utf-8');
      existingMessages = JSON.parse(content);
    }

    const existingIds = new Set(existingMessages.map(m => m.id));
    const newMessages = messages.filter(m => !existingIds.has(m.id));

    if (newMessages.length > 0) {
      existingMessages.push(...newMessages.map(m => ({
        id: m.id || Date.now().toString(),
        chatId: m.chatId,
        from: m.from,
        message: m.message,
        timestamp: normalizeTimestamp(m.timestamp) ?? Date.now(),
        mentionedUsers: m.mentionedUsers || [],
        raw: m.raw || null
      })));

      await writeJSON(messagesFile, existingMessages);
    }

    return { success: true, saved: newMessages.length, total: existingMessages.length };
  } catch (error) {
    console.error('批量保存WhatsApp消息失败:', error);
    throw error;
  }
}

async function getWhatsAppMessages(filters = {}) {
  try {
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
  } catch (error) {
    console.error('获取WhatsApp消息失败:', error);
    return [];
  }
}

async function cleanupOldMessages() {
  try {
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

    const deletedCount = originalCount - recentMessages.length;
    console.log(`🗑️ 清理了 ${deletedCount} 条超出最近两个业务日的消息`);

    return { success: true, deletedCount };
  } catch (error) {
    console.error('清理旧消息失败:', error);
    return { success: false, error: error.message };
  }
}

async function cleanupMessagesBeforeTimestamp(chatId, beforeTimestamp) {
  try {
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
