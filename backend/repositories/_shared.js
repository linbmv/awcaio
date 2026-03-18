// 仓库共享基础设施：路径常量、数据读写工具、通用规范化函数
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';
import { fileURLToPath } from 'url';
import { readJSON, writeJSON } from '../data-store.js';
import { normalizeJid } from '../../api/_lib/user-mapping.js';
import { normalizeTimestamp } from '../utils/normalize-timestamp.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 数据文件路径（支持 DATA_DIR 环境变量覆盖，便于测试隔离）
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'local-data.json');
const CHECKINS_FILE = path.join(DATA_DIR, 'checkin-records.json');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');
const GROUP_MEMBERS_FILE = path.join(DATA_DIR, 'group-memberships.json');
const DEVOTIONAL_BOOKS_RUNTIME_FILE = path.join(DATA_DIR, 'devotional-books.json');
const DEVOTIONAL_BOOKS_STATIC_FILE = path.join(__dirname, '../../static-data/devotional-books.json');
const WEEKDAY_NAMES_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// 确保数据目录存在
if (!fsSync.existsSync(DATA_DIR)) {
  fsSync.mkdirSync(DATA_DIR, { recursive: true });
}

// 读写核心数据文件
async function readData() {
  try {
    const data = await fs.readFile(DATA_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    return {
      users: [],
      config: { resetHour: 4, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null }
    };
  }
}

async function writeData(users, config) {
  await writeJSON(DATA_FILE, { users, config });
}

// 打卡记录读写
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

// 电话号码规范化
function normalizePhoneValue(value) {
  if (value === null || value === undefined) return '';
  const cleaned = String(value).trim().replace(/[+\s-]/g, '');
  return cleaned.replace(/\D/g, '');
}

// 数组数据提取
function extractArrayData(raw) {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (Array.isArray(raw?.data)) {
    return raw.data;
  }
  return [];
}

// 日期格式工具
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

export {
  fs,
  path,
  fsSync,
  readJSON,
  writeJSON,
  normalizeJid,
  normalizeTimestamp,
  DATA_DIR,
  DATA_FILE,
  CHECKINS_FILE,
  CONTACTS_FILE,
  GROUP_MEMBERS_FILE,
  DEVOTIONAL_BOOKS_RUNTIME_FILE,
  DEVOTIONAL_BOOKS_STATIC_FILE,
  WEEKDAY_NAMES_ZH,
  readData,
  writeData,
  readCheckinRecords,
  writeCheckinRecords,
  normalizePhoneValue,
  extractArrayData,
  buildDateFormats,
};
