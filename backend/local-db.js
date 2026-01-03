// /backend/local-db.js - 本地开发环境数据存储逻辑
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';
import fetch from 'node-fetch';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Network Data Source ---
const SAINT_CALENDAR_GIST_URL = 'https://gist.githubusercontent.com/linbmv/8adb195011a6422d4ee40f773f32a8fa/raw/daily_word.txt';

// 移除缓存机制，直接从数据库读取

async function fetchTextWithRetry(url, retries = 3, delay = 1000) {
  for (let i = 0; i < retries; i++) {
    try {
      console.log(`Attempting to fetch data from: ${url} (Attempt ${i + 1})`);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const text = await response.text();
      console.log(`Successfully fetched data from: ${url}`);
      return text;
    } catch (error) {
      console.error(`Attempt ${i + 1} for ${url} failed: ${error.message}`);
      if (i < retries - 1) {
        await new Promise(res => setTimeout(res, delay));
      } else {
        console.error(`Failed to fetch from ${url} after ${retries} attempts.`);
        return null;
      }
    }
  }
}


// 数据文件路径
const DATA_FILE = path.join(__dirname, '..', 'data', 'local-data.json');

// 确保数据目录存在
const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fsSync.existsSync(DATA_DIR)) {
  fsSync.mkdirSync(DATA_DIR, { recursive: true });
}

// 读取数据的辅助函数
async function readData() {
  try {
    const data = await fs.readFile(DATA_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    // 如果文件不存在或解析失败，返回默认数据
    return {
      users: [],
      config: { resetHour: 4, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null }
    };
  }
}

// 写入数据的辅助函数
async function writeData(users, config) {
  try {
    const data = { users, config };
    await fs.writeFile(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (error) {
    console.error('写入数据失败:', error);
    throw error;
  }
}

/**
 * 统一时间戳标准化函数
 * 将各种时间戳格式转换为数字毫秒
 * @param {number|string|Date} ts - 时间戳
 * @returns {number|null} 毫秒数或null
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
 * 统一电话号码格式，去除空格、连字符和+号
 * @param {string|number} value - 电话号码
 * @returns {string} 规范化后的电话号码
 */
function normalizePhoneValue(value) {
  if (value === null || value === undefined) return '';
  const cleaned = String(value).trim().replace(/[+\s-]/g, '');
  return cleaned.replace(/\D/g, '');
}

const db = {
  async getUsers() {
    try {
      const data = await readData();
      return data.users || [];
    } catch (error) {
      console.error('获取用户列表失败:', error);
      return [];
    }
  },

  async addUser(userData) {
    try {
      const data = await readData();
      const newUser = {
        id: Date.now().toString(), // 使用时间戳作为ID
        ...userData,
      };
      data.users.push(newUser);
      await writeData(data.users, data.config);
      return newUser;
    } catch (error) {
      console.error('添加用户失败:', error);
      throw error;
    }
  },

  async getUserById(userId) {
    try {
      const data = await readData();
      return data.users.find(u => u.id == userId) || null;
    } catch (error) {
      console.error('获取用户失败:', error);
      return null;
    }
  },

  async getUserByName(name) {
    try {
      const data = await readData();

      // 首先尝试精确匹配（大小写不敏感）
      const exactMatch = data.users.find(u => u.name && u.name.toLowerCase() === name.toLowerCase());
      if (exactMatch) {
        return exactMatch;
      }

      // 如果精确匹配失败，尝试模糊匹配（至少2个连续字符匹配）
      if (name && name.length >= 2) {
        for (const user of data.users) {
          if (user.name && user.name.length >= 2) {
            // 检查name是否是user.name的子串（至少2个连续字符）
            if (user.name.toLowerCase().includes(name.toLowerCase())) {
              return user;
            }
            // 检查user.name是否是name的子串（至少2个连续字符）
            if (name.toLowerCase().includes(user.name.toLowerCase())) {
              return user;
            }
          }
        }
      }

      return null;
    } catch (error) {
      console.error('通过名称获取用户失败:', error);
      return null;
    }
  },

  async getUserByPhone(phone) {
    try {
      const data = await readData();
      const normalizedPhone = normalizePhoneValue(phone);
      if (!normalizedPhone) {
        return null;
      }
      return data.users.find(u => {
        const userPhone = u.phone || u.whatsapp_contact_id;
        return userPhone && normalizePhoneValue(userPhone) === normalizedPhone;
      }) || null;
    } catch (error) {
      console.error('通过电话号码获取用户失败:', error);
      return null;
    }
  },

  async updateUser(userId, updates) {
    try {
      const data = await readData();
      const userIndex = data.users.findIndex(u => u.id == userId);

      if (userIndex === -1) {
        return null;
      }

      data.users[userIndex] = { ...data.users[userIndex], ...updates };
      await writeData(data.users, data.config);
      return data.users[userIndex];
    } catch (error) {
      console.error('更新用户失败:', error);
      throw error;
    }
  },

  async deleteUser(userId) {
    try {
      const data = await readData();
      const initialLength = data.users.length;
      const filteredUsers = data.users.filter(u => u.id != userId);

      if (filteredUsers.length === initialLength) {
        return null; // 用户未找到
      }

      await writeData(filteredUsers, data.config);
      return { success: true };
    } catch (error) {
      console.error('删除用户失败:', error);
      throw error;
    }
  },

  async getConfig() {
    try {
      const data = await readData();
      return data.config;
    } catch (error) {
      console.error('获取配置失败:', error);
      return { resetHour: 4, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null };
    }
  },

  async updateLastResetTime() {
    try {
      const data = await readData();
      if (!data.config) {
        data.config = {};
      }
      data.config.lastReset = new Date().toISOString();
      await writeData(data.users, data.config);
    } catch (error) {
      console.error('更新重置时间失败:', error);
      throw error;
    }
  },

  // --- Data Access with Network Fetch and Cache ---
  async getBibleReadingPlan(date) {
    // 优先级：static-data（Docker 打包）> data（volume 挂载）
    const staticDataPath = path.join(__dirname, '../static-data/reading-plans.json');
    const localDataPath = path.join(__dirname, '../data/reading-plans.json');
    const pathsToTry = [staticDataPath, localDataPath];

    const dateFormats = [date];
    const dateMatch = date.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (dateMatch) {
      const m = parseInt(dateMatch[2], 10);
      const d = parseInt(dateMatch[3], 10);
      dateFormats.push(`${m}-${d}`);
      dateFormats.push(`${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    }

    for (const dataPath of pathsToTry) {
      try {
        if (fsSync.existsSync(dataPath)) {
          const localDataRaw = JSON.parse(await fs.readFile(dataPath, 'utf-8'));
          const localData = Array.isArray(localDataRaw)
            ? localDataRaw
            : Array.isArray(localDataRaw?.data)
              ? localDataRaw.data
              : [];

          for (const dateFormat of dateFormats) {
            const localPlan = localData.find(p => p.id === dateFormat || p.date === dateFormat);
            if (localPlan) {
              return localPlan;
            }
          }
        }
      } catch (error) {
        console.warn(`读取 ${dataPath} 失败:`, error.message);
      }
    }

    console.error(`⚠️ 没有找到 ${date} 的读经计划（已检查 static-data 和 data 目录）`);
    return null;
  },

  async getSaintCalendar(date) {
    // 从环境变量读取激活的属灵书籍，默认为 kuangye
    const activeBook = process.env.DEVOTIONAL_BOOK || 'kuangye';

    // 加载书籍配置
    const booksConfigPath = path.join(__dirname, '../static-data/devotional-books.json');
    let bookInfo = null;
    try {
      if (fsSync.existsSync(booksConfigPath)) {
        const booksConfig = JSON.parse(await fs.readFile(booksConfigPath, 'utf-8'));
        bookInfo = booksConfig[activeBook];
        if (bookInfo) {
          console.log(`📖 当前激活书籍: ${bookInfo.name} (${activeBook})`);
        }
      }
    } catch (error) {
      console.warn('读取书籍配置失败:', error.message);
    }

    // 解析请求日期
    const dateMatch = date.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    const requestMonth = dateMatch ? parseInt(dateMatch[2]) : null;
    const requestDay = dateMatch ? parseInt(dateMatch[3]) : null;

    const dateFormats = [date];
    if (dateMatch) {
      const m = parseInt(dateMatch[2], 10);
      const d = parseInt(dateMatch[3], 10);
      dateFormats.push(`${m}-${d}`);
      dateFormats.push(`${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    }

    // 1. 优先从激活书籍的本地JSON文件读取
    if (bookInfo?.file) {
      const bookFilePath = path.join(__dirname, '../static-data', bookInfo.file);
      try {
        if (fsSync.existsSync(bookFilePath)) {
          const bookDataRaw = JSON.parse(await fs.readFile(bookFilePath, 'utf-8'));
          const bookData = Array.isArray(bookDataRaw)
            ? bookDataRaw
            : Array.isArray(bookDataRaw?.data)
              ? bookDataRaw.data
              : [];
          for (const dateFormat of dateFormats) {
            const entry = bookData.find(c => c.id === dateFormat || c.date === dateFormat);
            if (entry) {
              console.log(`✅ 从本地 ${bookInfo.name} 获取 ${date} 成功`);
              return entry;
            }
          }
          console.warn(`⚠️ ${bookInfo.name} 中没有找到 ${date} 的内容`);
        }
      } catch (error) {
        console.warn(`读取 ${bookInfo.file} 失败:`, error.message);
      }
    }

    // 2. 兼容旧版：从原 saint-calendar.json 读取
    const legacyPaths = [
      path.join(__dirname, '../static-data/saint-calendar.json'),
      path.join(__dirname, '../data/saint-calendar.json')
    ];
    for (const dataPath of legacyPaths) {
      try {
        if (fsSync.existsSync(dataPath)) {
          const localDataRaw = JSON.parse(await fs.readFile(dataPath, 'utf-8'));
          const localData = Array.isArray(localDataRaw)
            ? localDataRaw
            : Array.isArray(localDataRaw?.data)
              ? localDataRaw.data
              : [];
          for (const dateFormat of dateFormats) {
            const localCalendar = localData.find(c => c.id === dateFormat || c.date === dateFormat);
            if (localCalendar) {
              return localCalendar;
            }
          }
        }
      } catch (error) {
        console.warn(`读取 ${dataPath} 失败:`, error.message);
      }
    }

    // 3. 本地无数据，从 Gist 获取（纯文本格式）作为最后备用
    console.log('本地无数据，从 Gist 获取圣徒日历...');
    let calendar = null;

    const content = await fetchTextWithRetry(SAINT_CALENDAR_GIST_URL);
    if (content) {
      // 解析 Gist 内容中的日期，检查是否匹配
      const gistDateMatch = content.match(/[🌹🌿🏜️🌾🌅][^\n]+ (\d{1,2})\.(\d{1,2})[🌹🌿🏜️🌾🌅]/);
      if (gistDateMatch) {
        const gistMonth = parseInt(gistDateMatch[1]);
        const gistDay = parseInt(gistDateMatch[2]);

        // 只有日期匹配时才使用
        if (requestMonth === gistMonth && requestDay === gistDay) {
          calendar = {
            id: date,
            date: date,
            year: dateMatch ? parseInt(dateMatch[1]) : new Date().getFullYear(),
            month: gistMonth,
            day: gistDay,
            content: content.trim(),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            source: 'gist'
          };
          console.log('✅ 从 Gist 获取成功');
        } else {
          console.log(`⚠️ Gist 日期 (${gistMonth}.${gistDay}) 与请求日期 (${requestMonth}.${requestDay}) 不匹配`);
        }
      }
    }

    // 3. 获取成功后保存到JSON文件
    if (calendar) {
      const localDataPath = path.join(__dirname, '../data/saint-calendar.json');
      try {
        let allCalendars = [];
        if (fsSync.existsSync(localDataPath)) {
          const existing = JSON.parse(await fs.readFile(localDataPath, 'utf-8'));
          allCalendars = Array.isArray(existing) ? existing : existing.data || [];
        }

        const exists = allCalendars.some(c => (c.id && c.id === calendar.id) || (c.date && c.date === calendar.date));
        if (!exists) {
          allCalendars.push(calendar);
          await fs.writeFile(localDataPath, JSON.stringify(allCalendars, null, 2), 'utf-8');
          console.log('✅ 圣徒日历已保存到本地文件');
        }
      } catch (error) {
        console.error('保存圣徒日历失败:', error.message);
      }
      return calendar;
    }

    console.error('所有数据源均失败');
    return null;
  },

  async saveBibleReadingPlans(plans = []) {
    try {
      const filePath = path.join(__dirname, '..', 'data', 'reading-plans.json');
      await fs.mkdir(path.dirname(filePath), { recursive: true });

      let existing = { data: [] };
      if (fsSync.existsSync(filePath)) {
        const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
        existing = Array.isArray(raw) ? { data: raw } : raw;
      }

      const idSet = new Set(existing.data.map(x => x.id || x.date));
      const toAdd = plans.filter(p => !idSet.has(p.id || p.date));

      if (toAdd.length > 0) {
        existing.data = [...existing.data, ...toAdd].sort((a, b) =>
          (a.id || a.date).localeCompare(b.id || b.date)
        );
        existing.total_count = existing.data.length;
        await fs.writeFile(filePath, JSON.stringify(existing, null, 2), 'utf-8');
      }

      return { added: toAdd.length, total: existing.data.length };
    } catch (error) {
      console.error('保存读经计划失败:', error);
      throw error;
    }
  },

  async saveSaintCalendar(items = []) {
    try {
      const filePath = path.join(__dirname, '..', 'data', 'saint-calendar.json');
      await fs.mkdir(path.dirname(filePath), { recursive: true });

      let existing = { data: [] };
      if (fsSync.existsSync(filePath)) {
        const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
        existing = Array.isArray(raw) ? { data: raw } : raw;
      }

      const idSet = new Set(existing.data.map(x => x.id || x.date));
      const toAdd = items.filter(p => !idSet.has(p.id || p.date));

      if (toAdd.length > 0) {
        existing.data = [...existing.data, ...toAdd].sort((a, b) =>
          (a.id || a.date).localeCompare(b.id || b.date)
        );
        existing.total_count = existing.data.length;
        await fs.writeFile(filePath, JSON.stringify(existing, null, 2), 'utf-8');
      }

      return { added: toAdd.length, total: existing.data.length };
    } catch (error) {
      console.error('保存圣徒日历失败:', error);
      throw error;
    }
  },

  // 更新用户读经状态（不递减 unreadDays，递减由调用方统一处理）
  async updateUserReadingStatus(userId, date, status) {
    try {
      // 简化实现：将状态保存到内存或本地存储
      // 替换冒号为下划线以避免Windows文件系统问题
      const key = `reading-status_${userId}_${date}`;
      await this._writeToFile(key, JSON.stringify(status));

      return status;
    } catch (error) {
      console.error('更新用户读经状态失败:', error);
      return null;
    }
  },

  // 获取用户读经状态
  async getUserReadingStatus(userId, date) {
    try {
      // 简化实现：从内存或本地存储读取状态
      // 替换冒号为下划线以避免Windows文件系统问题
      const key = `reading-status_${userId}_${date}`;
      try {
        const content = await this._readFromFile(key);
        return content ? JSON.parse(content) : null;
      } catch (fileError) {
        // 文件不存在或读取失败，返回默认值
        return null;
      }
    } catch (error) {
      console.error('获取用户读经状态失败:', error);
      return null;
    }
  },

  async _writeToFile(key, content) {
    try {
      const dataDir = path.join(__dirname, '..', 'data');
      if (!fsSync.existsSync(dataDir)) {
        fsSync.mkdirSync(dataDir, { recursive: true });
      }
      const filePath = path.join(dataDir, `${key}.json`);
      await fs.writeFile(filePath, content, 'utf8');
      console.log('文件写入成功:', filePath);
      return true;
    } catch (error) {
      console.error('写入文件失败:', error);
      return false;
    }
  },

  async _readFromFile(key) {
    try {
      const dataDir = path.join(__dirname, '..', 'data');
      if (!fsSync.existsSync(dataDir)) {
        return null;
      }
      const filePath = path.join(dataDir, `${key}.json`);
      const content = await fs.readFile(filePath, 'utf8');
      return content;
    } catch (error) {
      console.error('读取文件失败:', error);
      return null;
    }
  },

  // ===== WhatsApp消息存储 =====

  // 保存WhatsApp消息
  async saveWhatsAppMessage(message) {
    try {
      const messagesFile = path.join(__dirname, '..', 'data', 'whatsapp-messages.json');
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

      await fs.writeFile(messagesFile, JSON.stringify(messages, null, 2), 'utf-8');
      return { success: true, messageId: message.id };
    } catch (error) {
      console.error('保存WhatsApp消息失败:', error);
      throw error;
    }
  },

  // 批量保存WhatsApp消息
  async saveWhatsAppMessages(messages) {
    try {
      const messagesFile = path.join(__dirname, '..', 'data', 'whatsapp-messages.json');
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

        await fs.writeFile(messagesFile, JSON.stringify(existingMessages, null, 2), 'utf-8');
      }

      return { success: true, saved: newMessages.length, total: existingMessages.length };
    } catch (error) {
      console.error('批量保存WhatsApp消息失败:', error);
      throw error;
    }
  },

  // 获取WhatsApp消息
  async getWhatsAppMessages(filters = {}) {
    try {
      const messagesFile = path.join(__dirname, '..', 'data', 'whatsapp-messages.json');

      if (!fsSync.existsSync(messagesFile)) {
        return [];
      }

      const content = await fs.readFile(messagesFile, 'utf-8');
      let messages = JSON.parse(content);

      // 标准化所有消息的时间戳为数字毫秒
      messages = messages.map(m => ({
        ...m,
        timestamp: normalizeTimestamp(m.timestamp) ?? Date.now()
      }));

      // 应用过滤器：chatId
      if (filters.chatId) {
        messages = messages.filter(m => m.chatId === filters.chatId);
      }

      // 支持时间范围过滤（兼容fromDate/toDate和fromTimestamp/toTimestamp）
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

      // 如果指定了时间范围，则跳过24小时过滤；否则应用24小时过滤
      if (fromMs !== null || toMs !== null) {
        // 使用指定的时间范围过滤
        if (fromMs !== null) {
          messages = messages.filter(m => m.timestamp >= fromMs);
        }

        if (toMs !== null) {
          messages = messages.filter(m => m.timestamp <= toMs);
        }
      } else {
        // 未指定时间范围时，应用24小时过滤
        const now = Date.now();
        const oneDayAgo = now - 24 * 60 * 60 * 1000;
        messages = messages.filter(m =>
          typeof m.timestamp === 'number' && m.timestamp >= oneDayAgo
        );
      }

      // 限制返回数量（返回最新的N条）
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
  },

  // 清理24小时外的消息
  async cleanupOldMessages() {
    try {
      const messagesFile = path.join(__dirname, '..', 'data', 'whatsapp-messages.json');

      if (!fsSync.existsSync(messagesFile)) {
        return { success: true, deletedCount: 0 };
      }

      const content = await fs.readFile(messagesFile, 'utf-8');
      const rawMessages = JSON.parse(content);

      // 标准化时间戳
      const messages = rawMessages.map(m => ({
        ...m,
        timestamp: normalizeTimestamp(m.timestamp) ?? Date.now()
      }));

      const originalCount = messages.length;
      const now = Date.now();
      const oneDayAgo = now - 24 * 60 * 60 * 1000;

      // 过滤保留24小时内的消息
      const recentMessages = messages.filter(m =>
        typeof m.timestamp === 'number' && m.timestamp >= oneDayAgo
      );

      await fs.writeFile(messagesFile, JSON.stringify(recentMessages, null, 2), 'utf-8');

      const deletedCount = originalCount - recentMessages.length;
      console.log(`🗑️ 清理了 ${deletedCount} 条超过24小时的消息`);

      return { success: true, deletedCount };
    } catch (error) {
      console.error('清理旧消息失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 按群组与时间阈值清理消息
  async cleanupMessagesBeforeTimestamp(chatId, beforeTimestamp) {
    try {
      const messagesFile = path.join(__dirname, '..', 'data', 'whatsapp-messages.json');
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
        await fs.writeFile(messagesFile, JSON.stringify(kept, null, 2), 'utf-8');
      }
      return { success: true, deletedCount };
    } catch (error) {
      console.error('按阈值清理消息失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 保存打卡记录
  async saveCheckinRecord(record) {
    try {
      const checkinsFile = path.join(__dirname, '..', 'data', 'checkin-records.json');
      let checkins = [];

      if (fsSync.existsSync(checkinsFile)) {
        const content = await fs.readFile(checkinsFile, 'utf-8');
        checkins = JSON.parse(content);
      }

      const checkinId = record.id || Date.now().toString();
      checkins.push({
        id: checkinId,
        userId: record.userId,
        // 保留当时的用户名称快照（用于后续展示，即使用户改名也能还原）
        userName: record.userName || null,
        whatsappId: record.whatsappId,
        date: record.date,
        messageId: record.messageId,
        content: record.content,
        days: record.days ?? null,
        // 选填: 群组ID（若存在）
        chatId: record.chatId || null,
        timestamp: record.timestamp || Date.now(),
        autoDetected: record.autoDetected || false,
        // 记录来源（如 whatsapp-auto / whatsapp-auto-proxy / manual 等）
        source: record.source || (record.autoDetected ? 'whatsapp-auto' : 'manual'),
        locked: record.locked || false  // 添加locked字段
      });

      await fs.writeFile(checkinsFile, JSON.stringify(checkins, null, 2), 'utf-8');
      return { success: true, checkinId };
    } catch (error) {
      console.error('保存打卡记录失败:', error);
      throw error;
    }
  },

  // 获取打卡记录
  async getCheckinRecords(filters = {}) {
    try {
      const checkinsFile = path.join(__dirname, '..', 'data', 'checkin-records.json');

      console.log('[调试] getCheckinRecords - 文件路径:', checkinsFile);
      console.log('[调试] getCheckinRecords - 文件是否存在:', fsSync.existsSync(checkinsFile));

      if (!fsSync.existsSync(checkinsFile)) {
        console.log('[调试] getCheckinRecords - 文件不存在，返回空数组');
        return [];
      }

      const content = await fs.readFile(checkinsFile, 'utf-8');
      let checkins = JSON.parse(content);

      console.log('[调试] getCheckinRecords - 原始记录数量:', checkins.length);
      console.log('[调试] getCheckinRecords - 过滤条件:', filters);

      const beforeFilter = checkins.length;

      if (filters.userId) {
        checkins = checkins.filter(c => c.userId === filters.userId);
        console.log(`[调试] getCheckinRecords - userId 过滤后: ${beforeFilter} -> ${checkins.length}`);
      }

      if (filters.whatsappId) {
        const before = checkins.length;
        checkins = checkins.filter(c => c.whatsappId === filters.whatsappId);
        console.log(`[调试] getCheckinRecords - whatsappId 过滤后: ${before} -> ${checkins.length}`);
      }

      if (filters.chatId) {
        const before = checkins.length;
        checkins = checkins.filter(c => c.chatId === filters.chatId);
        console.log(`[调试] getCheckinRecords - chatId 过滤后: ${before} -> ${checkins.length}`);
        if (checkins.length === 0 && before > 0) {
          console.log('[调试] getCheckinRecords - chatId 过滤导致结果为空，检查原始记录的 chatId:');
          const sample = JSON.parse(content).slice(0, 3);
          sample.forEach((r, i) => {
            console.log(`[调试]   记录${i+1} chatId:`, r.chatId, '查询 chatId:', filters.chatId);
          });
        }
      }

      if (filters.date) {
        const before = checkins.length;
        checkins = checkins.filter(c => c.date === filters.date);
        console.log(`[调试] getCheckinRecords - date 过滤后: ${before} -> ${checkins.length}`);
      }

      if (filters.fromDate) {
        const before = checkins.length;
        checkins = checkins.filter(c => c.date >= filters.fromDate);
        console.log(`[调试] getCheckinRecords - fromDate 过滤后: ${before} -> ${checkins.length}`);
      }

      if (filters.toDate) {
        const before = checkins.length;
        checkins = checkins.filter(c => c.date <= filters.toDate);
        console.log(`[调试] getCheckinRecords - toDate 过滤后: ${before} -> ${checkins.length}`);
      }

      // 来源类型过滤：auto | manual
      if (filters.sourceType === 'auto') {
        const before = checkins.length;
        checkins = checkins.filter(c => c.autoDetected === true || String(c.source || '').startsWith('whatsapp-auto'));
        console.log(`[调试] getCheckinRecords - sourceType=auto 过滤后: ${before} -> ${checkins.length}`);
      } else if (filters.sourceType === 'manual') {
        const before = checkins.length;
        checkins = checkins.filter(c => c.autoDetected !== true && !String(c.source || '').startsWith('whatsapp-auto'));
        console.log(`[调试] getCheckinRecords - sourceType=manual 过滤后: ${before} -> ${checkins.length}`);
      }

      console.log('[调试] getCheckinRecords - 最终返回记录数量:', checkins.length);

      return checkins;
    } catch (error) {
      console.error('获取打卡记录失败:', error);
      return [];
    }
  },

  // 删除单条打卡记录
  async deleteCheckinRecord(recordId) {
    try {
      const checkinsFile = path.join(__dirname, '..', 'data', 'checkin-records.json');

      if (!fsSync.existsSync(checkinsFile)) {
        return { success: true, deletedCount: 0 };
      }

      const content = await fs.readFile(checkinsFile, 'utf-8');
      const checkins = JSON.parse(content);
      const originalLength = checkins.length;

      const filtered = checkins.filter(c => c.id !== recordId);

      await fs.writeFile(checkinsFile, JSON.stringify(filtered, null, 2), 'utf-8');

      const deletedCount = originalLength - filtered.length;
      console.log(`✅ 删除打卡记录: ${deletedCount} 条 (ID: ${recordId})`);

      return { success: true, deletedCount };
    } catch (error) {
      console.error('删除打卡记录失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 去重：同一用户同一天只保留最早的记录
  async deduplicateCheckins(userId, date) {
    try {
      const checkinsFile = path.join(__dirname, '..', 'data', 'checkin-records.json');

      if (!fsSync.existsSync(checkinsFile)) {
        return { success: true, deletedCount: 0 };
      }

      const content = await fs.readFile(checkinsFile, 'utf-8');
      const checkins = JSON.parse(content);

      // 找到该用户该日期的所有记录
      const targetRecords = checkins.filter(c => c.userId === userId && c.date === date);

      if (targetRecords.length <= 1) {
        return { success: true, deletedCount: 0 };
      }

      // 按 timestamp 排序，保留最早的
      targetRecords.sort((a, b) => a.timestamp - b.timestamp);
      const keepRecord = targetRecords[0];
      const deleteIds = targetRecords.slice(1).map(r => r.id);

      // 过滤掉要删除的记录
      const filtered = checkins.filter(c => !deleteIds.includes(c.id));

      await fs.writeFile(checkinsFile, JSON.stringify(filtered, null, 2), 'utf-8');

      console.log(`✅ 去重打卡记录: 用户 ${userId} 日期 ${date}，删除 ${deleteIds.length} 条重复记录`);

      return { success: true, deletedCount: deleteIds.length, keptRecordId: keepRecord.id };
    } catch (error) {
      console.error('去重打卡记录失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 获取最近N天的打卡记录
  async getRecentCheckins(days = 2) {
    try {
      const checkinsFile = path.join(__dirname, '..', 'data', 'checkin-records.json');

      if (!fsSync.existsSync(checkinsFile)) {
        return [];
      }

      const content = await fs.readFile(checkinsFile, 'utf-8');
      const checkins = JSON.parse(content);

      // 计算日期范围
      const today = new Date();
      const cutoffDate = new Date(today);
      cutoffDate.setDate(cutoffDate.getDate() - days + 1); // 包含今天
      const cutoffDateStr = cutoffDate.toISOString().split('T')[0];

      // 过滤出最近N天的记录
      const recentCheckins = checkins.filter(c => c.date >= cutoffDateStr);

      console.log(`📊 获取最近 ${days} 天的打卡记录: ${recentCheckins.length} 条`);

      return recentCheckins;
    } catch (error) {
      console.error('获取最近打卡记录失败:', error);
      return [];
    }
  },

  // 保存自动打卡配置
  async saveAutoCheckinConfig(config) {
    try {
      const configFile = path.join(__dirname, '..', 'data', 'auto-checkin-config.json');
      await fs.writeFile(configFile, JSON.stringify(config, null, 2), 'utf-8');
      return { success: true };
    } catch (error) {
      console.error('保存自动打卡配置失败:', error);
      throw error;
    }
  },

  // 获取自动打卡配置
  async getAutoCheckinConfig() {
    try {
      const configFile = path.join(__dirname, '..', 'data', 'auto-checkin-config.json');

      if (!fsSync.existsSync(configFile)) {
        return {
          enabled: false,
          monitoredGroups: [],
          scheduleTime: '23:00',
          keywords: ['打卡', '已读', '完成'],
          lastRun: null
        };
      }

      const content = await fs.readFile(configFile, 'utf-8');
      return JSON.parse(content);
    } catch (error) {
      console.error('获取自动打卡配置失败:', error);
      return {
        enabled: false,
        monitoredGroups: [],
        scheduleTime: '23:00',
        keywords: ['打卡', '已读', '完成'],
        lastRun: null
      };
    }
  },

  async getBatchProcessState() {
    const filePath = path.join(__dirname, '..', 'data', 'batch-process-state.json');
    if (!fsSync.existsSync(filePath)) {
      return { lastReportMessageId: null, lastReportTimestamp: null };
    }
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content);
  },

  async updateBatchProcessState(state) {
    const filePath = path.join(__dirname, '..', 'data', 'batch-process-state.json');
    await fs.writeFile(filePath, JSON.stringify(state, null, 2), 'utf-8');
  },

  // 清除所有打卡记录的锁定状态（在每日重置时调用）
  async clearCheckinRecordLocks() {
    try {
      const checkinsFile = path.join(__dirname, '..', 'data', 'checkin-records.json');

      if (!fsSync.existsSync(checkinsFile)) {
        return { success: true, cleared: 0 };
      }

      const content = await fs.readFile(checkinsFile, 'utf-8');
      const checkins = JSON.parse(content);

      // 重置所有记录的锁定状态
      let updatedCount = 0;
      const updatedCheckins = checkins.map(checkin => {
        if (checkin.locked) {
          updatedCount++;
          return {
            ...checkin,
            locked: false
          };
        }
        return checkin;
      });

      if (updatedCount > 0) {
        await fs.writeFile(checkinsFile, JSON.stringify(updatedCheckins, null, 2), 'utf-8');
      }

      return { success: true, cleared: updatedCount };
    } catch (error) {
      console.error('清除打卡记录锁定状态失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 原位更新指定用户某日的锁定状态，避免重复写入
  async updateCheckinRecordLock(whatsappId, date, locked) {
    try {
      const checkinsFile = path.join(__dirname, '..', 'data', 'checkin-records.json');
      if (!fsSync.existsSync(checkinsFile)) {
        return { success: false, error: 'no_records' };
      }
      const content = await fs.readFile(checkinsFile, 'utf-8');
      const checkins = JSON.parse(content);

      let updated = 0;
      const updatedCheckins = checkins.map(c => {
        if (c.whatsappId === whatsappId && c.date === date) {
          updated++;
          return { ...c, locked };
        }
        return c;
      });

      if (updated > 0) {
        await fs.writeFile(checkinsFile, JSON.stringify(updatedCheckins, null, 2), 'utf-8');
      }

      return { success: true, updated };
    } catch (error) {
      console.error('更新打卡记录锁定状态失败:', error);
      return { success: false, error: error.message };
    }
  }
};

// 用户 JID 存储（用于 WhatsApp 用户记录）
const USER_JIDS_FILE = path.join(__dirname, '..', 'data', 'user-jids.json');

async function readUserJids() {
  try {
    const content = await fs.readFile(USER_JIDS_FILE, 'utf8');
    return JSON.parse(content);
  } catch (error) {
    return [];
  }
}

async function writeUserJids(jids) {
  await fs.writeFile(USER_JIDS_FILE, JSON.stringify(jids, null, 2), 'utf8');
}

/**
 * 幂等插入/更新用户 JID
 * @param {string} jid - WhatsApp JID
 * @param {Object} payload - 用户信息
 * @param {string} payload.displayName - 显示名称
 * @param {number} payload.lastSeenAt - 最后活跃时间
 * @param {string} payload.lastMessageId - 最后消息ID
 */
async function upsertUserJid(jid, payload) {
  const jids = await readUserJids();
  const now = Date.now();
  const idx = jids.findIndex(x => x.jid === jid);

  if (idx >= 0) {
    // 更新现有记录
    jids[idx] = {
      ...jids[idx],
      displayName: payload.displayName || jids[idx].displayName,
      lastSeenAt: Math.max(payload.lastSeenAt || 0, jids[idx].lastSeenAt || 0),
      lastMessageId: payload.lastMessageId || jids[idx].lastMessageId,
      updatedAt: now
    };
  } else {
    // 新增记录
    jids.push({
      jid,
      displayName: payload.displayName || null,
      lastSeenAt: payload.lastSeenAt || now,
      lastMessageId: payload.lastMessageId || null,
      createdAt: now,
      updatedAt: now
    });
  }

  await writeUserJids(jids);
  return jids[idx >= 0 ? idx : jids.length - 1];
}

/**
 * 获取所有用户 JID 记录
 */
async function listUserJids() {
  return await readUserJids();
}

/**
 * 清理过期的每日状态文件（保留最近2天）
 */
async function cleanupOldReadingStatus() {
  try {
    const files = await fs.readdir(DATA_DIR);
    const statusFiles = files.filter(f => f.startsWith('reading-status_'));

    if (statusFiles.length === 0) return;

    const today = new Date().toISOString().split('T')[0];
    const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];

    let deletedCount = 0;
    for (const file of statusFiles) {
      const match = file.match(/reading-status_\d+_(\d{4}-\d{2}-\d{2})\.json$/);
      if (match) {
        const fileDate = match[1];
        if (fileDate !== today && fileDate !== yesterday) {
          await fs.unlink(path.join(DATA_DIR, file));
          deletedCount++;
        }
      }
    }

    if (deletedCount > 0) {
      console.log(`🗑️ 清理了 ${deletedCount} 个过期的每日状态文件`);
    }
  } catch (error) {
    console.error('清理每日状态文件失败:', error);
  }
}

// 启动时清理一次
cleanupOldReadingStatus();

// 每天凌晨3点清理
const cleanupInterval = setInterval(cleanupOldReadingStatus, 24 * 60 * 60 * 1000);

export function stopLocalDbTasks() {
  clearInterval(cleanupInterval);
}

export { db, upsertUserJid, listUserJids, cleanupOldReadingStatus };
export default { db, upsertUserJid, listUserJids, cleanupOldReadingStatus, stopLocalDbTasks };