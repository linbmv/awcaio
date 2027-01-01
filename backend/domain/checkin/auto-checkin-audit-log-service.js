import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { DATA_DIR, fsSync, path, readJSONIfMissing } from '../../repositories/_shared.js';
import { updateJSON } from '../../data-store.js';
import { buildConsistencyIssues } from './checkin-diagnostics-issue-service.js';
import { expandRecordCoverageDates } from './recompute-service.js';
import { AUDIT_RETENTION_UTC_FILE_DAYS } from '../../retention-policy.js';

const MAX_ENTRIES_PER_FILE = 5000;
const FILE_PREFIX = 'auto-checkin-audit-';

function dayKeyFromTime(input = Date.now()) {
  const date = input instanceof Date ? input : new Date(input);
  return date.toISOString().slice(0, 10);
}

// DATA_DIR 动态解析：测试隔离与部署覆盖以运行时 env 为准。
function dataDir() {
  return process.env.DATA_DIR || DATA_DIR;
}
function auditFilePath(dayKey) {
  return path.join(dataDir(), `${FILE_PREFIX}${dayKey}.json`);
}

// 保留 AUDIT_RETENTION_UTC_FILE_DAYS 个 UTC 日期文件（今 + 前 7）：
// 业务日 04:05+08 跨两个 UTC 日期，须多留一个 UTC 文件才能完整覆盖
// 7 个业务日窗口，原因见 backend/retention-policy.js。
export function listRetainedDayKeys(now = Date.now()) {
  return Array.from({ length: AUDIT_RETENTION_UTC_FILE_DAYS }, (_, index) => {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() - index);
    return dayKeyFromTime(date);
  });
}

export async function cleanupOldAuditFiles(now = Date.now()) {
  const retained = new Set(listRetainedDayKeys(now));
  if (!fsSync.existsSync(dataDir())) return;
  const files = await fs.readdir(dataDir());
  await Promise.all(files
    .filter(file => file.startsWith(FILE_PREFIX) && file.endsWith('.json'))
    .filter(file => !retained.has(file.slice(FILE_PREFIX.length, -'.json'.length)))
    .map(file => fs.unlink(path.join(DATA_DIR, file)).catch(() => null)));
}

function normalizeAuditEntry(entry = {}) {
  return {
    id: entry.id || randomUUID(),
    createdAt: entry.createdAt || new Date().toISOString(),
    type: entry.type || 'auto_checkin',
    phase: entry.phase || 'processed',
    groupId: entry.groupId || null,
    messageId: entry.messageId || null,
    senderId: entry.senderId || null,
    senderName: entry.senderName || null,
    rawText: entry.rawText ? String(entry.rawText).slice(0, 1000) : null,
    userId: entry.userId || null,
    userName: entry.userName || null,
    result: entry.result || null,
    reason: entry.reason || null,
    details: entry.details || {},
  };
}

// 记录上次执行全目录清理的日期键，避免每次 append 都 readdir 扫描整个目录，
// 仅在跨天（首次或日期变化）时清理一次过期审计文件。
let lastCleanupDayKey = null;

export async function appendAutoCheckinAuditLog(entry = {}) {
  const now = Date.now();
  const dayKey = dayKeyFromTime(now);
  if (lastCleanupDayKey !== dayKey) {
    await cleanupOldAuditFiles(now);
    lastCleanupDayKey = dayKey;
  }
  const filePath = auditFilePath(dayKey);
  // 使用 updateJSON 将读-改-写合并进串行队列，避免并发追加互相覆盖
  await updateJSON(filePath, (raw) => {
    const entries = Array.isArray(raw) ? raw : [];
    entries.push(normalizeAuditEntry(entry));
    return entries.slice(-MAX_ENTRIES_PER_FILE);
  }, { defaultValue: [] });
}

async function readAuditDay(dayKey) {
  const entries = await readJSONIfMissing(auditFilePath(dayKey), []);
  return Array.isArray(entries) ? entries : [];
}

function matchesAuditFilters(entry = {}, filters = {}) {
  if (filters.groupId && entry.groupId !== filters.groupId) return false;
  if (filters.messageId && entry.messageId !== filters.messageId) return false;
  if (filters.userId && String(entry.userId || '') !== String(filters.userId)) return false;
  if (filters.userName && !String(entry.userName || '').includes(filters.userName)) return false;
  return true;
}

export async function listAutoCheckinAuditLogs(filters = {}) {
  const dayKeys = filters.date ? [filters.date] : listRetainedDayKeys();
  const entries = (await Promise.all(dayKeys.map(readAuditDay))).flat();
  const limit = Math.max(1, Math.min(Number(filters.limit) || 300, 1000));
  return entries
    .filter(entry => matchesAuditFilters(entry, filters))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit);
}

function normalizeRecords(rawRecords) {
  if (Array.isArray(rawRecords)) return rawRecords;
  return Array.isArray(rawRecords?.records) ? rawRecords.records : [];
}

function findMatchingUsers(users = [], query = '') {
  const q = String(query || '').trim();
  if (!q) return users;
  return users.filter(user =>
    String(user.id || '').includes(q)
    || String(user.name || '').includes(q)
    || String(user.whatsapp_contact_id || '').includes(q)
    || String(user.whatsapp_lid || '').includes(q));
}

async function readReadingStatusFile(userId, date) {
  if (!userId || !date) return null;
  const safeDate = String(date).replace(/[^0-9-]/g, '');
  const filePath = path.join(dataDir(), `reading-status_${userId}_${safeDate}.json`);
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function listStateEventsForUsers(db, users = []) {
  if (typeof db.listReadingStateEvents !== 'function') return [];
  const batches = await Promise.all(users
    .map(user => db.listReadingStateEvents({ userId: user.id }).catch(() => [])));
  return batches.flat();
}

async function listStateAuditsForUsers(db, users = []) {
  if (typeof db.listReadingStateAuditEntries !== 'function') return [];
  const batches = await Promise.all(users
    .map(user => db.listReadingStateAuditEntries({ userId: user.id }).catch(() => [])));
  return batches.flat();
}

function recordCoversDate(record = {}, date, config = {}) {
  return expandRecordCoverageDates(record, config).includes(date);
}

function buildDayHealth({ records = [], date, config = {} }) {
  const dayRecords = records.filter(record => recordCoversDate(record, date, config));
  return {
    totalRecords: dayRecords.length,
    autoRecords: dayRecords
      .filter(record => record.autoDetected || String(record.source || '').includes('whatsapp-auto'))
      .length,
    lockedRecords: dayRecords.filter(record => record.locked).length,
    recordStateMismatches: [],
  };
}

export async function buildAutoCheckinDiagnostics({ db, date, query = '', groupId = '' } = {}) {
  const referenceTime = Date.now();
  const [users, rawRecords, config, auditLogs] = await Promise.all([
    db.getUsers(),
    db.getCheckinRecords(groupId ? { chatId: groupId } : {}),
    db.getAutoCheckinConfig(),
    listAutoCheckinAuditLogs({ date, groupId, userName: query, limit: 500 }),
  ]);
  const records = normalizeRecords(rawRecords);
  const matchedUsers = findMatchingUsers(users, query);
  const ids = new Set(matchedUsers.map(user => String(user.id)));
  const userRecords = records.filter(record => recordCoversDate(record, date, config)
    && (ids.has(String(record.userId)) || String(record.userName || '').includes(query)));
  const statusFiles = await Promise.all(matchedUsers
    .map(async user => ({ userId: user.id, name: user.name, data: await readReadingStatusFile(user.id, date) })));
  const [readingStateEvents, readingStateAudits] = await Promise.all([
    listStateEventsForUsers(db, matchedUsers),
    listStateAuditsForUsers(db, matchedUsers),
  ]);
  return {
    generatedAt: new Date(referenceTime).toISOString(),
    date,
    query,
    groupId: groupId || null,
    configSummary: {
      enabled: config?.enabled,
      monitoredGroups: config?.monitoredGroups || [],
      keywordsCount: config?.keywords?.length || 0,
      hasNakedCompleteKeyword: Boolean(config?.keywords?.includes('完成')),
      normalizationRules: config?.normalizationRules || [],
      resetHour: config?.resetHour,
      resetMinute: config?.resetMinute,
      timezone: config?.timezone || 'Asia/Shanghai',
      maxUnreadDays: config?.maxUnreadDays,
    },
    matchedUsers,
    userRecords,
    statusFiles,
    readingStateEvents,
    readingStateAudits,
    auditLogs,
    dayHealth: {
      ...buildDayHealth({ records, date, config }),
      consistencyIssues: buildConsistencyIssues({
        users,
        records,
        date,
        statusFiles,
        readingStateEvents,
        readingStateAudits,
        config,
        groupId,
        referenceTime,
      }),
    },
  };
}

export default {
  appendAutoCheckinAuditLog,
  listAutoCheckinAuditLogs,
  buildAutoCheckinDiagnostics,
};
