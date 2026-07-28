// 读经计划与灵修书籍仓库：读经计划、圣徒日历、灵修书籍管理、用户读经状态
import { createHash } from 'node:crypto';
import {
  fs, path, fsSync,
  writeJSON,
  DATA_DIR,
  STATIC_DATA_DIR,
  DEVOTIONAL_BOOKS_RUNTIME_FILE,
  DEVOTIONAL_SETTINGS_RUNTIME_FILE,
  DEVOTIONAL_BOOKS_STATIC_FILE,
  WEEKDAY_NAMES_ZH,
  buildDateFormats,
} from './_shared.js';
import { clearCache, JSON_NO_CHANGE, updateJSON } from '../data-store.js';
import {
  isReadingStateBusinessDate,
  normalizeReadingStateBusinessDate,
  normalizeReadingStateUserId,
  ReadingStateInputError,
} from '../domain/checkin/reading-state-input.js';

const SAINT_CALENDAR_AUTHORITY_FILE = path.join(DATA_DIR, 'saint-calendar.json');

// --- 灵修书籍规范化 ---

const RESERVED_DEVOTIONAL_FILES = new Set([
  'reading-plans.json',
  'saint-calendar.json',
  'devotional-books.json',
  'devotional-settings.json',
]);
const MAX_DEVOTIONAL_BOOK_KEY_LENGTH = 64;
const MAX_DEVOTIONAL_FILE_NAME_LENGTH = 128;
const DEVOTIONAL_BOOK_FIELDS = Object.freeze([
  'name',
  'author',
  'emoji',
  'citationTitle',
  'note',
  'honorific',
  'deliveryLanguage',
]);
const DEVOTIONAL_DELIVERY_LANGUAGES = new Set(['zh', 'en', 'bilingual']);
const DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE = '以上内容选自{作者}{弟兄/姐妹}的《{书名}》，由泛亚基督徒聚会中文读经组按日转载';
const MAX_DEVOTIONAL_FOOTNOTE_TEMPLATE_LENGTH = 1000;
const MAX_DEVOTIONAL_FOOTNOTE_HISTORY = 20;
const HISTORICAL_DEVOTIONAL_FOOTNOTE_TEMPLATES = Object.freeze([
  '以上内容选自{作者}{弟兄/姐妹}的《{书名}》，由泛亚基督徒聚会处中文读经组按日转载',
  '以上为{作者}{弟兄/姐妹}之信息选辑，由天粮书室出版，本网页按日转载。',
  '以上为{作者}{弟兄/姐妹}的信息选辑，由活泉出版社出版，本网页按日转载。',
]);
const DEVOTIONAL_TRANSFORM_TEXT_FIELDS = Object.freeze([
  'content',
  'title',
  'verse',
  'quote',
  'explanation',
]);
const MAX_DEVOTIONAL_REPLACEMENTS = 20;
const MAX_DEVOTIONAL_REPLACEMENT_TEXT_LENGTH = 100;
const COMMON_YEAR_MONTH_DAYS = new Set(Array.from({ length: 365 }, (_, offset) => {
  const date = new Date(Date.UTC(2025, 0, offset + 1));
  return `${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}));
let devotionalMutationQueue = Promise.resolve();
let traditionalToSimplifiedConverterPromise;

class DevotionalRepositoryError extends Error {
  constructor(code, message, { statusCode = 500, details = null, cause = null } = {}) {
    super(message);
    this.name = 'DevotionalRepositoryError';
    this.code = code;
    this.statusCode = statusCode;
    if (details) this.details = details;
    if (cause) this.cause = cause;
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function runDevotionalMutation(operation) {
  const result = devotionalMutationQueue.catch(() => {}).then(operation);
  devotionalMutationQueue = result.catch(() => {});
  return result;
}

function inputError(code, message, details = null) {
  return new DevotionalRepositoryError(code, message, { statusCode: 400, details });
}

function conflictError(code, message, details = null) {
  return new DevotionalRepositoryError(code, message, { statusCode: 409, details });
}

async function getTraditionalToSimplifiedConverter() {
  if (!traditionalToSimplifiedConverterPromise) {
    traditionalToSimplifiedConverterPromise = import('opencc-js')
      .then(({ default: OpenCC }) => OpenCC.Converter({ from: 't', to: 'cn' }))
      .catch(error => {
        traditionalToSimplifiedConverterPromise = undefined;
        throw error;
      });
  }
  return await traditionalToSimplifiedConverterPromise;
}

function normalizeDevotionalBookKey(bookKey = '') {
  const normalized = String(bookKey || '')
    .trim()
    .toLowerCase();
  if (normalized.length > MAX_DEVOTIONAL_BOOK_KEY_LENGTH || !/^[a-z0-9][a-z0-9_-]*$/.test(normalized)) {
    return '';
  }
  return normalized;
}

function requireDevotionalBookKey(bookKey) {
  const normalized = normalizeDevotionalBookKey(bookKey);
  if (!normalized) {
    throw inputError(
      'INVALID_BOOK_KEY',
      `bookKey 必须是长度不超过 ${MAX_DEVOTIONAL_BOOK_KEY_LENGTH} 的安全非空标识符`,
    );
  }
  return normalized;
}

function normalizeDevotionalFileName(fileName = '', fallbackBookKey = 'devotional') {
  const normalizedBookKey = normalizeDevotionalBookKey(fallbackBookKey) || 'devotional';
  const raw = String(fileName ?? '').trim();
  if (!raw) {
    return `${normalizedBookKey}-calendar.json`;
  }

  if (RESERVED_DEVOTIONAL_FILES.has(raw.toLowerCase())) {
    throw conflictError('DEVOTIONAL_FILE_RESERVED', `文件名已保留，不能用于属灵书籍: ${raw}`, { file: raw });
  }

  if (raw.length > MAX_DEVOTIONAL_FILE_NAME_LENGTH
    || raw.includes('/')
    || raw.includes('\\')
    || path.basename(raw) !== raw
    || !/^[a-z0-9][a-z0-9_-]*-calendar\.json$/.test(raw)) {
    throw inputError('INVALID_DEVOTIONAL_FILE', '属灵书籍文件名必须是不含路径的 *-calendar.json 文件', { file: raw });
  }
  return raw;
}

function mergeDevotionalBookRecord(bookKey, existingBook = {}, bookInfo = {}) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  if (!isPlainObject(existingBook) || !isPlainObject(bookInfo)) {
    throw inputError('INVALID_DEVOTIONAL_BOOK', '书籍配置必须是普通对象');
  }

  const normalized = {};
  for (const field of DEVOTIONAL_BOOK_FIELDS) {
    const hasUpdate = Object.prototype.hasOwnProperty.call(bookInfo, field) && bookInfo[field] !== undefined;
    const rawValue = hasUpdate ? bookInfo[field] : existingBook[field];
    if (rawValue === undefined || rawValue === null) continue;
    const value = String(rawValue).trim();
    if (value) normalized[field] = value;
  }

  // 兼容旧数据卷：历史 suffix 只用于迁移引用书名和称谓，不再作为脚标模板保存。
  const legacySuffix = String(bookInfo.suffix || '').trim();
  const legacyCitationTitle = legacySuffix.match(/的《([^》]+)》/)?.[1];
  if (legacyCitationTitle) normalized.citationTitle = legacyCitationTitle;
  if (legacySuffix.includes('姐妹')) normalized.honorific = '姐妹';
  else if (legacySuffix.includes('弟兄')) normalized.honorific = '弟兄';

  if (Object.prototype.hasOwnProperty.call(bookInfo, 'name') && bookInfo.name !== undefined && !String(bookInfo.name ?? '').trim()) {
    throw inputError('INVALID_DEVOTIONAL_BOOK', '书籍 name 不能为空');
  }
  normalized.name ||= String(existingBook.name || '').trim() || normalizedBookKey;

  normalized.deliveryLanguage ||= 'zh';
  if (!DEVOTIONAL_DELIVERY_LANGUAGES.has(normalized.deliveryLanguage)) {
    throw inputError(
      'INVALID_DEVOTIONAL_BOOK',
      'deliveryLanguage 必须是 zh、en 或 bilingual',
      { deliveryLanguage: normalized.deliveryLanguage },
    );
  }

  const hasFileUpdate = Object.prototype.hasOwnProperty.call(bookInfo, 'file') && bookInfo.file !== undefined;
  if (hasFileUpdate && !String(bookInfo.file ?? '').trim()) {
    throw inputError('INVALID_DEVOTIONAL_FILE', '书籍 file 不能为空');
  }
  normalized.file = normalizeDevotionalFileName(
    hasFileUpdate ? bookInfo.file : (existingBook.file || `${normalizedBookKey}-calendar.json`),
    normalizedBookKey,
  );
  return normalized;
}

function buildBookConfigFingerprint(bookInfo = {}) {
  return JSON.stringify([
    String(bookInfo.file || ''),
    String(bookInfo.name || ''),
    String(bookInfo.author || ''),
    String(bookInfo.citationTitle || ''),
    String(bookInfo.honorific || ''),
    String(bookInfo.deliveryLanguage || 'zh'),
  ]);
}

function canonicalizeJSONValue(value) {
  if (Array.isArray(value)) return value.map(canonicalizeJSONValue);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, canonicalizeJSONValue(value[key])]),
  );
}

function buildBookSourceDigest(items = []) {
  return createHash('sha256')
    .update(JSON.stringify(canonicalizeJSONValue(items)))
    .digest('hex');
}

async function readDevotionalBooksSource(filePath) {
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    if (!isPlainObject(raw)) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_BOOKS_SOURCE_INVALID',
        `属灵书籍配置必须是对象: ${filePath}`,
        { details: { file: filePath } },
      );
    }
    for (const [bookKey, bookInfo] of Object.entries(raw)) {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(bookKey) || !isPlainObject(bookInfo)) {
        throw new DevotionalRepositoryError(
          'DEVOTIONAL_BOOKS_SOURCE_INVALID',
          `属灵书籍配置条目无效: ${bookKey}`,
          { details: { file: filePath, bookKey } },
        );
      }
    }
    return raw;
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    if (error instanceof DevotionalRepositoryError) throw error;
    if (error instanceof SyntaxError) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_BOOKS_SOURCE_INVALID',
        `属灵书籍配置 JSON 损坏: ${filePath}`,
        { details: { file: filePath }, cause: error },
      );
    }
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_SOURCE_READ_FAILED',
      `读取属灵书籍配置失败: ${filePath}`,
      { details: { file: filePath }, cause: error },
    );
  }
}

function assertUniqueDevotionalFiles(booksMap) {
  const owners = new Map();
  for (const [bookKey, bookInfo] of Object.entries(booksMap)) {
    const file = String(bookInfo?.file || '').toLowerCase();
    const owner = owners.get(file);
    if (owner && owner !== bookKey) {
      throw conflictError(
        'DEVOTIONAL_FILE_CONFLICT',
        `属灵书籍文件已被 ${owner} 使用: ${bookInfo.file}`,
        { file: bookInfo.file, owner, ownerBookKey: owner, bookKey },
      );
    }
    owners.set(file, bookKey);
  }
}

function mergeDevotionalBooksSources(staticBooks = {}, runtimeBooks = {}) {
  const merged = {};
  for (const [bookKey, bookInfo] of Object.entries(staticBooks)) {
    const nKey = requireDevotionalBookKey(bookKey);
    merged[nKey] = mergeDevotionalBookRecord(nKey, {}, bookInfo);
  }

  for (const [bookKey, bookInfo] of Object.entries(runtimeBooks)) {
    const nKey = requireDevotionalBookKey(bookKey);
    merged[nKey] = mergeDevotionalBookRecord(nKey, merged[nKey] || {}, bookInfo);
  }

  assertUniqueDevotionalFiles(merged);
  return merged;
}

async function loadDevotionalBooksState() {
  const staticBooks = await readDevotionalBooksSource(DEVOTIONAL_BOOKS_STATIC_FILE);
  const runtimeBooks = await readDevotionalBooksSource(DEVOTIONAL_BOOKS_RUNTIME_FILE);
  let mergedBooks;
  try {
    mergedBooks = mergeDevotionalBooksSources(staticBooks, runtimeBooks);
  } catch (error) {
    if (!(error instanceof DevotionalRepositoryError) || error.statusCode >= 500) throw error;
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_BOOKS_SOURCE_INVALID',
      '属灵书籍配置包含无效字段或文件归属冲突',
      {
        details: {
          staticFile: DEVOTIONAL_BOOKS_STATIC_FILE,
          runtimeFile: DEVOTIONAL_BOOKS_RUNTIME_FILE,
        },
        cause: error,
      },
    );
  }
  return {
    staticBooks,
    runtimeBooks,
    mergedBooks,
  };
}

async function loadDevotionalBooksMap() {
  return (await loadDevotionalBooksState()).mergedBooks;
}

// --- 日历项规范化 ---

function toISODate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;

  const candidate = new Date(y, m - 1, d);
  if (candidate.getFullYear() !== y || candidate.getMonth() !== m - 1 || candidate.getDate() !== d) return null;

  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeCalendarDate(rawDate, defaultYear = new Date().getFullYear()) {
  const value = String(rawDate || '').trim();
  if (!value) return null;

  let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return toISODate(match[1], match[2], match[3]);

  match = value.match(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})$/);
  if (match) return toISODate(match[1], match[2], match[3]);

  match = value.match(/^(\d{1,2})[-\/.](\d{1,2})$/);
  if (match) return toISODate(defaultYear, match[1], match[2]);

  match = value.match(/^(\d{1,2})月(\d{1,2})日?$/);
  if (match) return toISODate(defaultYear, match[1], match[2]);

  return null;
}

function normalizeRecurringCalendarId(rawId) {
  const match = String(rawId || '').trim().match(/^(\d{1,2})-(\d{1,2})$/);
  if (!match || !toISODate(2000, match[1], match[2])) return null;
  return `${Number(match[1])}-${Number(match[2])}`;
}

function recurringIdMatchesDate(recurringId, normalizedDate) {
  if (!recurringId || !normalizedDate) return false;
  const [, monthText, dayText] = normalizedDate.split('-');
  return recurringId === `${Number(monthText)}-${Number(dayText)}`;
}

function normalizeDevotionalCalendarItem(item, { defaultYear = new Date().getFullYear() } = {}) {
  if (!item || typeof item !== 'object') return null;

  const rawDate = item.date || item.id || item.day || item.dayKey;
  const normalizedDate = normalizeCalendarDate(rawDate, defaultYear);
  const content = String(item.content || item.text || '').trim();
  const recurringId = normalizeRecurringCalendarId(item.id);

  if (!normalizedDate || !content || (recurringId && !recurringIdMatchesDate(recurringId, normalizedDate))) return null;

  const [yearText, monthText, dayText] = normalizedDate.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const weekday = String(item.weekday || '').trim() || WEEKDAY_NAMES_ZH[new Date(year, month - 1, day).getDay()];
  const nowIso = new Date().toISOString();

  const normalized = {
    id: recurringId || normalizedDate,
    date: normalizedDate,
    year, month, day, weekday, content,
    created_at: item.created_at || nowIso,
    updated_at: nowIso,
  };

  for (const field of [
    'title',
    'verse',
    'quote',
    'explanation',
    'title_en',
    'verse_en',
    'content_en',
    'source',
    'bookKey',
    'bookName',
    'author',
    'honorific',
  ]) {
    const value = String(item[field] || '').trim();
    if (value) normalized[field] = value;
  }

  return normalized;
}

function normalizeDevotionalCalendarItemsWithStats(items = [], options = {}) {
  if (!Array.isArray(items)) {
    return { items: [], parsed: 0, rejected: 1, duplicates: 0 };
  }
  const dedupe = createCalendarMergeIndex([], { filePath: '' });
  let rejected = 0;
  let valid = 0;
  for (const item of items) {
    const normalized = normalizeDevotionalCalendarItem(item, options);
    if (!normalized) {
      rejected += 1;
      continue;
    }
    valid += 1;
    const conflicts = dedupe.findConflicts(normalized);
    let inheritedRecurringId = normalizeRecurringCalendarId(normalized.id);
    for (const record of conflicts) {
      inheritedRecurringId ||= record.recurringId;
      dedupe.remove(record.key);
    }
    dedupe.add(inheritedRecurringId && !normalizeRecurringCalendarId(normalized.id)
      ? { ...normalized, id: inheritedRecurringId }
      : normalized);
  }

  const normalizedItems = dedupe.values().sort((a, b) => a.date.localeCompare(b.date));
  return {
    items: normalizedItems,
    parsed: normalizedItems.length,
    rejected,
    duplicates: valid - normalizedItems.length,
  };
}

function resolveDefaultYearOption(options = {}) {
  if (!Object.prototype.hasOwnProperty.call(options, 'defaultYear')) {
    return new Date().getFullYear();
  }
  const { defaultYear } = options;
  if (!Number.isInteger(defaultYear) || defaultYear < 1900 || defaultYear > 2999) {
    throw inputError('INVALID_DEFAULT_YEAR', 'defaultYear 必须是 1900–2999 之间的整数');
  }
  return defaultYear;
}

function resolveOverwriteOption(options = {}) {
  if (!Object.prototype.hasOwnProperty.call(options, 'overwrite')) return false;
  if (typeof options.overwrite !== 'boolean') {
    throw inputError('INVALID_OVERWRITE', 'overwrite 必须是布尔值');
  }
  return options.overwrite;
}

function resolveBootstrapDevotionalBookKey() {
  const configuredBookKey = process.env.DEVOTIONAL_BOOK;
  if (configuredBookKey === undefined || String(configuredBookKey).trim() === '') return 'kuangye';
  const normalizedBookKey = normalizeDevotionalBookKey(configuredBookKey);
  if (!normalizedBookKey) {
    throw new DevotionalRepositoryError(
      'ACTIVE_DEVOTIONAL_BOOK_INVALID',
      'DEVOTIONAL_BOOK 必须是长度不超过 64 的安全书籍标识符',
    );
  }
  return normalizedBookKey;
}

async function readDevotionalSettingsSource() {
  try {
    const raw = JSON.parse(await fs.readFile(DEVOTIONAL_SETTINGS_RUNTIME_FILE, 'utf-8'));
    if (!isPlainObject(raw)
      || !Number.isInteger(raw.version)
      || raw.version < 1
      || !normalizeDevotionalBookKey(raw.activeBookKey)
      || (raw.footnoteEnabled !== undefined && typeof raw.footnoteEnabled !== 'boolean')
      || (raw.footnoteTemplate !== undefined
        && (typeof raw.footnoteTemplate !== 'string'
          || !raw.footnoteTemplate.trim()
          || raw.footnoteTemplate.trim().length > MAX_DEVOTIONAL_FOOTNOTE_TEMPLATE_LENGTH))
      || (raw.footnoteTemplateHistory !== undefined
        && (!Array.isArray(raw.footnoteTemplateHistory)
          || raw.footnoteTemplateHistory.length > MAX_DEVOTIONAL_FOOTNOTE_HISTORY
          || raw.footnoteTemplateHistory.some(template => (
            typeof template !== 'string'
            || !template.trim()
            || template.trim().length > MAX_DEVOTIONAL_FOOTNOTE_TEMPLATE_LENGTH
          ))))) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_SETTINGS_SOURCE_INVALID',
        `属灵书籍当前设置无效: ${DEVOTIONAL_SETTINGS_RUNTIME_FILE}`,
        { details: { file: DEVOTIONAL_SETTINGS_RUNTIME_FILE } },
      );
    }
    return {
      exists: true,
      payload: raw,
      activeBookKey: normalizeDevotionalBookKey(raw.activeBookKey),
      footnoteEnabled: raw.footnoteEnabled !== false,
      footnoteTemplate: String(raw.footnoteTemplate || DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE).trim(),
      footnoteTemplateHistory: [...new Set((raw.footnoteTemplateHistory || [])
        .map(template => template.trim()))],
    };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        exists: false,
        payload: null,
        activeBookKey: null,
        footnoteEnabled: true,
        footnoteTemplate: DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE,
        footnoteTemplateHistory: [],
      };
    }
    if (error instanceof DevotionalRepositoryError) throw error;
    if (error instanceof SyntaxError) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_SETTINGS_SOURCE_INVALID',
        `属灵书籍当前设置 JSON 损坏: ${DEVOTIONAL_SETTINGS_RUNTIME_FILE}`,
        { details: { file: DEVOTIONAL_SETTINGS_RUNTIME_FILE }, cause: error },
      );
    }
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_SOURCE_READ_FAILED',
      `读取属灵书籍当前设置失败: ${DEVOTIONAL_SETTINGS_RUNTIME_FILE}`,
      { details: { file: DEVOTIONAL_SETTINGS_RUNTIME_FILE }, cause: error },
    );
  }
}

async function resolveActiveDevotionalBookKey() {
  const settings = await readDevotionalSettingsSource();
  return settings.activeBookKey || resolveBootstrapDevotionalBookKey();
}

function validateCalendarPayload(raw, filePath) {
  let payload;
  if (Array.isArray(raw)) {
    payload = { data: raw, meta: {}, raw };
  } else {
    if (!isPlainObject(raw) || !Array.isArray(raw.data)) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        `日历数据必须是数组或包含 data 数组的对象: ${filePath}`,
        { details: { file: filePath } },
      );
    }
    if (raw.meta !== undefined && !isPlainObject(raw.meta)) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        `日历 meta 必须是对象: ${filePath}`,
        { details: { file: filePath } },
      );
    }
    if (raw.total_count !== undefined
      && (!Number.isInteger(raw.total_count) || raw.total_count < 0 || raw.total_count !== raw.data.length)) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        `日历 total_count 与 data 长度不一致: ${filePath}`,
        { details: { file: filePath } },
      );
    }
    payload = { ...raw, data: raw.data, meta: raw.meta || {}, raw };
  }
  const identities = new Set();
  const dates = new Set();
  const recurringMonthDays = new Set();
  const exactMonthDays = new Set();
  for (const item of payload.data) {
    const identity = calendarItemIdentity(item, { filePath });
    const dateKey = calendarItemKey(item, { filePath });
    const monthDay = dateKey.slice(5);
    const isRecurring = Boolean(normalizeRecurringCalendarId(item?.id));
    if (identities.has(identity)
      || dates.has(dateKey)
      || (isRecurring ? exactMonthDays.has(monthDay) : recurringMonthDays.has(monthDay))) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        `日历包含重复日期或循环 id: ${filePath}`,
        { details: { file: filePath, identity } },
      );
    }
    identities.add(identity);
    dates.add(dateKey);
    (isRecurring ? recurringMonthDays : exactMonthDays).add(monthDay);
  }
  return payload;
}

async function readCalendarPayloadIfExists(filePath) {
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    return { exists: true, payload: validateCalendarPayload(raw, filePath), raw };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, payload: null, raw: null };
    if (error instanceof DevotionalRepositoryError) throw error;
    if (error instanceof SyntaxError) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        `日历 JSON 损坏: ${filePath}`,
        { details: { file: filePath }, cause: error },
      );
    }
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_SOURCE_READ_FAILED',
      `读取日历数据失败: ${filePath}`,
      { details: { file: filePath }, cause: error },
    );
  }
}

function readPayloadVersion(payload, filePath) {
  const rawVersion = payload?.meta?.version;
  if (rawVersion === undefined || rawVersion === null || rawVersion === '') return 0;
  const version = Number(rawVersion);
  if (!Number.isInteger(version) || version < 0) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      `日历版本号无效: ${filePath}`,
      { details: { file: filePath, version: rawVersion } },
    );
  }
  return version;
}

function calendarItemKey(item, { defaultYear = new Date().getFullYear(), filePath = '' } = {}) {
  if (!isPlainObject(item)) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      `日历条目必须是对象: ${filePath}`,
      { details: { file: filePath } },
    );
  }
  const rawDate = item.date || item.id;
  const key = normalizeCalendarDate(rawDate, Number(item.year) || defaultYear);
  if (!key || !String(item.content || item.text || '').trim()) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      `日历条目缺少有效日期或内容: ${filePath}`,
      { details: { file: filePath, date: rawDate || null } },
    );
  }
  return key;
}

function calendarItemIdentity(item, options = {}) {
  const recurringId = normalizeRecurringCalendarId(item?.id);
  const dateKey = calendarItemKey(item, options);
  if (recurringId && !recurringIdMatchesDate(recurringId, dateKey)) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      `循环 id 与日期不一致: ${options.filePath || ''}`,
      { details: { file: options.filePath || '' } },
    );
  }
  return recurringId
    ? `recurring:${recurringId}`
    : `date:${dateKey}`;
}

function calendarMonthDayKey(normalizedDate) {
  const [, monthText, dayText] = String(normalizedDate || '').split('-');
  return `${Number(monthText)}-${Number(dayText)}`;
}

function createCalendarMergeIndex(items = [], { filePath = '' } = {}) {
  const records = new Map();
  const dateOwners = new Map();
  const recurringOwners = new Map();
  const exactOwners = new Map();
  let sequence = 0;

  const addOwner = (index, indexKey, recordKey) => {
    const owners = index.get(indexKey) || new Set();
    owners.add(recordKey);
    index.set(indexKey, owners);
  };
  const removeOwner = (index, indexKey, recordKey) => {
    const owners = index.get(indexKey);
    if (!owners) return;
    owners.delete(recordKey);
    if (!owners.size) index.delete(indexKey);
  };
  const add = (item) => {
    const date = calendarItemKey(item, { filePath });
    const recurringId = normalizeRecurringCalendarId(item?.id);
    const monthDay = calendarMonthDayKey(date);
    const key = sequence;
    sequence += 1;
    const record = { key, item, date, recurringId, monthDay };
    records.set(key, record);
    addOwner(dateOwners, date, key);
    addOwner(recurringId ? recurringOwners : exactOwners, monthDay, key);
    return record;
  };
  const remove = (key) => {
    const record = records.get(key);
    if (!record) return;
    records.delete(key);
    removeOwner(dateOwners, record.date, key);
    removeOwner(record.recurringId ? recurringOwners : exactOwners, record.monthDay, key);
  };
  const addOwnersTo = (target, owners) => {
    for (const key of owners || []) target.add(key);
  };
  const findConflicts = (item) => {
    const date = calendarItemKey(item, { filePath });
    const recurringId = normalizeRecurringCalendarId(item?.id);
    const monthDay = calendarMonthDayKey(date);
    const keys = new Set();
    addOwnersTo(keys, dateOwners.get(date));
    addOwnersTo(keys, recurringOwners.get(monthDay));
    if (recurringId) addOwnersTo(keys, exactOwners.get(monthDay));
    return Array.from(keys, key => records.get(key)).filter(Boolean);
  };

  for (const item of items) add(item);
  return {
    add,
    remove,
    findConflicts,
    values: () => Array.from(records.values(), record => record.item),
  };
}

function toAuthoritySaintCalendarEntry(item, bookInfo = {}, bookKey = '') {
  const normalized = normalizeDevotionalCalendarItem(item);
  if (!normalized) return null;
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  return {
    ...normalized,
    // authority 是当前启用书的派生投影，输入条目不能伪造其他书籍身份。
    bookKey: normalizedBookKey,
    bookName: String(bookInfo?.name || item?.bookName || normalized.source || '').trim(),
    author: String(bookInfo?.author || item?.author || '').trim(),
    honorific: String(bookInfo?.honorific || item?.honorific || '').trim(),
  };
}

function sortCalendarItems(items = [], filePath = '') {
  return [...items].sort((left, right) => (
    calendarItemKey(left, { filePath }).localeCompare(calendarItemKey(right, { filePath }))
  ));
}

function inheritRecurringCalendarId(nextItem, existingItem) {
  const existingRecurringId = normalizeRecurringCalendarId(existingItem?.id);
  if (!existingRecurringId || normalizeRecurringCalendarId(nextItem?.id)) return nextItem;
  return { ...nextItem, id: existingRecurringId };
}

function mergeStoredCalendarItems(baseItems = [], overlayItems = [], { filePath = '' } = {}) {
  const merged = createCalendarMergeIndex(baseItems, { filePath });
  for (const item of overlayItems) {
    const conflicts = merged.findConflicts(item);
    let existingRecurringItem = null;
    for (const record of conflicts) {
      if (record.recurringId) existingRecurringItem ||= record.item;
      merged.remove(record.key);
    }
    merged.add(inheritRecurringCalendarId(item, existingRecurringItem));
  }
  return sortCalendarItems(merged.values(), filePath);
}

async function readBookCalendarSource(bookKey, bookInfo = {}) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  if (!bookInfo?.file) {
    return {
      bookKey: normalizedBookKey,
      runtimePath: null,
      staticPath: null,
      runtimeSource: { exists: false, payload: null, raw: null },
      staticSource: { exists: false, payload: null, raw: null },
      data: [],
      currentVersion: 0,
    };
  }

  const runtimePath = path.join(DATA_DIR, bookInfo.file);
  const staticPath = path.join(STATIC_DATA_DIR, bookInfo.file);
  const [staticSource, runtimeSource] = await Promise.all([
    readCalendarPayloadIfExists(staticPath),
    readCalendarPayloadIfExists(runtimePath),
  ]);

  const staticData = staticSource.payload?.data || [];
  const runtimeData = runtimeSource.payload?.data || [];
  const data = mergeStoredCalendarItems(staticData, runtimeData, {
    filePath: runtimeSource.exists ? runtimePath : staticPath,
  });
  const currentVersion = runtimeSource.exists
    ? readPayloadVersion(runtimeSource.payload, runtimePath)
    : 0;

  return {
    bookKey: normalizedBookKey,
    runtimePath,
    staticPath,
    runtimeSource,
    staticSource,
    data,
    currentVersion,
  };
}

function summarizeDevotionalBookSource(source, bookInfo = {}) {
  const sourcePath = source.runtimeSource?.exists ? source.runtimePath : source.staticPath;
  const datedItems = source.data.map(item => ({
    item,
    date: calendarItemKey(item, { filePath: sourcePath }),
  }));
  const dates = datedItems.map(({ date }) => date).sort();
  const coveredMonthDays = new Set(datedItems
    .filter(({ item }) => String(item?.content || '').trim())
    .map(({ date }) => date.slice(5)));
  const englishCoveredMonthDays = new Set(datedItems
    .filter(({ item }) => String(item?.content_en || '').trim())
    .map(({ date }) => date.slice(5)));
  const bilingualCoveredMonthDays = new Set([...coveredMonthDays]
    .filter(monthDay => englishCoveredMonthDays.has(monthDay)));
  const coveredDayCount = [...COMMON_YEAR_MONTH_DAYS]
    .filter(monthDay => coveredMonthDays.has(monthDay))
    .length;
  const missingDayCount = COMMON_YEAR_MONTH_DAYS.size - coveredDayCount;
  const englishCoveredDayCount = [...COMMON_YEAR_MONTH_DAYS]
    .filter(monthDay => englishCoveredMonthDays.has(monthDay))
    .length;
  const missingEnglishDayCount = COMMON_YEAR_MONTH_DAYS.size - englishCoveredDayCount;
  const bilingualCoveredDayCount = [...COMMON_YEAR_MONTH_DAYS]
    .filter(monthDay => bilingualCoveredMonthDays.has(monthDay))
    .length;
  const missingBilingualDayCount = COMMON_YEAR_MONTH_DAYS.size - bilingualCoveredDayCount;
  const deliveryLanguage = DEVOTIONAL_DELIVERY_LANGUAGES.has(bookInfo?.deliveryLanguage)
    ? bookInfo.deliveryLanguage
    : 'zh';
  const deliveryCoveredDayCount = deliveryLanguage === 'en'
    ? englishCoveredDayCount
    : deliveryLanguage === 'bilingual'
      ? bilingualCoveredDayCount
      : coveredDayCount;
  const deliveryMissingDayCount = COMMON_YEAR_MONTH_DAYS.size - deliveryCoveredDayCount;
  const contentSource = source.runtimeSource?.exists
    ? (source.staticSource?.exists ? 'merged' : 'runtime')
    : (source.staticSource?.exists ? 'static' : 'missing');

  return {
    ready: deliveryMissingDayCount === 0,
    bilingualReady: missingBilingualDayCount === 0,
    deliveryLanguage,
    contentCount: source.data.length,
    coveredDayCount,
    missingDayCount,
    englishContentCount: source.data.filter(item => String(item?.content_en || '').trim()).length,
    englishCoveredDayCount,
    missingEnglishDayCount,
    bilingualCoveredDayCount,
    missingBilingualDayCount,
    deliveryCoveredDayCount,
    deliveryMissingDayCount,
    coverageStart: dates[0] || null,
    coverageEnd: dates.at(-1) || null,
    contentSource,
  };
}

async function buildDevotionalBookManagementEntry(bookKey, bookInfo, activeBookKey) {
  const source = await readBookCalendarSource(bookKey, bookInfo);
  return {
    key: bookKey,
    ...bookInfo,
    ...summarizeDevotionalBookSource(source, bookInfo),
    active: bookKey === activeBookKey,
    deletable: bookKey !== activeBookKey,
  };
}

function findCalendarItemForDate(items = [], dateText = '') {
  const dateFormats = buildDateFormats(dateText);
  const matched = items.find(item => {
    const id = String(item?.id || '').trim();
    const date = String(item?.date || '').trim();
    return dateFormats.includes(id) || dateFormats.includes(date);
  }) || null;
  if (!matched) return null;

  // `id: 1-1` 是年度循环条目。跨年命中时将投影日期调整为查询年份，
  // 同时保留源文件中的循环 id 语义，避免 2027 查询被固化成 2026。
  const requestedDate = normalizeCalendarDate(dateText);
  const exactDateMatch = requestedDate
    && (String(matched.id || '').trim() === requestedDate || String(matched.date || '').trim() === requestedDate);
  if (!requestedDate || exactDateMatch) return matched;

  const [yearText, monthText, dayText] = requestedDate.split('-');
  return {
    ...matched,
    id: requestedDate,
    date: requestedDate,
    year: Number(yearText),
    month: Number(monthText),
    day: Number(dayText),
  };
}

function buildAuthorityEntries(items = [], bookInfo = {}, bookKey = '') {
  const entries = items
    .map(item => toAuthoritySaintCalendarEntry(item, bookInfo, bookKey))
    .filter(Boolean);
  return mergeStoredCalendarItems([], entries, { filePath: SAINT_CALENDAR_AUTHORITY_FILE });
}

function buildAuthorityPayload(entries = [], metadata = {}) {
  const currentVersion = Number(metadata.currentVersion || 0);
  if (!Number.isInteger(currentVersion) || currentVersion < 0) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      'saint-calendar 权威源版本号无效',
      { details: { file: SAINT_CALENDAR_AUTHORITY_FILE } },
    );
  }
  for (const field of ['bookVersion', 'bookTotal']) {
    if (!Number.isInteger(metadata[field]) || metadata[field] < 0) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        `saint-calendar 权威源缺少有效 ${field}`,
        { details: { file: SAINT_CALENDAR_AUTHORITY_FILE } },
      );
    }
  }
  if (typeof metadata.bookConfigFingerprint !== 'string' || !metadata.bookConfigFingerprint) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      'saint-calendar 权威源缺少书籍配置指纹',
      { details: { file: SAINT_CALENDAR_AUTHORITY_FILE } },
    );
  }
  if (typeof metadata.bookDigest !== 'string' || !/^[a-f0-9]{64}$/.test(metadata.bookDigest)) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      'saint-calendar 权威源缺少有效书籍内容摘要',
      { details: { file: SAINT_CALENDAR_AUTHORITY_FILE } },
    );
  }
  const sortedEntries = sortCalendarItems(entries, SAINT_CALENDAR_AUTHORITY_FILE);
  if (sortedEntries.length !== metadata.bookTotal) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      'saint-calendar 权威源条目数与书籍主数据不一致',
      { details: { file: SAINT_CALENDAR_AUTHORITY_FILE } },
    );
  }
  return {
    data: sortedEntries,
    total_count: sortedEntries.length,
    meta: {
      version: currentVersion + 1,
      updated_at: new Date().toISOString(),
      source: metadata.source || 'saint-calendar-authority',
      bookKey: metadata.bookKey || null,
      ...(metadata.bookFile ? { bookFile: metadata.bookFile } : {}),
      bookVersion: metadata.bookVersion,
      bookTotal: metadata.bookTotal,
      bookConfigFingerprint: metadata.bookConfigFingerprint,
      bookDigest: metadata.bookDigest,
      authorityDigest: buildBookSourceDigest(sortedEntries),
    },
  };
}

async function captureJSONSnapshot(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return { exists: true, data: JSON.parse(raw) };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, data: null };
    if (error instanceof SyntaxError) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        `提交前发现 JSON 损坏: ${filePath}`,
        { details: { file: filePath }, cause: error },
      );
    }
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_SOURCE_READ_FAILED',
      `提交前读取数据失败: ${filePath}`,
      { details: { file: filePath }, cause: error },
    );
  }
}

async function fileExists(filePath) {
  try {
    await fs.lstat(filePath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function applyAtomicWritesWithRollback(writes = []) {
  const uniquePaths = new Set();
  const snapshots = new Map();
  for (const write of writes) {
    if (!write?.filePath || uniquePaths.has(write.filePath)
      || (write.delete === true && Object.prototype.hasOwnProperty.call(write, 'data'))) {
      throw new Error(`重复或无效的事务写入路径: ${write?.filePath || ''}`);
    }
    uniquePaths.add(write.filePath);
    snapshots.set(write.filePath, await captureJSONSnapshot(write.filePath));
  }

  const completed = [];
  try {
    for (const write of writes) {
      if (write.delete === true) {
        await fs.rm(write.filePath, { force: true });
        clearCache(write.filePath);
      } else {
        await writeJSON(write.filePath, write.data);
      }
      completed.push(write.filePath);
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const filePath of completed.reverse()) {
      const snapshot = snapshots.get(filePath);
      try {
        if (snapshot.exists) {
          await writeJSON(filePath, snapshot.data);
        } else {
          await fs.rm(filePath, { force: true });
          clearCache(filePath);
        }
      } catch (rollbackError) {
        rollbackErrors.push({ file: filePath, message: rollbackError?.message || String(rollbackError) });
      }
    }
    if (rollbackErrors.length) error.rollbackErrors = rollbackErrors;
    throw error;
  }
}

async function writeSaintCalendarAuthorityEntries(entries = [], metadata = {}) {
  const payload = buildAuthorityPayload(entries, metadata);
  await writeJSON(SAINT_CALENDAR_AUTHORITY_FILE, payload);
  return payload;
}

async function readSaintCalendarAuthoritySource() {
  const source = await readCalendarPayloadIfExists(SAINT_CALENDAR_AUTHORITY_FILE);
  if (!source.exists) return source;
  readPayloadVersion(source.payload, SAINT_CALENDAR_AUTHORITY_FILE);
  for (const item of source.payload.data) {
    calendarItemKey(item, { filePath: SAINT_CALENDAR_AUTHORITY_FILE });
  }
  return source;
}

function readSaintCalendarAuthorityEntry(payload, dateText, bookKey) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  const matched = findCalendarItemForDate(payload?.data || [], dateText);
  if (!matched) return null;
  return normalizeDevotionalBookKey(matched.bookKey) === normalizedBookKey ? matched : null;
}

async function readCalendarItemsByBook(dateText, bookKey, booksMap = {}) {
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  if (!normalizedBookKey) return null;
  const selectedBook = booksMap[normalizedBookKey] || null;
  if (!selectedBook?.file) return null;
  const source = await readBookCalendarSource(normalizedBookKey, selectedBook);
  return findCalendarItemForDate(source.data, dateText);
}

async function rebuildSaintCalendarAuthorityFromBook(booksMap = {}, bookKey) {
  const selectedBookKey = bookKey === undefined
    ? await resolveActiveDevotionalBookKey()
    : bookKey;
  const normalizedBookKey = requireDevotionalBookKey(selectedBookKey);
  const selectedBook = booksMap[normalizedBookKey] || null;
  if (!selectedBook?.file) {
    throw new DevotionalRepositoryError(
      'ACTIVE_DEVOTIONAL_BOOK_MISSING',
      `当前启用书籍不存在或未配置文件: ${normalizedBookKey}`,
    );
  }

  const [bookSource, authoritySource] = await Promise.all([
    readBookCalendarSource(normalizedBookKey, selectedBook),
    readSaintCalendarAuthoritySource(),
  ]);
  const entries = buildAuthorityEntries(bookSource.data, selectedBook, normalizedBookKey);
  if (!entries.length) {
    throw new DevotionalRepositoryError(
      'SAINT_CALENDAR_AUTHORITY_EMPTY',
      `当前启用书籍没有可用于重建权威源的内容: ${normalizedBookKey}`,
      { details: { bookKey: normalizedBookKey, file: selectedBook.file } },
    );
  }
  return await writeSaintCalendarAuthorityEntries(entries, {
    source: 'saint-calendar-authority-rebuild',
    bookKey: normalizedBookKey,
    bookFile: selectedBook.file,
    bookVersion: bookSource.currentVersion,
    bookTotal: bookSource.data.length,
    bookConfigFingerprint: buildBookConfigFingerprint(selectedBook),
    bookDigest: buildBookSourceDigest(bookSource.data),
    currentVersion: authoritySource.exists
      ? readPayloadVersion(authoritySource.payload, SAINT_CALENDAR_AUTHORITY_FILE)
      : 0,
  });
}

async function ensureSaintCalendarAuthorityFresh(booksMap = {}, bookKey) {
  const selectedBookKey = bookKey === undefined
    ? await resolveActiveDevotionalBookKey()
    : bookKey;
  const normalizedBookKey = requireDevotionalBookKey(selectedBookKey);
  const selectedBook = booksMap[normalizedBookKey] || null;
  if (!selectedBook?.file) {
    throw new DevotionalRepositoryError(
      'ACTIVE_DEVOTIONAL_BOOK_MISSING',
      `当前启用书籍配置不存在: ${normalizedBookKey}`,
    );
  }
  const [authoritySource, bookSource] = await Promise.all([
    readSaintCalendarAuthoritySource(),
    readBookCalendarSource(normalizedBookKey, selectedBook),
  ]);
  if (authoritySource.exists) {
    const payload = authoritySource.payload;
    const authorityBookKey = normalizeDevotionalBookKey(payload.meta?.bookKey || '');
    const allEntriesOwnedByActiveBook = payload.data.every(item => (
      normalizeDevotionalBookKey(item?.bookKey || '') === normalizedBookKey
    ));
    const bookFileMatches = payload.meta?.bookFile === selectedBook.file;
    const bookVersionMatches = Number.isInteger(payload.meta?.bookVersion)
      && payload.meta.bookVersion === bookSource.currentVersion;
    const bookTotalMatches = Number.isInteger(payload.meta?.bookTotal)
      && payload.meta.bookTotal === bookSource.data.length;
    const authorityTotalMatches = payload.total_count === payload.data.length
      && payload.data.length === bookSource.data.length;
    const bookConfigMatches = payload.meta?.bookConfigFingerprint
      === buildBookConfigFingerprint(selectedBook);
    const bookDigestMatches = payload.meta?.bookDigest === buildBookSourceDigest(bookSource.data);
    const authorityDigestMatches = payload.meta?.authorityDigest === buildBookSourceDigest(payload.data);
    if (payload.data.length > 0
      && authorityBookKey === normalizedBookKey
      && allEntriesOwnedByActiveBook
      && bookFileMatches
      && bookVersionMatches
      && bookTotalMatches
      && authorityTotalMatches
      && bookConfigMatches
      && bookDigestMatches
      && authorityDigestMatches) {
      return payload;
    }
  }
  return await rebuildSaintCalendarAuthorityFromBook(booksMap, normalizedBookKey);
}

// --- 灵修发送格式 ---

function resolveDevotionalFootnoteTemplate(footnoteSettings = {}) {
  return String(footnoteSettings?.template || DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE).trim()
    || DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE;
}

function resolveDevotionalHonorific(meta = {}) {
  const explicitHonorific = String(meta?.honorific || '').trim();
  const hasBrother = explicitHonorific.includes('弟兄');
  const hasSister = explicitHonorific.includes('姐妹');
  if (hasBrother && !hasSister) return '弟兄';
  if (hasSister && !hasBrother) return '姐妹';

  return '弟兄/姐妹';
}

function normalizeDevotionalBookTitleForFootnote(bookName = '') {
  const normalized = String(bookName || '').trim().replace(/^《+|》+$/g, '').trim();
  return normalized || '圣徒日历';
}

function resolveDevotionalBookTitleForFootnote(bookInfo = {}, calendarEntry = {}) {
  return String(bookInfo?.citationTitle || '').trim()
    || String(bookInfo?.name || calendarEntry?.bookName || calendarEntry?.source || '').trim();
}

function resolveDevotionalDeliveryMonthDay(calendarEntry = {}, deliveryDate = '') {
  const normalizedDate = normalizeCalendarDate(
    deliveryDate || calendarEntry?.date || calendarEntry?.id,
    Number(calendarEntry?.year) || new Date().getFullYear(),
  );
  if (!normalizedDate) return '';
  const [, monthText, dayText] = normalizedDate.split('-');
  return `${Number(monthText)}.${Number(dayText)}`;
}

function renderDevotionalTitleLayer(bookInfo = {}, calendarEntry = {}, deliveryDate = '') {
  const bookTitle = normalizeDevotionalBookTitleForFootnote(
    resolveDevotionalBookTitleForFootnote(bookInfo, calendarEntry),
  );
  const monthDay = resolveDevotionalDeliveryMonthDay(calendarEntry, deliveryDate);
  const emoji = String(bookInfo?.emoji || '').trim() || '📖';
  return monthDay ? `${emoji}${bookTitle} ${monthDay}${emoji}` : `${emoji}${bookTitle}${emoji}`;
}

function removeExistingDevotionalTitleLayer(
  content = '',
  bookInfo = {},
  calendarEntry = {},
  deliveryDate = '',
) {
  const normalizedContent = String(content || '').trimStart();
  const [firstLine = '', ...remainingLines] = normalizedContent.split('\n');
  const normalizedFirstLine = firstLine.trim();
  const monthDay = resolveDevotionalDeliveryMonthDay(calendarEntry, deliveryDate);
  if (!normalizedFirstLine || !monthDay) return normalizedContent;

  const [month, day] = monthDay.split('.');
  const hasMatchingDate = [
    `${month}.${day}`,
    `${month}．${day}`,
    `${month}月${day}日`,
  ].some(token => normalizedFirstLine.includes(token));
  if (!hasMatchingDate) return normalizedContent;

  const knownTitles = [
    bookInfo?.citationTitle,
    bookInfo?.name,
    calendarEntry?.bookName,
    calendarEntry?.source,
  ]
    .filter(value => String(value || '').trim())
    .map(normalizeDevotionalBookTitleForFootnote)
    .filter(Boolean);
  if (!knownTitles.some(title => normalizedFirstLine.includes(title))) return normalizedContent;

  return remainingLines.join('\n').trimStart();
}

function applyDevotionalTitleLayer(content, bookInfo = {}, calendarEntry = {}, deliveryDate = '') {
  const titleLayer = renderDevotionalTitleLayer(bookInfo, calendarEntry, deliveryDate);
  const body = removeExistingDevotionalTitleLayer(content, bookInfo, calendarEntry, deliveryDate).trim();
  return body ? `${titleLayer}\n\n${body}` : titleLayer;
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

// 只剥离与已知模板渲染结果完全一致的末段，未知内容宁可保留也不误删正文。
function removeDevotionalFootnote(content = '', knownFootnotes = []) {
  const normalizedContent = String(content || '').trimEnd();
  if (!normalizedContent) return '';
  const normalizedKnown = [...new Set((Array.isArray(knownFootnotes) ? knownFootnotes : [])
    .map(item => String(item || '').trim())
    .filter(Boolean))];

  for (const candidate of normalizedKnown) {
    const candidateStart = normalizedContent.length - candidate.length;
    if (candidateStart < 0 || normalizedContent.slice(candidateStart) !== candidate) continue;
    const prefix = normalizedContent.slice(0, candidateStart);
    if (candidateStart !== 0 && !/\n{2,}$/.test(prefix)) continue;
    return prefix.replace(/\n{2,}$/, '').trimEnd();
  }
  return normalizedContent;
}

// 汇总当前、已持久化历史与仓库已知旧模板的精确渲染结果。
function buildKnownDevotionalFootnotes(bookInfo = {}, calendarEntry = {}, footnoteSettings = {}) {
  const templates = new Set([
    resolveDevotionalFootnoteTemplate(footnoteSettings),
    ...(Array.isArray(footnoteSettings?.historicalTemplates)
      ? footnoteSettings.historicalTemplates
      : []),
    DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE,
    ...HISTORICAL_DEVOTIONAL_FOOTNOTE_TEMPLATES,
  ]);
  const authors = new Set([
    String(bookInfo?.author || '').trim(),
    String(calendarEntry?.author || '').trim(),
  ]);
  const bookNames = new Set([
    bookInfo?.citationTitle,
    bookInfo?.name,
    calendarEntry?.bookName,
    calendarEntry?.source,
  ].map(normalizeDevotionalBookTitleForFootnote));
  const honorifics = new Set([
    String(bookInfo?.honorific || '').trim(),
    String(calendarEntry?.honorific || '').trim(),
  ]);
  return [...templates].flatMap(template => (
    [...authors].flatMap(author => (
      [...bookNames].flatMap(bookName => (
        [...honorifics].map(honorific => renderDevotionalFootnote(template, {
          author,
          bookName,
          honorific,
        }))
      ))
    ))
  ));
}

function appendDevotionalFootnote(content, footnote) {
  const normalizedContent = String(content || '').trimEnd();
  const normalizedFootnote = String(footnote || '').trim();

  if (!normalizedContent || !normalizedFootnote) return normalizedContent || '';
  if (normalizedContent === normalizedFootnote
    || normalizedContent.endsWith(`\n\n${normalizedFootnote}`)) return normalizedContent;

  return `${normalizedContent}\n\n${normalizedFootnote}`;
}

function buildSaintCalendarContentForSend(
  calendarEntry,
  bookInfo = {},
  footnoteSettings = {},
  { deliveryDate = '' } = {},
) {
  if (!calendarEntry || typeof calendarEntry !== 'object') return calendarEntry;

  const knownFootnotes = buildKnownDevotionalFootnotes(bookInfo, calendarEntry, footnoteSettings);
  const chineseContent = removeDevotionalFootnote(calendarEntry.content, knownFootnotes);
  const englishContent = removeDevotionalFootnote(calendarEntry.content_en, knownFootnotes);
  const deliveryLanguage = DEVOTIONAL_DELIVERY_LANGUAGES.has(bookInfo?.deliveryLanguage)
    ? bookInfo.deliveryLanguage
    : 'zh';
  const deliveryContent = deliveryLanguage === 'en'
    ? englishContent
    : deliveryLanguage === 'bilingual'
      ? [chineseContent, englishContent].filter(Boolean).join('\n\n--------------------\n\n')
      : chineseContent;
  if (!deliveryContent) return calendarEntry;

  const content = applyDevotionalTitleLayer(
    deliveryContent,
    bookInfo,
    calendarEntry,
    deliveryDate,
  );

  if (footnoteSettings?.enabled === false) {
    return { ...calendarEntry, content };
  }

  const template = resolveDevotionalFootnoteTemplate(footnoteSettings);
  const footnote = renderDevotionalFootnote(template, {
    author: String(bookInfo?.author || calendarEntry?.author || '').trim(),
    bookName: resolveDevotionalBookTitleForFootnote(bookInfo, calendarEntry),
    honorific: String(bookInfo?.honorific || calendarEntry?.honorific || '').trim(),
  });

  const nextContent = appendDevotionalFootnote(content, footnote);
  if (!nextContent) return calendarEntry;

  return { ...calendarEntry, content: nextContent };
}

// 预览渲染（未保存草稿走后端同一渲染管线，消除前端复刻导致的预览/发送不一致）：
// 输入书籍元数据与草稿内容，按当前脚标设置渲染出与真实发送一致的内容。
async function renderDevotionalDeliveryPreview({
  book = {},
  entry = {},
  date = '',
  footnoteSettings: requestedFootnoteSettings,
} = {}) {
  if (!isPlainObject(book) || !isPlainObject(entry)) {
    throw inputError('INVALID_DEVOTIONAL_PREVIEW', '预览渲染需要 book 与 entry 对象');
  }
  if ((entry.content !== undefined && typeof entry.content !== 'string')
    || (entry.content_en !== undefined && typeof entry.content_en !== 'string')
    || (book.deliveryLanguage !== undefined
      && !DEVOTIONAL_DELIVERY_LANGUAGES.has(book.deliveryLanguage))) {
    throw inputError('INVALID_DEVOTIONAL_PREVIEW', '预览正文或发送语言无效');
  }
  const persistedFootnoteSettings = await getDevotionalFootnoteSettings();
  let footnoteSettings = persistedFootnoteSettings;
  if (requestedFootnoteSettings !== undefined) {
    if (!isPlainObject(requestedFootnoteSettings)
      || typeof requestedFootnoteSettings.enabled !== 'boolean'
      || typeof requestedFootnoteSettings.template !== 'string') {
      throw inputError('INVALID_DEVOTIONAL_PREVIEW', '预览脚标设置无效');
    }
    const template = requestedFootnoteSettings.template.trim();
    if (!template || template.length > MAX_DEVOTIONAL_FOOTNOTE_TEMPLATE_LENGTH) {
      throw inputError('INVALID_DEVOTIONAL_PREVIEW', '预览脚标模板无效');
    }
    footnoteSettings = {
      enabled: requestedFootnoteSettings.enabled,
      template,
      historicalTemplates: [
        persistedFootnoteSettings.template,
        ...(persistedFootnoteSettings.historicalTemplates || []),
      ],
    };
  }
  const rendered = buildSaintCalendarContentForSend(
    { ...entry },
    book,
    footnoteSettings,
    { deliveryDate: String(date || '').trim() },
  );
  return { content: String(rendered?.content || '') };
}

// --- db 方法实现 ---

function buildNextDevotionalBookState(state, bookKey, patch = {}) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  const existingBook = state.mergedBooks[normalizedBookKey] || {};
  const normalizedBook = mergeDevotionalBookRecord(normalizedBookKey, existingBook, patch);
  const runtimeBooks = {
    ...state.runtimeBooks,
    [normalizedBookKey]: normalizedBook,
  };
  const mergedBooks = mergeDevotionalBooksSources(state.staticBooks, runtimeBooks);
  return { normalizedBookKey, normalizedBook, runtimeBooks, mergedBooks };
}

function mergeImportedCalendarItems(existingItems, incomingItems, { overwrite = false, filePath = '' } = {}) {
  const merged = createCalendarMergeIndex(existingItems, { filePath });

  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const item of incomingItems) {
    const conflicts = merged.findConflicts(item);
    let existingRecurringItem = null;
    for (const record of conflicts) {
      if (record.recurringId) existingRecurringItem ||= record.item;
    }
    if (conflicts.length && !overwrite) {
      skipped += 1;
      continue;
    }
    if (conflicts.length) {
      updated += 1;
      const firstExistingItem = conflicts[0].item;
      for (const record of conflicts) merged.remove(record.key);
      const nextItem = inheritRecurringCalendarId(item, existingRecurringItem);
      merged.add({
        ...nextItem,
        created_at: firstExistingItem.created_at || item.created_at,
      });
    } else {
      added += 1;
      merged.add(item);
    }
  }

  return {
    data: sortCalendarItems(merged.values(), filePath),
    added,
    updated,
    skipped,
  };
}

function buildBookCalendarPayload(data, {
  bookKey,
  currentVersion = 0,
  defaultYear,
  source = 'devotional-import',
} = {}) {
  return {
    data,
    total_count: data.length,
    year: defaultYear,
    meta: {
      version: currentVersion + 1,
      updated_at: new Date().toISOString(),
      source,
      bookKey,
    },
  };
}

function requireNonEmptyAuthorityEntries(entries, bookKey, bookInfo = {}) {
  if (entries.length) return entries;
  throw new DevotionalRepositoryError(
    'SAINT_CALENDAR_AUTHORITY_EMPTY',
    `当前启用书籍没有可用内容: ${bookKey}`,
    { details: { bookKey, file: bookInfo.file || null } },
  );
}

async function prepareAuthorityProjection(booksMap, bookKey, source) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  const bookInfo = booksMap[normalizedBookKey] || null;
  if (!bookInfo?.file) {
    throw new DevotionalRepositoryError(
      'ACTIVE_DEVOTIONAL_BOOK_MISSING',
      `当前启用书籍配置不存在: ${normalizedBookKey}`,
    );
  }
  const [bookSource, authoritySource] = await Promise.all([
    readBookCalendarSource(normalizedBookKey, bookInfo),
    readSaintCalendarAuthoritySource(),
  ]);
  const entries = requireNonEmptyAuthorityEntries(
    buildAuthorityEntries(bookSource.data, bookInfo, normalizedBookKey),
    normalizedBookKey,
    bookInfo,
  );
  return buildAuthorityPayload(entries, {
    source,
    bookKey: normalizedBookKey,
    bookFile: bookInfo.file,
    bookVersion: bookSource.currentVersion,
    bookTotal: bookSource.data.length,
    bookConfigFingerprint: buildBookConfigFingerprint(bookInfo),
    bookDigest: buildBookSourceDigest(bookSource.data),
    currentVersion: authoritySource.exists
      ? readPayloadVersion(authoritySource.payload, SAINT_CALENDAR_AUTHORITY_FILE)
      : 0,
  });
}

function buildDevotionalSettingsPayload(settingsSource, activeBookKey, patch = {}, source = 'admin-switch') {
  const currentVersion = settingsSource.exists ? settingsSource.payload.version : 0;
  return {
    version: currentVersion + 1,
    activeBookKey,
    footnoteEnabled: patch.footnoteEnabled ?? settingsSource.footnoteEnabled,
    footnoteTemplate: patch.footnoteTemplate ?? settingsSource.footnoteTemplate,
    footnoteTemplateHistory: patch.footnoteTemplateHistory ?? settingsSource.footnoteTemplateHistory,
    updated_at: new Date().toISOString(),
    source,
  };
}

async function getActiveDevotionalBookKey() {
  return await resolveActiveDevotionalBookKey();
}

async function getDevotionalFootnoteSettings() {
  const settingsSource = await readDevotionalSettingsSource();
  return {
    enabled: settingsSource.footnoteEnabled,
    template: settingsSource.footnoteTemplate,
    historicalTemplates: settingsSource.footnoteTemplateHistory,
    version: settingsSource.exists ? settingsSource.payload.version : 0,
  };
}

async function saveDevotionalFootnoteSettings(settings = {}) {
  if (!isPlainObject(settings)
    || typeof settings.enabled !== 'boolean'
    || typeof settings.template !== 'string') {
    throw inputError('INVALID_DEVOTIONAL_FOOTNOTE', '脚标设置必须包含 enabled 布尔值和 template 字符串');
  }
  const template = settings.template.trim();
  if (!template || template.length > MAX_DEVOTIONAL_FOOTNOTE_TEMPLATE_LENGTH) {
    throw inputError(
      'INVALID_DEVOTIONAL_FOOTNOTE',
      `脚标模板必须是 1-${MAX_DEVOTIONAL_FOOTNOTE_TEMPLATE_LENGTH} 个字符`,
    );
  }

  return await runDevotionalMutation(async () => {
    const settingsSource = await readDevotionalSettingsSource();
    const activeBookKey = settingsSource.activeBookKey || resolveBootstrapDevotionalBookKey();
    const footnoteTemplateHistory = [...new Set([
      settingsSource.footnoteTemplate,
      ...settingsSource.footnoteTemplateHistory,
    ])]
      .filter(previousTemplate => previousTemplate !== template)
      .slice(0, MAX_DEVOTIONAL_FOOTNOTE_HISTORY);
    const settingsPayload = buildDevotionalSettingsPayload(settingsSource, activeBookKey, {
      footnoteEnabled: settings.enabled,
      footnoteTemplate: template,
      footnoteTemplateHistory,
    }, 'admin-footnote');
    await applyAtomicWritesWithRollback([
      { filePath: DEVOTIONAL_SETTINGS_RUNTIME_FILE, data: settingsPayload },
    ]);
    return {
      enabled: settingsPayload.footnoteEnabled,
      template: settingsPayload.footnoteTemplate,
      historicalTemplates: settingsPayload.footnoteTemplateHistory,
      version: settingsPayload.version,
      updatedAt: settingsPayload.updated_at,
    };
  });
}

async function listDevotionalBooks() {
  const [booksMap, activeBookKey] = await Promise.all([
    loadDevotionalBooksMap(),
    resolveActiveDevotionalBookKey(),
  ]);
  return await Promise.all(Object.entries(booksMap)
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([key, bookInfo]) => (
      buildDevotionalBookManagementEntry(key, bookInfo, activeBookKey)
    )));
}

async function getDevotionalBook(bookKey) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  const [booksMap, activeBookKey] = await Promise.all([
    loadDevotionalBooksMap(),
    resolveActiveDevotionalBookKey(),
  ]);
  const bookInfo = booksMap[normalizedBookKey];
  if (!bookInfo) return null;
  return await buildDevotionalBookManagementEntry(
    normalizedBookKey,
    bookInfo,
    activeBookKey,
  );
}

async function setActiveDevotionalBook(bookKey) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  return await runDevotionalMutation(async () => {
    const booksMap = await loadDevotionalBooksMap();
    const bookInfo = booksMap[normalizedBookKey];
    if (!bookInfo) {
      throw new DevotionalRepositoryError(
        'DEVOTIONAL_BOOK_NOT_FOUND',
        `属灵书籍不存在: ${normalizedBookKey}`,
        { statusCode: 404, details: { bookKey: normalizedBookKey } },
      );
    }

    const bookSource = await readBookCalendarSource(normalizedBookKey, bookInfo);
    const readiness = summarizeDevotionalBookSource(bookSource, bookInfo);
    if (!readiness.ready) {
      throw conflictError(
        'DEVOTIONAL_BOOK_NOT_READY',
        `属灵书籍所选发送模式内容尚未覆盖全年，不能设为当前书籍: ${normalizedBookKey}`,
        { bookKey: normalizedBookKey, ...readiness },
      );
    }

    const [previousActiveBookKey, settingsSource, authorityPayload] = await Promise.all([
      resolveActiveDevotionalBookKey(),
      readDevotionalSettingsSource(),
      prepareAuthorityProjection(
        booksMap,
        normalizedBookKey,
        `saint-calendar-authority:book-switch:${normalizedBookKey}`,
      ),
    ]);
    const settingsPayload = buildDevotionalSettingsPayload(settingsSource, normalizedBookKey);
    await applyAtomicWritesWithRollback([
      { filePath: SAINT_CALENDAR_AUTHORITY_FILE, data: authorityPayload },
      { filePath: DEVOTIONAL_SETTINGS_RUNTIME_FILE, data: settingsPayload },
    ]);

    return {
      changed: previousActiveBookKey !== normalizedBookKey,
      previousActiveBookKey,
      activeBookKey: normalizedBookKey,
      authorityTotal: authorityPayload.total_count,
      settingsVersion: settingsPayload.version,
      book: {
        key: normalizedBookKey,
        ...bookInfo,
        ...readiness,
        active: true,
      },
    };
  });
}

// 删除前归档：把即将物理删除的内容文件复制到 data/backups/devotional-trash/<bookKey>-<时间戳>/。
// 归档目录带来源标记（data/static），任何一步失败都抛错中止删除，保证"先归档、后删除"。
async function archiveDevotionalContentToTrash(bookKey, existingContentPaths = []) {
  if (!existingContentPaths.length) return null;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const trashRoot = path.join(DATA_DIR, 'backups', 'devotional-trash');
  await fs.mkdir(trashRoot, { recursive: true });
  const trashDir = await fs.mkdtemp(path.join(trashRoot, `${bookKey}-${stamp}-`));
  for (const { filePath } of existingContentPaths) {
    const originPrefix = filePath.startsWith(`${STATIC_DATA_DIR}${path.sep}`) ? 'static' : 'data';
    await fs.copyFile(filePath, path.join(trashDir, `${originPrefix}__${path.basename(filePath)}`));
  }
  return path.relative(DATA_DIR, trashDir).split(path.sep).join('/');
}

async function deleteDevotionalBook(bookKey) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  return await runDevotionalMutation(async () => {
    const state = await loadDevotionalBooksState();
    const bookInfo = state.mergedBooks[normalizedBookKey];
    if (!bookInfo) {
      return { deleted: false, reason: 'not_found' };
    }

    const activeBookKey = await resolveActiveDevotionalBookKey();
    if (normalizedBookKey === activeBookKey) {
      throw conflictError(
        'ACTIVE_DEVOTIONAL_BOOK_DELETE_FORBIDDEN',
        `不能删除当前启用书籍: ${normalizedBookKey}`,
        { bookKey: normalizedBookKey },
      );
    }

    const hasStaticSource = Object.prototype.hasOwnProperty.call(state.staticBooks, normalizedBookKey);
    const runtimeBooks = Object.fromEntries(Object.entries(state.runtimeBooks)
      .filter(([key]) => key !== normalizedBookKey));
    const writes = [];
    if (hasStaticSource) {
      writes.push({
        filePath: DEVOTIONAL_BOOKS_STATIC_FILE,
        data: Object.fromEntries(Object.entries(state.staticBooks)
          .filter(([key]) => key !== normalizedBookKey)),
      });
    }
    if (!hasStaticSource || Object.prototype.hasOwnProperty.call(state.runtimeBooks, normalizedBookKey)) {
      writes.push({ filePath: DEVOTIONAL_BOOKS_RUNTIME_FILE, data: runtimeBooks });
    }

    const contentPaths = new Set([path.join(DATA_DIR, bookInfo.file)]);
    if (hasStaticSource) {
      const staticFile = normalizeDevotionalFileName(
        state.staticBooks[normalizedBookKey]?.file,
        normalizedBookKey,
      );
      contentPaths.add(path.join(STATIC_DATA_DIR, staticFile));
    }
    const existingContentPaths = (await Promise.all([...contentPaths].map(async filePath => ({
      filePath,
      exists: await fileExists(filePath),
    })))).filter(item => item.exists);
    // 物理删除前先把内容文件归档到回收目录：删错可人工恢复，且归档失败即中止删除。
    const archivePath = await archiveDevotionalContentToTrash(normalizedBookKey, existingContentPaths);
    for (const filePath of contentPaths) writes.push({ filePath, delete: true });
    await applyAtomicWritesWithRollback(writes);
    return {
      deleted: true,
      bookKey: normalizedBookKey,
      mode: 'deleted',
      fileDeleted: existingContentPaths.length > 0,
      filesDeleted: existingContentPaths.length,
      archivePath,
    };
  });
}

async function saveDevotionalBook(bookKey, bookInfo = {}) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  if (!isPlainObject(bookInfo)) {
    throw inputError('INVALID_DEVOTIONAL_BOOK', '书籍配置必须是普通对象');
  }
  return await runDevotionalMutation(async () => {
    const state = await loadDevotionalBooksState();
    const nextState = buildNextDevotionalBookState(state, normalizedBookKey, bookInfo);
    const writes = [];
    if (normalizedBookKey === await resolveActiveDevotionalBookKey()) {
      const bookSource = await readBookCalendarSource(normalizedBookKey, nextState.normalizedBook);
      const readiness = summarizeDevotionalBookSource(bookSource, nextState.normalizedBook);
      if (!readiness.ready) {
        throw conflictError(
          'DEVOTIONAL_BOOK_NOT_READY',
          `当前属灵书籍所选发送模式内容尚未覆盖全年: ${normalizedBookKey}`,
          { bookKey: normalizedBookKey, ...readiness },
        );
      }
      writes.push({
        filePath: SAINT_CALENDAR_AUTHORITY_FILE,
        data: await prepareAuthorityProjection(
          nextState.mergedBooks,
          normalizedBookKey,
          'saint-calendar-authority:book-save',
        ),
      });
    }
    writes.push({ filePath: DEVOTIONAL_BOOKS_RUNTIME_FILE, data: nextState.runtimeBooks });
    await applyAtomicWritesWithRollback(writes);
    return { key: normalizedBookKey, ...nextState.normalizedBook };
  });
}

function normalizeDevotionalTransformOptions(options = {}) {
  if (!isPlainObject(options)) {
    throw inputError('INVALID_DEVOTIONAL_TRANSFORM', '批量处理选项必须是普通对象');
  }
  if (options.toSimplified !== undefined && typeof options.toSimplified !== 'boolean') {
    throw inputError('INVALID_DEVOTIONAL_TRANSFORM', 'toSimplified 必须是布尔值');
  }
  if (options.dryRun !== undefined && typeof options.dryRun !== 'boolean') {
    throw inputError('INVALID_DEVOTIONAL_TRANSFORM', 'dryRun 必须是布尔值');
  }

  const toSimplified = options.toSimplified === true;
  const dryRun = options.dryRun !== false;
  const rawReplacements = options.replacements ?? [];
  if (!Array.isArray(rawReplacements) || rawReplacements.length > MAX_DEVOTIONAL_REPLACEMENTS) {
    throw inputError(
      'INVALID_DEVOTIONAL_TRANSFORM',
      `词语替换必须是数组，且不能超过 ${MAX_DEVOTIONAL_REPLACEMENTS} 组`,
    );
  }

  const replacements = [];
  const seenSources = new Set();
  for (const [index, replacement] of rawReplacements.entries()) {
    if (!isPlainObject(replacement)) {
      throw inputError('INVALID_DEVOTIONAL_TRANSFORM', `第 ${index + 1} 组词语替换格式无效`);
    }
    const from = String(replacement.from ?? '').trim();
    const to = String(replacement.to ?? '').trim();
    if (!from || !to) {
      throw inputError('INVALID_DEVOTIONAL_TRANSFORM', `第 ${index + 1} 组词语替换不能为空`);
    }
    if (from.length > MAX_DEVOTIONAL_REPLACEMENT_TEXT_LENGTH
      || to.length > MAX_DEVOTIONAL_REPLACEMENT_TEXT_LENGTH) {
      throw inputError(
        'INVALID_DEVOTIONAL_TRANSFORM',
        `第 ${index + 1} 组词语替换不能超过 ${MAX_DEVOTIONAL_REPLACEMENT_TEXT_LENGTH} 个字符`,
      );
    }
    if (from === to) {
      throw inputError('INVALID_DEVOTIONAL_TRANSFORM', `第 ${index + 1} 组词语替换前后相同`);
    }
    if (seenSources.has(from)) {
      throw inputError('INVALID_DEVOTIONAL_TRANSFORM', `词语替换来源重复: ${from}`);
    }
    seenSources.add(from);
    replacements.push({ from, to });
  }

  if (!toSimplified && replacements.length === 0) {
    throw inputError('INVALID_DEVOTIONAL_TRANSFORM', '请至少启用繁体转简体或提供一组词语替换');
  }

  const expectedDigest = String(options.expectedDigest || '').trim().toLowerCase();
  if (expectedDigest && !/^[a-f0-9]{64}$/.test(expectedDigest)) {
    throw inputError('INVALID_DEVOTIONAL_TRANSFORM', 'expectedDigest 格式无效');
  }
  if (!dryRun && !expectedDigest) {
    throw inputError('INVALID_DEVOTIONAL_TRANSFORM', '应用批量处理前必须先预览并提供 expectedDigest');
  }

  return {
    toSimplified,
    replacements,
    dryRun,
    expectedDigest,
  };
}

function replaceLiteralWithCount(value, from, to) {
  let count = 0;
  let cursor = 0;
  let result = '';
  while (true) {
    const index = value.indexOf(from, cursor);
    if (index < 0) {
      result += value.slice(cursor);
      break;
    }
    result += value.slice(cursor, index) + to;
    cursor = index + from.length;
    count += 1;
  }
  return { value: result, count };
}

function transformDevotionalItems(items, options, convertToSimplified) {
  const replacementCounts = options.replacements.map(replacement => ({
    ...replacement,
    count: 0,
  }));
  const samples = [];
  let changed = 0;
  let converted = 0;
  let replaced = 0;
  let changedFields = 0;
  const updatedAt = new Date().toISOString();

  const data = items.map(item => {
    let itemChanged = false;
    let itemConverted = false;
    let itemReplaced = false;
    const nextItem = { ...item };
    const beforeContent = String(item.content || '');

    for (const field of DEVOTIONAL_TRANSFORM_TEXT_FIELDS) {
      if (typeof item[field] !== 'string' || !item[field]) continue;
      const originalValue = item[field];
      let nextValue = originalValue;
      if (options.toSimplified) {
        nextValue = convertToSimplified(nextValue);
        if (nextValue !== originalValue) itemConverted = true;
      }
      for (const [index, replacement] of options.replacements.entries()) {
        const result = replaceLiteralWithCount(nextValue, replacement.from, replacement.to);
        if (result.count > 0) {
          if (field === 'content') replacementCounts[index].count += result.count;
          itemReplaced = true;
          nextValue = result.value;
        }
      }
      if (nextValue !== originalValue) {
        nextItem[field] = nextValue;
        itemChanged = true;
        changedFields += 1;
      }
    }

    if (!itemChanged) return nextItem;
    changed += 1;
    if (itemConverted) converted += 1;
    if (itemReplaced) replaced += 1;
    nextItem.updated_at = updatedAt;
    if (samples.length < 5) {
      samples.push({
        id: String(item.id || ''),
        date: String(item.date || ''),
        before: beforeContent.slice(0, 320),
        after: String(nextItem.content || '').slice(0, 320),
      });
    }
    return nextItem;
  });

  return {
    data,
    changed,
    unchanged: items.length - changed,
    converted,
    replaced,
    changedFields,
    replacementCounts,
    samples,
  };
}

async function loadDevotionalTransformContext(bookKey) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  const booksMap = await loadDevotionalBooksMap();
  const bookInfo = booksMap[normalizedBookKey];
  if (!bookInfo?.file) {
    throw new DevotionalRepositoryError(
      'DEVOTIONAL_BOOK_NOT_FOUND',
      `属灵书籍不存在: ${normalizedBookKey}`,
      { statusCode: 404, details: { bookKey: normalizedBookKey } },
    );
  }
  const bookSource = await readBookCalendarSource(normalizedBookKey, bookInfo);
  if (!bookSource.data.length) {
    throw conflictError(
      'DEVOTIONAL_BOOK_NOT_READY',
      `属灵书籍没有可批量处理的内容: ${normalizedBookKey}`,
      { bookKey: normalizedBookKey },
    );
  }
  return { normalizedBookKey, booksMap, bookInfo, bookSource };
}

function buildDevotionalTransformResult(context, options, sourceDigest, transformed) {
  return {
    success: true,
    bookKey: context.normalizedBookKey,
    bookName: String(context.bookInfo.name || context.normalizedBookKey),
    file: context.bookInfo.file,
    dryRun: options.dryRun,
    applied: !options.dryRun,
    total: context.bookSource.data.length,
    changed: transformed.changed,
    unchanged: transformed.unchanged,
    converted: transformed.converted,
    replaced: transformed.replaced,
    changedFields: transformed.changedFields,
    replacementCounts: transformed.replacementCounts,
    samples: transformed.samples,
    sourceDigest,
  };
}

async function transformDevotionalCalendar(bookKey, rawOptions = {}) {
  const options = normalizeDevotionalTransformOptions(rawOptions);
  const convertToSimplified = options.toSimplified
    ? await getTraditionalToSimplifiedConverter()
    : value => value;

  const performTransform = async () => {
    const context = await loadDevotionalTransformContext(bookKey);
    const sourceDigest = buildBookSourceDigest(context.bookSource.data);
    if (!options.dryRun && sourceDigest !== options.expectedDigest) {
      throw conflictError(
        'DEVOTIONAL_TRANSFORM_SOURCE_CHANGED',
        '书籍内容在预览后已发生变化，请重新预览再应用',
        { bookKey: context.normalizedBookKey },
      );
    }
    const transformed = transformDevotionalItems(
      context.bookSource.data,
      options,
      convertToSimplified,
    );
    const result = buildDevotionalTransformResult(context, options, sourceDigest, transformed);
    if (options.dryRun || transformed.changed === 0) {
      return {
        ...result,
        authoritySynced: false,
        authorityTotal: null,
        resultDigest: sourceDigest,
      };
    }

    const defaultYear = Number(context.bookSource.data[0]?.year)
      || Number(String(context.bookSource.data[0]?.date || '').slice(0, 4))
      || new Date().getFullYear();
    const bookPayload = buildBookCalendarPayload(transformed.data, {
      bookKey: context.normalizedBookKey,
      currentVersion: context.bookSource.currentVersion,
      defaultYear,
      source: 'devotional-batch-transform',
    });
    const writes = [{ filePath: context.bookSource.runtimePath, data: bookPayload }];
    const activeBookKey = await resolveActiveDevotionalBookKey();
    let authorityPayload = null;
    if (context.normalizedBookKey === activeBookKey) {
      const authoritySource = await readSaintCalendarAuthoritySource();
      const authorityEntries = requireNonEmptyAuthorityEntries(
        buildAuthorityEntries(transformed.data, context.bookInfo, context.normalizedBookKey),
        context.normalizedBookKey,
        context.bookInfo,
      );
      authorityPayload = buildAuthorityPayload(authorityEntries, {
        source: `saint-calendar-authority:${context.normalizedBookKey}:batch-transform`,
        bookKey: context.normalizedBookKey,
        bookFile: context.bookInfo.file,
        bookVersion: bookPayload.meta.version,
        bookTotal: transformed.data.length,
        bookConfigFingerprint: buildBookConfigFingerprint(context.bookInfo),
        bookDigest: buildBookSourceDigest(transformed.data),
        currentVersion: authoritySource.exists
          ? readPayloadVersion(authoritySource.payload, SAINT_CALENDAR_AUTHORITY_FILE)
          : 0,
      });
      writes.push({ filePath: SAINT_CALENDAR_AUTHORITY_FILE, data: authorityPayload });
    }
    await applyAtomicWritesWithRollback(writes);
    return {
      ...result,
      resultDigest: buildBookSourceDigest(transformed.data),
      authoritySynced: Boolean(authorityPayload),
      authorityTotal: authorityPayload ? authorityPayload.total_count : null,
    };
  };

  return options.dryRun
    ? await performTransform()
    : await runDevotionalMutation(performTransform);
}

async function saveDevotionalCalendar(bookKey, items = [], options = {}) {
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  if (!isPlainObject(options)) {
    throw inputError('INVALID_DEVOTIONAL_BOOK', '导入选项必须是普通对象');
  }
  const defaultYear = resolveDefaultYearOption(options);
  const overwrite = resolveOverwriteOption(options);
  const normalizedResult = normalizeDevotionalCalendarItemsWithStats(items, {
    defaultYear,
  });
  if (!normalizedResult.items.length) {
    throw inputError('EMPTY_CALENDAR_IMPORT', '未解析出有效日历内容', {
      rejected: normalizedResult.rejected,
      duplicates: normalizedResult.duplicates,
    });
  }

  return await runDevotionalMutation(async () => {
    const state = await loadDevotionalBooksState();
    const nextState = buildNextDevotionalBookState(state, normalizedBookKey, options);
    const currentBookFile = state.mergedBooks[normalizedBookKey]?.file || null;
    if (currentBookFile && nextState.normalizedBook.file !== currentBookFile) {
      throw conflictError(
        'DEVOTIONAL_FILE_CONFLICT',
        '增量导入不能直接更改既有书籍文件；请先执行显式内容迁移',
        {
          bookKey: normalizedBookKey,
          currentFile: currentBookFile,
          requestedFile: nextState.normalizedBook.file,
          reason: 'migration_required',
        },
      );
    }
    const bookSource = await readBookCalendarSource(normalizedBookKey, nextState.normalizedBook);
    const mergeResult = mergeImportedCalendarItems(
      bookSource.data,
      normalizedResult.items,
      {
        overwrite,
        filePath: bookSource.runtimePath,
      },
    );
    const bookPayload = buildBookCalendarPayload(mergeResult.data, {
      bookKey: normalizedBookKey,
      currentVersion: bookSource.currentVersion,
      defaultYear,
    });
    const writes = [{ filePath: bookSource.runtimePath, data: bookPayload }];
    const activeBookKey = await resolveActiveDevotionalBookKey();
    let authorityPayload = null;

    // 非启用书的导入不得读取 authority：即使 authority 已损坏，也不应阻塞独立书籍维护。
    if (normalizedBookKey === activeBookKey) {
      const readiness = summarizeDevotionalBookSource({
        ...bookSource,
        data: mergeResult.data,
      }, nextState.normalizedBook);
      if (!readiness.ready) {
        throw conflictError(
          'DEVOTIONAL_BOOK_NOT_READY',
          `当前属灵书籍所选发送模式内容尚未覆盖全年: ${normalizedBookKey}`,
          { bookKey: normalizedBookKey, ...readiness },
        );
      }
      const authoritySource = await readSaintCalendarAuthoritySource();
      const authorityEntries = requireNonEmptyAuthorityEntries(
        buildAuthorityEntries(mergeResult.data, nextState.normalizedBook, normalizedBookKey),
        normalizedBookKey,
        nextState.normalizedBook,
      );
      authorityPayload = buildAuthorityPayload(authorityEntries, {
        source: `saint-calendar-authority:${normalizedBookKey}`,
        bookKey: normalizedBookKey,
        bookFile: nextState.normalizedBook.file,
        bookVersion: bookPayload.meta.version,
        bookTotal: mergeResult.data.length,
        bookConfigFingerprint: buildBookConfigFingerprint(nextState.normalizedBook),
        bookDigest: buildBookSourceDigest(mergeResult.data),
        currentVersion: authoritySource.exists
          ? readPayloadVersion(authoritySource.payload, SAINT_CALENDAR_AUTHORITY_FILE)
          : 0,
      });
      writes.push({ filePath: SAINT_CALENDAR_AUTHORITY_FILE, data: authorityPayload });
    }

    writes.push({ filePath: DEVOTIONAL_BOOKS_RUNTIME_FILE, data: nextState.runtimeBooks });
    await applyAtomicWritesWithRollback(writes);

    return {
      bookKey: normalizedBookKey,
      file: nextState.normalizedBook.file,
      added: mergeResult.added,
      updated: mergeResult.updated,
      skipped: mergeResult.skipped,
      total: mergeResult.data.length,
      parsed: normalizedResult.parsed,
      rejected: normalizedResult.rejected,
      duplicates: normalizedResult.duplicates,
      authoritySynced: Boolean(authorityPayload),
      authorityTotal: authorityPayload ? authorityPayload.total_count : null,
    };
  });
}

class BibleReadingPlanRepositoryError extends Error {
  constructor(code, message, { statusCode = 500, details = null, cause = null } = {}) {
    super(message);
    this.name = 'BibleReadingPlanRepositoryError';
    this.code = code;
    this.statusCode = statusCode;
    if (details) this.details = details;
    if (cause) this.cause = cause;
  }
}

function bibleReadingPlanInputError(code, message, details = null) {
  return new BibleReadingPlanRepositoryError(code, message, { statusCode: 400, details });
}

function bibleReadingPlanSourceError(message, filePath, details = null, cause = null) {
  return new BibleReadingPlanRepositoryError(
    'BIBLE_READING_PLAN_SOURCE_INVALID',
    message,
    {
      details: { file: filePath, ...(details || {}) },
      cause,
    },
  );
}

function isValidBibleReadingPlanDate(year, month, day) {
  if (!Number.isInteger(year) || year < 1900 || year > 2999) return false;
  if (!Number.isInteger(month) || !Number.isInteger(day)) return false;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day;
}

function parseBibleReadingPlanExactDate(value) {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return isValidBibleReadingPlanDate(year, month, day) ? { year, month, day } : null;
}

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function normalizeBibleReadingPlanIdentity(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();

  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (!isValidBibleReadingPlanDate(year, month, day)) return null;
    return {
      key: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    };
  }

  match = text.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (!isValidBibleReadingPlanDate(2000, month, day)) return null;
  return {
    key: `${month}-${day}`,
  };
}

function validateBibleReadingPlanItem(item, { source = false, filePath = '', index = -1 } = {}) {
  const fail = (message, details = null) => {
    if (source) {
      throw bibleReadingPlanSourceError(message, filePath, { index, ...(details || {}) });
    }
    throw bibleReadingPlanInputError(
      'INVALID_BIBLE_READING_PLAN_ITEM',
      message,
      { index, ...(details || {}) },
    );
  };

  if (!isPlainObject(item) || !isJSONCompatible(item)) {
    fail('读经计划条目必须是可序列化的普通 JSON 对象');
  }
  if (typeof item.content !== 'string' || !item.content.trim()) {
    fail('读经计划条目 content 不能为空');
  }

  const hasId = Object.prototype.hasOwnProperty.call(item, 'id');
  const hasDate = Object.prototype.hasOwnProperty.call(item, 'date');
  const idIdentity = hasId ? normalizeBibleReadingPlanIdentity(item.id) : null;
  const dateIdentity = hasDate ? normalizeBibleReadingPlanIdentity(item.date) : null;
  if (!hasId && !hasDate) {
    fail('读经计划条目必须包含 id 或 date');
  }
  if (hasId && !idIdentity) {
    fail('读经计划条目 id 必须是有效的 M-D 或 YYYY-MM-DD', { value: item.id });
  }
  if (hasDate && !dateIdentity) {
    fail('读经计划条目 date 必须是有效的 M-D 或 YYYY-MM-DD', { value: item.date });
  }
  if (idIdentity && dateIdentity) {
    if (idIdentity.key !== dateIdentity.key) {
      fail('读经计划条目的 id 与 date 不一致', {
        id: item.id,
        date: item.date,
      });
    }
  }

  return {
    item,
    identity: (idIdentity || dateIdentity).key,
  };
}

function validateBibleReadingPlanItems(items, { source = false, filePath = '', allowEmpty = true } = {}) {
  if (!Array.isArray(items)) {
    if (source) throw bibleReadingPlanSourceError('读经计划 data 必须是数组', filePath);
    throw bibleReadingPlanInputError('INVALID_BIBLE_READING_PLANS', '读经计划输入必须是数组');
  }
  if (!allowEmpty && items.length === 0) {
    throw bibleReadingPlanInputError('EMPTY_BIBLE_READING_PLANS', '读经计划输入不能为空');
  }

  const seen = new Map();
  return items.map((item, index) => {
    const validated = validateBibleReadingPlanItem(item, { source, filePath, index });
    if (seen.has(validated.identity)) {
      const details = { identity: validated.identity, firstIndex: seen.get(validated.identity), index };
      if (source) {
        throw bibleReadingPlanSourceError('读经计划数据包含重复 identity', filePath, details);
      }
      throw bibleReadingPlanInputError(
        'DUPLICATE_BIBLE_READING_PLAN_IDENTITY',
        '同一批读经计划包含重复 identity',
        details,
      );
    }
    seen.set(validated.identity, index);
    return validated;
  });
}

function validateBibleReadingPlanPayload(raw, filePath) {
  let data;
  let payloadIsArray = false;
  if (Array.isArray(raw)) {
    data = raw;
    payloadIsArray = true;
  } else if (isPlainObject(raw) && Array.isArray(raw.data)) {
    data = raw.data;
    if (raw.total_count !== undefined
      && (!Number.isInteger(raw.total_count) || raw.total_count < 0 || raw.total_count !== data.length)) {
      throw bibleReadingPlanSourceError('读经计划 total_count 与 data 长度不一致', filePath);
    }
    if (raw.meta !== undefined && !isPlainObject(raw.meta)) {
      throw bibleReadingPlanSourceError('读经计划 meta 必须是对象', filePath);
    }
    if (raw.meta?.version !== undefined
      && (!Number.isInteger(raw.meta.version) || raw.meta.version < 0)) {
      throw bibleReadingPlanSourceError('读经计划 meta.version 必须是非负整数', filePath);
    }
  } else {
    throw bibleReadingPlanSourceError('读经计划数据必须是数组或包含 data 数组的对象', filePath);
  }

  return {
    data,
    entries: validateBibleReadingPlanItems(data, { source: true, filePath }),
    payloadIsArray,
  };
}

async function readBibleReadingPlanSourceIfExists(filePath) {
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    const { data } = validateBibleReadingPlanPayload(raw, filePath);
    return { exists: true, data };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, data: [] };
    if (error instanceof BibleReadingPlanRepositoryError) throw error;
    if (error instanceof SyntaxError) {
      throw bibleReadingPlanSourceError(`读经计划 JSON 损坏: ${filePath}`, filePath, null, error);
    }
    throw new BibleReadingPlanRepositoryError(
      'BIBLE_READING_PLAN_SOURCE_READ_FAILED',
      `读取读经计划失败: ${filePath}`,
      { details: { file: filePath }, cause: error },
    );
  }
}

function renderBibleReadingPlanWeekday(plan, dateText) {
  const exactDate = parseBibleReadingPlanExactDate(dateText);
  if (!exactDate || !plan || typeof plan.content !== 'string') return plan;

  const weekday = WEEKDAY_NAMES_ZH[
    new Date(Date.UTC(exactDate.year, exactDate.month - 1, exactDate.day)).getUTCDay()
  ];
  const content = plan.content.includes('{WEEKDAY}')
    ? plan.content.replace(/\{WEEKDAY\}/g, weekday)
    : plan.content.replace(/星期[日一二三四五六天]/, weekday);
  return content === plan.content ? plan : { ...plan, content };
}

async function getBibleReadingPlan(date) {
  const dateText = String(date || '').trim();
  if (!dateText) return null;
  const runtimeDataPath = path.join(DATA_DIR, 'reading-plans.json');
  const staticDataPath = path.join(STATIC_DATA_DIR, 'reading-plans.json');
  const exactDate = parseBibleReadingPlanExactDate(dateText);
  const pathsToTry = exactDate && isLeapYear(exactDate.year)
    ? [
        path.join(DATA_DIR, 'reading-plans-leap.json'),
        path.join(STATIC_DATA_DIR, 'reading-plans-leap.json'),
        runtimeDataPath,
        staticDataPath,
      ]
    : [runtimeDataPath, staticDataPath];

  const dateFormats = [dateText];
  if (exactDate) {
    dateFormats.push(`${exactDate.month}-${exactDate.day}`);
    dateFormats.push(
      `${String(exactDate.month).padStart(2, '0')}-${String(exactDate.day).padStart(2, '0')}`,
    );
  }

  for (const dataPath of pathsToTry) {
    const source = await readBibleReadingPlanSourceIfExists(dataPath);
    if (!source.exists) continue;
    for (const dateFormat of dateFormats) {
      const localPlan = source.data.find(p => p.id === dateFormat || p.date === dateFormat);
      if (localPlan) return renderBibleReadingPlanWeekday(localPlan, dateText);
    }
  }

  console.error(`⚠️ 没有找到 ${dateText} 的读经计划（已检查闰年覆盖、static-data 和 data 目录）`);
  return null;
}

async function getSaintCalendar(date, options = {}) {
  const dateText = String(date || '').trim();
  if (!dateText) return null;
  if (options !== undefined && !isPlainObject(options)) {
    throw inputError('INVALID_DEVOTIONAL_BOOK', '圣徒日历查询选项必须是普通对象');
  }

  const activeBookKey = await resolveActiveDevotionalBookKey();
  const requestedBookKey = options?.bookKey === undefined
    ? activeBookKey
    : requireDevotionalBookKey(options.bookKey);

  // 显式预览非启用书时只读该书主数据；不得读取、修复或重建全局发送投影。
  if (requestedBookKey !== activeBookKey) {
    const [booksMap, footnoteSettings] = await Promise.all([
      loadDevotionalBooksMap(),
      options?.forSend === true ? getDevotionalFootnoteSettings() : null,
    ]);
    const entry = await readCalendarItemsByBook(dateText, requestedBookKey, booksMap);
    if (!entry || options?.forSend !== true) return entry;
    return buildSaintCalendarContentForSend(
      entry,
      booksMap[requestedBookKey] || {},
      footnoteSettings,
      { deliveryDate: dateText },
    );
  }

  return await runDevotionalMutation(async () => {
    const [booksMap, footnoteSettings] = await Promise.all([
      loadDevotionalBooksMap(),
      options?.forSend === true ? getDevotionalFootnoteSettings() : null,
    ]);
    const activeBook = booksMap[activeBookKey] || {};
    let authorityPayload = await ensureSaintCalendarAuthorityFresh(booksMap, activeBookKey);
    let authorityEntry = readSaintCalendarAuthorityEntry(authorityPayload, dateText, activeBookKey);

    // 元数据看似新鲜但缺少主书中存在的当天条目，说明投影内容仍不一致；
    // 必须从主书全量重建，不能追加后制造 total/bookTotal 分叉。
    if (!authorityEntry) {
      const sourceItem = await readCalendarItemsByBook(dateText, activeBookKey, booksMap);
      if (sourceItem) {
        authorityPayload = await rebuildSaintCalendarAuthorityFromBook(booksMap, activeBookKey);
        authorityEntry = readSaintCalendarAuthorityEntry(authorityPayload, dateText, activeBookKey);
      }
    }

    if (!authorityEntry) return null;
    return options?.forSend === true
      ? buildSaintCalendarContentForSend(
        authorityEntry,
        activeBook,
        footnoteSettings,
        { deliveryDate: dateText },
      )
      : authorityEntry;
  });
}

async function getDevotionalCalendarByBook(date, bookKey) {
  const dateText = String(date || '').trim();
  if (!dateText) return null;
  const normalizedBookKey = requireDevotionalBookKey(bookKey);
  const booksMap = await loadDevotionalBooksMap();
  return await readCalendarItemsByBook(dateText, normalizedBookKey, booksMap);
}

async function saveSaintCalendar(items = []) {
  const normalizedResult = normalizeDevotionalCalendarItemsWithStats(items);
  if (!normalizedResult.items.length) {
    throw inputError('EMPTY_SAINT_CALENDAR', '未解析出有效圣徒日历内容', {
      rejected: normalizedResult.rejected,
      duplicates: normalizedResult.duplicates,
    });
  }

  // 旧 saint-calendar 导入入口也必须写当前启用书主数据；authority 只能由同一份
  // merged 主数据派生，禁止再形成仅写投影的第二事实源。
  const result = await saveDevotionalCalendar(
    await resolveActiveDevotionalBookKey(),
    normalizedResult.items,
    { overwrite: true },
  );
  return {
    ...result,
    parsed: normalizedResult.parsed,
    rejected: normalizedResult.rejected,
    duplicates: normalizedResult.duplicates,
  };
}

async function saveBibleReadingPlans(plans = []) {
  const filePath = path.join(DATA_DIR, 'reading-plans.json');
  try {
    const incomingEntries = validateBibleReadingPlanItems(plans, { allowEmpty: false });
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    let added = 0;
    let total = 0;
    // 使用 updateJSON 将读取与写入合并进串行队列，避免并发导入互相覆盖
    await updateJSON(filePath, (raw) => {
      const existing = validateBibleReadingPlanPayload(raw, filePath);
      const existingIdentities = new Set(existing.entries.map(entry => entry.identity));
      // 与现有 source 冲突时采用 existing-wins；同一输入批次的重复 identity 已在
      // 入队前整体拒绝，因此不会出现一次导入同时写入两个相同 identity。
      const toAdd = incomingEntries.filter(entry => !existingIdentities.has(entry.identity));
      added = toAdd.length;
      total = existing.data.length + added;

      if (!toAdd.length) return JSON_NO_CHANGE;

      const combinedEntries = [...existing.entries, ...toAdd]
        .sort((left, right) => left.identity.localeCompare(right.identity));
      const currentMeta = existing.payloadIsArray ? {} : (raw.meta || {});
      return {
        ...(existing.payloadIsArray ? {} : raw),
        data: combinedEntries.map(entry => entry.item),
        total_count: combinedEntries.length,
        meta: {
          ...currentMeta,
          version: (currentMeta.version || 0) + 1,
          updated_at: new Date().toISOString(),
          source: 'api-import',
        },
      };
    }, { defaultValue: { data: [] } });

    return { added, total };
  } catch (error) {
    const exposedError = error instanceof SyntaxError
      ? bibleReadingPlanSourceError(`读经计划 JSON 损坏: ${filePath}`, filePath, null, error)
      : error;
    console.error('保存读经计划失败:', exposedError);
    throw exposedError;
  }
}
// --- 用户读经状态（文件级 KV 存储）---

const READING_STATUS_FILE_PATTERN = /^reading-status_(.+)_(\d{4}-\d{2}-\d{2})\.json$/;
const READING_STATUS_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

class ReadingStatusRepositoryError extends Error {
  constructor(code, message, { statusCode = 500, cause = null } = {}) {
    super(message);
    this.name = 'ReadingStatusRepositoryError';
    this.code = code;
    this.statusCode = statusCode;
    if (cause) this.cause = cause;
  }
}

function invalidReadingStatusInput(code, message) {
  return new ReadingStatusRepositoryError(code, message, { statusCode: 400 });
}

function normalizeReadingStatusUserId(value) {
  try {
    return normalizeReadingStateUserId(value);
  } catch (error) {
    if (error instanceof ReadingStateInputError) {
      throw invalidReadingStatusInput(error.code, error.message);
    }
    throw error;
  }
}

function isValidReadingStatusDate(dateText) {
  return isReadingStateBusinessDate(dateText);
}

function normalizeReadingStatusDate(value) {
  let businessDate = value;
  if (typeof value === 'string' && READING_STATUS_TIMESTAMP_PATTERN.test(value)) {
    if (Number.isNaN(Date.parse(value))) {
      throw invalidReadingStatusInput(
        'INVALID_READING_STATUS_DATE',
        'date 包含无效 ISO 时间戳',
      );
    }
    // 历史 local-db 调用会传完整 ISO timestamp；文件键一直取其显式日期前缀。
    businessDate = value.slice(0, 10);
  }
  try {
    return normalizeReadingStateBusinessDate(businessDate, { field: 'date' });
  } catch (error) {
    if (error instanceof ReadingStateInputError) {
      throw invalidReadingStatusInput(error.code, error.message);
    }
    throw error;
  }
}

function resolveReadingStatusFilePath(userId, date, dataDir = DATA_DIR) {
  const normalizedUserId = normalizeReadingStatusUserId(userId);
  const businessDate = normalizeReadingStatusDate(date);
  const fileName = `reading-status_${normalizedUserId}_${businessDate}.json`;
  const root = path.resolve(dataDir);
  const filePath = path.resolve(root, fileName);
  const relative = path.relative(root, filePath);
  if (!relative
    || relative.startsWith(`..${path.sep}`)
    || relative === '..'
    || path.isAbsolute(relative)
    || path.dirname(relative) !== '.') {
    throw new ReadingStatusRepositoryError(
      'READING_STATUS_PATH_ESCAPE',
      'reading-status 文件路径越界',
    );
  }
  return { filePath, fileName, userId: normalizedUserId, businessDate };
}

function parseReadingStatusFileName(fileName) {
  const match = String(fileName || '').match(READING_STATUS_FILE_PATTERN);
  if (!match || !isValidReadingStatusDate(match[2])) return null;
  try {
    return {
      userId: normalizeReadingStatusUserId(match[1]),
      businessDate: normalizeReadingStatusDate(match[2]),
    };
  } catch {
    return null;
  }
}

function shiftReadingStatusDate(businessDate, deltaDays) {
  const normalizedDate = normalizeReadingStatusDate(businessDate);
  const date = new Date(`${normalizedDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

function isJSONCompatible(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  if (!Array.isArray(value) && !isPlainObject(value)) return false;
  ancestors.add(value);
  const children = Array.isArray(value) ? value : Object.values(value);
  const compatible = children.every(child => isJSONCompatible(child, ancestors));
  ancestors.delete(value);
  return compatible;
}

function validateReadingStatusPayload(status, { source = false } = {}) {
  if (!isPlainObject(status) || !isJSONCompatible(status)) {
    throw new ReadingStatusRepositoryError(
      source ? 'READING_STATUS_SOURCE_INVALID' : 'INVALID_READING_STATUS_PAYLOAD',
      source ? 'reading-status 文件内容不是有效对象' : 'status 必须是可序列化的普通 JSON 对象',
      { statusCode: source ? 500 : 400 },
    );
  }
  return status;
}

async function assertSafeReadingStatusFile(filePath, { missingAllowed = false } = {}) {
  try {
    const stats = await fs.lstat(filePath);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new ReadingStatusRepositoryError(
        'READING_STATUS_SOURCE_UNSAFE',
        'reading-status 路径不是安全的普通文件',
      );
    }
    return true;
  } catch (error) {
    if (missingAllowed && error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function updateUserReadingStatus(userId, date, status) {
  const { filePath } = resolveReadingStatusFilePath(userId, date);
  validateReadingStatusPayload(status);
  await assertSafeReadingStatusFile(filePath, { missingAllowed: true });
  await writeJSON(filePath, status);
  return status;
}

async function getUserReadingStatus(userId, date) {
  const { filePath } = resolveReadingStatusFilePath(userId, date);
  let handle;
  try {
    await assertSafeReadingStatusFile(filePath);
    const noFollowFlag = fsSync.constants.O_NOFOLLOW || 0;
    handle = await fs.open(filePath, fsSync.constants.O_RDONLY | noFollowFlag);
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new ReadingStatusRepositoryError(
        'READING_STATUS_SOURCE_UNSAFE',
        'reading-status 路径不是安全的普通文件',
      );
    }
    return validateReadingStatusPayload(JSON.parse(await handle.readFile('utf8')), { source: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

async function cleanupOldReadingStatus(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('cleanupOldReadingStatus options must be an object');
  }
  const dataDir = path.resolve(options.dataDir || DATA_DIR);
  const entries = await fs.readdir(dataDir, { withFileTypes: true });
  const stats = {
    scanned: 0,
    eligible: 0,
    retained: 0,
    deleted: 0,
    skippedInvalid: 0,
    skippedSymlink: 0,
    skippedNonFile: 0,
    disappeared: 0,
  };
  const statusEntries = entries.filter(entry => entry.name.startsWith('reading-status_'));
  stats.scanned = statusEntries.length;
  if (!statusEntries.length) return stats;

  let businessDate = options.businessDate;
  if (businessDate === undefined) {
    const { resolveRecentBusinessDateRange } = await import('./checkin-repository.js');
    ({ businessDate } = await resolveRecentBusinessDateRange(2));
  }
  businessDate = normalizeReadingStatusDate(businessDate);
  const oldestRetainedDate = shiftReadingStatusDate(businessDate, -1);

  for (const entry of statusEntries) {
    const parsed = parseReadingStatusFileName(entry.name);
    if (!parsed) {
      stats.skippedInvalid += 1;
      continue;
    }
    stats.eligible += 1;
    const { filePath, fileName } = resolveReadingStatusFilePath(
      parsed.userId,
      parsed.businessDate,
      dataDir,
    );
    if (fileName !== entry.name) {
      stats.skippedInvalid += 1;
      continue;
    }
    if (entry.isSymbolicLink()) {
      stats.skippedSymlink += 1;
      continue;
    }
    let fileStats;
    try {
      fileStats = await fs.lstat(filePath);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        stats.disappeared += 1;
        continue;
      }
      throw error;
    }
    if (fileStats.isSymbolicLink()) {
      stats.skippedSymlink += 1;
      continue;
    }
    if (!fileStats.isFile()) {
      stats.skippedNonFile += 1;
      continue;
    }
    if (parsed.businessDate >= oldestRetainedDate) {
      stats.retained += 1;
      continue;
    }
    try {
      await fs.unlink(filePath);
      clearCache(filePath);
      stats.deleted += 1;
    } catch (error) {
      if (error?.code === 'ENOENT') {
        stats.disappeared += 1;
        continue;
      }
      throw error;
    }
  }

  if (stats.deleted > 0) {
    console.log(`🗑️ 清理了 ${stats.deleted} 个过期的每日状态文件`);
  }
  return stats;
}

export {
  BibleReadingPlanRepositoryError,
  DevotionalRepositoryError,
  ReadingStatusRepositoryError,
  getActiveDevotionalBookKey,
  getDevotionalFootnoteSettings,
  saveDevotionalFootnoteSettings,
  renderDevotionalDeliveryPreview,
  listDevotionalBooks,
  getDevotionalBook,
  setActiveDevotionalBook,
  deleteDevotionalBook,
  saveDevotionalBook,
  saveDevotionalCalendar,
  transformDevotionalCalendar,
  getBibleReadingPlan,
  getSaintCalendar,
  getDevotionalCalendarByBook,
  saveBibleReadingPlans,
  saveSaintCalendar,
  updateUserReadingStatus,
  getUserReadingStatus,
  cleanupOldReadingStatus,
};
