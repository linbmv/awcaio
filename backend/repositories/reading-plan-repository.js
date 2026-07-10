// 读经计划与灵修书籍仓库：读经计划、圣徒日历、灵修书籍管理、用户读经状态
import {
  fs, path, fsSync,
  writeJSON,
  DATA_DIR,
  DEVOTIONAL_BOOKS_RUNTIME_FILE,
  DEVOTIONAL_BOOKS_STATIC_FILE,
  WEEKDAY_NAMES_ZH,
  extractArrayData,
  buildDateFormats,
} from './_shared.js';
import { updateJSON } from '../data-store.js';

const __filename = import.meta.url;
const __dirname = path.dirname(new URL(__filename).pathname).replace(/^\/([A-Z]:)/i, '$1');

// --- 灵修书籍规范化 ---

// --- 灵修书籍规范化 ---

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
    const nKey = normalizeDevotionalBookKey(bookKey);
    const nBook = normalizeDevotionalBookRecord(nKey, bookInfo, `${nKey}-calendar.json`);
    if (!nKey || !nBook) continue;
    merged[nKey] = nBook;
  }

  for (const [bookKey, bookInfo] of Object.entries(runtimeBooks)) {
    const nKey = normalizeDevotionalBookKey(bookKey);
    const nBook = normalizeDevotionalBookRecord(nKey, bookInfo, `${nKey}-calendar.json`);
    if (!nKey || !nBook) continue;
    merged[nKey] = nBook;
  }

  return merged;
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

function normalizeDevotionalCalendarItem(item, { defaultYear = new Date().getFullYear() } = {}) {
  if (!item || typeof item !== 'object') return null;

  const rawDate = item.date || item.id || item.day || item.dayKey;
  const normalizedDate = normalizeCalendarDate(rawDate, defaultYear);
  const content = String(item.content || item.text || '').trim();

  if (!normalizedDate || !content) return null;

  const [yearText, monthText, dayText] = normalizedDate.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const weekday = String(item.weekday || '').trim() || WEEKDAY_NAMES_ZH[new Date(year, month - 1, day).getDay()];
  const nowIso = new Date().toISOString();

  const normalized = {
    id: normalizedDate,
    date: normalizedDate,
    year, month, day, weekday, content,
    created_at: item.created_at || nowIso,
    updated_at: nowIso,
  };

  for (const field of ['verse', 'quote', 'explanation', 'source', 'bookKey', 'bookName', 'author', 'honorific']) {
    const value = String(item[field] || '').trim();
    if (value) normalized[field] = value;
  }

  return normalized;
}

function normalizeDevotionalCalendarItems(items = [], options = {}) {
  if (!Array.isArray(items)) return [];

  const dedupe = new Map();
  for (const item of items) {
    const normalized = normalizeDevotionalCalendarItem(item, options);
    if (!normalized) continue;
    dedupe.set(normalized.id, normalized);
  }

  return Array.from(dedupe.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function resolveActiveDevotionalBookKey() {
  return normalizeDevotionalBookKey(process.env.DEVOTIONAL_BOOK || 'kuangye') || 'kuangye';
}

async function readCalendarPayload(filePath) {
  if (!fsSync.existsSync(filePath)) {
    return { data: [], meta: {} };
  }
  const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
  if (Array.isArray(raw)) {
    return { data: raw, meta: {} };
  }
  return raw && typeof raw === 'object'
    ? { ...raw, data: extractArrayData(raw), meta: raw.meta || {} }
    : { data: [], meta: {} };
}

function toAuthoritySaintCalendarEntry(item, bookInfo = {}, bookKey = '') {
  const normalized = normalizeDevotionalCalendarItem(item);
  if (!normalized) return null;
  return {
    ...normalized,
    bookKey: String(item?.bookKey || bookKey || '').trim(),
    bookName: String(item?.bookName || bookInfo?.name || normalized.source || '').trim(),
    author: String(item?.author || bookInfo?.author || '').trim(),
    honorific: String(item?.honorific || bookInfo?.honorific || '').trim(),
  };
}

async function writeSaintCalendarAuthorityEntries(entries = [], metadata = {}) {
  const filePath = path.join(DATA_DIR, 'saint-calendar.json');
  const currentVersion = Number(metadata.currentVersion || 0) || 0;
  const payload = {
    data: entries.sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''))),
    total_count: entries.length,
    meta: {
      version: currentVersion + 1,
      updated_at: new Date().toISOString(),
      source: metadata.source || 'saint-calendar-authority',
      bookKey: metadata.bookKey || null,
    }
  };
  await writeJSON(filePath, payload);
  return { added: entries.length, updated: 0, total: entries.length };
}

async function upsertSaintCalendarAuthorityEntry(entry, metadata = {}) {
  if (!entry || typeof entry !== 'object') return null;

  const filePath = path.join(DATA_DIR, 'saint-calendar.json');
  const payload = fsSync.existsSync(filePath)
    ? await readCalendarPayload(filePath)
    : { data: [], meta: {} };

  const list = Array.isArray(payload.data) ? [...payload.data] : [];
  const nextEntry = { ...entry };
  const nextId = String(nextEntry.id || nextEntry.date || '').trim();
  if (!nextId) return null;
  nextEntry.id = nextId;
  nextEntry.date = String(nextEntry.date || nextId).trim();

  const index = list.findIndex(item => String(item?.id || item?.date || '').trim() === nextId);
  if (index >= 0) {
    list[index] = { ...list[index], ...nextEntry, updated_at: new Date().toISOString() };
  } else {
    list.push(nextEntry);
  }

  await writeSaintCalendarAuthorityEntries(list, {
    currentVersion: Number(payload?.meta?.version || 0) || 0,
    source: metadata.source || 'saint-calendar-authority-heal',
    bookKey: metadata.bookKey || payload?.meta?.bookKey || null,
  });

  return nextEntry;
}

async function readSaintCalendarAuthorityEntry(dateText, bookKey = '') {
  const authorityFilePath = path.join(DATA_DIR, 'saint-calendar.json');
  if (!fsSync.existsSync(authorityFilePath)) {
    return null;
  }

  const payload = await readCalendarPayload(authorityFilePath);
  const list = payload.data || [];
  const dateFormats = buildDateFormats(dateText);
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);

  return list.find(item => {
    const itemDate = String(item?.id || item?.date || '').trim();
    const itemBookKey = normalizeDevotionalBookKey(item?.bookKey || '');
    // 兼容旧 authority 数据：当权威源未写入 bookKey 时，仍以 saint-calendar 为唯一来源
    if (normalizedBookKey && itemBookKey && itemBookKey !== normalizedBookKey) return false;
    return dateFormats.includes(itemDate);
  }) || null;
}

async function readCalendarItemsByBook(dateText, bookKey, booksMap = {}) {
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  if (!normalizedBookKey) return null;
  const selectedBook = booksMap[normalizedBookKey] || null;
  if (!selectedBook?.file) return null;

  const dateFormats = buildDateFormats(dateText);
  const dataPaths = [
    path.join(DATA_DIR, selectedBook.file),
    path.join(__dirname, '../../static-data', selectedBook.file),
  ];

  for (const dataPath of dataPaths) {
    try {
      if (!fsSync.existsSync(dataPath)) continue;
      const raw = JSON.parse(await fs.readFile(dataPath, 'utf-8'));
      const list = extractArrayData(raw);
      for (const dateFormat of dateFormats) {
        const matched = list.find(item => item.id === dateFormat || item.date === dateFormat);
        if (matched) return matched;
      }
    } catch (error) {
      console.warn(`读取书籍日历失败(${dataPath}):`, error.message);
    }
  }

  return null;
}

async function rebuildSaintCalendarAuthorityFromBook(booksMap = {}, bookKey = resolveActiveDevotionalBookKey()) {
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  const selectedBook = booksMap[normalizedBookKey] || null;
  if (!selectedBook?.file) {
    return { data: [], total_count: 0, meta: { version: 1, updated_at: new Date().toISOString(), source: 'saint-calendar-authority-rebuild', bookKey: normalizedBookKey || null } };
  }

  const dataPaths = [
    path.join(DATA_DIR, selectedBook.file),
    path.join(__dirname, '../../static-data', selectedBook.file),
  ];

  for (const dataPath of dataPaths) {
    try {
      if (!fsSync.existsSync(dataPath)) continue;
      const raw = JSON.parse(await fs.readFile(dataPath, 'utf-8'));
      const list = extractArrayData(raw);
      const entries = list
        .map(item => toAuthoritySaintCalendarEntry(item, selectedBook, normalizedBookKey))
        .filter(Boolean);
      await writeSaintCalendarAuthorityEntries(entries, {
        source: 'saint-calendar-authority-rebuild',
        bookKey: normalizedBookKey,
        currentVersion: 0,
      });
      return { data: entries, total_count: entries.length };
    } catch (error) {
      console.warn(`重建 saint-calendar 权威源失败(${dataPath}):`, error.message);
    }
  }

  return { data: [], total_count: 0, meta: { version: 1, updated_at: new Date().toISOString(), source: 'saint-calendar-authority-rebuild', bookKey: normalizedBookKey || null } };
}

async function ensureSaintCalendarAuthorityFresh(booksMap = {}, bookKey = resolveActiveDevotionalBookKey()) {
  const authorityFilePath = path.join(DATA_DIR, 'saint-calendar.json');
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  if (!fsSync.existsSync(authorityFilePath)) {
    await rebuildSaintCalendarAuthorityFromBook(booksMap, normalizedBookKey);
    return;
  }

  try {
    const payload = await readCalendarPayload(authorityFilePath);
    const list = payload.data || [];
    // 已存在权威源时，优先信任其内容；仅在文件为空时才尝试重建
    if (list.length === 0) {
      return;
    }
  } catch (error) {
    console.warn(`读取 saint-calendar 权威源失败: ${error.message}`);
    await rebuildSaintCalendarAuthorityFromBook(booksMap, normalizedBookKey);
  }
}

// --- 灵修脚注 ---

const DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE = '以上内容选自{作者}{弟兄/姐妹}的{书名}，由泛亚基督徒聚会中文读经组按日转载';

function resolveDevotionalFootnoteTemplate(bookInfo = {}) {
  const suffix = String(bookInfo?.suffix || '').trim();
  if (!suffix) return DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE;

  const hasTemplatePlaceholder = suffix.includes('{作者}') || suffix.includes('{弟兄/姐妹}') || suffix.includes('{书名}');
  return hasTemplatePlaceholder ? suffix : DEFAULT_DEVOTIONAL_FOOTNOTE_TEMPLATE;
}

function resolveDevotionalHonorific(meta = {}) {
  const explicitHonorific = String(meta?.honorific || '').trim();
  if (explicitHonorific.includes('姐妹')) return '姐妹';
  if (explicitHonorific.includes('弟兄')) return '弟兄';

  const suffix = String(meta?.suffix || '');
  if (suffix.includes('姐妹')) return '姐妹';
  if (suffix.includes('弟兄')) return '弟兄';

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

  if (!normalizedContent || !normalizedFootnote) return normalizedContent || '';
  if (normalizedContent.includes(normalizedFootnote)) return normalizedContent;

  const paragraphs = normalizedContent.split(/\n{2,}/);
  const lastParagraph = String(paragraphs[paragraphs.length - 1] || '').trim();

  if (isLikelyDevotionalFootnote(lastParagraph)) {
    paragraphs[paragraphs.length - 1] = normalizedFootnote;
    return paragraphs.filter(Boolean).join('\n\n');
  }

  return `${normalizedContent}\n\n${normalizedFootnote}`;
}

function buildSaintCalendarContentForSend(calendarEntry, bookInfo = {}) {
  if (!calendarEntry || typeof calendarEntry !== 'object') return calendarEntry;

  const content = String(calendarEntry.content || '').trim();
  if (!content) return calendarEntry;

  const template = resolveDevotionalFootnoteTemplate(bookInfo);
  const footnote = renderDevotionalFootnote(template, {
    author: String(calendarEntry?.author || bookInfo?.author || '').trim(),
    bookName: String(calendarEntry?.bookName || calendarEntry?.source || bookInfo?.name || '').trim(),
    honorific: String(calendarEntry?.honorific || bookInfo?.honorific || '').trim(),
    suffix: String(bookInfo?.suffix || '').trim(),
  });

  const nextContent = appendDevotionalFootnote(content, footnote);
  if (!nextContent || nextContent === content) return calendarEntry;

  return { ...calendarEntry, content: nextContent };
}

// --- db 方法实现 ---

async function listDevotionalBooks() {
  return await loadDevotionalBooksMap();
}

async function getDevotionalBook(bookKey) {
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  if (!normalizedBookKey) return null;
  const booksMap = await loadDevotionalBooksMap();
  const bookInfo = booksMap[normalizedBookKey];
  if (!bookInfo) return null;
  return { key: normalizedBookKey, ...bookInfo };
}

async function deleteDevotionalBook(bookKey) {
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  if (!normalizedBookKey) {
    throw new Error('bookKey 无效');
  }

  const runtimeBooks = await readDevotionalBooksSource(DEVOTIONAL_BOOKS_RUNTIME_FILE);
  if (!(normalizedBookKey in runtimeBooks)) {
    return { deleted: false, reason: 'not_found_in_runtime' };
  }
  delete runtimeBooks[normalizedBookKey];
  await writeJSON(DEVOTIONAL_BOOKS_RUNTIME_FILE, runtimeBooks);
  return { deleted: true, bookKey: normalizedBookKey };
}

async function saveDevotionalBook(bookKey, bookInfo = {}) {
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
}

async function saveDevotionalCalendar(bookKey, items = [], options = {}) {
  const normalizedBookKey = normalizeDevotionalBookKey(bookKey);
  if (!normalizedBookKey) {
    throw new Error('bookKey 无效');
  }

  const booksMap = await loadDevotionalBooksMap();
  const existingBook = booksMap[normalizedBookKey] || {};
  const normalizedBook = normalizeDevotionalBookRecord(
    normalizedBookKey,
    { ...existingBook, ...options },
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
    if (has && !overwrite) continue;
    if (has) { updated++; } else { added++; }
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

  const authorityEntries = normalizedItems
    .map(item => toAuthoritySaintCalendarEntry(item, normalizedBook, normalizedBookKey))
    .filter(Boolean);
  const authorityResult = await writeSaintCalendarAuthorityEntries(authorityEntries, {
    source: `saint-calendar-authority:${normalizedBookKey}`,
    bookKey: normalizedBookKey,
  });

  await saveDevotionalBook(normalizedBookKey, normalizedBook);

  return {
    bookKey: normalizedBookKey,
    file: 'saint-calendar.json',
    added: authorityResult.added,
    updated: authorityResult.updated,
    total: authorityResult.total,
    parsed: normalizedItems.length,
  };
}

async function getBibleReadingPlan(date) {
  const runtimeDataPath = path.join(DATA_DIR, 'reading-plans.json');
  const staticDataPath = path.join(__dirname, '../../static-data/reading-plans.json');
  const pathsToTry = [runtimeDataPath, staticDataPath];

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
          if (localPlan) return localPlan;
        }
      }
    } catch (error) {
      console.warn(`读取 ${dataPath} 失败:`, error.message);
    }
  }

  console.error(`⚠️ 没有找到 ${date} 的读经计划（已检查 static-data 和 data 目录）`);
  return null;
}

async function getSaintCalendar(date, options = {}) {
  const dateText = String(date || '').trim();
  if (!dateText) return null;

  const booksMap = await loadDevotionalBooksMap();
  const activeBookKey = normalizeDevotionalBookKey(options.bookKey || resolveActiveDevotionalBookKey()) || resolveActiveDevotionalBookKey();
  await ensureSaintCalendarAuthorityFresh(booksMap, activeBookKey);

  let authorityEntry = await readSaintCalendarAuthorityEntry(dateText, options.bookKey || '');

  // 权威源文件存在但缺当天条目时，自动从当前启用书籍源补齐并回写，避免发送时失败
  if (!authorityEntry) {
    const sourceItem = await readCalendarItemsByBook(dateText, activeBookKey, booksMap);
    if (sourceItem) {
      const healedEntry = toAuthoritySaintCalendarEntry(sourceItem, booksMap[activeBookKey] || booksMap.shengtulili || {}, activeBookKey)
      if (healedEntry) {
        await upsertSaintCalendarAuthorityEntry(healedEntry, {
          source: 'saint-calendar-authority-heal',
          bookKey: activeBookKey,
        })
        authorityEntry = await readSaintCalendarAuthorityEntry(dateText, options.bookKey || '')
      }
    }
  }

  if (!authorityEntry) {
    await rebuildSaintCalendarAuthorityFromBook(booksMap, activeBookKey)
    authorityEntry = await readSaintCalendarAuthorityEntry(dateText, options.bookKey || '')
  }

  if (!authorityEntry) {
    return null;
  }

  if (options?.forSend === true) {
    return buildSaintCalendarContentForSend(authorityEntry, booksMap[activeBookKey] || booksMap.shengtulili || {});
  }

  return authorityEntry;
}

async function getDevotionalCalendarByBook(date, bookKey) {
  const dateText = String(date || '').trim();
  if (!dateText) return null;
  const booksMap = await loadDevotionalBooksMap();
  return await readCalendarItemsByBook(dateText, bookKey, booksMap);
}

async function saveSaintCalendar(items = []) {
  const booksMap = await loadDevotionalBooksMap();
  const activeBookKey = resolveActiveDevotionalBookKey();
  await ensureSaintCalendarAuthorityFresh(booksMap, activeBookKey);
  const authorityEntries = normalizeDevotionalCalendarItems(items)
    .map(item => toAuthoritySaintCalendarEntry(item, booksMap[activeBookKey] || booksMap.shengtulili || {}, activeBookKey))
    .filter(Boolean);
  const result = await writeSaintCalendarAuthorityEntries(authorityEntries, {
    source: 'saint-calendar-import',
    bookKey: activeBookKey,
  });
  return {
    bookKey: activeBookKey,
    file: 'saint-calendar.json',
    added: result.added,
    updated: result.updated,
    total: result.total,
    parsed: authorityEntries.length,
  };
}

async function saveBibleReadingPlans(plans = []) {
  try {
    const filePath = path.join(DATA_DIR, 'reading-plans.json');
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    let added = 0;
    let total = 0;
    // 使用 updateJSON 将读取与写入合并进串行队列，避免并发导入互相覆盖
    await updateJSON(filePath, (raw) => {
      const existing = Array.isArray(raw) ? { data: raw } : (raw || { data: [] });
      if (!Array.isArray(existing.data)) existing.data = [];

      const idSet = new Set(existing.data.map(x => x.id || x.date));
      const toAdd = plans.filter(p => !idSet.has(p.id || p.date));
      added = toAdd.length;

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
      }
      total = existing.data.length;
      return existing;
    }, { defaultValue: { data: [] } });

    return { added, total };
  } catch (error) {
    console.error('保存读经计划失败:', error);
    throw error;
  }
}
// --- 用户读经状态（文件级 KV 存储）---

async function updateUserReadingStatus(userId, date, status) {
  try {
    const safeDate = String(date).replace(/[:/\\*?"<>|]/g, '_');
    const key = `reading-status_${userId}_${safeDate}`;
    const filePath = path.join(DATA_DIR, `${key}.json`);
    await writeJSON(filePath, status);
    return status;
  } catch (error) {
    console.error('更新用户读经状态失败:', error);
    return null;
  }
}

async function getUserReadingStatus(userId, date) {
  try {
    const safeDate = String(date).replace(/[:/\\*?"<>|]/g, '_');
    const key = `reading-status_${userId}_${safeDate}`;
    const filePath = path.join(DATA_DIR, `${key}.json`);
    try {
      const content = await fs.readFile(filePath, 'utf8');
      return content ? JSON.parse(content) : null;
    } catch (fileError) {
      return null;
    }
  } catch (error) {
    console.error('获取用户读经状态失败:', error);
    return null;
  }
}

async function cleanupOldReadingStatus() {
  try {
    const { resolveRecentBusinessDateRange } = await import('./checkin-repository.js');
    const { shiftOperationalDate: shift } = await import('../domain/checkin/recompute-service.js');
    const files = await fs.readdir(DATA_DIR);
    const statusFiles = files.filter(f => f.startsWith('reading-status_'));

    if (statusFiles.length === 0) return;

    const { businessDate } = await resolveRecentBusinessDateRange(2);
    const retainedDates = new Set([
      shift(businessDate, -1),
      businessDate,
    ]);

    let deletedCount = 0;
    for (const file of statusFiles) {
      // userId 兼容纯数字旧 ID 与 ct_user_<uuid> 新 ID，写法与 backup-protection.js 的白名单正则一致
      const match = file.match(/reading-status_[^/\\]+_(\d{4}-\d{2}-\d{2})\.json$/);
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

export {
  listDevotionalBooks,
  getDevotionalBook,
  deleteDevotionalBook,
  saveDevotionalBook,
  saveDevotionalCalendar,
  getBibleReadingPlan,
  getSaintCalendar,
  saveBibleReadingPlans,
  saveSaintCalendar,
  updateUserReadingStatus,
  getUserReadingStatus,
  cleanupOldReadingStatus,
};
