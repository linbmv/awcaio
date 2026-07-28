import express, { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';
import {
    addDaysToISODate,
    DEFAULT_DAILY_CONTENT_TIMEZONE,
    getDateInTimezone,
    hasUsableContent,
    isValidISODate,
} from '../daily-content-warmup.js';

const CONTENT_IMPORT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const CONTENT_IMPORT_AUTHENTICATED = Symbol('contentImportAuthenticated');
const DAILY_CONTENT_TYPES = new Set(['reading', 'calendar']);
const WHATSAPP_GROUP_JID_PATTERN = /^[^@\s]+@g\.us$/;
const READING_STATUS_CLIENT_ERROR_CODES = new Set([
    'INVALID_READING_STATUS_USER_ID',
    'INVALID_READING_STATUS_DATE',
    'INVALID_READING_STATUS_PAYLOAD',
]);
const READING_STATUS_SERVER_ERROR_MESSAGES = Object.freeze({
    READING_STATUS_SOURCE_INVALID: '读经状态数据源无效',
    READING_STATUS_SOURCE_UNSAFE: '读经状态数据源不安全',
    READING_STATUS_PATH_ESCAPE: '读经状态存储路径无效',
});
const MAX_DEVOTIONAL_BOOK_KEY_LENGTH = 64;
const MAX_DEVOTIONAL_FILE_LENGTH = 128;
const DEVOTIONAL_FILE_PATTERN = /^[a-z0-9][a-z0-9_-]*-calendar\.json$/;
const RESERVED_DEVOTIONAL_FILES = new Set([
    'reading-plans.json',
    'saint-calendar.json',
    'devotional-books.json',
    'devotional-settings.json',
]);
const CONTENT_IMPORT_API_PATHS = Object.freeze([
    '/api/admin/content',
    '/api/admin/devotional-books/import',
    '/api/admin/devotional-books/:bookKey/content',
]);
const DEVOTIONAL_IMPORT_OPTION_FIELDS = Object.freeze([
    'defaultYear',
    'name',
    'author',
    'emoji',
    'citationTitle',
    'honorific',
    'suffix',
    'file',
    'note',
    'deliveryLanguage',
]);
const DEVOTIONAL_IMPORT_ERROR_STATUS = Object.freeze({
    INVALID_BOOK_KEY: 400,
    INVALID_DEVOTIONAL_BOOK: 400,
    INVALID_DEVOTIONAL_FILE: 400,
    INVALID_DEFAULT_YEAR: 400,
    INVALID_OVERWRITE: 400,
    INVALID_DEVOTIONAL_TRANSFORM: 400,
    INVALID_DEVOTIONAL_FOOTNOTE: 400,
    EMPTY_CALENDAR_IMPORT: 400,
    EMPTY_SAINT_CALENDAR: 400,
    INVALID_BIBLE_READING_PLANS: 400,
    EMPTY_BIBLE_READING_PLANS: 400,
    INVALID_BIBLE_READING_PLAN_ITEM: 400,
    DUPLICATE_BIBLE_READING_PLAN_IDENTITY: 400,
    DEVOTIONAL_FILE_RESERVED: 409,
    DEVOTIONAL_FILE_CONFLICT: 409,
    DEVOTIONAL_BOOK_NOT_READY: 409,
    DEVOTIONAL_BOOK_NOT_FOUND: 404,
    DEVOTIONAL_TRANSFORM_SOURCE_CHANGED: 409,
    ACTIVE_DEVOTIONAL_BOOK_MISSING: 500,
    ACTIVE_DEVOTIONAL_BOOK_INVALID: 500,
    ACTIVE_DEVOTIONAL_BOOK_DELETE_FORBIDDEN: 409,
    DEVOTIONAL_BOOKS_SOURCE_INVALID: 500,
    DEVOTIONAL_SETTINGS_SOURCE_INVALID: 500,
    DEVOTIONAL_CALENDAR_SOURCE_INVALID: 500,
    DEVOTIONAL_SOURCE_READ_FAILED: 500,
    DEVOTIONAL_BOOKS_RESPONSE_INVALID: 500,
    SAINT_CALENDAR_AUTHORITY_EMPTY: 500,
    BIBLE_READING_PLAN_SOURCE_INVALID: 500,
    BIBLE_READING_PLAN_SOURCE_READ_FAILED: 500,
});
const DEVOTIONAL_IMPORT_SERVER_ERROR_MESSAGES = Object.freeze({
    DEVOTIONAL_BOOKS_SOURCE_INVALID: '属灵书籍配置源无效',
    DEVOTIONAL_SETTINGS_SOURCE_INVALID: '属灵书籍当前设置无效',
    DEVOTIONAL_CALENDAR_SOURCE_INVALID: '属灵日历数据源无效',
    DEVOTIONAL_SOURCE_READ_FAILED: '属灵书籍数据源读取失败',
    DEVOTIONAL_BOOKS_RESPONSE_INVALID: '属灵书籍列表响应无效',
    SAINT_CALENDAR_AUTHORITY_EMPTY: '圣徒日历权威源没有可用内容',
    BIBLE_READING_PLAN_SOURCE_INVALID: '读经计划数据源无效',
    BIBLE_READING_PLAN_SOURCE_READ_FAILED: '读经计划数据源读取失败',
    ACTIVE_DEVOTIONAL_BOOK_MISSING: '当前启用属灵书籍配置缺失',
    ACTIVE_DEVOTIONAL_BOOK_INVALID: '当前启用属灵书籍配置无效',
});

function isRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function sendDailyContentError(res, status, code, error, details = {}) {
    return res.status(status).json({
        success: false,
        code,
        error,
        ...details,
    });
}

function sendReadingStatusError(res, error) {
    const code = typeof error?.code === 'string' ? error.code : '';
    if (error?.statusCode === 400 && READING_STATUS_CLIENT_ERROR_CODES.has(code)) {
        return res.status(400).json({
            success: false,
            code,
            error: String(error.message || '读经状态请求无效'),
        });
    }

    const publicMessage = READING_STATUS_SERVER_ERROR_MESSAGES[code] || '读经状态操作失败';
    return res.status(500).json({
        success: false,
        code: READING_STATUS_SERVER_ERROR_MESSAGES[code]
            ? code
            : 'READING_STATUS_OPERATION_FAILED',
        error: publicMessage,
    });
}

function normalizeDailyContentGroups(values = []) {
    const seen = new Set();
    const groups = [];
    for (const value of values) {
        if (typeof value !== 'string') continue;
        const groupId = value.trim();
        if (!WHATSAPP_GROUP_JID_PATTERN.test(groupId) || seen.has(groupId)) continue;
        seen.add(groupId);
        groups.push(groupId);
    }
    return groups;
}

function renderDailyContentYear(content, date) {
    const year = String(date).slice(0, 4);
    return String(content || '')
        .replace(/\$\{YEAR\}/g, year)
        .replace(/\{YEAR\}/g, year)
        .replace(/\{year\}/g, year)
        .replace(/\{Year\}/g, year);
}

function isBodyTooLargeError(error) {
    return error?.type === 'entity.too.large'
        || error?.status === 413
        || error?.statusCode === 413;
}

function markContentImportAuthenticated(req, _res, next) {
    req[CONTENT_IMPORT_AUTHENTICATED] = true;
    next();
}

function requireContentImportAdminAuth(req, res, next) {
    if (
        req[CONTENT_IMPORT_AUTHENTICATED] === true
        && req.admin?.authenticated === true
        && req.admin?.role === 'admin'
    ) {
        return next();
    }
    return requireAdminAuth(req, res, next);
}

/**
 * 仅为管理员内容导入入口扩大 JSON 请求体额度。认证中间件必须排在解析器前，
 * 从而让未认证的大请求在读取请求体前直接失败；普通 API 继续使用 Express 默认额度。
 */
export function installContentImportBodyParser(app) {
    if (!app || typeof app.post !== 'function') {
        throw new TypeError('installContentImportBodyParser 需要 Express app');
    }

    const jsonParser = express.json({
        encoding: 'utf-8',
        limit: CONTENT_IMPORT_BODY_LIMIT_BYTES,
    });

    for (const routePath of CONTENT_IMPORT_API_PATHS) {
        app.post(
            routePath,
            requireAdminAuth,
            markContentImportAuthenticated,
            jsonParser,
            (error, _req, res, next) => {
                if (!isBodyTooLargeError(error)) {
                    return next(error);
                }
                return res.status(413).json({
                    success: false,
                    code: 'CONTENT_IMPORT_BODY_TOO_LARGE',
                    error: '导入请求体超过 2MB 限制',
                });
            },
        );
    }

    return app;
}

function normalizeBookKey(bookKey = '') {
    const normalized = String(bookKey || '')
        .trim()
        .toLowerCase();
    return normalized.length <= MAX_DEVOTIONAL_BOOK_KEY_LENGTH
        && /^[a-z0-9][a-z0-9_-]*$/.test(normalized)
        ? normalized
        : '';
}

function normalizeDevotionalFileName(fileName) {
    if (typeof fileName !== 'string') {
        return '';
    }
    const normalized = fileName.trim();
    return normalized.length <= MAX_DEVOTIONAL_FILE_LENGTH
        && DEVOTIONAL_FILE_PATTERN.test(normalized)
        ? normalized
        : '';
}

function normalizeDevotionalBooksList(rawBooks) {
    let entries;
    if (rawBooks instanceof Map) {
        entries = Array.from(rawBooks.entries());
    } else if (Array.isArray(rawBooks)) {
        entries = rawBooks.map(book => [book?.key ?? book?.bookKey, book]);
    } else if (isRecord(rawBooks)) {
        entries = Object.entries(rawBooks);
    } else {
        throw createDevotionalImportError('DEVOTIONAL_BOOKS_RESPONSE_INVALID', '属灵书籍列表格式无效');
    }

    const normalizedBooks = [];
    const seenBookKeys = new Set();
    const seenFiles = new Set();
    for (const [rawKey, rawBook] of entries) {
        if (!isRecord(rawBook)) {
            throw createDevotionalImportError('DEVOTIONAL_BOOKS_RESPONSE_INVALID', '属灵书籍配置项格式无效');
        }
        const sourceKey = normalizeBookKey(rawKey);
        const embeddedRawKey = rawBook.key ?? rawBook.bookKey;
        const embeddedKey = embeddedRawKey == null ? '' : normalizeBookKey(embeddedRawKey);
        if (embeddedRawKey != null && (!embeddedKey || (sourceKey && embeddedKey !== sourceKey))) {
            throw createDevotionalImportError('DEVOTIONAL_BOOKS_RESPONSE_INVALID', '属灵书籍配置 key 与列表 key 不一致');
        }
        const key = sourceKey || embeddedKey;
        if (!key) {
            throw createDevotionalImportError('DEVOTIONAL_BOOKS_RESPONSE_INVALID', '属灵书籍配置包含无效 bookKey');
        }
        if (seenBookKeys.has(key)) {
            throw createDevotionalImportError('DEVOTIONAL_BOOKS_RESPONSE_INVALID', `属灵书籍列表包含重复 bookKey: ${key}`);
        }
        seenBookKeys.add(key);
        const file = normalizeDevotionalFileName(rawBook.file);
        if (!file || RESERVED_DEVOTIONAL_FILES.has(file) || seenFiles.has(file)) {
            throw createDevotionalImportError('DEVOTIONAL_BOOKS_RESPONSE_INVALID', `属灵书籍 ${key} 的 file 无效`);
        }
        seenFiles.add(file);
        normalizedBooks.push({ ...rawBook, key, file });
    }

    return normalizedBooks.sort((left, right) => left.key.localeCompare(right.key));
}

function buildDevotionalImportOptions(body) {
    const hasOverwrite = Object.prototype.hasOwnProperty.call(body, 'overwrite');
    if (hasOverwrite && typeof body.overwrite !== 'boolean') {
        throw createDevotionalImportError('INVALID_OVERWRITE', 'overwrite 必须是布尔值');
    }

    const options = { overwrite: body?.overwrite === true };
    for (const field of DEVOTIONAL_IMPORT_OPTION_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(body, field) && body[field] !== undefined) {
            options[field] = body[field];
        }
    }

    if (Object.prototype.hasOwnProperty.call(options, 'defaultYear')) {
        if (
            !Number.isInteger(options.defaultYear)
            || options.defaultYear < 1900
            || options.defaultYear > 2999
        ) {
            throw createDevotionalImportError('INVALID_DEFAULT_YEAR', 'defaultYear 必须是 1900-2999 的整数');
        }
    }

    if (Object.prototype.hasOwnProperty.call(options, 'file')) {
        const normalizedFile = normalizeDevotionalFileName(options.file);
        if (!normalizedFile) {
            throw createDevotionalImportError(
                'INVALID_DEVOTIONAL_FILE',
                'file 必须是不超过 128 字符的 *-calendar.json 文件名',
            );
        }
        if (RESERVED_DEVOTIONAL_FILES.has(normalizedFile)) {
            throw createDevotionalImportError(
                'DEVOTIONAL_FILE_RESERVED',
                `file 是系统保留文件: ${normalizedFile}`,
            );
        }
        options.file = normalizedFile;
    }
    return options;
}

function requireNonNegativeInteger(result, field) {
    const value = result[field];
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new TypeError(`属灵日历仓储返回的 ${field} 无效`);
    }
    return value;
}

function buildDevotionalImportSuccess(bookKey, importStats, result) {
    if (!isRecord(result)) {
        throw new TypeError('属灵日历仓储返回结果无效');
    }

    const resultBookKey = normalizeBookKey(result.bookKey);
    if (!resultBookKey || resultBookKey !== bookKey || result.bookKey !== resultBookKey) {
        throw new TypeError('属灵日历仓储返回的 bookKey 无效');
    }
    const resultFile = normalizeDevotionalFileName(result.file);
    if (!resultFile || RESERVED_DEVOTIONAL_FILES.has(resultFile)) {
        throw new TypeError('属灵日历仓储返回的 file 无效');
    }
    if (typeof result.authoritySynced !== 'boolean') {
        throw new TypeError('属灵日历仓储返回的 authoritySynced 无效');
    }
    let authorityTotal;
    if (result.authoritySynced) {
        authorityTotal = requireNonNegativeInteger(result, 'authorityTotal');
    } else if (result.authorityTotal === null) {
        authorityTotal = null;
    } else {
        throw new TypeError('属灵日历仓储未同步权威源时 authorityTotal 必须为 null');
    }

    const parsed = requireNonNegativeInteger(result, 'parsed');
    if (parsed !== importStats.items.length) {
        throw new TypeError('属灵日历仓储返回的 parsed 与输入条目数不一致');
    }
    const added = requireNonNegativeInteger(result, 'added');
    const updated = requireNonNegativeInteger(result, 'updated');
    const skipped = requireNonNegativeInteger(result, 'skipped');
    if (added + updated + skipped !== parsed) {
        throw new TypeError('属灵日历仓储返回的 added/updated/skipped 与 parsed 不一致');
    }
    const total = requireNonNegativeInteger(result, 'total');
    if (total < added + updated) {
        throw new TypeError('属灵日历仓储返回的 total 小于本次变更数');
    }
    if (result.authoritySynced && authorityTotal !== total) {
        throw new TypeError('属灵日历仓储返回的 authorityTotal 与 total 不一致');
    }

    return {
        success: true,
        bookKey: resultBookKey,
        file: resultFile,
        added,
        updated,
        skipped,
        total,
        parsed,
        rejected: importStats.rejected + requireNonNegativeInteger(result, 'rejected'),
        duplicates: importStats.duplicates + requireNonNegativeInteger(result, 'duplicates'),
        authoritySynced: result.authoritySynced,
        authorityTotal,
    };
}

function buildDevotionalErrorResponse(error, options = {}) {
    const fallbackCode = options.fallbackCode || 'CONTENT_IMPORT_FAILED';
    const fallbackMessage = options.fallbackMessage || '导入失败';
    const repositoryCode = typeof error?.code === 'string' ? error.code : '';
    const status = DEVOTIONAL_IMPORT_ERROR_STATUS[repositoryCode] || 500;
    const code = DEVOTIONAL_IMPORT_ERROR_STATUS[repositoryCode]
        ? repositoryCode
        : fallbackCode;
    const repositoryMessage = String(error?.message || '').trim();
    const publicMessage = status >= 500
        ? (DEVOTIONAL_IMPORT_SERVER_ERROR_MESSAGES[code] || fallbackMessage)
        : (repositoryMessage || '导入请求无效');
    const payload = {
        success: false,
        code,
        error: publicMessage,
    };

    if (status < 500 && error?.details !== undefined) {
        payload.details = sanitizeDevotionalErrorDetails(error.details);
    }
    return { status, payload };
}

function sanitizeDevotionalErrorDetails(details) {
    if (Array.isArray(details)) {
        return details.map(sanitizeDevotionalErrorDetails);
    }
    if (!isRecord(details)) return details;

    const sanitized = {};
    for (const [key, value] of Object.entries(details)) {
        const isPathField = /(?:file|path)$/i.test(key);
        const exposesPath = typeof value === 'string' && (value.includes('/') || value.includes('\\'));
        if (isPathField && exposesPath) continue;
        sanitized[key] = isRecord(value) || Array.isArray(value)
            ? sanitizeDevotionalErrorDetails(value)
            : value;
    }
    return sanitized;
}

function sendDevotionalError(res, error, options = {}) {
    const response = buildDevotionalErrorResponse(error, options);
    return res.status(response.status).json(response.payload);
}

function createDevotionalImportError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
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
    if (candidate.getFullYear() !== y || candidate.getMonth() !== m - 1 || candidate.getDate() !== d) {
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

function normalizeRecurringCalendarId(rawId) {
    const value = String(rawId || '').trim();
    const match = value.match(/^(\d{1,2})-(\d{1,2})$/);
    if (!match || !toISODate(2000, match[1], match[2])) {
        return null;
    }
    return `${Number(match[1])}-${Number(match[2])}`;
}

function recurringIdMatchesDate(recurringId, normalizedDate) {
    if (!recurringId || !normalizedDate) {
        return false;
    }
    const [, monthText, dayText] = normalizedDate.split('-');
    return recurringId === `${Number(monthText)}-${Number(dayText)}`;
}

function calendarMonthDayKey(normalizedDate) {
    const [, monthText, dayText] = String(normalizedDate || '').split('-');
    return `${Number(monthText)}-${Number(dayText)}`;
}

function createImportedCalendarMergeIndex() {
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
        const date = item.date;
        const recurringId = normalizeRecurringCalendarId(item.id);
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
        const date = item.date;
        const recurringId = normalizeRecurringCalendarId(item.id);
        const monthDay = calendarMonthDayKey(date);
        const keys = new Set();
        addOwnersTo(keys, dateOwners.get(date));
        addOwnersTo(keys, recurringOwners.get(monthDay));
        if (recurringId) addOwnersTo(keys, exactOwners.get(monthDay));
        return Array.from(keys, key => records.get(key)).filter(Boolean);
    };

    return {
        add,
        remove,
        findConflicts,
        values: () => Array.from(records.values(), record => record.item),
    };
}

function extractDateFromText(text, defaultYear = new Date().getFullYear()) {
    const value = String(text || '').trim();
    if (!value) {
        return null;
    }

    const patterns = [
        /(\d{4}-\d{1,2}-\d{1,2})/,
        /(\d{4}\.\d{1,2}\.\d{1,2})/,
        /(\d{1,2}[-\/.]\d{1,2})/,
        /(\d{1,2}月\d{1,2}日?)/,
    ];

    for (const pattern of patterns) {
        const match = value.match(pattern);
        if (!match) continue;
        const normalized = normalizeCalendarDate(match[1], defaultYear);
        if (normalized) {
            return normalized;
        }
    }

    return null;
}

function parseDevotionalTextEntries(rawText = '', defaultYear = new Date().getFullYear()) {
    const text = String(rawText || '').replace(/\r\n?/g, '\n').trim();
    if (!text) {
        return [];
    }

    const lines = text.split('\n');
    const entries = [];
    let currentDate = null;
    let buffer = [];

    const flush = () => {
        const content = buffer.join('\n').trim();
        if (currentDate && content) {
            entries.push({ date: currentDate, content });
        }
        currentDate = null;
        buffer = [];
    };

    for (const line of lines) {
        const lineDate = extractDateFromText(line, defaultYear);
        if (lineDate && (currentDate || buffer.length > 0)) {
            flush();
        }
        if (lineDate && !currentDate) {
            currentDate = lineDate;
        }
        buffer.push(line);
    }
    flush();

    if (entries.length > 0) {
        return entries;
    }

    return text
        .split(/\n\s*\n+/)
        .map(block => {
            const content = block.trim();
            if (!content) return null;
            const date = extractDateFromText(content, defaultYear);
            if (!date) return null;
            return { date, content };
        })
        .filter(Boolean);
}

function normalizeImportedCalendarItems(input, options = {}) {
    const defaultYear = Number(options.defaultYear) || new Date().getFullYear();
    const dedupe = createImportedCalendarMergeIndex();
    let rejected = 0;
    let valid = 0;

    const pushItem = (rawItem) => {
        if (!rawItem || typeof rawItem !== 'object') {
            rejected += 1;
            return;
        }

        const recurringId = normalizeRecurringCalendarId(rawItem.id);
        const date = normalizeCalendarDate(rawItem.date || rawItem.id || rawItem.day || rawItem.dayKey, defaultYear)
            || extractDateFromText(rawItem.title || rawItem.content || rawItem.text, defaultYear);
        const content = String(rawItem.content || rawItem.text || '').trim();
        if (!date || !content) {
            rejected += 1;
            return;
        }

        const [yearText, monthText, dayText] = date.split('-');
        const year = Number(yearText);
        const month = Number(monthText);
        const day = Number(dayText);
        if (recurringId && !recurringIdMatchesDate(recurringId, date)) {
            rejected += 1;
            return;
        }
        const weekday = String(rawItem.weekday || '').trim()
            || ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][new Date(year, month - 1, day).getDay()];

        const normalized = {
            id: recurringId || date,
            date,
            year,
            month,
            day,
            weekday,
            content,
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
            'author',
            'honorific',
        ]) {
            const value = String(rawItem[field] || '').trim();
            if (value) {
                normalized[field] = value;
            }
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
    };

    if (typeof input === 'string') {
        const parsedEntries = parseDevotionalTextEntries(input, defaultYear);
        parsedEntries.forEach(pushItem);
        if (String(input).trim() && parsedEntries.length === 0) {
            rejected += 1;
        }
    } else if (Array.isArray(input)) {
        input.forEach(pushItem);
    } else if (input && typeof input === 'object') {
        if (Array.isArray(input.items)) {
            input.items.forEach(pushItem);
        } else if (Array.isArray(input.data)) {
            input.data.forEach(pushItem);
        } else {
            rejected += 1;
        }
    } else if (input !== undefined && input !== null) {
        rejected += 1;
    }

    const items = dedupe.values().sort((a, b) => (
        a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
    ));
    return {
        items,
        rejected,
        duplicates: valid - items.length,
    };
}

async function handleDevotionalCalendarImport({ db, body, rawBookKey }) {
    try {
        const requestBody = isRecord(body) ? body : {};
        const bookKey = normalizeBookKey(rawBookKey);
        if (!bookKey) {
            throw createDevotionalImportError('INVALID_BOOK_KEY', 'bookKey 无效');
        }

        const source = requestBody.data ?? requestBody.text;
        const options = buildDevotionalImportOptions(requestBody);
        const importStats = normalizeImportedCalendarItems(source, {
            defaultYear: options.defaultYear,
        });
        if (!importStats.items.length) {
            throw createDevotionalImportError('EMPTY_CALENDAR_IMPORT', '未解析出有效日历内容');
        }

        const result = await db.saveDevotionalCalendar(bookKey, importStats.items, options);
        return {
            status: 200,
            payload: buildDevotionalImportSuccess(bookKey, importStats, result),
        };
    } catch (error) {
        return buildDevotionalErrorResponse(error);
    }
}

export function buildContentRouter({
    db,
    ingestManualCheckinEvent,
    timezone = process.env.TIMEZONE || DEFAULT_DAILY_CONTENT_TIMEZONE,
    now = () => new Date(),
}) {
    if (typeof now !== 'function') {
        throw new TypeError('buildContentRouter now 必须是函数');
    }
    const router = Router();

    const currentDailyContentDate = () => getDateInTimezone(timezone, 0, now());

    router.post('/test-cron', requireAdminAuth, async (req, res) => {
        try {
            const { runCronJob } = await import('../../server-cron.js');
            // 默认走幂等闸门（今日已重置则跳过）；仅当显式 force=true 时强制重置。
            const force = req.body?.force === true;
            const result = await runCronJob({ force });
            res.json({ message: 'Cron job executed successfully', forced: force, result });
        } catch {
            res.status(500).json({ error: 'Cron job failed' });
        }
    });

    router.get('/daily-plan', requireAssistantAuth, async (req, res) => {
        try {
            const { date: queryDate, type, bookKey: rawBookKey } = req.query;
            if (queryDate !== undefined && !isValidISODate(queryDate)) {
                return sendDailyContentError(
                    res,
                    400,
                    'INVALID_DAILY_CONTENT_DATE',
                    'date 必须是有效的 YYYY-MM-DD 日期',
                );
            }
            if (type !== undefined && type !== '' && !DAILY_CONTENT_TYPES.has(type)) {
                return sendDailyContentError(
                    res,
                    400,
                    'INVALID_DAILY_CONTENT_TYPE',
                    'type 必须是 reading、calendar 或空值',
                );
            }
            const hasBookKey = rawBookKey !== undefined;
            const bookKey = hasBookKey ? normalizeBookKey(rawBookKey) : '';
            if (hasBookKey && !bookKey) {
                return sendDailyContentError(
                    res,
                    400,
                    'INVALID_BOOK_KEY',
                    'bookKey 无效',
                );
            }
            const date = queryDate ?? currentDailyContentDate();
            let result;
            if (type === 'reading') {
                result = await db.getBibleReadingPlan(date);
            } else if (type === 'calendar') {
                result = bookKey
                    ? await db.getDevotionalCalendarByBook(date, bookKey)
                    : await db.getSaintCalendar(date);
            } else {
                const [readingPlan, saintCalendar] = await Promise.all([
                    db.getBibleReadingPlan(date),
                    bookKey ? db.getDevotionalCalendarByBook(date, bookKey) : db.getSaintCalendar(date)
                ]);
                result = { readingPlan, saintCalendar };
                if (!readingPlan && !saintCalendar) {
                    return res.status(404).json({ error: '未找到指定日期内容' });
                }
            }
            if (!result) return res.status(404).json({ error: '未找到指定日期内容' });
            res.status(200).json(result);
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.get('/admin/devotional-books', requireAdminAuth, async (_req, res) => {
        try {
            const books = await db.listDevotionalBooks();
            const normalizedBooks = normalizeDevotionalBooksList(books);
            const activeBookKey = typeof db.getActiveDevotionalBookKey === 'function'
                ? await db.getActiveDevotionalBookKey()
                : undefined;
            res.status(200).json({
                books: normalizedBooks,
                ...(activeBookKey === undefined ? {} : { activeBookKey }),
            });
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_BOOKS_LIST_FAILED',
                fallbackMessage: '属灵书籍列表读取失败',
            });
        }
    });

    router.get('/admin/devotional-footnote', requireAdminAuth, async (_req, res) => {
        try {
            if (typeof db.getDevotionalFootnoteSettings !== 'function') {
                throw new Error('getDevotionalFootnoteSettings 未配置');
            }
            return res.status(200).json(await db.getDevotionalFootnoteSettings());
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_FOOTNOTE_READ_FAILED',
                fallbackMessage: '圣徒日历脚标设置读取失败',
            });
        }
    });

    router.put('/admin/devotional-footnote', requireAdminAuth, async (req, res) => {
        try {
            if (typeof db.saveDevotionalFootnoteSettings !== 'function') {
                throw new Error('saveDevotionalFootnoteSettings 未配置');
            }
            const saved = await db.saveDevotionalFootnoteSettings(req.body);
            return res.status(200).json(saved);
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_FOOTNOTE_SAVE_FAILED',
                fallbackMessage: '圣徒日历脚标设置保存失败',
            });
        }
    });

    router.put('/admin/devotional-books/active', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.body?.bookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            if (typeof db.setActiveDevotionalBook !== 'function') {
                throw new Error('setActiveDevotionalBook 未配置');
            }
            const result = await db.setActiveDevotionalBook(bookKey);
            return res.status(200).json(result);
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_BOOK_SWITCH_FAILED',
                fallbackMessage: '当前属灵书籍切换失败',
            });
        }
    });

    router.post('/admin/devotional-books/import', requireContentImportAdminAuth, async (req, res) => {
        const result = await handleDevotionalCalendarImport({
            db,
            body: req.body,
            rawBookKey: req.body?.bookKey,
        });
        return res.status(result.status).json(result.payload);
    });

    router.get('/admin/devotional-books/:bookKey', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.params.bookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            const book = await db.getDevotionalBook(bookKey);
            if (!book) {
                return res.status(404).json({ error: '书籍不存在' });
            }
            return res.status(200).json(book);
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_BOOK_READ_FAILED',
                fallbackMessage: '属灵书籍配置读取失败',
            });
        }
    });

    router.post('/admin/devotional-books', requireAdminAuth, async (req, res) => {
        try {
            const { bookKey: rawBookKey, ...bookInfo } = req.body || {};
            const bookKey = normalizeBookKey(rawBookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            const saved = await db.saveDevotionalBook(bookKey, bookInfo);
            return res.status(200).json(saved);
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_BOOK_SAVE_FAILED',
                fallbackMessage: '属灵书籍配置保存失败',
            });
        }
    });

    router.delete('/admin/devotional-books/:bookKey', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.params.bookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            if (typeof db.deleteDevotionalBook !== 'function') {
                throw new Error('deleteDevotionalBook 未配置');
            }
            const result = await db.deleteDevotionalBook(bookKey);
            if (!result?.deleted) {
                return res.status(404).json({
                    success: false,
                    code: 'DEVOTIONAL_BOOK_NOT_FOUND',
                    error: '书籍不存在',
                });
            }
            return res.status(200).json({ success: true, ...result });
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_BOOK_DELETE_FAILED',
                fallbackMessage: '属灵书籍删除失败',
            });
        }
    });

    router.get('/admin/devotional-books/:bookKey/calendar', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.params.bookKey);
            const date = String(req.query.date || '').trim();
            const rawForSend = req.query.forSend;
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            if (!date) {
                return res.status(400).json({ error: '缺少 date 参数' });
            }
            if (rawForSend !== undefined && rawForSend !== 'true' && rawForSend !== 'false') {
                return res.status(400).json({ error: 'forSend 必须是 true 或 false' });
            }
            const result = rawForSend === 'true'
                ? await db.getSaintCalendar(date, { bookKey, forSend: true })
                : await db.getDevotionalCalendarByBook(date, bookKey);
            if (!result) {
                return res.status(404).json({ error: '未找到指定日期内容' });
            }
            return res.status(200).json(result);
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_CALENDAR_READ_FAILED',
                fallbackMessage: '属灵日历读取失败',
            });
        }
    });

    router.post('/admin/devotional-books/:bookKey/content', requireContentImportAdminAuth, async (req, res) => {
        const result = await handleDevotionalCalendarImport({
            db,
            body: req.body,
            rawBookKey: req.params.bookKey,
        });
        return res.status(result.status).json(result.payload);
    });

    router.post('/admin/devotional-books/:bookKey/transform', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.params.bookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            if (typeof db.transformDevotionalCalendar !== 'function') {
                throw new Error('transformDevotionalCalendar 未配置');
            }
            const result = await db.transformDevotionalCalendar(bookKey, req.body);
            return res.status(200).json(result);
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_TRANSFORM_FAILED',
                fallbackMessage: '属灵书籍批量处理失败',
            });
        }
    });

    router.post('/admin/devotional-books/preview', requireAdminAuth, async (req, res) => {
        try {
            if (typeof db.renderDevotionalDeliveryPreview !== 'function') {
                throw new Error('renderDevotionalDeliveryPreview 未配置');
            }
            const result = await db.renderDevotionalDeliveryPreview(req.body);
            return res.status(200).json(result);
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DEVOTIONAL_PREVIEW_FAILED',
                fallbackMessage: '属灵书籍预览渲染失败',
            });
        }
    });

    router.get('/user-reading-status', requireAdminAuth, async (req, res) => {
        try {
            const { date } = req.query;
            const userId = req.headers['user-id'];
            if (!userId || !date) return res.status(400).json({ error: '缺少用户ID或日期参数' });
            const status = await db.getUserReadingStatus(userId, date);
            res.status(200).json(status || { is_read: false });
        } catch (error) {
            return sendReadingStatusError(res, error);
        }
    });

    router.post('/user-reading-status', requireAdminAuth, async (req, res) => {
        try {
            const { date, days = 1 } = req.body;
            const userId = req.headers['user-id'];
            if (!userId || !date) return res.status(400).json({ error: '缺少用户ID或日期参数' });
            // 先由 repository 校验目标 userId/date 与现有文件安全性，避免非法目标进入
            // 用户查询/事件写入，也避免损坏源在写入副作用完成后才暴露。
            await db.getUserReadingStatus(userId, date);
            const user = await db.getUserById(userId);
            if (!user) return res.status(404).json({ error: '用户不存在' });
            const config = await db.getConfig();
            const ingestResult = await ingestManualCheckinEvent({
                db, user, event: { days, date, source: 'manual', timestamp: Date.now() }, config
            });
            const readingStatus = await db.getUserReadingStatus(userId, date);
            const updatedUser = await db.getUserById(userId);
            res.status(200).json({
                ...(readingStatus || { is_read: false }), source: 'manual',
                userState: { id: updatedUser?.id, isRead: updatedUser?.isRead, unreadDays: updatedUser?.unreadDays, frozen: updatedUser?.frozen },
                ingest: ingestResult
            });
        } catch (error) {
            return sendReadingStatusError(res, error);
        }
    });

    router.post('/admin/content', requireContentImportAdminAuth, async (req, res) => {
        try {
            const {
                type,
                data,
                bookKey: rawBookKey,
                name,
                author,
                emoji,
                suffix,
                file,
                note,
            } = req.body || {};

            if (type === 'bible-reading-plans') {
                const result = await db.saveBibleReadingPlans(data);
                return res.status(200).json(result);
            }
            if (type === 'saint-calendar') {
                const result = await db.saveSaintCalendar(data);
                return res.status(200).json(result);
            }
            if (type === 'devotional-book') {
                const bookKey = normalizeBookKey(rawBookKey);
                if (!bookKey) {
                    return res.status(400).json({ error: 'bookKey 无效' });
                }
                const result = await db.saveDevotionalBook(bookKey, {
                    name,
                    author,
                    emoji,
                    suffix,
                    file,
                    note,
                });
                return res.status(200).json(result);
            }
            if (type === 'devotional-calendar' || type === 'devotional-book-import') {
                const result = await handleDevotionalCalendarImport({
                    db,
                    body: req.body,
                    rawBookKey,
                });
                return res.status(result.status).json(result.payload);
            }
            res.status(400).json({ error: '无效的请求' });
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'ADMIN_CONTENT_OPERATION_FAILED',
                fallbackMessage: '管理员内容操作失败',
            });
        }
    });

    router.post('/admin/week-plan', requireAdminAuth, async (req, res) => {
        try {
            const { startDate } = req.body;
            if (!isValidISODate(startDate)) {
                return sendDailyContentError(
                    res,
                    400,
                    'INVALID_WEEK_PLAN_START_DATE',
                    'startDate 必须是有效的 YYYY-MM-DD 日期',
                );
            }
            const plans = [];
            for (let i = 0; i < 7; i++) {
                const date = addDaysToISODate(startDate, i);
                const plan = await db.getBibleReadingPlan(date);
                if (plan) plans.push(plan);
            }
            res.status(200).json({ message: `从 ${startDate} 开始的一周读经计划获取完成`, count: plans.length, plans });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/send-daily-plan', requireAdminAuth, async (req, res) => {
        try {
            const today = currentDailyContentDate();
            const groups = normalizeDailyContentGroups([
                process.env.WHATSAPP_GROUP_1,
                process.env.WHATSAPP_GROUP_2,
                process.env.WHATSAPP_GROUP_3,
            ]);
            if (!groups.length) {
                return sendDailyContentError(
                    res,
                    503,
                    'DAILY_PLAN_GROUPS_UNAVAILABLE',
                    '未配置有效的每日内容发送群组',
                    { date: today },
                );
            }

            const [data, calendar] = await Promise.all([
                db.getBibleReadingPlan(today),
                db.getSaintCalendar(today, { forSend: true })
            ]);
            const missing = [];
            if (!hasUsableContent(data)) missing.push('reading');
            if (!hasUsableContent(calendar)) missing.push('calendar');
            if (missing.length) {
                return sendDailyContentError(
                    res,
                    503,
                    'DAILY_PLAN_CONTENT_NOT_READY',
                    '每日内容尚未就绪',
                    { date: today, missing },
                );
            }

            const { sendReadingPackages } = await import('../../backend/services/whatsapp/messaging.js');
            const planContent = renderDailyContentYear(data.content, today);
            const calendarContent = renderDailyContentYear(calendar.content, today);

            await sendReadingPackages({
                groups,
                planContent,
                calendarContent,
                delayMs: 2000,
            });

            res.json({
                success: true,
                date: today,
                results: groups.map(groupId => ({ groupId, status: 'success' })),
            });
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'DAILY_PLAN_SEND_FAILED',
                fallbackMessage: '每日内容发送失败',
            });
        }
    });

    router.get('/admin/content', requireAdminAuth, async (req, res) => {
        try {
            if (req.query.type === 'bible-reading-plan') {
                if (!isValidISODate(req.query.date)) {
                    return sendDailyContentError(
                        res,
                        400,
                        'INVALID_DAILY_CONTENT_DATE',
                        'date 必须是有效的 YYYY-MM-DD 日期',
                    );
                }
                const plan = await db.getBibleReadingPlan(req.query.date);
                if (!plan) return res.status(404).json({ error: '未找到指定日期内容' });
                return res.status(200).json(plan);
            }
            if (req.query.type === 'saint-calendar') {
                if (!isValidISODate(req.query.date)) {
                    return sendDailyContentError(
                        res,
                        400,
                        'INVALID_DAILY_CONTENT_DATE',
                        'date 必须是有效的 YYYY-MM-DD 日期',
                    );
                }
                const hasBookKey = req.query.bookKey !== undefined;
                const bookKey = hasBookKey ? normalizeBookKey(req.query.bookKey) : '';
                if (hasBookKey && !bookKey) {
                    return sendDailyContentError(res, 400, 'INVALID_BOOK_KEY', 'bookKey 无效');
                }
                const calendar = await db.getSaintCalendar(
                    req.query.date,
                    bookKey ? { bookKey } : undefined,
                );
                if (!calendar) return res.status(404).json({ error: '未找到指定日期内容' });
                return res.status(200).json(calendar);
            }
            if (req.query.type === 'devotional-books') {
                const books = await db.listDevotionalBooks();
                const normalizedBooks = normalizeDevotionalBooksList(books);
                const activeBookKey = typeof db.getActiveDevotionalBookKey === 'function'
                    ? await db.getActiveDevotionalBookKey()
                    : undefined;
                return res.status(200).json({
                    books: normalizedBooks,
                    ...(activeBookKey === undefined ? {} : { activeBookKey }),
                });
            }
            if (req.query.type === 'devotional-book' && req.query.bookKey) {
                const bookKey = normalizeBookKey(req.query.bookKey);
                if (!bookKey) {
                    return res.status(400).json({ error: 'bookKey 无效' });
                }
                const book = await db.getDevotionalBook(bookKey);
                if (!book) {
                    return res.status(404).json({ error: '书籍不存在' });
                }
                return res.status(200).json(book);
            }
            res.status(400).json({ error: '无效的请求' });
        } catch (error) {
            return sendDevotionalError(res, error, {
                fallbackCode: 'ADMIN_CONTENT_READ_FAILED',
                fallbackMessage: '管理员内容读取失败',
            });
        }
    });

    return router;
}
