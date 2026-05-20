// 仓库共享基础设施：路径常量、数据读写工具、通用规范化函数
import fs from 'fs/promises';
import path from 'path';
import fsSync from 'fs';
import { fileURLToPath } from 'url';
import { readJSON, readJSONIfMissing, readJSONStrict, updateJSON, writeJSON } from '../data-store.js';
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

// local-data.json 读-改-写 互斥锁
// 所有对 local-data.json 的修改操作必须通过此锁串行化，
// 避免并发 read-modify-write 导致后写覆盖先写的更新丢失
let _dataLock = Promise.resolve();

function withDataLock(fn) {
  let releaseLock;
  const acquired = new Promise(r => { releaseLock = r; });

  const prevLock = _dataLock;
  _dataLock = acquired;

  return (async () => {
    await prevLock;
    try {
      return await fn();
    } finally {
      releaseLock();
    }
  })();
}

// 读写核心数据文件
async function readData() {
  return readJSONIfMissing(DATA_FILE, {
    users: [],
    config: { resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null }
  });
}

async function writeData(users, config) {
  await writeJSON(DATA_FILE, { users, config });
}

// 打卡记录读写
async function readCheckinRecords() {
  if (!fsSync.existsSync(CHECKINS_FILE)) {
    return [];
  }

  const parsed = await readJSONStrict(CHECKINS_FILE);
  if (!Array.isArray(parsed)) {
    throw new Error('invalid_checkin_records_shape');
  }
  return parsed;
}

async function writeCheckinRecords(records) {
  await writeJSON(CHECKINS_FILE, records);
}

async function updateCheckinRecords(mutator) {
  return updateJSON(CHECKINS_FILE, async (current) => {
    const list = Array.isArray(current) ? current : [];
    const next = await mutator(list);
    if (next === undefined) return list;
    if (!Array.isArray(next)) {
      throw new Error('updateCheckinRecords mutator must return an array');
    }
    return next;
  }, { defaultValue: [] });
}

// 电话号码规范化
function normalizePhoneValue(value) {
  if (value === null || value === undefined) return '';
  const cleaned = String(value).trim().replace(/[+\s-]/g, '');
  return cleaned.replace(/\D/g, '');
}

// 从 JID 安全提取手机号，仅支持 @s.whatsapp.net / @c.us；@lid 等非电话 JID 返回 null
function phoneFromJid(jid) {
  if (!jid) return null;
  const str = String(jid).trim();
  if (!str.includes('@')) return null;
  const [local, domain] = str.split('@');
  if (domain === 's.whatsapp.net' || domain === 'c.us') {
    const base = (local || '').split(':')[0];
    const digits = base.replace(/\D/g, '');
    return digits || null;
  }
  return null;
}

/**
 * 判断给定的电话号码是否实际上是某个 @lid JID 的本地标识符。
 *
 * 场景：WhatsApp 在社区/隐藏号码场景下传来的 sender 是 `<15位随机数字>@lid`，
 * 历史代码把该数字段当成手机号写入 user.whatsapp_phone / contact.phones，
 * 导致名册显示形似电话的 LID 字串。新写入路径必须用此函数兜底，
 * 凡是和当前 JID 本地段相同的电话值都视为脏数据，返回 true 让调用方丢弃。
 */
function isLidLocalNumber(value, jid) {
  if (value === null || value === undefined) return false;
  const jidStr = String(jid || '').trim();
  if (!jidStr.endsWith('@lid')) return false;
  const lidLocal = jidStr.split('@')[0].split(':')[0].replace(/\D/g, '');
  if (!lidLocal) return false;
  const valueDigits = String(value).trim().replace(/\D/g, '');
  return Boolean(valueDigits) && valueDigits === lidLocal;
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
  readJSONIfMissing,
  readJSONStrict,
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
  withDataLock,
  readData,
  writeData,
  readCheckinRecords,
  writeCheckinRecords,
  updateCheckinRecords,
  normalizePhoneValue,
  phoneFromJid,
  isLidLocalNumber,
  extractArrayData,
  buildDateFormats,
};
