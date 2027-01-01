// [MUSE-ROLE] BEGIN: 受限操作与保守的统计发送检查；不承诺统计绝对准确。
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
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
// mapper 与 gate 共用已知叶类型闭集（第九轮 R8-P1-1 类型
// 对齐）：mapper 判 no_text 的类型 gate 不再整日误挡，
// 编辑为空的文本类型带 edited 标记同样合法。
import { KNOWN_WHATSAPP_LEAF_KEYS } from '../../api/whatsapp-enhanced/message-event-mapper.js';
import { messageFailureEvidencePath } from '../message-failure-evidence.js';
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
// 未入账处置账本（第三阶段 + Astra 补审整改）：人工修正与原
// message-events 条目关联落库。关联键为业务日|群|eventId|成员
// （eventId 是原始 messageId 的不透明哈希，原始 messageId 永不落
// 账本、永不回接口；多人汇报逐人一条处置，全部完成才解除阻塞；
// 无成员的 dismissed/no_action 用 * 键）。账本按群分区存储
// （muse-message-dispositions.<群哈希>.json，600 权限），单区损坏
// 只 fail-closed 本区、不阻断他区；旧全群账本
// muse-message-dispositions.json 只读兼容合并（生产两条已登记
// 处置继续有效），首次写入本区时把本区旧条目迁入分区文件，旧
// 文件保留不删作备份。保留 365 天独立定时清理（主记录与 history
// 快照分别到期）。处置绑定消息版本摘要：编辑/撤回/入账结果变化
// 后旧处置失效、保留历史并重新阻塞，旧修正不自动冲销、标
// requiresManualStateReview 交人工核对。gate 只认版本仍匹配的
// status=handled/registered 处置。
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
export const DISPOSITION_CLAIM_STALE_MS = 5 * 60 * 1000;
const DISPOSITION_STATUSES = new Set(['applying', 'handled', 'registered', 'failed', 'uncertain']);
const DISPOSITION_FINALIZE_STAGES = new Set(['state_applied', 'audit_pending', 'ready_to_finalize']);
const DISPOSITION_ATTEMPT_LIMIT = 10;
const DISPOSITION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

function dispositionDataDir() {
  return path.resolve(process.env.DATA_DIR || 'data');
}
function legacyDispositionsPath() {
  return path.join(dispositionDataDir(), 'muse-message-dispositions.json');
}
function dispositionGroupHash(groupId) {
  return createHash('sha256').update(String(groupId)).digest('hex').slice(0, 16);
}
function dispositionsPath(groupId) {
  return path.join(
    dispositionDataDir(),
    `muse-message-dispositions.${dispositionGroupHash(groupId)}.json`,
  );
}
function dispositionKey({ date, groupId, eventId, userId = null, unresolvedMemberRef = null }) {
  const base = `${date}|${groupId}|${eventId}|${userId ? `u:${userId}` : '*'}`;
  // 未解析成员逐个确认（双模第三轮 P0-4）：同一 userId 确认多个
  // 未解析成员时按不透明 ref 分键，一条终态只解除一个未解析成员。
  return unresolvedMemberRef ? `${base}|m:${unresolvedMemberRef}` : base;
}
function parseDispositionKey(key) {
  const parts = String(key || '').split('|');
  if (parts.length === 3) {
    // 旧格式 业务日|群|eventId（成员未分键），只读兼容。
    return { date: parts[0], groupId: parts[1], eventId: parts[2], userId: null, legacy: true };
  }
  if (parts.length === 4 || parts.length === 5) {
    return {
      date: parts[0], groupId: parts[1], eventId: parts[2],
      userId: parts[3].startsWith('u:') ? parts[3].slice(2) : null,
      unresolvedMemberRef: parts.length === 5 && parts[4].startsWith('m:')
        ? parts[4].slice(2) : null,
      legacy: false,
    };
  }
  return null;
}
function requireDispositionEntry(entry, key, groupId) {
  const parsed = parseDispositionKey(key);
  if (!parsed || parsed.groupId !== groupId
    || !entry || typeof entry !== 'object' || Array.isArray(entry)
    || !DISPOSITION_STATUSES.has(entry.status)
    || (entry.groupId !== undefined && entry.groupId !== groupId)
    || (entry.eventId !== undefined && entry.eventId !== parsed.eventId)
    || (entry.date !== undefined && entry.date !== parsed.date)) {
    throw Object.assign(new Error('未入账处置账本记录无效'), { code: 'DISPOSITION_LEDGER_MALFORMED' });
  }
  return entry;
}
// 分区账本结构校验：只校验本区文件；他区损坏不进入本区校验。
function requireDispositionPartition(raw, groupId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)
    || (raw.groupId !== undefined && raw.groupId !== groupId)) {
    throw Object.assign(new Error('未入账处置账本损坏'), { code: 'DISPOSITION_LEDGER_MALFORMED' });
  }
  for (const [key, entry] of Object.entries(raw.entries)) {
    requireDispositionEntry(entry, key, groupId);
  }
  return raw.entries;
}
// 旧全群账本只读兼容：只取本群条目并只校验本群条目，他区坏记录
// 不阻断本区；旧文件整体非对象/entries 非对象时无法分区判定，
// 按损坏 fail-closed（生产旧账本结构正常）。
function legacyEntriesForGroup(raw, groupId) {
  // raw 为文件实际内容（缺失已由调用方区分）：null/非对象是损坏。

  if (typeof raw !== 'object' || Array.isArray(raw)
    || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) {
    throw Object.assign(new Error('未入账处置旧账本损坏'), { code: 'DISPOSITION_LEDGER_MALFORMED' });
  }
  const entries = {};
  for (const [key, entry] of Object.entries(raw.entries)) {
    const parsed = parseDispositionKey(key);
    // 键不可解析的条目无法判定归属群（双模第四轮 C-P1-3）：
    // 静默跳过可能把已执行处置丢出 gate，fail-closed 抛错；
    // 已迁移群不读旧文件，不受影响。
    if (!parsed) {
      throw Object.assign(new Error('未入账处置旧账本记录键无效'), { code: 'DISPOSITION_LEDGER_MALFORMED' });
    }
    if (parsed.groupId !== groupId) continue;
    requireDispositionEntry(entry, key, groupId);
    entries[key] = entry;
  }
  return entries;
}
function mergeDispositionEntries(legacyEntries, partitionEntries) {
  // 分区条目优先（迁移后以分区为准），旧账本只补未迁移条目。
  return { ...legacyEntries, ...partitionEntries };
}
// 文件缺失与文件内容为 JSON null 严格区分（双模第二轮 C-P1-3）：
// 缺失返回 {exists:false}，内容 null 是结构损坏、校验时抛错，
// 不得当空账本放行。
async function readJsonFileState(file) {
  try {
    return { exists: true, value: JSON.parse(await fs.readFile(file, 'utf8')) };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, value: null };
    throw error;
  }
}
function readJsonFileStateSync(file) {
  try {
    return { exists: true, value: JSON.parse(fsSync.readFileSync(file, 'utf8')) };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, value: null };
    throw error;
  }
}
// 旧共享账本迁移完成标记（C-P1-3）：分区首次写入时把本区旧条目
// 迁入并落 legacyMigrationComplete，此后本区不再在线读旧文件，
// 旧文件整体损坏只影响尚未迁移的群、不再全群阻断。旧文件保留
// 不删作备份；标记后旧文件新增条目（旧代码回滚写入）不再合并，
// 回滚部署须先清除标记（见运维手册）。
function partitionMigrationComplete(raw) {
  return isPlainObject(raw) && raw.legacyMigrationComplete === true;
}
// 读路径标注来源键（第六轮 R6-P0-1）：_ledgerKey 只存在于读
// 副本供旧迁移出处判定，写路径（updateDispositionLedger）不
// 标注、不落盘；history 快照不标注。
function annotateLedgerKeys(entries) {
  return Object.fromEntries(Object.entries(entries || {})
    .map(([key, entry]) => [key, entry && typeof entry === 'object'
      ? { ...entry, _ledgerKey: key } : entry]));
}
async function readDispositionLedger(groupId) {
  const partitionState = await readJsonFileState(dispositionsPath(groupId));
  const partitionEntries = partitionState.exists
    ? requireDispositionPartition(partitionState.value, groupId) : {};
  if (partitionMigrationComplete(partitionState.value)) {
    return { version: 2, groupId, entries: annotateLedgerKeys(partitionEntries) };
  }
  const legacyState = await readJsonFileState(legacyDispositionsPath());
  const entries = mergeDispositionEntries(
    legacyState.exists ? legacyEntriesForGroup(legacyState.value, groupId) : {},
    partitionEntries,
  );
  return { version: 2, groupId, entries: annotateLedgerKeys(entries) };
}
// 同步读（状态提交层 guard 在事务内校验 claim 所有权用）。
function readDispositionLedgerSync(groupId) {
  const partitionState = readJsonFileStateSync(dispositionsPath(groupId));
  const partitionEntries = partitionState.exists
    ? requireDispositionPartition(partitionState.value, groupId) : {};
  if (partitionMigrationComplete(partitionState.value)) {
    return { version: 2, groupId, entries: annotateLedgerKeys(partitionEntries) };
  }
  const legacyState = readJsonFileStateSync(legacyDispositionsPath());
  const entries = mergeDispositionEntries(
    legacyState.exists ? legacyEntriesForGroup(legacyState.value, groupId) : {},
    partitionEntries,
  );
  return { version: 2, groupId, entries: annotateLedgerKeys(entries) };
}
// 分区写：updateJSON 同文件串行即本区文件锁；mutator 看到旧账本
// 合并视图，写回时本区旧条目一并迁入分区文件并落迁移完成标记
// （旧文件保留不删）。标记后写路径同样不再读旧文件。
async function updateDispositionLedger(groupId, mutator) {
  let outcome;
  await updateJSON(dispositionsPath(groupId), async raw => {
    const partitionEntries = requireDispositionPartition(raw, groupId);
    let merged = partitionEntries;
    if (!partitionMigrationComplete(raw)) {
      const legacyState = await readJsonFileState(legacyDispositionsPath());
      merged = mergeDispositionEntries(
        legacyState.exists ? legacyEntriesForGroup(legacyState.value, groupId) : {},
        partitionEntries,
      );
    }
    const quarantined = Array.isArray(raw?.quarantined) ? raw.quarantined : [];
    const result = mutator({ entries: merged, quarantined });
    outcome = result?.outcome;
    if (!result || result.noChange) return JSON_NO_CHANGE;
    return {
      version: 2,
      groupId,
      legacyMigrationComplete: true,
      legacyMigratedAt: raw?.legacyMigratedAt || new Date().toISOString(),
      entries: result.entries,
      ...(result.quarantined?.length ? { quarantined: result.quarantined } : {}),
    };
  }, {
    defaultValue: { version: 2, groupId, entries: {} },
    mode: 0o600,
    useCache: false,
  });
  return outcome;
}
// 旧共享账本一次性迁移（双模第三轮 C-P1-3）：把旧文件内每个群的
// 条目迁入各自分区并落迁移标记，之后旧文件整体损坏不再跨群阻断
// 任何已迁移群。旧文件不存在/损坏时跳过并记录（未迁移群读路径仍
// fail-closed，只阻断自身）。路由构建时触发，幂等可重跑。
export async function migrateLegacyDispositionLedger({ knownGroupIds = [] } = {}) {
  let legacyState;
  try {
    legacyState = await readJsonFileState(legacyDispositionsPath());
  } catch (error) {
    console.error('旧处置账本迁移读取失败（未迁移群仍 fail-closed）:', error?.code || error?.message || error);
    return { migratedGroups: [], failed: true };
  }
  if (!legacyState.exists) {
    // 无旧文件不预先落标记：旧文件日后出现（回滚写入）时仍
    // 在线合并读，不静默丢弃；已知群隔离在旧文件存在时完成。
    return { migratedGroups: [], failed: false };
  }
  let groupIds;
  try {
    if (!isPlainObject(legacyState.value)
      || !isPlainObject(legacyState.value.entries)) {
      throw Object.assign(new Error('旧账本结构损坏'), { code: 'DISPOSITION_LEDGER_MALFORMED' });
    }
    const parsedKeys = Object.keys(legacyState.value.entries)
      .map(key => parseDispositionKey(key));
    // 存在不可解析键时无法证明已知群无旧条目，不落迁移标记
    // 静默丢弃；整体 fail-closed 待人工核对（C-P1-3）。
    if (parsedKeys.some(parsed => !parsed)) {
      throw Object.assign(new Error('旧账本记录键无效'), { code: 'DISPOSITION_LEDGER_MALFORMED' });
    }
    groupIds = [...new Set([
      ...parsedKeys.map(parsed => parsed.groupId),
      // 已知群即使旧文件无条目也落标记，隔离后续旧文件损坏。
      ...knownGroupIds.filter(id => GROUP_PATTERN.test(id || '')),
    ])];
  } catch (error) {
    console.error('旧处置账本迁移跳过（结构损坏）:', error?.code || error?.message || error);
    return { migratedGroups: [], failed: true };
  }
  const migratedGroups = [];
  const failedGroups = [];
  for (const groupId of groupIds) {
    try {
      // updateDispositionLedger 写回即合并旧条目+落迁移标记。
      await updateDispositionLedger(groupId, ({ entries, quarantined }) => ({
        entries, quarantined, outcome: true,
      }));
      migratedGroups.push(groupId);
    } catch (error) {
      // 同轮部分失败（第十轮 C-P1-3）：已迁移群保留迁移
      // 结果，失败群逐个记录，返回 failed:true 供调用方
      // 跳过清理；失败群读路径仍 fail-closed 只阻断自身。
      failedGroups.push(groupId);
      console.error('旧处置账本分区迁移失败:', groupId, error?.code || error?.message || error);
    }
  }
  return {
    migratedGroups,
    failedGroups,
    failed: failedGroups.length > 0,
  };
}
// 处置执行互斥锁（双模第二轮 C-P0-3）：claim 接管/核实、状态
// 提交（guard 在 SQLite 同步事务内）、审计与 finalize 全程在同一
// 把进程内锁内串行，B 的接管写不可能落在 A 过 guard 与提交之间。
// 前提与既有 updateJSON 队列一致：单进程部署；多进程部署前须改
// 跨进程锁。锁无独立租约/墙钟过期（第九轮 C-P0-3 明示）：
// 持有者不释放则等待者超时拒绝，绝不自动夺锁；POST 与清理
// 两处释放点均在 finally（见 releaseDispositionLock/releaseLock）。
// 等待超时返回 null，调用方按 in_progress 拒绝不排队
// 无限等待（执行方挂死时不拖死后续处置请求）。
const dispositionLockTails = new Map();
// 锁实现全貌（第十轮 C-P0-3、第十一轮完整函数体
// tail/release/timer 证据展示）：进程内 Promise 链
// 互斥，持有方无墙钟租约、无定时自动释放、无夺锁——
// timeoutMs 只约束等待者排队时长，超时等待者放弃并
// 返回 null，持有者继续持有至主动 release。两处调用
// 方（POST handler、pruneDispositionLedgers）均在
// finally 中 release（见 releaseDispositionLock() 与
// releaseLock?.()），异常退出同样释放。
export async function acquireDispositionExecutionLock(groupId, { timeoutMs = 30000 } = {}) {
  const key = String(groupId);
  const previous = dispositionLockTails.get(key) || Promise.resolve();
  let releaseCurrent;
  const current = new Promise(resolve => { releaseCurrent = resolve; });
  const tail = previous.then(() => current);
  dispositionLockTails.set(key, tail);
  // 尾巴真正结算后才清理 Map 项：等待者超时放弃排队时，前序持有者
  // 可能仍在执行，绝不能删除其锁依赖（双模第三轮 P0-6），否则第三
  // 请求会拿到已完成 previous 与持有者并发。超时者只释放自己的占位，
  // tail 仍串在前序之后，后续等待者继续等前序释放。
  tail.then(() => {
    if (dispositionLockTails.get(key) === tail) dispositionLockTails.delete(key);
  });
  // 等待者超时计时器：只决定等待者是否放弃排队，
  // 绝不释放或夺取持有者的锁（无租约语义）。
  let timer = null;
  const acquired = await Promise.race([
    previous.then(() => true),
    new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
  ]);
  if (timer) clearTimeout(timer);
  if (!acquired) {
    // 超时放弃排队：只释放自己的占位，不删除 Map 中的 tail——
    // tail 仍依赖未释放的前序持有者，删除即破坏互斥（P0-6）。
    releaseCurrent();
    return null;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseCurrent();
  };
}
// messageVersion 密钥（双模第二轮 S-P0-1 残余）：HMAC 密钥落
// DATA_DIR 600 文件、首次生成后复用，公开的 messageVersion 不再
// 是无盐原文摘要，候选文本无法离线确认。密钥丢失/轮换会使既有
// boundMessageVersion 全部 stale、gate fail-closed 待重处置，
// 不静默放行。环境变量可注入（测试/托管密钥），不回接口。
let messageVersionSecretCache = null;
function messageVersionSecret() {
  const fromEnv = process.env.MUSE_MESSAGE_VERSION_SECRET;
  if (typeof fromEnv === 'string' && fromEnv.length >= 16) return fromEnv;
  const file = path.join(dispositionDataDir(), 'muse-message-version-secret');
  if (messageVersionSecretCache?.file === file) return messageVersionSecretCache.secret;
  let secret = null;
  try {
    secret = fsSync.readFileSync(file, 'utf8').trim();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (secret !== null && secret.length < 32) {
    // 密钥文件存在但为空/过短：沿用弱密钥会使 messageVersion 可离线
    // 确认，fail-closed 报错待人工修复，不静默重建使存量版本全失效。
    throw Object.assign(new Error('message version secret file malformed'), {
      code: 'MUSE_MESSAGE_VERSION_SECRET_MALFORMED',
    });
  }
  if (!secret) {
    secret = randomBytes(32).toString('hex');
    fsSync.mkdirSync(dispositionDataDir(), { recursive: true });
    try {
      fsSync.writeFileSync(file, secret, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      secret = fsSync.readFileSync(file, 'utf8').trim();
    }
  }
  messageVersionSecretCache = { file, secret };
  return secret;
}
function computeMessageVersion(payload) {
  return createHmac('sha256', messageVersionSecret())
    .update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}
function isHandledDisposition(entry) {
  return entry?.status === 'handled' || entry?.status === 'registered';
}
// 处置是否仍绑定当前消息版本：新处置比对版本摘要；旧处置无摘要
// 时退而比对分类与撤回状态（迁移兼容，编辑改天数但分类不变的
// 旧处置无法侦测，属已披露残余，见回报 deferred）。
// 无 userId 旧登记归属证明（第九轮 R6-P0-1）：条目缺
// userId 时，只有其 fingerprint 能以当前恰单成员为
// userId 按现行全字段口径重算命中，才证明原登记确实
// 指向该成员（成员替换时 fingerprint 不命中）；无证明
// 一律不覆盖，须管理员逐成员确认受控恢复。
export function legacyEntryProvenMemberId(entry, members) {
  if (entry?.userId) return String(entry.userId);
  if (!Array.isArray(members) || members.length !== 1
    || typeof entry?.fingerprint !== 'string') return null;
  const memberId = String(members[0]);
  let formula = entry.formula || null;
  if (!formula && typeof entry.formulaText === 'string') {
    const match = /^未读(\d+)[−-](\d+)=(\d+)$/u
      .exec(entry.formulaText.trim());
    if (match) {
      formula = {
        previousUnreadDays: Number(match[1]),
        completedDays: Number(match[2]),
        nextUnreadDays: Number(match[3]),
        kind: Number(match[2]) === 1 ? 'today_read' : 'backfill',
      };
    }
  }
  const recomputed = createHash('sha256').update(JSON.stringify({
    groupId: entry.groupId, date: entry.date, eventId: entry.eventId,
    userId: memberId, action: entry.action ?? null,
    payload: entry.payload ?? {},
    correctionDays: entry.correctionDays ?? null,
    formulaText: typeof entry.formulaText === 'string'
      ? entry.formulaText.trim().replace(/-/gu, '−') : null,
    formula,
    reason: String(entry.reason || '').trim(),
    approvalBasis: entry.approvalBasis,
    approvalNote: entry.approvalNote?.trim() || null,
    registerOnly: entry.registerOnly ?? false,
    dispositionType: entry.dispositionType ?? 'corrected',
    memberConfirmation: entry.memberConfirmation ?? false,
    linkedDispositionId: entry.linkedDispositionId ?? null,
    unresolvedMemberRef: entry.unresolvedMemberRef ?? null,
  })).digest('hex');
  return recomputed === entry.fingerprint ? memberId : null;
}
function dispositionMatchesEvent(entry, event) {
  if (!isHandledDisposition(entry)) return false;
  if (entry.boundMessageVersion) {
    // 存量版本兼容（双模第四轮 N-P0-3、第五轮跨时代不降级）：
    // 候选带时代标记。已知绑定时代只认该时代候选；存量未知
    // 时代时，较弱时代候选不得掩盖较强时代已能侦测的变化——
    // raw 编辑/撤回标记出现时只有 era>=3 候选可命中（era1/2
    // 只看审计编辑/撤回，命中不证明未编辑）；当前有未解析
    // 成员时 era<4 候选只绑数量，须处置本身带当前 ref 集合内
    // 的 unresolvedMemberRef 才认（era3 存量绑 ref），无 ref
    // 存量确认在身份替换时不沿用、fail-closed 变 stale 待重处置。
    const candidates = [
      { era: 4, version: event.messageVersion },
      ...(Array.isArray(event._candidateMessageVersions)
        ? event._candidateMessageVersions.map(candidate => (
          typeof candidate === 'string'
            ? { era: 0, version: candidate } : candidate))
        : []),
    ].filter(candidate => candidate?.version);
    const boundEra = Number.isInteger(entry.boundMessageVersionEra)
      ? entry.boundMessageVersionEra : null;
    const rawOnlyChange = (event.edited && !event._editedAuditOnly)
      || (event.revoked && !event._revokedAuditOnly);
    const unresolvedRefs = Array.isArray(event.unresolvedMemberRefs)
      ? event.unresolvedMemberRefs : [];
    return candidates.some(candidate => {
      if (candidate.version !== entry.boundMessageVersion) return false;
      if (boundEra !== null && candidate.era !== boundEra) return false;
      if (candidate.era === 4) return true;
      // 已知旧时代同样执行 raw/ref 保护（第六轮 C-P0-4/N-P0-3）：
      // 显式 era1-3 标记不得绕过较强时代已能侦测的变化。
      if (rawOnlyChange && candidate.era < 3) return false;
      if (unresolvedRefs.length > 0
        && !unresolvedRefs.includes(entry.unresolvedMemberRef)) return false;
      return true;
    });
  }
  // 旧无版本处置收紧（双模第二轮 C-P0-1）：编辑/撤回证据出现即
  // 失效，不因同分类沿用；成员须精确匹配（无 userId 的旧终态
  // 不得通配有成员事件，见 handled 口径）。
  if (event.edited || event.revoked) return false;
  // 旧补登记兼容分层（第六轮 R6-P0-1、第七轮 R7-P1-1）：
  // 强兼容只认旧三段键迁移、无版本、stateApplied=true 的
  // registerOnly，且当前分类仍为阻塞类或审计缺失漂移的
  // non_report——当前已 recorded/duplicate（自动入账证据
  // 出现）时旧人工登记不再匹配，防人工修正与自动入账叠加
  // 被掩盖，stale 残留待冲销/核对。成员严格归属：有 userId
  // 须在当前成员集合内（集合为空且分类未入账时认登记自身
  // 身份，审计缺失无法复核成员）；无 userId 只认恰单成员
  // 事件，零成员不归属任何人。
  if (isLegacyMigratedRegisterOnly(entry)) {
    if (!BLOCKING_CLASSIFICATIONS.has(event.classification)
      && event.classification !== 'non_report') return false;
    const members = Array.isArray(event.memberUserIds) ? event.memberUserIds : [];
    // 严格身份（第八轮 R6-P0-1、第九轮无 userId 收紧）：
    // 有 userId 必须在当前成员集合内；无 userId 只认
    // fingerprint 绑定当前恰单成员的归属证明，无证明不
    // 覆盖（成员替换不命中），须管理员确认受控恢复。
    const proven = legacyEntryProvenMemberId(entry, members);
    return Boolean(proven) && members.includes(proven);
  }
  // 弱兼容（第七轮 R7-P1-1 恢复存量）：无版本 registerOnly
  // 未通过强兼容（stateApplied=false/缺失、非旧三段键等
  // 历史形态）恢复第六轮前的通用无版本匹配，但收紧为批准
  // 完整、扣减可证、原分类阻塞且与当前分类一致、成员严格
  // 归属（无 userId 只认恰单成员）。弱兼容只认自身成员，
  // 不享 orphan 豁免、不解除 parse:unknown（见 gate 口径），
  // 不旁路逐成员/未解析核对。
  if (entry.registerOnly === true) {
    // 受控恢复（第八轮 R7-P1-1）：批准完整认 admin_approved
    // 结构完整或 designated_handler 带经办人+说明；分类漂移
    // 只认当前仍阻塞或审计缺失漂移 non_report，当前已
    // recorded/duplicate（自动入账证据）不沿用。成员严格
    // 归属与强兼容同口径，零成员不冒充。
    if (!hasCompleteLegacyApproval(entry)
      || !(dispositionDeductionOf(entry) >= 1)
      || !BLOCKING_CLASSIFICATIONS.has(entry.classification)) return false;
    // 分类漂移收窄（第九轮 R7-P1-1）：只认同分类，或审计
    // 缺失漂移为 non_report；漂移为另一阻塞类不沿用旧登记，
    // 须新处置受控恢复，不自动认领。
    const sameClassification = entry.classification === event.classification;
    const auditMissingDrift = event.classification === 'non_report'
      && event._auditMissing === true;
    if (!sameClassification && !auditMissingDrift) return false;
    const members = Array.isArray(event.memberUserIds) ? event.memberUserIds : [];
    const proven = legacyEntryProvenMemberId(entry, members);
    return Boolean(proven) && members.includes(proven);
  }
  if (entry.classification !== event.classification) return false;
  const members = Array.isArray(event.memberUserIds) ? event.memberUserIds : null;
  if (members && members.length > 0) {
    return Boolean(entry.userId) && members.includes(String(entry.userId));
  }
  return true;
}
// 来源扣减量统一口径（双模第五轮 R4-P0-1/R5-P1-1）：gate 覆盖
// 阈值与 POST 冲销上限共用同一函数。previousState/nextState 均为
// 真整数时以实际状态差为准（登记 correctionDays 与实际不一致时
// 两方向都按实际：登记偏小不得提前解除、登记偏大足额冲销后可
// 解除）；无实际状态才退登记量/公式/算式文本。null/字符串等
// 隐式转换不算实际差（Number(null)=0 曾虚增扣减，C-P0-5 残留）。
export function dispositionDeductionOf(entry) {
  const prev = entry?.previousState?.unreadDays;
  const next = entry?.nextState?.unreadDays;
  if (Number.isInteger(prev) && Number.isInteger(next)) {
    return prev - next >= 1 ? prev - next : null;
  }
  if (Number.isInteger(entry?.correctionDays)) return entry.correctionDays;
  if (Number.isInteger(entry?.formula?.completedDays)
    && entry.formula.kind !== 'adjustment') {
    return entry.formula.completedDays;
  }
  const match = /^未读(\d+)[−-](\d+)=(\d+)$/u
    .exec(String(entry?.formulaText || '').trim());
  return match ? Number(match[2]) : null;
}
// 已执行未终态判定（顶层与 history 共用，第五轮 R4-P0-2）：
// history 中 audit_pending adjustment 同样计 pending，不得因
// 来源被其他终态覆盖而脱离 gate。
export function isPendingExecutedDisposition(entry) {
  return Boolean(entry) && !isHandledDisposition(entry)
    && (entry.stateApplied === true
      || ['audit_pending', 'state_applied', 'ready_to_finalize',
        'state_executing', 'uncertain'].includes(entry.executionStage)
      || entry.status === 'uncertain')
    && entry.stateCommandRequired !== false
    && !entry.registerOnly;
}
// admin_approved 真实性契约（第五轮 P1）：批准依据字段完整性
// 服务端校验——approvalNote 须为非空字符串且注明出处、
// handledBy 须存在；字段不全的存量/伪造 admin_approved 不产生
// 解除效力（POST 新写入已强制 approvalNote，此处管存量与 gate）。
export function hasCompleteAdminApproval(entry) {
  return entry?.approvalBasis === 'admin_approved'
    && typeof entry.approvalNote === 'string'
    && entry.approvalNote.trim().length > 0
    && typeof entry.handledBy === 'string'
    && entry.handledBy.trim().length > 0;
}
// 管理员批准代录契约（第六轮 R4-P1-3，服务端校验）：新写入
// admin_approved 须同时满足——操作员 Token 具
// allowAdminApprovalProxy 授权（仅 role=admin 管理员本人
// 默认放行，muse Token 无 scope 不默认放行）、approvalNote
// 结构化注明「批准人：X；出处：Y」
// 且批准人与经办人（handledBy，服务端按 Token 派生）分离。
// 解析结果落 approvalProxy 绑定本处置（批准人/出处/经办人），
// 一份批准只绑定本条处置的成员与来源，不跨条复用。存量条目
// 与历史同参重交/finalize 按旧契约受理（见 POST 检查点），
// gate 完整性口径不变。批准真实性仍以批准人出处记录为准，
// 服务端无法密码学验证批准人本人，属已披露残余。
// 代录授权判定（第七轮 R4-P1-3 无 scope 默认语义）：只有
// 管理员本人（role=admin 的登录身份）默认可代录；muse
// Token 无论有无 scope 都须显式 allowAdminApprovalProxy=true，
// 无 scope 的 muse Token 不再默认放行。
export function hasCompleteLegacyApproval(entry) {
  if (hasCompleteAdminApproval(entry)) return true;
  return entry?.approvalBasis === 'designated_handler'
    && typeof entry.approvalNote === 'string'
    && entry.approvalNote.trim().length > 0
    && typeof entry.handledBy === 'string'
    && entry.handledBy.trim().length > 0;
}
export function adminApprovalProxyAllowed(actor) {
  return actor?.role === 'admin'
    || hasMuseCapability(actor, 'allowAdminApprovalProxy', false);
}
export function parseAdminApprovalProxy(approvalNote, handledBy) {
  if (typeof approvalNote !== 'string') return null;
  const approver = /批准人[:：]\s*([^；;，,\n]{1,40})/u.exec(approvalNote)?.[1]?.trim();
  const source = /出处[:：]\s*([^；;\n]{1,120})/u.exec(approvalNote)?.[1]?.trim();
  if (!approver || !source) return null;
  if (handledBy && approver === String(handledBy).trim()) return null;
  // 批准业务范围（第八轮 R4-P1-3）：说明可结构化绑定
  // 成员/来源/净额，写明即须与实际处置逐项一致（POST 校验）；
  // 未写明时靠 approvalProxy.scope 落盘+出处防跨条复用。
  const scopeMember = /成员[:：]\s*([^；;，,\n]{1,128})/u.exec(approvalNote)?.[1]?.trim() || null;
  const scopeSource = /来源[:：]\s*([^；;，,\n]{1,128})/u.exec(approvalNote)?.[1]?.trim() || null;
  const scopeNetRaw = /净额[:：]\s*(\d{1,2})(?![\d.])/u.exec(approvalNote)?.[1];
  return {
    approver, source, operator: handledBy || null,
    ...(scopeMember ? { scopeMember } : {}),
    ...(scopeSource ? { scopeSource } : {}),
    ...(scopeNetRaw !== undefined ? { scopeNetDays: Number(scopeNetRaw) } : {}),
  };
}
// 旧迁移补登记判定（第六轮 R6-P0-1）：出处可验证——条目仍在
// 旧三段键（业务日|群|eventId，迁移后分区内保留原键）下、
// 无 boundMessageVersion（新写入必带版本并落四段键，supersede
// 旧键的新记录同样带版本）、registerOnly 且已实际改状态、
// 管理员批准字段完整、登记扣减量>=1、原分类属阻塞类。
// _ledgerKey 由账本读路径标注（不落盘）；history 快照无标注，
// 永不享兼容豁免。任一条件不满足即按普通处置逐成员核对。
export function isLegacyMigratedRegisterOnly(entry) {
  if (!entry || entry.registerOnly !== true || entry.boundMessageVersion
    || entry.stateApplied !== true
    || !hasCompleteAdminApproval(entry)
    || !(dispositionDeductionOf(entry) >= 1)
    || !BLOCKING_CLASSIFICATIONS.has(entry.classification)) return false;
  const parsed = parseDispositionKey(entry._ledgerKey || '');
  return Boolean(parsed?.legacy);
}
// adjustment 实际恢复量（第六轮 C-P0-5）：前后态均为真整数时
// 以实际回升量为准，公式 completedDays 与实际不一致时不得按
// 公式虚报已冲销；无实际状态才退公式量。
export function dispositionReversedAmountOf(entry) {
  const prev = entry?.previousState?.unreadDays;
  const next = entry?.nextState?.unreadDays;
  if (Number.isInteger(prev) && Number.isInteger(next)) {
    return next - prev >= 1 ? next - prev : 0;
  }
  return Number.isInteger(entry?.formula?.completedDays)
    ? entry.formula.completedDays : 0;
}
function dispositionEntryTime(entry) {
  for (const field of ['handledAt', 'updatedAt', 'claimedAt', 'failedAt', 'supersededAt']) {
    const at = Date.parse(entry?.[field] || '');
    if (Number.isFinite(at)) return at;
  }
  return null;
}
// 365 天保留清理：主记录与 history 快照分别按自身时间到期；时间
// 字段全损坏的记录移入 quarantined 隔离并告警，不静默保留在
// entries 参与 gate；uncertain/执行中不确定记录超期同样隔离待
// 人工核对。按文件独立执行，单区损坏不阻断他区清理。
function pruneDispositionEntries(entries, quarantined, now) {
  const cutoff = now.getTime() - DISPOSITION_RETENTION_MS;
  const nextEntries = {};
  // quarantined 独立到期（C-P1-5）：以 expiresAt 为准（隔离时按
  // 原始记录时间+保留期落定，不从隔离时刻重新起算 365 天）；
  // 旧隔离条目无 expiresAt 时按 quarantinedAt 判定，时间损坏的
  // 隔离条目无法证明保留期、直接到期删除并计数告警。
  let removed = 0;
  const nextQuarantined = (Array.isArray(quarantined) ? quarantined : [])
    .flatMap(item => {
      // 隔离条目内部 attempts 同样独立清理（C-P1-5）。
      const innerAttempts = (Array.isArray(item?.entry?.attempts)
        ? item.entry.attempts : []).filter(attempt => {
        const at = Date.parse(attempt?.finishedAt || attempt?.claimedAt || '');
        return Number.isFinite(at) && at >= cutoff;
      });
      removed += (Array.isArray(item?.entry?.attempts)
        ? item.entry.attempts.length : 0) - innerAttempts.length;
      const kept = innerAttempts.length !== (item?.entry?.attempts?.length || 0)
        ? { ...item, entry: { ...item.entry, attempts: innerAttempts } }
        : item;
      const expiresAt = Date.parse(item?.expiresAt || '');
      if (Number.isFinite(expiresAt)) {
        if (expiresAt > now.getTime()) return [kept];
        removed += 1;
        return [];
      }
      // 旧隔离条目无 expiresAt（双模第四轮 C-P1-5）：只按原始
      // 记录时间+保留期到期；原始时间缺失/损坏无法证明仍在
      // 保留期内，直接到期删除，绝不从 quarantinedAt 重新起算
      // 完整保留期。
      const entryAt = dispositionEntryTime(item?.entry);
      if (entryAt !== null && entryAt + DISPOSITION_RETENTION_MS > now.getTime()) {
        return [kept];
      }
      removed += 1;
      console.error('未入账处置隔离条目时间损坏或超期，已到期删除:', item?.key || 'unknown');
      return [];
    });
  let quarantinedCount = 0;
  for (const [key, entry] of Object.entries(entries)) {
    const history = (Array.isArray(entry.history) ? entry.history : []).filter(item => {
      const at = dispositionEntryTime(item);
      if (at === null) return false;
      return at >= cutoff;
    });
    removed += (Array.isArray(entry.history) ? entry.history.length : 0) - history.length;
    // attempts 独立按时间清理（C-P1-5）：较新主记录不得携带超期
    // 旧执行尝试；时间损坏的 attempt 无法证明保留期、删除计数。
    const attempts = (Array.isArray(entry.attempts) ? entry.attempts : []).filter(item => {
      const at = Date.parse(item?.finishedAt || item?.claimedAt || '');
      return Number.isFinite(at) && at >= cutoff;
    });
    removed += (Array.isArray(entry.attempts) ? entry.attempts.length : 0) - attempts.length;
    const at = dispositionEntryTime(entry);
    if (at === null) {
      nextQuarantined.push({
        key, entry: { ...entry, history, attempts },
        quarantinedAt: now.toISOString(), quarantineReason: 'invalid_timestamps',
        // 原始时间无法证明：不从隔离时刻起算保留期，下一轮
        // 清理即到期删除（双模第四轮 C-P1-5）。
        expiresAt: now.toISOString(),
      });
      quarantinedCount += 1;
      console.error('未入账处置账本记录时间字段损坏，已隔离待人工核对:', key);
      continue;
    }
    if (at < cutoff) {
      if (entry.status === 'uncertain'
        || (entry.status === 'applying' && entry.executionStage === 'state_executing')) {
        nextQuarantined.push({
          key, entry: { ...entry, history, attempts },
          quarantinedAt: now.toISOString(), quarantineReason: 'uncertain_expired',
          // 已超原始保留期：不另加宽限期（双模第四轮 C-P1-5），
          // expiresAt 按原始时间+保留期落定（已过期），下一轮
          // 清理删除；隔离仅作本轮告警留痕。
          expiresAt: new Date(at + DISPOSITION_RETENTION_MS).toISOString(),
        });
        quarantinedCount += 1;
        console.error('未入账处置不确定记录超期，已隔离待人工核对:', key);
      } else {
        removed += 1;
      }
      continue;
    }
    const changed = history.length !== (entry.history?.length || 0)
      || attempts.length !== (entry.attempts?.length || 0);
    nextEntries[key] = changed ? { ...entry, history, attempts } : entry;
  }
  return { entries: nextEntries, quarantined: nextQuarantined, removed, quarantinedCount };
}
async function pruneDispositionLedgerFile(file, { groupId = null, now }) {
  let result = { removed: 0, quarantinedCount: 0 };
  await updateJSON(file, raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) {
      throw Object.assign(new Error('未入账处置账本损坏'), { code: 'DISPOSITION_LEDGER_MALFORMED' });
    }
    // 清理不做状态值严格校验：坏状态记录按时间到期/隔离处理，
    // 不因一条坏记录让整个文件永不清。
    const pruned = pruneDispositionEntries(
      raw.entries,
      Array.isArray(raw.quarantined) ? raw.quarantined : [],
      now,
    );
    result = { removed: pruned.removed, quarantinedCount: pruned.quarantinedCount };
    // 变化判定含 quarantined/attempts（C-P1-5）：仅隔离条目到期
    // 也必须写回，不得因 entries 未变而跳过。
    const unchanged = JSON.stringify(pruned.entries) === JSON.stringify(raw.entries)
      && JSON.stringify(pruned.quarantined) === JSON.stringify(raw.quarantined || []);
    if (unchanged) return JSON_NO_CHANGE;
    const resolvedGroupId = groupId || raw.groupId || null;
    return {
      version: resolvedGroupId ? 2 : (raw.version || 1),
      ...(resolvedGroupId ? { groupId: resolvedGroupId } : {}),
      ...(raw.legacyMigrationComplete === true
        ? { legacyMigrationComplete: true, legacyMigratedAt: raw.legacyMigratedAt || null }
        : {}),
      entries: pruned.entries,
      ...(pruned.quarantined.length ? { quarantined: pruned.quarantined } : {}),
    };
  }, { defaultValue: { version: 2, entries: {} }, mode: 0o600, useCache: false });
  return result;
}
// 独立定时清理入口：扫描 DATA_DIR 下全部处置账本（旧全群 + 各
// 分区），逐文件独立清理，单文件失败记录不阻断其余文件。无新增
// 处置也执行（路由构建时启动 + 每小时周期）。
export async function pruneDispositionLedgers({ now = new Date() } = {}) {
  const pruneAt = now instanceof Date ? now : new Date(now);
  let names = [];
  try {
    names = await fs.readdir(dispositionDataDir());
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return { files: 0, removed: 0, quarantined: 0, failed: 0 };
  }
  const files = names.filter(name =>
    name === 'muse-message-dispositions.json'
    || /^muse-message-dispositions\.[a-f0-9]{16}\.json$/u.test(name));
  let removed = 0;
  let quarantined = 0;
  let failed = 0;
  for (const name of files) {
    // 清理与 POST 同群互斥（第六轮 C-P0-3/C-P1-3）：分区文件
    // 先窥 groupId 并取得同群执行锁再清理，清理写不可能落在
    // POST claim/guard/提交之间；锁等待超时跳过本文件下一轮
    // 再清，不与执行方竞态。旧全群文件无 groupId，POST 不写
    // 该文件且迁移已先行完成（路由启动链），直接清理。
    let releaseLock = null;
    try {
      if (name !== 'muse-message-dispositions.json') {
        const peek = await readJsonFileState(
          path.join(dispositionDataDir(), name),
        ).catch(() => null);
        const groupId = peek?.value?.groupId;
        // 预读失败/无合法 groupId 的分区不取锁不清理（第七轮
        // C-P0-3）：无法证明与 POST 互斥时保守跳过本轮，
        // 原文件保留待人工核对，绝不无锁写入。
        if (!(typeof groupId === 'string' && GROUP_PATTERN.test(groupId))) {
          failed += 1;
          console.error('未入账处置账本清理跳过（分区群标识不可读）:', name);
          continue;
        }
        releaseLock = await acquireDispositionExecutionLock(
          groupId, { timeoutMs: 1000 },
        );
        if (!releaseLock) {
          failed += 1;
          console.error('未入账处置账本清理跳过（同群处置执行中）:', name);
          continue;
        }
      }
      const result = await pruneDispositionLedgerFile(
        path.join(dispositionDataDir(), name),
        { now: pruneAt },
      );
      removed += result.removed;
      quarantined += result.quarantinedCount;
    } catch (error) {
      failed += 1;
      console.error('未入账处置账本清理失败（原文件保留）:', name, error?.code || error?.message || error);
    } finally {
      releaseLock?.();
    }
  }
  return { files: files.length, removed, quarantined, failed };
}
// 非终态账本条目引用的 dispositionId 集合（第六轮 C-P0-2）：
// 扫描全部分区+旧账本文件，顶层与 history 中未终态
// （applying/uncertain/failed 或已执行未终态）条目的凭证受
// 保护不清理。文件损坏时保守返回 null（本轮不清理凭证）。
export async function collectProtectedDispositionIds() {
  let names = [];
  try {
    names = await fs.readdir(dispositionDataDir());
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    return null;
  }
  const files = names.filter(name =>
    name === 'muse-message-dispositions.json'
    || /^muse-message-dispositions\.[a-f0-9]{16}\.json$/u.test(name));
  const protectedIds = new Set();
  const collect = entry => {
    if (!entry?.dispositionId) return;
    if (!isHandledDisposition(entry)
      || isPendingExecutedDisposition(entry)) {
      protectedIds.add(String(entry.dispositionId));
    }
  };
  for (const name of files) {
    let raw;
    try {
      raw = JSON.parse(await fs.readFile(
        path.join(dispositionDataDir(), name), 'utf8',
      ));
    } catch {
      return null;
    }
    if (!isPlainObject(raw) || !isPlainObject(raw.entries)) return null;
    for (const entry of Object.values(raw.entries)) {
      collect(entry);
      for (const item of (Array.isArray(entry?.history) ? entry.history : [])) {
        collect(item);
      }
    }
    for (const item of (Array.isArray(raw.quarantined) ? raw.quarantined : [])) {
      collect(item?.entry);
      // 隔离条目内部 history 与普通条目同口径扫描（第七轮
      // C-P0-2）：隔离不解除其 history 未终态凭证保护。
      for (const hist of (Array.isArray(item?.entry?.history)
        ? item.entry.history : [])) {
        collect(hist);
      }
    }
  }
  return [...protectedIds];
}
let dispositionCleanupTimer = null;
let dispositionCleanupNowProvider = () => new Date();
let dispositionCleanupOnComplete = null;
export function startDispositionLedgerCleanup({
  intervalMs = DISPOSITION_CLEANUP_INTERVAL_MS,
  nowProvider = () => new Date(),
  onCleanupComplete = null,
} = {}) {
  dispositionCleanupNowProvider = nowProvider;
  if (onCleanupComplete) dispositionCleanupOnComplete = onCleanupComplete;
  const runCleanup = () => pruneDispositionLedgers({ now: dispositionCleanupNowProvider() })
    .then(async result => {
      // 账本清理后才清理凭证（第六轮 C-P0-2 顺序）。
      if (dispositionCleanupOnComplete) {
        await dispositionCleanupOnComplete().catch(() => null);
      }
      return result;
    })
    .catch(error => {
      console.error('未入账处置账本清理失败:', error?.code || error?.message || error);
    });
  const ready = runCleanup();
  if (!dispositionCleanupTimer) {
    dispositionCleanupTimer = setInterval(runCleanup, intervalMs);
    dispositionCleanupTimer.unref?.();
  }
  return {
    ready,
    stop() {
      if (dispositionCleanupTimer) {
        clearInterval(dispositionCleanupTimer);
        dispositionCleanupTimer = null;
      }
    },
  };
}
// 待审片段访问审计：每次 message-events 实际输出 snippet 时落一笔，
// 只记访问者（Token 身份）、群、业务日与不透明 eventId，绝不记片段
// 原文。账本 600 权限，保留 7 天（随消息流水口径）。超期清理独立
// 于访问追加（Astra P1-2）：路由构建时启动清理并周期执行，kill
// switch 关闭片段输出后仍清理，连续无片段输出也不会超期滞留；
// 清理与追加共用 updateJSON 同文件串行队列，不竞态。审计写失败
// 时路由剥离全部 snippet（fail-closed），不让无审计的原文片段
// 离开服务器。
const SNIPPET_ACCESS_RETENTION_MS = MESSAGE_RETENTION_BUSINESS_DAYS * 24 * 60 * 60 * 1000;
const SNIPPET_ACCESS_LEDGER_OPTIONS = {
  defaultValue: { version: 1, entries: [] },
  mode: 0o600,
  useCache: false,
};
const SNIPPET_ACCESS_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
function snippetAccessPath() {
  return path.resolve(process.env.DATA_DIR || 'data', 'muse-pending-snippet-access.json');
}
// 账本结构校验（Astra P1-3）：首次创建由 updateJSON defaultValue
// 给出合法空账本；既有文件版本异常或 entries 非数组属于结构损坏，
// 必须抛错保留原文件（追加走 snippetAuditUnavailable 降级、清理
// 只报错不覆盖），绝不静默重建丢历史审计。
function requireSnippetAccessLedger(raw) {
  if (!isPlainObject(raw) || raw.version !== 1 || !Array.isArray(raw.entries)) {
    throw Object.assign(
      new Error('snippet access audit ledger malformed'),
      { code: 'SNIPPET_ACCESS_LEDGER_MALFORMED' },
    );
  }
  // 数组内坏条目不静默 prune（双模第二轮 S-P1-3）：任一条目结构
  // 损坏即整账本 fail-closed、原文件保留并告警，追加走片段剥离
  // 降级、清理只报错不覆盖，历史审计不被悄悄删掉。
  for (const entry of raw.entries) {
    if (!isPlainObject(entry)
      || !Number.isFinite(Date.parse(entry.accessedAt || ''))
      || typeof entry.groupId !== 'string' || !entry.groupId
      || !Array.isArray(entry.eventIds)
      || entry.eventIds.some(id => typeof id !== 'string')) {
      console.error('待审片段访问审计账本含损坏条目，已 fail-closed 保留原文件');
      throw Object.assign(
        new Error('snippet access audit ledger entry malformed'),
        { code: 'SNIPPET_ACCESS_LEDGER_MALFORMED' },
      );
    }
  }
  return raw.entries;
}
function pruneSnippetAccessEntries(entries, now) {
  const cutoff = now.getTime() - SNIPPET_ACCESS_RETENTION_MS;
  return entries.filter(entry => entry
    && Number.isFinite(Date.parse(entry.accessedAt || ''))
    && Date.parse(entry.accessedAt) >= cutoff);
}
export async function appendSnippetAccessAudit({ accessedBy, groupId, date, eventIds, now }) {
  const accessedAtDate = now instanceof Date ? now : new Date();
  await updateJSON(snippetAccessPath(), raw => {
    const kept = pruneSnippetAccessEntries(requireSnippetAccessLedger(raw), accessedAtDate);
    kept.push({
      accessedAt: accessedAtDate.toISOString(),
      accessedBy: accessedBy ? scrubLogText(accessedBy) : null,
      groupId,
      date,
      eventIds: [...eventIds],
      count: eventIds.length,
    });
    return { version: 1, entries: kept };
  }, SNIPPET_ACCESS_LEDGER_OPTIONS);
}
// 独立保留期清理：无新增访问也执行。账本不存在时不创建文件
// （JSON_NO_CHANGE）；结构异常抛错且原文件不变。返回清理条数。
export async function pruneSnippetAccessAudit({ now } = {}) {
  const pruneAt = now instanceof Date ? now : new Date();
  let removed = 0;
  await updateJSON(snippetAccessPath(), raw => {
    const entries = requireSnippetAccessLedger(raw);
    const kept = pruneSnippetAccessEntries(entries, pruneAt);
    removed = entries.length - kept.length;
    if (removed === 0) return JSON_NO_CHANGE;
    return { version: 1, entries: kept };
  }, SNIPPET_ACCESS_LEDGER_OPTIONS);
  return removed;
}
let snippetAccessCleanupTimer = null;
let snippetAccessCleanupNowProvider = () => new Date();
// 启动+周期清理（单例，重复构建路由不叠加定时器；时钟取最近一次
// 启动传入的 nowProvider）。不受 snippet kill switch 影响：关闭
// 输出后历史审计仍须按 7 天上限清除。清理失败只记录不抛错，
// 不阻断路由构建；结构异常时原文件保留。
export function startSnippetAccessAuditCleanup({
  intervalMs = SNIPPET_ACCESS_CLEANUP_INTERVAL_MS,
  nowProvider = () => new Date(),
} = {}) {
  snippetAccessCleanupNowProvider = nowProvider;
  const runCleanup = () => pruneSnippetAccessAudit({ now: snippetAccessCleanupNowProvider() })
    .catch(error => {
      console.error('待审片段访问审计清理失败（原账本保留）:', error?.code || error?.message || error);
    });
  const ready = runCleanup();
  if (!snippetAccessCleanupTimer) {
    snippetAccessCleanupTimer = setInterval(runCleanup, intervalMs);
    snippetAccessCleanupTimer.unref?.();
  }
  return {
    ready,
    stop() {
      if (snippetAccessCleanupTimer) {
        clearInterval(snippetAccessCleanupTimer);
        snippetAccessCleanupTimer = null;
      }
    },
  };
}
// claim 所有权 guard 工厂（双模第三轮 P0-3）：guard 在状态提交
// 事务内同步读真实账本文件校验 nonce+executionVersion+阶段，
// 接管者改 nonce 后原执行者恢复提交必被拒、整事务回滚。路由与
// 真实 DB 交错测试共用同一 guard 实现，不用闭包变量冒充账本。
export function createDispositionClaimGuard({
  groupId, key, claimNonce, executionVersion, structuredFormula = null, action = null,
}) {
  return freshUser => {
    let current = null;
    try {
      current = readDispositionLedgerSync(groupId).entries[key] || null;
    } catch {
      throw Object.assign(new Error('disposition ledger unreadable in guard'), {
        code: 'MUSE_DISPOSITION_GUARD_UNAVAILABLE',
      });
    }
    if (!current || current.claimNonce !== claimNonce
      || Number(current.executionVersion) !== Number(executionVersion)
      || current.executionStage !== 'state_executing') {
      throw Object.assign(new Error('disposition claim ownership lost'), {
        code: 'MUSE_DISPOSITION_OWNERSHIP_LOST',
      });
    }
    if (structuredFormula
      && Number(freshUser?.unreadDays || 0) !== structuredFormula.previousUnreadDays) {
      throw Object.assign(new Error('disposition formula state changed'), {
        code: 'MUSE_DISPOSITION_STATE_CHANGED',
      });
    }
    if (action === 'freeze_user' && freshUser?.frozen) {
      throw Object.assign(new Error('already frozen'), {
        code: 'MUSE_DISPOSITION_STATE_CHANGED',
      });
    }
    if (action === 'unfreeze_user' && !freshUser?.frozen) {
      throw Object.assign(new Error('not frozen'), {
        code: 'MUSE_DISPOSITION_STATE_CHANGED',
      });
    }
  };
}
function publicDisposition(entry, { includeHistory = true, event = null } = {}) {
  if (!entry) return null;
  const stale = Boolean(event) && isHandledDisposition(entry)
    && !dispositionMatchesEvent(entry, event);
  return {
    dispositionId: entry.dispositionId,
    eventId: entry.eventId,
    groupId: entry.groupId,
    date: entry.date,
    userId: entry.userId ?? null,
    classification: entry.classification,
    dispositionType: entry.dispositionType,
    status: entry.status,
    // handled 须同时版本匹配；无 event 上下文时只报终态本身，
    // 调用方（message-events）传 event 得出 gate 口径。
    handled: isHandledDisposition(entry) && !stale,
    stale,
    ...(stale ? { staleReason: 'message_version_changed' } : {}),
    ...(entry.requiresManualStateReview ? { requiresManualStateReview: true } : {}),
    executionStage: entry.executionStage ?? null,
    stateCommandRequired: entry.stateCommandRequired === true,
    stateApplied: entry.stateApplied === true,
    auditStage: entry.auditStage ?? null,
    registerOnly: entry.registerOnly === true,
    memberConfirmation: entry.memberConfirmation === true,
    unresolvedMemberRef: entry.unresolvedMemberRef ?? null,
    linkedDispositionId: entry.linkedDispositionId ?? null,
    action: entry.action ?? null,
    correctionDays: entry.correctionDays ?? null,
    formula: entry.formula ?? null,
    formulaText: entry.formulaText ? scrubLogText(entry.formulaText) : null,
    reason: entry.reason ? scrubLogText(entry.reason) : null,
    approvalBasis: entry.approvalBasis,
    approvalNote: entry.approvalNote ? scrubLogText(entry.approvalNote) : null,
    handledBy: entry.handledBy ? scrubLogText(entry.handledBy) : null,
    handledAt: entry.handledAt ?? null,
    auditEntryId: entry.auditEntryId ?? null,
    attempts: (Array.isArray(entry.attempts) ? entry.attempts : []).map(attempt => ({
      handledBy: attempt.handledBy ? scrubLogText(attempt.handledBy) : null,
      claimedAt: attempt.claimedAt ?? null,
      outcome: attempt.outcome ?? null,
      finishedAt: attempt.finishedAt ?? null,
    })),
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
  if (entry?.status !== 'applying' && entry?.status !== 'uncertain') return false;
  if (entry.claimReleased === true) return true;
  const claimedAt = Date.parse(entry.claimedAt || '');
  // claimedAt 在未来无法证明仍在执行（时钟/数据异常），按
  // stale 进入不确定核实，不永久 in_progress 死锁。
  if (Number.isFinite(claimedAt) && claimedAt > now.getTime()) return true;
  // claimedAt 缺失/不可解析的旧记录无法证明仍在执行，按 stale 处理，
  // 避免 gate 永久死锁；但 stale 不等于可盲目接管，执行结果不确定
  // 时须先核实原执行凭证（见 acquireDispositionClaim takeover）。
  return !Number.isFinite(claimedAt) || now.getTime() - claimedAt >= DISPOSITION_CLAIM_STALE_MS;
}
// 处置是否已越过「可能已改状态」点：state_executing 起、旧记录
// 无 executionStage 且未 stateApplied 同样按不确定处理（无法证明
// 没执行过），接管前必须核实执行凭证。
function dispositionExecutionUncertain(entry) {
  if (!entry) return false;
  if (entry.status === 'uncertain') return true;
  if (entry.status !== 'applying') return false;
  if (entry.stateApplied === true) return false;
  if (DISPOSITION_FINALIZE_STAGES.has(entry.executionStage)) return false;
  if (entry.executionStage === 'claimed' || entry.executionStage === 'failed') return false;
  return true;
}
function dispositionReadyToFinalize(entry) {
  if (!entry || entry.status !== 'applying') return false;
  return entry.stateApplied === true
    || DISPOSITION_FINALIZE_STAGES.has(entry.executionStage);
}
function appendDispositionAttempt(entry, { handledBy, now, outcome = 'claimed' }) {
  const attempts = [...(Array.isArray(entry.attempts) ? entry.attempts : [])];
  // 上一尝试若未落结果，补记 superseded/retry，不覆盖其执行者。
  const last = attempts[attempts.length - 1];
  if (last && !last.finishedAt) {
    attempts[attempts.length - 1] = {
      ...last, outcome: last.outcome || 'interrupted', finishedAt: now.toISOString(),
    };
  }
  attempts.push({ handledBy, claimedAt: now.toISOString(), outcome, finishedAt: null });
  return attempts.slice(-DISPOSITION_ATTEMPT_LIMIT);
}
function finishDispositionAttempt(entry, { outcome, now }) {
  const attempts = [...(Array.isArray(entry.attempts) ? entry.attempts : [])];
  const last = attempts[attempts.length - 1];
  if (last && !last.finishedAt) {
    attempts[attempts.length - 1] = { ...last, outcome, finishedAt: now.toISOString() };
  }
  return attempts;
}
// 原子 claim（本区分区文件 updateJSON 串行即本区锁）：只有拿到
// claimNonce+executionVersion 所有权者可执行状态变更/finalize，
// 状态提交层 guard 同步复核所有权，过期执行者提交被拒。
// - fresh applying/uncertain：任何请求 in_progress，不二次执行。
// - failed、stale 且未越执行点：同参重试 claimed、改参 supersede
//   （旧进 history，尝试记录保留）。
// - 已 stateApplied/待审计：只许同参 finalize，改参 conflict。
// - 执行结果不确定（state_executing/uncertain/旧无阶段记录）：
//   无 takeover 核实结论一律 outcome=uncertain，禁止自动重放与
//   改参接管；takeover=verified_not_executed 才可重执行/supersede，
//   verified_executed 只许同参 finalize 并落执行凭证。
// - 终态：同参 idempotent、改参 conflict；消息版本已变的 stale
//   终态可由 record.supersedesStale 明确 supersede（旧修正标
//   requiresManualStateReview，不自动冲销）。
// outcome: claimed|finalize|idempotent|in_progress|conflict|
// uncertain|retry|missing。导出仅供单元测试直接验证 claim 分支。
export async function acquireDispositionClaim(key, {
  record, fingerprint, handledBy, now, takeover = null, takeoverCredential = null,
}) {
  const parsedKey = parseDispositionKey(key);
  if (!parsedKey) throw new Error('处置键无效');
  const claimNonce = record?.claimNonce || randomUUID();
  return updateDispositionLedger(parsedKey.groupId, ({ entries, quarantined }) => {
    const existing = Object.hasOwn(entries, key) ? entries[key] : null;
    const put = (entry, result) => ({
      entries: { ...entries, [key]: entry },
      quarantined,
      outcome: { ...result, entry, claimNonce: entry.claimNonce },
    });
    const keep = result => ({
      noChange: true,
      outcome: { ...result, entry: existing, claimNonce: null },
    });
    const supersedeWith = (extra = {}) => {
      if (!record) return keep({ outcome: 'retry' });
      const { history: oldHistory, ...oldSnapshot } = existing;
      const superseding = {
        ...record,
        claimNonce,
        executionVersion: (Number(existing.executionVersion) || 0) + 1,
        attempts: appendDispositionAttempt(
          { attempts: existing.attempts }, { handledBy, now },
        ),
        history: [
          ...(Array.isArray(oldHistory) ? oldHistory : []),
          {
            ...oldSnapshot,
            supersededAt: now.toISOString(),
            ...(oldSnapshot.stateApplied === true
              ? { requiresManualStateReview: true }
              : {}),
            ...extra,
          },
        ],
      };
      return put(superseding, { outcome: 'claimed', created: true });
    };
    if (!existing) {
      if (!record) return { noChange: true, outcome: { outcome: 'missing', entry: null, claimNonce: null } };
      const inserted = {
        ...record,
        claimNonce,
        executionVersion: Number(record.executionVersion) || 1,
        attempts: appendDispositionAttempt(record, { handledBy, now }),
        history: [],
      };
      return {
        entries: { ...entries, [key]: inserted },
        quarantined,
        outcome: { outcome: 'claimed', created: true, entry: inserted, claimNonce },
      };
    }
    if (isHandledDisposition(existing)) {
      if (record?.supersedesStale
        && record.supersedesDispositionId === existing.dispositionId
        && existing.fingerprint !== fingerprint) {
        return supersedeWith({ staleReason: 'message_version_changed' });
      }
      if (record?.supersedesStale
        && record.supersedesDispositionId === existing.dispositionId
        && existing.fingerprint === fingerprint) {
        // 同参但消息版本已变：旧处置失效，须以新版本重新处置，
        // 不得 idempotent 放行；新记录同 fingerprint、换 dispositionId。
        return supersedeWith({ staleReason: 'message_version_changed' });
      }
      return keep({ outcome: existing.fingerprint === fingerprint ? 'idempotent' : 'conflict' });
    }
    if ((existing.status === 'applying' || existing.status === 'uncertain')
      && !isStaleApplying(existing, now)) {
      return keep({ outcome: 'in_progress' });
    }
    const sameParams = existing.fingerprint === fingerprint;
    if (dispositionReadyToFinalize(existing)) {
      if (!sameParams) return keep({ outcome: 'conflict' });
      // 只 finalize：保留原 handledBy（状态由其变更），刷新
      // claimedAt 防并发二次 finalize 重复写审计。
      return put(
        {
          ...existing, claimNonce, claimReleased: false,
          executionVersion: (Number(existing.executionVersion) || 0) + 1,
          claimedAt: now.toISOString(), updatedAt: now.toISOString(),
          attempts: appendDispositionAttempt(existing, { handledBy, now, outcome: 'finalize' }),
        },
        { outcome: 'finalize', created: false },
      );
    }
    if (dispositionExecutionUncertain(existing)) {
      if (takeover === 'verified_executed') {
        if (!sameParams) return keep({ outcome: 'conflict' });
        return put(
          {
            ...existing, status: 'applying', claimNonce, claimReleased: false,
            executionVersion: (Number(existing.executionVersion) || 0) + 1,
            executionStage: 'state_applied',
            stateApplied: true,
            previousState: takeoverCredential?.previousState ?? existing.previousState ?? null,
            nextState: takeoverCredential?.nextState ?? existing.nextState ?? null,
            changed: takeoverCredential?.changed ?? existing.changed ?? null,
            stateEventId: takeoverCredential?.stateEventId ?? existing.stateEventId ?? null,
            executionRecoveredAt: now.toISOString(),
            claimedAt: now.toISOString(), updatedAt: now.toISOString(),
            attempts: appendDispositionAttempt(existing, { handledBy, now, outcome: 'finalize_recovered' }),
          },
          { outcome: 'finalize', created: false },
        );
      }
      if (takeover !== 'verified_not_executed') {
        return keep({ outcome: 'uncertain' });
      }
      // 已核实原执行未生效：同参重执行、改参 supersede。
      if (!sameParams) return supersedeWith();
      return put(
        {
          ...existing, status: 'applying', claimNonce, claimReleased: false,
          executionStage: 'claimed', stateApplied: false,
          executionVersion: (Number(existing.executionVersion) || 0) + 1,
          handledBy, claimedAt: now.toISOString(), updatedAt: now.toISOString(),
          failedAt: null,
          attempts: appendDispositionAttempt(existing, { handledBy, now }),
        },
        { outcome: 'claimed', created: false },
      );
    }
    // failed 或 stale 未越执行点。
    if (sameParams) {
      return put(
        {
          ...existing, status: 'applying', claimNonce, claimReleased: false,
          executionStage: 'claimed',
          executionVersion: (Number(existing.executionVersion) || 0) + 1,
          handledBy, claimedAt: now.toISOString(), updatedAt: now.toISOString(),
          failedAt: null,
          attempts: appendDispositionAttempt(existing, { handledBy, now }),
        },
        { outcome: 'claimed', created: false },
      );
    }
    return supersedeWith();
  });
}
// 仅 claim 所有者（nonce+执行版本）可推进记录；已失去所有权
// 返回 null，不得覆盖接管者的记录。
async function updateDispositionIfClaim(key, claimNonce, fields, executionVersion = null) {
  const parsedKey = parseDispositionKey(key);
  if (!parsedKey) return null;
  return updateDispositionLedger(parsedKey.groupId, ({ entries, quarantined }) => {
    const existing = Object.hasOwn(entries, key) ? entries[key] : null;
    if (!existing || existing.claimNonce !== claimNonce
      || (existing.status !== 'applying' && existing.status !== 'uncertain')
      || (executionVersion !== null
        && Number(existing.executionVersion) !== Number(executionVersion))) {
      return { noChange: true, outcome: null };
    }
    const updated = { ...existing, ...fields };
    return {
      entries: { ...entries, [key]: updated },
      quarantined,
      outcome: updated,
    };
  });
}

function validResetAt(value, now, config, businessDate) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && timestamp <= now.getTime()
    && resolveOperationalDate(timestamp, config) === businessDate;
}

export function computePreviewHash({ groupId, businessDate, text, mentionedJids, dataRevision = null }) {
  if (!text) return null;
  // previewHash 绑 dataRevision（双模第二轮 C-P0-6）：客户端确认
  // 的预览版本参与服务端校验，数据变了但文本不变时 hash 不再
  // 相同，旧 hash 发送被拒、须重取 readiness。
  return createHash('sha256')
    .update(JSON.stringify({ groupId, businessDate, text, mentionedJids, dataRevision }))
    .digest('hex');
}
export async function evaluateMuseStatisticsReadiness({
  db, schedulerRegistry, getConnectionStatus = defaultStatus, getDiagnostics = defaultDiagnostics,
  fetchPreview = defaultPreview, groupId, authorization = '', now = new Date(),
  dataRevision = null,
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
  const previewHash = computePreviewHash({
    groupId, businessDate, text, mentionedJids, dataRevision,
  });
  return {
    ready: checks.every(check => check.pass), businessDate, groupId, checks,
    previewHash, dataRevision, text, mentionedJids, summary: preview?.summary || null,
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
  // 测试注入点：合成解析异常/成员证据场景；生产默认动态导入
  // 真实 detector，不改变对账口径。
  detectorOverride = null,
  dispositionLockTimeoutMs = 30000,
}) {
  const router = Router();
  // 片段访问审计 7 天保留期独立清理：启动即清、周期复清，kill
  // switch 关闭片段后仍执行（见 startSnippetAccessAuditCleanup）。
  startSnippetAccessAuditCleanup({ nowProvider });
  // 旧共享账本一次性迁移（C-P1-3）：启动即迁，之后旧文件损坏
  // 不跨群阻断；失败只记录，未迁移群读路径仍 fail-closed。
  // evaluate/处置前等待迁移完成（双模第四轮）：启动竞态窗口内
  // 不得在迁移标记落盘前按未迁移口径放行/阻断。已知群（环境
  // 配置+监测群）即使旧文件无条目也落标记隔离。
  const dispositionMigrationReady = (async () => {
    let monitored = [];
    try {
      const autoConfig = typeof db.getAutoCheckinConfig === 'function'
        ? await db.getAutoCheckinConfig() : null;
      monitored = Array.isArray(autoConfig?.monitoredGroups)
        ? autoConfig.monitoredGroups : [];
    } catch { /* 配置不可读时只迁旧文件内群，读路径仍 fail-closed */ }
    return migrateLegacyDispositionLedger({
      knownGroupIds: [
        process.env.WHATSAPP_GROUP_1, process.env.WHATSAPP_GROUP_2,
        process.env.WHATSAPP_GROUP_3, ...monitored,
      ].filter(value => typeof value === 'string'),
    });
  })().catch(error => {
    console.error('旧处置账本迁移失败:', error?.code || error?.message || error);
    return { migratedGroups: [], failed: true };
  });
  // 启动顺序（第六轮 C-P1-3/C-P0-2）：迁移完成 -> 账本清理 ->
  // 凭证清理（带非终态账本引用保护）。清理不得先于迁移删改
  // 旧条目，凭证不得先于账本清理释放仍被引用的凭证。周期
  // 清理同链：startDispositionLedgerCleanup 的每轮清理后由
  // 下方 credentialPrune 钩子在 ready 链与周期内执行——周期
  // 轮次经 dispositionCleanupReady 同一函数包装。
  const pruneCredentialsWithLedgerGuard = async () => {
    if (typeof db.pruneExpiredDispositionCredentials !== 'function') return null;
    const protectedIds = await collectProtectedDispositionIds()
      .catch(() => null);
    if (protectedIds === null) {
      console.error('处置凭证清理跳过（账本不可读，保守保留凭证）');
      return null;
    }
    return db.pruneExpiredDispositionCredentials({
      now: nowProvider().getTime(),
      protectedDispositionIds: protectedIds,
    }).catch(error => {
      console.error('处置凭证清理失败:', error?.code || error?.message || error);
      return null;
    });
  };
  const dispositionCleanupReady = dispositionMigrationReady
    .then(migration => {
      // 迁移失败/部分失败不启动清理（第七轮 C-P1-3）：未
      // 迁入数据不得被清理删改；修复旧文件后重启路由，
      // 迁移成功才恢复清理链。读路径对未迁移群 fail-closed。
      if (migration?.failed) {
        console.error('旧处置账本迁移未完成，跳过账本与凭证清理');
        return null;
      }
      return startDispositionLedgerCleanup({
        nowProvider,
        onCleanupComplete: pruneCredentialsWithLedgerGuard,
      }).ready;
    })
    .catch(() => null);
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
    adminApprovalProxyAllowed: adminApprovalProxyAllowed(req.admin),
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
      // 旧账本迁移先完成再读账本（C-P1-3 启动竞态）：迁移失败
      // 不在此抛错，未迁移群读路径合并旧文件 fail-closed。
      await dispositionMigrationReady.catch(() => null);
      await dispositionCleanupReady;
      // 配置读取异常与配置缺失严格区分且都 fail-closed（双模第二
      // 轮 C-P0-7）：函数缺失、抛错、返回 null/非对象一律记
      // configUnavailable 进 coverage，gate 不放行，不得把读取
      // 失败归一成空配置继续对账。
      let configReadFailed = false;
      const readConfig = async fn => {
        if (typeof fn !== 'function') { configReadFailed = true; return null; }
        try {
          const value = await fn();
          if (!isPlainObject(value)) configReadFailed = true;
          return value;
        } catch {
          configReadFailed = true;
          return null;
        }
      };
      const [configRaw, autoConfigRaw] = await Promise.all([
        readConfig(db.getConfig?.bind(db)),
        readConfig(db.getAutoCheckinConfig?.bind(db)),
      ]);
      const configInvalid = configReadFailed;
      const config = { ...(isPlainObject(configRaw) ? configRaw : {}) };
      for (const [key, value] of Object.entries(isPlainObject(autoConfigRaw) ? autoConfigRaw : {})) {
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
      // 编辑/撤回审计可见性不依赖业务日窗口（双模第三轮 P0-1）：
      // 跨业务日编辑的审计落在编辑日文件，须一并查询目标日至今日
      // （保留期内）全部 UTC 日文件，旧无版本处置的失效判定才不
      // 因审计窗口漏检。审计保留 8 个 UTC 文件，查询上限同口径。
      const auditDayKeys = new Set([window.windowStart, window.windowEnd]
        .filter(Number.isFinite)
        .map(ms => new Date(ms).toISOString().slice(0, 10)));
      if (Number.isFinite(window.windowStart)) {
        const startDay = Date.parse(
          `${new Date(window.windowStart).toISOString().slice(0, 10)}T00:00:00Z`,
        );
        const todayDay = Date.parse(
          `${new Date(normalizeTimestamp(now) ?? Date.now()).toISOString().slice(0, 10)}T00:00:00Z`,
        );
        // 扩窗完整性（双模第四轮 C-P0-1、第五轮跨度>保留窗）：
        // 审计文件只保留最近 AUDIT_RETENTION_UTC_FILE_DAYS 个
        // UTC 日。查询集合 = 目标窗口日（必含，不被配额挤出）
        // ∪ 保留窗内全部 UTC 日（今日向前 AUDIT_RETENTION_
        // UTC_FILE_DAYS 天且不早于窗口起点）。跨度超过保留窗
        // 时中间已清理文件不查、也不冒充完整：withinRetention
        // 为 false 使 coverage 不完整、gate 不放行；保留窗内
        // 仍存在的每个审计文件必在查询集合内，无截断配额。
        const retentionFloorDay = todayDay
          - (AUDIT_RETENTION_UTC_FILE_DAYS - 1) * 86400000;
        for (let day = todayDay;
          day >= Math.max(startDay, retentionFloorDay); day -= 86400000) {
          auditDayKeys.add(new Date(day).toISOString().slice(0, 10));
        }
      }
      const utcDayKeys = [...auditDayKeys].sort();
      const MESSAGE_LIMIT = 2000;
      // 数据源静默失败不得报 complete/balanced：任一路读失败或返回
      // 非数组/结构无效都记 unavailable 进 gate，空数组与异常严格
      // 区分（Astra P0-7）。流水返回 null 不得当零消息放行。
      const sourceErrors = {
        users: false, messages: false, records: false, inbox: false,
        audit: false, dispositions: false, config: configInvalid,
      };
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
        (typeof detectorOverride === 'function'
          ? detectorOverride() : detectorOverride)
          || import('../checkin-detector.js').catch(() => null),
        guardSource('dispositions', readDispositionLedger(groupId), { version: 2, groupId, entries: {} }),
      ]);
      // 处置按 eventId 分组（多人逐人多条）；旧无成员键条目同样入组。
      const dispositionsByEventId = new Map();
      for (const entry of Object.values(dispositionLedger?.entries || {})) {
        if (!entry || entry.groupId !== groupId || entry.date !== targetDate || !entry.eventId) continue;
        const key = String(entry.eventId);
        if (!dispositionsByEventId.has(key)) dispositionsByEventId.set(key, []);
        dispositionsByEventId.get(key).push(entry);
      }
      if (!Array.isArray(usersRaw)
        || usersRaw.some(user => !isPlainObject(user) || user.id === null || user.id === undefined)) {
        sourceErrors.users = true;
      }
      const users = (Array.isArray(usersRaw) ? usersRaw : [])
        .filter(user => isPlainObject(user) && user.id !== null && user.id !== undefined);
      if (!Array.isArray(messagesRaw)) sourceErrors.messages = true;
      // 消息失败持久阻塞证据（第九轮 C-P0-7，第十四轮
      // 扩普通消息入库失败与 fetch 编辑原日未知）：mapper/
      // fetch 落 DATA_DIR/unrecognized-marker-failures.jsonl，
      // 同群同业务日窗条目使流水判不可用阻塞 gate，人工
      // 核对后删除该行解除；fetch_edit_original_day_unknown
      // 因原业务日未知，对该群任何查询日都阻塞（不得只
      // 阻塞编辑日）；文件不存在即无失败记录，文件损坏
      // 同样 fail-closed。
      try {
        // 读写同源（第十轮 C-P0-7）：与 mapper/编排器共用
        // messageFailureEvidencePath()，所有配置下同一文件。
        const markerFailures = await fs.readFile(
          messageFailureEvidencePath(),
          'utf8',
        );
        const blocking = markerFailures.split('\n').filter(Boolean)
          .some(line => {
            try {
              const entry = JSON.parse(line);
              if (entry.groupId !== groupId) return false;
              if (entry.kind === 'fetch_edit_original_day_unknown') {
                return true;
              }
              return Number.isFinite(entry.timestamp)
                && entry.timestamp >= window.windowStart
                && entry.timestamp <= window.windowEnd;
            } catch { return true; }
          });
        if (blocking) sourceErrors.messages = true;
      } catch (error) {
        if (error?.code !== 'ENOENT') sourceErrors.messages = true;
      }
      // 流水元素级结构校验（C-P0-7）：合法容器装不可用元素
      // （[{}]、嵌套数组、缺时间戳/发送者/文本）同样记
      // messagesUnavailable fail-closed。合法非文本消息 message
      // 为空串但带 raw.messageType，与结构损坏区分；无 id 元素
      // 保留 identityUncertain 路径不算结构损坏。
      // 最小结构（双模第三轮 C-P0-7）：from 须含可用身份（id 或
      // name 非空）；文本型 messageType 须有非空正文，合法非文本
      // 类型可无正文，未知类型无正文 fail-closed。
      const TEXT_MESSAGE_TYPES = new Set([
        'text', 'conversation', 'extendedTextMessage', 'extended_text',
      ]);
      // 明确非文本类型闭集（双模第四轮 C-P0-7、第五轮容器
      // 类型）：无正文只认本身不装载正文的类型。容器/载体
      // 类型（ephemeral/viewOnce/protocol/deviceSent/buttons/
      // list/template 等）一律不在闭集：上游 mapper 解包后
      // 只保存文本（api/whatsapp-enhanced/message-event-
      // mapper.js unwrapMessage 后 textContent 为空即跳过、
      // 不落流水），流水中出现无正文容器类型即正文提取失败
      // 或结构异常，fail-closed 记 messagesUnavailable，
      // 不得凭外层类型名豁免。未知类型无正文同样 fail-closed。
      // 无正文闭集（第六轮 C-P0-7、第七轮 R7-P1-2 入流
      // 契约）：mapper classifyWhatsAppTextExtraction 已递归
      // 解包并提取 caption/名称/描述等全部正文字段——有正文
      // 必以正文落流水，真无正文不落流水，未知包装落
      // unrecognizedMessage 标记流水阻塞。故流水中已知类型
      // 空正文（存量无 caption 照片、纯位置等）证明确无
      // 正文，不整日误挡；未知/容器类型空正文仍 fail-closed。
      // 类型集合与 mapper 共用闭集（第九轮 R8-P1-1）：
      // 已知叶类型空正文合法（mapper 已提取全部正文字段，
      // 空即确无正文）；文本类型空正文只认 edited 标记
      // （编辑移除正文），无标记的空文本行仍结构损坏。
      // 派生集与旧手写 20 项逐项相等（第十轮 C-P0-7/
      // R10-P1-1，r10 用例断言）：闭集 25 减文本 2 减
      // protocol/pollUpdate/messageContextInfo = 旧 20，
      // 存量空正文豁免无收窄无放宽。edited 行另认闭集
      // 全集（编辑移除正文），edited 标记写入方是 mapper
      // 编辑路径与 fetch 协议编辑标记（第十二轮 C-P0-7：
      // fetch 历史路径已复用 mapper 提取契约，包装文本
      // 解包、无法提取/协议编辑落 unrecognizedMessage
      // 标记、普通媒体空正文带真实类型，不再写占位正文）。
      // 存量 '[媒体消息]' 占位正文且不带 raw 的行无法
      // 证明原文确为媒体（密文/包装文本曾被压成占位），
      // 下方判结构无效 fail-closed 阻塞所在业务日；
      // 用户真发该字面文本带 raw 文本类型，不受影响。
      const NON_TEXT_MESSAGE_TYPES = new Set(
        [...KNOWN_WHATSAPP_LEAF_KEYS]
          .filter(type => !TEXT_MESSAGE_TYPES.has(type)
            && !['protocolMessage', 'pollUpdateMessage',
              'messageContextInfo'].includes(type)),
      );
      const isValidMessageElement = message => {
        if (!isPlainObject(message)
          || !Number.isFinite(normalizeTimestamp(message.timestamp))
          || !isPlainObject(message.from)
          || !(typeof message.from.id === 'string' && message.from.id.trim())
            && !(typeof message.from.name === 'string' && message.from.name.trim())
          || !(message.chatId === undefined || message.chatId === null
            || typeof message.chatId === 'string')
          || !(message.id === undefined || message.id === null
            || typeof message.id === 'string' || typeof message.id === 'number')) return false;
        const rawType = typeof message.raw?.messageType === 'string'
          ? message.raw.messageType : null;
        // 纯空白不算正文（C-P0-7）。
        const hasText = typeof message.message === 'string'
          && message.message.trim().length > 0;
        if (rawType && TEXT_MESSAGE_TYPES.has(rawType)) {
          return hasText || message.raw?.edited === true;
        }
        // 无 raw 占位正文 fail-closed（第十二轮 C-P0-7）：
        // 不得凭 hasText 把存量 fetch 占位行当普通正文
        // 豁免，所在业务日 messagesUnavailable 阻塞。
        if (!rawType && typeof message.message === 'string'
          && message.message.trim() === '[媒体消息]') return false;
        // 未识别标记契约为空正文；带正文的标记行形态
        // 矛盾，同样结构无效 fail-closed。
        if (rawType === 'unrecognizedMessage') return !hasText;
        if (hasText) return true;
        // 编辑行已知叶类型空正文合法（编辑移除正文/协议编辑），
        // 存量无 edited 标记的协议壳仍 fail-closed。
        if (message.raw?.edited === true && rawType
          && KNOWN_WHATSAPP_LEAF_KEYS.has(rawType)) return true;
        return Boolean(rawType) && NON_TEXT_MESSAGE_TYPES.has(rawType);
      };
      if (Array.isArray(messagesRaw)
        && messagesRaw.some(message => !isValidMessageElement(message))) {
        sourceErrors.messages = true;
      }
      const messagesAll = (Array.isArray(messagesRaw) ? messagesRaw : [])
        .filter(message => isValidMessageElement(message)
          && (!message.chatId || message.chatId === groupId));
      const truncated = messagesAll.length > MESSAGE_LIMIT;
      const messages = messagesAll.slice(0, MESSAGE_LIMIT);
      const recordsValid = Array.isArray(rawRecords) || Array.isArray(rawRecords?.records);
      if (!recordsValid) sourceErrors.records = true;
      const recordsRawList = Array.isArray(rawRecords) ? rawRecords : (Array.isArray(rawRecords?.records) ? rawRecords.records : []);
      // 关键字段限类型（双模第四轮 C-P0-7）：对象/数组/布尔值
      // 冒充 id/userId 不得通过真值判断进入对账。
      const isIdLike = value => (typeof value === 'string' && value.trim().length > 0)
        || (typeof value === 'number' && Number.isFinite(value));
      // 记录时间戳只认数值/字符串形态（布尔/数组经 Date 强转
      // 会冒充纪元附近时间，不得据此判窗口外）。
      const parseRecordTimestamp = value => ((typeof value === 'number' && Number.isFinite(value))
        || (typeof value === 'string' && value.trim().length > 0)
        ? normalizeTimestamp(value) : null);
      const recordDateOf = record => (typeof record.date === 'string'
        ? normalizeOperationalDateString(record.date) : null);
      // 日期字段存在就必须是有效日期：无效日期字符串（如
      // 2027-27-31）不再凭非空通过结构校验（第十三轮）；
      // 日期缺失时以可解析时间戳为准。
      const isValidRecordElement = record => isPlainObject(record)
        && isIdLike(record.userId)
        && (isIdLike(record.id) || isIdLike(record.messageId))
        && (record.date === undefined || record.date === null || record.date === ''
          ? parseRecordTimestamp(record.timestamp) !== null
          : recordDateOf(record) !== null);
      // 结构校验 fail-closed 范围收窄到与目标业务日相关者
      // （第十三轮，第十四轮修 days 相关性）：getCheckin
      // Records 返回全历史，生产存量有窗口外 null userId
      // 历史记录，全历史一票否决会使 gate 永久不 balanced。
      // 相关性判定：messageId 命中窗口内流水、时间戳落在
      // 窗口内、记录日期（或时间戳业务日）等于目标日、或
      // coveredDates 覆盖目标日，任一成立即相关；时间戳与
      // 日期都无法解析按可能相关 fail-closed。覆盖语义与
      // 下游 expandRecordCoverageDates 一致（recompute-
      // service）：终点为记录日期（dateSource=timestamp 时
      // 为时间戳业务日），自终点向前覆盖 days 天
      // （终点、终点-1、…、终点-days+1），不向未来覆盖；
      // 故终点在目标日之前者无论 days 多大都不覆盖目标日，
      // 终点在目标日之后且区间跨过目标日者相关。days 存在
      // 但不是正整数（0<days<1 小数、负数、非数值、布尔/
      // 数组等）时覆盖长度含义不明，按可能相关处理：不
      // 默认 1、不产生零天区间；终点不早于目标日者可能
      // 向前覆盖到目标日判相关，终点明确早于目标日者按
      // 上述方向语义不可能覆盖、不阻塞。明确窗口外且覆盖
      // 不含目标日的历史无效记录不阻塞，也不进入对账匹配
      // （下方 records 只保留结构有效者）。
      const windowMessageIds = new Set(
        (Array.isArray(messagesRaw) ? messagesRaw : [])
          .filter(message => isPlainObject(message) && isIdLike(message.id))
          .map(message => String(message.id)),
      );
      const isRecordPossiblyRelevant = (record) => {
        if (!isPlainObject(record)) return true;
        if (isIdLike(record.messageId)
          && windowMessageIds.has(String(record.messageId))) return true;
        const timestamp = parseRecordTimestamp(record.timestamp);
        const recordDate = recordDateOf(record);
        if (timestamp === null && recordDate === null) return true;
        if (timestamp !== null
          && (!Number.isFinite(window.windowStart)
            || !Number.isFinite(window.windowEnd)
            || (timestamp >= window.windowStart
              && timestamp <= window.windowEnd))) return true;
        // 记录日期/时间戳业务日等于目标日直接相关，不受
        // days 形态影响（第十四轮：days=0.5 曾生成零天
        // 区间使目标日无效记录被静默忽略）。
        const timestampDate = timestamp !== null
          ? resolveOperationalDate(timestamp, config) : null;
        if (recordDate === targetDate
          || timestampDate === targetDate) return true;
        const endpoints = [recordDate, timestampDate]
          .filter(Boolean);
        const daysPresent = record.days !== undefined
          && record.days !== null && record.days !== '';
        const daysValue = (typeof record.days === 'number'
          || typeof record.days === 'string')
          ? Number(record.days) : NaN;
        if (daysPresent
          && !(Number.isInteger(daysValue) && daysValue > 0)) {
          // 覆盖长度不明：终点不早于目标日者可能向前覆盖
          // 到目标日，按可能相关；终点明确早于目标日者按
          // 终点向前语义不可能覆盖未来目标日。
          return endpoints.some(endDate => endDate >= targetDate);
        }
        const days = daysPresent ? daysValue : 1;
        const targetMs = Date.parse(`${targetDate}T00:00:00Z`);
        const coversTarget = (endDate) => {
          if (!endDate) return false;
          const endMs = Date.parse(`${endDate}T00:00:00Z`);
          return endMs >= targetMs
            && endMs - (days - 1) * 86400000 <= targetMs;
        };
        return endpoints.some(coversTarget);
      };
      if (recordsRawList.some(record => !isValidRecordElement(record)
        && isRecordPossiblyRelevant(record))) sourceErrors.records = true;
      const records = recordsRawList.filter(record => isValidRecordElement(record));
      const isValidInboxElement = item => isPlainObject(item)
        && (isIdLike(item.id) || isIdLike(item.messageId))
        && [item.type, item.reason, item.status]
          .some(value => typeof value === 'string' && value.trim().length > 0);
      if (!Array.isArray(inboxRaw)
        || inboxRaw.some(item => !isValidInboxElement(item))) sourceErrors.inbox = true;
      const inboxItems = (Array.isArray(inboxRaw) ? inboxRaw : [])
        .filter(item => isValidInboxElement(item));
      const isValidAuditElement = entry => isPlainObject(entry)
        && (isIdLike(entry.id) || isIdLike(entry.messageId)
          || Number.isFinite(normalizeTimestamp(entry.createdAt)))
        && [entry.phase, entry.reason, entry.result]
          .some(value => typeof value === 'string' && value.trim().length > 0);
      if (!Array.isArray(auditBatches)
        || auditBatches.some(batch => !Array.isArray(batch)
          || batch.some(entry => !isValidAuditElement(entry)))) {
        sourceErrors.audit = true;
      }
      const auditLogs = (Array.isArray(auditBatches) ? auditBatches : [])
        .flatMap(batch => (Array.isArray(batch) ? batch : []))
        .filter(entry => entry && (!entry.groupId || entry.groupId === groupId));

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
      // 同一消息可有多条 pending（代打卡多人逐人入队），保留全部
      // 供成员集合判定；分类仍以首条为准。
      const inboxByMessageId = new Map();
      for (const item of inboxItems) {
        if (!item?.messageId || item.status !== 'pending') continue;
        const key = String(item.messageId);
        if (!inboxByMessageId.has(key)) inboxByMessageId.set(key, []);
        inboxByMessageId.get(key).push(item);
      }
      const auditByMessageId = new Map();
      for (const entry of auditLogs) {
        if (!entry?.messageId) continue;
        const key = String(entry.messageId);
        const previous = auditByMessageId.get(key);
        if (!previous || String(entry.createdAt || '') >= String(previous.createdAt || '')) {
          auditByMessageId.set(key, entry);
        }
      }
      // 零余额忽略决定（双模第二轮 B-P1-2）：detector 处理时落
      // 审计 details.idempotentIgnoredDecisions（成员+当时余额+
      // 业务日），gate 只消费决定、不再按当前余额重新推断。决定
      // 绑定消息版本：审计 rawText 须与当前文本一致，编辑后旧
      // 决定失效。
      const zeroDecisionsByMessageId = new Map();
      for (const entry of auditLogs) {
        if (!entry?.messageId) continue;
        const decisions = entry.details?.idempotentIgnoredDecisions;
        if (!Array.isArray(decisions)) continue;
        const key = String(entry.messageId);
        if (!zeroDecisionsByMessageId.has(key)) zeroDecisionsByMessageId.set(key, []);
        for (const decision of decisions) {
          if (isPlainObject(decision)) {
            zeroDecisionsByMessageId.get(key).push({
              decision, rawText: entry.rawText ?? null,
              rawTextHash: entry.details?.rawTextHash ?? null,
            });
          }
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

      const groupUserById = new Map(users
        .filter(item => item.primaryGroupId === groupId)
        .map(item => [String(item.id), item]));
      const groupUserByName = new Map(users
        .filter(item => item.primaryGroupId === groupId && item.name)
        .map(item => [String(item.name), item]));
      const events = messages.map((message) => {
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
        const inboxItemsForMessage = messageKey ? (inboxByMessageId.get(messageKey) || []) : [];
        const inboxItem = inboxItemsForMessage[0] || null;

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
        // 零余额幂等忽略分类（B-P1-2）：只认处理时持久化的忽略
        // 决定（成员+当时余额≤0+业务日+文本版本一致），不再用
        // 当前余额重新推断——余额后来上调不无故阻塞、后来归零
        // 不掩盖未处理汇报、自称/多行/兜底全量表述以决定为准。
        // 无决定（旧消息/审计缺失）不判 duplicate，fail-closed
        // 进 unrecorded 待处置。
        // 决定异常值校验（双模第三轮 N-P1-2）：balance 须为真数值
        // （null/''/false 的 Number() 归零不算）、kind 白名单、
        // 文本版本以 rawText 或其 sha256 绑定（长文本截断不误杀）。
        const textHash = createHash('sha256').update(text).digest('hex');
        const zeroDecisions = (messageKey
          ? (zeroDecisionsByMessageId.get(messageKey) || []) : [])
          // 摘要冲突不凭原文相等（双模第四轮 R4-P1-2）：完整
          // 摘要存在时只认摘要，rawText 可能被截断，编辑成截断
          // 前缀时原文相等而摘要不等，必须失效；无摘要旧审计
          // 才退回 rawText 比对。
          .filter(({ decision, rawText, rawTextHash }) => (typeof rawTextHash === 'string' && rawTextHash
            ? rawTextHash === textHash
            : rawText === text)
            && decision.userId !== null && decision.userId !== undefined
            && groupUserById.has(String(decision.userId))
            && typeof decision.balance === 'number'
            && Number.isFinite(decision.balance)
            && decision.balance <= 0
            && ['all_catch_up', 'plain_today'].includes(decision.kind)
            && decision.businessDate === targetDate);
        const zeroBalanceIdempotent = zeroDecisions.length > 0
          && !inboxItem && appliedRecords.length === 0
          && lockedRecords.length === 0 && !revoked && !hasFailure;
        const rawType = typeof message.raw?.messageType === 'string' ? message.raw.messageType : null;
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
        else if (rawType === 'unrecognizedMessage' && !text) classification = 'unrecorded_report_like';
        else if (duplicateCorroborated || zeroBalanceIdempotent) classification = 'duplicate';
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
        // 成员集合（双模第二轮 C-P0-4 三缺陷）：
        // 1) 发送者不无条件入集：有代报目标证据时发送者不是
        //    修正目标，防代打卡修错人；无目标证据自报才入集。
        // 2) 未解析成员不静默丢弃，memberIdentityUncertain 独立
        //    挡 gate。3) 终态逐人精确匹配，无 userId 不通配。
        // 历史时代推导（双模第四轮 N-P0-3）：存量 boundMessageVersion
        // 按其写入时代的成员推导语义重算候选，时代语义逐字保留：
        // era1=127bd49 旧 sha（发送者恒入集、无未解析概念）；
        // era2=b91a548 HMAC（「我」不入集、解析发送者姓名跳过、
        // 解析异常忽略）；era3=d90088f HMAC（自称入集、解析异常
        // 仅无证据时标未知）；era4=当前（解析异常有部分证据也
        // 标未知、版本绑未解析 ref 集合）。
        let parsedTargetNames = [];
        let parseFailed = false;
        if (detector?.parseMessage && text) {
          try {
            const parsed = detector.parseMessage(text, config, {
              timestamp: message.timestamp,
            });
            const rawName = parsed?.userName || parsed?.rejectedProxyName || null;
            if (rawName) {
              parsedTargetNames = String(rawName)
                .split(/[、,，/／]+/u).map(name => name.trim()).filter(Boolean);
            }
          } catch { parseFailed = true; }
        }
        const deriveMembers = era => {
          const memberIdSet = new Set();
          const unresolvedMembers = new Set();
          const addMember = id => {
            if (id !== null && id !== undefined && groupUserById.has(String(id))) {
              memberIdSet.add(String(id));
              return true;
            }
            return false;
          };
          if (era === 1) {
            // era1 原文语义：发送者+审计+逐行+待审+记录并集，
            // 姓名只查本群成员表，查不到静默丢弃。
            addMember(senderUser?.id);
            addMember(audit?.userId);
            for (const item of auditResults) {
              addMember(item?.userId);
              if (item?.userName && groupUserByName.has(String(item.userName))) {
                addMember(groupUserByName.get(String(item.userName)).id);
              }
            }
            for (const item of inboxItemsForMessage) {
              addMember(item.userId);
              if (item.userName && groupUserByName.has(String(item.userName))) {
                addMember(groupUserByName.get(String(item.userName)).id);
              }
            }
            for (const record of linkedRecords) addMember(record.userId);
            return { memberUserIds: [...memberIdSet].sort(), unresolvedMembers };
          }
          const addMemberEvidence = ({ userId = null, userName = null } = {}) => {
            if (userId !== null && userId !== undefined && userId !== '') {
              if (!addMember(userId)) unresolvedMembers.add(`id:${userId}`);
              return;
            }
            if (userName && String(userName).trim()) {
              const name = String(userName).trim();
              if (era === 2 && name === '我') return;
              if (era >= 3
                && (name === '我' || (senderUser && name === senderUser.name))) {
                if (!addMember(senderUser?.id)) unresolvedMembers.add('self:unknown');
                return;
              }
              if (groupUserByName.has(name)) addMember(groupUserByName.get(name).id);
              else unresolvedMembers.add(`name:${name}`);
            }
          };
          addMemberEvidence({ userId: audit?.userId });
          for (const item of auditResults) {
            addMemberEvidence({ userId: item?.userId, userName: item?.userName });
          }
          for (const item of inboxItemsForMessage) {
            addMemberEvidence({ userId: item.userId, userName: item.userName });
          }
          for (const record of linkedRecords) addMemberEvidence({ userId: record.userId });
          for (const { decision } of zeroDecisions) addMember(decision.userId);
          const unresolvedBeforeParse = new Set(unresolvedMembers);
          for (const name of parsedTargetNames) {
            if (era === 2 && senderUser && name === senderUser.name) continue;
            addMemberEvidence({ userName: name });
          }
          const parseUnresolved = [...unresolvedMembers]
            .filter(key => !unresolvedBeforeParse.has(key));
          if (era === 4 && parseFailed && (classification !== 'non_report' || keywordHit || suspected)) {
            // 解析异常未知目标（第六轮 C-P0-4、第七轮收窄
            // 回退）：分类不是纯闲聊，或关键词/疑似命中任一
            // 成立，解析抛错丢弃的目标一律生成 parse:unknown
            // 独立挡 gate；三者皆不成立的纯闲聊不误挡。不依赖
            // 分类函数是否蕴含信号未命中，条件本身完整。
            unresolvedMembers.add('parse:unknown');
          }
          if (era === 3 && parseFailed && memberIdSet.size === 0
            && unresolvedMembers.size === 0
            && BLOCKING_CLASSIFICATIONS.has(classification)) {
            unresolvedMembers.add('parse:unknown');
          }
          const hasTargetEvidence = memberIdSet.size > 0 || unresolvedMembers.size > 0
            || (era === 2 && parsedTargetNames
              .some(name => name !== senderUser?.name && name !== '我'));
          if (!hasTargetEvidence && (era === 2 || !parseFailed)) {
            addMember(senderUser?.id);
          }
          return {
            memberUserIds: [...memberIdSet].sort(), unresolvedMembers,
            parseUnresolvedCount: parseUnresolved.length
              + (unresolvedMembers.has('parse:unknown') ? 1 : 0),
          };
        };
        const { memberUserIds, unresolvedMembers, parseUnresolvedCount } = deriveMembers(4);
        // 零余额决定逐行对应（第六轮 B-P1-2）：决定 rowKey 须
        // 为 detector 格式（行内容 sha256 前16位#出现序），且
        // 摘要须对应当前文本的实际行、出现序不超过该行在文本
        // 中的出现次数；同成员同 rowKey 重复决定只计一行。
        // 审计带忽略行（reason=idempotent_zero_balance+rowKey）
        // 时决定集合须与忽略行集合按 userId+rowKey 精确相等；
        // 其余审计行逐行计数不得超过决定数。无 rowKey 的存量
        // 决定只在单决定单成员且审计行<=1 时认一行，任意自造
        // rowKey（如 row-a#1）一律不覆盖。
        if (classification === 'duplicate' && zeroBalanceIdempotent
          && !duplicateCorroborated) {
          const splitLines = typeof detector?.splitCheckinLines === 'function'
            ? detector.splitCheckinLines(text)
            : String(text || '').split(/\n/u).map(line => line.trim()).filter(Boolean);
          const lineHashCounts = new Map();
          for (const line of splitLines) {
            const hash = createHash('sha256').update(String(line))
              .digest('hex').slice(0, 16);
            lineHashCounts.set(hash, (lineHashCounts.get(hash) || 0) + 1);
          }
          const decisionKeys = new Set();
          const decisionCountByUser = new Map();
          let decisionsValid = true;
          for (const { decision } of zeroDecisions) {
            const id = String(decision.userId);
            const match = /^([a-f0-9]{16})#([1-9]\d*)$/u
              .exec(String(decision.rowKey || ''));
            if (!match) {
              // 存量无 rowKey 决定（第九轮 R9-P1-3/4 兼容）：
              // 决定形态本身即时代标记——现行 detector 决定
              // 必带 rowKey，全部决定无 rowKey 只可能是存量
              // 审计；其 rawTextHash 已绑定当前文本（上方
              // 过滤），按成员逐个计数认行（多决定多行同
              // 口径），混合形态（部分有键）不兼容 fail-closed。
              // 自造非格式 rowKey 仍不覆盖。
              if (decision.rowKey
                || zeroDecisions.some(({ decision: item }) => item.rowKey)
                || zeroDecisions.length > splitLines.length) {
                decisionsValid = false;
              }
              const legacyKey = `${id}|legacy#${decisionCountByUser.get(id) || 0}`;
              decisionKeys.add(legacyKey);
              decisionCountByUser.set(id, (decisionCountByUser.get(id) || 0) + 1);
              continue;
            }
            if (Number(match[2]) > (lineHashCounts.get(match[1]) || 0)) {
              decisionsValid = false;
            }
            const key = `${id}|${decision.rowKey}`;
            if (decisionKeys.has(key)) continue;
            decisionKeys.add(key);
            decisionCountByUser.set(id, (decisionCountByUser.get(id) || 0) + 1);
          }
          const ignoredRowKeys = new Set();
          const ignoredCountByUser = new Map();
          const rowCountByUser = new Map();
          let unattributedRows = 0;
          for (const item of auditResults) {
            const rowUserId = item?.userId
              || (item?.userName && groupUserByName.has(String(item.userName))
                ? groupUserByName.get(String(item.userName)).id : null);
            if (!rowUserId) { unattributedRows += 1; continue; }
            const id = String(rowUserId);
            if (item?.reason === 'idempotent_zero_balance'
              && typeof item?.rowKey === 'string' && item.rowKey) {
              ignoredRowKeys.add(`${id}|${item.rowKey}`);
              ignoredCountByUser.set(id, (ignoredCountByUser.get(id) || 0) + 1);
              continue;
            }
            rowCountByUser.set(id, (rowCountByUser.get(id) || 0) + 1);
          }
          // 混合行一对一（第八轮 B-P1-2）：忽略行集合是决定
          // 集合子集即可，剩余决定覆盖普通行；普通行须逐行
          // 身份消费——带 rowKey 精确匹配未消费决定，带 line
          // 按行摘要匹配未消费决定，无身份普通行不覆盖。
          const ignoredRowsMatch = [...ignoredRowKeys]
            .every(key => decisionKeys.has(key));
          const consumedDecisionKeys = new Set(ignoredRowKeys);
          let ordinaryRowsMatch = true;
          for (const item of auditResults) {
            const rowUserId = item?.userId
              || (item?.userName && groupUserByName.has(String(item.userName))
                ? groupUserByName.get(String(item.userName)).id : null);
            if (!rowUserId) continue;
            if (item?.reason === 'idempotent_zero_balance'
              && typeof item?.rowKey === 'string' && item.rowKey) continue;
            const id = String(rowUserId);
            let matchedKey = null;
            if (typeof item?.rowKey === 'string' && item.rowKey) {
              const candidate = `${id}|${item.rowKey}`;
              if (decisionKeys.has(candidate)
                && !consumedDecisionKeys.has(candidate)) matchedKey = candidate;
            } else if (typeof item?.line === 'string' && item.line.trim()) {
              const hash = createHash('sha256').update(item.line.trim())
                .digest('hex').slice(0, 16);
              matchedKey = [...decisionKeys].find(key =>
                key.startsWith(`${id}|${hash}#`)
                && !consumedDecisionKeys.has(key)) || null;
            } else if (zeroDecisions.every(({ decision }) => !decision.rowKey)) {
              // 存量无身份普通行：消费同成员一个未消费的
              // legacy 决定（一对一，数量上限仍由下方核算）。
              matchedKey = [...decisionKeys].find(key =>
                key.startsWith(`${id}|legacy#`)
                && !consumedDecisionKeys.has(key)) || null;
            }
            if (!matchedKey) { ordinaryRowsMatch = false; break; }
            consumedDecisionKeys.add(matchedKey);
          }
          // 一对一消费（第七轮 B-P1-2）：带键忽略行先消费
          // 对应决定，剩余决定才覆盖普通审计行；同一决定
          // 不得同时满足忽略行与另一普通行。按成员核算
          // 决定数 >= 忽略行数 + 普通行数。
          const allRowUsers = new Set([
            ...ignoredCountByUser.keys(), ...rowCountByUser.keys(),
          ]);
          const covered = decisionsValid && ignoredRowsMatch && ordinaryRowsMatch
            && memberUserIds.every(id => decisionCountByUser.has(id))
            && unattributedRows === 0
            && [...allRowUsers].every(id =>
              (decisionCountByUser.get(id) || 0)
                >= (ignoredCountByUser.get(id) || 0)
                  + (rowCountByUser.get(id) || 0))
            && unresolvedMembers.size === 0;
          if (!covered) classification = 'unrecorded_report_like';
        }
        const unresolvedMemberCount = unresolvedMembers.size;
        // 未解析成员不透明 ref（逐个确认用，不泄露姓名/id 原文）。
        const unresolvedMemberRefs = [...unresolvedMembers].sort()
          .map(key => hashOpaqueId('member', `${groupId}|${key}`).slice('member:'.length));
        const memberIdentityUncertain = unresolvedMemberCount > 0;
        // 身份不确定：无原消息标识（messageIdentityUncertain，禁止
        // 终态处置）或成员未解析（memberIdentityUncertain，独立
        // 挡 gate，须管理员确认成员后处置）。
        const messageIdentityUncertain = !messageKey;
        const identityUncertain = messageIdentityUncertain || memberIdentityUncertain;
        const eventId = hashOpaqueId('msg', messageKey
          || `uncertain|${groupId}|${message.timestamp ?? ''}|${senderKey}|${createHash('sha256').update(text).digest('hex')}`);
        // 消息版本（HMAC 不透明修订号）：文本、编辑/撤回、入账
        // 记录逐条内容、解析天数/日期、成员集合与未解析成员
        // ref 集合任一变化即版本变化，旧处置失效（未解析身份
        // 被替换而数量不变同样失效，双模第四轮 C-P0-4）。分类/
        // 待审存在性不入版本：管理员清除待审是处置正常后续。
        const editedAuditOnly = messageKey ? editedMessageIds.has(messageKey) : false;
        const edited = editedAuditOnly
          || message.raw?.edited === true || message.edited === true;
        const revokedEffective = revoked
          || message.raw?.revoked === true || message.revoked === true;
        const recordTuples = linkedRecords.map(record => [
          record.userId ?? null, record.days ?? null, record.date ?? null,
          Boolean(record.locked), Boolean(record.needsAdminReview),
        ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        const messageVersion = computeMessageVersion({
          text, edited, revoked: revokedEffective,
          records: recordTuples,
          parsedDate: parsedDateRaw, parsedDays: parsedDaysRaw ?? null,
          memberUserIds, unresolvedMemberCount, unresolvedMemberRefs,
        });
        // 存量候选重算（双模第四轮 N-P0-3，不对外输出）：逐时代
        // 按原文算法+输入语义重算——era1 旧无盐 sha256（127bd49：
        // textHash/审计编辑撤回/记录计数/era1 成员）；era2 HMAC
        // （b91a548：审计编辑撤回/era2 成员与未解析数）；era3
        // HMAC（d90088f：含 raw 编辑撤回标记/era3 成员与未解析
        // 数、无 ref 集合）。任一命中存量绑定即不 stale。
        const era1Members = deriveMembers(1).memberUserIds;
        const era2 = deriveMembers(2);
        const era3 = deriveMembers(3);
        const candidateMessageVersions = [
          { era: 1, version: createHash('sha256').update(JSON.stringify({
            textHash,
            edited: editedAuditOnly, revoked,
            recordCount: linkedRecords.length,
            appliedRecordCount: appliedRecords.length,
            lockedRecordCount: lockedRecords.length,
            parsedDate: parsedDateRaw, parsedDays: parsedDaysRaw ?? null,
            memberUserIds: era1Members,
          })).digest('hex').slice(0, 32) },
          { era: 2, version: computeMessageVersion({
            text, edited: editedAuditOnly, revoked,
            records: recordTuples,
            parsedDate: parsedDateRaw, parsedDays: parsedDaysRaw ?? null,
            memberUserIds: era2.memberUserIds,
            unresolvedMemberCount: era2.unresolvedMembers.size,
          }) },
          { era: 3, version: computeMessageVersion({
            text, edited, revoked: revokedEffective,
            records: recordTuples,
            parsedDate: parsedDateRaw, parsedDays: parsedDaysRaw ?? null,
            memberUserIds: era3.memberUserIds,
            unresolvedMemberCount: era3.unresolvedMembers.size,
          }) },
        ];
        const legacyMessageVersion = candidateMessageVersions[0].version;
        const eventProbe = {
          classification, revoked: revokedEffective, edited, messageVersion,
          legacyMessageVersion, _candidateMessageVersions: candidateMessageVersions,
          memberUserIds, unresolvedMemberRefs,
          _editedAuditOnly: editedAuditOnly, _revokedAuditOnly: revoked,
          _auditMissing: !audit,
        };
        const eventDispositions = dispositionsByEventId.get(eventId) || [];
        const validTerminal = eventDispositions.filter(entry =>
          dispositionMatchesEvent(entry, eventProbe));
        // handled 口径（C-P0-4）：逐人终态必须精确成员匹配，
        // 无 userId 终态不通配任何成员；无成员事件只认事件级
        // （无 userId）终态或管理员确认成员的终态。未解析成员
        // 须有管理员确认（memberConfirmation+admin_approved）的
        // 版本匹配终态才解除 identity 阻塞。
        // 未解析成员逐个确认（双模第三轮 P0-4）：每个 ref 须有
        // 一条带该 ref 的管理员确认终态；仅一个未解析成员时旧式
        // 无 ref 管理员确认终态可覆盖该一个（存量兼容），一条
        // 终态绝不解除全部未解析成员。
        const adminConfirmedForRef = ref => validTerminal.some(entry =>
          entry.memberConfirmation === true
          && hasCompleteAdminApproval(entry)
          && Boolean(entry.userId)
          && (entry.unresolvedMemberRef === ref
            || (!entry.unresolvedMemberRef && unresolvedMemberRefs.length === 1)));
        // 旧迁移补登记只覆盖自身成员（第六轮 R6-P0-1）：不再以
        // 一条登记整表豁免全部成员与未解析身份。无 userId 的旧
        // 登记只覆盖单成员事件的该成员；未解析身份只在全部为
        // 解析异常未知目标（parse:unknown）且登记覆盖自身成员
        // 时随登记解除，具名未解析成员仍须逐个管理员确认。
        const legacyRegisteredFor = memberId => validTerminal.some(entry =>
          isLegacyMigratedRegisterOnly(entry)
          && legacyEntryProvenMemberId(entry, memberUserIds)
            === String(memberId));
        const legacyCoversOwnMember = memberUserIds.length > 0
          && memberUserIds.every(memberId => legacyRegisteredFor(memberId));
        // parse:unknown 归属（第八轮 R6-P0-1）：全部已识别
        // 成员被旧登记覆盖不证明未知目标归属，旧登记不得
        // 解除；未知目标只认逐 ref 管理员确认终态。
        const unresolvedHandled = unresolvedMemberRefs
          .every(adminConfirmedForRef);
        const adminConfirmedTerminal = unresolvedMemberRefs.length > 0
          ? unresolvedHandled
          : validTerminal.some(entry => entry.memberConfirmation === true
            && hasCompleteAdminApproval(entry) && Boolean(entry.userId));
        const membersHandled = memberUserIds.length === 0
          ? validTerminal.some(entry => !entry.userId) || adminConfirmedTerminal
            || legacyCoversOwnMember
          : memberUserIds.every(memberId => legacyRegisteredFor(memberId)
            || validTerminal.some(entry =>
              entry.userId && String(entry.userId) === memberId));
        const handled = membersHandled && unresolvedHandled
          && !messageIdentityUncertain;
        // stale 已执行修正逐条独立阻塞（双模第三轮 P0-1、第四轮
        // R4-P0-1/R4-P1-3）：当前消息整体 handled 不得掩盖 stale
        // 残留；解除须同成员合格终态明确引用该 stale 条目——
        // adjustment 累计冲销达到来源扣减量（部分冲销不解除
        // 整笔，剩余量继续阻塞）、管理员 no_action 核对确认
        // 保留剩余、或管理员批准的 corrected supersede（普通
        // 非管理员重扣不证明净额已核对，不解除）。覆盖条目
        // userId 必须与 stale 条目一致，他人处置不解除。
        // history 中 stateApplied 条目不依赖 requiresManualStateReview
        // 标记存在与否，一律按残留判定（旧 history 无标记同样挡）。
        const deductionOf = dispositionDeductionOf;
        // 覆盖池：版本匹配终态及其 history（分次冲销的先行
        // adjustment 在后续条目 history 中），按 dispositionId 去重。
        const coverPoolById = new Map();
        for (const entry of validTerminal) {
          coverPoolById.set(entry.dispositionId, entry);
          for (const item of (Array.isArray(entry.history) ? entry.history : [])) {
            if (!item?.dispositionId || coverPoolById.has(item.dispositionId)) continue;
            // history 旧版管理员批准版本核对（第五轮 C-P0-1）：
            // 历史管理员 no_action/corrected 批准依赖当时消息
            // 版本，版本不匹配当前事件时不进覆盖池；已真实执行
            // 的 adjustment 冲销金额跨版本累计仍进池。
            const isAdminApproval = hasCompleteAdminApproval(item)
              && item.formula?.kind !== 'adjustment'
              && (item.dispositionType === 'no_action'
                || item.dispositionType === 'corrected');
            if (isAdminApproval && !dispositionMatchesEvent(item, eventProbe)) {
              continue;
            }
            coverPoolById.set(item.dispositionId, item);
          }
        }
        const coverPool = [...coverPoolById.values()];
        const staleCoveredBy = staleEntry => {
          const referencing = coverPool.filter(entry =>
            entry !== staleEntry
            && entry.dispositionId !== staleEntry.dispositionId
            && Boolean(entry.userId) && Boolean(staleEntry.userId)
            && String(entry.userId) === String(staleEntry.userId)
            && (entry.supersedesDispositionId === staleEntry.dispositionId
              || entry.linkedDispositionId === staleEntry.dispositionId));
          // 管理员提前覆盖排除 adjustment（第五轮 R4-P0-1）：
          // 批准部分冲销不等于批准保留剩余量，adjustment 只按
          // 下方累计金额判定；批准字段须完整。
          if (referencing.some(entry =>
            entry.formula?.kind !== 'adjustment'
            && hasCompleteAdminApproval(entry)
            && isHandledDisposition(entry)
            && ((entry.dispositionType === 'no_action'
              // 净额批准单一来源归属（第六轮 R4-P1-3）：no_action
              // 只覆盖 linked 指向的来源（无 linked 才认
              // supersedes），一份批准不得同时覆盖两个来源。
              && (entry.linkedDispositionId
                ? entry.linkedDispositionId === staleEntry.dispositionId
                : entry.supersedesDispositionId === staleEntry.dispositionId))
              || (entry.dispositionType === 'corrected'
                && entry.stateApplied === true
                && entry.supersedesDispositionId === staleEntry.dispositionId)))) {
            return true;
          }
          const deduction = deductionOf(staleEntry);
          if (deduction === null || deduction < 1) return false;
          // 金额归属单一来源（第五轮 R5-P0-1）：一笔 adjustment
          // 只归属 linked 指向的来源（无 linked 的存量才归属
          // supersedes），linked 与 supersedes 指向不同扣减时
          // 不得双覆盖。
          const reversed = referencing
            .filter(entry => entry.formula?.kind === 'adjustment'
              && entry.stateApplied === true
              && isHandledDisposition(entry)
              && (entry.linkedDispositionId
                ? entry.linkedDispositionId === staleEntry.dispositionId
                : entry.supersedesDispositionId === staleEntry.dispositionId))
            .reduce((sum, entry) => sum + dispositionReversedAmountOf(entry), 0);
          return reversed >= deduction;
        };
        const staleEntries = [];
        const staleSeen = new Set();
        const pushStale = entry => {
          const id = entry?.dispositionId || null;
          if (id && staleSeen.has(id)) return;
          if (id) staleSeen.add(id);
          staleEntries.push(entry);
        };
        for (const entry of eventDispositions) {
          if (isHandledDisposition(entry) && entry.stateApplied === true
            && !dispositionMatchesEvent(entry, eventProbe)) {
            pushStale(entry);
          }
          for (const item of (Array.isArray(entry.history) ? entry.history : [])) {
            // adjustment 是冲销而非扣减残留，其来源条目单独判定。
            if (item?.stateApplied === true
              && item.formula?.kind !== 'adjustment'
              && !staleCoveredBy(item)) {
              pushStale(item);
            }
          }
        }
        // 双键并存双终态（P0-5）：同一成员两条互不引用、都版本
        // 匹配且都已改状态的终态 = 双重修正证据，独立阻塞；
        // adjustment 引用原修正的组合不算双重。registerOnly
        // 补登记与 corrected 并存同理（旧补登记 stateApplied=true）。
        const validAppliedByUser = new Map();
        for (const entry of validTerminal) {
          if (entry.stateApplied !== true || !entry.userId) continue;
          const list = validAppliedByUser.get(String(entry.userId)) || [];
          list.push(entry);
          validAppliedByUser.set(String(entry.userId), list);
        }
        for (const list of validAppliedByUser.values()) {
          if (list.length < 2) continue;
          const ids = new Set(list.map(entry => entry.dispositionId));
          const unrelated = list.filter(entry =>
            !ids.has(entry.linkedDispositionId)
            && !ids.has(entry.supersedesDispositionId));
          if (unrelated.length > 1) unrelated.slice(1).forEach(pushStale);
        }
        const staleStateAppliedBlocking = staleEntries.some(entry => !staleCoveredBy(entry));
        // 未终态已执行阻塞（双模第三轮 P0-7）：audit_pending/
        // state_applied/ready_to_finalize/state_executing/uncertain
        // 且可能已改状态的记录，即使编辑成 non_report 也独立挡
        // gate，直至补审计落终态后按 stale 口径处置。
        const pendingExecutedBlocking = eventDispositions.some(entry =>
          isPendingExecutedDisposition(entry)
          || (Array.isArray(entry.history) ? entry.history : [])
            .some(item => isPendingExecutedDisposition(item)));
        // 身份不确定独立挡 gate（双模第四轮 C-P0-4）：成员未解析
        // 不依赖分类（已入账分类带未解析代报成员同样是部分
        // 未核对）；无消息标识只在汇报类/阻塞分类下挡，纯闲聊
        // 无 id 不误挡。
        const evidenceUnresolvedCount = unresolvedMemberCount
          - Math.min(parseUnresolvedCount || 0, unresolvedMemberCount);
        // 纯解析未解析目标不豁免（第五轮 C-P0-4）：recorded/
        // duplicate 分类下解析出的未解析代报目标同样挡 gate，
        // 已入账部分成员不掩盖未核对目标；纯闲聊（非汇报类）
        // 解析姓名不误挡。
        const identityUncertainBlocking = !handled
          && (evidenceUnresolvedCount > 0
            || ((parseUnresolvedCount || 0) > 0
              && (BLOCKING_CLASSIFICATIONS.has(classification)
                || classification === 'recorded'
                || classification === 'duplicate'
                || keywordHit || suspected))
            || (messageIdentityUncertain
              && (BLOCKING_CLASSIFICATIONS.has(classification)
                || keywordHit || suspected)));
        const disposition = validTerminal[0]
          || eventDispositions.find(entry => isHandledDisposition(entry))
          || eventDispositions[0]
          || null;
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
          edited,
          revoked: revokedEffective,
          memberUserIds,
          appliedMemberUserIds: [...new Set(appliedRecords
            .map(record => record.userId).filter(Boolean).map(String))].sort(),
          memberBinding: memberUserIds.length === 0
            ? 'unidentified'
            : (memberUserIds.length === 1 ? 'identified' : 'multi'),
          identityUncertain,
          messageIdentityUncertain,
          memberIdentityUncertain,
          unresolvedMemberCount,
          unresolvedMemberRefs,
          identityUncertainBlocking,
          staleStateAppliedBlocking,
          pendingExecutedBlocking,
          zeroBalanceDecision: zeroDecisions.length > 0,
          messageVersion,
          // 内部字段：旧版版本兼容迁移用，GET 输出前剥离（无盐
          // 摘要不得对外，见 messageVersion HMAC 口径）。
          _legacyMessageVersion: legacyMessageVersion,
          _candidateMessageVersions: candidateMessageVersions,
          handled,
          disposition: disposition
            ? publicDisposition(disposition, { event: eventProbe })
            : null,
          dispositions: eventDispositions.map(entry =>
            publicDisposition(entry, { event: eventProbe })),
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
      // 事件完全消失的已执行处置仍挡 gate（双模第四轮
      // R4-P0-2）：从账本反向扫描本群本业务日处置，eventId
      // 不在当前流水中的已改状态终态/未终态不得脱离发送门；
      // 终态只有同事件同成员的足额 adjustment 终态或管理员
      // no_action 终态引用才解除（恢复路径见 POST orphan
      // stale-clearing）。registerOnly 旧补登记 stateApplied=true
      // 同口径。未执行终态（dismissed/no_action/registerOnly
      // stateApplied=false）不挡。
      const presentEventIds = new Set(events.map(event => event.eventId));
      const orphanEntries = Object.values(dispositionLedger?.entries || {})
        .filter(entry => entry?.groupId === groupId && entry?.date === targetDate
          && entry?.eventId && !presentEventIds.has(String(entry.eventId)));
      const orphanByEventId = new Map();
      for (const entry of orphanEntries) {
        const list = orphanByEventId.get(String(entry.eventId)) || [];
        list.push(entry);
        orphanByEventId.set(String(entry.eventId), list);
      }
      let orphanStaleBlocking = 0;
      let orphanPendingBlocking = 0;
      const orphanDeductionOf = dispositionDeductionOf;
      // 旧两条补登记 orphan 不重新阻塞（第六轮 R6-P0-1 收窄）：
      // 只有旧三段键迁移的无版本补登记顶层条目（history 快照
      // 与新写入 registerOnly 不豁免）事件消失时不计 orphan
      // stale；其余已执行终态仍阻塞待冲销/核对。
      const isLegacyAdminRegistered = entry =>
        isLegacyMigratedRegisterOnly(entry);
      for (const list of orphanByEventId.values()) {
        const poolById = new Map();
        for (const entry of list) {
          poolById.set(entry.dispositionId, entry);
          for (const item of (Array.isArray(entry.history) ? entry.history : [])) {
            if (item?.dispositionId && !poolById.has(item.dispositionId)) {
              poolById.set(item.dispositionId, item);
            }
          }
        }
        const pool = [...poolById.values()];
        const covered = staleEntry => {
          const referencing = pool.filter(entry =>
            entry.dispositionId !== staleEntry.dispositionId
            && Boolean(entry.userId) && Boolean(staleEntry.userId)
            && String(entry.userId) === String(staleEntry.userId)
            && (entry.supersedesDispositionId === staleEntry.dispositionId
              || entry.linkedDispositionId === staleEntry.dispositionId));
          // 与事件内口径一致（第五轮）：管理员 corrected 须
          // supersedes 当前残留、排除 adjustment、批准完整；
          // 仅 linked 的管理员 corrected 不覆盖 orphan 残留。
          if (referencing.some(entry => isHandledDisposition(entry)
            && entry.formula?.kind !== 'adjustment'
            && hasCompleteAdminApproval(entry)
            && ((entry.dispositionType === 'no_action'
              && (entry.linkedDispositionId
                ? entry.linkedDispositionId === staleEntry.dispositionId
                : entry.supersedesDispositionId === staleEntry.dispositionId))
              || (entry.dispositionType === 'corrected'
                && entry.stateApplied === true
                && entry.supersedesDispositionId === staleEntry.dispositionId)))) return true;
          const deduction = orphanDeductionOf(staleEntry);
          if (deduction === null || deduction < 1) return false;
          return referencing
            .filter(entry => entry.formula?.kind === 'adjustment'
              && entry.stateApplied === true && isHandledDisposition(entry)
              && (entry.linkedDispositionId
                ? entry.linkedDispositionId === staleEntry.dispositionId
                : entry.supersedesDispositionId === staleEntry.dispositionId))
            .reduce((sum, entry) => sum + dispositionReversedAmountOf(entry), 0)
            >= deduction;
        };
        for (const entry of list) {
          if (isHandledDisposition(entry) && entry.stateApplied === true
            && entry.formula?.kind !== 'adjustment'
            && !isLegacyAdminRegistered(entry) && !covered(entry)) {
            orphanStaleBlocking += 1;
          }
          for (const item of (Array.isArray(entry.history) ? entry.history : [])) {
            if (item?.stateApplied === true
              && item.formula?.kind !== 'adjustment'
              && isHandledDisposition(item)
              && !isLegacyAdminRegistered(item) && !covered(item)) {
              orphanStaleBlocking += 1;
            }
            // history 未终态 adjustment 计 pending（第五轮
            // R4-P0-2）：来源被覆盖也不脱离 gate。
            if (isPendingExecutedDisposition(item)) {
              orphanPendingBlocking += 1;
            }
          }
          if (isPendingExecutedDisposition(entry)) {
            orphanPendingBlocking += 1;
          }
        }
      }
      const orphanExecutedBlocking = orphanStaleBlocking + orphanPendingBlocking;
      const staleStateAppliedBlocking = events
        .filter(event => event.staleStateAppliedBlocking).length
        + orphanStaleBlocking;
      const pendingExecutedBlocking = events
        .filter(event => event.pendingExecutedBlocking).length
        + orphanPendingBlocking;
      const identityUncertainBlocking = events
        .filter(event => event.identityUncertainBlocking).length;
      const coverageComplete = !truncated && !auditTruncated && !inboxTruncated
        && withinRetention && detectorAvailable
        && !sourceErrors.users && !sourceErrors.messages
        && !sourceErrors.records && !sourceErrors.inbox && !sourceErrors.audit
        && !sourceErrors.dispositions && !sourceErrors.config;
      // 统一数据修订版本（Astra P0-6）：群+业务日口径覆盖消息、
      // 编辑撤回（经 messageVersion）、入账记录、待审、处置、重置
      // 标记与本群成员状态。发送要求预览/对账/发送同版本。
      const dataRevision = createHash('sha256').update(JSON.stringify({
        groupId, date: targetDate,
        reset: [config.lastReset ?? null, config.lastResetTime ?? null],
        events: events.map(event => [
          event.eventId, event.messageVersion, event.classification, event.handled,
          event.staleStateAppliedBlocking, event.identityUncertainBlocking,
          event.pendingExecutedBlocking,
        ]),
        records: records
          .filter(record => record && (!record.chatId || record.chatId === groupId))
          .map(record => [
            record.id ?? null, record.userId ?? null, record.date ?? null,
            record.days ?? null, Boolean(record.locked),
            Boolean(record.needsAdminReview), record.messageId ?? null,
          ])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        inbox: inboxItems.map(item => [item.id ?? null, item.status ?? null, item.messageId ?? null])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        orphan: [orphanStaleBlocking, orphanPendingBlocking],
        dispositions: Object.entries(dispositionLedger?.entries || {})
          .filter(([, entry]) => entry?.groupId === groupId && entry?.date === targetDate)
          .map(([key, entry]) => [key, entry.status, entry.fingerprint ?? null, entry.boundMessageVersion ?? null])
          .sort((a, b) => a[0].localeCompare(b[0])),
        users: users.filter(user => user.primaryGroupId === groupId)
          .map(user => [String(user.id), Number(user.unreadDays || 0), Boolean(user.isRead), Boolean(user.frozen)])
          .sort((a, b) => a[0].localeCompare(b[0])),
      })).digest('hex');
      return {
        groupId,
        date: targetDate,
        dataRevision,
        summary: {
          totalReceived: events.length,
          reportLike: recorded + unrecordedReportLike + (byClassification.duplicate || 0),
          recorded,
          recordedPartial,
          recordedLocked,
          unrecordedReportLike,
          handledUnrecorded,
          unhandledUnrecorded,
          staleStateAppliedBlocking,
          pendingExecutedBlocking,
          orphanExecutedBlocking,
          identityUncertainBlocking,
          appliedRecordCount: events.reduce((sum, event) => sum + event.appliedRecordCount, 0),
          lockedRecordCount: events.reduce((sum, event) => sum + event.lockedRecordCount, 0),
          byClassification,
          gate: {
            balanced: unhandledUnrecorded === 0
              && staleStateAppliedBlocking === 0
              && pendingExecutedBlocking === 0
              && identityUncertainBlocking === 0 && coverageComplete,
            definition: 'balanced=true 要求 unhandledUnrecorded=0（locked/partial/pending 等未入账条目须已入账或已处置落库）、staleStateAppliedBlocking=0（已改状态处置失效/事件消失残留须足额冲销或管理员核对）、pendingExecutedBlocking=0（已执行未终态须补审计落终态）、identityUncertainBlocking=0（成员未解析须管理员逐个确认处置）、未截断、且在流水保留期内；计数为消息级，代打卡多人消息以 appliedRecordCount/lockedRecordCount 辅助核对人数。',
          },
        },
        coverage: {
          windowStart: formatBeijingIso(window.windowStart),
          windowEnd: formatBeijingIso(window.windowEnd),
          truncated,
          auditTruncated,
          detectorAvailable,
          inboxTruncated,
          usersUnavailable: sourceErrors.users,
          messagesUnavailable: sourceErrors.messages,
          recordsUnavailable: sourceErrors.records,
          inboxUnavailable: sourceErrors.inbox,
          auditUnavailable: sourceErrors.audit,
          dispositionsUnavailable: sourceErrors.dispositions,
          configUnavailable: sourceErrors.config,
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
      for (const event of result.events || []) {
        delete event._legacyMessageVersion;
        delete event._candidateMessageVersions;
      }
      return res.json({ success: true, ...result });
    } catch (error) {
      if (error?.code === 'INVALID_MESSAGE_EVENTS_QUERY') {
        return res.status(400).json({ success: false, code: error.code, error: 'date 必须为有效 YYYY-MM-DD 日期' });
      }
      return res.status(503).json({ success: false, code: 'MUSE_MESSAGE_EVENTS_UNAVAILABLE', error: '消息对账查询不可用' });
    }
  });

  // 核实不确定处置的原执行结果（Astra P0-2/P0-3）：先查确定化
  // 状态事件/审计凭证，查到即已执行；查不到且当前状态仍等于
  // 算式修正前，才证明未执行；其余一律 uncertain，禁止自动
  // 重放或改参接管，交人工核对。
  async function verifyDispositionExecution({ db: verifyDb, entry, user }) {
    if (!entry?.userId || entry.registerOnly
      || entry.stateCommandRequired === false
      || (entry.action === null && !entry.formula && !entry.formulaText)) {
      return { outcome: 'verified_not_executed', credential: null };
    }
    const dispositionId = entry.dispositionId;
    // 凭证完整性（双模第三轮 P0-2）：双路查询成功为空本身不证明
    // 未执行——审计全局 5000 条截断、旧分步回退路径都可能让已
    // 执行无凭证。只有执行意图落盘时标记 credentialAtomic（状态
    // +确定化事件 disp-state:+确定化审计 disp-state-audit: 同一
    // SQLite 事务提交、事件无保留删除、disp- 审计豁免 5000 裁剪）
    // 且当前 db 仍提供事务协调器时，空结果才构成未执行证明；
    // 否则一律 uncertain 交人工，绝不只按余额推断。查询失败、
    // 非数组、函数缺失同样 uncertain。
    let queryFailed = !dispositionId;
    if (dispositionId && typeof verifyDb.listReadingStateEvents === 'function') {
      const events = await verifyDb.listReadingStateEvents({ userId: entry.userId })
        .catch(() => null);
      if (Array.isArray(events)) {
        const found = events.find(item => item?.id === `disp-state:${dispositionId}`
          || item?.payload?.dispositionId === dispositionId);
        if (found) {
          return {
            outcome: 'verified_executed',
            credential: {
              previousState: entry.previousState ?? null,
              nextState: found.state ?? entry.nextState ?? null,
              changed: true,
              stateEventId: found.id,
            },
          };
        }
      } else {
        queryFailed = true;
      }
    } else if (dispositionId) {
      queryFailed = true;
    }
    if (dispositionId && typeof verifyDb.listReadingStateAuditEntries === 'function') {
      const auditIds = [`disp-audit:${dispositionId}`, `disp-state-audit:${dispositionId}`];
      const batches = await Promise.all(auditIds.map(id =>
        verifyDb.listReadingStateAuditEntries({ id }).catch(() => null)));
      const rows = batches.every(batch => Array.isArray(batch)) ? batches.flat() : null;
      if (Array.isArray(rows)) {
        const found = rows.find(row => auditIds.includes(row?.id));
        if (found) {
          return {
            outcome: 'verified_executed',
            credential: {
              previousState: found.previousState ?? entry.previousState ?? null,
              nextState: found.nextState ?? entry.nextState ?? null,
              changed: true,
              stateEventId: entry.stateEventId ?? null,
            },
          };
        }
      } else {
        queryFailed = true;
      }
    } else if (dispositionId) {
      queryFailed = true;
    }
    if (queryFailed) return { outcome: 'uncertain', credential: null };
    // 无 executionId 的存量 intent 不判完整（第五轮 C-P0-2）：
    // credentialAtomic 标记 alone 不证明历史执行传入了
    // executionId 生成确定化凭证，双空不构成未执行证明。
    // 双空只在凭证保留窗内构成未执行证明（第六轮 C-P0-2）：
    // 执行意图/claim 时间超出 365 天保留期时凭证可能已被合法
    // 清理，双空不得误判未执行；时间缺失/损坏同样 uncertain。
    const intentAt = Date.parse(
      entry.executionIntent?.startedAt || entry.claimedAt || '',
    );
    const intentAgeMs = nowProvider().getTime() - intentAt;
    const withinCredentialRetention = Number.isFinite(intentAt)
      && intentAgeMs >= 0 && intentAgeMs <= DISPOSITION_RETENTION_MS;
    const credentialComplete = entry.executionIntent?.credentialAtomic === true
      && entry.executionIntent.executionId === dispositionId
      && withinCredentialRetention
      && typeof verifyDb.applyReadingStateMutation === 'function';
    if (!credentialComplete) return { outcome: 'uncertain', credential: null };
    let formula = entry.formula || null;
    if (!formula && typeof entry.formulaText === 'string') {
      const match = /^未读(\d+)[−+\-](\d+)=(\d+)$/u.exec(entry.formulaText.trim());
      if (match) {
        formula = {
          previousUnreadDays: Number(match[1]),
          completedDays: Number(match[2]),
          nextUnreadDays: Number(match[3]),
        };
      }
    }
    if (!user) return { outcome: 'uncertain', credential: null };
    if (formula) {
      if (formula.completedDays === 0) {
        return { outcome: 'verified_not_executed', credential: null };
      }
      if (Number(user.unreadDays || 0) === formula.previousUnreadDays) {
        return { outcome: 'verified_not_executed', credential: null };
      }
      return { outcome: 'uncertain', credential: null };
    }
    if (entry.action === 'freeze_user') {
      return user.frozen
        ? { outcome: 'uncertain', credential: null }
        : { outcome: 'verified_not_executed', credential: null };
    }
    if (entry.action === 'unfreeze_user') {
      return user.frozen
        ? { outcome: 'verified_not_executed', credential: null }
        : { outcome: 'uncertain', credential: null };
    }
    return { outcome: 'uncertain', credential: null };
  }
  // 未入账处置落库：人工修正与原 message-events 条目关联。
  // handledBy 由服务端按 Token 身份派生，客户端不得自报；批准依据必填。
  // Astra 补审整改口径：
  // - 算式结构化：服务端按修正前/完成/修正后计算并生成 canonical
  //   formulaText，payload 与算式一致校验，执行时事务内复核当前值，
  //   过期 409；补读/当日已读分开，冻结/解冻独立语义不套天数算式。
  // - 成员绑定：修正目标须在事件成员集合内，多人逐人处置齐全才
  //   解除阻塞；成员未识别须 memberConfirmation+admin_approved；
  //   registerOnly 同约束；身份不确定事件禁止终态处置。
  // - 执行原子性：执行前持久化 state_executing 意图+预期状态，
  //   状态事件 id 按 dispositionId 确定化去重，guard 在提交事务内
  //   校验 claim 所有权与当前值；结果不确定禁止自动重放/改参接管，
  //   接管前先核实执行凭证（状态事件/审计/当前状态）。
  // - 同参重试执行前复核版本/分类/入账/成员，已正常入账拒绝重复
  //   修正；审计按 dispositionId 去重，未确认持久化 audit_pending
  //   可补写，确认后才终态；registerOnly/no_action stateApplied=false。
  router.post('/message-events/dispositions', requireKnownAuth, async (req, res) => {
    if (!hasMuseCapability(req.admin, 'allowReadingStateWrite')) {
      return res.status(403).json({ success: false, code: 'MUSE_DISPOSITION_FORBIDDEN', error: '未入账处置未授权' });
    }
    const body = req.body || {};
    const allowedKeys = [
      'groupId', 'date', 'eventId', 'userId', 'action', 'payload',
      'correctionDays', 'formulaText', 'formula', 'reason', 'approvalBasis',
      'approvalNote', 'registerOnly', 'dispositionType', 'memberConfirmation',
      'linkedDispositionId', 'unresolvedMemberRef',
    ];
    const {
      groupId, date, eventId, userId = null, action = null, payload = {},
      correctionDays = null, formulaText = null, formula = null, reason,
      approvalBasis, approvalNote = null, registerOnly = false,
      dispositionType = null, memberConfirmation = false, linkedDispositionId = null,
      unresolvedMemberRef = null,
    } = body;
    const invalid = error => res.status(400).json({ success: false, code: 'INVALID_DISPOSITION_PAYLOAD', error });
    if (!isPlainObject(body) || Object.keys(body).some(key => !allowedKeys.includes(key))) {
      return invalid('请求字段不合法');
    }
    if (typeof groupId !== 'string' || !GROUP_PATTERN.test(groupId)) return invalid('必须提供有效的 groupId');
    if (!isMuseGroupAllowed(req.admin, groupId)) {
      return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '群组超出 Token 范围' });
    }
    // POST 等迁移+清理完成再读账本（第五轮 C-P1-3）：首次
    // POST 不得在迁移标记落盘/清理完成前按旧口径执行。
    await dispositionMigrationReady.catch(() => null);
    await dispositionCleanupReady;
    // 执行互斥（C-P0-3）：同群处置全程串行，claim 接管与状态
    // 提交同锁；等待超时按 in_progress 拒绝。
    const releaseDispositionLock = await acquireDispositionExecutionLock(groupId, { timeoutMs: dispositionLockTimeoutMs });
    if (!releaseDispositionLock) {
      return res.status(409).json({
        success: false, code: 'MUSE_DISPOSITION_IN_PROGRESS',
        error: '同群处置正在执行中，稍后同参数重试',
      });
    }
    try {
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
    if (typeof memberConfirmation !== 'boolean') return invalid('memberConfirmation 必须是布尔值');
    if (linkedDispositionId !== null
      && (typeof linkedDispositionId !== 'string' || !linkedDispositionId.trim()
        || linkedDispositionId.length > 128)) return invalid('linkedDispositionId 无效');
    if (unresolvedMemberRef !== null
      && (typeof unresolvedMemberRef !== 'string'
        || !/^[a-f0-9]{16}$/u.test(unresolvedMemberRef))) return invalid('unresolvedMemberRef 无效');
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
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 200) return invalid('reason 必填且不超过 200 字');
    if (!DISPOSITION_APPROVAL_BASES.has(approvalBasis)) {
      return invalid('approvalBasis 必须为 standing_authorization、admin_approved 或 designated_handler');
    }
    if (approvalNote !== null && (typeof approvalNote !== 'string' || approvalNote.length > 200)) return invalid('approvalNote 无效');
    if (approvalBasis === 'admin_approved'
      && (typeof approvalNote !== 'string' || !approvalNote.trim())) {
      return invalid('approvalBasis=admin_approved 时 approvalNote 必填且须注明批准出处');
    }
    // 新校验（>=4字+代录契约）在既有查找后执行（第六轮
    // R6-P1-1/R4-P1-3）：历史同参重交/finalize 按旧契约受理，
    // 新建/改参才适用新校验，不在此提前拒绝旧合法请求。
    if (correctionDays !== null && (!Number.isInteger(correctionDays) || correctionDays < 0 || correctionDays > 30)) {
      return invalid('correctionDays 必须是 0..30 整数');
    }
    if (formulaText !== null && (typeof formulaText !== 'string' || formulaText.length > 100)) return invalid('formulaText 无效');

    // 结构化算式解析与服务端计算（Astra P0-5）。冻结/解冻独立
    // 语义不套天数算式；dismissed/no_action 不得携带算式。
    const freezeSemantics = action === 'freeze_user' || action === 'unfreeze_user';
    const needsFormula = (resolvedType === 'corrected' && !freezeSemantics)
      || resolvedType === 'registered';
    let structuredFormula = null;
    let canonicalFormulaText = null;
    if (freezeSemantics) {
      if (formula !== null || formulaText !== null
        || (correctionDays !== null && correctionDays !== 0)) {
        return invalid('freeze_user/unfreeze_user 为独立状态语义，不得携带天数算式');
      }
    } else if (needsFormula) {
      if (formula !== null) {
        if (!isPlainObject(formula)
          || Object.keys(formula).some(key => !['previousUnreadDays', 'completedDays', 'nextUnreadDays', 'kind'].includes(key))
          || !Number.isInteger(formula.previousUnreadDays)
          || !Number.isInteger(formula.completedDays)
          || !Number.isInteger(formula.nextUnreadDays)
          || formula.previousUnreadDays < 0 || formula.previousUnreadDays > 30
          || formula.completedDays < 0 || formula.completedDays > 30
          || formula.nextUnreadDays < 0 || formula.nextUnreadDays > 30
          || (formula.kind !== undefined && !['backfill', 'today_read', 'adjustment'].includes(formula.kind))) {
          return invalid('formula 须为 {previousUnreadDays, completedDays, nextUnreadDays, kind?} 整数');
        }
        structuredFormula = {
          previousUnreadDays: formula.previousUnreadDays,
          completedDays: formula.completedDays,
          nextUnreadDays: formula.nextUnreadDays,
          kind: formula.kind || (formula.completedDays === 1 && formula.nextUnreadDays === formula.previousUnreadDays - 1
            ? 'today_read' : 'backfill'),
        };
      } else if (typeof formulaText === 'string') {
        const match = /^未读(\d+)[−-](\d+)=(\d+)$/u.exec(formulaText.trim());
        if (!match) {
          return invalid('formulaText 须为结构化算式 未读<修正前>−<完成>=<修正后>，或改用 formula 对象');
        }
        structuredFormula = {
          previousUnreadDays: Number(match[1]),
          completedDays: Number(match[2]),
          nextUnreadDays: Number(match[3]),
          kind: Number(match[2]) === 1 ? 'today_read' : 'backfill',
        };
      } else {
        return invalid('修正/补登记处置必须提供 formula 或结构化 formulaText');
      }
      const { previousUnreadDays, completedDays, nextUnreadDays, kind } = structuredFormula;
      // adjustment 为旧修正失效后的人工冲销语义（未读回升），
      // 与补读/当日已读的冲减语义分开，须显式 kind 声明。
      const arithmeticOk = kind === 'adjustment'
        ? previousUnreadDays + completedDays === nextUnreadDays
        : previousUnreadDays - completedDays === nextUnreadDays;
      if (!arithmeticOk) {
        return invalid(`算式不一致：修正前${previousUnreadDays}${kind === 'adjustment' ? '+' : '−'}完成${completedDays}≠修正后${nextUnreadDays}`);
      }
      if (completedDays < 1) {
        // backfill/today_read/adjustment 零天与 no_action 语义分离
        // （C-P0-5 残余）：零天修正不进修正流程，无动作请用
        // dispositionType=no_action。
        return invalid('completedDays 必须 >=1，零天无动作请用 dispositionType=no_action');
      }
      if (kind === 'today_read' && completedDays !== 1) {
        return invalid('today_read 完成天数必须为 1，补读请用 kind=backfill');
      }
      if (correctionDays === null) return invalid('correctionDays 必填且须等于算式完成天数');
      if (correctionDays !== completedDays) {
        return invalid('correctionDays 须等于算式完成天数');
      }
      if (action === 'set_unread_days' && payload.unreadDays !== nextUnreadDays) {
        return invalid('payload.unreadDays 须等于算式修正后天数');
      }
      if (action === 'mark_read' && nextUnreadDays !== 0) {
        return invalid('mark_read 算式修正后天数必须为 0');
      }
      canonicalFormulaText = `未读${previousUnreadDays}${kind === 'adjustment' ? '+' : '−'}${completedDays}=${nextUnreadDays}`;
      if (formulaText !== null && formulaText.trim().replace(/-/gu, '−') !== canonicalFormulaText) {
        return invalid('formulaText 与服务端算式不一致');
      }
    } else if (formula !== null || formulaText !== null || correctionDays !== null) {
      return invalid('dismissed/no_action 不得携带 correctionDays/formula/formulaText');
    }

    const handledBy = String(req.admin?.name || req.admin?.id || 'muse');
    // fingerprint 全字段绑定（双模第三轮 N-P1-1）：memberConfirmation、
    // linkedDispositionId、结构化 formula、unresolvedMemberRef 任一
    // 变化都不是同参，不得拿到既有幂等结果。
    const computeFingerprint = ref => createHash('sha256').update(JSON.stringify({
      groupId, date, eventId, userId, action, payload, correctionDays,
      formulaText: canonicalFormulaText, formula: structuredFormula,
      reason: reason.trim(), approvalBasis,
      approvalNote: approvalNote?.trim() || null, registerOnly,
      dispositionType: resolvedType, memberConfirmation,
      linkedDispositionId, unresolvedMemberRef: ref,
    })).digest('hex');
    let fingerprint = computeFingerprint(unresolvedMemberRef);
    let key = dispositionKey({ date, groupId, eventId, userId, unresolvedMemberRef });
    // 旧账本三段键（双模第二轮 P0）：旧条目以 业务日|群|eventId
    // 原样保留/迁移，POST 必须按三段键查找，不得用四段 * 键
    // 冒充 legacyKey 导致旧终态/applying/uncertain 查不到重执行。
    const legacyKey = `${date}|${groupId}|${eventId}`;
    const eventLevelKey = dispositionKey({ date, groupId, eventId });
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
    const uncertain = entry => res.status(409).json({
      success: false, code: 'MUSE_DISPOSITION_EXECUTION_UNCERTAIN',
      error: '原处置执行结果不确定，禁止自动重放或改参接管；先人工核对读经状态与审计，确认后同参重试',
      disposition: publicDisposition(entry),
    });
    const unavailable = error => res.status(503).json({
      success: false, code: 'MUSE_DISPOSITION_UNAVAILABLE', error,
    });

    let ledger;
    try {
      ledger = await readDispositionLedger(groupId);
    } catch {
      return unavailable('处置账本不可用');
    }
    // 既有记录查找：本成员四段键 → 旧三段键（同成员/事件级）→
    // 事件级 * 键。旧三段条目属其他成员时不占用本成员处置，
    // 但无 userId 请求与旧条目冲突时视为既有。
    const legacyEntry = ledger.entries[legacyKey] || null;
    const legacyMatchesRequest = legacyEntry && (
      !legacyEntry.userId || !userId
      || String(legacyEntry.userId) === String(userId));
    // 既有查找候选（双模第四轮 R4-P1-1/旧三段键）：显式 ref、
    // 省略 ref（单未解析自动补 ref 后键须一致）、旧代码自动绑
    // ref 却存 base 键、带 ref 请求查旧三段键、事件消失待
    // finalize 条目（ref 未知时按事件+成员唯一候选兜底）。
    const lookupExisting = (entries, effectiveKey, effectiveRef) => {
      if (entries[effectiveKey]) return { entry: entries[effectiveKey], key: effectiveKey };
      const baseKey = dispositionKey({ date, groupId, eventId, userId });
      if (baseKey !== effectiveKey && entries[baseKey]
        && (entries[baseKey].unresolvedMemberRef ?? null) === (effectiveRef ?? null)) {
        return { entry: entries[baseKey], key: baseKey };
      }
      if (legacyMatchesRequest && entries[legacyKey]) {
        return { entry: entries[legacyKey], key: legacyKey };
      }
      if (!userId && entries[eventLevelKey]) {
        return { entry: entries[eventLevelKey], key: eventLevelKey };
      }
      if (userId && !effectiveRef) {
        // 唯一候选兜底只限省略 ref（第五轮 N-P1-1）：显式不同
        // ref 不得命中他人 ref 的待 finalize 条目冒充同参。
        const candidates = Object.entries(entries).filter(([candidateKey, entry]) => {
          const parsed = parseDispositionKey(candidateKey);
          return parsed && parsed.date === date && parsed.groupId === groupId
            && parsed.eventId === eventId
            && String(entry?.userId || '') === String(userId)
            && entry?.unresolvedMemberRef
            // 兜底只认待 finalize/不确定条目，终态逐个确认的
            // 其他 ref 条目不得冒充本次既有。
            && (dispositionReadyToFinalize(entry)
              || dispositionExecutionUncertain(entry));
        });
        if (candidates.length === 1) {
          return { entry: candidates[0][1], key: candidates[0][0] };
        }
      }
      return { entry: null, key: effectiveKey };
    };
    let { entry: existing, key: existingKey } = lookupExisting(
      ledger.entries, key, unresolvedMemberRef,
    );
    // 双键并存遮蔽（双模第三轮 P0-5）：分区键与旧三段键同时存在
    // 且为不同已执行终态时，任一键的处置不得遮蔽另一键的残留；
    // 同参指向旧条目按幂等处理（见下），新执行须冲销/引用旧条目。
    let shadowedLegacy = legacyEntry && existing && legacyEntry !== existing
      && legacyMatchesRequest ? legacyEntry : null;
    if ((existing?.status === 'applying' || existing?.status === 'uncertain')
      && !isStaleApplying(existing, now)) {
      return inProgress(existing);
    }

    let user = null;
    if (userId) {
      user = await db.getUserById(userId).catch(() => null);
      if (!user) return res.status(404).json({ success: false, code: 'USER_NOT_FOUND' });
      if (user.primaryGroupId !== groupId) {
        return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN', error: '用户不属于该群组' });
      }
    }

    // 处置等价物识别（双模第三轮 N-P1-1/P0-5）：旧 fingerprint
    // 口径（旧三段键、fingerprint 扩字段前）可能不同，全业务字段
    // 等价的重复提交按同参处理，状态命令零调用；memberConfirmation/
    // linkedDispositionId/approvalNote/结构化 formula/ref 任一不同
    // 都不是等价。
    // 等价判定去放宽（双模第四轮 N-P1-1）：linked/ref 省略不再
    // 视为同参（服务端自动补入的 linked/ref 已由 fingerprint
    // 口径与键一致性处理）；旧条目无结构化 formula 时按算式
    // 文本推断 kind（完成 1 天=today_read、其余 backfill，
    // adjustment 文本为加号不与旧扣减等价），kind 不符不算同参。
    const formulaEquivalent = entry => {
      if (!structuredFormula && !entry.formula) return true;
      if (!structuredFormula || !entry.formula) {
        if (!structuredFormula) return false;
        const match = /^未读(\d+)[−-](\d+)=(\d+)$/u
          .exec(String(entry.formulaText || '').trim());
        if (!match) return false;
        const inferredKind = Number(match[2]) === 1 ? 'today_read' : 'backfill';
        return Number(match[1]) === structuredFormula.previousUnreadDays
          && Number(match[2]) === structuredFormula.completedDays
          && Number(match[3]) === structuredFormula.nextUnreadDays
          && inferredKind === structuredFormula.kind;
      }
      return entry.formula.previousUnreadDays === structuredFormula.previousUnreadDays
        && entry.formula.completedDays === structuredFormula.completedDays
        && entry.formula.nextUnreadDays === structuredFormula.nextUnreadDays
        && (entry.formula.kind || null) === structuredFormula.kind;
    };
    const fieldsEquivalent = (entry, effectiveRef = unresolvedMemberRef) => Boolean(entry)
      && (!entry.userId || String(entry.userId) === String(userId))
      && (entry.action ?? null) === action
      && JSON.stringify(entry.payload ?? {}) === JSON.stringify(payload)
      && (entry.correctionDays ?? null) === correctionDays
      && String(entry.formulaText || '').replace(/-/gu, '−')
        === String(canonicalFormulaText || '')
      && formulaEquivalent(entry)
      && String(entry.reason || '').trim() === reason.trim()
      && entry.approvalBasis === approvalBasis
      && String(entry.approvalNote || '').trim() === String(approvalNote || '').trim()
      && Boolean(entry.registerOnly) === registerOnly
      && Boolean(entry.memberConfirmation) === memberConfirmation
      && (entry.linkedDispositionId ?? null) === linkedDispositionId
      && (entry.unresolvedMemberRef ?? null) === (effectiveRef ?? null)
      && (!entry.dispositionType || entry.dispositionType === resolvedType);
    let legacyEquivalent = fieldsEquivalent(
      existing, unresolvedMemberRef ?? existing?.unresolvedMemberRef ?? null,
    );
    let sameParamsExisting = existing
      && (existing.fingerprint === fingerprint
        // 既有 ref 重算 fingerprint 只限请求省略 ref（N-P1-1）。
        || (!unresolvedMemberRef
          && existing.fingerprint === computeFingerprint(existing.unresolvedMemberRef ?? null))
        || legacyEquivalent);
    // finalize 候选（双模第三轮 P1 audit_pending 恢复）：已执行
    // 待补审计的同参重试只补审计落终态，即使原事件已消失/撤回/
    // 对账覆盖不完整也须可恢复，不得永久缺审计。
    let finalizeCandidate = Boolean(sameParamsExisting
      && dispositionReadyToFinalize(existing));
    // 执行/终态确认前一律复核当前对账（Astra P0-1/P1-1）：版本、
    // 分类、入账、成员；finalize 候选除外（见上）。
    let reconciliation = null;
    let event = null;
    try {
      reconciliation = await evaluateMessageEvents({ groupId, date });
      event = reconciliation.events.find(item => item.eventId === eventId) || null;
    } catch (error) {
      if (error?.code === 'INVALID_MESSAGE_EVENTS_QUERY') return invalid('date 必须为有效 YYYY-MM-DD 日期');
      if (!finalizeCandidate) return unavailable('消息对账不可用，处置未登记');
    }
    // 事件消失 orphan 残留恢复（双模第四轮 R4-P0-2）：已执行
    // 处置的原事件不在流水时，管理员 no_action 核对或
    // adjustment 足额冲销引用该残留可处置解除 gate 阻塞，
    // 不得因事件 404 永久死锁；其余处置仍 404。
    let orphanClearing = false;
    // orphanClearing 不绕覆盖完整性（第五轮 R5-P1-3）：只有
    // 覆盖完整时「事件不在流水」才证明事件消失；覆盖不完整
    // （截断/源不可用）时查不到不等于消失，拒绝处置。
    if (!finalizeCandidate && !event && reconciliation?.coverage.complete
      && linkedDispositionId && userId
      && (structuredFormula?.kind === 'adjustment'
        || (resolvedType === 'no_action' && approvalBasis === 'admin_approved'))) {
      const orphanSource = Object.values(ledger.entries).flatMap(entry => [
        entry, ...(Array.isArray(entry?.history) ? entry.history : []),
      ]).find(entry => entry?.dispositionId === linkedDispositionId
        && entry?.eventId === eventId && entry?.groupId === groupId
        && entry?.date === date && entry?.stateApplied === true
        && String(entry?.userId || '') === String(userId));
      if (orphanSource) {
        orphanClearing = true;
        event = {
          eventId, classification: orphanSource.classification || 'non_report',
          messageVersion: orphanSource.boundMessageVersion || null,
          legacyMessageVersion: null, _candidateMessageVersions: [],
          memberUserIds: [String(userId)],
          appliedMemberUserIds: [], memberIdentityUncertain: false,
          unresolvedMemberRefs: [], messageIdentityUncertain: false,
          edited: false, revoked: false,
        };
      }
    }
    if (!finalizeCandidate && !orphanClearing) {
      if (!reconciliation?.coverage.complete) {
        return unavailable('对账覆盖不完整，处置未登记');
      }
      if (!event) {
        return res.status(404).json({ success: false, code: 'MUSE_DISPOSITION_EVENT_NOT_FOUND', error: '该业务日该群无此 message-events 条目' });
      }
      if (event.messageIdentityUncertain) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_IDENTITY_UNCERTAIN',
          error: '该条目无稳定消息标识，身份不确定，禁止终态处置；先修复流水标识后重试',
        });
      }
    } else if (!event) {
      // 事件消失：用既有处置的绑定信息合成事件上下文，只走
      // finalize 补审计路径，终态后 gate 按 stale 口径阻塞。
      event = {
        eventId, classification: existing.classification || 'non_report',
        messageVersion: existing.boundMessageVersion || null,
        legacyMessageVersion: null,
        memberUserIds: existing.memberUserIds || (userId ? [String(userId)] : []),
        appliedMemberUserIds: [], memberIdentityUncertain: false,
        unresolvedMemberRefs: [], messageIdentityUncertain: false,
        edited: false, revoked: false,
      };
    }
    let staleTerminal = existing && isHandledDisposition(existing)
      && !dispositionMatchesEvent(existing, event);
    // 批准说明新校验（第六轮 R6-P1-1、第七轮严格同参）：
    // 豁免只认最终命中的既有对象——严格同参终态或同参待
    // finalize 恢复按历史契约受理短说明/旧格式；潜在历史
    // 候选、异 ref 条目、被遮蔽旧条目都不产生豁免。校验
    // 延后到自动补 ref 二次查找之后执行（见下方检查点），
    // 以最终 existing 与实际操作模式判定；新建、改参、
    // supersede 新执行一律适用新校验。
    let approvalProxy = null;
    let approvalValidated = false;
    const validateAdminApproval = () => {
      if (approvalValidated) return null;
      approvalValidated = true;
      if (approvalBasis !== 'admin_approved') return null;
      // 豁免严格绑定最终同参对象（第八轮 R6-P1-1）：
      // finalizeCandidate 本身不产生豁免，须同参且终态/
      // 待 finalize；被遮蔽旧终态同参重交同认（随后
      // checkShadowedLegacy 幂等返回，不新执行）。
      if (sameParamsExisting && existing
        && (isHandledDisposition(existing)
          || dispositionReadyToFinalize(existing))) return null;
      if (approvalNote.trim().length < 4) {
        return invalid('approvalBasis=admin_approved 时 approvalNote 须注明批准出处（至少4字）');
      }
      approvalProxy = parseAdminApprovalProxy(approvalNote, handledBy);
      if (!approvalProxy) {
        return invalid('approvalBasis=admin_approved 时 approvalNote 须结构化注明「批准人：X；出处：Y」且批准人与经办人分离');
      }
      if (!adminApprovalProxyAllowed(req.admin)) {
        return res.status(403).json({
          success: false, code: 'MUSE_ADMIN_APPROVAL_PROXY_FORBIDDEN',
          error: '操作员 Token 未获管理员批准代录授权（allowAdminApprovalProxy）',
        });
      }
      // 批准范围逐项核对（第八轮 R4-P1-3）：说明写明的
      // 成员/来源/净额须与本次处置一致；同一批准出处不得
      // 跨成员复用（同成员多笔须各自 scope 落盘可核对，
      // 同参幂等已在豁免路径）。
      if ((approvalProxy.scopeMember
          && approvalProxy.scopeMember !== String(userId || ''))
        || (approvalProxy.scopeSource
          && approvalProxy.scopeSource !== String(linkedDispositionId || ''))
        || (approvalProxy.scopeNetDays !== undefined
          && approvalProxy.scopeNetDays !== correctionDays)) {
        return res.status(409).json({
          success: false, code: 'MUSE_ADMIN_APPROVAL_SCOPE_MISMATCH',
          error: '批准说明绑定的成员/来源/净额与本次处置不一致',
        });
      }
      const reused = Object.values(ledger.entries).flatMap(entry => [
        entry, ...(Array.isArray(entry?.history) ? entry.history : []),
      ]).some(entry => entry?.approvalProxy?.source === approvalProxy.source
        && entry?.approvalProxy?.approver === approvalProxy.approver
        && entry?.dispositionId
        && String(entry.userId || '') !== String(userId || ''));
      if (reused) {
        return res.status(409).json({
          success: false, code: 'MUSE_ADMIN_APPROVAL_SCOPE_REUSED',
          error: '同一批准出处已绑定其他成员处置，不得跨成员复用',
        });
      }
      approvalProxy = {
        ...approvalProxy,
        scope: {
          userId: userId || null, eventId,
          linkedDispositionId: linkedDispositionId || null,
          netDays: correctionDays,
        },
      };
      return null;
    };
    // 自动补 ref 可能改变最终命中对象时延后校验；其余情况
    // 在冲突/执行判定前先校验新执行批准。
    const deferApprovalCheck = !unresolvedMemberRef && memberConfirmation
      && Boolean(event?.memberIdentityUncertain);
    // 被遮蔽旧终态同参重交（第九轮 R6-P1-1）：豁免与幂等
    // 返回同分支绑定——命中即在此直接幂等返回，短说明
    // 豁免不产生任何继续执行的路径；未命中（异参/未执行
    // 旧条目）一律走下方新校验。延后情形在二次查找后由
    // checkShadowedLegacy 同条件幂等返回，校验在其后执行。
    if (!deferApprovalCheck && shadowedLegacy
      && isHandledDisposition(shadowedLegacy)
      && shadowedLegacy.stateApplied === true
      && existing && isHandledDisposition(existing)
      && !sameParamsExisting
      && (fieldsEquivalent(shadowedLegacy)
        || shadowedLegacy.fingerprint === fingerprint)) {
      return res.json({
        success: true, idempotent: true,
        disposition: publicDisposition(shadowedLegacy, { event }),
      });
    }
    if (!deferApprovalCheck) {
      const approvalResponse = validateAdminApproval();
      if (approvalResponse) return approvalResponse;
    }
    if (existing && isHandledDisposition(existing)) {
      if (sameParamsExisting) {
        // stale 旧终态同参重交幂等零执行（双模第三轮 P0-5）：
        // 消息已变不等于可再扣一次；gate 继续 stale 阻塞，须
        // adjustment 冲销或管理员 no_action 核对解除。旧版
        // boundMessageVersion 匹配时顺带迁移绑定到当前 HMAC。
        let disposition = existing;
        if (!staleTerminal && existing.boundMessageVersion
          && existing.boundMessageVersion !== event.messageVersion
          && (event._candidateMessageVersions || [])
            .some(candidate => (candidate?.version ?? candidate)
              === existing.boundMessageVersion)) {
          const migrated = await updateDispositionLedger(groupId, ({ entries, quarantined }) => {
            const current = entries[existingKey];
            if (!current || current.dispositionId !== existing.dispositionId) {
              return { noChange: true, outcome: null };
            }
            const updated = {
              ...current,
              boundMessageVersion: event.messageVersion,
              boundMessageVersionEra: 4,
              boundMessageVersionMigratedFrom: existing.boundMessageVersion
                === event._legacyMessageVersion
                ? 'legacy_sha256' : 'legacy_hmac_candidate',
              updatedAt: nowProvider().toISOString(),
            };
            return { entries: { ...entries, [existingKey]: updated }, quarantined, outcome: updated };
          }).catch(() => null);
          if (migrated) disposition = migrated;
        }
        return res.json({
          success: true, idempotent: true,
          disposition: publicDisposition(disposition, { event }),
        });
      }
      if (!staleTerminal) {
        // 双键冲突顺序（双模第四轮旧三段键）：分区条目改参冲突
        // 前先查旧三段同参，指向旧条目的同参重交幂等零执行。
        if (shadowedLegacy && isHandledDisposition(shadowedLegacy)
          && (fieldsEquivalent(shadowedLegacy)
            || shadowedLegacy.fingerprint === fingerprint)) {
          return res.json({
            success: true, idempotent: true,
            disposition: publicDisposition(shadowedLegacy, { event }),
          });
        }
        // 清除链（双模第四轮 R4-P0-1）：部分冲销后剩余量续冲、
        // 或管理员 no_action 核对保留剩余，引用链内 stale/history
        // 来源时允许 supersede 当前终态，不因当前终态有效而
        // conflict 死锁；来源与剩余量在下方 adjustment 校验。
        // clearingChain 收窄（第五轮 P1-N2）：非管理员 adjustment
        // 只能引用 history 中的 stale 残留续冲，不得直接冲销
        // 当前有效终态本身；冲销有效终态须管理员批准。
        const linkedInHistory = (Array.isArray(existing.history)
          ? existing.history : [])
          .some(entry => entry?.dispositionId === linkedDispositionId);
        const clearingChain = Boolean(linkedDispositionId
          && (structuredFormula?.kind === 'adjustment'
            || (resolvedType === 'no_action'
              && approvalBasis === 'admin_approved'))
          && (linkedInHistory
            || (existing.dispositionId === linkedDispositionId
              && approvalBasis === 'admin_approved')));
        if (!clearingChain && !orphanClearing) return conflict(existing);
      }
      // stale 且改参：走下方 supersede 重处置（受 staleRedispose
      // 与 adjustment 来源约束），不直接 conflict。
    }
    // 双键遮蔽拒绝（第六轮 R5-P1-2）：抽为函数，首次查找与
    // 自动补 ref 二次查找后各跑一遍——二次命中新条目时旧三段
    // 条目可能刚成为被遮蔽方，其 applying/uncertain/已执行
    // 残留不得被越过。返回响应对象表示已拒绝，null 表示放行
    // （含同参指向旧条目的幂等响应）。
    const checkShadowedLegacy = () => {
      // 双键遮蔽：旧三段已执行终态与分区条目并存时，同参指向旧
      // 条目幂等零执行；新执行不得遮蔽旧残留，须引用旧条目冲销/
      // 核对（linkedDispositionId=旧 id 的 adjustment/no_action）。
      if (shadowedLegacy && isHandledDisposition(shadowedLegacy)
        && shadowedLegacy.stateApplied === true) {
        if (fieldsEquivalent(shadowedLegacy)
          || shadowedLegacy.fingerprint === fingerprint) {
          return res.json({
            success: true, idempotent: true,
            disposition: publicDisposition(shadowedLegacy, { event }),
          });
        }
        const referencesShadowed = linkedDispositionId === shadowedLegacy.dispositionId
          && (structuredFormula?.kind === 'adjustment'
            || (resolvedType === 'no_action' && approvalBasis === 'admin_approved'));
        if (!referencesShadowed) return conflict(shadowedLegacy);
      }
      // 双键未终态遮蔽（双模第四轮旧三段键）：旧三段 applying/
      // uncertain 已可能改状态时，分区新执行不得遮蔽；同参
      // finalize 除外，其余按 in_progress/uncertain/conflict 拒绝。
      // finalize 同参补审计同样不得越过被遮蔽旧条目的不确定
      // 执行（第六轮 R5-P1-2）：旧条目可能已改状态，双终态
      // 证据须先人工核对。
      if (shadowedLegacy && !isHandledDisposition(shadowedLegacy)) {
        if ((shadowedLegacy.status === 'applying'
          || shadowedLegacy.status === 'uncertain')
          && !isStaleApplying(shadowedLegacy, now)) {
          return inProgress(shadowedLegacy);
        }
        if (dispositionExecutionUncertain(shadowedLegacy)
          || shadowedLegacy.stateApplied === true) {
          return uncertain(shadowedLegacy);
        }
      }

      return null;
    };
    const shadowedResponse = checkShadowedLegacy();
    if (shadowedResponse) return shadowedResponse;
    let finalizeOnly = finalizeCandidate;
    if (existing && dispositionReadyToFinalize(existing) && !sameParamsExisting) {
      return conflict(existing);
    }

    // 成员绑定（C-P0-4，registerOnly 同约束）：有成员/未解析
    // 成员时无 userId 的事件级终态不得提交（不通配）；目标不在
    // 成员集合内拒绝修错人，未解析/未识别成员须管理员确认。
    if (!finalizeOnly && !userId
      && (event.memberUserIds.length > 0 || event.memberIdentityUncertain)) {
      return res.status(409).json({
        success: false, code: 'MUSE_DISPOSITION_MEMBER_REQUIRED',
        error: '该条目有明确/未解析成员，处置必须逐人提供 userId，事件级终态不通配成员',
        memberUserIds: event.memberUserIds,
      });
    }
    // 未解析成员逐个确认（P0-4）：多个未解析成员时必须带
    // unresolvedMemberRef 指明确认哪一个；只有一个时可省略并
    // 自动绑定该 ref。ref 不在当前未解析集合内拒绝。
    let resolvedUnresolvedRef = unresolvedMemberRef;
    if (!finalizeOnly && event.memberIdentityUncertain && memberConfirmation) {
      const refs = event.unresolvedMemberRefs || [];
      if (!resolvedUnresolvedRef && refs.length === 1) {
        [resolvedUnresolvedRef] = refs;
      }
      if (!resolvedUnresolvedRef || !refs.includes(resolvedUnresolvedRef)) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_UNRESOLVED_MEMBER_REF_REQUIRED',
          error: '多个未解析成员须逐个确认：带 unresolvedMemberRef 指明本次确认的成员',
          unresolvedMemberRefs: refs,
        });
      }
    } else if (!finalizeOnly && unresolvedMemberRef
      && !(event.unresolvedMemberRefs || []).includes(unresolvedMemberRef)) {
      return res.status(409).json({
        success: false, code: 'MUSE_DISPOSITION_UNRESOLVED_MEMBER_REF_REQUIRED',
        error: 'unresolvedMemberRef 不在当前未解析成员集合内',
        unresolvedMemberRefs: event.unresolvedMemberRefs || [],
      });
    }
    // 自动补 ref 键一致（双模第四轮 R4-P1-1）：单未解析成员
    // 省略 ref 时以解析出的 ref 重算键与 fingerprint 再查既有，
    // 首次省略与后续显式同 ref 落同一键、同一 fingerprint；
    // 既有终态同参幂等、改参 conflict、执行中 in_progress。
    if (!finalizeOnly && resolvedUnresolvedRef
      && resolvedUnresolvedRef !== unresolvedMemberRef) {
      const effectiveKey = dispositionKey({
        date, groupId, eventId, userId,
        unresolvedMemberRef: resolvedUnresolvedRef,
      });
      const effectiveFingerprint = computeFingerprint(resolvedUnresolvedRef);
      const freshLedger = await readDispositionLedger(groupId).catch(() => null);
      if (!freshLedger) return unavailable('处置账本不可用');
      ledger = freshLedger;
      const found = lookupExisting(
        ledger.entries, effectiveKey, resolvedUnresolvedRef,
      );
      key = effectiveKey;
      fingerprint = effectiveFingerprint;
      if (found.entry && found.entry !== existing) {
        existing = found.entry;
        existingKey = found.key;
        legacyEquivalent = fieldsEquivalent(existing, resolvedUnresolvedRef);
        sameParamsExisting = existing.fingerprint === fingerprint || legacyEquivalent;
        staleTerminal = isHandledDisposition(existing)
          && !dispositionMatchesEvent(existing, event);
        const freshLegacyEntry = ledger.entries[legacyKey] || null;
        shadowedLegacy = freshLegacyEntry && existing !== freshLegacyEntry
          && (!freshLegacyEntry.userId || !userId
            || String(freshLegacyEntry.userId) === String(userId))
          ? freshLegacyEntry : null;
        if ((existing.status === 'applying' || existing.status === 'uncertain')
          && !isStaleApplying(existing, now)) return inProgress(existing);
        if (isHandledDisposition(existing) && sameParamsExisting) {
          return res.json({
            success: true, idempotent: true,
            disposition: publicDisposition(existing, { event }),
          });
        }
        if (isHandledDisposition(existing) && !staleTerminal) {
          return conflict(existing);
        }
        if (dispositionReadyToFinalize(existing) && !sameParamsExisting) {
          return conflict(existing);
        }
        // 自动补 ref 二次查找后重算 finalizeOnly（第五轮
        // R5-P1-2）：新命中的同参待补审计条目只补审计落终态，
        // 不得带着 finalizeOnly=false 落入新执行路径重复执行。
        if (dispositionReadyToFinalize(existing) && sameParamsExisting) {
          finalizeOnly = true;
          finalizeCandidate = true;
        }
      } else if (!found.entry) {
        existing = null;
        existingKey = effectiveKey;
        legacyEquivalent = false;
        sameParamsExisting = false;
        staleTerminal = false;
      }
    }
    // 二次查找后重跑遮蔽拒绝（第六轮 R5-P1-2）：shadowedLegacy
    // 可能在自动补 ref 命中新条目后才成立。
    const shadowedResponseAfterRef = checkShadowedLegacy();
    if (shadowedResponseAfterRef) return shadowedResponseAfterRef;
    // 批准校验检查点（最终命中判定）：延后情形在此以最终
    // existing/finalizeCandidate 判定豁免，异 ref 历史条目
    // 不产生豁免，新执行适用新校验。
    if (deferApprovalCheck) {
      const approvalResponse = validateAdminApproval();
      if (approvalResponse) return approvalResponse;
    }
    const staleClearingForSelf = Boolean(staleTerminal
      && existing?.stateApplied === true
      && String(existing.userId || '') === String(userId || '')
      && (structuredFormula?.kind === 'adjustment'
        || (resolvedType === 'no_action' && approvalBasis === 'admin_approved')));
    if (userId && event.memberUserIds.length > 0
      && !event.memberUserIds.includes(String(userId)) && !finalizeOnly
      && !staleClearingForSelf) {
      const confirmedUnresolved = event.memberIdentityUncertain
        && memberConfirmation && approvalBasis === 'admin_approved'
        && Boolean(resolvedUnresolvedRef);
      if (!confirmedUnresolved) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_MEMBER_MISMATCH',
          error: '修正目标不在原事件成员集合内，拒绝修错人',
          memberUserIds: event.memberUserIds,
        });
      }
    }
    if (userId && event.memberUserIds.length === 0 && !finalizeOnly) {
      if (!memberConfirmation || approvalBasis !== 'admin_approved') {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_MEMBER_UNCONFIRMED',
          error: '原事件成员未识别，须 memberConfirmation=true 且 approvalBasis=admin_approved 并注明批准出处',
        });
      }
    }
    // adjustment 业务来源（C-P0-5 残余）：未读回升冲销必须关联
    // 已改状态的旧修正——stale 终态 supersede，或
    // linkedDispositionId 指向同事件同成员 stateApplied 处置/
    // 历史。无关联的普通处置不得用 adjustment 增加未读。
    if (structuredFormula?.kind === 'adjustment' && !finalizeOnly) {
      // 来源限动作+冲销量上限（双模第三轮 P1 adjustment）：来源
      // 须为已执行的天数扣减修正（corrected + set_unread_days/
      // mark_read + backfill/today_read 或旧扣减算式），freeze/
      // adjustment 本身不得作来源；本次冲销不得超过来源扣减量
      // 减已冲销量的剩余，同一来源不得重复冲销。
      const allEntries = Object.values(ledger.entries)
        .filter(entry => entry?.eventId === eventId
          && String(entry?.userId || '') === String(userId));
      const findSource = id => {
        for (const entry of allEntries) {
          if (entry.dispositionId === id) return entry;
          const inHistory = (Array.isArray(entry.history) ? entry.history : [])
            .find(item => item?.dispositionId === id);
          if (inHistory) return inHistory;
        }
        return null;
      };
      const sourceId = linkedDispositionId
        || (staleTerminal ? existing?.dispositionId : null);
      const source = sourceId ? findSource(sourceId) : null;
      // 来源扣减量按实际状态差核对（双模第四轮 C-P0-5 残留）：
      // previousState/nextState 齐全时实际差为准，与登记
      // correctionDays 不一致取较小者（不超实际已扣量冲销）。
      // 与 gate 共用扣减口径（第五轮）：实际状态差为准，
      // 真整数校验防 null 隐式转换虚增。
      const sourceDeduction = source ? dispositionDeductionOf(source) : null;
      const sourceIsDeduction = Boolean(source)
        && source.stateApplied === true
        && source.formula?.kind !== 'adjustment'
        && sourceDeduction !== null && sourceDeduction >= 1
        && (((source.dispositionType === 'corrected' || !source.dispositionType)
          && ['set_unread_days', 'mark_read'].includes(source.action))
          // 旧补登记来源（action=null）恢复路径：管理员批准
          // 完整的 registerOnly 可作冲销来源，不永久死锁。
          || (source.registerOnly === true && hasCompleteAdminApproval(source)));
      // 已冲销累计（双模第四轮 C-P0-5 残留）：已生效未终态
      // adjustment（audit_pending/uncertain 且 stateApplied）
      // 同样计入，history 与主记录同 id 去重不重复计。
      // reversedById 构造范围（第十轮 P1-N2、第十一轮
      // 循环体证据展示）：只收
      // 同事件同成员（allEntries 已按 eventId+userId 过滤）
      // 且 linked/supersedes 明确指向本 sourceId 的已执行
      // adjustment；其他来源的 adjustment 不计入已冲销、
      // 不产生 adminPartialReversed 资格放宽。
      const reversedById = new Map();
      if (sourceId) {
        for (const entry of allEntries) {
          for (const item of [entry, ...(Array.isArray(entry.history) ? entry.history : [])]) {
            if (item?.dispositionId
              && (item.linkedDispositionId
                ? item.linkedDispositionId === sourceId
                : item.supersedesDispositionId === sourceId)
              && item.formula?.kind === 'adjustment'
              && item.stateApplied === true) {
              reversedById.set(item.dispositionId, item);
            }
          }
        }
      }
      const alreadyReversed = [...reversedById.values()]
        .reduce((sum, item) => sum + dispositionReversedAmountOf(item), 0);
      // 管理员净额确认后非管理员不得续冲（第六轮 P1-N2、
      // 第七轮补齐）：来源已被管理员 no_action 核对保留，
      // 或已被管理员批准的 corrected supersede 覆盖时，
      // 净额决定只能由管理员批准反向修正。覆盖条目须与
      // 当前事件版本匹配（与 gate 覆盖池同口径），版本
      // 已失效的历史批准不永久封锁非管理员续冲残留。
      const adminNetConfirmed = allEntries.some(entry =>
        [entry, ...(Array.isArray(entry.history) ? entry.history : [])]
          .some(item => hasCompleteAdminApproval(item)
            // 管理员部分 adjustment 不等于净额确认（第八轮
            // P1-N2）：与 gate 覆盖池同口径排除 adjustment，
            // 剩余量仍可由非管理员续冲至额度内。
            && item.formula?.kind !== 'adjustment'
            && isHandledDisposition(item)
            && dispositionMatchesEvent(item, event)
            && ((item.dispositionType === 'no_action'
              && (item.linkedDispositionId
                ? item.linkedDispositionId === sourceId
                : item.supersedesDispositionId === sourceId))
              || (item.dispositionType === 'corrected'
                && item.stateApplied === true
                && item.supersedesDispositionId === sourceId))));
      if (adminNetConfirmed && approvalBasis !== 'admin_approved') {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_ADMIN_NET_CONFIRMED',
          error: '该来源已经管理员净额核对保留，反向冲销须管理员批准',
        });
      }
      // stale supersede 冲销时旧条目进 history 且新条目带
      // supersedes 引用，计入已冲销判定靠 linked 显式或下方
      // supersede 记录的 linkedDispositionId 落盘（record 构造）。
      if (!sourceIsDeduction) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_ADJUSTMENT_UNLINKED',
          error: 'adjustment 冲销必须关联已执行的天数扣减修正',
        });
      }
      // 非管理员续冲资格显式判定（第九轮 P1-N2 统一口径）：
      // 只限来源已在 history 的 stale 残留链、来源本身为
      // 当前 stale 终态、管理员部分 adjustment 已冲一部分
      // （来源随之进 history）、或 orphan 解除；直接冲销
      // 当前有效终态须管理员批准。管理员净额确认后一律
      // 须管理员（下方）。
      const sourceInHistory = allEntries.some(entry =>
        (Array.isArray(entry.history) ? entry.history : [])
          .some(item => item?.dispositionId === sourceId));
      const adminPartialReversed = [...reversedById.values()]
        .some(item => hasCompleteAdminApproval(item));
      const nonAdminContinuationEligible = sourceInHistory
        || adminPartialReversed || orphanClearing
        || (staleTerminal && existing?.dispositionId === sourceId);
      if (approvalBasis !== 'admin_approved'
        && !nonAdminContinuationEligible) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_ADJUSTMENT_REQUIRES_ADMIN',
          error: '直接冲销当前有效终态须管理员批准；非管理员只可续冲 history 中的 stale 残留或管理员部分冲销后的剩余量',
        });
      }
      if (structuredFormula.completedDays > sourceDeduction - alreadyReversed) {
        // 额度不足独立错误码（第八轮 C-P0-5）：与来源不
        // 合法区分，拒绝原因可定位到同来源剩余量复核。
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_ADJUSTMENT_QUOTA_EXCEEDED',
          error: 'adjustment 冲销量超过来源剩余可冲销量',
        });
      }
    }

    const uncertainExisting = existing && dispositionExecutionUncertain(existing)
      && isStaleApplying(existing, now);
    // 执行结果不确定接管前先核实原执行凭证（C-P0-2），再决定
    // 是否业务复核：verified_executed 只 finalize 补审计（消息
    // 已编辑也允许补齐历史审计，终态后 stale 独立阻塞待重处置）；
    // verified_not_executed 重新取得执行权前必须与普通重试同等
    // 复核分类/入账/成员/当前状态（C-P1-1），不得绕过。
    let takeover = null;
    let takeoverCredential = null;
    if (uncertainExisting) {
      const verified = await verifyDispositionExecution({ db, entry: existing, user });
      takeover = verified.outcome;
      takeoverCredential = verified.credential;
      if (takeover === 'uncertain') return uncertain(existing);
    }
    const needsBusinessRecheck = !finalizeOnly
      && !(uncertainExisting && takeover === 'verified_executed');
    // stale 已改状态终态重处置：事件可已变非阻塞分类，仍允许
    // 冲销/重处置核对解除 staleStateAppliedBlocking。
    // staleRedispose 豁免收窄（双模第三轮 P0-9）：只有 adjustment
    // 冲销（来源已校验）或管理员 no_action 核对可豁免已入账/
    // 分类复核；普通 backfill 再扣不得借 stale 豁免重复扣减。
    const staleClearingAction = structuredFormula?.kind === 'adjustment'
      || (resolvedType === 'no_action' && approvalBasis === 'admin_approved'
        && (!linkedDispositionId || linkedDispositionId === existing?.dispositionId));
    const staleRedispose = Boolean(staleClearingAction
      && ((staleTerminal && existing?.stateApplied === true)
        || orphanClearing
        || (linkedDispositionId && existing
          && [existing, ...(Array.isArray(existing.history) ? existing.history : [])]
            .some(entry => entry?.dispositionId === linkedDispositionId
              && entry?.stateApplied === true))));
    if (needsBusinessRecheck) {
      if (!registerOnly && userId && !staleRedispose
        && event.appliedMemberUserIds.includes(String(userId))) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_NOT_REQUIRED',
          error: '该成员已正常入账，不得重复人工修正',
        });
      }
      const registerable = BLOCKING_CLASSIFICATIONS.has(event.classification)
        || event.classification === 'recorded' || staleRedispose;
      if (registerOnly ? !registerable
        : !(BLOCKING_CLASSIFICATIONS.has(event.classification) || staleRedispose)) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_NOT_REQUIRED',
          error: `条目分类 ${event.classification} 无需处置（已正常入账不得重复修正）`,
        });
      }
      // 算式与当前状态一致（执行时 guard 再原子复核）。
      if (structuredFormula && user && !registerOnly) {
        if (Number(user.unreadDays || 0) !== structuredFormula.previousUnreadDays) {
          return res.status(409).json({
            success: false, code: 'MUSE_DISPOSITION_STATE_CHANGED',
            error: `当前未读 ${Number(user.unreadDays || 0)} 与算式修正前 ${structuredFormula.previousUnreadDays} 不一致，算式已过期，请重取 message-events 后重新处置`,
          });
        }
      }
      if (structuredFormula && user && registerOnly
        && Number(user.unreadDays || 0) !== structuredFormula.nextUnreadDays
        && !(typeof approvalNote === 'string' && approvalNote.trim())) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_STATE_CHANGED',
          error: '补登记算式修正后天数与当前未读不一致，须 approvalNote 说明后续状态变化',
        });
      }
      if (action === 'freeze_user' && user?.frozen) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_STATE_CHANGED',
          error: '成员已冻结，不得重复冻结处置',
        });
      }
      if (action === 'unfreeze_user' && user && !user.frozen) {
        return res.status(409).json({
          success: false, code: 'MUSE_DISPOSITION_STATE_CHANGED',
          error: '成员未冻结，不得解冻处置',
        });
      }
    }
    // finalizeOnly（audit_pending 后编辑）：允许补审计落终态，
    // 终态与新版本不匹配时 staleStateAppliedBlocking 独立挡
    // gate，须冲销/重处置核对，不在此拒绝补审计。

    const stateCommandRequired = !registerOnly && action !== null;
    // 原子边界（双模第三轮 P0-3）：状态命令处置必须经
    // applyReadingStateMutation 事务协调器（guard+状态+确定化
    // 事件/审计同事务），无协调器时 fail-closed 不执行，绝不
    // 走分步 modifyUser 回退留下无凭证已执行窗口。
    if (stateCommandRequired && !finalizeOnly
      && typeof db.applyReadingStateMutation !== 'function') {
      return unavailable('状态事务协调器不可用，处置未执行；恢复后同参数重试');
    }
    const effectiveLinkedDispositionId = linkedDispositionId
      || (staleTerminal && staleClearingAction ? existing.dispositionId : null);
    const record = {
      dispositionId: randomUUID(),
      eventId, groupId, date, userId,
      classification: event.classification,
      boundMessageVersion: event.messageVersion,
      boundMessageVersionEra: 4,
      memberUserIds: event.memberUserIds,
      dispositionType: resolvedType, status: 'applying',
      executionStage: 'claimed',
      stateCommandRequired,
      auditStage: userId ? 'pending' : 'not_required',
      registerOnly, action, payload, correctionDays,
      formula: structuredFormula,
      formulaText: canonicalFormulaText,
      reason: reason.trim(), approvalBasis,
      approvalNote: approvalNote?.trim() || null,
      ...(approvalProxy ? { approvalProxy } : {}),
      memberConfirmation,
      unresolvedMemberRef: typeof resolvedUnresolvedRef !== 'undefined'
        ? resolvedUnresolvedRef : unresolvedMemberRef,
      linkedDispositionId: effectiveLinkedDispositionId,
      handledBy, handledAt: null, claimedAt: now.toISOString(),
      claimNonce: randomUUID(), claimReleased: false,
      executionVersion: 1,
      stateApplied: false, previousState: null, nextState: null, changed: null,
      auditEntryId: null,
      fingerprint: legacyEquivalent ? existing.fingerprint : fingerprint,
      history: [], attempts: [],
      // supersede 当前终态：stale 重处置、清除链续冲/核对、
      // orphan 残留解除（双模第四轮）。
      ...((staleTerminal || orphanClearing
        || (existing && isHandledDisposition(existing) && linkedDispositionId
          && (structuredFormula?.kind === 'adjustment'
            || (resolvedType === 'no_action'
              && approvalBasis === 'admin_approved'))))
        && existing
        ? { supersedesStale: true, supersedesDispositionId: existing.dispositionId }
        : {}),
    };

    let claim;
    try {
      claim = await acquireDispositionClaim(existingKey, {
        record,
        fingerprint: legacyEquivalent ? existing.fingerprint : fingerprint,
        handledBy, now, takeover, takeoverCredential,
      });
    } catch {
      const reread = await readDispositionLedger(groupId).catch(() => null);
      const entry = reread?.entries?.[existingKey] || null;
      if (!entry) return unavailable('处置账本不可用，处置未登记');
      if (entry.fingerprint !== fingerprint) {
        return (entry.status === 'applying' || entry.status === 'uncertain')
          && !isStaleApplying(entry, now)
          ? inProgress(entry) : conflict(entry);
      }
      if (isHandledDisposition(entry)) {
        return res.json({ success: true, idempotent: true, disposition: publicDisposition(entry, { event }) });
      }
      if (entry.claimNonce !== record.claimNonce || entry.status !== 'applying') {
        return inProgress(entry);
      }
      claim = {
        outcome: dispositionReadyToFinalize(entry) ? 'finalize' : 'claimed',
        created: true, entry, claimNonce: entry.claimNonce,
      };
    }
    if (claim.outcome === 'idempotent') {
      return res.json({ success: true, idempotent: true, disposition: publicDisposition(claim.entry, { event }) });
    }
    if (claim.outcome === 'in_progress') return inProgress(claim.entry);
    if (claim.outcome === 'conflict') return conflict(claim.entry);
    if (claim.outcome === 'uncertain') return uncertain(claim.entry);
    if (claim.outcome === 'retry' || claim.outcome === 'missing') {
      return unavailable('处置账本状态已变化，请重读后重试');
    }
    if (claim.outcome !== 'claimed' && claim.outcome !== 'finalize') {
      return unavailable('处置账本状态已变化，请重试');
    }

    const entry = claim.entry;
    const { claimNonce } = claim;
    const executionVersion = Number(entry.executionVersion) || 1;
    const classification = entry.classification;
    let stateResult = entry.stateApplied === true
      ? {
          previousState: entry.previousState ?? null,
          nextState: entry.nextState ?? null,
          changed: entry.changed ?? null,
        }
      : null;

    if (claim.outcome === 'claimed') {
      // 同参重试/接管沿用旧记录时刷新版本绑定（尚未执行状态变更，
      // 上面已按当前版本复核分类/成员/算式）。
      if (!claim.created) {
        const refreshed = await updateDispositionIfClaim(existingKey, claimNonce, {
          boundMessageVersion: event.messageVersion,
          boundMessageVersionEra: 4,
          classification: event.classification,
          memberUserIds: event.memberUserIds,
          formula: structuredFormula,
          formulaText: canonicalFormulaText,
          updatedAt: nowProvider().toISOString(),
        }, executionVersion).catch(() => null);
        if (!refreshed) return inProgress(entry);
      }
      if (stateCommandRequired) {
        const expectedPrevious = structuredFormula
          ? { unreadDays: structuredFormula.previousUnreadDays }
          : (action === 'freeze_user' ? { frozen: false } : { frozen: true });
        const intendedNextUnreadDays = action === 'mark_read'
          ? 0
          : (action === 'set_unread_days' ? payload.unreadDays : null);
        // 执行意图先持久化：此后崩溃/落账失败都进入不确定核实
        // 路径，禁止盲目重放覆盖后续正确状态。
        const intent = await updateDispositionIfClaim(existingKey, claimNonce, {
          executionStage: 'state_executing',
          executionIntent: {
            dispositionId: entry.dispositionId,
            executionVersion,
            expectedPrevious,
            intendedNextUnreadDays,
            // 凭证完整性标记（双模第四轮 C-P0-2）：仅当事务协调器
            // 存在且 executionId=dispositionId 必达状态命令时落
            // 标记；事务内断言确定化事件/审计 id 必达（见
            // users-repository applyReadingStateMutation），双空
            // 才构成未执行证明。无标记一律 uncertain。
            credentialAtomic: typeof db.applyReadingStateMutation === 'function'
              && Boolean(entry.dispositionId),
            executionId: entry.dispositionId,
            startedAt: nowProvider().toISOString(),
          },
          updatedAt: nowProvider().toISOString(),
        }, executionVersion).catch(() => null);
        if (!intent) {
          return unavailable('处置执行意图未能持久化，状态未变更；同参数重试');
        }
        const guard = createDispositionClaimGuard({
          groupId, key: existingKey, claimNonce, executionVersion,
          structuredFormula, action,
        });
        let executionError = null;
        stateResult = await executeReadingStateCommand({
          db, userId, action, payload,
          source: 'muse_message_disposition',
          businessDate: date,
          operator: { operatorId: entry.handledBy, operatorRole: 'muse' },
          guard,
          executionId: entry.dispositionId,
        }).catch(error => { executionError = error; return null; });
        if (!stateResult?.success) {
          const code = executionError?.code || stateResult?.code || null;
          if (code === 'MUSE_DISPOSITION_OWNERSHIP_LOST'
            || code === 'MUSE_DISPOSITION_GUARD_UNAVAILABLE') {
            // 所有权已失：不得改账本、不得覆盖接管者结果。
            return res.status(409).json({
              success: false, code: 'MUSE_DISPOSITION_IN_PROGRESS',
              error: '处置 claim 已被接管或账本不可读，原执行者提交已拒绝；查 message-events 核对最终处置',
            });
          }
          // 失败后核实是否其实已生效（提交后抛错/主键去重撞车）：
          // 已生效走凭证恢复 finalize，不记 failed 诱导重放。
          const freshUser = await db.getUserById(userId).catch(() => null);
          // 核实只认落盘的执行意图（第六轮 C-P0-2）：重读账本
          // 取本次 intent 持久化的 credentialAtomic/executionId/
          // startedAt，不按当前 db 能力重建标记；账本不可读时
          // intent 缺失按 uncertain 处理。
          const persistedEntry = await readDispositionLedger(groupId)
            .then(ledgerNow => ledgerNow.entries[existingKey] || null)
            .catch(() => null);
          const verified = await verifyDispositionExecution({
            db,
            entry: {
              ...entry, formula: structuredFormula, action, payload,
              claimedAt: persistedEntry?.claimedAt || entry.claimedAt,
              executionIntent: persistedEntry?.executionIntent || null,
            },
            user: freshUser,
          });
          if (verified.outcome === 'verified_executed') {
            stateResult = {
              previousState: verified.credential?.previousState ?? null,
              nextState: verified.credential?.nextState ?? null,
              changed: verified.credential?.changed ?? true,
            };
          } else if (verified.outcome === 'uncertain') {
            await updateDispositionIfClaim(existingKey, claimNonce, {
              status: 'uncertain', executionStage: 'uncertain',
              claimReleased: true, uncertainAt: nowProvider().toISOString(),
              attempts: finishDispositionAttempt(entry, { outcome: 'uncertain', now: nowProvider() }),
              updatedAt: nowProvider().toISOString(),
            }, executionVersion).catch(() => {});
            return uncertain(entry);
          } else {
            await updateDispositionIfClaim(existingKey, claimNonce, {
              status: 'failed', executionStage: 'failed',
              failedAt: nowProvider().toISOString(), claimReleased: false,
              attempts: finishDispositionAttempt(entry, { outcome: 'failed', now: nowProvider() }),
              updatedAt: nowProvider().toISOString(),
            }, executionVersion).catch(() => {});
            if (code === 'MUSE_DISPOSITION_STATE_CHANGED') {
              return res.status(409).json({
                success: false, code,
                error: '当前读经状态与算式修正前不一致，处置未执行；重取 message-events 后改参 supersede',
              });
            }
            return res.status(400).json({
              success: false, code: 'MUSE_DISPOSITION_STATE_FAILED',
              error: '读经状态修正未成功，处置未计入 gate；可同参数重试，或改参 supersede（旧记录进 history）',
            });
          }
        }
        // 实际结果断言（C-P0-5 P2）：nextState 须与算式/动作
        // 一致，不一致按执行不确定处理、不 finalize 放行。
        const nextMismatch = structuredFormula
          ? Number(stateResult?.nextState?.unreadDays) !== structuredFormula.nextUnreadDays
          : (action === 'freeze_user'
            ? stateResult?.nextState?.frozen !== true
            : (action === 'unfreeze_user'
              ? stateResult?.nextState?.frozen !== false : false));
        if (nextMismatch) {
          await updateDispositionIfClaim(existingKey, claimNonce, {
            status: 'uncertain', executionStage: 'uncertain',
            claimReleased: true, uncertainAt: nowProvider().toISOString(),
            attempts: finishDispositionAttempt(entry, { outcome: 'uncertain', now: nowProvider() }),
            updatedAt: nowProvider().toISOString(),
          }, executionVersion).catch(() => {});
          return uncertain(entry);
        }
        // 状态已变更：先持久化 stateApplied+凭证再写审计。此后
        // 任何失败/重试只 finalize，绝不二次执行状态变更。
        const persisted = await updateDispositionIfClaim(existingKey, claimNonce, {
          executionStage: 'state_applied',
          stateApplied: true,
          previousState: stateResult?.previousState ?? null,
          nextState: stateResult?.nextState ?? null,
          changed: stateResult?.changed ?? null,
          stateEventId: stateResult?.event?.id ?? `disp-state:${entry.dispositionId}`,
          stateAppliedAt: nowProvider().toISOString(),
          updatedAt: nowProvider().toISOString(),
        }, executionVersion).catch(() => null);
        if (!persisted) {
          // 账本仍停在 state_executing：下次同参重试先核实执行
          // 凭证恢复 finalize，禁止直接重放。
          return unavailable('处置状态已变更但执行凭证未能持久化；不得改参重试，同参数重试将先核实执行凭证再 finalize');
        }
      } else {
        // 无状态命令处置：stateApplied 保持 false，独立阶段字段
        // 控制 finalize 重试（Astra P1-6）。
        const staged = await updateDispositionIfClaim(existingKey, claimNonce, {
          executionStage: userId ? 'audit_pending' : 'ready_to_finalize',
          stateApplied: false,
          updatedAt: nowProvider().toISOString(),
        }, executionVersion).catch(() => null);
        if (!staged) return unavailable('处置阶段未能持久化，处置未登记；同参数重试');
      }
    }

    // 审计（Astra P1-2）：dispositionId 确定化审计 id 去重；未
    // 确认持久化 audit_pending 并返回 503，不进终态，可同参补写。
    let auditEntryId = entry.auditEntryId || null;
    if (userId && !auditEntryId) {
      const auditId = `disp-audit:${entry.dispositionId}`;
      const lookupAudit = async () => {
        if (typeof db.listReadingStateAuditEntries !== 'function') return null;
        const rows = await db.listReadingStateAuditEntries({ id: auditId }).catch(() => null);
        if (!Array.isArray(rows)) return null;
        return rows.find(row => row?.id === auditId) || null;
      };
      let audit = await lookupAudit();
      if (!audit && typeof db.appendReadingStateAuditEntry === 'function') {
        audit = await db.appendReadingStateAuditEntry({
          id: auditId,
          userId,
          action: `message_disposition_${resolvedType}`,
          source: 'muse_message_disposition',
          businessDate: date,
          eventId,
          reason: `${canonicalFormulaText || ''} ${reason.trim()} approvalBasis=${approvalBasis} dispositionId=${entry.dispositionId}`.trim().slice(0, 300),
          operatorId: entry.handledBy,
          operatorRole: 'muse',
          previousState: stateResult?.previousState ?? null,
          nextState: stateResult?.nextState ?? null,
        }).catch(async () => lookupAudit());
      }
      auditEntryId = audit?.id || null;
      if (!auditEntryId) {
        await updateDispositionIfClaim(existingKey, claimNonce, {
          executionStage: 'audit_pending',
          auditStage: 'pending',
          claimReleased: true,
          auditPendingAt: nowProvider().toISOString(),
          updatedAt: nowProvider().toISOString(),
        }, executionVersion).catch(() => {});
        return res.status(503).json({
          success: false, code: 'MUSE_DISPOSITION_AUDIT_PENDING',
          error: '处置审计未确认，处置未进入终态；同参数重试补写审计，不重复改状态',
          disposition: publicDisposition({ ...entry, executionStage: 'audit_pending', auditStage: 'pending' }, { event }),
        });
      }
      const auditPersisted = await updateDispositionIfClaim(existingKey, claimNonce, {
        auditEntryId, auditStage: 'confirmed',
        executionStage: 'ready_to_finalize',
        updatedAt: nowProvider().toISOString(),
      }, executionVersion).catch(() => null);
      if (!auditPersisted) {
        // 审计已落但编号未持久化：重试按确定化 id 查回，不重复写。
        await updateDispositionIfClaim(existingKey, claimNonce, {
          claimReleased: true, updatedAt: nowProvider().toISOString(),
        }, executionVersion).catch(() => {});
        return unavailable('处置审计已写入但编号未能持久化；同参数重试按 dispositionId 查回审计后 finalize，不重复写审计');
      }
    }

    let finalized = null;
    try {
      finalized = await updateDispositionIfClaim(existingKey, claimNonce, {
        status: registerOnly ? 'registered' : 'handled',
        executionStage: 'finalized',
        auditStage: userId ? 'confirmed' : 'not_required',
        handledAt: nowProvider().toISOString(),
        auditEntryId,
        claimReleased: false,
        failedAt: null,
        attempts: finishDispositionAttempt(entry, { outcome: 'handled', now: nowProvider() }),
        updatedAt: nowProvider().toISOString(),
      }, executionVersion);
    } catch { /* 下方统一释放 claim 供同参 finalize 重试 */ }
    if (!finalized) {
      await updateDispositionIfClaim(existingKey, claimNonce, {
        claimReleased: true, finalizeFailedAt: nowProvider().toISOString(),
      }, executionVersion).catch(() => {});
      return unavailable('处置 finalize 落库失败；同参数重试只补登记，不重复改状态、不重复写审计');
    }
    await notify({
      title: 'Muse 未入账处置落库',
      message: `${date} ${classification} ${resolvedType} ${canonicalFormulaText || ''} 批准依据 ${approvalBasis}`.trim().slice(0, 200),
      severity: 'warning',
    }).catch(() => {});
    const after = await evaluateMessageEvents({ groupId, date }).catch(() => null);
    return res.status(claim.created ? 201 : 200).json({
      success: true,
      idempotent: false,
      disposition: publicDisposition(finalized, { event }),
      auditRecorded: Boolean(auditEntryId),
      ...(stateResult && action !== null ? {
        previousState: stateResult.previousState,
        nextState: stateResult.nextState,
        changed: stateResult.changed,
      } : {}),
      reconciliation: after ? {
        unhandledUnrecorded: after.summary.unhandledUnrecorded,
        handledUnrecorded: after.summary.handledUnrecorded,
        staleStateAppliedBlocking: after.summary.staleStateAppliedBlocking,
        pendingExecutedBlocking: after.summary.pendingExecutedBlocking || 0,
        identityUncertainBlocking: after.summary.identityUncertainBlocking,
        gate: after.summary.gate,
        dataRevision: after.dataRevision,
      } : null,
    });
    } finally {
      releaseDispositionLock();
    }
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
      const readiness = await evaluate(req, groupId);
      // previewHash 绑 dataRevision（C-P0-6）：readiness 同时取
      // 对账版本，hash 与 dataRevision 一并返回；对账不可用时
      // ready=false、hash 绑 null 版本，发送门仍会拦截。
      let reconciliation = null;
      try {
        reconciliation = await evaluateMessageEvents({
          groupId, date: readiness.businessDate,
        });
      } catch { /* 对账不可用记 check 失败 */ }
      const dataRevision = reconciliation?.dataRevision || null;
      const checks = [...readiness.checks, {
        name: 'message_reconciliation_available',
        pass: Boolean(reconciliation?.coverage.complete),
        detail: reconciliation?.coverage.complete
          ? '当日消息对账覆盖完整'
          : '当日消息对账不可用或覆盖不完整',
      }];
      return res.json({
        success: true, mode: getMuseStatsSendMode(), ...readiness,
        checks,
        ready: readiness.ready && Boolean(reconciliation?.coverage.complete),
        dataRevision,
        previewHash: computePreviewHash({
          groupId, businessDate: readiness.businessDate,
          text: readiness.text, mentionedJids: readiness.mentionedJids,
          dataRevision,
        }),
        reconciliation: reconciliation ? {
          unhandledUnrecorded: reconciliation.summary.unhandledUnrecorded,
          staleStateAppliedBlocking: reconciliation.summary.staleStateAppliedBlocking,
          pendingExecutedBlocking: reconciliation.summary.pendingExecutedBlocking || 0,
          identityUncertainBlocking: reconciliation.summary.identityUncertainBlocking,
          gate: reconciliation.summary.gate,
        } : null,
      });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_STATS_CHECK_FAILED', error: '统计核验不可用，不得发送' });
    }
  });
  router.post('/statistics/send', requireKnownAuth, async (req, res) => {
    if (getMuseStatsSendMode() !== 'gated') {
      return res.status(403).json({ success: false, code: 'MUSE_STATS_SEND_DISABLED', error: 'Muse 统计群发尚未开放' });
    }
    const { groupId, previewHash, dataRevision: clientDataRevision = null } = req.body || {};
    if (!isMuseGroupAllowed(req.admin, groupId)) return res.status(403).json({ success: false, code: 'MUSE_GROUP_SCOPE_FORBIDDEN' });
    if (typeof groupId !== 'string' || !GROUP_PATTERN.test(groupId)
      || typeof previewHash !== 'string' || !/^[a-f0-9]{64}$/u.test(previewHash)
      || (clientDataRevision !== null
        && (typeof clientDataRevision !== 'string'
          || !/^[a-f0-9]{64}$/u.test(clientDataRevision)))
      || Object.keys(req.body).some(key => !['groupId', 'previewHash', 'dataRevision'].includes(key))) {
      return res.status(400).json({ success: false, code: 'INVALID_MUSE_STATS_REQUEST' });
    }
    const boundHash = (readiness, revision) => computePreviewHash({
      groupId, businessDate: readiness.businessDate, text: readiness.text,
      mentionedJids: readiness.mentionedJids, dataRevision: revision,
    });
    const gateBlocking = summary => summary.unhandledUnrecorded > 0
      || summary.staleStateAppliedBlocking > 0
      || (summary.pendingExecutedBlocking || 0) > 0
      || summary.identityUncertainBlocking > 0;
    try {
      // 同数据版本发送（C-P0-6）：previewHash 绑 dataRevision，
      // 请求可带 dataRevision 双重校验；两轮 readiness+对账的
      // bound hash/text/mentions/revision 全等才 claim；claim 后
      // sendStats 前再做一轮 gate+文本复核压缩窗口（新阻塞汇报/
      // 文本变化即中止并锁定人工核对，不误发）。复核后至送达
      // 之间的变更与发送后到达等价，属固有窗口。
      const readiness = await evaluate(req, groupId);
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
      if (gateBlocking(reconciliation.summary)) {
        await notify({ title: 'Muse 统计发送已拦截', message: 'MUSE_SEND_BLOCKED_UNRECORDED', severity: 'error' }).catch(() => {});
        return res.status(409).json({
          success: false, code: 'MUSE_SEND_BLOCKED_UNRECORDED',
          error: '存在未入账未处置/失效处置/成员未解析条目，处置落库后方可发送',
          groupId, businessDate: readiness.businessDate,
          unhandledUnrecorded: reconciliation.summary.unhandledUnrecorded,
          staleStateAppliedBlocking: reconciliation.summary.staleStateAppliedBlocking,
          pendingExecutedBlocking: reconciliation.summary.pendingExecutedBlocking || 0,
          identityUncertainBlocking: reconciliation.summary.identityUncertainBlocking,
          handledUnrecorded: reconciliation.summary.handledUnrecorded,
          gate: reconciliation.summary.gate,
        });
      }
      if (!readiness.ready
        || boundHash(readiness, reconciliation.dataRevision) !== previewHash
        || (clientDataRevision !== null
          && clientDataRevision !== reconciliation.dataRevision)) {
        const code = readiness.ready ? 'MUSE_STATS_HASH_MISMATCH' : 'MUSE_STATS_NOT_READY';
        await notify({ title: 'Muse 统计发送已拦截', message: code, severity: 'error' }).catch(() => {});
        return res.status(409).json({
          success: false, code, checks: readiness.checks,
          dataRevision: reconciliation.dataRevision,
        });
      }
      const readinessAgain = await evaluate(req, groupId);
      let reconciliationAgain = null;
      try {
        reconciliationAgain = await evaluateMessageEvents({
          groupId, date: readinessAgain.businessDate,
        });
      } catch { /* 对账不可用不得放行 */ }
      if (!reconciliationAgain || !reconciliationAgain.coverage.complete) {
        await notify({ title: 'Muse 统计发送已拦截', message: 'MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE', severity: 'error' }).catch(() => {});
        return res.status(503).json({
          success: false, code: 'MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE',
          error: '当日消息对账不可用或覆盖不完整，不得发送',
          groupId, businessDate: readiness.businessDate,
        });
      }
      if (gateBlocking(reconciliationAgain.summary)) {
        await notify({ title: 'Muse 统计发送已拦截', message: 'MUSE_SEND_BLOCKED_UNRECORDED', severity: 'error' }).catch(() => {});
        return res.status(409).json({
          success: false, code: 'MUSE_SEND_BLOCKED_UNRECORDED',
          error: '存在未入账未处置/失效处置/成员未解析条目，处置落库后方可发送',
          groupId, businessDate: readiness.businessDate,
          unhandledUnrecorded: reconciliationAgain.summary.unhandledUnrecorded,
          staleStateAppliedBlocking: reconciliationAgain.summary.staleStateAppliedBlocking,
          pendingExecutedBlocking: reconciliationAgain.summary.pendingExecutedBlocking || 0,
          identityUncertainBlocking: reconciliationAgain.summary.identityUncertainBlocking,
          handledUnrecorded: reconciliationAgain.summary.handledUnrecorded,
          gate: reconciliationAgain.summary.gate,
        });
      }
      if (!readinessAgain.ready
        || readinessAgain.businessDate !== readiness.businessDate
        || boundHash(readinessAgain, reconciliationAgain.dataRevision) !== previewHash
        || readinessAgain.text !== readiness.text
        || JSON.stringify(readinessAgain.mentionedJids) !== JSON.stringify(readiness.mentionedJids)
        || reconciliationAgain.dataRevision !== reconciliation.dataRevision) {
        await notify({ title: 'Muse 统计发送已拦截', message: 'MUSE_STATS_REVISION_CHANGED', severity: 'error' }).catch(() => {});
        return res.status(409).json({
          success: false, code: 'MUSE_STATS_REVISION_CHANGED',
          error: '预览与对账数据版本已变化（并发消息/入账/处置/重置），请重取 readiness 与 message-events 后再发送',
          groupId, businessDate: readiness.businessDate,
          dataRevision: reconciliationAgain.dataRevision,
        });
      }
      const file = ledgerPath();
      const key = readiness.businessDate + '|' + groupId;
      const existing = await claimSend(file, key, nowProvider(), previewHash);
      if (existing) return res.status(409).json({ success: false, code: 'MUSE_STATS_ALREADY_SENT', status: existing.status });
      // claim 后、sendStats 前最终复核（压缩窗口）：gate 出现新
      // 阻塞或文本/mentions 变化即中止，claim 记
      // failed_manual_review 锁定人工核对，绝不带新阻塞误发。
      let finalOk = false;
      try {
        const [finalReadiness, finalReconciliation] = await Promise.all([
          evaluate(req, groupId),
          evaluateMessageEvents({ groupId, date: readiness.businessDate }),
        ]);
        finalOk = finalReadiness.ready
          && finalReadiness.businessDate === readiness.businessDate
          && finalReadiness.text === readiness.text
          && JSON.stringify(finalReadiness.mentionedJids)
            === JSON.stringify(readiness.mentionedJids)
          && finalReconciliation.coverage.complete
          // 最终复核比较已取得的最新 revision（双模第三轮
          // C-P0-6）：同版本发送不变量最后一轮同样成立。
          && finalReconciliation.dataRevision === reconciliationAgain.dataRevision
          && !gateBlocking(finalReconciliation.summary);
      } catch { finalOk = false; }
      if (!finalOk) {
        await finishSend(file, key, {
          status: 'failed_manual_review', failedAt: nowProvider().toISOString(),
        }).catch(() => {});
        await notify({ title: 'Muse 统计发送已拦截', message: 'MUSE_STATS_REVISION_CHANGED', severity: 'error' }).catch(() => {});
        return res.status(409).json({
          success: false, code: 'MUSE_STATS_REVISION_CHANGED',
          error: '发送前最终复核发现数据变化，已中止并锁定人工核对；确认未发送后由管理员清理发送账本再重取预览',
          groupId, businessDate: readiness.businessDate,
        });
      }
      try {
        await sendStats({ groupId, text: readiness.text, mentionedJids: readiness.mentionedJids });
        await finishSend(file, key, { status: 'sent', sentAt: nowProvider().toISOString() });
      } catch {
        // 包括发送后落盘失败：不确定是否已送达，不得自动删除记录或重试。
        await finishSend(file, key, { status: 'failed_manual_review', failedAt: nowProvider().toISOString() }).catch(() => {});
        await notify({ title: 'Muse 统计发送结果待核查', message: '已锁定本业务日发送，请人工核对，禁止自动重试', severity: 'error' }).catch(() => {});
        return res.status(503).json({ success: false, code: 'MUSE_STATS_DELIVERY_UNCERTAIN' });
      }
      return res.json({ success: true, groupId, businessDate: readiness.businessDate, previewHash, dataRevision: reconciliation.dataRevision });
    } catch {
      return res.status(503).json({ success: false, code: 'MUSE_STATS_CHECK_FAILED', error: '发送检查或账本不可用' });
    }
  });
  return router;
}
// [MUSE-ROLE] END
