// 自动打卡服务 - 定时拉取群组消息并识别打卡
import { setTimeout as sleep } from 'timers/promises';
import checkinDetector from './checkin-detector.js';
import { resolveOperationalDayWindow } from './domain/checkin/recompute-service.js';
import { appendAutoCheckinAuditLog } from './domain/checkin/auto-checkin-audit-log-service.js';
import { buildUserLookupMap } from '../api/_lib/user-mapping.js';
import { ensureConnected, releaseConnection } from './services/whatsapp/connection-enhanced.js';
import { schedulerRegistry } from './scheduler/registry.js';

const DEFAULT_BATCH_FETCH_LIMIT = parseInt(process.env.AUTO_CHECKIN_BATCH_FETCH_LIMIT ?? '500', 10);
const DEFAULT_WINDOW_OVERLAP_MS = parseInt(process.env.AUTO_CHECKIN_WINDOW_OVERLAP_MS ?? '1800000', 10); // 30 分钟
const AUTO_CHECKIN_LEASE_REASON = 'auto-checkin-batch';

import { normalizeTimestamp } from './utils/normalize-timestamp.js';

function compareMessages(a, b) {
  const leftTs = normalizeTimestamp(a?.timestamp) ?? 0;
  const rightTs = normalizeTimestamp(b?.timestamp) ?? 0;
  if (leftTs !== rightTs) {
    return leftTs - rightTs;
  }
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

function isMessageInWindow(message, operationalContext = {}) {
  const ts = normalizeTimestamp(message?.timestamp);
  if (!Number.isFinite(ts)) {
    return false;
  }

  const effectiveWindowStart = Number.isFinite(operationalContext.windowStartWithOverlap)
    ? operationalContext.windowStartWithOverlap
    : operationalContext.windowStart;

  if (effectiveWindowStart !== null && effectiveWindowStart !== undefined && ts < effectiveWindowStart) {
    return false;
  }

  if (operationalContext.windowEnd !== null && operationalContext.windowEnd !== undefined && ts > operationalContext.windowEnd) {
    return false;
  }

  return true;
}

function isMessageAfterCursor(message, cursor) {
  if (!cursor) {
    return true;
  }

  const cursorTs = normalizeTimestamp(cursor.lastTimestamp);
  const messageTs = normalizeTimestamp(message?.timestamp);

  if (!Number.isFinite(messageTs)) {
    return false;
  }

  if (!Number.isFinite(cursorTs)) {
    return true;
  }

  if (messageTs > cursorTs) {
    return true;
  }

  if (messageTs < cursorTs) {
    return false;
  }

  if (!cursor.lastMessageId) {
    return true;
  }

  return String(message?.id || '') !== String(cursor.lastMessageId);
}

function buildNextCursor({ previousCursor = null, latestMessage = null, businessDate = null }) {
  const scannedAt = new Date().toISOString();
  const latestTimestamp = normalizeTimestamp(latestMessage?.timestamp);

  if (latestMessage?.id && Number.isFinite(latestTimestamp)) {
    return {
      lastMessageId: latestMessage.id,
      lastTimestamp: latestTimestamp,
      lastBusinessDate: businessDate,
      lastScanAt: scannedAt,
    };
  }

  if (previousCursor?.lastBusinessDate === businessDate) {
    return {
      lastMessageId: previousCursor.lastMessageId || null,
      lastTimestamp: normalizeTimestamp(previousCursor.lastTimestamp),
      lastBusinessDate: businessDate,
      lastScanAt: scannedAt,
    };
  }

  return {
    lastMessageId: null,
    lastTimestamp: null,
    lastBusinessDate: businessDate,
    lastScanAt: scannedAt,
  };
}

function buildDetectAndSaveOptions(service) {
  return {
    onAutoPromote: async (user) => {
      if (!user?.id || typeof service?.whatsappService?.linkReadingUser !== 'function') {
        return;
      }
      try {
        await service.whatsappService.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null);
      } catch (error) {
        console.warn('自动升级后刷新 WhatsApp 映射失败:', error.message);
      }
    }
  };
}

class AutoCheckinService {
  constructor(db, whatsappServiceProvider) {
    this.db = db;
    this.whatsappService = null;
    this.getWhatsAppService =
      typeof whatsappServiceProvider === 'function'
        ? whatsappServiceProvider
        : async () => whatsappServiceProvider;
    this.isRunning = false;
  }

  async resolveWhatsAppService() {
    const service = await this.getWhatsAppService?.();
    if (service) {
      this.whatsappService = service;
    }
    return this.whatsappService;
  }

  async resolveOperationalContext(referenceTime = Date.now()) {
    const config = typeof this.db.getConfig === 'function'
      ? await this.db.getConfig()
      : { resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai' };

    const window = resolveOperationalDayWindow(referenceTime, config || {});
    const windowStart = window?.windowStart;
    const overlap = Number.isFinite(DEFAULT_WINDOW_OVERLAP_MS) ? DEFAULT_WINDOW_OVERLAP_MS : 0;
    const windowStartWithOverlap = Number.isFinite(windowStart)
      ? Math.max(0, windowStart - Math.max(0, overlap))
      : windowStart;

    return {
      operationalConfig: config || { resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai' },
      ...window,
      windowStartWithOverlap,
    };
  }

  // 启动自动打卡服务
  async start() {
    const config = await this.db.getAutoCheckinConfig();

    if (!config.enabled) {
      console.log('⏸️  自动打卡服务未启用');
      return;
    }

    console.log('🚀 启动自动打卡服务...');
    console.log(`📅 计划时间: ${config.scheduleTime}`);
    console.log(`👥 监控群组: ${config.monitoredGroups.length} 个`);

    const [hour, minute] = config.scheduleTime.split(':');
    const cronExpression = `${minute} ${hour} * * *`;

    schedulerRegistry.registerCron({
      id: 'auto-checkin',
      name: '自动打卡检测',
      cronTime: cronExpression,
      timezone: 'Asia/Shanghai',
      handler: () => this.runCheckinDetection(),
    });

    console.log('✅ 自动打卡服务已启动');
  }

  // 停止自动打卡服务
  stop() {
    schedulerRegistry.stopTask('auto-checkin');
    console.log('⏹️  自动打卡服务已停止');
  }

  async processGroupIncrementalMessages(groupId, options = {}) {
    const {
      service: providedService = null,
      config: providedConfig = null,
      userMap: providedUserMap = null,
      cursor: providedCursor,
      operationalContext = null,
      limit = DEFAULT_BATCH_FETCH_LIMIT,
      referenceTime = Date.now(),
    } = options || {};

    const context = operationalContext || await this.resolveOperationalContext(referenceTime);
    const cursor = providedCursor !== undefined
      ? providedCursor
      : ((typeof this.db.getBatchProcessState === 'function'
        ? await this.db.getBatchProcessState()
        : { groups: {} })?.groups?.[groupId] || null);
    const config = providedConfig || await this.db.getAutoCheckinConfig();
    const userMap = providedUserMap || buildUserLookupMap(await this.db.getUsers());

    const fetchResult = await this.fetchAndSaveMessages(groupId, {
      service: providedService,
      limit,
      cursor,
      operationalContext: context,
    });

    if (!fetchResult.success) {
      return {
        ...fetchResult,
        processed: 0,
        detected: 0,
        skipped: 0,
        businessDate: context.businessDate,
      };
    }

    let detected = 0;
    let skipped = 0;

    for (const message of fetchResult.messages || []) {
      const result = await checkinDetector.detectAndSave(message, config, this.db, userMap, buildDetectAndSaveOptions(this));

      if (result.success) {
        detected += result.saved || 0;
        skipped += result.skipped || 0;
        const daysText = Number.isFinite(Number(result.days)) ? `${result.days} 天` : '未标注天数';
        const reasonText = result.reason || result.results?.[0]?.reason || (result.saved === 0 ? 'duplicate_or_no_change' : 'saved');
        console.log(`  ✅ 检测到打卡: ${result.userName} (${result.mode === 'proxy' ? '代打卡' : '自己打卡'}), 保存 ${result.saved} 条, 覆盖 ${daysText}, 原因 ${reasonText}`);
      } else if (result.reason === 'user_not_found') {
        console.log(`  ⚠️  未找到用户: ${result.extractedName || result.senderJid}`);
      } else if (result.reason === 'no_keyword') {
        const candidates = Array.isArray(result.noKeywordCandidates) ? result.noKeywordCandidates : [];
        if (candidates.length > 0 && typeof this.db.appendNoKeywordInbox === 'function') {
          await this.db.appendNoKeywordInbox(candidates);
        }
      }

      appendAutoCheckinAuditLog({
        type: 'auto_checkin_message',
        phase: 'batch_incremental',
        groupId: groupId,
        messageId: message.id || null,
        senderId: message.from?.id || null,
        senderName: message.from?.name || null,
        rawText: message.message || null,
        userId: result?.user?.id || result?.results?.[0]?.userId || null,
        userName: result?.userName || result?.results?.[0]?.userName || null,
        result: result?.success ? 'processed' : 'ignored',
        reason: result?.reason || result?.results?.[0]?.reason || null,
        details: {
          saved: result?.saved || 0,
          skipped: result?.skipped || 0,
          userUpdated: Boolean(result?.userUpdated),
          results: result?.results || [],
        },
      }).catch(err => console.warn('写入自动统计诊断日志失败:', err.message));

    }

    return {
      ...fetchResult,
      processed: fetchResult.messages?.length || 0,
      detected,
      skipped,
      businessDate: context.businessDate,
    };
  }

  // 执行打卡检测
  async runCheckinDetection() {
    if (this.isRunning) {
      console.log('⚠️  打卡检测正在运行中，跳过本次执行');
      return;
    }

    this.isRunning = true;
    console.log('🔍 开始执行打卡检测...');

    try {
      const config = await this.db.getAutoCheckinConfig();
      if (!config?.enabled) {
        console.log('⏸️  自动打卡服务未启用，跳过本次执行');
        return;
      }

      const monitoredGroups = Array.isArray(config.monitoredGroups) ? config.monitoredGroups : [];
      if (monitoredGroups.length === 0) {
        console.log('⚠️  没有配置监控群组，跳过本次执行');
        return;
      }

      const operationalContext = await this.resolveOperationalContext(Date.now());
      console.log(`🗓️ 当前批量补偿业务日: ${operationalContext.businessDate}`);
      console.log(`🪟 批量补偿窗口: ${new Date(operationalContext.windowStart).toISOString()} ~ ${new Date(operationalContext.windowEnd).toISOString()}`);

      const users = await this.db.getUsers();
      const userMap = buildUserLookupMap(users);
      const batchState = typeof this.db.getBatchProcessState === 'function'
        ? await this.db.getBatchProcessState()
        : { groups: {} };

      const whatsappService = await ensureConnected(false, { reason: AUTO_CHECKIN_LEASE_REASON });
      this.whatsappService = whatsappService;

      let totalFetched = 0;
      let totalProcessed = 0;
      let totalDetected = 0;
      let totalSkipped = 0;

      for (const groupId of monitoredGroups) {
        console.log(`📱 检查群组: ${groupId}`);
        const cursor = batchState?.groups?.[groupId] || null;

        const groupResult = await this.processGroupIncrementalMessages(groupId, {
          service: whatsappService,
          config,
          userMap,
          cursor,
          operationalContext,
          limit: DEFAULT_BATCH_FETCH_LIMIT,
        });

        if (!groupResult.success) {
          console.warn(`⚠️  拉取群组 ${groupId} 消息失败: ${groupResult.error}`);
          continue;
        }

        totalFetched += groupResult.fetched || 0;
        totalProcessed += groupResult.processed || 0;
        totalDetected += groupResult.detected || 0;
        totalSkipped += groupResult.skipped || 0;
        console.log(`  📥 窗口内消息 ${groupResult.fetched || 0} 条，增量待检测 ${groupResult.processed || 0} 条`);

        await sleep(500);
      }

      config.lastRun = new Date().toISOString();
      await this.db.saveAutoCheckinConfig(config);

      console.log(`✅ 打卡检测完成，窗口消息 ${totalFetched} 条，增量检测 ${totalProcessed} 条，共识别 ${totalDetected} 条打卡记录，跳过 ${totalSkipped} 条已存在记录`);
    } catch (error) {
      console.error('❌ 打卡检测失败:', error);
    } finally {
      releaseConnection(AUTO_CHECKIN_LEASE_REASON);
      this.isRunning = false;
    }
  }

  // 手动触发打卡检测（用于测试）
  async manualRun() {
    console.log('🔧 手动触发打卡检测...');
    await this.runCheckinDetection();
  }

  // 拉取并保存群组消息
  async fetchAndSaveMessages(groupId, options = {}) {
    const normalizedOptions = typeof options === 'number'
      ? { limit: options }
      : (options || {});

    const {
      service: providedService = null,
      limit = DEFAULT_BATCH_FETCH_LIMIT,
      cursor = null,
      operationalContext = null,
    } = normalizedOptions;

    const context = operationalContext || await this.resolveOperationalContext(Date.now());
    const effectiveCursor = cursor?.lastBusinessDate === context.businessDate ? cursor : null;
    const fetchLeaseReason = `auto-checkin-fetch:${groupId}`;
    let ownsLease = false;

    try {
      console.log(`📥 拉取群组消息: ${groupId} (业务日 ${context.businessDate})`);

      let whatsappService = providedService;
      if (!whatsappService) {
        whatsappService = await ensureConnected(false, { reason: fetchLeaseReason });
        ownsLease = true;
      }

      this.whatsappService = whatsappService;
      if (!whatsappService?.isConnected?.()) {
        console.log('⚠️  WhatsApp未连接，无法拉取消息');
        return { success: false, error: 'WhatsApp未连接', fetched: 0, saved: 0, messages: [] };
      }

      let fetchedMessages = [];
      let cursorHealthy = true;

      try {
        fetchedMessages = await whatsappService.fetchMessages(
          groupId,
          limit,
          effectiveCursor?.lastMessageId || null,
        );
      } catch (fetchError) {
        console.warn('⚠️  增量拉取失败，回退到全量拉取:', fetchError.message);
        cursorHealthy = false;
      }

      const rawMessages = Array.isArray(fetchedMessages) ? fetchedMessages : [];
      if (cursorHealthy && effectiveCursor?.lastMessageId && rawMessages.length === 0) {
        console.warn('⚠️  增量拉取返回 0 条，疑似游标异常，回退到全量拉取');
        cursorHealthy = false;
      }

      if (!cursorHealthy) {
        fetchedMessages = await whatsappService.fetchMessages(groupId, limit, null);
      }

      const windowMessages = (Array.isArray(fetchedMessages) ? fetchedMessages : [])
        .filter(message => isMessageInWindow(message, context))
        .sort(compareMessages);

      let saveResult = { success: true, saved: 0, total: 0 };
      if (windowMessages.length > 0) {
        saveResult = await this.db.saveWhatsAppMessages(windowMessages);
      }

      if (typeof this.db.upsertUserJid === 'function') {
        try {
          for (const msg of windowMessages) {
            if (msg.from?.id) {
              await this.db.upsertUserJid(msg.from.id, {
                displayName: msg.from.name || msg.from.pushName || null,
                lastSeenAt: msg.timestamp || Date.now(),
                lastMessageId: msg.id || null
              });
            }
          }
        } catch (jidError) {
          console.warn('⚠️  保存用户JID失败:', jidError.message);
        }
      }

      const incrementalMessages = windowMessages.filter(message => isMessageAfterCursor(message, effectiveCursor));
      const latestMessage = incrementalMessages[incrementalMessages.length - 1] || null;
      const nextCursor = buildNextCursor({
        previousCursor: effectiveCursor || cursor,
        latestMessage,
        businessDate: context.businessDate,
      });

      if (typeof this.db.updateBatchProcessState === 'function') {
        await this.db.updateBatchProcessState({
          groups: {
            [groupId]: nextCursor,
          },
        });
      }

      if (incrementalMessages.length === 0) {
        console.log('  ℹ️ 当前业务日窗口内没有新增消息');
      } else {
        console.log(`  ✅ 当前业务日窗口内新增 ${incrementalMessages.length} 条消息`);
      }

      return {
        success: true,
        fetched: windowMessages.length,
        saved: saveResult.saved || 0,
        messages: incrementalMessages,
        cursor: nextCursor,
      };
    } catch (error) {
      console.error('❌ 拉取消息失败:', error);
      return { success: false, error: error.message, fetched: 0, saved: 0, messages: [] };
    } finally {
      if (ownsLease) {
        releaseConnection(fetchLeaseReason);
      }
    }
  }

  // 批量拉取所有监控群组的消息
  async fetchAllMonitoredGroups() {
    const fetchAllLeaseReason = 'auto-checkin-fetch-all';

    try {
      const config = await this.db.getAutoCheckinConfig();
      const monitoredGroups = Array.isArray(config.monitoredGroups) ? config.monitoredGroups : [];

      if (monitoredGroups.length === 0) {
        console.log('⚠️  没有配置监控群组');
        return { success: false, error: '没有配置监控群组' };
      }

      console.log(`📥 开始拉取 ${monitoredGroups.length} 个群组的消息...`);
      const operationalContext = await this.resolveOperationalContext(Date.now());
      const batchState = typeof this.db.getBatchProcessState === 'function'
        ? await this.db.getBatchProcessState()
        : { groups: {} };
      const whatsappService = await ensureConnected(false, { reason: fetchAllLeaseReason });
      this.whatsappService = whatsappService;

      const results = [];

      for (const groupId of monitoredGroups) {
        const result = await this.fetchAndSaveMessages(groupId, {
          service: whatsappService,
          limit: DEFAULT_BATCH_FETCH_LIMIT,
          cursor: batchState?.groups?.[groupId] || null,
          operationalContext,
        });
        results.push({ groupId, ...result });

        await sleep(1000);
      }

      const totalSaved = results.reduce((sum, result) => sum + (result.saved || 0), 0);
      console.log(`✅ 批量拉取完成，共新增入库 ${totalSaved} 条消息`);

      return { success: true, results, totalSaved };
    } catch (error) {
      console.error('❌ 批量拉取失败:', error);
      return { success: false, error: error.message };
    } finally {
      releaseConnection(fetchAllLeaseReason);
    }
  }
}

export default AutoCheckinService;
