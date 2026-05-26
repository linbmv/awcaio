// WhatsApp API 路由处理
import express from 'express';

// 使用增强服务（获取消息等高级功能）
import enhancedWhatsAppService from './whatsapp-enhanced.js';

// 统一发送入口
import { sendText } from './_lib/message-sender.js';
import { buildUserLookupMap, normalizeJid, normalizePhoneForMapping } from './_lib/user-mapping.js';
import { ingestWhatsAppCheckinEvent } from '../backend/domain/checkin/event-service.js';
import {
  deriveUserStateFromRecordChange,
  recomputeUserStateFromRecordChange,
  resolveOperationalDayWindow,
} from '../backend/domain/checkin/recompute-service.js';
import {
  buildRootCauseSummary,
  getReadingStateSemantic,
} from '../backend/domain/checkin/reading-state-presentation-service.js';
import {
  buildNoKeywordSuggestions,
  buildRuleSuggestion,
  evaluateCheckinQuality,
} from '../backend/domain/checkin/checkin-quality-service.js';
import {
  publishCheckinLiveSync,
  subscribeCheckinLiveSync,
} from '../backend/domain/checkin/live-sync-service.js';
import {
  buildAutoCheckinDiagnostics,
  listAutoCheckinAuditLogs,
} from '../backend/domain/checkin/auto-checkin-audit-log-service.js';
import { normalizeTimestamp } from '../backend/utils/normalize-timestamp.js';
import {
  extractCheckinEvents,
  parseMessage,
  normalizeCheckinTypos,
  resolveCheckinDate,
  looksLikeCheckinReport,
} from '../backend/checkin-detector.js';

// 导入统一认证中间件
import { requireAdminAuth, requireAssistantAuth, requireAuthBearer } from '../backend/middleware/auth.js';
import { getConnectionStatus } from '../backend/services/whatsapp/connection-enhanced.js';

// 导入输入校验中间件
import { validateBodyCollect, validators as v } from '../backend/middleware/validation.js';

// 导入日志
import logger from '../backend/observability/logger/enhanced.js';
import { registry } from '../backend/service-registry.js';

// 创建路由器
const router = express.Router();

// 简单JID校验（最小化安全）
function isValidJid(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const jid = value.trim();
  return /^[^@\s]+@(s\.whatsapp\.net|c\.us|lid)$/.test(jid);
}

function ignoredSenderKey({ groupId = '', senderJid = '' } = {}) {
  const jid = normalizeJid(senderJid) || String(senderJid || '').trim();
  if (!jid) return '';
  return `${String(groupId || '*').trim() || '*'}|${jid}`;
}

function buildIgnoredSenderSet(entries = []) {
  const keys = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const key = ignoredSenderKey({
      groupId: entry?.groupId || '*',
      senderJid: entry?.senderJid,
    });
    if (key) keys.add(key);
  }
  return keys;
}

function isIgnoredSender({ ignoredSenderSet, groupId, senderJid } = {}) {
  const exactKey = ignoredSenderKey({ groupId, senderJid });
  const globalKey = ignoredSenderKey({ groupId: '*', senderJid });
  return Boolean(ignoredSenderSet?.has(exactKey) || ignoredSenderSet?.has(globalKey));
}

function publishIgnoredSenderChange({ reason, groupId, source }) {
  publishAutoCheckinStreamEvent({
    type: 'pending_queue_updated',
    reason,
    groupId: groupId === '*' ? null : groupId,
    groupIds: groupId === '*' ? [] : [groupId],
    source,
  });
}

function buildGroupMemberEvidence({ groupId, jid, member, markedBy }) {
  return {
    type: 'group-member-manual-mark',
    groupId,
    jid,
    memberName: member?.displayName || member?.notify || member?.pushName || null,
    markedBy,
    markedAt: new Date().toISOString(),
  };
}

async function upsertLinkedContactForDevotionalUser(user, jid, member = {}) {
  if (!user?.id || !jid) {
    return null;
  }

  const normalizedJid = normalizeJid(jid) || jid;
  const normalizedPhone = normalizePhoneForMapping(member.phone || normalizedJid.split('@')[0]);
  const nowIso = new Date().toISOString();
  let contact = await db.findContactByJid(normalizedJid);

  if (!contact) {
    return await db.addContact({
      displayName: member.displayName || user.name || normalizedJid.split('@')[0],
      pushName: member.pushName || '',
      phones: normalizedPhone ? [{ number: normalizedPhone, label: '手机', isPrimary: true }] : [],
      whatsappJids: [{ jid: normalizedJid, source: 'group-member-mark', addedAt: nowIso }],
      tags: [],
      note: '',
      linkedUserIds: [user.id],
      source: 'group-member-mark',
    });
  }

  const linkedUserIds = Array.isArray(contact.linkedUserIds) ? [...contact.linkedUserIds] : [];
  if (!linkedUserIds.includes(user.id)) {
    linkedUserIds.push(user.id);
  }

  const whatsappJids = Array.isArray(contact.whatsappJids) ? [...contact.whatsappJids] : [];
  if (!whatsappJids.some(item => (normalizeJid(item.jid) || item.jid) === normalizedJid)) {
    whatsappJids.push({ jid: normalizedJid, source: 'group-member-mark', addedAt: nowIso });
  }

  const phones = Array.isArray(contact.phones) ? [...contact.phones] : [];
  if (normalizedPhone && !phones.some(item => normalizePhoneForMapping(item.number) === normalizedPhone)) {
    phones.unshift({ number: normalizedPhone, label: '手机', isPrimary: phones.length === 0 });
  }

  return await db.updateContact(contact.id, {
    displayName: contact.displayName || member.displayName || user.name || normalizedJid.split('@')[0],
    pushName: contact.pushName || member.pushName || '',
    phones,
    whatsappJids,
    linkedUserIds,
  });
}

function hasSameReadingState(currentUser = {}, nextState = {}) {
  return Boolean(currentUser?.isRead) === Boolean(nextState?.isRead)
    && Boolean(currentUser?.frozen) === Boolean(nextState?.frozen)
    && Number(currentUser?.unreadDays) === Number(nextState?.unreadDays);
}

function buildRowQuality({
  type,
  parsed = null,
  event = null,
  userId = null,
  locked = false,
  targetNames = [],
}) {
  return evaluateCheckinQuality({
    type,
    parsed,
    userId,
    locked,
    targetNames,
    days: event?.days || parsed?.days || 1,
    needsAdminReview: Boolean(event?.needsAdminReview || parsed?.needsAdminReview),
  });
}

function publishAutoCheckinStreamEvent({
  type = 'checkin_sync',
  reason = 'module_updated',
  groupId = null,
  groupIds = [],
  businessDate = null,
  userId = null,
  source = null,
} = {}) {
  publishCheckinLiveSync({
    type,
    scope: 'devotional_checkin',
    reason,
    groupId,
    groupIds,
    businessDate,
    userId,
    source,
  });
}

function writeStreamFrame(res, eventName, payload) {
  if (!res || res.writableEnded) return;
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// 检查WhatsApp连接状态（增强服务）
router.get('/status', async (req, res) => {
  try {
    const state = getConnectionStatus();
    const statusMessageMap = {
      disconnected: 'WhatsApp服务未连接',
      connecting: 'WhatsApp连接中',
      qr_ready: '二维码已就绪，等待扫码',
      ready_for_send: 'WhatsApp服务可用'
    };

    res.json({
      connected: state.connected,
      phase: state.phase,
      hasQR: state.qrReady,
      isConnecting: state.isConnecting,
      message: statusMessageMap[state.phase] || 'WhatsApp状态未知',
      mode: 'enhanced-service'
    });
  } catch (error) {
    res.status(500).json({
      connected: false,
      phase: 'error',
      error: error.message,
      mode: 'enhanced-service'
    });
  }
});

// 获取二维码（只读，不再隐式触发连接）
router.get('/qr', requireAdminAuth, async (req, res) => {
  try {
    const currentState = getConnectionStatus();
    const qrData = enhancedWhatsAppService.getQRCode();

    if (qrData) {
      res.json({
        hasQR: true,
        phase: 'qr_ready',
        connected: false,
        qrCode: qrData,
        message: '二维码已生成，请使用 WhatsApp 扫描'
      });
    } else if (currentState.connected) {
      res.json({
        hasQR: false,
        phase: 'ready_for_send',
        connected: true,
        message: '已连接，无需扫码'
      });
    } else {
      res.json({
        hasQR: false,
        phase: currentState.phase,
        connected: false,
        message: currentState.phase === 'connecting' ? '连接中，等待二维码生成...' : '等待二维码生成中...'
      });
    }
  } catch (error) {
    logger.error('[QR API] 获取二维码失败:', { error: error.message });
    res.status(500).json({
      hasQR: false,
      error: error.message
    });
  }
});

// 调试端点：直接查看 QR 码原始数据
router.get('/qr/debug', requireAdminAuth, async (req, res) => {
  try {
    const qrData = enhancedWhatsAppService.getQRCode();
    const state = getConnectionStatus();

    res.json({
      hasQR: !!qrData,
      qrLength: qrData ? qrData.length : 0,
      qrPreview: qrData ? qrData.substring(0, 100) + '...' : null,
      phase: state.phase,
      connected: state.connected,
      isConnecting: state.isConnecting,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 重置连接（清除认证并重新生成二维码）
router.post('/reset', requireAdminAuth, async (req, res) => {
  try {
    const result = await enhancedWhatsAppService.resetConnection();

    if (result.success) {
      res.json({
        success: true,
        message: result.message
      });
    } else {
      res.status(500).json({
        success: false,
        error: result.error
      });
    }
  } catch (error) {
    logger.error('重置连接失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 获取群组列表（支持离线模式）
router.get('/groups', requireAdminAuth, async (req, res) => {
  try {
    // 在线模式：获取实时群组
    if (enhancedWhatsAppService.isConnected()) {
      const groups = await enhancedWhatsAppService.getAllGroups();
      return res.json({ groups, source: 'live' });
    }

    // 离线模式：从本地缓存读取
    try {
      const fs = await import('fs/promises');
      const path = await import('path');
      const cacheFile = path.join(process.cwd(), 'data', 'whatsapp-contacts.json');
      const cacheData = await fs.readFile(cacheFile, 'utf-8');
      const cache = JSON.parse(cacheData);

      res.json({
        groups: cache.groups || [],
        source: 'cache',
        lastUpdate: cache.lastUpdate
      });
    } catch (cacheError) {
      logger.error('读取缓存失败:', { error: cacheError.message });
      res.status(503).json({
        error: 'WhatsApp服务未连接且无可用缓存',
        details: cacheError.message
      });
    }
  } catch (error) {
    logger.error('获取群组列表失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});


router.get('/groups/:groupId/members', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;
    const forceSync = String(req.query?.force || '').toLowerCase() === 'true';
    let snapshot = null;

    if (enhancedWhatsAppService.isConnected()) {
      snapshot = forceSync
        ? await enhancedWhatsAppService.syncGroupMembers(groupId)
        : await enhancedWhatsAppService.getGroupMembers(groupId, { allowCache: true });
    } else {
      snapshot = await db.getGroupMemberSnapshot(groupId);
    }

    if (!snapshot) {
      return res.status(404).json({ error: '未找到群成员快照' });
    }

    res.json({
      success: true,
      source: enhancedWhatsAppService.isConnected() ? (forceSync ? 'live-sync' : 'live-or-cache') : 'cache',
      snapshot,
    });
  } catch (error) {
    logger.error('获取群成员快照失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/groups/:groupId/sync-members', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    const snapshot = await enhancedWhatsAppService.syncGroupMembers(groupId);
    res.json({
      success: true,
      message: '群成员同步成功',
      snapshot,
    });
  } catch (error) {
    logger.error('同步群成员失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/groups/:groupId/members/:jid/mark-devotional', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;
    const jid = decodeURIComponent(req.params.jid || '').trim();
    const { userId, displayName = '' } = req.body || {};

    if (!groupId || !jid) {
      return res.status(400).json({ success: false, error: '缺少 groupId 或 jid 参数' });
    }

    if (!isValidJid(jid)) {
      return res.status(400).json({ success: false, error: '无效的 WhatsApp JID 格式' });
    }

    const snapshot = enhancedWhatsAppService.isConnected()
      ? await enhancedWhatsAppService.getGroupMembers(groupId, { allowCache: true })
      : await db.getGroupMemberSnapshot(groupId);

    if (!snapshot) {
      return res.status(404).json({ success: false, error: '未找到群成员快照' });
    }

    const normalizedJid = normalizeJid(jid) || jid;
    const member = (snapshot.members || []).find(item => (normalizeJid(item?.jid) || item?.jid) === normalizedJid);
    if (!member) {
      return res.status(404).json({ success: false, error: '群成员不存在于当前快照中' });
    }

    const markedBy = req.admin?.sub || req.admin?.username || req.admin?.name || req.admin?.role || 'admin';
    const evidence = buildGroupMemberEvidence({ groupId, jid: normalizedJid, member, markedBy });

    let user = null;
    if (userId) {
      user = await db.markUserAsDevotional(userId, {
        source: 'manual',
        markedBy,
        evidence,
        whatsappContactId: normalizedJid,
        whatsappPhone: member.phone,
        primaryGroupId: groupId,
      });
      if (!user) {
        return res.status(404).json({ success: false, error: '目标读经用户不存在' });
      }
    } else {
      user = await db.createOrPromoteDevotionalUser({
        jid: normalizedJid,
        name: String(displayName || member.displayName || member.notify || member.pushName || '').trim() || normalizedJid.split('@')[0],
        phone: member.phone,
        primaryGroupId: groupId,
        source: 'manual',
        evidence,
        markedBy,
      });
    }

    await upsertLinkedContactForDevotionalUser(user, normalizedJid, member);

    if (enhancedWhatsAppService.isConnected()) {
      enhancedWhatsAppService.linkReadingUser?.(user.id, normalizedJid);
    }

    return res.json({
      success: true,
      message: userId ? '已将群成员标记到现有读经用户' : '已将群成员标记为读经用户',
      snapshot: {
        groupId: snapshot.groupId,
        groupName: snapshot.groupName,
        syncedAt: snapshot.syncedAt,
      },
      member,
      user,
    });
  } catch (error) {
    logger.error('手工标记读经用户失败:', { error: error.message });
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 切换群组监控（管理员限定）
router.post('/groups/:groupId/monitor', requireAdminAuth, (req, res) => {
  try {
    const { groupId } = req.params;
    const { action } = req.body;

    res.json({
      success: true,
      message: `${action === 'start' ? '开始' : '停止'}监控群组 ${groupId}`
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 发送群组统计（管理员限定）
router.post('/groups/:groupId/statistic', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    await enhancedWhatsAppService.generateAndSendStatistic(groupId, null);

    res.json({
      success: true,
      message: '统计消息已发送'
    });
  } catch (error) {
    logger.error('发送统计失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// 获取统计数据（助手可读）
router.get('/statistics', requireAssistantAuth, async (req, res) => {
  try {
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    const report = await enhancedWhatsAppService.getStatisticsReport();

    // 处理@用户排行榜
    const mentionRankings = Object.entries(report.mentionStats)
      .map(([key, stats]) => {
        const [, username] = key.split('_');
        return {
          key,
          name: username,
          count: stats.count,
          percentage: (stats.count / Math.max(report.totalMessages, 1)) * 100
        };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    // 生成活动数据（模拟）
    const activityData = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      activityData.push({
        date: date.toISOString(),
        count: Math.floor(Math.random() * 50) + 10,
        percentage: Math.floor(Math.random() * 100)
      });
    }

    res.json({
      ...report,
      mentionRankings,
      activityData,
      mentionMessages: Object.values(report.mentionStats).reduce((sum, stats) => sum + stats.count, 0)
    });
  } catch (error) {
    logger.error('获取统计数据失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// 发送自定义消息（统一走增强服务封装）
router.post('/send', requireAdminAuth, validateBodyCollect({
  to: [v.required, v.jid],
  message: [v.required, v.string]
}), async (req, res) => {
  try {
    const { to, message } = req.body;

    logger.info('API收到发送请求:', { to, messageLength: message.length });

    const result = await sendText(to, message);

    res.json({
      success: true,
      message: '消息发送成功（增强统一通道）',
      result,
      mode: 'enhanced-unified'
    });
  } catch (error) {
    const status = error?.code === 'WHATSAPP_NOT_READY_FOR_SEND' ? 503 : 500;
    logger.error('发送消息失败:', { error: error.message, phase: error?.phase, status });
    res.status(status).json({
      error: error.message,
      phase: error?.phase,
      mode: 'enhanced-unified'
    });
  }
});

// 获取联系人列表（支持离线模式）
router.get('/contacts', requireAdminAuth, async (req, res) => {
  try {
    // 在线模式：获取实时联系人和群组
    if (enhancedWhatsAppService.isConnected()) {
      const contacts = await enhancedWhatsAppService.getContacts();
      const groups = await enhancedWhatsAppService.getAllGroups();
      return res.json({ contacts, groups, source: 'live' });
    }

    // 离线模式：从本地缓存读取
    try {
      const fs = await import('fs/promises');
      const path = await import('path');
      const cacheFile = path.join(process.cwd(), 'data', 'whatsapp-contacts.json');
      const cacheData = await fs.readFile(cacheFile, 'utf-8');
      const cache = JSON.parse(cacheData);

      res.json({
        contacts: cache.contacts || [],
        groups: cache.groups || [],
        source: 'cache',
        lastUpdate: cache.lastUpdate
      });
    } catch (cacheError) {
      logger.error('读取缓存失败:', { error: cacheError.message });
      res.status(503).json({
        error: 'WhatsApp服务未连接且无可用缓存',
        details: cacheError.message
      });
    }
  } catch (error) {
    logger.error('获取联系人失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// 获取聊天记录
router.get('/messages/:jid', requireAssistantAuth, async (req, res) => {
  try {
    const { jid } = req.params;
    const { limit = 50, since } = req.query;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    console.log(`📨 API请求获取聊天记录: ${jid}, 限制: ${limit}, 起始ID: ${since || '最新'}`);

    const messages = await enhancedWhatsAppService.fetchMessages(jid, parseInt(limit), since || null);

    res.json({
      success: true,
      jid: jid,
      messageCount: messages.length,
      messages: messages
    });
  } catch (error) {
    logger.error('获取聊天记录失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 增量获取新消息
router.get('/messages/new/:jid', requireAssistantAuth, async (req, res) => {
  try {
    const { jid } = req.params;
    const { limit = 50 } = req.query;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    console.log(`📨 API请求增量获取新消息: ${jid}, 限制: ${limit}`);

    const messages = await enhancedWhatsAppService.fetchNewMessages(jid, parseInt(limit));

    res.json({
      success: true,
      jid: jid,
      messageCount: messages.length,
      messages: messages,
      mode: 'incremental'
    });
  } catch (error) {
    logger.error('增量获取新消息失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 获取所有群组的新消息
router.get('/groups/messages/new', requireAssistantAuth, async (req, res) => {
  try {
    const { limit = 50 } = req.query;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    console.log(`📨 API请求获取所有群组的新消息, 限制: ${limit}`);

    const results = await enhancedWhatsAppService.fetchAllGroupsNewMessages(parseInt(limit));

    const totalMessages = Object.values(results).reduce((sum, group) => sum + group.messageCount, 0);

    res.json({
      success: true,
      groupCount: Object.keys(results).length,
      totalMessages: totalMessages,
      groups: results,
      mode: 'incremental-all'
    });
  } catch (error) {
    logger.error('获取所有群组新消息失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 获取最后已读消息ID
router.get('/messages/last-read/:jid', requireAssistantAuth, async (req, res) => {
  try {
    const { jid } = req.params;

    const lastReadId = await enhancedWhatsAppService.getLastReadMessageId(jid);

    res.json({
      success: true,
      jid: jid,
      lastReadMessageId: lastReadId
    });
  } catch (error) {
    logger.error('获取最后已读消息ID失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 获取消息历史记录
router.get('/message-history', requireAssistantAuth, async (req, res) => {
  try {
    const { limit = 100, groupId } = req.query;

    // 优先从持久化文件读取
    let history = [];
    try {
      const fs = await import('fs/promises');
      const path = await import('path');
      const messagesFile = path.join(process.cwd(), 'data', 'whatsapp-messages.json');
      const data = await fs.readFile(messagesFile, 'utf-8');
      const parsed = JSON.parse(data);
      // 文件直接存储为数组，不是 {messages: [...]}
      if (Array.isArray(parsed)) {
        history = parsed;
      } else if (parsed.messages && Array.isArray(parsed.messages)) {
        history = parsed.messages;
      } else {
        history = [];
      }
    } catch {
      // 文件不存在时回退到内存
      const memoryHistory = enhancedWhatsAppService.messageHistory || [];
      history = Array.isArray(memoryHistory) ? memoryHistory : [];
    }
    let filtered = history;

    // 如果指定了群组ID，只返回该群组的消息
    if (groupId) {
      filtered = history.filter(msg => msg.chatId === groupId);
    }

    // 返回最新的N条消息
    const messages = filtered.slice(-parseInt(limit)).reverse();

    res.json({
      success: true,
      total: filtered.length,
      messages: messages
    });
  } catch (error) {
    logger.error('获取消息历史失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 导入数据库模块
const isVercel = process.env.VERCEL_ENV || process.env.VERCEL || process.env.EDGE_CONFIG; // Vercel环境变量
let db;
if (isVercel) {
  // Vercel环境使用Edge Config
  const dbModule = await import('../backend/db.js');
  db = dbModule.db;
} else {
  // 本地开发环境使用本地数据库
  const localDbModule = await import('../backend/local-db.js');
  db = localDbModule.db;
}

// 关联读经用户和WhatsApp联系人（管理员限定）
router.post('/link-contact', requireAdminAuth, async (req, res) => {
  try {
    const { readingUserId, whatsappId } = req.body;

    if (!readingUserId || !whatsappId) {
      return res.status(400).json({ error: '缺少readingUserId或whatsappId参数' });
    }

    // 校验JID格式（最小化防护）
    if (!isValidJid(whatsappId)) {
      return res.status(400).json({ error: '无效的WhatsApp JID格式' });
    }

    // 自动提取手机号（解决 @lid 与 @s.whatsapp.net 格式不兼容问题）
    let whatsappPhone = null;
    if (whatsappId.includes('@s.whatsapp.net')) {
      whatsappPhone = normalizePhoneForMapping(whatsappId.split('@')[0]);
    } else if (whatsappId.includes('@lid') && enhancedWhatsAppService.isConnected()) {
      // @lid 格式：尝试从联系人列表获取手机号
      try {
        const contacts = await enhancedWhatsAppService.getContacts?.() || [];
        if (Array.isArray(contacts)) {
          const contact = contacts.find(c => c.jid === whatsappId || c.id === whatsappId);
          if (contact?.number || contact?.waid) {
            whatsappPhone = normalizePhoneForMapping(contact.number || contact.waid);
          }
        }
      } catch (e) {
        logger.warn('获取联系人失败，跳过手机号提取:', e.message);
      }
    }

    // 始终保存到数据库（离线也可以关联）
    const updateData = { whatsapp_contact_id: whatsappId };
    if (whatsappPhone) {
      updateData.whatsapp_phone = whatsappPhone;
    }
    const updatedUser = await db.updateUser(readingUserId, updateData);

    if (!updatedUser) {
      return res.status(404).json({ error: '用户不存在' });
    }

    // 如果在线，同时更新内存映射
    if (enhancedWhatsAppService.isConnected()) {
      enhancedWhatsAppService.linkReadingUser(readingUserId, whatsappId);
    }

    // 联系人通讯录双写：查找或创建联系人，更新 linkedUserIds
    try {
      let contact = await db.findContactByJid(whatsappId);
      if (!contact) {
        const phone = whatsappId.includes('@s.whatsapp.net') ? whatsappId.split('@')[0] : null;
        contact = await db.addContact({
          displayName: updatedUser.name || whatsappId.split('@')[0],
          pushName: '',
          phones: phone ? [{ number: phone, label: '手机', isPrimary: true }] : [],
          whatsappJids: [{ jid: whatsappId, source: 'link', addedAt: new Date().toISOString() }],
          tags: [],
          note: '',
          linkedUserIds: [readingUserId],
          source: 'link',
        });
      } else {
        const linkedUserIds = contact.linkedUserIds || [];
        if (!linkedUserIds.includes(readingUserId)) {
          linkedUserIds.push(readingUserId);
          await db.updateContact(contact.id, { linkedUserIds });
        }
      }
    } catch (e) {
      logger.warn('联系人通讯录双写失败（不影响关联）:', e.message);
    }

    res.json({
      success: true,
      message: `读经用户 ${readingUserId} 已成功关联到 WhatsApp ${whatsappId}`,
      user: updatedUser,
      mode: enhancedWhatsAppService.isConnected() ? 'online' : 'offline'
    });
  } catch (error) {
    logger.error('关联联系人失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 取消关联读经用户和WhatsApp联系人（支持离线模式）
router.delete('/link-contact', requireAdminAuth, async (req, res) => {
  try {
    const { readingUserId } = req.body;

    if (!readingUserId) {
      return res.status(400).json({ error: '缺少readingUserId参数' });
    }

    // 始终从数据库中清除关联信息（离线也可以取消关联）
    const updatedUser = await db.updateUser(readingUserId, { whatsapp_contact_id: null, whatsapp_phone: null });

    if (!updatedUser) {
      return res.status(404).json({ error: '用户不存在' });
    }

    // 如果在线，同时更新内存映射
    if (enhancedWhatsAppService.isConnected()) {
      enhancedWhatsAppService.unlinkReadingUser(readingUserId);
    }

    // 联系人通讯录双写：从联系人的 linkedUserIds 中移除该用户
    try {
      const data = await db.readContacts();
      for (const contact of (data.contacts || [])) {
        const linked = contact.linkedUserIds || [];
        if (linked.includes(readingUserId)) {
          await db.updateContact(contact.id, {
            linkedUserIds: linked.filter(id => id !== readingUserId)
          });
        }
      }
    } catch (e) {
      logger.warn('联系人通讯录双写（取消关联）失败:', e.message);
    }

    res.json({
      success: true,
      message: `读经用户 ${readingUserId} 的WhatsApp关联已取消`,
      user: updatedUser,
      mode: enhancedWhatsAppService.isConnected() ? 'online' : 'offline'
    });
  } catch (error) {
    logger.error('取消关联联系人失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// ===== 自动打卡功能 =====

router.get('/auto-checkin/stream', requireAuthBearer, async (req, res) => {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  req.socket?.setTimeout?.(0);

  writeStreamFrame(res, 'checkin-sync', {
    type: 'connected',
    scope: 'devotional_checkin',
    reason: 'stream_connected',
    role: req.admin?.role || null,
    timestamp: Date.now(),
  });

  const unsubscribe = subscribeCheckinLiveSync((event) => {
    writeStreamFrame(res, 'checkin-sync', event);
  });

  const heartbeatTimer = setInterval(() => {
    if (res.writableEnded) return;
    res.write(': keepalive\n\n');
  }, 15000);

  const cleanup = () => {
    clearInterval(heartbeatTimer);
    unsubscribe();
  };

  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on('close', cleanup);
});

// 获取自动打卡配置
router.get('/auto-checkin/config', requireAssistantAuth, async (req, res) => {
  try {
    const config = await db.getAutoCheckinConfig();
    res.json({ success: true, config });
  } catch (error) {
    logger.error('获取自动打卡配置失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 更新自动打卡配置
router.post('/auto-checkin/config', requireAdminAuth, validateBodyCollect({
  enabled: [v.optional(v.boolean)],
  groupId: [v.optional(v.string)],
  monitoredGroups: [v.optional(v.array)],
  checkTime: [v.optional(v.timeHHMM)],
  scheduleTime: [v.optional(v.timeHHMM)],
  keywords: [v.optional(v.array)],
  normalizationRules: [v.optional(v.array)],
  adminReviewKeywords: [v.optional(v.array)],
  adminReviewMinDays: [v.optional(v.number)]
}), async (req, res) => {
  try {
    const existing = await db.getAutoCheckinConfig();
    const input = req.body || {};

    const monitoredGroups = Array.isArray(input.monitoredGroups) && input.monitoredGroups.length
      ? input.monitoredGroups.filter(Boolean)
      : (typeof input.groupId === 'string' && input.groupId.trim())
        ? [input.groupId.trim()]
        : (existing?.monitoredGroups || []);

    const scheduleTime = (typeof input.scheduleTime === 'string' && input.scheduleTime.trim())
      ? input.scheduleTime.trim()
      : (typeof input.checkTime === 'string' && input.checkTime.trim())
        ? input.checkTime.trim()
        : (existing?.scheduleTime || '23:00');

    const normalizedRules = Array.isArray(input.normalizationRules)
      ? input.normalizationRules
        .map(rule => {
          if (!rule || typeof rule !== 'object') return null;
          const from = String(rule.from || '').trim();
          const to = String(rule.to || '').trim();
          const enabled = rule.enabled !== false;
          if (!from || !to) return null;
          return { from, to, enabled };
        })
        .filter(Boolean)
      : (existing?.normalizationRules || []);

    const normalized = {
      ...(existing || {}),
      enabled: typeof input.enabled === 'boolean' ? input.enabled : Boolean(existing?.enabled),
      monitoredGroups,
      scheduleTime,
      keywords: Array.isArray(input.keywords) ? input.keywords.filter(Boolean) : (existing?.keywords || []),
      normalizationRules: normalizedRules,
      adminReviewKeywords: Array.isArray(input.adminReviewKeywords) ? input.adminReviewKeywords.filter(Boolean) : (existing?.adminReviewKeywords || []),
      adminReviewMinDays: Number.isFinite(input.adminReviewMinDays) ? input.adminReviewMinDays : existing?.adminReviewMinDays,
      groupColors: (input.groupColors && typeof input.groupColors === 'object' && !Array.isArray(input.groupColors))
        ? input.groupColors
        : (existing?.groupColors || {})
    };

    await db.saveAutoCheckinConfig(normalized);

    try {
      const service = registry.get('autoCheckinService');
      if (service) {
        if (normalized.enabled) await service.start();
        else service.stop?.();
      }
    } catch (reloadError) {
      logger.warn('自动打卡服务重载失败(可忽略):', { error: reloadError?.message || String(reloadError) });
    }

    res.json({ success: true, message: '配置已保存', config: normalized });
  } catch (error) {
    logger.error('保存自动打卡配置失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 批量补扫/手动刷新已删除：自动打卡只处理实时群消息事件。
router.post('/auto-checkin/refresh-group', requireAdminAuth, async (req, res) => {
  const { groupId, limit } = req.body || {};

  if (!groupId) {
    return res.status(400).json({ success: false, error: '缺少groupId参数' });
  }

  return res.status(410).json({
    success: false,
    disabled: true,
    reason: 'batch_backfill_removed',
    groupId,
    limit: Math.min(parseInt(limit || 500, 10) || 500, 500),
    message: '批量补扫/手动刷新已删除；自动打卡只处理实时群消息事件',
  });
});

// 手动触发拉取消息
router.post('/auto-checkin/fetch-messages', requireAdminAuth, async (req, res) => {
  try {
    const { groupId, mode = 'new', limit } = req.body;

    if (!groupId) {
      return res.status(400).json({ error: '缺少groupId参数' });
    }

    // 检查连接状态
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ success: false, error: 'WhatsApp服务未连接' });
    }

    // 拉取消息：支持增量模式（默认new），提升实时性与性能
    let messages = [];
    const pageSize = Math.min(parseInt(limit || 200, 10) || 200, 500);
    if (mode === 'new') {
      messages = await enhancedWhatsAppService.fetchNewMessages(groupId, pageSize);
    } else {
      messages = await enhancedWhatsAppService.fetchMessages(groupId, pageSize);
    }

    if (!messages || messages.length === 0) {
      return res.json({ success: true, saved: 0, message: '没有新消息' });
    }

    // 保存到数据库
    const result = await db.saveWhatsAppMessages(messages);

    res.json({
      success: true,
      saved: result.saved,
      total: result.total,
      message: `成功保存 ${result.saved} 条消息`,
      mode: mode
    });
  } catch (error) {
    logger.error('拉取消息失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 手动触发打卡检测（支持按 groupId 执行，不传则扫描全部监控群组）
router.post('/auto-checkin/detect', requireAdminAuth, async (req, res) => {
  try {
    const config = await db.getAutoCheckinConfig();
    const { date, groupId, groupIds } = req.body;
    const targetDate = date || new Date().toISOString().split('T')[0];

    // 确定要检测的群组列表：优先使用请求指定的，否则回退全部监控群组
    let targetGroups
    if (groupId) {
      targetGroups = [groupId]
    } else if (Array.isArray(groupIds) && groupIds.length > 0) {
      targetGroups = groupIds
    } else {
      targetGroups = config.monitoredGroups || []
    }

    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const checkinDetector = await import('../backend/checkin-detector.js');

    let totalDetected = 0;
    let totalSkipped = 0;

    for (const gid of targetGroups) {
      const messages = await db.getWhatsAppMessages({
        chatId: gid,
        fromDate: `${targetDate}T00:00:00.000Z`,
        toDate: `${targetDate}T23:59:59.999Z`
      });

      for (const message of messages) {
        const messageObj = {
          id: message?.id,
          chatId: message?.chatId || gid,
          from: { id: message?.from?.id, name: message?.from?.name },
          message: message?.message,
          timestamp: message?.timestamp
        };

        const result = await checkinDetector.detectAndSave(messageObj, config, db, userMap, {
          onAutoPromote: async (user) => {
            if (!user?.id || typeof enhancedWhatsAppService?.linkReadingUser !== 'function') {
              return;
            }
            await enhancedWhatsAppService.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null);
          }
        });
        if (result?.success) {
          totalDetected += result.saved || 0;
          totalSkipped += result.skipped || 0;
        }
      }
    }

    if (totalDetected > 0 || totalSkipped > 0) {
      publishAutoCheckinStreamEvent({
        type: 'checkin_detect_completed',
        reason: 'manual_detect',
        groupIds: targetGroups,
        businessDate: targetDate,
        source: 'auto-checkin/detect',
      });
    }

    res.json({
      success: true,
      groups: targetGroups,
      detected: totalDetected,
      skipped: totalSkipped,
      message: `检测到 ${totalDetected} 条打卡记录，跳过 ${totalSkipped} 条重复记录`
    });
  } catch (error) {
    logger.error('打卡检测失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/ignored-senders', requireAdminAuth, validateBodyCollect({
  senderJid: [v.required, v.string],
  groupId: [v.optional(v.string)],
  displayName: [v.optional(v.string)],
  reason: [v.optional(v.string)],
}), async (req, res) => {
  try {
    const senderJid = normalizeJid(req.body?.senderJid) || String(req.body?.senderJid || '').trim();
    const groupId = String(req.body?.groupId || '').trim() || '*';
    if (!isValidJid(senderJid)) {
      return res.status(400).json({ success: false, error: '无效的 WhatsApp JID 格式' });
    }

    const existing = await db.getAutoCheckinConfig();
    const ignoredSenders = Array.isArray(existing?.ignoredSenders) ? existing.ignoredSenders : [];
    const nextKey = ignoredSenderKey({ groupId, senderJid });
    const exists = ignoredSenders.some(item => ignoredSenderKey(item) === nextKey);
    const nextIgnoredSenders = exists ? ignoredSenders : [
      ...ignoredSenders,
      {
        senderJid,
        groupId,
        displayName: String(req.body?.displayName || '').trim() || null,
        reason: String(req.body?.reason || '').trim() || 'identity_panel_ignore',
        ignoredAt: new Date().toISOString(),
        ignoredBy: req.admin?.role || 'admin',
      },
    ];

    await db.saveAutoCheckinConfig({ ...(existing || {}), ignoredSenders: nextIgnoredSenders });
    publishIgnoredSenderChange({
      reason: 'identity_sender_ignored',
      groupId,
      source: 'auto-checkin/ignored-senders',
    });

    res.json({ success: true, ignoredSenders: nextIgnoredSenders });
  } catch (error) {
    logger.error('忽略发送者失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/auto-checkin/ignored-senders', requireAdminAuth, validateBodyCollect({
  senderJid: [v.required, v.string],
  groupId: [v.optional(v.string)],
}), async (req, res) => {
  try {
    const senderJid = normalizeJid(req.body?.senderJid) || String(req.body?.senderJid || '').trim();
    const groupId = String(req.body?.groupId || '').trim() || '*';
    if (!isValidJid(senderJid)) {
      return res.status(400).json({ success: false, error: '无效的 WhatsApp JID 格式' });
    }

    const existing = await db.getAutoCheckinConfig();
    const ignoredSenders = Array.isArray(existing?.ignoredSenders) ? existing.ignoredSenders : [];
    const removedKey = ignoredSenderKey({ groupId, senderJid });
    const nextIgnoredSenders = ignoredSenders.filter(item => ignoredSenderKey(item) !== removedKey);

    await db.saveAutoCheckinConfig({ ...(existing || {}), ignoredSenders: nextIgnoredSenders });
    publishIgnoredSenderChange({
      reason: 'identity_sender_unignored',
      groupId,
      source: 'auto-checkin/ignored-senders/delete',
    });

    res.json({ success: true, ignoredSenders: nextIgnoredSenders });
  } catch (error) {
    logger.error('取消忽略发送者失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 多群总览聚合接口
router.get('/auto-checkin/overview', requireAssistantAuth, async (req, res) => {
  try {
    const {
      groupIds: groupIdsParam,
      days = 7,
      mode = 'exceptions',
      businessDate: businessDateParam,
      maxItems = '200',
    } = req.query;
    if (!groupIdsParam) {
      return res.status(400).json({ success: false, error: '缺少 groupIds 参数' });
    }

    const groupIds = groupIdsParam.split(',').map(s => s.trim()).filter(Boolean);
    const maxLedgerItems = Math.max(50, Math.min(parseInt(maxItems, 10) || 200, 2000));

    // 业务日范围：默认取当前业务日（按 resetHour），用于全量审核/异常台账。
    const operationalConfig = await db.getConfig?.() || { resetHour: 4, timezone: 'Asia/Shanghai' };
    const referenceTime = businessDateParam
      ? normalizeTimestamp(`${String(businessDateParam).trim()}T12:00:00+08:00`)
      : Date.now();
    const operationalContext = resolveOperationalDayWindow(referenceTime, operationalConfig);
    const businessDate = operationalContext.businessDate;
    const windowStart = operationalContext.windowStart;
    const windowEnd = operationalContext.windowEnd;

    // 为兼容现有 overview 卡片统计，仍保留 fromDate/toDate 的“最近N天”统计口径。
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - Number(days));
    const fromDate = startDate.toISOString().split('T')[0];
    const toDate = endDate.toISOString().split('T')[0];

    const isFullMode = String(mode || '').toLowerCase() === 'all';
    const shouldIncludeNoKeywordInbox = !isFullMode;
    const shouldIncludeEventLedger = true;
    const shouldIncludeOnlyExceptions = !isFullMode;

    const config = await db.getAutoCheckinConfig();
    const ignoredSenderSet = buildIgnoredSenderSet(config?.ignoredSenders);
    const ledger = [];
    const pushLedger = (row) => {
      if (!row || !row.id) return;
      ledger.push(row);
    };
    const trimLedger = () => {
      if (ledger.length <= maxLedgerItems) return;
      ledger.splice(maxLedgerItems);
    };
    const normalizeStr = (value) => String(value || '').trim();
    const buildBaseLedgerRow = ({
      groupId,
      groupName,
      messageId,
      senderId,
      senderName,
      timestamp,
      rawText,
      normalizedText,
      parsed,
      event,
    }) => {
      const ts = normalizeTimestamp(timestamp) ?? Date.now();
      const date = event?.date || parsed?.date || resolveCheckinDate(ts, operationalConfig);
      return {
        id: `ledger-${groupId}-${messageId}-${event?.parsedUserName || ''}-${date}-${event?.line || rawText || ''}`.slice(0, 512),
        groupId,
        groupName,
        messageId,
        senderId,
        senderName,
        timestamp: ts,
        businessDate: businessDate,
        parsedDate: date,
        days: event?.days || parsed?.days || 1,
        rawText: rawText || '',
        normalizedText: normalizedText || '',
        parsedUserName: event?.parsedUserName || parsed?.userName || null,
        mode: event?.mode || (parsed?.isProxy ? 'proxy' : 'self'),
        needsAdminReview: Boolean(event?.needsAdminReview || parsed?.needsAdminReview),
      };
    };

    // 读经用户映射

    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const allCheckins = await db.getCheckinRecords({ fromDate, toDate });
    const checkinIndex = new Map();
    allCheckins.forEach(c => checkinIndex.set(`${c.userId}_${c.date}`, c));
    // 已处理的 senderJid+date 集合（用于排除已关联的 unlinked_sender）
    const processedSenderIndex = new Set();
    allCheckins.forEach(c => {
      if (c.whatsappId && c.date) processedSenderIndex.add(`${normalizeJid(c.whatsappId)}_${c.date}`);
    });

    // 构建群组名称映射表（优先在线，降级缓存）
    const groupNameMap = new Map();
    try {
      let cachedGroups = [];
      if (enhancedWhatsAppService.isConnected()) {
        cachedGroups = await enhancedWhatsAppService.getAllGroups();
      } else {
        const fsModule = await import('fs/promises');
        const pathModule = await import('path');
        const cacheFile = pathModule.join(process.cwd(), 'data', 'whatsapp-contacts.json');
        const raw = await fsModule.readFile(cacheFile, 'utf-8');
        cachedGroups = JSON.parse(raw).groups || [];
      }
      for (const g of cachedGroups) {
        if (g.id && g.name) groupNameMap.set(g.id, g.name);
      }
    } catch { /* 获取群组名称失败时降级为空映射 */ }

    const groups = [];
    const pendingQueue = [];
    const noKeywordInbox = shouldIncludeNoKeywordInbox
      ? await db.listNoKeywordInbox({
        fromDate,
        toDate,
        status: 'pending',
        limit: 1000
      })
      : [];
    const noKeywordByGroup = new Map();
    for (const item of noKeywordInbox) {
      const key = item.groupId || '';
      const list = noKeywordByGroup.get(key) || [];
      list.push(item);
      noKeywordByGroup.set(key, list);
    }

    for (const list of noKeywordByGroup.values()) {
      list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }

    const maxNoKeywordPerGroup = 60;
    const userRecordsCache = new Map();
    const userStateEventsCache = new Map();

    const getUserRecords = async (userId) => {
      const key = String(userId || '');
      if (!key) return [];
      if (!userRecordsCache.has(key)) {
        userRecordsCache.set(key, await db.getCheckinRecords({ userId: key }));
      }
      return userRecordsCache.get(key) || [];
    };

    const getUserStateEvents = async (userId) => {
      const key = String(userId || '');
      if (!key || typeof db.listReadingStateEvents !== 'function') return [];
      if (!userStateEventsCache.has(key)) {
        userStateEventsCache.set(key, await db.listReadingStateEvents({ userId: key, final: true }));
      }
      return userStateEventsCache.get(key) || [];
    };

    for (const gid of groupIds) {
      const gName = groupNameMap.get(gid) || '';
      const noKeywordList = (noKeywordByGroup.get(gid) || []).slice(0, maxNoKeywordPerGroup);
      let noKeywordCount = 0;
      for (const item of noKeywordList) {
        if (isIgnoredSender({ ignoredSenderSet, groupId: gid, senderJid: item?.senderId })) {
          continue;
        }
        const quality = buildRowQuality({ type: 'no_keyword' });
        const ledgerRow = {
          ...item,
          id: item.id,
          type: 'no_keyword',
          issueType: 'no_keyword',
          status: 'pending',
          groupName: item.groupName || gName,
          summary: item.summary || `未命中关键词：${item.rawText}`,
          suggestedAction: 'add_normalization',
          reviewState: 'exception',
          quality,
          ruleSuggestion: buildRuleSuggestion(item),
        };
        noKeywordCount++;
        pendingQueue.push(ledgerRow);
        pushLedger(ledgerRow);
      }

      const messages = await db.getWhatsAppMessages({ chatId: gid, fromTimestamp: windowStart, toTimestamp: windowEnd });
      const records = await db.getCheckinRecords({ chatId: gid, fromDate, toDate });
      const userById = new Map(users.map(user => [String(user.id), user]));
      const autoRecords = records.filter(r =>
        r.source?.startsWith('whatsapp-auto') || r.autoDetected === true || r.source === 'matched'
      );
      const recordsByMessageId = new Map();
      for (const record of records) {
        const key = normalizeStr(record?.messageId);
        if (!key) continue;
        const list = recordsByMessageId.get(key) || [];
        list.push(record);
        recordsByMessageId.set(key, list);
      }

      let pendingCount = noKeywordCount;
      for (const msg of messages) {
        const senderId = normalizeJid(msg.from?.id) || msg.from?.id || null;
        const senderName = msg.from?.name || '';
        const messageText = normalizeStr(msg.message);
        if (!messageText) {
          continue;
        }

        const messageObj = {
          id: msg.id,
          chatId: msg.chatId || gid,
          from: { id: msg.from?.id, name: msg.from?.name },
          message: msg.message,
          timestamp: msg.timestamp
        };

        const lines = messageText.split('\n').map(line => normalizeStr(line)).filter(Boolean).slice(0, 20);
        const candidateLines = lines.filter(line => looksLikeCheckinReport(normalizeCheckinTypos(line, config)));
        const parsedLineMap = new Map();
        for (const line of candidateLines) {
          parsedLineMap.set(line, {
            parsed: parseMessage(line, config),
            normalizedText: normalizeCheckinTypos(line, config),
          });
        }

        const events = await extractCheckinEvents(messageObj, config, db, userMap);
        const messageRecordList = recordsByMessageId.get(normalizeStr(msg.id)) || [];

        if (shouldIncludeEventLedger && candidateLines.length > 0 && events.length === 0) {
          for (const line of candidateLines) {
            const normalizedText = normalizeCheckinTypos(line, config);
            const parsed = parsedLineMap.get(line)?.parsed || null;
            const parsedDate = parsed?.date || resolveCheckinDate(msg.timestamp, operationalConfig);
            const quality = buildRowQuality({
              type: 'candidate_pending',
              parsed,
              targetNames: parsed?.userName ? String(parsed.userName).split(/[\u3001\uFF0C\u53CA\u4E0E\u8DDF\u548C]/u).filter(Boolean) : [],
            });
            const row = {
              id: `candidate-${gid}-${msg.id}-${line}`.slice(0, 512),
              type: 'no_keyword',
              issueType: 'candidate_pending',
              status: 'pending',
              reviewState: 'exception',
              groupId: gid,
              groupName: gName,
              date: parsedDate,
              businessDate,
              parsedDate,
              senderId,
              senderName,
              messageId: msg.id,
              rawText: line,
              normalizedText,
              days: parsed?.days || 1,
              parsedUserName: parsed?.userName || null,
              needsAdminReview: Boolean(parsed?.needsAdminReview),
              summary: `疑似打卡未自动识别：${line}`,
              suggestedAction: 'add_normalization',
              timestamp: normalizeTimestamp(msg.timestamp) ?? Date.now(),
              quality,
              ruleSuggestion: buildRuleSuggestion({ rawText: line, normalizedText }),
            };
            pendingCount++;
            pendingQueue.push(row);
            pushLedger(row);
          }
        }

        for (const event of events) {
          const line = normalizeStr(event.line);
          const normalizedText = normalizeCheckinTypos(line, config);
          const baseRow = buildBaseLedgerRow({
            groupId: gid,
            groupName: gName,
            messageId: msg.id,
            senderId,
            senderName,
            timestamp: msg.timestamp,
            rawText: line,
            normalizedText,
            parsed: null,
            event,
          });
          const matchingRecords = messageRecordList.filter(record => {
            if (normalizeStr(record.content) !== line) return false;
            if (normalizeStr(record.date) !== normalizeStr(event.date)) return false;
            if (event.user?.id && String(record.userId || '') !== String(event.user.id)) return false;
            if (!event.user?.id && normalizeJid(record.whatsappId) !== normalizeJid(event.senderJid)) return false;
            return true;
          });
          const unlockedRecord = matchingRecords.find(record => !record.locked) || null;
          const lockedRecord = matchingRecords.find(record => record.locked) || null;
          const effectiveRecord = unlockedRecord || lockedRecord || null;

          if (!event.user) {
            if (isIgnoredSender({ ignoredSenderSet, groupId: gid, senderJid: event.senderJid })) {
              continue;
            }
            const senderKey = `${normalizeJid(event.senderJid)}_${event.date}`;
            const hasResolvedRecord = processedSenderIndex.has(senderKey)
              && matchingRecords.some(record => record.userId && !record.locked);
            if (hasResolvedRecord) continue;

            const row = {
              ...baseRow,
              id: `unlinked-${gid}-${event.senderJid}-${event.date}-${line}`.slice(0, 512),
              type: 'unlinked_sender',
              issueType: 'unlinked_sender',
              status: 'pending',
              reviewState: 'exception',
              summary: `发送者 ${event.senderName || event.senderJid} 未关联用户`,
              suggestedAction: 'link_sender',
              quality: buildRowQuality({ type: 'unlinked_sender', event }),
            };
            pendingCount++;
            pendingQueue.push(row);
            pushLedger(row);
            continue;
          }

          const hasLockedRecord = Boolean(lockedRecord);
          const hasCheckin = checkinIndex.has(`${event.user.id}_${event.date}`);

          if (event.needsAdminReview && hasLockedRecord) {
            continue;
          }

          if (!hasCheckin) {
            continue;
          }

          let userStateLooksInconsistent = false;
          let expectedUserState = null;
          if (effectiveRecord && !effectiveRecord.locked) {
            const currentUser = userById.get(String(event.user.id));
            if (currentUser) {
              const relatedRecords = await getUserRecords(event.user.id);
              const stateEvents = await getUserStateEvents(event.user.id);
              const derivedState = deriveUserStateFromRecordChange({
                currentUser,
                userId: event.user.id,
                beforeRecords: relatedRecords,
                afterRecords: relatedRecords,
                affectedRecords: [effectiveRecord],
                stateEvents,
                config: operationalConfig,
                referenceTime,
              });
              expectedUserState = derivedState?.updates || null;
              userStateLooksInconsistent = expectedUserState
                ? !hasSameReadingState(currentUser, expectedUserState)
                : false;
              baseRow.currentUserState = currentUser
                ? {
                  isRead: Boolean(currentUser.isRead),
                  unreadDays: Number(currentUser.unreadDays || 0),
                  frozen: Boolean(currentUser.frozen),
                }
                : null;
              baseRow.latestFinalDecision = stateEvents.at(-1) || null;
            }
          }

          if (userStateLooksInconsistent) {
            continue;
          }

          const successRow = {
            ...baseRow,
            id: `success-${gid}-${event.user.id}-${event.date}-${line}`.slice(0, 512),
            type: 'auto_success',
            issueType: 'auto_success',
            status: 'auto_passable',
            reviewState: 'success',
            userId: event.user.id,
            userName: event.user.name,
            recordId: effectiveRecord?.id || null,
            locked: Boolean(effectiveRecord?.locked),
            summary: `${event.user.name} 自动统计成功（${event.days || 1}天）`,
            suggestedAction: 'pass',
            quality: buildRowQuality({ type: 'auto_success', event, userId: event.user.id, locked: Boolean(effectiveRecord?.locked) }),
            statusSemantic: getReadingStateSemantic('apply_record_state', effectiveRecord?.source || 'auto_checkin'),
          };
          if (!shouldIncludeOnlyExceptions) {
            pushLedger(successRow);
          }
        }
      }

      groups.push({
        groupId: gid,
        latestMessageAt: messages.at(-1)?.timestamp || null,
        messageCount: messages.length,
        recordCount: records.length,
        autoRecordCount: autoRecords.length,
        pendingCount,
        noKeywordCount,
        lastRefreshAt: Date.now()
      });
    }

    pendingQueue.sort((a, b) => {
      const left = Number(a?.timestamp || 0);
      const right = Number(b?.timestamp || 0);
      if (left !== right) return right - left;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });
    ledger.sort((a, b) => {
      const left = Number(a?.timestamp || 0);
      const right = Number(b?.timestamp || 0);
      if (left !== right) return right - left;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });
    trimLedger();

    res.json({
      success: true,
      groups,
      pendingQueue,
      ledger,
      ledgerMode: isFullMode ? 'all' : 'exceptions',
      businessDate,
      noKeywordInbox,
      rootCauseSummary: buildRootCauseSummary(isFullMode ? ledger.filter(item => item?.reviewState === 'exception') : pendingQueue),
      noKeywordSuggestions: buildNoKeywordSuggestions(noKeywordInbox),
      serverTime: Date.now()
    });
  } catch (error) {
    logger.error('overview 聚合失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取打卡记录
router.get('/auto-checkin/diagnostics/logs', requireAssistantAuth, async (req, res) => {
  try {
    const { date, groupId, messageId, userId, userName, limit } = req.query || {};
    const items = await listAutoCheckinAuditLogs({
      date,
      groupId,
      messageId,
      userId,
      userName,
      limit: Math.min(parseInt(limit, 10) || 300, 1000),
    });
    res.json({ success: true, items, total: items.length, retentionDays: 3 });
  } catch (error) {
    logger.error('获取自动统计诊断日志失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/auto-checkin/diagnostics/export', requireAssistantAuth, async (req, res) => {
  try {
    const date = String(req.query?.date || new Date().toISOString().slice(0, 10));
    const query = String(req.query?.user || req.query?.query || '').trim();
    const groupId = String(req.query?.groupId || '').trim();
    const diagnostics = await buildAutoCheckinDiagnostics({ db, date, query, groupId });
    res.json({ success: true, diagnostics });
  } catch (error) {
    logger.error('导出自动统计诊断包失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/auto-checkin/no-keyword-inbox', requireAssistantAuth, async (req, res) => {
  try {
    const { groupId, date, fromDate, toDate, status = 'pending', limit = '200' } = req.query || {};
    const items = await db.listNoKeywordInbox({
      groupId,
      date,
      fromDate,
      toDate,
      status,
      limit: Math.min(parseInt(limit, 10) || 200, 1000),
    });
    res.json({ success: true, items, total: items.length });
  } catch (error) {
    logger.error('获取未命中语料失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/keyword', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
  keyword: [v.required, v.string],
}), async (req, res) => {
  try {
    const { ids, keyword } = req.body || {};
    const trimmedKeyword = String(keyword || '').trim();
    if (!trimmedKeyword) {
      return res.status(400).json({ success: false, error: 'keyword 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const keywords = Array.isArray(existing?.keywords) ? existing.keywords : [];
    const nextKeywords = [...new Set([...keywords, trimmedKeyword])];

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      keywords: nextKeywords,
    });

    const markResult = await db.markNoKeywordInboxProcessed(ids);
    if (!markResult?.success) {
      return res.status(400).json({ success: false, error: markResult?.error || '更新语料状态失败' });
    }

    publishAutoCheckinStreamEvent({
      type: 'pending_queue_updated',
      reason: 'keyword_added_from_pending',
      source: 'auto-checkin/no-keyword-inbox/keyword',
    });

    res.json({
      success: true,
      message: `已加入关键词：${trimmedKeyword}`,
      addedKeyword: trimmedKeyword,
      processed: markResult.updated || 0,
      keywords: nextKeywords,
    });
  } catch (error) {
    logger.error('加入关键词失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/normalization', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
  from: [v.required, v.string],
  to: [v.required, v.string],
}), async (req, res) => {
  try {
    const { ids, from, to } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();
    if (!fromText || !toText) {
      return res.status(400).json({ success: false, error: 'from/to 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const exists = rules.some(rule => String(rule?.from || '') === fromText && String(rule?.to || '') === toText);
    const nextRules = exists ? rules : [...rules, { from: fromText, to: toText, enabled: true }];

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    const markResult = await db.markNoKeywordInboxProcessed(ids);
    if (!markResult?.success) {
      return res.status(400).json({ success: false, error: markResult?.error || '更新语料状态失败' });
    }

    publishAutoCheckinStreamEvent({
      type: 'pending_queue_updated',
      reason: 'normalization_added_from_pending',
      source: 'auto-checkin/no-keyword-inbox/normalization',
    });

    res.json({
      success: true,
      message: `已加入归一规则：${fromText} -> ${toText}`,
      processed: markResult.updated || 0,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('加入归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/force-checkin', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
}), async (req, res) => {
  try {
    const normalizedIds = Array.isArray(req.body?.ids)
      ? req.body.ids.map(id => String(id || '').trim()).filter(Boolean)
      : [];
    if (!normalizedIds.length) {
      return res.status(400).json({ success: false, error: 'ids 不能为空' });
    }

    const queueItems = await db.listNoKeywordInbox({ status: 'pending', limit: 1000 });
    const queueMap = new Map(queueItems.map(item => [String(item.id), item]));
    const selectedItems = normalizedIds.map(id => queueMap.get(id)).filter(Boolean);

    if (!selectedItems.length) {
      return res.status(404).json({ success: false, error: '未找到待处理项' });
    }

    const config = await db.getAutoCheckinConfig();
    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const results = [];
    const succeededIds = [];
    let detected = 0;
    let skipped = 0;

    for (const item of selectedItems) {
      const messageObj = {
        id: item.messageId || item.id,
        chatId: item.groupId,
        from: {
          id: item.senderId,
          name: item.senderName || item.senderId || '未知发送者',
        },
        message: item.rawText || item.normalizedText || '',
        timestamp: item.timestamp || Date.now(),
      };

      const checkinDetectorModule = await import('../backend/checkin-detector.js');
      const result = await checkinDetectorModule.detectAndSave(messageObj, config, db, userMap, {
        skipKeywordCheck: true,
        onAutoPromote: async (user) => {
          if (!user?.id || typeof enhancedWhatsAppService?.linkReadingUser !== 'function') {
            return;
          }
          await enhancedWhatsAppService.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null);
        }
      });

      results.push({
        id: item.id,
        success: Boolean(result?.success),
        reason: result?.reason || null,
        saved: result?.saved || 0,
        skipped: result?.skipped || 0,
        userName: result?.userName || null,
      });

      if (result?.success) {
        detected += result.saved || 0;
        skipped += result.skipped || 0;
        succeededIds.push(item.id);
      }
    }

    if (succeededIds.length > 0) {
      const markResult = await db.markNoKeywordInboxProcessed(succeededIds);
      if (!markResult?.success) {
        return res.status(400).json({ success: false, error: markResult?.error || '更新语料状态失败' });
      }

      publishAutoCheckinStreamEvent({
        type: 'pending_items_confirmed',
        reason: 'force_checkin',
        groupIds: selectedItems.map(item => item?.groupId).filter(Boolean),
        source: 'auto-checkin/no-keyword-inbox/force-checkin',
      });
    }

    res.json({
      success: true,
      processed: succeededIds.length,
      detected,
      skipped,
      results,
      message: `已确认 ${succeededIds.length} 条待处理消息，识别 ${detected} 条打卡记录`,
    });
  } catch (error) {
    logger.error('强制确认打卡失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// ===== 归一规则管理（与关键词配置对齐） =====

router.get('/auto-checkin/normalization-rules', requireAssistantAuth, async (_req, res) => {
  try {
    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    res.json({ success: true, normalizationRules: rules });
  } catch (error) {
    logger.error('获取归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules', requireAdminAuth, validateBodyCollect({
  normalizationRules: [v.required, v.array],
}), async (req, res) => {
  try {
    const { normalizationRules } = req.body || {};
    const existing = await db.getAutoCheckinConfig();

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules,
    });

    const saved = await db.getAutoCheckinConfig();
    res.json({
      success: true,
      message: '归一规则已保存',
      normalizationRules: Array.isArray(saved?.normalizationRules) ? saved.normalizationRules : [],
    });
  } catch (error) {
    logger.error('保存归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules/add', requireAdminAuth, validateBodyCollect({
  from: [v.required, v.string],
  to: [v.required, v.string],
  enabled: [v.optional(v.boolean)],
}), async (req, res) => {
  try {
    const { from, to, enabled } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();
    if (!fromText || !toText) {
      return res.status(400).json({ success: false, error: 'from/to 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const nextEnabled = typeof enabled === 'boolean' ? enabled : true;
    const exists = rules.some(rule => String(rule?.from || '') === fromText && String(rule?.to || '') === toText);
    const nextRules = exists
      ? rules.map(rule => (String(rule?.from || '') === fromText && String(rule?.to || '') === toText)
        ? { ...rule, enabled: nextEnabled }
        : rule)
      : [...rules, { from: fromText, to: toText, enabled: nextEnabled }];

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    res.json({
      success: true,
      message: `已加入归一规则：${fromText} -> ${toText}`,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('加入归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules/remove', requireAdminAuth, validateBodyCollect({
  from: [v.required, v.string],
  to: [v.required, v.string],
}), async (req, res) => {
  try {
    const { from, to } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();
    if (!fromText || !toText) {
      return res.status(400).json({ success: false, error: 'from/to 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const nextRules = rules.filter(rule => !(String(rule?.from || '') === fromText && String(rule?.to || '') === toText));

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    res.json({
      success: true,
      message: `已移除归一规则：${fromText} -> ${toText}`,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('移除归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules/toggle', requireAdminAuth, validateBodyCollect({
  from: [v.required, v.string],
  to: [v.required, v.string],
  enabled: [v.required, v.boolean],
}), async (req, res) => {
  try {
    const { from, to, enabled } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const nextRules = rules.map(rule => {
      if (String(rule?.from || '') !== fromText) return rule;
      if (String(rule?.to || '') !== toText) return rule;
      return { ...rule, enabled };
    });

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    res.json({
      success: true,
      message: `已${enabled ? '启用' : '禁用'}归一规则：${fromText} -> ${toText}`,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('切换归一规则启用状态失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/dismiss', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
}), async (req, res) => {
  try {
    const { ids } = req.body || {};
    const result = await db.dismissNoKeywordInbox(ids);
    if (!result?.success) {
      return res.status(400).json({ success: false, error: result?.error || '忽略失败' });
    }
    publishAutoCheckinStreamEvent({
      type: 'pending_queue_updated',
      reason: 'pending_items_dismissed',
      source: 'auto-checkin/no-keyword-inbox/dismiss',
    });
    res.json({ success: true, dismissed: result.updated || 0 });
  } catch (error) {
    logger.error('忽略未命中语料失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取打卡记录
router.get('/auto-checkin/records', requireAssistantAuth, async (req, res) => {
  try {
    const { userId, date, fromDate, toDate, whatsappId, chatId, sourceType } = req.query;

    const filters = {};
    if (userId) filters.userId = userId;
    if (date) filters.date = date;
    if (fromDate) filters.fromDate = fromDate;
    if (toDate) filters.toDate = toDate;
    if (whatsappId) filters.whatsappId = whatsappId;
    if (chatId) filters.chatId = chatId;
    if (sourceType) filters.sourceType = sourceType;

    logger.debug('[调试] 获取打卡记录 - 查询参数:', req.query);
    logger.debug('[调试] 获取打卡记录 - 过滤条件:', filters);

    const records = await db.getCheckinRecords(filters);

    logger.debug('[调试] 获取打卡记录 - 结果数量:', records.length);
    if (records.length > 0) {
      logger.debug('[调试] 获取打卡记录 - 第一条记录示例:', JSON.stringify(records[0]));
    }

    res.json({ success: true, records, total: records.length });
  } catch (error) {
    logger.error('获取打卡记录失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取保存的消息
router.get('/auto-checkin/messages', requireAssistantAuth, async (req, res) => {
  try {
    const { chatId, fromDate, toDate, limit } = req.query;

    const filters = {};
    if (chatId) filters.chatId = chatId;
    if (fromDate) filters.fromDate = fromDate;
    if (toDate) filters.toDate = toDate;
    if (limit) filters.limit = parseInt(limit);

    logger.debug('[调试] 获取消息 - 查询参数:', req.query);
    logger.debug('[调试] 获取消息 - 过滤条件:', filters);

    const messages = await db.getWhatsAppMessages(filters);

    logger.debug('[调试] 获取消息 - 结果数量:', messages.length);
    if (messages.length > 0) {
      logger.debug('[调试] 获取消息 - 第一条消息示例:', JSON.stringify(messages[0]));
    }

    res.json({ success: true, messages, total: messages.length });
  } catch (error) {
    logger.error('获取消息失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 切换打卡记录锁定状态
router.post('/auto-checkin/toggle-lock', requireAdminAuth, async (req, res) => {
  try {
    const { groupId, recordId, whatsappId, date, locked } = req.body;

    if ((!recordId && !whatsappId) || typeof locked !== 'boolean' || (!recordId && !date)) {
      return res.status(400).json({
        success: false,
        error: '缺少必需参数：recordId，或 whatsappId+date，以及 locked'
      });
    }

    const configData = await db.getConfig();

    let targetRecord = null;
    if (recordId) {
      targetRecord = await db.getCheckinRecordById?.(recordId);
      if (!targetRecord) {
        return res.status(404).json({ success: false, error: 'not_found' });
      }
    } else {
      const matches = await db.getCheckinRecords({ whatsappId, date, chatId: groupId || undefined });
      if (Array.isArray(matches) && matches.length > 1) {
        return res.status(409).json({
          success: false,
          error: 'ambiguous_lock_target',
          message: 'whatsappId+date 命中多条记录，请改用 recordId',
          total: matches.length
        });
      }
      if (!matches || matches.length === 0) {
        return res.status(404).json({ success: false, error: 'not_found' });
      }
      targetRecord = matches[0];
    }

    const result = await db.updateCheckinRecordLockById(targetRecord.id, locked);
    if (!result.success) {
      const status = result.error === 'no_records' || result.error === 'not_found' ? 404 : 500;
      return res.status(status).json({ success: false, error: result.error || '更新失败' });
    }

    const affectedUserId = result.record?.userId || result.previousRecord?.userId || targetRecord.userId;
    let recompute = null;

    if (affectedUserId) {
      const relatedRecords = await db.getCheckinRecords({ userId: affectedUserId });
      const beforeRecords = Array.isArray(relatedRecords)
        ? relatedRecords.map(record => record?.id === targetRecord.id
          ? { ...record, locked: Boolean(result.previousLocked) }
          : record)
        : [];
      const afterRecords = Array.isArray(relatedRecords)
        ? relatedRecords.map(record => record?.id === targetRecord.id
          ? { ...record, locked: Boolean(locked) }
          : record)
        : [];

      recompute = await recomputeUserStateFromRecordChange({
        db,
        userId: affectedUserId,
        beforeRecords,
        afterRecords,
        affectedRecords: [result.record || targetRecord],
        config: configData,
        referenceTime: Date.now(),
      });
    }

    publishAutoCheckinStreamEvent({
      type: 'record_lock_changed',
      reason: locked ? 'record_locked' : 'record_unlocked',
      groupId: groupId || targetRecord.chatId || null,
      groupIds: [groupId || targetRecord.chatId].filter(Boolean),
      businessDate: targetRecord.date || null,
      userId: affectedUserId || null,
      source: 'auto-checkin/toggle-lock',
    });

    res.json({
      success: true,
      recordId: targetRecord.id,
      message: `打卡记录锁定状态已${locked ? '设置' : '取消'}`,
      updated: result.updated,
      userId: affectedUserId || null,
      recompute,
    });
  } catch (error) {
    logger.error('切换打卡记录锁定状态失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 更新打卡记录（将自动统计结果写入最终统计报告）
router.post('/auto-checkin/update-records', requireAdminAuth, async (req, res) => {
  try {
    const { groupId, fromDate, toDate, records } = req.body;

    if (!groupId || !fromDate || !toDate || !Array.isArray(records)) {
      return res.status(400).json({
        success: false,
        error: '缺少必需参数：groupId, fromDate, toDate, records'
      });
    }

    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const configData = await db.getConfig();

    let savedCount = 0;
    let skippedCount = 0;
    const results = [];

    for (const record of records) {
      const normalizedWhatsappId = normalizeJid(record.whatsappId) || record.whatsappId || null;
      const existingRecords = await db.getCheckinRecords({
        whatsappId: normalizedWhatsappId,
        date: record.date,
        chatId: groupId,
      });

      if (existingRecords.length > 0 && existingRecords.some(existingRecord => existingRecord?.locked)) {
        skippedCount++;
        results.push({
          date: record.date,
          whatsappId: normalizedWhatsappId,
          saved: false,
          reason: 'locked_existing_record',
        });
        continue;
      }

      const mappedUser = record.userId
        ? users.find(user => String(user.id) === String(record.userId))
        : userMap.get(normalizedWhatsappId) || null;

      const ingestResult = await ingestWhatsAppCheckinEvent({
        db,
        config: configData,
        event: {
          user: mappedUser,
          mode: mappedUser ? 'self' : 'unmapped',
          line: record.content || 'manual_import',
          date: record.date,
          days: Number.isFinite(Number(record.days)) ? Number(record.days) : 1,
          parsedUserName: record.userName || mappedUser?.name || null,
          needsAdminReview: !mappedUser,
          senderJid: normalizedWhatsappId,
          senderName: record.userName || mappedUser?.name || null,
          messageId: record.messageId || record.id || null,
          chatId: groupId,
          timestamp: record.timestamp || Date.now(),
          source: record.autoDetected === false ? 'manual-import' : 'whatsapp-auto-import',
        },
      });

      if (ingestResult?.success && ingestResult.saved) {
        savedCount++;
      } else if (ingestResult?.success && ingestResult.saved === false) {
        skippedCount++;
      }

      results.push({
        date: record.date,
        whatsappId: normalizedWhatsappId,
        saved: Boolean(ingestResult?.saved),
        reason: ingestResult?.reason || null,
      });
    }

    if (savedCount > 0 || skippedCount > 0) {
      publishAutoCheckinStreamEvent({
        type: 'records_updated',
        reason: 'manual_update_records',
        groupId,
        groupIds: [groupId],
        businessDate: toDate || null,
        source: 'auto-checkin/update-records',
      });
    }

    res.json({
      success: true,
      message: `成功更新 ${savedCount} 条打卡记录，跳过 ${skippedCount} 条记录`,
      updated: savedCount,
      skipped: skippedCount,
      results,
    });
  } catch (error) {
    logger.error('更新打卡记录失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 统计会话起点
router.post('/statistics-session/start', requireAssistantAuth, async (req, res) => {
  try {
    const { groupId } = req.body || {};
    if (!groupId) {
      return res.status(400).json({ success: false, error: '缺少 groupId 参数' });
    }

    let localDbModule = null;
    let db;
    {
      const isVercel = process.env.VERCEL_ENV || process.env.VERCEL || process.env.EDGE_CONFIG;
      if (isVercel) {
        const dbModule = await import('../backend/db.js');
        db = dbModule.db;
      } else {
        localDbModule = await import('../backend/local-db.js');
        db = localDbModule.db;
      }
    }

    try {
      const prev = (await db.getBatchProcessState?.()) || {};
      if (prev.lastReportTimestamp) {
        if (db.cleanupMessagesBeforeTimestamp) {
          await db.cleanupMessagesBeforeTimestamp(groupId, prev.lastReportTimestamp);
        }
      }
    } catch (e) {
      logger.warn('清理上一轮统计消息失败(可忽略):', e?.message || e);
    }

    const startedAt = Date.now();
    await db.updateBatchProcessState?.({
      lastReportMessageId: null,
      lastReportTimestamp: startedAt,
      groupId
    });

    let saved = 0;
    let upserted = 0;
    if (enhancedWhatsAppService.isConnected()) {
      const messages = await enhancedWhatsAppService.fetchNewMessages(groupId, 200);
      if (Array.isArray(messages) && messages.length) {
        await db.saveWhatsAppMessages(messages);
        saved = messages.length;

        if (localDbModule?.upsertUserJid) {
          for (const msg of messages) {
            const jid = msg?.from?.id;
            if (jid) {
              await localDbModule.upsertUserJid(jid, {
                displayName: msg?.from?.name || msg?.from?.pushName || null,
                lastSeenAt: msg?.timestamp || Date.now(),
                lastMessageId: msg?.id || null
              });
              upserted++;
            }
          }
        }
      }
    }

    res.json({
      success: true,
      groupId,
      startedAt,
      saved,
      upserted
    });
  } catch (error) {
    logger.error('统计会话启动失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
