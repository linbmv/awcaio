// WhatsApp API 路由处理
import express from 'express';
import { registerConnectionRoutes } from './whatsapp-api/connection-routes.js';
import { registerGroupRoutes } from './whatsapp-api/group-routes.js';
import { registerMessageHistoryRoutes } from './whatsapp-api/message-history-routes.js';
import { registerAutoCheckinConfigRoutes } from './whatsapp-api/auto-checkin-config-routes.js';
import { registerDiagnosticsRoutes } from './whatsapp-api/diagnostics-routes.js';
import { registerAutoCheckinReviewRoutes } from './whatsapp-api/auto-checkin-review-routes.js';
import { registerStatisticsSessionRoutes } from './whatsapp-api/statistics-session-routes.js';

// 使用增强服务（获取消息等高级功能）
import enhancedWhatsAppService from './whatsapp-enhanced.js';

// 统一发送入口
import { sendText } from './_lib/message-sender.js';
import { buildUserLookupMap, normalizeJid, normalizePhoneForMapping } from './_lib/user-mapping.js';
import { ingestWhatsAppCheckinEvent } from '../backend/domain/checkin/event-service.js';
import { unlinkReadingUserFromAllContacts } from '../backend/services/contacts/reading-user-link-service.js';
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

// 导入数据库模块（自托管环境统一使用本地数据库）
const localDbModule = await import('../backend/local-db.js');
const db = localDbModule.db;

const routeDependencies = {
  router,
  enhancedWhatsAppService,
  sendText,
  buildUserLookupMap,
  normalizeJid,
  ingestWhatsAppCheckinEvent,
  unlinkReadingUserFromAllContacts,
  deriveUserStateFromRecordChange,
  recomputeUserStateFromRecordChange,
  resolveOperationalDayWindow,
  buildRootCauseSummary,
  getReadingStateSemantic,
  buildNoKeywordSuggestions,
  buildRuleSuggestion,
  publishAutoCheckinStreamEvent,
  subscribeCheckinLiveSync,
  buildAutoCheckinDiagnostics,
  listAutoCheckinAuditLogs,
  normalizeTimestamp,
  extractCheckinEvents,
  parseMessage,
  normalizeCheckinTypos,
  resolveCheckinDate,
  looksLikeCheckinReport,
  requireAdminAuth,
  requireAssistantAuth,
  requireAuthBearer,
  getConnectionStatus,
  validateBodyCollect,
  v,
  logger,
  registry,
  db,
  localDbModule,
  isValidJid,
  ignoredSenderKey,
  buildIgnoredSenderSet,
  isIgnoredSender,
  publishIgnoredSenderChange,
  upsertLinkedContactForDevotionalUser,
  buildGroupMemberEvidence,
  buildRowQuality,
  hasSameReadingState,
  writeStreamFrame,
};

registerConnectionRoutes(routeDependencies);
registerGroupRoutes(routeDependencies);
registerMessageHistoryRoutes(routeDependencies);
registerAutoCheckinConfigRoutes(routeDependencies);
registerDiagnosticsRoutes(routeDependencies);
registerAutoCheckinReviewRoutes(routeDependencies);
registerStatisticsSessionRoutes(routeDependencies);

export default router;
