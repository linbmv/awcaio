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

// 待审队列（历史名 noKeywordInbox）：第二阶段起不只收无关键字疑似汇报，
// 凡汇报类消息未完整入账（锁定/部分/异常/无效日期/未绑定/歧义/解析无事件）
// 都进同一队列，type 区分来源、reason 说明卡点。旧条目无 type/reason/userId/
// details 时按 no_keyword 补默认值，向后兼容。
const INBOX_STATUSES = new Set(['pending', 'processed', 'dismissed', 'superseded']);

function normalizeInboxDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return {};
  // 只保留可 JSON 化的浅层标量/短数组，避免把整包上下文塞进配置文件
  const normalized = {};
  for (const [key, value] of Object.entries(details).slice(0, 24)) {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      normalized[key] = typeof value === 'string' ? value.slice(0, 500) : value;
    } else if (Array.isArray(value)) {
      normalized[key] = value
        .filter(entry => entry === null || ['string', 'number', 'boolean'].includes(typeof entry))
        .slice(0, 24)
        .map(entry => (typeof entry === 'string' ? entry.slice(0, 200) : entry));
    }
  }
  return normalized;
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
      const type = /^[a-z][a-z0-9_]{0,63}$/u.test(String(item.type || '')) ? String(item.type) : 'no_keyword';
      const reason = /^[a-z][a-z0-9_]{0,63}$/u.test(String(item.reason || ''))
        ? String(item.reason)
        : (type === 'no_keyword' ? 'no_keyword' : null);
      return {
        id: String(item.id || `nokeyword-${groupId}-${messageId}`),
        type,
        reason,
        groupId,
        date,
        senderId: senderId || null,
        senderName: item.senderName ? String(item.senderName) : null,
        userId: item.userId ? String(item.userId) : null,
        userName: item.userName ? String(item.userName) : null,
        messageId,
        summary: item.summary
          ? String(item.summary)
          : (type === 'no_keyword' ? `未命中关键词：${rawText}` : `待审汇报（${reason || type}）：${rawText}`),
        rawText,
        normalizedText: item.normalizedText ? String(item.normalizedText) : rawText,
        timestamp: normalizeTimestamp(item.timestamp) ?? Date.now(),
        addedAt: item.addedAt || new Date().toISOString(),
        updatedAt: item.updatedAt || null,
        status: INBOX_STATUSES.has(item.status) ? item.status : 'pending',
        details: normalizeInboxDetails(item.details),
        ...(item.quality && typeof item.quality === 'object' && !Array.isArray(item.quality)
          ? { quality: item.quality } : {}),
        ...(item.ruleSuggestion && typeof item.ruleSuggestion === 'object' && !Array.isArray(item.ruleSuggestion)
          ? { ruleSuggestion: item.ruleSuggestion } : {}),
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

// 待审去重键：同一群同一消息同一原文同一目标用户只留一条待审。
// type/reason 不进键——同一条汇报先无关键字、后解析失败（或反之）是同一件事，
// 更新既有条目的 reason/details 而不是再开一条，避免待审队列重复计数。
function inboxDedupeKey(item) {
  // 未绑定多目标（李四、王五都未绑定）不得合并成一条：userId 为空时
  // 目标姓名进键，各自一条待审，管理员能逐个裁决。
  const target = item.userId || (item.userName ? `name:${item.userName}` : '');
  return `${item.groupId}|${item.messageId}|${target}|${item.rawText}`;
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
      targetKey: record.targetKey || null,
      parsedUserName: record.parsedUserName || null,
      content: record.content,
      days: record.days ?? null,
      chatId: record.chatId || null,
      timestamp: record.timestamp || Date.now(),
      createdAt: record.createdAt || nowIso,
      processedAt: record.processedAt || nowIso,
      autoDetected: record.autoDetected || false,
      source: record.source || (record.autoDetected ? 'whatsapp-auto' : 'manual'),
      locked: record.locked || false,
      // 天数兜底入账标记：日期解析失败/无日期时只按完成天数入账，记录上可查
      fallback: record.fallback === true,
      fallbackDays: Number.isFinite(Number(record.fallbackDays)) && record.fallbackDays != null
        ? Number(record.fallbackDays) : null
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
    if (filters?.throwOnError) throw error;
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

async function appendNoKeywordInbox(items) {
  try {
    const input = Array.isArray(items) ? items : [];
    // 逐项规范化：缺 messageId/groupId/date/rawText 的候选被过滤时，
    // results 逐项标 persisted=false，ids 与入参逐项对齐，不静默冒充已存。
    const normalized = input.map(item => normalizeNoKeywordInbox([item])[0] || null);
    const incoming = normalized.filter(Boolean).map(item => ({ ...item, status: 'pending' }));
    if (!incoming.length) {
      const config = await getAutoCheckinConfig();
      return {
        success: true, added: 0, updated: 0,
        ids: input.map(() => null),
        results: input.map(() => ({ id: null, persisted: false })),
        total: (config.noKeywordInbox || []).length,
      };
    }

    let added = 0;
    let updated = 0;
    let total = 0;
    const idsByIncoming = [];
    await updateAutoCheckinConfig((config) => {
      const existing = Array.isArray(config.noKeywordInbox) ? config.noKeywordInbox : [];
      // superseded 是编辑/撤回关闭的旧条目，不挡同一原文的新待审（编辑后重建失败要能再入队）
      const byKey = new Map();
      const existingIds = new Set();
      for (const item of existing) {
        existingIds.add(item.id);
        if (item.status === 'superseded') continue;
        const key = inboxDedupeKey(item);
        if (!byKey.has(key)) byKey.set(key, item);
      }
      const merged = [...existing];
      added = 0;
      updated = 0;
      idsByIncoming.length = 0;

      for (const item of incoming) {
        const key = inboxDedupeKey(item);
        const prior = byKey.get(key);
        if (prior) {
          idsByIncoming.push(prior.id);
          if (prior.status === 'pending') {
            // 同一汇报的卡点变化（无关键字 -> 解析失败等）：原地更新，不重复入队。
            // reason 不降级：duplicate/edit_protected 这类次生原因不得覆盖
            // 原始卡点（user_unbound/invalid_date 等），否则管理员看不到真因。
            const downgrade = /^(duplicate|edit_protected)/u.test(String(item.reason || ''))
              && !/^(duplicate|edit_protected)/u.test(String(prior.reason || ''));
            const index = merged.indexOf(prior);
            const refreshed = {
              ...prior,
              type: item.type,
              reason: downgrade ? prior.reason : item.reason,
              summary: downgrade ? prior.summary : item.summary,
              userName: item.userName || prior.userName,
              details: { ...prior.details, ...item.details },
              updatedAt: new Date().toISOString(),
            };
            if (index >= 0) merged[index] = refreshed;
            byKey.set(key, refreshed);
            updated++;
          }
          // processed/dismissed 是管理员已裁决，不因重处理自动重开
          continue;
        }
        // id 不复用：编辑后同文重入队时确定性 id 会与 superseded 旧条目撞号，
        // by-id 操作可能命中错条目。撞号时加 revision 后缀保证全局唯一。
        let uniqueId = item.id;
        if (existingIds.has(uniqueId)) {
          let revision = 2;
          while (existingIds.has(`${item.id}-r${revision}`)) revision += 1;
          uniqueId = `${item.id}-r${revision}`;
        }
        const stored = { ...item, id: uniqueId };
        existingIds.add(uniqueId);
        byKey.set(key, stored);
        merged.push(stored);
        idsByIncoming.push(uniqueId);
        added++;
      }

      // pending 不设条数上限：截断 pending 等于静默丢弃未入账汇报，gate 会误放行。
      // 只裁剪已裁决/已关闭的历史条目。
      const pending = merged.filter(item => item.status === 'pending');
      const processed = merged.filter(item => item.status === 'processed').slice(-200);
      const dismissed = merged.filter(item => item.status === 'dismissed').slice(-500);
      const superseded = merged.filter(item => item.status === 'superseded').slice(-500);
      const nextInbox = [...pending, ...processed, ...dismissed, ...superseded]
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

      total = nextInbox.length;
      return { ...config, noKeywordInbox: nextInbox };
    });

    let incomingIndex = 0;
    const results = normalized.map(item => {
      if (!item) return { id: null, persisted: false };
      const id = idsByIncoming[incomingIndex] || null;
      incomingIndex += 1;
      return { id, persisted: Boolean(id) };
    });
    return {
      success: true, added, updated,
      ids: results.map(result => result.id),
      results, total,
    };
  } catch (error) {
    console.error('追加待审队列失败:', error);
    return { success: false, error: error.message, ids: [], results: [] };
  }
}

// 编辑/撤回关闭旧待审条目：以最新文本为准，旧条目标 superseded（不挡新入队、
// 不再计入 pending gate）。返回被关闭的条目 id 供审计关联。
async function closePendingReviewInbox({ groupId = null, messageId = null, closedBy = 'superseded', excludeIds = [] } = {}) {
  try {
    if (!messageId) return { success: false, error: 'message_id_required', closedIds: [] };
    const closedIds = [];
    await updateAutoCheckinConfig((config) => {
      const inbox = Array.isArray(config.noKeywordInbox) ? config.noKeywordInbox : [];
      closedIds.length = 0;
      const exclude = new Set((Array.isArray(excludeIds) ? excludeIds : []).map(String));
      const next = inbox.map(item => {
        if (item.status !== 'pending') return item;
        if (exclude.has(String(item.id))) return item;
        if (String(item.messageId) !== String(messageId)) return item;
        if (groupId && String(item.groupId) !== String(groupId)) return item;
        closedIds.push(item.id);
        return {
          ...item,
          status: 'superseded',
          updatedAt: new Date().toISOString(),
          details: { ...item.details, closedBy: String(closedBy || 'superseded') },
        };
      });
      return { ...config, noKeywordInbox: next };
    });
    return { success: true, closed: closedIds.length, closedIds };
  } catch (error) {
    console.error('关闭待审条目失败:', error);
    return { success: false, error: error.message, closedIds: [] };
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
    if (filters?.throwOnError) throw error;
    return [];
  }
}

async function markNoKeywordInboxProcessed(ids) {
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

async function dismissNoKeywordInbox(ids) {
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
  closePendingReviewInbox,
  normalizeNoKeywordInbox,
  listNoKeywordInbox,
  markNoKeywordInboxProcessed,
  dismissNoKeywordInbox,
  saveAutoCheckinConfig,
  getAutoCheckinConfig,
  getBatchProcessState,
  updateBatchProcessState,
  resolveRecentBusinessDateRange,
};
