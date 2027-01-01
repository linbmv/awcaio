// [MUSE-ROLE] BEGIN: 受限操作与保守的统计发送检查；不承诺统计绝对准确。
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import { requireKnownAuth } from '../middleware/auth.js';
import {
  FLEXIBLE_SCHEDULE_ALLOWED_FIELDS, getMuseStatsSendMode, isMuseRoleEnabled,
  getMuseAllowedGroupIds, hasMuseCapability, isMuseGroupAllowed,
  PROTECTED_SCHEDULE_IDS, RESTRICTED_SCHEDULE_ALLOWED_FIELDS, RESTRICTED_SCHEDULE_IDS,
} from '../middleware/muse-policy.js';
import {
  expandRecordCoverageDates,
  normalizeOperationalDateString,
  resolveOperationalDate,
  resolveOperationalDayWindow,
} from '../domain/checkin/recompute-service.js';
import { normalizeTimestamp } from '../utils/normalize-timestamp.js';
import { JSON_NO_CHANGE, updateJSON, writeJSON } from '../data-store.js';
import { executeReadingStateCommand } from '../domain/checkin/reading-state-command-service.js';
import {
  AUDIT_RETENTION_DAYS,
  AUDIT_RETENTION_UTC_FILE_DAYS,
  MESSAGE_RETENTION_BUSINESS_DAYS,
} from '../retention-policy.js';
import { approveOnboardingRequest, rejectOnboardingRequest } from './muse-onboarding-admin.js';
import {
  buildPendingSnippet,
  isPendingSnippetEnabled,
} from '../domain/checkin/pending-snippet.js';

const LEDGER_OPTIONS = { defaultValue: {}, mode: 0o600, useCache: false };
const GROUP_PATTERN = /^[^@\s|]+@g\.us$/u;
const SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000;
const SNAPSHOT_FUTURE_SKEW_MS = 60 * 1000;
const LOG_TAIL_MAX_BYTES = 512 * 1024;
const LOG_TEXT_MAX_LENGTH = 240;
const VALID_LOG_CATEGORIES = new Set(['whatsapp', 'scheduler', 'error', 'all']);
const WHATSAPP_LOG_PATTERN = /whatsapp|baileys|stream\s*errored|connection|disconnect|reconnect|heartbeat|qr_ready|qr|lease|断线|重连|扫码|恢复探测/iu;
const SCHEDULER_LOG_PATTERN = /scheduler|cron|daily[-_ ]?(reset|content|message)|scheduled|warmup|auto[-_ ]?checkin|补发|定时消息|预热|打卡/iu;
const WHATSAPP_AUTH_INTERVENTION_PATTERN = /\b(logged\s*out|401|forbidden|403|connection\s*replaced|440|conflict)\b/iu;

const BEIJING_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
const ISO_DATE_STRICT_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const REPORT_PARSE_TYPES = Object.freeze(['today_read', 'backfill', 'no_keyword', 'duplicate', 'ambiguous', 'other']);
const REPORT_EVENTS_DEFINITION = 'recordsCoveringDate 与 diagnostics.dayHealth.totalRecords 同口径；totalEvents 额外包含当日提交的补读旧日期记录、无关键字待处理项与重复/含糊审计事件。';

const DEVOTIONAL_IMPORT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const DEVOTIONAL_IMPORT_ROUTE_PATH = '/api/muse/devotional-books/:key/content';
const DEVOTIONAL_BOOK_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const DEVOTIONAL_BOOK_FILE_PATTERN = /^[a-z0-9][a-z0-9_-]*-calendar\.json$/u;
const RESERVED_DEVOTIONAL_FILES = new Set([
  'reading-plans.json',
  'saint-calendar.json',
  'devotional-books.json',
  'devotional-settings.json',
]);
const ALLOWED_IMPORT_TOP_KEYS = new Set(['entries', 'mode', 'reason']);
const ALLOWED_IMPORT_MODES = new Set(['merge', 'replace']);
const ALLOWED_IMPORT_ENTRY_KEYS = new Set(['date', 'title', 'scripture', 'body']);
const MAX_DEVOTIONAL_IMPORT_ENTRIES = 366;
const MAX_DEVOTIONAL_IMPORT_FAILED_ENTRIES = 20;
const MAX_DEVOTIONAL_ENTRY_TITLE_LENGTH = 200;
const MAX_DEVOTIONAL_ENTRY_SCRIPTURE_LENGTH = 1000;
const MAX_DEVOTIONAL_ENTRY_BODY_LENGTH = 12000;
const COMMON_YEAR_MONTH_DAYS = new Set(Array.from({ length: 365 }, (_, offset) => {
  const date = new Date(Date.UTC(2025, 0, offset + 1));
  return `${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}));

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canImportDevotionalContent(actor) {
  if (!actor || actor.role === 'assistant') return false;
  return !getMuseAllowedGroupIds(actor) && hasMuseCapability(actor, 'allowDevotionalWrite', true);
}

function toStrictIsoDate(year, month, day) {
  if (!Number.isInteger(year) || year < 1900 || year > 2999) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCFullYear() !== year
    || candidate.getUTCMonth() !== month - 1
    || candidate.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseDevotionalImportDate(rawDate) {
  if (typeof rawDate !== 'string') return null;
  const text = rawDate.trim();
  let match = text.match(/^(\d{2})-(\d{2})$/u);
  if (match) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    const monthDay = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const year = monthDay === '02-29' ? 2024 : 2026;
    const isoDate = toStrictIsoDate(year, month, day);
    if (!isoDate) return null;
    return { isoDate, year, month, day, monthDay, recurringId: `${month}-${day}` };
  }
  match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const isoDate = toStrictIsoDate(year, month, day);
    if (!isoDate) return null;
    const monthDay = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return { isoDate, year, month, day, monthDay, recurringId: `${month}-${day}` };
  }
  return null;
}

function countCommonYearCoverage(items = []) {
  const covered = new Set();
  for (const item of items) {
    const md = `${String(item.month).padStart(2, '0')}-${String(item.day).padStart(2, '0')}`;
    if (COMMON_YEAR_MONTH_DAYS.has(md)) covered.add(md);
  }
  return covered.size;
}

function extractMonthDayFromStoredItem(item) {
  const raw = String(item?.date || item?.id || '').trim();
  if (!raw) return null;
  let match = raw.match(/^\d{4}[-/.](\d{1,2})[-/.](\d{1,2})$/u);
  if (match) {
    return `${String(Number(match[1])).padStart(2, '0')}-${String(Number(match[2])).padStart(2, '0')}`;
  }
  match = raw.match(/^(\d{1,2})[-/.](\d{1,2})$/u);
  if (match) {
    return `${String(Number(match[1])).padStart(2, '0')}-${String(Number(match[2])).padStart(2, '0')}`;
  }
  return null;
}

function resolveSafeBookFileName(bookInfo) {
  const file = typeof bookInfo?.file === 'string' ? bookInfo.file.trim() : '';
  if (!file || !DEVOTIONAL_BOOK_FILE_PATTERN.test(file) || RESERVED_DEVOTIONAL_FILES.has(file.toLowerCase())) {
    return null;
  }
  return file;
}

function resolveBookFileInDir(baseDir, fileName) {
  const root = path.resolve(baseDir);
  const target = path.resolve(root, fileName);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative) || path.dirname(relative) !== '.') {
    return null;
  }
  return target;
}

function validateAndNormalizeDevotionalImportPayload(body, bookInfo, bookKey) {
  if (!isPlainObject(body)) {
    return { ok: false, error: '请求体必须是 JSON 对象', failedEntries: [] };
  }
  const unknownTopKeys = Object.keys(body).filter(key => !ALLOWED_IMPORT_TOP_KEYS.has(key));
  if (unknownTopKeys.length > 0) {
    return { ok: false, error: `存在未允许的请求字段: ${unknownTopKeys.join(', ')}`, failedEntries: [] };
  }
  const mode = body.mode === undefined ? 'merge' : body.mode;
  if (typeof mode !== 'string' || !ALLOWED_IMPORT_MODES.has(mode)) {
    return { ok: false, error: 'mode 必须是 merge 或 replace', failedEntries: [] };
  }
  if (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 200)) {
    return { ok: false, error: 'reason 必须是长度不超过 200 的字符串', failedEntries: [] };
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > MAX_DEVOTIONAL_IMPORT_ENTRIES) {
    return { ok: false, error: `entries 必须是包含 1..${MAX_DEVOTIONAL_IMPORT_ENTRIES} 条目的数组`, failedEntries: [] };
  }

  const failedEntries = [];
  let failedCount = 0;
  const seenMonthDays = new Set();
  const incomingMonthDays = new Set();
  const normalizedItems = [];
  const sourceName = String(bookInfo?.citationTitle || bookInfo?.name || bookKey).trim();
  const author = String(bookInfo?.author || '').trim();
  const honorific = String(bookInfo?.honorific || '').trim();

  const recordFailure = (index, rawDate, reasonText) => {
    failedCount += 1;
    if (failedEntries.length < MAX_DEVOTIONAL_IMPORT_FAILED_ENTRIES) {
      failedEntries.push({
        index,
        date: rawDate === undefined || rawDate === null ? null : String(rawDate).slice(0, 32),
        reason: reasonText,
      });
    }
  };

  for (const [index, entry] of body.entries.entries()) {
    if (!isPlainObject(entry)) {
      recordFailure(index, null, '条目必须是 JSON 对象');
      continue;
    }
    const unknownFields = Object.keys(entry).filter(key => !ALLOWED_IMPORT_ENTRY_KEYS.has(key));
    if (unknownFields.length > 0) {
      recordFailure(index, entry.date, `存在未允许的字段: ${unknownFields.join(', ')}`);
      continue;
    }
    if (typeof entry.date !== 'string' || !entry.date.trim()) {
      recordFailure(index, entry.date, 'date 不能为空');
      continue;
    }
    const parsedDate = parseDevotionalImportDate(entry.date);
    if (!parsedDate) {
      recordFailure(index, entry.date, 'date 必须是有效的 MM-DD 或 YYYY-MM-DD');
      continue;
    }
    if (seenMonthDays.has(parsedDate.monthDay)) {
      recordFailure(index, entry.date, `批次内月日重复: ${parsedDate.monthDay}`);
      continue;
    }
    seenMonthDays.add(parsedDate.monthDay);

    if (entry.title !== undefined && typeof entry.title !== 'string') {
      recordFailure(index, entry.date, 'title 必须是字符串');
      continue;
    }
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    if (title.length > MAX_DEVOTIONAL_ENTRY_TITLE_LENGTH) {
      recordFailure(index, entry.date, `title 不能超过 ${MAX_DEVOTIONAL_ENTRY_TITLE_LENGTH} 字符`);
      continue;
    }

    if (entry.scripture !== undefined && typeof entry.scripture !== 'string') {
      recordFailure(index, entry.date, 'scripture 必须是字符串');
      continue;
    }
    const scripture = typeof entry.scripture === 'string' ? entry.scripture.trim() : '';
    if (scripture.length > MAX_DEVOTIONAL_ENTRY_SCRIPTURE_LENGTH) {
      recordFailure(index, entry.date, `scripture 不能超过 ${MAX_DEVOTIONAL_ENTRY_SCRIPTURE_LENGTH} 字符`);
      continue;
    }

    if (typeof entry.body !== 'string') {
      recordFailure(index, entry.date, 'body 必须是非空字符串');
      continue;
    }
    const bodyText = entry.body.trim();
    if (!bodyText || bodyText.length > MAX_DEVOTIONAL_ENTRY_BODY_LENGTH) {
      recordFailure(index, entry.date, `body 长度必须在 1..${MAX_DEVOTIONAL_ENTRY_BODY_LENGTH} 字符之间`);
      continue;
    }

    const blocks = [];
    if (title) blocks.push(title);
    if (scripture && !bodyText.startsWith(scripture)) blocks.push(scripture);
    blocks.push(bodyText);

    incomingMonthDays.add(parsedDate.monthDay);
    normalizedItems.push({
      id: parsedDate.recurringId,
      date: parsedDate.isoDate,
      year: parsedDate.year,
      month: parsedDate.month,
      day: parsedDate.day,
      content: blocks.join('\n\n'),
      ...(title ? { title } : {}),
      ...(scripture ? { verse: scripture } : {}),
      ...(sourceName ? { source: sourceName } : {}),
      ...(author ? { author } : {}),
      ...(honorific ? { honorific } : {}),
    });
  }

  if (failedCount > 0) {
    return {
      ok: false,
      error: '导入条目校验失败，未执行任何写入',
      failedEntries,
    };
  }
  return { ok: true, mode, reason, normalizedItems, incomingMonthDays };
}

async function assertNoUncoveredStaticEntries(existingBook, safeFile, incomingMonthDays) {
  if (existingBook?.contentSource !== 'static' && existingBook?.contentSource !== 'merged') return;
  const staticDir = process.env.STATIC_DATA_DIR || path.resolve('static-data');
  const staticPath = resolveBookFileInDir(staticDir, safeFile);
  if (!staticPath) return;
  let staticRaw;
  try {
    staticRaw = JSON.parse(await fs.readFile(staticPath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  const staticItems = Array.isArray(staticRaw)
    ? staticRaw
    : (Array.isArray(staticRaw?.data) ? staticRaw.data : []);
  const hasUncoveredStatic = staticItems.some(item => {
    const monthDay = extractMonthDayFromStoredItem(item);
    return !monthDay || !incomingMonthDays.has(monthDay);
  });
  if (hasUncoveredStatic) {
    const conflict = new Error('static devotional source conflict');
    conflict.code = 'DEVOTIONAL_STATIC_SOURCE_CONFLICT';
    conflict.statusCode = 409;
    throw conflict;
  }
}

async function resetRuntimeBookForReplaceIfNeeded(bookKey, existingBook, incomingMonthDays) {
  const safeFile = resolveSafeBookFileName(existingBook);
  if (existingBook?.file !== undefined && !safeFile) {
    const conflict = new Error('invalid devotional book file');
    conflict.code = 'DEVOTIONAL_IMPORT_CONFLICT';
    conflict.statusCode = 409;
    throw conflict;
  }
  if (!safeFile) return { runtimePath: null, rollbackSnapshot: null, didResetRuntime: false };

  await assertNoUncoveredStaticEntries(existingBook, safeFile, incomingMonthDays);

  const dataDir = process.env.DATA_DIR || path.resolve('data');
  const runtimePath = resolveBookFileInDir(dataDir, safeFile);
  if (!runtimePath) return { runtimePath: null, rollbackSnapshot: null, didResetRuntime: false };

  let rollbackSnapshot = null;
  let didResetRuntime = false;
  await updateJSON(runtimePath, (current) => {
    if (current === null) return JSON_NO_CHANGE;
    const existingItems = Array.isArray(current)
      ? current
      : (Array.isArray(current?.data) ? current.data : null);
    if (existingItems === null) {
      const invalid = new Error('invalid runtime devotional calendar');
      invalid.code = 'DEVOTIONAL_CALENDAR_SOURCE_INVALID';
      throw invalid;
    }
    const hasUncoveredRuntime = existingItems.some(item => {
      const monthDay = extractMonthDayFromStoredItem(item);
      return !monthDay || !incomingMonthDays.has(monthDay);
    });
    if (!hasUncoveredRuntime) return JSON_NO_CHANGE;

    rollbackSnapshot = current;
    const prevVersion = !Array.isArray(current)
      && Number.isInteger(current?.meta?.version)
      && current.meta.version >= 0
      ? current.meta.version
      : 0;
    didResetRuntime = true;
    return {
      data: [],
      total_count: 0,
      meta: {
        version: prevVersion,
        updated_at: new Date().toISOString(),
        source: 'muse-devotional-replace-reset',
        bookKey,
      },
    };
  }, { defaultValue: null, useCache: false });

  return { runtimePath, rollbackSnapshot, didResetRuntime };
}

function mapDevotionalImportError(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'DEVOTIONAL_BOOK_NOT_FOUND') {
    return { status: 404, code, error: '书目未登记，禁止通过导入接口新建书目' };
  }
  if (code === 'ACTIVE_DEVOTIONAL_BOOK_IMPORT_FORBIDDEN') {
    return { status: 409, code, error: '禁止直接覆盖当前启用中的属灵书籍，请先导入非启用书目' };
  }
  if (code === 'DEVOTIONAL_STATIC_SOURCE_CONFLICT') {
    return { status: 409, code, error: '该书籍包含内置静态数据源，replace 模式必须覆盖其全部日期（或改用 mode: merge）' };
  }
  if (error?.statusCode === 409 || code === 'DEVOTIONAL_FILE_CONFLICT'
    || code === 'DEVOTIONAL_FILE_RESERVED' || code === 'DEVOTIONAL_BOOK_NOT_READY') {
    return { status: 409, code: 'DEVOTIONAL_IMPORT_CONFLICT', error: '属灵书籍当前状态不允许此次导入' };
  }
  if (error?.statusCode === 400 || code === 'INVALID_BOOK_KEY' || code === 'EMPTY_CALENDAR_IMPORT') {
    return { status: 400, code: 'INVALID_DEVOTIONAL_IMPORT_PAYLOAD', error: '属灵书籍导入参数无效', failedEntries: [] };
  }
  return { status: 503, code: 'DEVOTIONAL_IMPORT_UNAVAILABLE', error: '属灵书籍内容导入服务暂不可用' };
}

/**
 * 仅为 Muse 受控灵修内容导入扩大 JSON 请求体额度。认证与策略校验必须在解析请求体之前运行，
 * 从而让未认证或无权请求在读取大请求体前直接返回 401/403。
 */
export function installMuseDevotionalImportBodyParser(app) {
  if (!app || typeof app.put !== 'function') {
    throw new TypeError('installMuseDevotionalImportBodyParser 需要 Express app');
  }

  const jsonParser = express.json({
    encoding: 'utf-8',
    limit: DEVOTIONAL_IMPORT_BODY_LIMIT_BYTES,
  });

  app.put(
    DEVOTIONAL_IMPORT_ROUTE_PATH,
    requireKnownAuth,
    jsonParser,
    (error, _req, res, next) => {
      if (error?.type === 'entity.too.large' || error?.status === 413 || error?.statusCode === 413) {
        return res.status(413).json({
          success: false,
          code: 'DEVOTIONAL_IMPORT_BODY_TOO_LARGE',
          error: '导入请求体超过 2MB 限制，请分批（mode: merge）导入',
        });
      }
      return next(error);
    },
  );

  return app;
}

function formatBeijingIso(value) {
  const timestamp = normalizeTimestamp(value);
  if (timestamp === null) return null;
  const shifted = new Date(timestamp + BEIJING_UTC_OFFSET_MS);
  const year = String(shifted.getUTCFullYear()).padStart(4, '0');
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = String(shifted.getUTCHours()).padStart(2, '0');
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
  const second = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;
}

function hashOpaqueId(prefix, raw) {
  return `${prefix}:${createHash('sha256').update(String(raw)).digest('hex').slice(0, 16)}`;
}

function formatReportEventRecord(record, { targetDate, config, userById, now }) {
  const dates = expandRecordCoverageDates(record, config);
  const includesTargetDate = dates.includes(targetDate);
  const coveredDates = dates.length > 0
    ? {
        from: dates[dates.length - 1],
        to: dates[0],
        days: dates.length,
        includesTargetDate,
      }
    : null;
  let parseType = 'other';
  if (record.needsAdminReview) {
    parseType = 'ambiguous';
  } else if (coveredDates && (coveredDates.to < targetDate || coveredDates.days > 1)) {
    parseType = 'backfill';
  } else if (coveredDates?.includesTargetDate) {
    parseType = 'today_read';
  }
  const applied = !record.locked && !record.needsAdminReview;
  const appliedEffect = record.locked
    ? 'locked'
    : (record.needsAdminReview
        ? 'pending'
        : (coveredDates?.includesTargetDate ? 'marked_read' : 'backfill_recorded'));
  const rawRecordId = record.id ? String(record.id) : '';
  const eventId = rawRecordId && !/@(?:s\.whatsapp\.net|lid)\b/iu.test(rawRecordId)
    ? `rec:${rawRecordId}`
    : hashOpaqueId('rec', `${rawRecordId}|${record.userId ?? ''}|${record.timestamp ?? ''}`);
  const user = record.userId !== null && record.userId !== undefined
    ? userById.get(String(record.userId))
    : null;
  return {
    includesTargetDate,
    event: {
      eventId,
      reportedAt: formatBeijingIso(record.timestamp)
        || formatBeijingIso(record.createdAt)
        || formatBeijingIso(now),
      userId: record.userId ?? null,
      name: user?.name || (record.userName ? scrubLogText(record.userName) : null),
      parseType,
      coveredDates,
      applied,
      appliedEffect,
      source: (record.autoDetected || String(record.source || '').includes('whatsapp-auto')) ? 'auto' : 'manual',
    },
  };
}

function formatNoKeywordReportEvent(item) {
  return {
    eventId: hashOpaqueId('inbox', item.id || `${item.timestamp ?? ''}|${item.date ?? ''}`),
    reportedAt: formatBeijingIso(item.timestamp) || formatBeijingIso(item.addedAt),
    userId: null,
    name: item.senderName ? scrubLogText(item.senderName) : null,
    parseType: 'no_keyword',
    coveredDates: null,
    applied: item.status === 'processed',
    appliedEffect: item.status === 'processed'
      ? 'marked_read'
      : (item.status === 'dismissed' ? 'dismissed' : 'pending'),
    source: 'inbox',
  };
}

function formatAuditReportEvent(entry, { userById }) {
  const auditTag = `${entry.result || ''} ${entry.reason || ''}`;
  const isDuplicate = /duplicate|重复/iu.test(auditTag);
  const isAmbiguous = /ambiguous|needs_review|review|含糊|不确定/iu.test(auditTag);
  if (!isDuplicate && !isAmbiguous) return null;
  const user = entry.userId !== null && entry.userId !== undefined
    ? userById.get(String(entry.userId))
    : null;
  return {
    eventId: hashOpaqueId('audit', entry.id || `${entry.createdAt ?? ''}|${entry.userId ?? ''}`),
    reportedAt: formatBeijingIso(entry.createdAt),
    userId: entry.userId ?? null,
    name: user?.name || (entry.userName ? scrubLogText(entry.userName) : null),
    parseType: isDuplicate ? 'duplicate' : 'ambiguous',
    coveredDates: null,
    applied: false,
    appliedEffect: 'none',
    source: 'audit',
  };
}

function scrubLogText(value) {
  if (value === undefined || value === null) return null;
  const scrubbed = String(value)
    .replace(/[^@\s"'`<>()[\]=,;]+@(?:s\.whatsapp\.net|lid)\b/giu, '[redacted-jid]')
    .replace(/\bBearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/\bawc_[a-f0-9]+\b/giu, '[redacted-token]')
    .replace(/\b\d{8,15}\b/gu, '[redacted-phone]');
  return scrubbed.length > LOG_TEXT_MAX_LENGTH ? scrubbed.slice(0, LOG_TEXT_MAX_LENGTH) : scrubbed;
}

function toFiniteNumberOrNull(value) {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function projectWhatsAppStatus(status) {
  if (!status || typeof status !== 'object') {
    return { connected: false, phase: 'disconnected', lastError: null, reconnectAttempts: 0, since: null };
  }
  return {
    connected: Boolean(status.connected),
    phase: typeof status.phase === 'string' ? status.phase : 'disconnected',
    lastError: status.lastError ? scrubLogText(status.lastError) : null,
    reconnectAttempts: Number(status.reconnectAttempts || 0),
    since: status.since ?? null,
  };
}

function projectLogEntry(entry) {
  const rawError = entry?.error && typeof entry.error === 'object'
    ? entry.error.message || JSON.stringify(entry.error)
    : entry?.error;
  return {
    timestamp: entry?.timestamp != null ? scrubLogText(entry.timestamp) : null,
    level: entry?.level != null ? scrubLogText(entry.level) : null,
    message: entry?.message != null ? scrubLogText(entry.message) : null,
    statusCode: toFiniteNumberOrNull(entry?.statusCode),
    reason: entry?.reason != null ? scrubLogText(entry.reason) : null,
    phase: entry?.phase != null ? scrubLogText(entry.phase) : null,
    error: rawError != null ? scrubLogText(rawError) : null,
    attempt: toFiniteNumberOrNull(entry?.attempt),
  };
}

function matchesLogCategory(entry, category) {
  if (!entry || typeof entry !== 'object') return false;
  if (category === 'all') return true;
  if (category === 'error') return String(entry.level || '').toLowerCase() === 'error' || entry.category === 'error';
  const haystack = [entry.category, entry.message, entry.reason, entry.phase, entry.error, entry.jobId, entry.taskId]
    .filter(value => typeof value === 'string' || typeof value === 'number')
    .join(' ');
  if (category === 'whatsapp') return entry.category === 'whatsapp' || WHATSAPP_LOG_PATTERN.test(haystack);
  if (category === 'scheduler') return entry.category === 'scheduler' || SCHEDULER_LOG_PATTERN.test(haystack);
  return false;
}

async function readTailLines(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.size) return [];
    const start = Math.max(0, stat.size - LOG_TAIL_MAX_BYTES);
    const length = stat.size - start;
    const buffer = Buffer.alloc(length);
    let totalRead = 0;
    while (totalRead < length) {
      const { bytesRead } = await handle.read(buffer, totalRead, length - totalRead, start + totalRead);
      if (!bytesRead) break;
      totalRead += bytesRead;
    }
    let text = buffer.subarray(0, totalRead).toString('utf8');
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : '';
    }
    const entries = [];
    for (const line of text.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) entries.push(parsed);
      } catch { /* ignore malformed log lines */ }
    }
    return entries;
  } finally {
    await handle.close();
  }
}

async function defaultReadLogEntries({ category = 'whatsapp' } = {}) {
  const logDir = process.env.LOG_DIR || path.join(process.cwd(), 'logs');
  let names;
  try {
    names = await fs.readdir(logDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const appFiles = names.filter(name => /^app-\d{4}-\d{2}-\d{2}\.log$/u.test(name)).sort().reverse();
  const errorFiles = names.filter(name => /^error-\d{4}-\d{2}-\d{2}\.log$/u.test(name)).sort().reverse();
  const latestApp = appFiles[0] || null;
  const latestError = errorFiles[0] || null;
  const extractDate = file => (file ? file.slice(file.indexOf('-') + 1, -4) : '');
  let target = null;
  if (category === 'error') {
    target = latestError && (!latestApp || extractDate(latestError) >= extractDate(latestApp))
      ? latestError
      : latestApp;
  } else {
    target = latestApp || latestError;
  }
  if (!target) return [];
  return readTailLines(path.join(logDir, target));
}

async function defaultReconnectWhatsApp() {
  const { ensureConnectedWithLease } = await import('../services/whatsapp/connection-enhanced.js');
  const lease = await ensureConnectedWithLease(false, { reason: 'muse-reconnect', ttlMs: 60000 });
  try {
    return lease.service;
  } finally {
    lease.release('muse-reconnect-complete');
  }
}
function onboardingPath() { return path.resolve(process.env.DATA_DIR || 'data', 'muse-onboarding-requests.json'); }
async function readOnboardingRequests() {
  try { return await fs.readFile(onboardingPath(), 'utf8').then(JSON.parse); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
}
function maskValue(value) { const text = String(value || ''); return text ? `***${text.slice(-4)}` : null; }
function maskOnboardingRequest(record) { return { ...record, phone: maskValue(record.phone), whatsappJid: maskValue(record.whatsappJid), whatsappLid: maskValue(record.whatsappLid) }; }

function beijingClock(value = Date.now()) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const hour = Number(values.hour); const minute = Number(values.minute);
  return { beijingDate: `${values.year}-${values.month}-${values.day}`, hour, minute, beijingTime: `${values.hour}:${values.minute}`, afterResendWindow: hour > 4 || (hour === 4 && minute >= 10) };
}
function beijingDate(value) { return beijingClock(value).beijingDate; }
function dailyResendLedgerPath() { return path.resolve(process.env.DATA_DIR || 'data', 'muse-daily-resends.json'); }
async function readLedger(file) { try { const value = JSON.parse(await fs.readFile(file, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; } catch (error) { if (error?.code === 'ENOENT') return {}; throw error; } }
async function evaluateDailyMessageStatus({ id, schedulerRegistry, ledger, now, processStartedAt, whatsappReady }) {
  const clock = beijingClock(now);
  const task = schedulerRegistry?.getTask?.(`scheduled-msg-${id}`);
  const result = { id, scheduledSentToday: false, lastRunAt: task?.lastRunAt || null, lastSuccessAt: task?.lastSuccessAt || null, resendRecord: ledger[`${clock.beijingDate}|${id}`] || null, resendEligible: false, blockCode: null };
  if (!task) { result.blockCode = 'MUSE_DAILY_STATUS_UNAVAILABLE'; return { ...clock, ...result }; }
  if (task.enabled === false) { result.blockCode = 'MUSE_DAILY_TASK_DISABLED'; return { ...clock, ...result }; }
  if (task.running === true) { result.blockCode = 'MUSE_DAILY_TASK_RUNNING'; return { ...clock, ...result }; }
  if (task.lastSuccessAt && beijingDate(task.lastSuccessAt) === clock.beijingDate) { result.scheduledSentToday = true; result.blockCode = 'MUSE_DAILY_ALREADY_SENT'; return { ...clock, ...result }; }
  if (task.lastRunAt && beijingDate(task.lastRunAt) === clock.beijingDate) {
    const lastResult = task.lastResult;
    const provenNoDelivery = lastResult?.status === 'failed' && lastResult?.deliveryUnknown !== true && Number(lastResult?.summary?.succeeded || 0) === 0;
    if (!provenNoDelivery) { result.blockCode = 'MUSE_DAILY_DELIVERY_UNCERTAIN'; return { ...clock, ...result }; }
  }
  if (result.resendRecord) { result.blockCode = 'MUSE_DAILY_ALREADY_RESENT'; return { ...clock, ...result }; }
  if (!clock.afterResendWindow) { result.blockCode = 'MUSE_DAILY_RESEND_TOO_EARLY'; return { ...clock, ...result }; }
  const started = beijingClock(typeof processStartedAt === 'function' ? processStartedAt() : processStartedAt);
  if (started.beijingDate === clock.beijingDate && started.hour >= 4) { result.blockCode = 'MUSE_DAILY_RESTART_UNCERTAIN'; return { ...clock, ...result }; }
  if (!whatsappReady) { result.blockCode = 'MUSE_DAILY_RESEND_WHATSAPP_NOT_READY'; return { ...clock, ...result }; }
  result.resendEligible = true;
  return { ...clock, ...result };
}
async function defaultTriggerDailyJob(id) {
  const { registry } = await import('../service-registry.js');
  const scheduler = registry.get('messageScheduler');
  if (!scheduler || typeof scheduler.triggerJob !== 'function') throw new Error('调度器未初始化');
  return scheduler.triggerJob(id);
}

async function defaultStatus() {
  return (await import('../services/whatsapp/connection-enhanced.js')).getConnectionStatus();
}
async function defaultDiagnostics(options) {
  return (await import('../domain/checkin/auto-checkin-audit-log-service.js')).buildAutoCheckinDiagnostics(options);
}
async function defaultListAuditLogs(options) {
  return (await import('../domain/checkin/auto-checkin-audit-log-service.js')).listAutoCheckinAuditLogs(options);
}
async function defaultAlert(payload) {
  return (await import('../observability/alerts/notifier.js')).sendAlert(payload);
}
async function defaultPreview({ groupId, authorization }) {
  const port = Number(process.env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('本地端口配置无效');
  const response = await fetch(
    'http://127.0.0.1:' + port + '/api/statistics-preview?groupId=' + encodeURIComponent(groupId),
    { headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(15000) },
  );
  if (!response.ok) throw new Error('统计预览读取失败');
  return await response.json();
}

// 必须发送刚刚校验的文本和真实 mentions，不调用会重新生成内容的旧统计入口。
export async function sendMuseSnapshot({ groupId, text, mentionedJids }, acquireLease) {
  const acquire = acquireLease
    || (await import('../services/whatsapp/connection-enhanced.js')).ensureConnectedWithLease;
  const lease = await acquire(false, { reason: 'muse-reviewed-statistics' });
  try {
    if (!lease.service?.isConnected?.()) throw new Error('WhatsApp 未连接');
    // 不自动重试可能已送达的请求；失败后交由管理员核对。
    return await lease.service.sendMessage(groupId, text, 1, 60000, mentionedJids);
  } finally {
    lease.release();
  }
}

function requireLedger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('统计发送账本损坏');
  for (const entry of Object.values(raw)) {
    if (!entry || typeof entry !== 'object'
      || !['sending', 'sent', 'failed_manual_review'].includes(entry.status)) {
      throw new Error('统计发送账本记录无效');
    }
  }
  return raw;
}
function ledgerPath() {
  return path.resolve(process.env.DATA_DIR || 'data', 'muse-stats-sends.json');
}
async function claimSend(file, key, now, previewHash) {
  let existing = null;
  await updateJSON(file, raw => {
    const current = requireLedger(raw);
    if (Object.hasOwn(current, key)) {
      existing = current[key];
      return JSON_NO_CHANGE;
    }
    // 未确认送达的记录永不自动清理，避免重试造成重复群发。
    const cutoff = now.getTime() - 14 * 86400000;
    const next = Object.fromEntries(Object.entries(current).filter(([, entry]) =>
      entry.status !== 'sent' || !Number.isFinite(Date.parse(entry.sentAt))
        || Date.parse(entry.sentAt) >= cutoff));
    next[key] = { status: 'sending', claimedAt: now.toISOString(), previewHash };
    return next;
  }, LEDGER_OPTIONS);
  return existing;
}
async function finishSend(file, key, fields) {
  await updateJSON(file, raw => {
    const current = requireLedger(raw);
    if (!Object.hasOwn(current, key)) throw new Error('统计发送预占记录缺失');
    return { ...current, [key]: { ...current[key], ...fields } };
  }, LEDGER_OPTIONS);
}
// 未入账处置账本（第三阶段）：人工修正与原 message-events 条目关联落库。
// 关联键为业务日|群|eventId（eventId 是原始 messageId 的不透明哈希，
// 原始 messageId 永不落账本、永不回接口）。账本文件 600 权限，保留 365 天
// 供 Tina 接管时导出核对；gate 只认 status=handled/registered 的处置。
const BLOCKING_CLASSIFICATIONS = new Set([
  'recorded_partial', 'recorded_locked', 'unrecorded_invalid_date',
  'unrecorded_report_like', 'unrecorded_suspected_report',
  'pending_no_keyword', 'pending_review', 'revoked',
]);
const DISPOSITION_APPROVAL_BASES = new Set([
  'standing_authorization', 'admin_approved', 'designated_handler',
]);
const DISPOSITION_ACTIONS = new Set([
  'mark_read', 'set_unread_days', 'freeze_user', 'unfreeze_user',
]);
const DISPOSITION_TYPES = new Set(['corrected', 'dismissed', 'no_action', 'registered']);
const DISPOSITION_EVENT_ID_PATTERN = /^msg:[a-f0-9]{16}$/u;
const DISPOSITION_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
// applying claim 超过此窗口且未释放视为执行方已崩溃/挂死，可被接管或
// supersede；窗口内一律 MUSE_DISPOSITION_IN_PROGRESS，绝不并发二次执行。
// finalize 失败会主动 claimReleased 释放，不必等窗口；状态执行失败记
// failed，可立即同参重试或改参 supersede。
const DISPOSITION_CLAIM_STALE_MS = 5 * 60 * 1000;
const DISPOSITION_LEDGER_OPTIONS = {
  defaultValue: { version: 1, entries: {} },
  mode: 0o600,
  useCache: false,
};

function dispositionsPath() {
  return path.resolve(process.env.DATA_DIR || 'data', 'muse-message-dispositions.json');
}
function dispositionKey({ date, groupId, eventId }) {
  return `${date}|${groupId}|${eventId}`;
}
function requireDispositionLedger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) {
    throw new Error('未入账处置账本损坏');
  }
  for (const entry of Object.values(raw.entries)) {
    if (!entry || typeof entry !== 'object'
      || !['applying', 'handled', 'registered', 'failed'].includes(entry.status)) {
      throw new Error('未入账处置账本记录无效');
    }
  }
  return raw;
}
async function readDispositionLedger() {
  try {
    const raw = JSON.parse(await fs.readFile(dispositionsPath(), 'utf8'));
    return requireDispositionLedger(raw);
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: 1, entries: {} };
    throw error;
  }
}
function isHandledDisposition(entry) {
  return entry?.status === 'handled' || entry?.status === 'registered';
}
// 待审片段访问审计：每次 message-events 实际输出 snippet 时落一笔，
// 只记访问者（Token 身份）、群、业务日与不透明 eventId，绝不记片段
// 原文。账本 600 权限，保留 7 天（随消息流水口径），写入时顺带清理
// 超期记录。审计写失败时路由剥离全部 snippet（fail-closed），
// 不让无审计的原文片段离开服务器。
const SNIPPET_ACCESS_RETENTION_MS = MESSAGE_RETENTION_BUSINESS_DAYS * 24 * 60 * 60 * 1000;
const SNIPPET_ACCESS_LEDGER_OPTIONS = {
  defaultValue: { version: 1, entries: [] },
  mode: 0o600,
  useCache: false,
};
function snippetAccessPath() {
  return path.resolve(process.env.DATA_DIR || 'data', 'muse-pending-snippet-access.json');
}
export async function appendSnippetAccessAudit({ accessedBy, groupId, date, eventIds, now }) {
  const accessedAt = (now instanceof Date ? now : new Date()).toISOString();
  const cutoff = Date.parse(accessedAt) - SNIPPET_ACCESS_RETENTION_MS;
  await updateJSON(snippetAccessPath(), raw => {
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    const kept = entries.filter(entry => entry
      && Number.isFinite(Date.parse(entry.accessedAt || ''))
      && Date.parse(entry.accessedAt) >= cutoff);
    kept.push({
      accessedAt,
      accessedBy: accessedBy ? scrubLogText(accessedBy) : null,
      groupId,
      date,
      eventIds: [...eventIds],
      count: eventIds.length,
    });
    return { version: 1, entries: kept };
  }, SNIPPET_ACCESS_LEDGER_OPTIONS);
}
function publicDisposition(entry, { includeHistory = true } = {}) {
  if (!entry) return null;
  return {
    dispositionId: entry.dispositionId,
    eventId: entry.eventId,
    groupId: entry.groupId,
    date: entry.date,
    userId: entry.userId ?? null,
    classification: entry.classification,
    dispositionType: entry.dispositionType,
    status: entry.status,
    handled: isHandledDisposition(entry),
    stateApplied: entry.stateApplied === true,
    registerOnly: entry.registerOnly === true,
    action: entry.action ?? null,
    correctionDays: entry.correctionDays ?? null,
    formulaText: entry.formulaText ? scrubLogText(entry.formulaText) : null,
    reason: entry.reason ? scrubLogText(entry.reason) : null,
    approvalBasis: entry.approvalBasis,
    approvalNote: entry.approvalNote ? scrubLogText(entry.approvalNote) : null,
    handledBy: entry.handledBy ? scrubLogText(entry.handledBy) : null,
    handledAt: entry.handledAt ?? null,
    auditEntryId: entry.auditEntryId ?? null,
    ...(entry.supersededAt ? { supersededAt: entry.supersededAt } : {}),
    ...(includeHistory
      ? {
          history: (Array.isArray(entry.history) ? entry.history : [])
            .map(item => publicDisposition(item, { includeHistory: false })),
        }
      : {}),
  };
}
function isStaleApplying(entry, now) {
  if (entry?.status !== 'applying') return false;
  if (entry.claimReleased === true) return true;
  const claimedAt = Date.parse(entry.claimedAt || '');
  // claimedAt 缺失/不可解析的旧记录无法证明仍在执行，按 stale 处理，
  // 避免 gate 永久死锁；stateApplied 的仍只许同参 finalize。
  return !Number.isFinite(claimedAt) || now.getTime() - claimedAt >= DISPOSITION_CLAIM_STALE_MS;
}
// 原子 claim（updateJSON 同文件串行）：只有拿到 claimNonce 所有权者可
// 执行状态变更/finalize。并发同参的另一方、fresh applying 的任何请求
// 一律 in_progress，不二次执行。failed 可同参翻回 applying 重试、或被
// 新 fingerprint supersede（旧记录进 history）；stale 且未 stateApplied
// 的 applying 同理。stale/released 且已 stateApplied 只许同参 finalize，
// 改参 conflict（状态已按旧参变更，不得再叠加一次修正）。
// handled/registered 为终态：同参 idempotent、改参 conflict。
// outcome: claimed（执行）| finalize（只补审计/落 handled）|
// idempotent | in_progress | conflict | retry（账本并发变化且本次
// 无完整 record 可写，调用方重读后重试）| missing。record 为新插入/
// supersede 时的完整记录（含预生成 claimNonce），同参接管时可为 null。
// 导出仅供单元测试直接验证 claim 分支。
export async function acquireDispositionClaim(key, { record, fingerprint, handledBy, now }) {
  const claimNonce = record?.claimNonce || randomUUID();
  let outcome = null;
  await updateJSON(dispositionsPath(), raw => {
    const current = requireDispositionLedger(raw);
    const existing = Object.hasOwn(current.entries, key) ? current.entries[key] : null;
    const put = (entry, result) => {
      outcome = { ...result, entry, claimNonce: entry.claimNonce };
      return { version: 1, entries: { ...current.entries, [key]: entry } };
    };
    const keep = result => {
      outcome = { ...result, entry: existing, claimNonce: null };
      return JSON_NO_CHANGE;
    };
    if (!existing) {
      if (!record) {
        // 同参接管时记录被并发清理：无分类信息不得凭空插入，请重试。
        outcome = { outcome: 'missing', entry: null, claimNonce: null };
        return JSON_NO_CHANGE;
      }
      const cutoff = now.getTime() - DISPOSITION_RETENTION_MS;
      const entries = Object.fromEntries(Object.entries(current.entries).filter(([, entry]) => {
        const at = Date.parse(entry.handledAt || entry.claimedAt || '');
        return !Number.isFinite(at) || at >= cutoff;
      }));
      const inserted = { ...record, claimNonce, history: [] };
      outcome = { outcome: 'claimed', created: true, entry: inserted, claimNonce };
      entries[key] = inserted;
      return { version: 1, entries };
    }
    if (isHandledDisposition(existing)) {
      return keep({ outcome: existing.fingerprint === fingerprint ? 'idempotent' : 'conflict' });
    }
    if (existing.status === 'applying' && !isStaleApplying(existing, now)) {
      return keep({ outcome: 'in_progress' });
    }
    if (existing.fingerprint === fingerprint) {
      if (existing.stateApplied === true) {
        // 只 finalize：保留原 handledBy（状态由其变更），审计与账本一致，
        // 异 Token 重试不得改写 handledBy。必须刷新 claimedAt：否则
        // stale/released 条目接管后仍显 stale，并发同参重试会再次拿到
        // finalize，审计重复写。
        return put(
          {
            ...existing, claimNonce, claimReleased: false,
            claimedAt: now.toISOString(), updatedAt: now.toISOString(),
          },
          { outcome: 'finalize', created: false },
        );
      }
      // failed 重试 / stale 未 applied 接管：将由本次请求真正执行，
      // handledBy 更新为本次执行者，与后续审计 operator 一致。
      return put(
        {
          ...existing, status: 'applying', claimNonce, claimReleased: false,
          handledBy, claimedAt: now.toISOString(), updatedAt: now.toISOString(),
        },
        { outcome: 'claimed', created: false },
      );
    }
    // 新 fingerprint：failed 或 stale 未 applied 可 supersede，旧进 history。
    if (existing.status === 'failed' || existing.stateApplied !== true) {
      if (!record) {
        // 预读时同 fingerprint 故未备 record，账本并发变化后才走到
        // supersede：无完整新记录不得写 {...null} 腐蚀条目，账本保持
        // 不变，请调用方重读后重试（届时备齐 record 再 supersede）。
        return keep({ outcome: 'retry' });
      }
      const { history: oldHistory, ...oldSnapshot } = existing;
      const superseding = {
        ...record,
        claimNonce,
        history: [
          ...(Array.isArray(oldHistory) ? oldHistory : []),
          { ...oldSnapshot, supersededAt: now.toISOString() },
        ],
      };
      return put(superseding, { outcome: 'claimed', created: true });
    }
    return keep({ outcome: 'conflict' });
  }, DISPOSITION_LEDGER_OPTIONS);
  return outcome;
}
// 仅 claim 所有者可推进记录；已失去所有权（stale 被接管）返回 null，
// 不得覆盖接管者的记录。
async function updateDispositionIfClaim(key, claimNonce, fields) {
  let updated = null;
  await updateJSON(dispositionsPath(), raw => {
    const current = requireDispositionLedger(raw);
    const existing = Object.hasOwn(current.entries, key) ? current.entries[key] : null;
    if (!existing || existing.claimNonce !== claimNonce || existing.status !== 'applying') {
      return JSON_NO_CHANGE;
    }
    updated = { ...existing, ...fields };
    return { version: 1, entries: { ...current.entries, [key]: updated } };
  }, DISPOSITION_LEDGER_OPTIONS);
  return updated;
}

function validResetAt(value, now, config, businessDate) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && timestamp <= now.getTime()
    && resolveOperationalDate(timestamp, config) === businessDate;
}

export async function evaluateMuseStatisticsReadiness({
  db, schedulerRegistry, getConnectionStatus = defaultStatus, getDiagnostics = defaultDiagnostics,
  fetchPreview = defaultPreview, groupId, authorization = '', now = new Date(),
}) {
  const [config, autoConfig] = await Promise.all([db.getConfig(), db.getAutoCheckinConfig()]);
  const businessDate = resolveOperationalDate(now.getTime(), config);
  if (!businessDate) throw new Error('业务日期无效');
  const groups = [
    process.env.WHATSAPP_GROUP_1, process.env.WHATSAPP_GROUP_2, process.env.WHATSAPP_GROUP_3,
    ...(Array.isArray(autoConfig?.monitoredGroups) ? autoConfig.monitoredGroups : []),
  ].filter(value => typeof value === 'string').map(value => value.trim());
  const allowed = GROUP_PATTERN.test(groupId) && groups.includes(groupId);
  const checks = [{ name: 'group_allowed', pass: allowed, detail: allowed ? '目标群组已配置' : '目标群组未获授权' }];
  if (!allowed) {
    return { ready: false, businessDate, groupId, checks, previewHash: null, text: '', mentionedJids: [], generatedAt: now.toISOString() };
  }

  let status = null;
  try { status = await getConnectionStatus(); } catch { /* 缺少状态证据不得放行。 */ }
  checks.push({ name: 'whatsapp_ready', pass: status?.connected === true && status?.phase === 'ready_for_send', detail: '必须明确处于 ready_for_send' });
  const lastSuccess = schedulerRegistry?.getTask?.('daily-reset')?.lastSuccessAt;
  const inMemoryReset = validResetAt(lastSuccess, now, config, businessDate)
    || validResetAt(config?.lastResetTime, now, config, businessDate);
  const persistedResetDate = typeof config?.lastReset === 'string' ? config.lastReset.slice(0, 10) : '';
  const persistedReset = persistedResetDate === businessDate;
  const resetDone = inMemoryReset || persistedReset;
  const resetSource = inMemoryReset ? 'scheduler' : (persistedReset ? 'daily_reset_log' : null);
  checks.push({
    name: 'daily_reset_done',
    pass: resetDone,
    detail: resetDone
      ? `存在本业务日的成功重置记录（来源：${resetSource === 'scheduler' ? '调度器运行记录' : '持久化重置日志'}）`
      : `缺少本业务日成功重置证据（持久化最近重置业务日：${persistedResetDate || '无'}；当前业务日：${businessDate}）`,
  });

  let pending = null;
  try { pending = await db.listNoKeywordInbox({ groupId, date: businessDate, status: 'pending', limit: 1000 }); } catch { /* 失败关闭。 */ }
  checks.push({ name: 'no_keyword_inbox_clear', pass: Array.isArray(pending) && pending.length === 0, detail: Array.isArray(pending) ? '待处理消息数：' + pending.length : '待处理队列不可验证' });

  let issues = null;
  try { issues = (await getDiagnostics({ db, date: businessDate, groupId }))?.dayHealth?.consistencyIssues; } catch { /* 失败关闭。 */ }
  checks.push({ name: 'consistency_issues_clear', pass: Array.isArray(issues) && issues.length === 0, detail: Array.isArray(issues) ? '已检测一致性异常数：' + issues.length : '一致性检查不可验证' });

  let preview = null;
  try { preview = await fetchPreview({ groupId, authorization }); } catch { /* 失败关闭。 */ }
  const text = typeof preview?.text === 'string' ? preview.text : '';
  const snapshotTime = Date.parse(preview?.snapshot?.syncedAt || '');
  const age = now.getTime() - snapshotTime;
  const snapshotValid = preview?.snapshot?.groupId === groupId
    && Number(preview?.snapshot?.memberCount) > 0
    && Number.isFinite(age) && age >= -SNAPSHOT_FUTURE_SKEW_MS && age <= SNAPSHOT_MAX_AGE_MS;
  const mentionable = preview?.mentionableUsers;
  const mentionsValid = Array.isArray(mentionable)
    && mentionable.every(user => typeof user?.mentionJid === 'string'
      && /^[^@\s]+@(lid|s\.whatsapp\.net)$/u.test(user.mentionJid));
  const mentionedJids = mentionsValid ? [...new Set(mentionable.map(user => user.mentionJid))].sort() : [];
  checks.push({
    name: 'preview_non_empty',
    pass: Boolean(text.trim()) && snapshotValid && mentionsValid,
    detail: '需要非空预览、15 分钟内的目标群成员快照及有效 mentions',
  });
  const previewHash = text ? createHash('sha256')
    .update(JSON.stringify({ groupId, businessDate, text, mentionedJids })).digest('hex') : null;
  return {
    ready: checks.every(check => check.pass), businessDate, groupId, checks,
    previewHash, text, mentionedJids, summary: preview?.summary || null,
    generatedAt: now.toISOString(),
    limitation: '检查通过仅表示未发现已知问题，不证明消息完整或统计百分之百准确',
  };
}

export function buildMuseRouter({
  db, schedulerRegistry, getConnectionStatus = defaultStatus, getDiagnostics = defaultDiagnostics,
  fetchPreview = defaultPreview, sendStats = sendMuseSnapshot, notify = defaultAlert,
  nowProvider = () => new Date(), triggerDailyJob = defaultTriggerDailyJob,
  processStartedAt = Date.now() - Math.floor(process.uptime() * 1000),
  readLogEntries = defaultReadLogEntries, reconnectWhatsApp = defaultReconnectWhatsApp,
  listAuditLogs = defaultListAuditLogs,
  onLinkUser = async () => {},
}) {
  const router = Router();
  const evaluate = (req, groupId) => evaluateMuseStatisticsReadiness({
    db, schedulerRegistry, getConnectionStatus, getDiagnostics, fetchPreview, groupId,
    authorization: req.headers.authorization || '', now: nowProvider(),
  });
  router.get('/users', requireKnownAuth, async (req, res) => {
    try {
      const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
      const allowed = getMuseAllowedGroupIds(req.admin);
      if (groupId && !isMuseGroupAllowed(req.admin, groupId)) return res.status(403).json({ code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '群组超出 Token 范围' });
      const users = (await db.getUsers()).filter(user => (!groupId || user.primaryGroupId === groupId) && (!allowed || allowed.includes(user.primaryGroupId))).map(user => ({
        id: user.id,
        name: user.name,
        primaryGroupId: user.primaryGroupId ?? null,
        isRead: Boolean(user.isRead),
        unreadDays: Number(user.unreadDays || 0),
        frozen: Boolean(user.frozen),
        maxUnreadDays: user.maxUnreadDays ?? null,
      }));
      return res.json({ success: true, total: users.length, users });
    } catch {
      return res.status(503).json({ success: false, error: '用户摘要不可用' });
    }
  });
  router.get('/groups', requireKnownAuth, async (req, res) => {
    const allowed = getMuseAllowedGroupIds(req.admin);
    const snapshots = typeof db.listGroupMemberSnapshots === 'function' ? await db.listGroupMemberSnapshots() : [];
    const groups = (snapshots || []).filter(item => !allowed || allowed.includes(item.groupId)).map(item => ({ groupId: item.groupId, groupName: item.groupName || item.groupId }));
    return res.json({ success: true, groups });
  });
  router.get('/capabilities', requireKnownAuth, (req, res) => res.json({
    enabled: isMuseRoleEnabled(), statsSendMode: getMuseStatsSendMode(),
    scope: req.admin?.scope || null, allowedGroupIds: getMuseAllowedGroupIds(req.admin),
    diagnosticsAllowed: hasMuseCapability(req.admin, 'allowDiagnostics'),
    reportEventsReadAllowed: hasMuseCapability(req.admin, 'allowDiagnostics'),
    messageEventsReadAllowed: hasMuseCapability(req.admin, 'allowDiagnostics'),
    messageDispositionWriteAllowed: hasMuseCapability(req.admin, 'allowReadingStateWrite'),
    // 待审最小原文片段已启用（林宏 2027-01-01 批准）：仅未处置待审
    // 条目在 message-events 输出约 80 字掩码片段，访问留审计；
    // 环境变量 MUSE_PENDING_SNIPPET_ENABLED=false 紧急关闭时两字段同 false。
    pendingSnippetEnabled: isPendingSnippetEnabled(),
    pendingSnippetFieldAvailable: isPendingSnippetEnabled(),
    readingStateWriteAllowed: hasMuseCapability(req.admin, 'allowReadingStateWrite'),
    onboardingProposalAllowed: hasMuseCapability(req.admin, 'allowOnboardingProposal'),
    scheduleWriteAllowed: hasMuseCapability(req.admin, 'allowScheduleWrite'),
    devotionalWriteAllowed: hasMuseCapability(req.admin, 'allowDevotionalWrite'),
    devotionalImportAllowed: canImportDevotionalContent(req.admin),
    userDeleteAllowed: false,
    dailyResendAllowed: !getMuseAllowedGroupIds(req.admin) && hasMuseCapability(req.admin, 'allowDailyResend', true),
    logsReadAllowed: !getMuseAllowedGroupIds(req.admin) && hasMuseCapability(req.admin, 'allowLogsRead'),
    whatsappReconnectAllowed: !getMuseAllowedGroupIds(req.admin) && hasMuseCapability(req.admin, 'allowWhatsAppReconnect'),
    onboardingReviewAllowed: !getMuseAllowedGroupIds(req.admin) && hasMuseCapability(req.admin, 'allowOnboardingReview'),
    dailyResendWindow: '04:10+ Asia/Shanghai',
    protectedScheduleIds: PROTECTED_SCHEDULE_IDS, restrictedScheduleIds: RESTRICTED_SCHEDULE_IDS,
    restrictedScheduleAllowedFields: RESTRICTED_SCHEDULE_ALLOWED_FIELDS,
    flexibleScheduleAllowedFields: FLEXIBLE_SCHEDULE_ALLOWED_FIELDS,
    desensitizedUsersEndpoint: '/api/muse/users', contactWriteAllowed: false,
    accuracyGuarantee: false,
  }));
  router.get('/diagnostics', requireKnownAuth, async (req, res) => {
    const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
    if (!isMuseGroupAllowed(req.admin, groupId) || !hasMuseCapability(req.admin, 'allowDiagnostics')) return res.status(403).json({ code: 'MUSE_GROUP_SCOPE_FORBIDDEN' });
    const date = typeof req.query.date === 'string' ? req.query.date : new Date().toISOString().slice(0, 10);
    const diagnostics = await getDiagnostics({ db, date, groupId });
    const pending = await db.listNoKeywordInbox({ groupId, date, status: 'pending', limit: 50 });
    const groupUserIds = new Set((await db.getUsers()).filter(user => user.primaryGroupId === groupId).map(user => String(user.id)));
    const sourceIssues = Array.isArray(diagnostics?.dayHealth?.consistencyIssues) ? diagnostics.dayHealth.consistencyIssues : [];
    const consistencyIssues = sourceIssues.filter(issue => !issue?.userId || groupUserIds.has(String(issue.userId))).map(issue => ({ code: issue?.code || null, type: issue?.type || null, userId: issue?.userId || null, userName: issue?.userName || null, date: issue?.date || null }));
    const dh = diagnostics?.dayHealth || {};
    return res.json({ success: true, groupId, date, dayHealth: { totalRecords: Number(dh.totalRecords || 0), autoDetectedRecords: Number(dh.autoDetectedRecords ?? dh.autoRecords ?? 0), lockedRecords: Number(dh.lockedRecords || 0), consistencyIssues },
      pendingNoKeywordCount: Array.isArray(pending) ? pending.length : 0,
      pendingNoKeywordItems: (Array.isArray(pending) ? pending : []).slice(0, 50).map(item => ({ id: item.id, timestamp: item.timestamp, groupId: item.groupId, reason: item.reason })), limitation: '仅供排错参考，不保证统计完整性' });
  });
  router.get('/report-events', requireKnownAuth, async (req, res) => {
    if (!hasMuseCapability(req.admin, 'allowDiagnostics')) {
      return res.status(403).json({ success: false, code: 'MUSE_REPORT_EVENTS_FORBIDDEN', error: '汇报事件接口未授权' });
    }
    const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
    if (!GROUP_PATTERN.test(groupId)) {
      return res.status(400).json({ success: false, code: 'INVALID_REPORT_EVENTS_QUERY', error: '必须提供有效的 groupId' });
    }
    if (!isMuseGroupAllowed(req.admin, groupId)) {
      return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '群组超出 Token 范围' });
    }
    try {
      const config = (typeof db.getConfig === 'function' ? await db.getConfig() : null) || {};
      const now = nowProvider();
      let targetDate;
      if (req.query.date !== undefined) {
        const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
        targetDate = ISO_DATE_STRICT_PATTERN.test(rawDate) ? normalizeOperationalDateString(rawDate) : null;
      } else {
        targetDate = resolveOperationalDate(normalizeTimestamp(now), config);
      }
      if (!targetDate) {
        return res.status(400).json({ success: false, code: 'INVALID_REPORT_EVENTS_QUERY', error: 'date 必须为有效 YYYY-MM-DD 日期' });
      }
      const [usersRaw, rawRecords, inboxRaw, auditRaw] = await Promise.all([
        db.getUsers(),
        typeof db.getCheckinRecords === 'function' ? db.getCheckinRecords({ chatId: groupId }) : [],
        typeof db.listNoKeywordInbox === 'function' ? db.listNoKeywordInbox({ groupId, date: targetDate, limit: 100 }) : [],
        Promise.resolve().then(() => listAuditLogs({ groupId, limit: 300 })).catch(() => []),
      ]);
      const users = Array.isArray(usersRaw) ? usersRaw : [];
      const userById = new Map(users.map(user => [String(user.id), user]));
      const groupUserIds = new Set(users.filter(user => user.primaryGroupId === groupId).map(user => String(user.id)));
      const records = Array.isArray(rawRecords) ? rawRecords : (Array.isArray(rawRecords?.records) ? rawRecords.records : []);
      const inboxItems = Array.isArray(inboxRaw) ? inboxRaw : [];
      const auditLogs = Array.isArray(auditRaw) ? auditRaw : [];

      const events = [];
      let recordsCoveringDate = 0;

      for (const record of records) {
        if (!record) continue;
        if (record.chatId && record.chatId !== groupId) continue;
        if (!record.chatId && record.userId && !groupUserIds.has(String(record.userId))) continue;
        const dates = expandRecordCoverageDates(record, config);
        const timestampDate = resolveOperationalDate(record.timestamp, config);
        if (!dates.includes(targetDate) && timestampDate !== targetDate) continue;
        const formatted = formatReportEventRecord(record, { targetDate, config, userById, now });
        if (formatted.includesTargetDate) recordsCoveringDate += 1;
        events.push(formatted.event);
      }

      for (const item of inboxItems) {
        if (!item) continue;
        if (item.groupId && item.groupId !== groupId) continue;
        if (item.date && item.date !== targetDate) continue;
        events.push(formatNoKeywordReportEvent(item));
      }

      for (const entry of auditLogs) {
        if (!entry) continue;
        if (entry.groupId && entry.groupId !== groupId) continue;
        if (!entry.groupId && entry.userId && !groupUserIds.has(String(entry.userId))) continue;
        if (resolveOperationalDate(entry.createdAt, config) !== targetDate) continue;
        if (entry.result === 'saved' || entry.result === 'recorded') continue;
        const formatted = formatAuditReportEvent(entry, { userById });
        if (formatted) events.push(formatted);
      }

      events.sort((left, right) =>
        String(left.reportedAt || '').localeCompare(String(right.reportedAt || ''))
        || String(left.eventId || '').localeCompare(String(right.eventId || '')));

      const byParseType = Object.fromEntries(REPORT_PARSE_TYPES.map(type => [type, 0]));
      for (const event of events) {
        const key = Object.hasOwn(byParseType, event.parseType) ? event.parseType : 'other';
        byParseType[key] += 1;
      }

      return res.json({
        success: true,
        groupId,
        date: targetDate,
        summary: {
          totalEvents: events.length,
          recordsCoveringDate,
          byParseType,
        },
        definition: REPORT_EVENTS_DEFINITION,
        events,
      });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_REPORT_EVENTS_UNAVAILABLE', error: '汇报事件查询不可用' });
    }
  });
  // 消息元数据对账：该群该业务日服务器实际收到的每条 WhatsApp 消息，
  // 与审计/入账记录关联分类。只回元数据，绝不回手机号、JID/LID、原始 messageId。
  // 用途：发送统计前核对「实际汇报数 vs 后台入账数」，堵住解析丢弃静默漏记。
  // GET 路由、处置接口校验、statistics/send 服务端发送门共用同一口径，
  // 三组各自按 groupId 独立对账，不串组。待审最小原文片段已启用
  // （林宏 2027-01-01 批准）：仅 GET 路由传 includeSnippet 时，未处置
  // 待审条目带约 80 字掩码 snippet；内部校验（处置/发送门）永不带，
  // 已入账/已处置条目永不带，GET 输出前写访问审计。
  async function evaluateMessageEvents({ groupId, date, includeSnippet = false }) {
      const [configRaw, autoConfigRaw] = await Promise.all([
        typeof db.getConfig === 'function' ? db.getConfig().catch(() => null) : null,
        typeof db.getAutoCheckinConfig === 'function' ? db.getAutoCheckinConfig().catch(() => null) : null,
      ]);
      const config = { ...(configRaw || {}) };
      for (const [key, value] of Object.entries(autoConfigRaw || {})) {
        if (value !== undefined) config[key] = value;
      }
      const now = nowProvider();
      let targetDate;
      if (date !== undefined) {
        const rawDate = typeof date === 'string' ? date.trim() : '';
        targetDate = ISO_DATE_STRICT_PATTERN.test(rawDate) ? normalizeOperationalDateString(rawDate) : null;
      } else {
        targetDate = resolveOperationalDate(normalizeTimestamp(now), config);
      }
      if (!targetDate) {
        throw Object.assign(new Error('date 必须为有效 YYYY-MM-DD 日期'), { code: 'INVALID_MESSAGE_EVENTS_QUERY' });
      }
      if (typeof db.getWhatsAppMessages !== 'function') {
        throw Object.assign(new Error('消息流水查询不可用'), { code: 'MUSE_MESSAGE_EVENTS_UNAVAILABLE' });
      }
      const window = resolveOperationalDayWindow(targetDate, config);
      const utcDayKeys = [...new Set([window.windowStart, window.windowEnd]
        .filter(Number.isFinite)
        .map(ms => new Date(ms).toISOString().slice(0, 10)))];
      const MESSAGE_LIMIT = 2000;
      // 数据源静默失败不得报 complete/balanced：任一路读失败都记 unavailable 进 gate
      const sourceErrors = { records: false, inbox: false, audit: false, dispositions: false };
      const guardSource = (key, promise, fallback) => Promise.resolve(promise)
        .catch(() => { sourceErrors[key] = true; return fallback; });
      const [usersRaw, messagesRaw, rawRecords, inboxRaw, auditBatches, detector, dispositionLedger] = await Promise.all([
        db.getUsers(),
        db.getWhatsAppMessages({
          chatId: groupId,
          fromTimestamp: window.windowStart,
          toTimestamp: window.windowEnd,
          limit: MESSAGE_LIMIT + 1,
        }),
        typeof db.getCheckinRecords === 'function'
          ? guardSource('records', db.getCheckinRecords({ chatId: groupId, throwOnError: true }), [])
          : [],
        typeof db.listNoKeywordInbox === 'function'
          ? guardSource('inbox', db.listNoKeywordInbox({ groupId, date: targetDate, limit: 201, throwOnError: true }), [])
          : [],
        Promise.all(utcDayKeys.map(date => guardSource(
          'audit',
          Promise.resolve().then(() => listAuditLogs({ groupId, date, limit: 1000 })),
          [],
        ))),
        import('../checkin-detector.js').catch(() => null),
        guardSource('dispositions', readDispositionLedger(), { version: 1, entries: {} }),
      ]);
      const dispositionsByEventId = new Map(
        Object.values(dispositionLedger?.entries || {})
          .filter(entry => entry && entry.groupId === groupId && entry.date === targetDate && entry.eventId)
          .map(entry => [String(entry.eventId), entry]),
      );
      const users = Array.isArray(usersRaw) ? usersRaw : [];
      const messagesAll = (Array.isArray(messagesRaw) ? messagesRaw : [])
        .filter(message => message && (!message.chatId || message.chatId === groupId));
      const truncated = messagesAll.length > MESSAGE_LIMIT;
      const messages = messagesAll.slice(0, MESSAGE_LIMIT);
      const records = Array.isArray(rawRecords) ? rawRecords : (Array.isArray(rawRecords?.records) ? rawRecords.records : []);
      const inboxItems = Array.isArray(inboxRaw) ? inboxRaw : [];
      const auditLogs = auditBatches.flat().filter(entry => entry && (!entry.groupId || entry.groupId === groupId));

      const localPart = value => String(value || '').split('@')[0].replace(/\D/gu, '');
      // 姓名可能回退为号码数字，输出前必须脱敏（含带空格/连字符的号码格式）
      const sanitizeSenderName = (value) => {
        if (!value) return null;
        const scrubbed = scrubLogText(value)
          ?.replace(/[０-９]/gu, ch => String(ch.charCodeAt(0) - 0xff10))
          .replace(/\+?\d[\d\s\-./]{6,}\d/gu, '[redacted-phone]')
          .trim();
        return scrubbed || null;
      };
      const userByContact = new Map();
      for (const user of users.filter(item => item.primaryGroupId === groupId)) {
        for (const field of [user.whatsapp_contact_id, user.whatsapp_lid, user.whatsapp_phone, user.phone]) {
          const key = localPart(field);
          if (key && !userByContact.has(key)) userByContact.set(key, user);
        }
      }
      const recordsByMessageId = new Map();
      for (const record of records) {
        if (!record?.messageId) continue;
        const key = String(record.messageId);
        if (!recordsByMessageId.has(key)) recordsByMessageId.set(key, []);
        recordsByMessageId.get(key).push(record);
      }
      // 只选 status=pending（N3）：superseded/processed/dismissed 是已关闭/
      // 已裁决条目，不得把已入账消息判 recorded_partial 永久挡 gate。
      // 旧条目无 status 时 repository normalize 已补 pending，不靠此处兜底。
      const inboxByMessageId = new Map(
        inboxItems
          .filter(item => item?.messageId && item.status === 'pending')
          .map(item => [String(item.messageId), item]),
      );
      const auditByMessageId = new Map();
      for (const entry of auditLogs) {
        if (!entry?.messageId) continue;
        const key = String(entry.messageId);
        const previous = auditByMessageId.get(key);
        if (!previous || String(entry.createdAt || '') >= String(previous.createdAt || '')) {
          auditByMessageId.set(key, entry);
        }
      }
      const editedMessageIds = new Set(
        auditLogs.filter(entry => entry?.phase === 'edit' && entry.messageId).map(entry => String(entry.messageId)),
      );
      const revokedMessageIds = new Set(
        auditLogs.filter(entry => entry?.messageId
          && (entry.phase === 'revoke' || entry.reason === 'message_revoked'))
          .map(entry => String(entry.messageId)),
      );
      // 撤回分类须有汇报证据（白名单）：revoke 审计本身、管理员/闲聊/统计触发
      // 等非汇报审计都不算，闲聊撤回不挡 gate
      const REPORT_AUDIT_REASONS = new Set([
        'invalid_date', 'duplicate', 'parsed_no_event', 'exception',
        'marked_read', 'edit_rebuilt', 'idempotency_check_failed',
        'post_save_state_update_failed',
      ]);
      const hasReportEvidence = (entry) => {
        const details = entry.details || {};
        if ((details.revoked?.length || 0) > 0 || (details.protected?.length || 0) > 0) return true;
        if (entry.phase === 'post_checkin') return true;
        if (entry.phase === 'edit') {
          return entry.reason === 'edit_rebuilt'
            || (details.saved || 0) > 0 || (details.skipped?.length || 0) > 0;
        }
        if (entry.phase === 'event_driven') {
          return (details.saved || 0) > 0
            || (Array.isArray(details.results) && details.results.length > 0)
            || REPORT_AUDIT_REASONS.has(entry.reason);
        }
        return false;
      };
      const revokeEvidenceIds = new Set(
        auditLogs.filter(entry => entry?.messageId && hasReportEvidence(entry))
          .map(entry => String(entry.messageId)),
      );

      const currentBusinessDate = resolveOperationalDate(normalizeTimestamp(now), config);
      const withinRetention = Boolean(currentBusinessDate)
        && targetDate <= currentBusinessDate
        && targetDate >= new Date(
          Date.parse(`${currentBusinessDate}T00:00:00Z`)
            - (MESSAGE_RETENTION_BUSINESS_DAYS - 1) * 24 * 60 * 60 * 1000,
        ).toISOString().slice(0, 10);
      const snippetAllowed = includeSnippet && withinRetention && isPendingSnippetEnabled();

      const events = messages.map((message, messageIndex) => {
        const messageKey = message.id ? String(message.id) : '';
        const text = typeof message.message === 'string' ? message.message : '';
        const keywordHit = detector?.hasKeyword ? Boolean(detector.hasKeyword(text, config)) : null;
        const suspected = detector?.looksLikeCheckinReport
          ? Boolean(detector.looksLikeCheckinReport(text)) : false;
        const linkedRecords = messageKey ? (recordsByMessageId.get(messageKey) || []) : [];
        const appliedRecords = linkedRecords.filter(record => !record.locked && !record.needsAdminReview);
        const audit = messageKey ? auditByMessageId.get(messageKey) : null;
        const auditResults = Array.isArray(audit?.details?.results) ? audit.details.results : [];
        const reasons = [audit?.reason, ...auditResults.map(item => item?.reason)]
          .filter(value => typeof value === 'string' && value);
        const reason = reasons[0] || null;
        const inboxItem = messageKey ? inboxByMessageId.get(messageKey) : null;

        const lockedRecords = linkedRecords.filter(record => record.locked || record.needsAdminReview);
        const revoked = messageKey ? revokedMessageIds.has(messageKey) : false;
        const hasFailure = Boolean(inboxItem)
          || reasons.some(value => /failed|exception|invalid_date|error/iu.test(value));
        const isDuplicate = reasons.some(value => /duplicate|重复/iu.test(value));
        // duplicate 豁免须有佐证：同用户在该群已有 applied 记录覆盖当日，
        // 否则记录可能已被删/在别群，不能报 balanced
        const duplicateCorroborated = isDuplicate && !hasFailure && Boolean(audit?.userId) && records.some(record =>
          String(record.userId) === String(audit.userId)
          && !record.locked && !record.needsAdminReview
          && (record.date === targetDate
            || (Number.isFinite(record.timestamp)
              && record.timestamp >= window.windowStart && record.timestamp <= window.windowEnd)));
        let classification;
        // pending inbox 优先于 recorded/recorded_locked：部分入账（代打卡
        // 一人入账一人未绑定、多行一行入账一行无效）带待审条目时绝不能
        // 报 recorded 放行 gate。有已应用记录记 recorded_partial，
        // 无已应用记录记 pending_*，两者都计入 unrecordedReportLike。
        if (inboxItem && appliedRecords.length > 0) classification = 'recorded_partial';
        else if (inboxItem) classification = inboxItem.type && inboxItem.type !== 'no_keyword'
          ? 'pending_review' : 'pending_no_keyword';
        else if (appliedRecords.length > 0 && (lockedRecords.length > 0 || hasFailure || revoked)) classification = 'recorded_partial';
        else if (appliedRecords.length > 0) classification = 'recorded';
        else if (revoked && (keywordHit || suspected || revokeEvidenceIds.has(messageKey))) classification = 'revoked';
        else if (linkedRecords.length > 0) classification = 'recorded_locked';
        else if (reasons.includes('invalid_date')) classification = 'unrecorded_invalid_date';
        else if (duplicateCorroborated) classification = 'duplicate';
        else if (keywordHit || (keywordHit === null && audit)) classification = 'unrecorded_report_like';
        else if (suspected) classification = 'unrecorded_suspected_report';
        else classification = 'non_report';

        const senderKey = localPart(message.from?.id);
        const senderUser = senderKey ? userByContact.get(senderKey) : null;
        const auditUser = audit?.userId
          ? users.find(item => String(item.id) === String(audit.userId) && item.primaryGroupId === groupId)
          : null;
        const parsedDateRaw = auditResults.find(item => typeof item?.date === 'string')?.date || null;
        const parsedDaysRaw = auditResults
          .find(item => item?.days !== null && item?.days !== undefined && Number.isFinite(Number(item.days)))?.days;
        const rawType = typeof message.raw?.messageType === 'string' ? message.raw.messageType : null;

        const eventId = hashOpaqueId('msg', messageKey || `${groupId}|${message.timestamp ?? ''}|${messageIndex}`);
        const disposition = dispositionsByEventId.get(eventId) || null;
        const handled = isHandledDisposition(disposition);
        // 片段只给未处置待审条目：已入账分类由 buildPendingSnippet
        // 返回 null，已处置在此直接抑制，不留原文出口。
        const snippet = snippetAllowed && !handled
          ? buildPendingSnippet({ classification, text })
          : null;
        return {
          eventId,
          receivedAt: formatBeijingIso(message.timestamp),
          senderName: sanitizeSenderName(senderUser?.name || message.from?.name),
          userId: senderUser?.id ?? null,
          reportedUserId: auditUser?.id ?? null,
          messageType: rawType && /^[a-zA-Z0-9_]{1,40}$/u.test(rawType) ? rawType : (text ? 'text' : 'unknown'),
          keywordHit,
          classification,
          pendingType: inboxItem && /^[a-z][a-z0-9_]{0,63}$/u.test(String(inboxItem.type || ''))
            ? String(inboxItem.type) : null,
          pendingReason: inboxItem && /^[a-z][a-z0-9_]{0,63}$/u.test(String(inboxItem.reason || ''))
            ? String(inboxItem.reason) : null,
          reason: reason ? sanitizeSenderName(reason) : null,
          parsedDate: parsedDateRaw && /^\d{4}-\d{2}-\d{2}$/u.test(parsedDateRaw)
            && normalizeOperationalDateString(parsedDateRaw) === parsedDateRaw ? parsedDateRaw : null,
          parsedDateInvalid: Boolean(parsedDateRaw
            && normalizeOperationalDateString(parsedDateRaw) !== parsedDateRaw),
          parsedDays: parsedDaysRaw === undefined ? null : Number(parsedDaysRaw),
          applied: appliedRecords.length > 0,
          recordCount: linkedRecords.length,
          appliedRecordCount: appliedRecords.length,
          lockedRecordCount: lockedRecords.length,
          edited: messageKey ? editedMessageIds.has(messageKey) : false,
          revoked,
          textLength: text.length,
          handled,
          disposition: publicDisposition(disposition),
          ...(snippet ? { snippet } : {}),
        };
      }).sort((left, right) => String(left.receivedAt || '').localeCompare(String(right.receivedAt || '')));

      const byClassification = {};
      for (const event of events) {
        byClassification[event.classification] = (byClassification[event.classification] || 0) + 1;
      }
      const recorded = byClassification.recorded || 0;
      const recordedPartial = byClassification.recorded_partial || 0;
      const recordedLocked = byClassification.recorded_locked || 0;
      // 门禁口径：unrecordedReportLike 含 locked/partial/pending，==0 才表示
      // 每条汇报类消息都已完整入账（duplicate 除外，其本人已由首条入账）。
      const unrecordedReportLike = recordedPartial + recordedLocked
        + (byClassification.unrecorded_invalid_date || 0)
        + (byClassification.unrecorded_report_like || 0)
        + (byClassification.unrecorded_suspected_report || 0)
        + (byClassification.pending_no_keyword || 0)
        + (byClassification.pending_review || 0)
        + (byClassification.revoked || 0);
      const auditTruncated = auditBatches.some(batch => Array.isArray(batch) && batch.length >= 1000);
      const inboxTruncated = inboxItems.length > 200;
      const detectorAvailable = Boolean(detector?.hasKeyword);
      const handledUnrecorded = events.filter(event =>
        BLOCKING_CLASSIFICATIONS.has(event.classification) && event.handled).length;
      // 直接计数 blocking 且未 handled，不做减法推导，避免分类口径
      // 漂移时减出负数或漏计。
      const unhandledUnrecorded = events.filter(event =>
        BLOCKING_CLASSIFICATIONS.has(event.classification) && !event.handled).length;
      const coverageComplete = !truncated && !auditTruncated && !inboxTruncated
        && withinRetention && detectorAvailable
        && !sourceErrors.records && !sourceErrors.inbox && !sourceErrors.audit
        && !sourceErrors.dispositions;
      return {
        groupId,
        date: targetDate,
        summary: {
          totalReceived: events.length,
          reportLike: recorded + unrecordedReportLike + (byClassification.duplicate || 0),
          recorded,
          recordedPartial,
          recordedLocked,
          unrecordedReportLike,
          handledUnrecorded,
          unhandledUnrecorded,
          appliedRecordCount: events.reduce((sum, event) => sum + event.appliedRecordCount, 0),
          lockedRecordCount: events.reduce((sum, event) => sum + event.lockedRecordCount, 0),
          byClassification,
          gate: {
            balanced: unhandledUnrecorded === 0 && coverageComplete,
            definition: 'balanced=true 要求 unhandledUnrecorded=0（locked/partial/pending 等未入账条目须已入账或已处置落库）、未截断、且在流水保留期内；计数为消息级，代打卡多人消息以 appliedRecordCount/lockedRecordCount 辅助核对人数。',
          },
        },
        coverage: {
          windowStart: formatBeijingIso(window.windowStart),
          windowEnd: formatBeijingIso(window.windowEnd),
          truncated,
          auditTruncated,
          detectorAvailable,
          inboxTruncated,
          recordsUnavailable: sourceErrors.records,
          inboxUnavailable: sourceErrors.inbox,
          auditUnavailable: sourceErrors.audit,
          dispositionsUnavailable: sourceErrors.dispositions,
          withinRetention,
          complete: coverageComplete,
          limitation: `消息流水只留近 ${MESSAGE_RETENTION_BUSINESS_DAYS} 个业务日、审计留 ${AUDIT_RETENTION_DAYS} 天（审计按 UTC 日期文件保留 ${AUDIT_RETENTION_UTC_FILE_DAYS} 个以覆盖业务日边界），超出保留期的日期不完整；未收到服务器的消息不在此列；非文本消息可能未入流水。`,
        },
        events,
      };
  }
  router.get('/message-events', requireKnownAuth, async (req, res) => {
    if (!hasMuseCapability(req.admin, 'allowDiagnostics')) {
      return res.status(403).json({ success: false, code: 'MUSE_MESSAGE_EVENTS_FORBIDDEN', error: '消息对账接口未授权' });
    }
    const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
    if (!GROUP_PATTERN.test(groupId)) {
      return res.status(400).json({ success: false, code: 'INVALID_MESSAGE_EVENTS_QUERY', error: '必须提供有效的 groupId' });
    }
    if (!isMuseGroupAllowed(req.admin, groupId)) {
      return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '群组超出 Token 范围' });
    }
    try {
      const result = await evaluateMessageEvents({
        groupId, date: req.query.date, includeSnippet: true,
      });
      const snippetEventIds = (result.events || [])
        .filter(event => typeof event.snippet === 'string')
        .map(event => event.eventId);
      if (snippetEventIds.length > 0) {
        try {
          await appendSnippetAccessAudit({
            accessedBy: String(req.admin?.name || req.admin?.id || 'muse'),
            groupId,
            date: result.date,
            eventIds: snippetEventIds,
            now: nowProvider(),
          });
        } catch {
          // 审计不可用时不输出任何片段，只回元数据。
          for (const event of result.events || []) delete event.snippet;
          result.snippetAuditUnavailable = true;
        }
      }
      return res.json({ success: true, ...result });
    } catch (error) {
      if (error?.code === 'INVALID_MESSAGE_EVENTS_QUERY') {
        return res.status(400).json({ success: false, code: error.code, error: 'date 必须为有效 YYYY-MM-DD 日期' });
      }
      return res.status(503).json({ success: false, code: 'MUSE_MESSAGE_EVENTS_UNAVAILABLE', error: '消息对账查询不可用' });
    }
  });
  // 未入账处置落库：人工修正与原 message-events 条目关联。
  // handledBy 由服务端按 Token 身份派生，客户端不得自报；批准依据必填，
  // 使账本能回答「谁处置、按什么授权、算式是什么」。registerOnly 只登记
  // 审计不改状态，供补登记部署前已人工修正的条目（须 userId；
  // admin_approved 须 approvalNote）。幂等与并发：claim nonce 所有者
  // 唯一执行，他人 applying 得 409 MUSE_DISPOSITION_IN_PROGRESS；
  // stateApplied 先持久化再写审计，重试只 finalize；failed / stale
  // 未 applied 可改参 supersede（旧记录进 history），不死锁 gate；
  // handled 改参仍 409 MUSE_DISPOSITION_CONFLICT。
  router.post('/message-events/dispositions', requireKnownAuth, async (req, res) => {
    if (!hasMuseCapability(req.admin, 'allowReadingStateWrite')) {
      return res.status(403).json({ success: false, code: 'MUSE_DISPOSITION_FORBIDDEN', error: '未入账处置未授权' });
    }
    const body = req.body || {};
    const allowedKeys = [
      'groupId', 'date', 'eventId', 'userId', 'action', 'payload',
      'correctionDays', 'formulaText', 'reason', 'approvalBasis',
      'approvalNote', 'registerOnly', 'dispositionType',
    ];
    const {
      groupId, date, eventId, userId = null, action = null, payload = {},
      correctionDays = null, formulaText = null, reason, approvalBasis,
      approvalNote = null, registerOnly = false, dispositionType = null,
    } = body;
    const invalid = error => res.status(400).json({ success: false, code: 'INVALID_DISPOSITION_PAYLOAD', error });
    if (!isPlainObject(body) || Object.keys(body).some(key => !allowedKeys.includes(key))) {
      return invalid('请求字段不合法');
    }
    if (typeof groupId !== 'string' || !GROUP_PATTERN.test(groupId)) return invalid('必须提供有效的 groupId');
    if (!isMuseGroupAllowed(req.admin, groupId)) {
      return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '群组超出 Token 范围' });
    }
    if (typeof date !== 'string' || !ISO_DATE_STRICT_PATTERN.test(date)
      || normalizeOperationalDateString(date) !== date) return invalid('date 必须为有效 YYYY-MM-DD 日期');
    if (typeof eventId !== 'string' || !DISPOSITION_EVENT_ID_PATTERN.test(eventId)) {
      return invalid('eventId 必须为 message-events 返回的不透明标识');
    }
    if (userId !== null && (typeof userId !== 'string' || !userId.trim() || userId.length > 128)) return invalid('userId 无效');
    if (action !== null && !DISPOSITION_ACTIONS.has(action)) return invalid('action 无效');
    if (!isPlainObject(payload)) return invalid('payload 必须是对象');
    if (action === 'set_unread_days') {
      if (!Number.isInteger(payload.unreadDays) || payload.unreadDays < 0 || payload.unreadDays > 30
        || Object.keys(payload).some(key => key !== 'unreadDays')) return invalid('set_unread_days 需要 payload.unreadDays 0..30');
    } else if (Object.keys(payload).length > 0) return invalid('该 action 不接受 payload');
    if (typeof registerOnly !== 'boolean') return invalid('registerOnly 必须是布尔值');
    if (dispositionType !== null && !DISPOSITION_TYPES.has(dispositionType)) return invalid('dispositionType 无效');
    let resolvedType;
    if (registerOnly) {
      if (!userId) return invalid('registerOnly/registered 必须提供 userId');
      if (action !== null) return invalid('registerOnly 不得携带 action');
      if (dispositionType !== null && dispositionType !== 'registered') return invalid('registerOnly 的 dispositionType 只能为 registered');
      resolvedType = 'registered';
    } else if (action !== null) {
      if (!userId) return invalid('修正处置必须提供 userId');
      if (dispositionType !== null && dispositionType !== 'corrected') return invalid('带 action 的 dispositionType 只能为 corrected');
      resolvedType = 'corrected';
    } else {
      if (dispositionType !== 'dismissed' && dispositionType !== 'no_action') {
        return invalid('无 action 时 dispositionType 必须为 dismissed 或 no_action');
      }
      resolvedType = dispositionType;
    }
    const needsFormula = resolvedType === 'corrected' || resolvedType === 'registered';
    if (needsFormula && (!Number.isInteger(correctionDays) || correctionDays < 0 || correctionDays > 30)) {
      return invalid('correctionDays 必须是 0..30 整数');
    }
    if (correctionDays !== null && (!Number.isInteger(correctionDays) || correctionDays < 0 || correctionDays > 30)) {
      return invalid('correctionDays 必须是 0..30 整数');
    }
    if (needsFormula && (typeof formulaText !== 'string' || !formulaText.trim() || formulaText.length > 100)) {
      return invalid('formulaText 必填且不超过 100 字');
    }
    if (formulaText !== null && (typeof formulaText !== 'string' || formulaText.length > 100)) return invalid('formulaText 无效');
    if (needsFormula && !formulaText.includes(String(correctionDays))) {
      return invalid('formulaText 须包含 correctionDays 的阿拉伯数字，如 未读6−5=1');
    }
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 200) return invalid('reason 必填且不超过 200 字');
    if (!DISPOSITION_APPROVAL_BASES.has(approvalBasis)) {
      return invalid('approvalBasis 必须为 standing_authorization、admin_approved 或 designated_handler');
    }
    if (approvalNote !== null && (typeof approvalNote !== 'string' || approvalNote.length > 200)) return invalid('approvalNote 无效');
    if (approvalBasis === 'admin_approved'
      && (typeof approvalNote !== 'string' || !approvalNote.trim())) {
      return invalid('approvalBasis=admin_approved 时 approvalNote 必填（注明批准出处）');
    }

    const handledBy = String(req.admin?.name || req.admin?.id || 'muse');
    const fingerprint = createHash('sha256').update(JSON.stringify({
      groupId, date, eventId, userId, action, payload, correctionDays,
      formulaText, reason: reason.trim(), approvalBasis, approvalNote,
      registerOnly, dispositionType: resolvedType,
    })).digest('hex');
    const key = dispositionKey({ date, groupId, eventId });
    const now = nowProvider();

    const conflict = entry => res.status(409).json({
      success: false, code: 'MUSE_DISPOSITION_CONFLICT',
      error: '该条目已有不同参数的处置记录，不静默覆盖',
      disposition: publicDisposition(entry),
    });
    const inProgress = entry => res.status(409).json({
      success: false, code: 'MUSE_DISPOSITION_IN_PROGRESS',
      error: '该条目处置正在执行中，不得并发二次执行；稍后同参数重试或查 message-events',
      disposition: publicDisposition(entry),
    });
    const unavailable = error => res.status(503).json({
      success: false, code: 'MUSE_DISPOSITION_UNAVAILABLE', error,
    });

    let ledger;
    try {
      ledger = await readDispositionLedger();
    } catch {
      return unavailable('处置账本不可用');
    }
    const existing = ledger.entries[key] || null;
    if (existing && isHandledDisposition(existing)) {
      return existing.fingerprint === fingerprint
        ? res.json({ success: true, idempotent: true, disposition: publicDisposition(existing) })
        : conflict(existing);
    }
    if (existing?.status === 'applying' && !isStaleApplying(existing, now)) {
      return inProgress(existing);
    }
    if (existing?.status === 'applying' && existing.stateApplied === true
      && existing.fingerprint !== fingerprint) {
      return conflict(existing);
    }

    let user = null;
    if (userId) {
      user = await db.getUserById(userId).catch(() => null);
      if (!user) return res.status(404).json({ success: false, code: 'USER_NOT_FOUND' });
      if (user.primaryGroupId !== groupId) {
        return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '用户不属于该群组' });
      }
    }

    // 无既有记录、或改参 supersede（failed / stale 未 applied）时，
    // 插入前须复核对账分类；同参重试/接管/finalize 沿用已存分类。
    const needsClassification = !existing || existing.fingerprint !== fingerprint;
    let classification = existing?.classification || null;
    let record = null;
    if (needsClassification) {
      let reconciliation;
      try {
        reconciliation = await evaluateMessageEvents({ groupId, date });
      } catch (error) {
        if (error?.code === 'INVALID_MESSAGE_EVENTS_QUERY') return invalid('date 必须为有效 YYYY-MM-DD 日期');
        return unavailable('消息对账不可用，处置未登记');
      }
      if (!reconciliation.coverage.complete) {
        return unavailable('对账覆盖不完整，处置未登记');
      }
      const event = reconciliation.events.find(item => item.eventId === eventId);
      if (!event) {
        return res.status(404).json({ success: false, code: 'MUSE_DISPOSITION_EVENT_NOT_FOUND', error: '该业务日该群无此 message-events 条目' });
      }
      classification = event.classification;
      const registerable = BLOCKING_CLASSIFICATIONS.has(classification) || classification === 'recorded';
      if (registerOnly ? !registerable : !BLOCKING_CLASSIFICATIONS.has(classification)) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_NOT_REQUIRED',
          error: `条目分类 ${classification} 无需处置`,
        });
      }
      record = {
        dispositionId: randomUUID(),
        eventId, groupId, date, userId, classification,
        dispositionType: resolvedType, status: 'applying',
        registerOnly, action, payload, correctionDays,
        formulaText: formulaText?.trim() || null,
        reason: reason.trim(), approvalBasis,
        approvalNote: approvalNote?.trim() || null,
        handledBy, handledAt: null, claimedAt: now.toISOString(),
        claimNonce: randomUUID(), claimReleased: false,
        stateApplied: false, previousState: null, nextState: null, changed: null,
        auditEntryId: null, fingerprint, history: [],
      };
    }

    let claim;
    try {
      claim = await acquireDispositionClaim(key, { record, fingerprint, handledBy, now });
    } catch {
      // claim 抛错后重读复核：不得凭「条目存在」就继续执行。仅当账本
      // 记录 fingerprint 相同且 claimNonce 正是本次预生成值，才证明
      // 本次插入已落盘且所有权在手，可继续；其余按既有状态返回。
      const reread = await readDispositionLedger().catch(() => null);
      const entry = reread?.entries?.[key] || null;
      if (!entry) return unavailable('处置账本不可用，处置未登记');
      if (entry.status === 'failed') {
        // failed 非执行中：claim 出错后重读见 failed，按可重试语义返
        // 503，请调用方重读后同参重试或改参 supersede，不报 in_progress。
        return unavailable('处置账本状态已变化（failed），请重读后重试');
      }
      if (entry.fingerprint !== fingerprint) {
        return entry.status === 'applying' && !isStaleApplying(entry, now)
          ? inProgress(entry) : conflict(entry);
      }
      if (isHandledDisposition(entry)) {
        return res.json({ success: true, idempotent: true, disposition: publicDisposition(entry) });
      }
      if (!record || entry.claimNonce !== record.claimNonce || entry.status !== 'applying') {
        return inProgress(entry);
      }
      claim = {
        outcome: entry.stateApplied === true ? 'finalize' : 'claimed',
        created: true, entry, claimNonce: entry.claimNonce,
      };
    }
    if (claim.outcome === 'idempotent') {
      return res.json({ success: true, idempotent: true, disposition: publicDisposition(claim.entry) });
    }
    if (claim.outcome === 'in_progress') return inProgress(claim.entry);
    if (claim.outcome === 'conflict') return conflict(claim.entry);
    if (claim.outcome === 'retry' || claim.outcome === 'missing') {
      return unavailable('处置账本状态已变化，请重读后重试');
    }
    if (claim.outcome !== 'claimed' && claim.outcome !== 'finalize') {
      return unavailable('处置账本状态已变化，请重试');
    }

    // 至此本请求是唯一 claim 所有者。entry.handledBy 是状态变更执行者：
    // finalize 接管保留原值，审计 operator 与账本 handledBy 恒一致。
    const entry = claim.entry;
    const { claimNonce } = claim;
    classification = entry.classification;
    let stateResult = entry.stateApplied === true
      ? {
          previousState: entry.previousState ?? null,
          nextState: entry.nextState ?? null,
          changed: entry.changed ?? null,
        }
      : null;

    if (claim.outcome === 'claimed') {
      if (!registerOnly && action !== null) {
        stateResult = await executeReadingStateCommand({
          db, userId, action, payload,
          source: 'muse_message_disposition',
          businessDate: date,
          operator: { operatorId: entry.handledBy, operatorRole: 'muse' },
        }).catch(() => null);
        if (!stateResult?.success) {
          await updateDispositionIfClaim(key, claimNonce, {
            status: 'failed', failedAt: nowProvider().toISOString(), claimReleased: false,
          }).catch(() => {});
          return res.status(400).json({
            success: false, code: 'MUSE_DISPOSITION_STATE_FAILED',
            error: '读经状态修正未成功，处置未计入 gate；可同参数重试，或改参 supersede（旧记录进 history）',
          });
        }
      }
      // 状态变更后先持久化 stateApplied+previous/nextState，再写审计：
      // 此后任何失败/重试都只 finalize，绝不二次执行状态变更。
      let persisted = null;
      try {
        persisted = await updateDispositionIfClaim(key, claimNonce, {
          stateApplied: true,
          previousState: stateResult?.previousState ?? null,
          nextState: stateResult?.nextState ?? null,
          changed: stateResult?.changed ?? null,
          stateAppliedAt: nowProvider().toISOString(),
          updatedAt: nowProvider().toISOString(),
        });
      } catch { /* 下方统一按未持久化处理 */ }
      if (!persisted) {
        return unavailable('处置状态可能已变更但 stateApplied 未能持久化（残余风险：账本未记录已执行，重试可能重复改状态）；不得直接重试，先人工核对账本与当前读经状态，确认后再同参重试');
      }
    }

    let auditEntryId = entry.auditEntryId || null;
    if (userId && !auditEntryId && typeof db.appendReadingStateAuditEntry === 'function') {
      const audit = await db.appendReadingStateAuditEntry({
        userId,
        action: `message_disposition_${resolvedType}`,
        source: 'muse_message_disposition',
        businessDate: date,
        eventId,
        reason: `${formulaText?.trim() || ''} ${reason.trim()} approvalBasis=${approvalBasis}`.trim().slice(0, 300),
        operatorId: entry.handledBy,
        operatorRole: 'muse',
        previousState: stateResult?.previousState ?? null,
        nextState: stateResult?.nextState ?? null,
      }).catch(() => null);
      auditEntryId = audit?.id || null;
      if (auditEntryId) {
        // 先落 auditEntryId 再 finalize，finalize 失败重试不重复写审计。
        await updateDispositionIfClaim(key, claimNonce, {
          auditEntryId, updatedAt: nowProvider().toISOString(),
        }).catch(() => {});
      }
    }

    let finalized = null;
    try {
      finalized = await updateDispositionIfClaim(key, claimNonce, {
        status: registerOnly ? 'registered' : 'handled',
        handledAt: nowProvider().toISOString(),
        auditEntryId,
        claimReleased: false,
      });
    } catch { /* 下方统一释放 claim 供同参 finalize 重试 */ }
    if (!finalized) {
      await updateDispositionIfClaim(key, claimNonce, {
        claimReleased: true, finalizeFailedAt: nowProvider().toISOString(),
      }).catch(() => {});
      return unavailable('处置 finalize 落库失败，状态已修正且已持久化；同参数重试只补登记，不重复改状态');
    }
    await notify({
      title: 'Muse 未入账处置落库',
      message: `${date} ${classification} ${resolvedType} ${formulaText?.trim() || ''} 批准依据 ${approvalBasis}`.trim().slice(0, 200),
      severity: 'warning',
    }).catch(() => {});
    const reconciliation = await evaluateMessageEvents({ groupId, date }).catch(() => null);
    return res.status(claim.created ? 201 : 200).json({
      success: true,
      idempotent: false,
      disposition: publicDisposition(finalized),
      auditRecorded: Boolean(auditEntryId),
      ...(stateResult && action !== null ? {
        previousState: stateResult.previousState,
        nextState: stateResult.nextState,
        changed: stateResult.changed,
      } : {}),
      reconciliation: reconciliation ? {
        unhandledUnrecorded: reconciliation.summary.unhandledUnrecorded,
        handledUnrecorded: reconciliation.summary.handledUnrecorded,
        gate: reconciliation.summary.gate,
      } : null,
    });
  });
  router.post('/reading-state', requireKnownAuth, async (req, res) => {
    const { userId, action, payload = {}, reason } = req.body || {};
    if (!hasMuseCapability(req.admin, 'allowReadingStateWrite')) return res.status(403).json({ code: 'MUSE_READING_STATE_FORBIDDEN' });
    const user = await db.getUserById(userId);
    if (!user) return res.status(404).json({ code: 'USER_NOT_FOUND' });
    if (!isMuseGroupAllowed(req.admin, user.primaryGroupId)) return res.status(403).json({ code: 'MUSE_GROUP_SCOPE_FORBIDDEN' });
    if ((action === 'set_unread_days' && (!Number.isInteger(payload?.unreadDays) || payload.unreadDays < 0 || payload.unreadDays > 30 || Object.keys(payload).some(key => key !== 'unreadDays')))
      || (action !== 'set_unread_days' && Object.keys(payload || {}).length > 0)) return res.status(400).json({ code: 'INVALID_READING_STATE_PAYLOAD' });
    const safePayload = action === 'set_unread_days' ? { unreadDays: payload.unreadDays } : {};
    const result = await executeReadingStateCommand({ db, userId, action, payload: safePayload, source: 'muse_assisted', operator: { operatorId: req.admin?.name || req.admin?.id, operatorRole: 'muse' } });
    if (!result.success) return res.status(400).json({ success: false, ...result });
    await notify({ title: 'Muse 修改西区读经状态', message: `用户 ${user.name}：${String(reason || action).slice(0, 160)}`, severity: 'warning' }).catch(() => {});
    return res.json({ success: true, user: { id: result.user?.id, name: result.user?.name, primaryGroupId: result.user?.primaryGroupId, isRead: result.nextState?.isRead, unreadDays: result.nextState?.unreadDays, frozen: result.nextState?.frozen, maxUnreadDays: result.user?.maxUnreadDays }, previousState: result.previousState, nextState: result.nextState, changed: result.changed });
  });
  router.get('/onboarding-requests', requireKnownAuth, async (req, res) => {
    const data = await readOnboardingRequests();
    return res.json({ success: true, requests: data.filter(item => !getMuseAllowedGroupIds(req.admin) || getMuseAllowedGroupIds(req.admin).includes(item.groupId)).map(maskOnboardingRequest) });
  });
  router.post('/onboarding-requests', requireKnownAuth, async (req, res) => {
    const { groupId, name, phone, whatsappJid, whatsappLid, note } = req.body || {};
    if (!isMuseGroupAllowed(req.admin, groupId) || !name?.trim()) return res.status(400).json({ code: 'MUSE_ONBOARDING_INVALID' });
    const record = { id: randomUUID(), status: 'pending', groupId, name: name.trim(), phone: phone || null, whatsappJid: whatsappJid || null, whatsappLid: whatsappLid || null, note: note || '', requestedBy: req.admin?.name || null, requestedByTokenId: req.admin?.id || null, createdAt: new Date().toISOString() };
    await updateJSON(onboardingPath(), raw => [...raw, record], { defaultValue: [], mode: 0o600, useCache: false });
    await notify({ title: 'Muse 新成员绑定待审核', message: `${record.name} (${groupId})，联系方式 ${maskValue(phone || whatsappJid || whatsappLid || '')}`, severity: 'warning' }).catch(() => {});
    return res.status(202).json({ success: true, request: maskOnboardingRequest(record) });
  });
  router.post('/onboarding-requests/:id/approve', requireKnownAuth, async (req, res) => {
    if (getMuseAllowedGroupIds(req.admin) || !hasMuseCapability(req.admin, 'allowOnboardingReview')) {
      return res.status(403).json({ success: false, code: 'MUSE_ONBOARDING_REVIEW_FORBIDDEN' });
    }
    const result = await approveOnboardingRequest({
      db,
      id: req.params.id,
      reviewer: req.admin?.name || req.admin?.id,
      onLinkUser,
    });
    if (result.statusCode === 200) {
      await notify({
        title: 'Muse 已批准新成员入群申请',
        message: `${result.body?.user?.name || req.params.id} (${result.body?.user?.primaryGroupId || ''})`,
        severity: 'info',
      }).catch(() => {});
    }
    return res.status(result.statusCode).json(result.body);
  });
  router.post('/onboarding-requests/:id/reject', requireKnownAuth, async (req, res) => {
    if (getMuseAllowedGroupIds(req.admin) || !hasMuseCapability(req.admin, 'allowOnboardingReview')) {
      return res.status(403).json({ success: false, code: 'MUSE_ONBOARDING_REVIEW_FORBIDDEN' });
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : '';
    const result = await rejectOnboardingRequest({
      id: req.params.id,
      reviewer: req.admin?.name || req.admin?.id,
      reason,
    });
    if (result.statusCode === 200) {
      await notify({
        title: 'Muse 已驳回新成员入群申请',
        message: `${req.params.id}${reason ? `：${reason}` : ''}`,
        severity: 'info',
      }).catch(() => {});
    }
    return res.status(result.statusCode).json(result.body);
  });
  router.get('/logs', requireKnownAuth, async (req, res) => {
    if (getMuseAllowedGroupIds(req.admin) || !hasMuseCapability(req.admin, 'allowLogsRead')) {
      return res.status(403).json({ success: false, code: 'MUSE_LOGS_FORBIDDEN' });
    }
    const rawCategory = req.query.category === undefined ? 'whatsapp' : String(req.query.category).trim();
    const category = rawCategory || 'whatsapp';
    if (!VALID_LOG_CATEGORIES.has(category)) {
      return res.status(400).json({ success: false, code: 'INVALID_LOG_CATEGORY' });
    }
    const parsedLimit = req.query.limit === undefined ? 40 : Number(req.query.limit);
    const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, Math.trunc(parsedLimit))) : 40;
    try {
      const [rawEntries, rawStatus] = await Promise.all([
        readLogEntries({ category, limit }),
        Promise.resolve().then(() => getConnectionStatus()).catch(() => null),
      ]);
      const matched = (Array.isArray(rawEntries) ? rawEntries : []).filter(entry => matchesLogCategory(entry, category));
      const entries = matched.slice(-limit).reverse().map(projectLogEntry);
      return res.json({
        success: true,
        category,
        whatsappStatus: projectWhatsAppStatus(rawStatus),
        total: matched.length,
        entries,
      });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_LOGS_UNAVAILABLE' });
    }
  });
  router.post('/whatsapp/reconnect', requireKnownAuth, async (req, res) => {
    if (getMuseAllowedGroupIds(req.admin) || !hasMuseCapability(req.admin, 'allowWhatsAppReconnect')) {
      return res.status(403).json({ success: false, code: 'MUSE_WHATSAPP_RECONNECT_FORBIDDEN' });
    }
    let status;
    try {
      status = await getConnectionStatus();
    } catch {
      return res.status(503).json({ success: false, code: 'WHATSAPP_STATUS_UNAVAILABLE' });
    }
    if (status?.connected === true && status?.phase === 'ready_for_send') {
      return res.json({ success: true, alreadyConnected: true, status: projectWhatsAppStatus(status) });
    }
    if (status?.phase === 'qr_ready' || status?.qrReady === true) {
      return res.status(409).json({ success: false, code: 'WHATSAPP_QR_REQUIRED', status: projectWhatsAppStatus(status) });
    }
    if (WHATSAPP_AUTH_INTERVENTION_PATTERN.test(String(status?.lastError || ''))) {
      return res.status(409).json({
        success: false,
        code: 'WHATSAPP_AUTH_INTERVENTION_REQUIRED',
        status: projectWhatsAppStatus(status),
      });
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
    try {
      await reconnectWhatsApp();
      const updatedStatus = await Promise.resolve().then(() => getConnectionStatus()).catch(() => status);
      await notify({
        title: 'Muse 触发 WhatsApp 重连',
        message: reason || 'Muse 请求恢复 WhatsApp 连接',
        severity: 'warning',
      }).catch(() => {});
      return res.json({ success: true, reconnected: true, status: projectWhatsAppStatus(updatedStatus) });
    } catch (error) {
      return res.status(503).json({
        success: false,
        code: 'WHATSAPP_RECONNECT_FAILED',
        error: scrubLogText(error?.message || 'WhatsApp 重连失败'),
      });
    }
  });

  router.put('/devotional-books/:key/content', requireKnownAuth, async (req, res) => {
    if (!canImportDevotionalContent(req.admin)) {
      return res.status(403).json({
        success: false,
        code: 'MUSE_DEVOTIONAL_IMPORT_FORBIDDEN',
        error: '属灵书籍内容导入未授权',
      });
    }

    const bookKey = String(req.params.key || '').trim().toLowerCase();
    if (!DEVOTIONAL_BOOK_KEY_PATTERN.test(bookKey)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_DEVOTIONAL_IMPORT_PAYLOAD',
        error: '书籍 key 无效',
        failedEntries: [],
      });
    }

    if (typeof db.getDevotionalBook !== 'function' || typeof db.saveDevotionalCalendar !== 'function') {
      return res.status(503).json({
        success: false,
        code: 'DEVOTIONAL_IMPORT_UNAVAILABLE',
        error: '属灵书籍内容导入服务暂不可用',
      });
    }

    try {
      const [existingBook, activeBookKey] = await Promise.all([
        db.getDevotionalBook(bookKey),
        typeof db.getActiveDevotionalBookKey === 'function' ? db.getActiveDevotionalBookKey() : Promise.resolve(null),
      ]);
      if (!existingBook) {
        return res.status(404).json({
          success: false,
          code: 'DEVOTIONAL_BOOK_NOT_FOUND',
          error: '书目未登记，禁止通过导入接口新建书目',
        });
      }
      if (existingBook.active === true || (activeBookKey && bookKey === activeBookKey)) {
        return res.status(409).json({
          success: false,
          code: 'ACTIVE_DEVOTIONAL_BOOK_IMPORT_FORBIDDEN',
          error: '禁止直接覆盖当前启用中的属灵书籍，请先导入非启用书目',
        });
      }

      const validated = validateAndNormalizeDevotionalImportPayload(req.body, existingBook, bookKey);
      if (!validated.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_DEVOTIONAL_IMPORT_PAYLOAD',
          error: validated.error,
          failedEntries: validated.failedEntries,
        });
      }

      const { mode, reason, normalizedItems, incomingMonthDays } = validated;
      let resetState = { runtimePath: null, rollbackSnapshot: null, didResetRuntime: false };
      if (mode === 'replace') {
        resetState = await resetRuntimeBookForReplaceIfNeeded(bookKey, existingBook, incomingMonthDays);
      }

      let saveResult;
      try {
        saveResult = await db.saveDevotionalCalendar(bookKey, normalizedItems, {
          overwrite: true,
          defaultYear: 2026,
        });
      } catch (saveError) {
        if (resetState.didResetRuntime && resetState.runtimePath && resetState.rollbackSnapshot !== null) {
          await writeJSON(resetState.runtimePath, resetState.rollbackSnapshot, { useCache: false }).catch(() => {});
        }
        throw saveError;
      }

      const updatedBook = await Promise.resolve()
        .then(() => db.getDevotionalBook(bookKey))
        .catch(() => null);
      const sortedDates = normalizedItems.map(item => item.date).sort();
      const fallbackCoveredDays = countCommonYearCoverage(normalizedItems);
      const totalCount = Number(updatedBook?.contentCount ?? saveResult?.total ?? normalizedItems.length);
      const coveredDayCount = Number(updatedBook?.coveredDayCount ?? fallbackCoveredDays);
      const missingDayCount = Number(updatedBook?.missingDayCount ?? (COMMON_YEAR_MONTH_DAYS.size - coveredDayCount));

      await notify({
        title: 'Muse 导入属灵书籍内容',
        message: `${bookKey} (${mode}, ${normalizedItems.length} 篇)${reason ? `：${reason}` : ''}`,
        severity: 'info',
      }).catch(() => {});

      return res.status(200).json({
        success: true,
        key: bookKey,
        name: String(updatedBook?.name || existingBook?.name || bookKey),
        mode,
        importedCount: normalizedItems.length,
        added: Number(saveResult?.added ?? 0),
        updated: Number(saveResult?.updated ?? 0),
        totalCount,
        coveredDayCount,
        missingDayCount,
        ready: Boolean(updatedBook?.ready ?? (missingDayCount === 0)),
        active: Boolean(updatedBook?.active ?? false),
        coverageStart: updatedBook?.coverageStart ?? sortedDates[0] ?? null,
        coverageEnd: updatedBook?.coverageEnd ?? sortedDates[sortedDates.length - 1] ?? null,
      });
    } catch (error) {
      const mapped = mapDevotionalImportError(error);
      return res.status(mapped.status).json({
        success: false,
        code: mapped.code,
        error: mapped.error,
        ...(mapped.failedEntries ? { failedEntries: mapped.failedEntries } : {}),
      });
    }
  });
  router.get('/daily-message/status', requireKnownAuth, async (req, res) => {
    if (getMuseAllowedGroupIds(req.admin) || !hasMuseCapability(req.admin, 'allowDailyResend', true)) return res.status(403).json({ success: false, code: 'MUSE_DAILY_RESEND_FORBIDDEN' });
    const clock = beijingClock(nowProvider());
    const ledger = await readLedger(dailyResendLedgerPath());
    let whatsappReady = false;
    try { const status = await getConnectionStatus(); whatsappReady = status?.connected === true && status?.phase === 'ready_for_send'; } catch { /* fail closed */ }
    const items = await Promise.all(PROTECTED_SCHEDULE_IDS.map(async id => evaluateDailyMessageStatus({ id, schedulerRegistry, ledger, now: nowProvider(), processStartedAt, whatsappReady })));
    return res.json({ success: true, beijingDate: clock.beijingDate, beijingTime: clock.beijingTime, afterResendWindow: clock.afterResendWindow, whatsappReady, items });
  });
  router.post('/daily-message/resend', requireKnownAuth, async (req, res) => {
    if (getMuseAllowedGroupIds(req.admin) || !hasMuseCapability(req.admin, 'allowDailyResend', true)) return res.status(403).json({ success: false, code: 'MUSE_DAILY_RESEND_FORBIDDEN' });
    const { id, reason } = req.body || {};
    if (!PROTECTED_SCHEDULE_IDS.includes(id) || Object.keys(req.body || {}).some(key => !['id', 'reason'].includes(key)) || (reason !== undefined && (typeof reason !== 'string' || reason.length > 200))) return res.status(403).json({ success: false, code: 'MUSE_DAILY_RESEND_FORBIDDEN' });
    const now = nowProvider(); const clock = beijingClock(now); let whatsappReady = false;
    try { const status = await getConnectionStatus(); whatsappReady = status?.connected === true && status?.phase === 'ready_for_send'; } catch { /* fail closed */ }
    let ledger;
    try { ledger = await readLedger(dailyResendLedgerPath()); } catch { return res.status(503).json({ success: false, code: 'MUSE_DAILY_STATUS_UNAVAILABLE' }); }
    const item = await evaluateDailyMessageStatus({ id, schedulerRegistry, ledger, now, processStartedAt, whatsappReady });
    if (!item.resendEligible) {
      const statusCode = item.blockCode === 'MUSE_DAILY_STATUS_UNAVAILABLE' ? 503 : 409;
      return res.status(statusCode).json({ success: false, code: item.blockCode, item });
    }
    const key = `${clock.beijingDate}|${id}`;
    const existing = await claimSend(dailyResendLedgerPath(), key, now, id);
    if (existing) return res.status(409).json({ success: false, code: 'MUSE_DAILY_ALREADY_RESENT', status: existing.status });
    try {
      const result = await triggerDailyJob(id);
      if (result?.success !== true || (result.status && result.status !== 'success')) throw Object.assign(new Error(result.error || 'scheduler reported failure'), { result });
      await finishSend(dailyResendLedgerPath(), key, { status: 'sent', sentAt: now.toISOString() });
      await notify({ title: 'Muse 已补发每日消息', message: `${id} ${clock.beijingDate} ${clock.beijingTime} ${reason || ''}`.trim(), severity: 'warning' }).catch(() => {});
      return res.json({ success: true, id, beijingDate: clock.beijingDate, beijingTime: clock.beijingTime });
    } catch {
      await finishSend(dailyResendLedgerPath(), key, { status: 'failed_manual_review', failedAt: now.toISOString() }).catch(() => {});
      await notify({ title: 'Muse 每日消息补发结果待核查', message: `${id} 状态未知，请人工核查，禁止自动重试`, severity: 'error' }).catch(() => {});
      return res.status(503).json({ success: false, code: 'MUSE_DAILY_RESEND_UNCERTAIN' });
    }
  });
  router.get('/statistics/readiness', requireKnownAuth, async (req, res) => {
    const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
    if (!GROUP_PATTERN.test(groupId)) return res.status(400).json({ error: '必须提供有效的 groupId' });
    if (!isMuseGroupAllowed(req.admin, groupId)) return res.status(403).json({ code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '群组超出 Token 范围' });
    try {
      return res.json({ success: true, mode: getMuseStatsSendMode(), ...await evaluate(req, groupId) });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_STATS_CHECK_FAILED', error: '统计核验不可用，不得发送' });
    }
  });
  router.post('/statistics/send', requireKnownAuth, async (req, res) => {
    if (getMuseStatsSendMode() !== 'gated') {
      return res.status(403).json({ success: false, code: 'MUSE_STATS_SEND_DISABLED', error: 'Muse 统计群发尚未开放' });
    }
    const { groupId, previewHash } = req.body || {};
    if (!isMuseGroupAllowed(req.admin, groupId)) return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN' });
    if (typeof groupId !== 'string' || !GROUP_PATTERN.test(groupId)
      || typeof previewHash !== 'string' || !/^[a-f0-9]{64}$/u.test(previewHash)
      || Object.keys(req.body).some(key => !['groupId', 'previewHash'].includes(key))) {
      return res.status(400).json({ success: false, code: 'INVALID_MUSE_STATS_REQUEST' });
    }
    try {
      const readiness = await evaluate(req, groupId);
      // 服务端发送门（第三阶段）：当日 message-events 对账存在未入账
      // 未处置条目即拒绝，不依赖调用方自觉先查 gate。已处置不挡；
      // 对账覆盖不完整同样 fail-closed。previewHash 口径不变。
      let reconciliation = null;
      try {
        reconciliation = await evaluateMessageEvents({ groupId, date: readiness.businessDate });
      } catch { /* 对账不可用不得放行 */ }
      if (!reconciliation || !reconciliation.coverage.complete) {
        await notify({ title: 'Muse 统计发送已拦截', message: 'MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE', severity: 'error' }).catch(() => {});
        return res.status(503).json({
          success: false, code: 'MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE',
          error: '当日消息对账不可用或覆盖不完整，不得发送',
          groupId, businessDate: readiness.businessDate,
        });
      }
      if (reconciliation.summary.unhandledUnrecorded > 0) {
        await notify({ title: 'Muse 统计发送已拦截', message: 'MUSE_SEND_BLOCKED_UNRECORDED', severity: 'error' }).catch(() => {});
        return res.status(409).json({
          success: false, code: 'MUSE_SEND_BLOCKED_UNRECORDED',
          error: '存在未入账未处置汇报条目，处置落库后方可发送',
          groupId, businessDate: readiness.businessDate,
          unhandledUnrecorded: reconciliation.summary.unhandledUnrecorded,
          handledUnrecorded: reconciliation.summary.handledUnrecorded,
          gate: reconciliation.summary.gate,
        });
      }
      if (!readiness.ready || readiness.previewHash !== previewHash) {
        const code = readiness.ready ? 'MUSE_STATS_HASH_MISMATCH' : 'MUSE_STATS_NOT_READY';
        await notify({ title: 'Muse 统计发送已拦截', message: code, severity: 'error' }).catch(() => {});
        return res.status(409).json({ success: false, code, checks: readiness.checks });
      }
      const file = ledgerPath();
      const key = readiness.businessDate + '|' + groupId;
      const existing = await claimSend(file, key, nowProvider(), previewHash);
      if (existing) return res.status(409).json({ success: false, code: 'MUSE_STATS_ALREADY_SENT', status: existing.status });
      try {
        await sendStats({ groupId, text: readiness.text, mentionedJids: readiness.mentionedJids });
        await finishSend(file, key, { status: 'sent', sentAt: nowProvider().toISOString() });
      } catch {
        // 包括发送后落盘失败：不确定是否已送达，不得自动删除记录或重试。
        await finishSend(file, key, { status: 'failed_manual_review', failedAt: nowProvider().toISOString() }).catch(() => {});
        await notify({ title: 'Muse 统计发送结果待核查', message: '已锁定本业务日发送，请人工核对，禁止自动重试', severity: 'error' }).catch(() => {});
        return res.status(503).json({ success: false, code: 'MUSE_STATS_DELIVERY_UNCERTAIN' });
      }
      return res.json({ success: true, groupId, businessDate: readiness.businessDate, previewHash });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_STATS_CHECK_FAILED', error: '发送检查或账本不可用' });
    }
  });
  return router;
}
// [MUSE-ROLE] END
