// 打卡记录仓库：打卡 CRUD、去重、锁定、自动打卡配置、未命中语料管理
import { randomUUID } from 'crypto';
import {
  fs, path, fsSync,
  readJSONIfMissing, writeJSON,
  normalizeTimestamp,
  DATA_DIR,
  readCheckinRecords, updateCheckinRecords,
} from './_shared.js';
import { updateJSON } from '../data-store.js';
import {
  resolveOperationalDayWindow,
  shiftOperationalDate,
} from '../domain/checkin/recompute-service.js';
import { DEFAULT_CHECKIN_KEYWORDS } from '../domain/checkin/default-keywords.js';

// --- 打卡配置规范化 ---

const DEFAULT_AUTO_CHECKIN_SCHEDULE_TIME = '03:50';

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
        status: item.status === 'processed' ? 'processed' : item.status === 'dismissed' ? 'dismissed' : 'pending'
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

// --- 批量处理状态 ---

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

// --- 业务日期范围解析（被打卡方法内部使用）---

async function getOperationalConfig() {
  const { readData } = await import('./_shared.js');
  const data = await readData();
  return data?.config || {
    resetHour: 4,
    resetMinute: 5,
    timezone: 'Asia/Shanghai',
    maxUnreadDays: 7,
    lastReset: null,
  };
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

// --- 打卡记录 CRUD ---

async function saveCheckinRecord(record) {
  try {
    const checkinId = record.id || randomUUID();
    const nowIso = new Date().toISOString();
    const entry = {
      id: checkinId,
      userId: record.userId,
      userName: record.userName || null,
      whatsappId: record.whatsappId,
      date: record.date,
      dateSource: record.dateSource || null,
      messageId: record.messageId,
      content: record.content,
      days: record.days ?? null,
      chatId: record.chatId || null,
      timestamp: record.timestamp || Date.now(),
      createdAt: record.createdAt || nowIso,
      processedAt: record.processedAt || nowIso,
      autoDetected: record.autoDetected || false,
      source: record.source || (record.autoDetected ? 'whatsapp-auto' : 'manual'),
      locked: record.locked || false
    };

    await updateCheckinRecords((checkins) => [...checkins, entry]);
    return { success: true, checkinId };
  } catch (error) {
    console.error('保存打卡记录失败:', error);
    throw error;
  }
}

async function getCheckinRecords(filters = {}) {
  try {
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
}

async function deleteCheckinRecord(recordId) {
  try {
    let deletedCount = 0;
    await updateCheckinRecords((checkins) => {
      const filtered = checkins.filter(c => c.id !== recordId);
      deletedCount = checkins.length - filtered.length;
      return filtered;
    });

    console.log(`✅ 删除打卡记录: ${deletedCount} 条 (ID: ${recordId})`);
    return { success: true, deletedCount };
  } catch (error) {
    console.error('删除打卡记录失败:', error);
    return { success: false, error: error.message };
  }
}

async function deduplicateCheckins(userId, date) {
  try {
    let deletedCount = 0;
    let keptRecordId = null;

    await updateCheckinRecords((checkins) => {
      const targetRecords = checkins.filter(c => c.userId === userId && c.date === date);
      if (targetRecords.length <= 1) {
        return checkins;
      }
      targetRecords.sort((a, b) => a.timestamp - b.timestamp);
      const keepRecord = targetRecords[0];
      const deleteIds = new Set(targetRecords.slice(1).map(r => r.id));
      keptRecordId = keepRecord.id;
      deletedCount = deleteIds.size;
      return checkins.filter(c => !deleteIds.has(c.id));
    });

    if (deletedCount > 0) {
      console.log(`✅ 去重打卡记录: 用户 ${userId} 日期 ${date}，删除 ${deletedCount} 条重复记录`);
    }
    return { success: true, deletedCount, keptRecordId };
  } catch (error) {
    console.error('去重打卡记录失败:', error);
    return { success: false, error: error.message };
  }
}

async function getRecentCheckins(days = 2) {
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
}

async function getCheckinRecordById(recordId) {
  try {
    if (!recordId) return null;
    const checkins = await readCheckinRecords();
    const record = checkins.find(checkin => checkin?.id === recordId);
    return record ? { ...record } : null;
  } catch (error) {
    console.error('按ID获取打卡记录失败:', error);
    return null;
  }
}

async function clearCheckinRecordLocks() {
  try {
    let cleared = 0;
    await updateCheckinRecords((checkins) => {
      if (checkins.length === 0) return checkins;
      let touched = 0;
      const next = checkins.map(checkin => {
        if (checkin.locked) {
          touched++;
          return { ...checkin, locked: false };
        }
        return checkin;
      });
      cleared = touched;
      return touched > 0 ? next : checkins;
    });
    return { success: true, cleared };
  } catch (error) {
    console.error('清除打卡记录锁定状态失败:', error);
    return { success: false, error: error.message };
  }
}

async function updateCheckinRecordLockById(recordId, locked) {
  try {
    let outcome = null;

    await updateCheckinRecords((checkins) => {
      if (checkins.length === 0) {
        outcome = { success: false, error: 'no_records' };
        return checkins;
      }
      const index = checkins.findIndex(c => c.id === recordId);
      if (index === -1) {
        outcome = { success: false, error: 'not_found' };
        return checkins;
      }
      const previousRecord = { ...checkins[index] };
      const prevLocked = Boolean(previousRecord.locked);
      const nextLocked = Boolean(locked);
      if (prevLocked === nextLocked) {
        outcome = {
          success: true,
          updated: 0,
          record: { ...previousRecord },
          previousRecord,
          previousLocked: prevLocked,
        };
        return checkins;
      }
      const updatedRecord = { ...previousRecord, locked: nextLocked };
      const next = checkins.slice();
      next[index] = updatedRecord;
      outcome = {
        success: true,
        updated: 1,
        record: updatedRecord,
        previousRecord,
        previousLocked: prevLocked,
      };
      return next;
    });

    return outcome;
  } catch (error) {
    console.error('按ID更新打卡记录锁定状态失败:', error);
    return { success: false, error: error.message };
  }
}

async function updateCheckinRecordLock(whatsappId, date, locked) {
  try {
    let outcome = null;

    await updateCheckinRecords((checkins) => {
      if (checkins.length === 0) {
        outcome = { success: false, error: 'no_records' };
        return checkins;
      }
      let touched = 0;
      const next = checkins.map(c => {
        if (c.whatsappId === whatsappId && c.date === date) {
          touched++;
          return { ...c, locked };
        }
        return c;
      });
      outcome = { success: true, updated: touched };
      return touched > 0 ? next : checkins;
    });

    return outcome;
  } catch (error) {
    console.error('更新打卡记录锁定状态失败:', error);
    return { success: false, error: error.message };
  }
}

// --- 未命中语料管理 ---

// 自动打卡配置文件的原子读-改-写：将读取与写入合并进单一串行队列，
// 避免并发追加/更新未命中语料时后写覆盖先写。mutator 接收规范化后的配置，
// 返回下一份配置（写入前再次规范化）。
async function updateAutoCheckinConfig(mutator) {
  const configFile = path.join(DATA_DIR, 'auto-checkin-config.json');
  return updateJSON(configFile, (raw) => {
    const current = normalizeAutoCheckinConfig(raw || buildDefaultAutoCheckinConfig());
    const next = mutator(current);
    return normalizeAutoCheckinConfig(next === undefined ? current : next);
  }, { defaultValue: buildDefaultAutoCheckinConfig(), useCache: false });
}

async function appendNoKeywordInbox(items, getAutoCheckinConfigFn, saveAutoCheckinConfigFn) {
  try {
    const incoming = normalizeNoKeywordInbox(items).map(item => ({ ...item, status: 'pending' }));
    if (!incoming.length) {
      const config = await getAutoCheckinConfig();
      return { success: true, added: 0, total: (config.noKeywordInbox || []).length };
    }

    let added = 0;
    let total = 0;
    await updateAutoCheckinConfig((config) => {
      const existing = Array.isArray(config.noKeywordInbox) ? config.noKeywordInbox : [];
      const dedupe = new Set(existing.map(item => `${item.groupId}|${item.messageId}|${item.rawText}`));
      const merged = [...existing];
      added = 0;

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
      const dismissed = merged.filter(item => item.status === 'dismissed').slice(-500);
      const nextInbox = [...trimmedPending, ...processed, ...dismissed]
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

      total = nextInbox.length;
      return { ...config, noKeywordInbox: nextInbox };
    });

    return { success: true, added, total };
  } catch (error) {
    console.error('追加未命中语料失败:', error);
    return { success: false, error: error.message };
  }
}

async function listNoKeywordInbox(filters, getAutoCheckinConfigFn) {
  try {
    const config = await getAutoCheckinConfigFn();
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
}

async function markNoKeywordInboxProcessed(ids, getAutoCheckinConfigFn, saveAutoCheckinConfigFn) {
  try {
    const normalizedIds = Array.isArray(ids)
      ? ids.map(id => String(id || '').trim()).filter(Boolean)
      : [];
    if (!normalizedIds.length) {
      return { success: false, error: 'ids_required' };
    }

    // 通过 updateAutoCheckinConfig 原子更新，避免并发读-改-写覆盖
    const idSet = new Set(normalizedIds);
    let updated = 0;
    await updateAutoCheckinConfig((config) => {
      updated = 0;
      const noKeywordInbox = (Array.isArray(config.noKeywordInbox) ? config.noKeywordInbox : []).map(item => {
        if (!idSet.has(item.id)) {
          return item;
        }
        if (item.status !== 'processed') {
          updated++;
        }
        return { ...item, status: 'processed' };
      });
      return { ...config, noKeywordInbox };
    });

    return { success: true, updated };
  } catch (error) {
    console.error('更新未命中语料状态失败:', error);
    return { success: false, error: error.message };
  }
}

async function dismissNoKeywordInbox(ids, getAutoCheckinConfigFn, saveAutoCheckinConfigFn) {
  try {
    const idSet = new Set(ids);
    // 通过 updateAutoCheckinConfig 原子更新，避免并发读-改-写覆盖
    await updateAutoCheckinConfig((config) => {
      const inbox = normalizeNoKeywordInbox(config.noKeywordInbox);
      const updated = inbox.map(item =>
        idSet.has(item.id) ? { ...item, status: 'dismissed' } : item
      );
      return { ...config, noKeywordInbox: updated };
    });
    return { success: true, dismissed: ids.length };
  } catch (error) {
    console.error('忽略未命中语料失败:', error);
    return { success: false, error: error.message };
  }
}

// --- 自动打卡配置 ---

async function saveAutoCheckinConfig(config) {
  try {
    const configFile = path.join(DATA_DIR, 'auto-checkin-config.json');
    await writeJSON(configFile, normalizeAutoCheckinConfig(config));
    return { success: true };
  } catch (error) {
    console.error('保存自动打卡配置失败:', error);
    throw error;
  }
}

async function getAutoCheckinConfig() {
  const configFile = path.join(DATA_DIR, 'auto-checkin-config.json');
  const parsed = await readJSONIfMissing(configFile, buildDefaultAutoCheckinConfig(), {
    useCache: false,
  });
  const normalized = normalizeAutoCheckinConfig(parsed);
  if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
    await writeJSON(configFile, normalized);
  }
  const operationalConfig = await getOperationalConfig();
  return {
    ...normalized,
    resetHour: operationalConfig.resetHour ?? 4,
    resetMinute: operationalConfig.resetMinute ?? 5,
    timezone: operationalConfig.timezone || 'Asia/Shanghai',
    maxUnreadDays: operationalConfig.maxUnreadDays || 7,
  };
}

// --- 批量处理状态 ---

// 使用串行队列保证 batch-process-state.json 的读-改-写原子性，避免并发覆盖
let batchProcessStateUpdateQueue = Promise.resolve();

function enqueueBatchProcessStateUpdate(task) {
  const next = batchProcessStateUpdateQueue.then(task, task);
  batchProcessStateUpdateQueue = next.catch(() => {});
  return next;
}

async function getBatchProcessState() {
  const filePath = path.join(DATA_DIR, 'batch-process-state.json');
  if (!fsSync.existsSync(filePath)) {
    return buildDefaultBatchProcessState();
  }
  const content = await fs.readFile(filePath, 'utf-8');
  return normalizeBatchProcessState(JSON.parse(content));
}

async function updateBatchProcessState(state) {
  const filePath = path.join(DATA_DIR, 'batch-process-state.json');

  return enqueueBatchProcessStateUpdate(async () => {
    const currentState = await getBatchProcessState();
    const normalizedInput = normalizeBatchProcessState(state);
    const mergedGroups = {
      ...(currentState?.groups || {}),
      ...(normalizedInput?.groups || {}),
    };

    const lastReportMessageId = normalizedInput?.legacy?.lastReportMessageId ?? currentState?.legacy?.lastReportMessageId ?? null;
    const lastReportTimestamp = normalizedInput?.legacy?.lastReportTimestamp ?? currentState?.legacy?.lastReportTimestamp ?? null;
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
  });
}

export {
  saveCheckinRecord,
  getCheckinRecords,
  deleteCheckinRecord,
  deduplicateCheckins,
  getRecentCheckins,
  getCheckinRecordById,
  clearCheckinRecordLocks,
  updateCheckinRecordLockById,
  updateCheckinRecordLock,
  appendNoKeywordInbox,
  listNoKeywordInbox,
  markNoKeywordInboxProcessed,
  dismissNoKeywordInbox,
  saveAutoCheckinConfig,
  getAutoCheckinConfig,
  getBatchProcessState,
  updateBatchProcessState,
  resolveRecentBusinessDateRange,
};
