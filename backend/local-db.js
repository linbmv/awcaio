// /backend/local-db.js - 本地开发环境数据存储逻辑
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';
import { randomUUID } from 'crypto';
import { setTimeout as sleep } from 'timers/promises';
import { fileURLToPath } from 'url';
import { readJSON, writeJSON } from './data-store.js';
import { normalizeJid } from '../api/_lib/user-mapping.js';
import {
  resolveOperationalDate,
  resolveOperationalDayWindow,
  shiftOperationalDate,
} from './domain/checkin/recompute-service.js';
import { DEFAULT_CHECKIN_KEYWORDS } from './domain/checkin/default-keywords.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Network Data Source ---
const SAINT_CALENDAR_GIST_URL = 'https://gist.githubusercontent.com/linbmv/8adb195011a6422d4ee40f773f32a8fa/raw/daily_word.txt';

// 移除缓存机制，直接从数据库读取

async function fetchTextWithRetry(url, retries = 3, delayMs = 1000) {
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
        await sleep(delayMs);
      } else {
        console.error(`Failed to fetch from ${url} after ${retries} attempts.`);
        return null;
      }
    }
  }
}


// 数据文件路径（支持 DATA_DIR 环境变量覆盖，便于测试隔离）
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'local-data.json');
const CHECKINS_FILE = path.join(DATA_DIR, 'checkin-records.json');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');
const GROUP_MEMBERS_FILE = path.join(DATA_DIR, 'group-memberships.json');
const DEVOTIONAL_BOOKS_RUNTIME_FILE = path.join(DATA_DIR, 'devotional-books.json');
const DEVOTIONAL_BOOKS_STATIC_FILE = path.join(__dirname, '../static-data/devotional-books.json');
const WEEKDAY_NAMES_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// 确保数据目录存在
if (!fsSync.existsSync(DATA_DIR)) {
  fsSync.mkdirSync(DATA_DIR, { recursive: true });
}

async function readCheckinRecords() {
  try {
    if (!fsSync.existsSync(CHECKINS_FILE)) {
      return [];
    }
    const content = await fs.readFile(CHECKINS_FILE, 'utf-8');
    if (!content || !content.trim()) {
      console.warn('⚠️ checkin-records.json 文件为空，返回空数组');
      return [];
    }
    const parsed = JSON.parse(content);
    if (!Array.isArray(parsed)) {
      console.warn('⚠️ checkin-records.json 内容不是数组，返回空数组');
      return [];
    }
    return parsed;
  } catch (error) {
    console.error('❌ 读取打卡记录文件失败:', error.message);
    return [];
  }
}

async function writeCheckinRecords(records) {
  await writeJSON(CHECKINS_FILE, records);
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
  await writeJSON(DATA_FILE, { users, config });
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

const DEFAULT_AUTO_CHECKIN_SCHEDULE_TIME = '03:50';

function normalizeGroupMember(member = {}) {
  if (!member || typeof member !== 'object') {
    return null;
  }

  const rawJid = normalizeJid(member.jid || member.id || member.whatsappId);
  if (!rawJid) {
    return null;
  }

  const nowIso = new Date().toISOString();
  const displayName = String(
    member.displayName
    || member.name
    || member.notify
    || member.pushName
    || rawJid.split('@')[0]
  ).trim();

  return {
    jid: rawJid,
    displayName: displayName || rawJid.split('@')[0],
    notify: member.notify ? String(member.notify) : null,
    pushName: member.pushName ? String(member.pushName) : (member.pushname ? String(member.pushname) : null),
    phone: normalizePhoneValue(member.phone || rawJid.split('@')[0]) || null,
    isAdmin: Boolean(member.isAdmin || member.admin === 'admin' || member.admin === 'superadmin'),
    isSuperAdmin: Boolean(member.isSuperAdmin || member.admin === 'superadmin'),
    firstSeenAt: member.firstSeenAt || nowIso,
    lastSeenAt: member.lastSeenAt || nowIso,
    source: member.source ? String(member.source) : 'sync',
  };
}

function normalizeGroupMemberSnapshot(snapshot = {}) {
  const groupId = String(snapshot.groupId || snapshot.id || '').trim();
  if (!groupId) {
    return null;
  }

  const groupName = String(snapshot.groupName || snapshot.name || '').trim();
  const members = Array.isArray(snapshot.members)
    ? snapshot.members.map(member => normalizeGroupMember(member)).filter(Boolean)
    : [];
  const memberMap = new Map();
  for (const member of members) {
    memberMap.set(member.jid, member);
  }

  return {
    groupId,
    groupName: groupName || groupId,
    syncedAt: snapshot.syncedAt || new Date().toISOString(),
    memberCount: memberMap.size,
    members: Array.from(memberMap.values()).sort((a, b) => String(a.displayName || a.jid).localeCompare(String(b.displayName || b.jid), 'zh-CN')),
  };
}

function buildDefaultGroupMembershipStore() {
  return {
    groups: {},
  };
}

async function readGroupMembershipStore() {
  const data = await readJSON(GROUP_MEMBERS_FILE, { defaultValue: buildDefaultGroupMembershipStore() });
  if (!data || typeof data !== 'object' || typeof data.groups !== 'object' || data.groups === null) {
    return buildDefaultGroupMembershipStore();
  }
  return data;
}

async function writeGroupMembershipStore(data) {
  await writeJSON(GROUP_MEMBERS_FILE, data);
}

async function saveGroupMemberSnapshot(snapshot) {
  const normalized = normalizeGroupMemberSnapshot(snapshot);
  if (!normalized) {
    throw new Error('缺少有效的 groupId');
  }

  const store = await readGroupMembershipStore();
  store.groups[normalized.groupId] = normalized;
  await writeGroupMembershipStore(store);
  return normalized;
}

async function getGroupMemberSnapshot(groupId) {
  const normalizedGroupId = String(groupId || '').trim();
  if (!normalizedGroupId) {
    return null;
  }

  const store = await readGroupMembershipStore();
  const snapshot = store.groups?.[normalizedGroupId] || null;
  return snapshot ? normalizeGroupMemberSnapshot(snapshot) : null;
}

async function listGroupMemberSnapshots() {
  const store = await readGroupMembershipStore();
  return Object.values(store.groups || {})
    .map(snapshot => normalizeGroupMemberSnapshot(snapshot))
    .filter(Boolean)
    .sort((a, b) => String(a.groupName || a.groupId).localeCompare(String(b.groupName || b.groupId), 'zh-CN'));
}


function buildDefaultAutoCheckinConfig() {
  return {
    enabled: false,
    monitoredGroups: [],
    scheduleTime: DEFAULT_AUTO_CHECKIN_SCHEDULE_TIME,
    keywords: [...DEFAULT_CHECKIN_KEYWORDS],
    normalizationRules: [],
    noKeywordInbox: [],
    lastRun: null,
  };
}

function normalizeNoKeywordInbox(items = []) {
  if (!Array.isArray(items)) {
    return [];
  }

  return items
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const rawText = String(item.rawText || '').trim();
      const messageId = String(item.messageId || '').trim();
      const groupId = String(item.groupId || '').trim();
      const date = String(item.date || '').trim();
      const senderId = String(item.senderId || '').trim();
      if (!rawText || !messageId || !groupId || !date) {
        return null;
      }
      return {
        id: String(item.id || `nokeyword-${groupId}-${messageId}`),
        type: 'no_keyword',
        groupId,
        date,
        senderId: senderId || null,
        senderName: item.senderName ? String(item.senderName) : null,
        messageId,
        summary: item.summary ? String(item.summary) : `未命中关键词：${rawText}`,
        rawText,
        normalizedText: item.normalizedText ? String(item.normalizedText) : rawText,
        timestamp: normalizeTimestamp(item.timestamp) ?? Date.now(),
        addedAt: item.addedAt || new Date().toISOString(),
        status: item.status === 'processed' ? 'processed' : 'pending'
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

function normalizeAutoCheckinConfig(config = {}) {
  const normalized = {
    ...buildDefaultAutoCheckinConfig(),
    ...(config && typeof config === 'object' ? config : {}),
  };

  if (!Array.isArray(normalized.monitoredGroups)) {
    normalized.monitoredGroups = [];
  }
  if (!Array.isArray(normalized.keywords)) {
    normalized.keywords = [...DEFAULT_CHECKIN_KEYWORDS];
  } else {
    normalized.keywords = [...new Set([...DEFAULT_CHECKIN_KEYWORDS, ...normalized.keywords])];
  }
  if (!Array.isArray(normalized.normalizationRules)) {
    normalized.normalizationRules = [];
  }
  normalized.normalizationRules = normalized.normalizationRules
    .map(rule => {
      if (!rule || typeof rule !== 'object') return null;
      const from = String(rule.from || '').trim();
      const to = String(rule.to || '').trim();
      const enabled = rule.enabled !== false;
      if (!from || !to) return null;
      return { from, to, enabled };
    })
    .filter(Boolean);

  normalized.noKeywordInbox = normalizeNoKeywordInbox(normalized.noKeywordInbox);

  if (!normalized.scheduleTime || normalized.scheduleTime === '23:00') {
    normalized.scheduleTime = DEFAULT_AUTO_CHECKIN_SCHEDULE_TIME;
  }

  return normalized;
}

function buildDefaultBatchProcessState() {
  return {
    version: 2,
    groups: {},
    legacy: {
      lastReportMessageId: null,
      lastReportTimestamp: null,
    },
    lastReportMessageId: null,
    lastReportTimestamp: null,
  };
}

function normalizeBatchCursor(cursor = {}) {
  if (!cursor || typeof cursor !== 'object') {
    return {
      lastMessageId: null,
      lastTimestamp: null,
      lastBusinessDate: null,
      lastScanAt: null,
    };
  }

  return {
    lastMessageId: cursor.lastMessageId || null,
    lastTimestamp: normalizeTimestamp(cursor.lastTimestamp),
    lastBusinessDate: cursor.lastBusinessDate || null,
    lastScanAt: cursor.lastScanAt || null,
  };
}

function normalizeBatchProcessState(state = {}) {
  const defaults = buildDefaultBatchProcessState();
  if (!state || typeof state !== 'object') {
    return defaults;
  }

  const isLegacyShape = 'lastReportMessageId' in state || 'lastReportTimestamp' in state;
  if (isLegacyShape && !state.groups) {
    const legacyTimestamp = normalizeTimestamp(state.lastReportTimestamp);
    return {
      ...defaults,
      legacy: {
        lastReportMessageId: state.lastReportMessageId || null,
        lastReportTimestamp: legacyTimestamp,
      },
      lastReportMessageId: state.lastReportMessageId || null,
      lastReportTimestamp: legacyTimestamp,
    };
  }

  const groups = Object.fromEntries(
    Object.entries(state.groups || {}).map(([groupId, cursor]) => [groupId, normalizeBatchCursor(cursor)])
  );

  const legacyTimestamp = normalizeTimestamp(state.legacy?.lastReportTimestamp ?? state.lastReportTimestamp);
  const legacyMessageId = state.legacy?.lastReportMessageId || state.lastReportMessageId || null;

  return {
    version: 2,
    groups,
    legacy: {
      lastReportMessageId: legacyMessageId,
      lastReportTimestamp: legacyTimestamp,
    },
    lastReportMessageId: legacyMessageId,
    lastReportTimestamp: legacyTimestamp,
  };
}

async function getOperationalConfig() {
  const data = await readData();
  return data?.config || { resetHour: 4, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null };
}

async function resolveRecentBusinessDateRange(days = 2) {
  const config = await getOperationalConfig();
  const normalizedDays = Number.isFinite(Number(days)) && Number(days) > 0
    ? Math.floor(Number(days))
    : 2;
  const { businessDate } = resolveOperationalDayWindow(Date.now(), config);
  return {
    config,
    businessDate,
    startDate: shiftOperationalDate(businessDate, -(normalizedDays - 1)),
    normalizedDays,
  };
}

function normalizeDevotionalBookKey(bookKey = '') {
  return String(bookKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
}

function normalizeDevotionalFileName(fileName = '', fallbackBookKey = 'devotional') {
  const normalizedBookKey = normalizeDevotionalBookKey(fallbackBookKey) || 'devotional';
  const raw = String(fileName || '').trim();
  if (!raw) {
    return `${normalizedBookKey}-calendar.json`;
  }

  const safeName = raw.replace(/\\/g, '/').split('/').pop() || '';
  if (!/^[a-zA-Z0-9._-]+\.json$/.test(safeName)) {
    return `${normalizedBookKey}-calendar.json`;
  }
  return safeName;
}

function normalizeDevotionalBookRecord(bookKey, bookInfo = {}, fallbackFile = '') {
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  if (!normalizedBookKey) {
    return null;
  }

  const normalized = {
    name: String(bookInfo?.name || '').trim() || normalizedBookKey,
    file: normalizeDevotionalFileName(bookInfo?.file || fallbackFile, normalizedBookKey),
  };

  const optionalFields = ['author', 'emoji', 'suffix', 'note'];
  for (const field of optionalFields) {
    const value = String(bookInfo?.[field] || '').trim();
    if (value) {
      normalized[field] = value;
    }
  }

  return normalized;
}

async function readDevotionalBooksSource(filePath) {
  try {
    if (!fsSync.existsSync(filePath)) {
      return {};
    }
    const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (error) {
    console.warn(`读取属灵书籍配置失败(${filePath}):`, error.message);
    return {};
  }
}

async function loadDevotionalBooksMap() {
  const staticBooks = await readDevotionalBooksSource(DEVOTIONAL_BOOKS_STATIC_FILE);
  const runtimeBooks = await readDevotionalBooksSource(DEVOTIONAL_BOOKS_RUNTIME_FILE);

  const merged = {};
  for (const [bookKey, bookInfo] of Object.entries(staticBooks)) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
    const normalizedBook = normalizeDevotionalBookRecord(normalizedBookKey, bookInfo, `${normalizedBookKey}-calendar.json`);
    if (!normalizedBookKey || !normalizedBook) {
      continue;
    }
    merged[normalizedBookKey] = normalizedBook;
  }

  for (const [bookKey, bookInfo] of Object.entries(runtimeBooks)) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
    const normalizedBook = normalizeDevotionalBookRecord(normalizedBookKey, bookInfo, `${normalizedBookKey}-calendar.json`);
    if (!normalizedBookKey || !normalizedBook) {
      continue;
    }
    merged[normalizedBookKey] = normalizedBook;
  }

  return merged;
}

function extractArrayData(raw) {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (Array.isArray(raw?.data)) {
    return raw.data;
  }
  return [];
}

function buildDateFormats(date = '') {
  const normalizedDate = String(date || '').trim();
  const dateFormats = [normalizedDate];
  const dateMatch = normalizedDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (dateMatch) {
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    dateFormats.push(`${month}-${day}`);
    dateFormats.push(`${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  return dateFormats.filter(Boolean);
}

function toISODate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return null;
  }

  const candidate = new Date(y, m - 1, d);
  if (
    candidate.getFullYear() !== y
    || candidate.getMonth() !== m - 1
    || candidate.getDate() !== d
  ) {
    return null;
  }

  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeCalendarDate(rawDate, defaultYear = new Date().getFullYear()) {
  const value = String(rawDate || '').trim();
  if (!value) {
    return null;
  }

  let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) {
    return toISODate(match[1], match[2], match[3]);
  }

  match = value.match(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})$/);
  if (match) {
    return toISODate(match[1], match[2], match[3]);
  }

  match = value.match(/^(\d{1,2})[-\/.](\d{1,2})$/);
  if (match) {
    return toISODate(defaultYear, match[1], match[2]);
  }

  match = value.match(/^(\d{1,2})月(\d{1,2})日?$/);
  if (match) {
    return toISODate(defaultYear, match[1], match[2]);
  }

  return null;
}

function normalizeDevotionalCalendarItem(item, { defaultYear = new Date().getFullYear() } = {}) {
  if (!item || typeof item !== 'object') {
    return null;
  }

  const rawDate = item.date || item.id || item.day || item.dayKey;
  const normalizedDate = normalizeCalendarDate(rawDate, defaultYear);
  const content = String(item.content || item.text || '').trim();

  if (!normalizedDate || !content) {
    return null;
  }

  const [yearText, monthText, dayText] = normalizedDate.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const weekday = String(item.weekday || '').trim() || WEEKDAY_NAMES_ZH[new Date(year, month - 1, day).getDay()];
  const nowIso = new Date().toISOString();

  const normalized = {
    id: normalizedDate,
    date: normalizedDate,
    year,
    month,
    day,
    weekday,
    content,
    created_at: item.created_at || nowIso,
    updated_at: nowIso,
  };

  const optionalFields = ['verse', 'quote', 'explanation', 'source'];
  for (const field of optionalFields) {
    const value = String(item[field] || '').trim();
    if (value) {
      normalized[field] = value;
    }
  }

  return normalized;
}

function normalizeDevotionalCalendarItems(items = [], options = {}) {
  if (!Array.isArray(items)) {
    return [];
  }

  const dedupe = new Map();
  for (const item of items) {
    const normalized = normalizeDevotionalCalendarItem(item, options);
    if (!normalized) {
      continue;
    }
    dedupe.set(normalized.id, normalized);
  }

  return Array.from(dedupe.values()).sort((a, b) => a.id.localeCompare(b.id));
}

const DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE = '以上内容节选自{作者}{弟兄/姐妹}的{书名}，由泛亚基督徒聚会中文查经组按日转载';

function resolveDevotionalFootnoteTemplate(bookInfo = {}) {
  const suffix = String(bookInfo?.suffix || '').trim();
  if (!suffix) {
    return DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE;
  }

  const hasTemplatePlaceholder = suffix.includes('{作者}') || suffix.includes('{弟兄/姐妹}') || suffix.includes('{书名}');
  return hasTemplatePlaceholder ? suffix : DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE;
}

function resolveDevotionalHonorific(meta = {}) {
  const explicitHonorific = String(meta?.honorific || '').trim();
  if (explicitHonorific.includes('姐妹')) {
    return '姐妹';
  }
  if (explicitHonorific.includes('弟兄')) {
    return '弟兄';
  }

  const suffix = String(meta?.suffix || '');
  if (suffix.includes('姐妹')) {
    return '姐妹';
  }
  if (suffix.includes('弟兄')) {
    return '弟兄';
  }

  return '弟兄/姐妹';
}

function normalizeDevotionalBookTitleForFootnote(bookName = '') {
  const normalized = String(bookName || '').trim().replace(/^《+|》+$/g, '').trim();
  return normalized ? `《${normalized}》` : '《圣徒日历》';
}

function renderDevotionalFootnote(template, meta = {}) {
  const safeTemplate = String(template || DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE).trim() || DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE;
  const author = String(meta?.author || '').trim();
  const bookName = normalizeDevotionalBookTitleForFootnote(meta?.bookName);
  const honorific = resolveDevotionalHonorific(meta);

  return safeTemplate
    .replace(/\{作者\}/g, author)
    .replace(/\{弟兄\/姐妹\}/g, honorific)
    .replace(/\{书名\}/g, bookName)
    .trim();
}

function isLikelyDevotionalFootnote(text = '') {
  const normalized = String(text || '').trim();
  return normalized.startsWith('以上') && normalized.includes('按日转载');
}

function appendDevotionalFootnote(content, footnote) {
  const normalizedContent = String(content || '').trimEnd();
  const normalizedFootnote = String(footnote || '').trim();

  if (!normalizedContent || !normalizedFootnote) {
    return normalizedContent || '';
  }

  if (normalizedContent.includes(normalizedFootnote)) {
    return normalizedContent;
  }

  const paragraphs = normalizedContent.split(/\n{2,}/);
  const lastParagraph = String(paragraphs[paragraphs.length - 1] || '').trim();

  if (isLikelyDevotionalFootnote(lastParagraph)) {
    paragraphs[paragraphs.length - 1] = normalizedFootnote;
    return paragraphs.filter(Boolean).join('\n\n');
  }

  return `${normalizedContent}\n\n${normalizedFootnote}`;
}

function buildSaintCalendarContentForSend(calendarEntry, bookInfo = {}) {
  if (!calendarEntry || typeof calendarEntry !== 'object') {
    return calendarEntry;
  }

  const content = String(calendarEntry.content || '').trim();
  if (!content) {
    return calendarEntry;
  }

  const template = resolveDevotionalFootnoteTemplate(bookInfo);
  const footnote = renderDevotionalFootnote(template, {
    author: String(bookInfo?.author || calendarEntry?.author || '').trim(),
    bookName: String(bookInfo?.name || calendarEntry?.source || '').trim(),
    honorific: String(bookInfo?.honorific || calendarEntry?.honorific || '').trim(),
    suffix: String(bookInfo?.suffix || '').trim(),
  });

  const nextContent = appendDevotionalFootnote(content, footnote);
  if (!nextContent || nextContent === content) {
    return calendarEntry;
  }

  return {
    ...calendarEntry,
    content: nextContent,
  };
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

  async getGroupMemberSnapshot(groupId) {
    return await getGroupMemberSnapshot(groupId);
  },

  async listGroupMemberSnapshots() {
    return await listGroupMemberSnapshots();
  },

  async saveGroupMemberSnapshot(snapshot) {
    return await saveGroupMemberSnapshot(snapshot);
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
  async listDevotionalBooks() {
    const booksMap = await loadDevotionalBooksMap();
    return Object.entries(booksMap)
      .map(([bookKey, bookInfo]) => ({
        key: bookKey,
        ...bookInfo,
      }))
      .sort((a, b) => a.key.localeCompare(b.key));
  },

  async getDevotionalBook(bookKey) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
    if (!normalizedBookKey) {
      return null;
    }

    const booksMap = await loadDevotionalBooksMap();
    const bookInfo = booksMap[normalizedBookKey];
    if (!bookInfo) {
      return null;
    }
    return { key: normalizedBookKey, ...bookInfo };
  },

  async saveDevotionalBook(bookKey, bookInfo = {}) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
    if (!normalizedBookKey) {
      throw new Error('bookKey 无效');
    }

    const normalizedBook = normalizeDevotionalBookRecord(normalizedBookKey, bookInfo, `${normalizedBookKey}-calendar.json`);
    if (!normalizedBook) {
      throw new Error('书籍配置无效');
    }

    const runtimeBooks = await readDevotionalBooksSource(DEVOTIONAL_BOOKS_RUNTIME_FILE);
    runtimeBooks[normalizedBookKey] = normalizedBook;
    await writeJSON(DEVOTIONAL_BOOKS_RUNTIME_FILE, runtimeBooks);

    return { key: normalizedBookKey, ...normalizedBook };
  },

  async saveDevotionalCalendar(bookKey, items = [], options = {}) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
    if (!normalizedBookKey) {
      throw new Error('bookKey 无效');
    }

    const booksMap = await loadDevotionalBooksMap();
    const existingBook = booksMap[normalizedBookKey] || {};
    const normalizedBook = normalizeDevotionalBookRecord(
      normalizedBookKey,
      {
        ...existingBook,
        ...options,
      },
      `${normalizedBookKey}-calendar.json`
    );

    if (!normalizedBook) {
      throw new Error('书籍配置无效');
    }

    const normalizedItems = normalizeDevotionalCalendarItems(items, {
      defaultYear: options.defaultYear,
    });
    if (!normalizedItems.length) {
      throw new Error('未解析出有效日历内容');
    }

    const filePath = path.join(DATA_DIR, normalizedBook.file);
    let existing = { data: [] };
    if (fsSync.existsSync(filePath)) {
      const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
      existing = Array.isArray(raw) ? { data: raw } : raw;
    }

    const overwrite = options.overwrite === true;
    const existingData = extractArrayData(existing);
    const mergedMap = new Map(existingData.map(item => [String(item.id || item.date), item]));

    let added = 0;
    let updated = 0;
    for (const item of normalizedItems) {
      const key = item.id;
      const has = mergedMap.has(key);
      if (has && !overwrite) {
        continue;
      }
      if (has) {
        updated++;
      } else {
        added++;
      }
      mergedMap.set(key, item);
    }

    const mergedData = Array.from(mergedMap.values()).sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const currentVersion = Number(existing?.meta?.version || 0) || 0;
    const nextPayload = {
      data: mergedData,
      total_count: mergedData.length,
      year: options.defaultYear || new Date().getFullYear(),
      meta: {
        version: currentVersion + 1,
        updated_at: new Date().toISOString(),
        source: 'devotional-import',
        bookKey: normalizedBookKey,
      }
    };
    await writeJSON(filePath, nextPayload);

    await this.saveDevotionalBook(normalizedBookKey, normalizedBook);

    return {
      bookKey: normalizedBookKey,
      file: normalizedBook.file,
      added,
      updated,
      total: mergedData.length,
      parsed: normalizedItems.length,
    };
  },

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

  async getSaintCalendar(date, options = {}) {
    const dateText = String(date || '').trim();
    if (!dateText) {
      return null;
    }

    const selectedBookKey = normalizeDevotionalBookKey(options.bookKey || process.env.DEVOTIONAL_BOOK || 'kuangye') || 'kuangye';
    const dateFormats = buildDateFormats(dateText);
    const dateMatch = dateText.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    const requestMonth = dateMatch ? Number(dateMatch[2]) : null;
    const requestDay = dateMatch ? Number(dateMatch[3]) : null;

    const booksMap = await loadDevotionalBooksMap();
    const selectedBook = booksMap[selectedBookKey] || null;
    const shouldAppendFootnote = options?.forSend === true;

    const withFootnoteForSend = (entry, bookInfo = {}) => {
      if (!shouldAppendFootnote) {
        return entry;
      }
      return buildSaintCalendarContentForSend(entry, bookInfo);
    };
    const legacyBook = booksMap.shengtulili || selectedBook || null;

    if (selectedBook?.file) {
      const dataPaths = [
        path.join(DATA_DIR, selectedBook.file),
        path.join(__dirname, '../static-data', selectedBook.file),
      ];

      for (const dataPath of dataPaths) {
        try {
          if (!fsSync.existsSync(dataPath)) {
            continue;
          }
          const raw = JSON.parse(await fs.readFile(dataPath, 'utf-8'));
          const list = extractArrayData(raw);
          for (const dateFormat of dateFormats) {
            const matched = list.find(item => item.id === dateFormat || item.date === dateFormat);
            if (matched) {
              return withFootnoteForSend(matched, selectedBook || {});
            }
          }
        } catch (error) {
          console.warn(`读取书籍日历失败(${dataPath}):`, error.message);
        }
      }
    }

    const legacyPaths = [
      path.join(__dirname, '../static-data/saint-calendar.json'),
      path.join(DATA_DIR, 'saint-calendar.json')
    ];
    for (const dataPath of legacyPaths) {
      try {
        if (!fsSync.existsSync(dataPath)) {
          continue;
        }
        const raw = JSON.parse(await fs.readFile(dataPath, 'utf-8'));
        const list = extractArrayData(raw);
        for (const dateFormat of dateFormats) {
          const matched = list.find(item => item.id === dateFormat || item.date === dateFormat);
          if (matched) {
            return withFootnoteForSend(matched, legacyBook || {});
          }
        }
      } catch (error) {
        console.warn(`读取 ${dataPath} 失败:`, error.message);
      }
    }

    console.log('本地无数据，从 Gist 获取圣徒日历...');
    let calendar = null;

    const content = await fetchTextWithRetry(SAINT_CALENDAR_GIST_URL);
    if (content) {
      const gistDateMatch = content.match(/[🌹🌿🏜️🌾🌅][^\n]+ (\d{1,2})\.(\d{1,2})[🌹🌿🏜️🌾🌅]/);
      if (gistDateMatch) {
        const gistMonth = Number(gistDateMatch[1]);
        const gistDay = Number(gistDateMatch[2]);

        if (requestMonth === gistMonth && requestDay === gistDay) {
          calendar = {
            id: dateText,
            date: dateText,
            year: dateMatch ? Number(dateMatch[1]) : new Date().getFullYear(),
            month: gistMonth,
            day: gistDay,
            content: content.trim(),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            source: 'gist'
          };
        }
      }
    }

    if (calendar) {
      const localDataPath = path.join(DATA_DIR, 'saint-calendar.json');
      try {
        let allCalendars = [];
        let currentVersion = 0;
        if (fsSync.existsSync(localDataPath)) {
          const existing = JSON.parse(await fs.readFile(localDataPath, 'utf-8'));
          allCalendars = extractArrayData(existing);
          currentVersion = Number(Array.isArray(existing) ? 0 : existing?.meta?.version || 0) || 0;
        }

        const exists = allCalendars.some(c => (c.id && c.id === calendar.id) || (c.date && c.date === calendar.date));
        if (!exists) {
          allCalendars.push(calendar);
          const payload = {
            data: allCalendars,
            total_count: allCalendars.length,
            meta: {
              version: currentVersion + 1,
              updated_at: new Date().toISOString(),
              source: 'gist-sync'
            }
          };
          await writeJSON(localDataPath, payload);
        }
      } catch (error) {
        console.error('保存圣徒日历失败:', error.message);
      }
      return withFootnoteForSend(calendar, legacyBook || {});
    }

    return null;
  },

  async saveBibleReadingPlans(plans = []) {
    try {
      const filePath = path.join(DATA_DIR, 'reading-plans.json');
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
        const currentVersion = Number(existing?.meta?.version || 0) || 0;
        existing.meta = {
          version: currentVersion + 1,
          updated_at: new Date().toISOString(),
          source: 'api-import'
        };
        await writeJSON(filePath, existing);
      }

      return { added: toAdd.length, total: existing.data.length };
    } catch (error) {
      console.error('保存读经计划失败:', error);
      throw error;
    }
  },

  async saveSaintCalendar(items = []) {
    try {
      return await this.saveDevotionalCalendar('shengtulili', items, {
        name: '圣徒日历',
        author: '倪柝声',
        emoji: '🌹',
        file: 'shengtulili-calendar.json',
        overwrite: false,
      });
    } catch (error) {
      console.error('保存圣徒日历失败:', error);
      throw error;
    }
  },

  // 更新用户读经状态（不递减 unreadDays，递减由调用方统一处理）
  async updateUserReadingStatus(userId, date, status) {
    try {
      const safeDate = String(date).replace(/[:/\\*?"<>|]/g, '_');
      const key = `reading-status_${userId}_${safeDate}`;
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
      const safeDate = String(date).replace(/[:/\\*?"<>|]/g, '_');
      const key = `reading-status_${userId}_${safeDate}`;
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
      if (!fsSync.existsSync(DATA_DIR)) {
        fsSync.mkdirSync(DATA_DIR, { recursive: true });
      }
      const filePath = path.join(DATA_DIR, `${key}.json`);
      await writeJSON(filePath, JSON.parse(content));
      return true;
    } catch (error) {
      console.error('写入文件失败:', error);
      return false;
    }
  },

  async _readFromFile(key) {
    try {
      if (!fsSync.existsSync(DATA_DIR)) {
        return null;
      }
      const filePath = path.join(DATA_DIR, `${key}.json`);
      const content = await fs.readFile(filePath, 'utf8');
      return content;
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.error('读取文件失败:', error);
      }
      return null;
    }
  },

  // ===== WhatsApp消息存储 =====

  // 保存WhatsApp消息
  async saveWhatsAppMessage(message) {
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
  },

  // 批量保存WhatsApp消息
  async saveWhatsAppMessages(messages) {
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
  },

  // 获取WhatsApp消息
  async getWhatsAppMessages(filters = {}) {
    try {
      const messagesFile = path.join(DATA_DIR, 'whatsapp-messages.json');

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

  // 清理过期业务日窗口外的消息（保留最近两个业务日）
  async cleanupOldMessages() {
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

      const { config, businessDate } = await resolveRecentBusinessDateRange(2);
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
  },

  // 按群组与时间阈值清理消息
  async cleanupMessagesBeforeTimestamp(chatId, beforeTimestamp) {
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
  },

  // 保存打卡记录
  async saveCheckinRecord(record) {
    try {
      let checkins = await readCheckinRecords();

      const checkinId = record.id || randomUUID();
      checkins.push({
        id: checkinId,
        userId: record.userId,
        userName: record.userName || null,
        whatsappId: record.whatsappId,
        date: record.date,
        messageId: record.messageId,
        content: record.content,
        days: record.days ?? null,
        chatId: record.chatId || null,
        timestamp: record.timestamp || Date.now(),
        autoDetected: record.autoDetected || false,
        source: record.source || (record.autoDetected ? 'whatsapp-auto' : 'manual'),
        locked: record.locked || false
      });

      await writeCheckinRecords(checkins);
      return { success: true, checkinId };
    } catch (error) {
      console.error('保存打卡记录失败:', error);
      throw error;
    }
  },

  // 获取打卡记录
  async getCheckinRecords(filters = {}) {
    try {
      // 兼容旧过滤键
      if (filters?.startDate && !filters?.fromDate) {
        filters = { ...filters, fromDate: filters.startDate };
      }
      if (filters?.endDate && !filters?.toDate) {
        filters = { ...filters, toDate: filters.endDate };
      }

      let checkins = await readCheckinRecords();

      if (filters.userId) {
        checkins = checkins.filter(c => c.userId === filters.userId);
      }
      if (filters.whatsappId) {
        checkins = checkins.filter(c => c.whatsappId === filters.whatsappId);
      }
      if (filters.chatId) {
        checkins = checkins.filter(c => c.chatId === filters.chatId);
      }
      if (filters.date) {
        checkins = checkins.filter(c => c.date === filters.date);
      }
      if (filters.messageId) {
        checkins = checkins.filter(c => c.messageId === filters.messageId);
      }
      if (filters.fromDate) {
        checkins = checkins.filter(c => c.date >= filters.fromDate);
      }
      if (filters.toDate) {
        checkins = checkins.filter(c => c.date <= filters.toDate);
      }
      if (filters.sourceType === 'auto') {
        checkins = checkins.filter(c => c.autoDetected === true || String(c.source || '').startsWith('whatsapp-auto'));
      } else if (filters.sourceType === 'manual') {
        checkins = checkins.filter(c => c.autoDetected !== true && !String(c.source || '').startsWith('whatsapp-auto'));
      }

      return checkins;
    } catch (error) {
      console.error('获取打卡记录失败:', error);
      return [];
    }
  },

  // 删除单条打卡记录
  async deleteCheckinRecord(recordId) {
    try {
      const checkins = await readCheckinRecords();
      const originalLength = checkins.length;
      const filtered = checkins.filter(c => c.id !== recordId);

      await writeCheckinRecords(filtered);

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
      const checkins = await readCheckinRecords();
      const targetRecords = checkins.filter(c => c.userId === userId && c.date === date);

      if (targetRecords.length <= 1) {
        return { success: true, deletedCount: 0 };
      }

      targetRecords.sort((a, b) => a.timestamp - b.timestamp);
      const keepRecord = targetRecords[0];
      const deleteIds = targetRecords.slice(1).map(r => r.id);
      const filtered = checkins.filter(c => !deleteIds.includes(c.id));

      await writeCheckinRecords(filtered);

      console.log(`✅ 去重打卡记录: 用户 ${userId} 日期 ${date}，删除 ${deleteIds.length} 条重复记录`);

      return { success: true, deletedCount: deleteIds.length, keptRecordId: keepRecord.id };
    } catch (error) {
      console.error('去重打卡记录失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 获取最近N个业务日的打卡记录
  async getRecentCheckins(days = 2) {
    try {
      const checkins = await readCheckinRecords();
      const { startDate, normalizedDays } = await resolveRecentBusinessDateRange(days);

      const recentCheckins = checkins.filter(c => c.date >= startDate);
      console.log(`📊 获取最近 ${normalizedDays} 个业务日的打卡记录: ${recentCheckins.length} 条`);
      return recentCheckins;
    } catch (error) {
      console.error('获取最近打卡记录失败:', error);
      return [];
    }
  },

  async appendNoKeywordInbox(items = []) {
    try {
      const config = await this.getAutoCheckinConfig();
      const incoming = normalizeNoKeywordInbox(items).map(item => ({ ...item, status: 'pending' }));
      if (!incoming.length) {
        return { success: true, added: 0, total: (config.noKeywordInbox || []).length };
      }

      const existing = Array.isArray(config.noKeywordInbox) ? config.noKeywordInbox : [];
      const dedupe = new Set(existing.map(item => `${item.groupId}|${item.messageId}|${item.rawText}`));
      const merged = [...existing];
      let added = 0;

      for (const item of incoming) {
        const key = `${item.groupId}|${item.messageId}|${item.rawText}`;
        if (dedupe.has(key)) continue;
        dedupe.add(key);
        merged.push(item);
        added++;
      }

      const pendingByDay = new Map();
      for (const item of merged) {
        if (item.status !== 'pending') continue;
        const key = `${item.groupId}|${item.date}`;
        const list = pendingByDay.get(key) || [];
        list.push(item);
        pendingByDay.set(key, list);
      }

      const trimmedPending = [];
      for (const list of pendingByDay.values()) {
        list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        trimmedPending.push(...list.slice(0, 300));
      }

      const processed = merged.filter(item => item.status === 'processed').slice(-200);
      const nextInbox = [...trimmedPending, ...processed]
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

      await this.saveAutoCheckinConfig({
        ...config,
        noKeywordInbox: nextInbox,
      });

      return { success: true, added, total: nextInbox.length };
    } catch (error) {
      console.error('追加未命中语料失败:', error);
      return { success: false, error: error.message };
    }
  },

  async listNoKeywordInbox(filters = {}) {
    try {
      const config = await this.getAutoCheckinConfig();
      let items = Array.isArray(config.noKeywordInbox) ? [...config.noKeywordInbox] : [];

      if (filters?.groupId) {
        items = items.filter(item => item.groupId === filters.groupId);
      }
      if (filters?.status) {
        items = items.filter(item => item.status === filters.status);
      }
      if (filters?.date) {
        items = items.filter(item => item.date === filters.date);
      }
      if (filters?.fromDate) {
        items = items.filter(item => item.date >= filters.fromDate);
      }
      if (filters?.toDate) {
        items = items.filter(item => item.date <= filters.toDate);
      }

      if (filters?.limit) {
        const limit = Math.max(1, Math.min(Number(filters.limit) || 200, 1000));
        items = items.slice(0, limit);
      }

      return items;
    } catch (error) {
      console.error('查询未命中语料失败:', error);
      return [];
    }
  },

  async markNoKeywordInboxProcessed(ids = []) {
    try {
      const normalizedIds = Array.isArray(ids)
        ? ids.map(id => String(id || '').trim()).filter(Boolean)
        : [];
      if (!normalizedIds.length) {
        return { success: false, error: 'ids_required' };
      }

      const config = await this.getAutoCheckinConfig();
      const idSet = new Set(normalizedIds);
      let updated = 0;
      const noKeywordInbox = (Array.isArray(config.noKeywordInbox) ? config.noKeywordInbox : []).map(item => {
        if (!idSet.has(item.id)) {
          return item;
        }
        if (item.status !== 'processed') {
          updated++;
        }
        return { ...item, status: 'processed' };
      });

      await this.saveAutoCheckinConfig({
        ...config,
        noKeywordInbox,
      });

      return { success: true, updated };
    } catch (error) {
      console.error('更新未命中语料状态失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 保存自动打卡配置
  async saveAutoCheckinConfig(config) {
    try {
      const configFile = path.join(DATA_DIR, 'auto-checkin-config.json');
      await writeJSON(configFile, normalizeAutoCheckinConfig(config));
      return { success: true };
    } catch (error) {
      console.error('保存自动打卡配置失败:', error);
      throw error;
    }
  },

  // 获取自动打卡配置
  async getAutoCheckinConfig() {
    try {
      const configFile = path.join(DATA_DIR, 'auto-checkin-config.json');

      if (!fsSync.existsSync(configFile)) {
        return buildDefaultAutoCheckinConfig();
      }

      const content = await fs.readFile(configFile, 'utf-8');
      const parsed = JSON.parse(content);
      const normalized = normalizeAutoCheckinConfig(parsed);
      if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
        await writeJSON(configFile, normalized);
      }
      return normalized;
    } catch (error) {
      console.error('获取自动打卡配置失败:', error);
      return buildDefaultAutoCheckinConfig();
    }
  },

  async getBatchProcessState() {
    const filePath = path.join(DATA_DIR, 'batch-process-state.json');
    if (!fsSync.existsSync(filePath)) {
      return buildDefaultBatchProcessState();
    }
    const content = await fs.readFile(filePath, 'utf-8');
    return normalizeBatchProcessState(JSON.parse(content));
  },

  async updateBatchProcessState(state) {
    const filePath = path.join(DATA_DIR, 'batch-process-state.json');
    const currentState = await this.getBatchProcessState();
    const normalizedInput = normalizeBatchProcessState(state);
    const mergedGroups = {
      ...currentState.groups,
      ...normalizedInput.groups,
    };

    const lastReportMessageId = normalizedInput.legacy?.lastReportMessageId ?? currentState.legacy?.lastReportMessageId ?? null;
    const lastReportTimestamp = normalizedInput.legacy?.lastReportTimestamp ?? currentState.legacy?.lastReportTimestamp ?? null;
    const nextState = {
      version: 2,
      groups: mergedGroups,
      legacy: {
        lastReportMessageId,
        lastReportTimestamp,
      },
      lastReportMessageId,
      lastReportTimestamp,
    };

    await writeJSON(filePath, nextState);
  },

  // 清除所有打卡记录的锁定状态（在每日重置时调用）
  async clearCheckinRecordLocks() {
    try {
      const checkins = await readCheckinRecords();
      if (checkins.length === 0) {
        return { success: true, cleared: 0 };
      }

      let updatedCount = 0;
      const updatedCheckins = checkins.map(checkin => {
        if (checkin.locked) {
          updatedCount++;
          return { ...checkin, locked: false };
        }
        return checkin;
      });

      if (updatedCount > 0) {
        await writeCheckinRecords(updatedCheckins);
      }

      return { success: true, cleared: updatedCount };
    } catch (error) {
      console.error('清除打卡记录锁定状态失败:', error);
      return { success: false, error: error.message };
    }
  },

  async getCheckinRecordById(recordId) {
    try {
      if (!recordId) return null;
      const checkins = await readCheckinRecords();
      const record = checkins.find(checkin => checkin?.id === recordId);
      return record ? { ...record } : null;
    } catch (error) {
      console.error('按ID获取打卡记录失败:', error);
      return null;
    }
  },

  // 按记录ID更新锁定状态（推荐主键）
  async updateCheckinRecordLockById(recordId, locked) {
    try {
      const checkins = await readCheckinRecords();
      if (checkins.length === 0) {
        return { success: false, error: 'no_records' };
      }

      const index = checkins.findIndex(c => c.id === recordId);
      if (index === -1) {
        return { success: false, error: 'not_found' };
      }

      const previousRecord = { ...checkins[index] };
      const prevLocked = Boolean(previousRecord.locked);
      const nextLocked = Boolean(locked);
      if (prevLocked === nextLocked) {
        return {
          success: true,
          updated: 0,
          record: { ...previousRecord },
          previousRecord,
          previousLocked: prevLocked,
        };
      }

      const updatedRecord = { ...previousRecord, locked: nextLocked };
      checkins[index] = updatedRecord;
      await writeCheckinRecords(checkins);
      return {
        success: true,
        updated: 1,
        record: updatedRecord,
        previousRecord,
        previousLocked: prevLocked,
      };
    } catch (error) {
      console.error('按ID更新打卡记录锁定状态失败:', error);
      return { success: false, error: error.message };
    }
  },

  // 原位更新指定用户某日的锁定状态，避免重复写入
  async updateCheckinRecordLock(whatsappId, date, locked) {
    try {
      const checkins = await readCheckinRecords();
      if (checkins.length === 0) {
        return { success: false, error: 'no_records' };
      }

      let updated = 0;
      const updatedCheckins = checkins.map(c => {
        if (c.whatsappId === whatsappId && c.date === date) {
          updated++;
          return { ...c, locked };
        }
        return c;
      });

      if (updated > 0) {
        await writeCheckinRecords(updatedCheckins);
      }

      return { success: true, updated };
    } catch (error) {
      console.error('更新打卡记录锁定状态失败:', error);
      return { success: false, error: error.message };
    }
  },

  // ========== 联系人通讯录 CRUD ==========

  async readContacts() {
    const data = await readJSON(CONTACTS_FILE, { defaultValue: { contacts: [], tags: [], lastSyncAt: null } });
    return data;
  },

  async writeContacts(data) {
    await writeJSON(CONTACTS_FILE, data);
  },

  async getContacts({ q, tag, linked, groupId, page = 1, pageSize = 50 } = {}) {
    const data = await this.readContacts();
    let list = data.contacts || [];

    const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    if (normalizedGroupId) {
      const snapshots = await this.listGroupMemberSnapshots();
      const membersByGroupId = new Map(
        snapshots
          .filter(g => g?.groupId)
          .map(g => [
            g.groupId,
            new Set((g.members || []).map(m => m?.jid).filter(Boolean))
          ])
      );

      const members = membersByGroupId.get(normalizedGroupId) || new Set();
      list = list.filter(contact => {
        const jids = (contact.whatsappJids || []).map(j => j?.jid).filter(Boolean);
        return jids.some(jid => members.has(jid));
      });
    }

    if (q) {
      const lower = q.toLowerCase();
      list = list.filter(c =>
        (c.displayName || '').toLowerCase().includes(lower) ||
        (c.pushName || '').toLowerCase().includes(lower) ||
        (c.phones || []).some(p => p.number?.includes(q)) ||
        (c.whatsappJids || []).some(j => j.jid?.includes(q)) ||
        (c.note || '').toLowerCase().includes(lower)
      );
    }

    if (tag) {
      list = list.filter(c => (c.tags || []).includes(tag));
    }

    if (linked === 'yes') {
      list = list.filter(c => (c.linkedUserIds || []).length > 0);
    } else if (linked === 'no') {
      list = list.filter(c => (c.linkedUserIds || []).length === 0);
    }

    const total = list.length;
    const start = (page - 1) * pageSize;
    const items = list.slice(start, start + pageSize);

    return { contacts: items, total, page, pageSize };
  },

  async getContactById(id) {
    const data = await this.readContacts();
    return (data.contacts || []).find(c => c.id === id) || null;
  },

  async addContact(contactData) {
    const data = await this.readContacts();
    const now = new Date().toISOString();
    const newContact = {
      id: `ct_${Date.now()}`,
      displayName: '',
      pushName: '',
      phones: [],
      whatsappJids: [],
      tags: [],
      note: '',
      linkedUserIds: [],
      source: 'manual',
      createdAt: now,
      updatedAt: now,
      ...contactData,
    };
    data.contacts.push(newContact);
    await this.writeContacts(data);
    return newContact;
  },

  async updateContact(id, updates) {
    const data = await this.readContacts();
    const idx = data.contacts.findIndex(c => c.id === id);
    if (idx === -1) return null;
    data.contacts[idx] = { ...data.contacts[idx], ...updates, updatedAt: new Date().toISOString() };
    await this.writeContacts(data);
    return data.contacts[idx];
  },

  async deleteContact(id) {
    const data = await this.readContacts();
    const before = data.contacts.length;
    data.contacts = data.contacts.filter(c => c.id !== id);
    if (data.contacts.length === before) return null;
    await this.writeContacts(data);
    return { success: true };
  },

  async findContactByJid(jid) {
    const normalizedJid = normalizeJid(jid) || jid;
    const data = await this.readContacts();
    return (data.contacts || []).find(c =>
      (c.whatsappJids || []).some(j => (normalizeJid(j.jid) || j.jid) === normalizedJid)
    ) || null;
  },

  // 按手机号查找联系人（用于同步时按号码去重）
  async findContactByPhone(phone) {
    if (!phone) return null;
    const data = await this.readContacts();
    return (data.contacts || []).find(c =>
      (c.phones || []).some(p => p.number === phone)
    ) || null;
  },

  async getUserByWhatsappContactId(jid) {
    const normalizedJid = normalizeJid(jid) || jid;
    const users = await this.getUsers();
    return users.find(user => {
      const currentJid = normalizeJid(user?.whatsapp_contact_id) || user?.whatsapp_contact_id;
      return currentJid === normalizedJid;
    }) || null;
  },

  async createOrPromoteDevotionalUser({ jid, name, phone, primaryGroupId = null, source = 'manual', evidence = null, markedBy = null } = {}) {
    const normalizedJid = normalizeJid(jid);
    if (!normalizedJid) {
      throw new Error('缺少有效的 WhatsApp JID');
    }

    const normalizedPhone = normalizePhoneValue(phone || normalizedJid.split('@')[0]) || null;
    const nowIso = new Date().toISOString();
    const existingByJid = await this.getUserByWhatsappContactId(normalizedJid);
    const existingByPhone = !existingByJid && normalizedPhone ? await this.getUserByPhone(normalizedPhone) : null;
    const targetUser = existingByJid || existingByPhone;

    if (targetUser) {
      const updates = {
        whatsapp_contact_id: normalizedJid,
        ...(normalizedPhone ? { whatsapp_phone: normalizedPhone } : {}),
        isDevotionalUser: true,
        devotionalSource: targetUser.devotionalSource || source,
        devotionalMarkedAt: targetUser.devotionalMarkedAt || nowIso,
        devotionalMarkedBy: targetUser.devotionalMarkedBy || markedBy,
        devotionalEvidence: targetUser.devotionalEvidence || evidence,
      };
      // 仅在用户尚无 primaryGroupId 时才从消息来源群组回填
      if (primaryGroupId && !targetUser.primaryGroupId) {
        updates.primaryGroupId = primaryGroupId;
      }
      return await this.updateUser(targetUser.id, updates);
    }

    return await this.addUser({
      name: String(name || normalizedJid.split('@')[0]).trim() || normalizedJid.split('@')[0],
      isRead: false,
      unreadDays: 1,
      frozen: false,
      createdAt: nowIso,
      whatsapp_contact_id: normalizedJid,
      ...(normalizedPhone ? { whatsapp_phone: normalizedPhone } : {}),
      ...(primaryGroupId ? { primaryGroupId } : {}),
      isDevotionalUser: true,
      devotionalSource: source,
      devotionalMarkedAt: nowIso,
      devotionalMarkedBy: markedBy,
      devotionalEvidence: evidence,
    });
  },

  async markUserAsDevotional(userId, { source = 'manual', markedBy = null, evidence = null, whatsappContactId = null, whatsappPhone = null } = {}) {
    const existing = await this.getUserById(userId);
    if (!existing) {
      return null;
    }

    const nowIso = new Date().toISOString();
    const updates = {
      isDevotionalUser: true,
      devotionalSource: source,
      devotionalMarkedAt: existing.devotionalMarkedAt || nowIso,
      devotionalMarkedBy: markedBy,
      devotionalEvidence: evidence,
    };

    if (whatsappContactId) {
      updates.whatsapp_contact_id = normalizeJid(whatsappContactId) || whatsappContactId;
    }
    const normalizedPhone = normalizePhoneValue(whatsappPhone || whatsappContactId);
    if (normalizedPhone) {
      updates.whatsapp_phone = normalizedPhone;
    }

    return await this.updateUser(userId, updates);
  },

  async upsertUserJid(jid, payload) {
    return await upsertUserJid(jid, payload);
  },

  async listUserJids() {
    return await listUserJids();
  },

  async getContactTags() {
    const data = await this.readContacts();
    return data.tags || [];
  },

  async updateContactTags(tags) {
    const data = await this.readContacts();
    data.tags = tags;
    await this.writeContacts(data);
    return tags;
  },

  async setContactsSyncTime() {
    const data = await this.readContacts();
    data.lastSyncAt = new Date().toISOString();
    await this.writeContacts(data);
  }
};
const USER_JIDS_FILE = path.join(DATA_DIR, 'user-jids.json');

async function readUserJids() {
  try {
    const content = await fs.readFile(USER_JIDS_FILE, 'utf8');
    return JSON.parse(content);
  } catch (error) {
    return [];
  }
}

async function writeUserJids(jids) {
  await writeJSON(USER_JIDS_FILE, jids);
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

    const { businessDate } = await resolveRecentBusinessDateRange(2);
    const retainedDates = new Set([
      shiftOperationalDate(businessDate, -1),
      businessDate,
    ]);

    let deletedCount = 0;
    for (const file of statusFiles) {
      const match = file.match(/reading-status_\d+_(\d{4}-\d{2}-\d{2})\.json$/);
      if (match) {
        const fileDate = match[1];
        if (!retainedDates.has(fileDate)) {
          await fs.unlink(path.join(DATA_DIR, file));
          deletedCount++;
        }
      }
    }

    if (deletedCount > 0) {
      console.log(`🗑️ 清理了 ${deletedCount} 个超出最近两个业务日的每日状态文件`);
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

export { db, upsertUserJid, listUserJids, cleanupOldReadingStatus, saveGroupMemberSnapshot, getGroupMemberSnapshot, listGroupMemberSnapshots };
export default { db, upsertUserJid, listUserJids, cleanupOldReadingStatus, stopLocalDbTasks, saveGroupMemberSnapshot, getGroupMemberSnapshot, listGroupMemberSnapshots };