// 统一打卡检测引擎
// 提供统一的消息解析、用户解析与保存逻辑，供实时/批量/手动检测复用

// 中文数字映射
const CN_NUM_MAP = {
  '零': 0, '〇': 0, '○': 0,
  '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10
};

/**
 * 中文数字转阿拉伯数字
 */
function chineseToNumber(input) {
  if (!input) return null;
  if (/^\d+$/.test(input)) return parseInt(input, 10);
  if (CN_NUM_MAP[input] !== undefined) return CN_NUM_MAP[input];

  // 处理"十一"、"十二"等
  if (input.startsWith('十')) {
    if (input.length === 1) return 10;
    return 10 + (CN_NUM_MAP[input[1]] || 0);
  }

  // 处理"二十"、"三十"等
  if (input.endsWith('十')) {
    const head = CN_NUM_MAP[input[0]] || 0;
    if (input.length === 2) return head * 10;
    return head * 10 + (CN_NUM_MAP[input[2]] || 0);
  }

  // 处理"二十一"等
  if (input.includes('十')) {
    const [h, t] = input.split('十');
    const head = CN_NUM_MAP[h] || 0;
    const tail = CN_NUM_MAP[t] || 0;
    return head * 10 + tail;
  }

  return null;
}

/**
 * 时间戳标准化
 */
function normalizeTimestamp(ts) {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (typeof ts === 'string') {
    const num = Number(ts);
    if (!Number.isNaN(num) && Number.isFinite(num)) return num;
  }
  const date = new Date(ts);
  const ms = date.getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * 转换为ISO日期格式 YYYY-MM-DD
 */
function toISODate(msOrDateLike) {
  const ms = normalizeTimestamp(msOrDateLike);
  const date = ms !== null ? new Date(ms) : new Date(msOrDateLike);
  return date.toISOString().split('T')[0];
}

/**
 * 标准化WhatsApp JID
 */
function normalizeJid(input) {
  if (!input) return null;
  const value = String(input).trim();
  if (value.includes('@')) return value;
  const digits = value.replace(/\D/g, '');
  return digits ? `${digits}@s.whatsapp.net` : null;
}

/**
 * 检查消息是否包含关键词
 */
function hasKeyword(text, config) {
  const defaultKeywords = ['读经完成', '日读经完成', '天读经完成', '补读完成', '天补读完成', '日补读完成'];
  const userKeywords = Array.isArray(config?.keywords) ? config.keywords : [];
  const keywords = [...new Set([...defaultKeywords, ...userKeywords])];
  const lower = text.toLowerCase();
  return keywords.some(k => lower.includes(String(k).toLowerCase()));
}

/**
 * 解析消息，提取用户名、天数、日期
 * @param {string} message - 消息内容
 * @param {Object} config - 配置对象
 * @returns {Object|null} 解析结果
 */
function parseMessage(message, config = {}) {
  if (!message || typeof message !== 'string') return null;
  if (!hasKeyword(message, config)) return null;

  const result = {
    userName: null,
    days: 1,
    date: null,
    isProxy: false
  };

  const text = message.trim();

  // 提取日期（YYYY-MM-DD / YYYY/MM/DD / MM-DD / MM/DD）
  const dateMatch = text.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2})/);
  if (dateMatch) {
    const raw = dateMatch[1];
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(raw)) {
      const [y, m, d] = raw.replace(/\//g, '-').split('-');
      result.date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    } else {
      const [m, d] = raw.replace(/\//g, '-').split('-');
      const y = new Date().getFullYear();
      result.date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // 提取"读经完成"或"补读完成"前的内容
  const match = text.match(/^(.+?)(读经完成|补读完成)/);
  if (!match) {
    return result; // 只有"读经完成"或"补读完成"，自己当天
  }

  let prefix = match[1].trim();

  // 移除日期部分
  if (dateMatch) {
    prefix = prefix.replace(dateMatch[0], '').trim();
  }

  // 提取天数（支持：今日、X日、X天）
  // "今日" 等同于 "1日"
  if (prefix.includes('今日') || prefix.includes('今天')) {
    result.days = 1;
    prefix = prefix.replace(/今日|今天/g, '').trim();
  } else {
    const daysMatch = prefix.match(/([0-9零一二三四五六七八九十两〇○]+)\s*(日|天)/);
    if (daysMatch) {
      const token = daysMatch[1];
      const days = chineseToNumber(token);
      if (days && days > 0) {
        result.days = days;
      }
      // 移除天数部分，剩余为用户名
      prefix = prefix.replace(daysMatch[0], '').trim();
    }
  }

  // 剩余部分作为用户名
  if (prefix) {
    result.userName = prefix;
    result.isProxy = true;
  }

  return result;
}

/**
 * 解析用户（自己/代打卡）
 * @param {string} senderJid - 发送者JID
 * @param {string} extractedName - 提取的用户名
 * @param {Map} userMap - 用户映射（JID -> user）
 * @param {Object} db - 数据库对象 (可选，用于模糊匹配)
 * @returns {Object} { user, mode }
 */
async function resolveUser(senderJid, extractedName, userMap, db = null) {
  const normalizedSender = normalizeJid(senderJid);
  let found = null;
  let mode = 'self';

  if (extractedName) {
    // 代打卡模式：按姓名查找
    mode = 'proxy';

    // 首先尝试精确匹配
    for (const user of userMap.values()) {
      const candidates = [user.name, user.username, user.nickname].filter(Boolean);
      if (candidates.some(n => String(n).trim() === String(extractedName).trim())) {
        found = user;
        break;
      }
    }

    // 如果精确匹配失败，且提供了数据库实例，则尝试模糊匹配
    if (!found && db) {
      try {
        const allUsers = await db.getUsers();
        for (const user of allUsers) {
          if (user.name && user.name.length >= 2) {
            // 检查extractedName是否是user.name的子串（至少2个连续字符）
            if (user.name.toLowerCase().includes(extractedName.toLowerCase())) {
              found = user;
              break;
            }
            // 检查user.name是否是extractedName的子串（至少2个连续字符）
            if (extractedName.toLowerCase().includes(user.name.toLowerCase())) {
              found = user;
              break;
            }
          }
        }
      } catch (error) {
        console.warn('模糊匹配用户失败:', error.message);
      }
    }
  } else {
    // 自己打卡模式：按JID查找
    found = userMap.get(normalizedSender) || userMap.get(senderJid) || null;
  }

  return { user: found, mode };
}

/**
 * 检测并保存打卡记录
 * @param {Object} messageObj - 消息对象 { id, chatId, from:{id,name}, message, timestamp }
 * @param {Object} config - 配置对象
 * @param {Object} db - 数据库对象
 * @param {Map} userMap - 用户映射
 * @returns {Object} 处理结果
 */
async function detectAndSave(messageObj, config, db, userMap) {
  try {
    // 验证消息对象
    if (!messageObj || !messageObj.message || !messageObj.from?.id) {
      return { success: false, reason: 'invalid_message' };
    }

    // 过滤管理员消息
    if (config?.adminJid) {
      const senderJid = normalizeJid(messageObj.from.id);
      const adminJid = normalizeJid(config.adminJid);
      if (senderJid === adminJid) {
        return { success: false, reason: 'admin_ignored' };
      }
    }

    // 检查群组是否被监控
    if (config?.monitoredGroups && Array.isArray(config.monitoredGroups) && config.monitoredGroups.length > 0) {
      if (!config.monitoredGroups.includes(messageObj.chatId)) {
        return { success: false, reason: 'group_not_monitored' };
      }
    }

    // 检查关键词
    if (!hasKeyword(messageObj.message, config)) {
      return { success: false, reason: 'no_keyword' };
    }

    // 解析消息
    const parsed = parseMessage(messageObj.message, config);
    if (!parsed) {
      return { success: false, reason: 'parse_failed' };
    }

    // 解析用户
    const { user, mode } = await resolveUser(messageObj.from.id, parsed.userName, userMap, db);

    // 确定基准日期
    const baseDate = parsed.date || toISODate(messageObj.timestamp || Date.now());
    const days = Math.max(1, parsed.days || 1);

    let saved = 0;
    let skipped = 0;
    const results = [];

    // 处理多天打卡（从基准日期往前推）
    for (let i = 0; i < days; i++) {
      const date = new Date(baseDate);
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().split('T')[0];

      // 如果找到了用户，检查是否已存在打卡记录
      if (user) {
        const existing = await db.getCheckinRecords({ userId: user.id, date: dateStr });
        if (existing && existing.length > 0) {
          skipped++;
          results.push({ date: dateStr, saved: false, reason: 'exists' });
          continue;
        }
      }

      // 保存打卡记录（即使用户未关联也保存）
      await db.saveCheckinRecord({
        userId: user?.id || null,
        userName: user?.name || messageObj.from?.name || parsed.userName || messageObj.from?.id || null, // 使用WhatsApp显示名称作为后备
        // 规范化保存JID，避免大小写/格式差异造成重复
        whatsappId: normalizeJid(messageObj.from.id),
        chatId: messageObj.chatId || null,
        date: dateStr,
        messageId: messageObj.id,
        content: messageObj.message,
        timestamp: normalizeTimestamp(messageObj.timestamp) ?? Date.now(),
        autoDetected: true,
        source: mode === 'proxy' ? 'whatsapp-auto-proxy' : 'whatsapp-auto'
      });

      // 只有找到用户时才更新读经状态
      if (user) {
        await db.updateUserReadingStatus(user.id, dateStr, {
          is_read: true,
          completed: true,
          timestamp: normalizeTimestamp(messageObj.timestamp) ?? Date.now(),
          source: mode === 'proxy' ? 'whatsapp-auto-proxy' : 'whatsapp-auto'
        });
      }

      saved++;
      results.push({ date: dateStr, saved: true });
    }

    return {
      success: true,
      userId: user?.id || null,
      userName: user?.name || messageObj.from?.name || parsed.userName || messageObj.from?.id || null,
      mode,
      days,
      saved,
      skipped,
      results
    };
  } catch (error) {
    return {
      success: false,
      reason: 'exception',
      error: error.message
    };
  }
}

module.exports = {
  parseMessage,
  resolveUser,
  detectAndSave,
  normalizeTimestamp,
  toISODate,
  normalizeJid
};
