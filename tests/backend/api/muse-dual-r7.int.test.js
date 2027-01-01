// 双模复核第七轮整改合成测试：并集16项高定级逐项（真实 POST/
// 真实仓储贯通在 dual-r2-runtime）。生产旧两条字段形态据
// 2027-01-01 只读核生产脱敏结果：两条均有 userId 且与事件
// userId 一致、stateApplied=true、correctionDays 5/3、formula
// 为空、formulaText 算式形态、approvalNote 23 字非结构化、
// handledBy 18 字、history 空、classification
// unrecorded_invalid_date、keywordHit=true、未编辑未撤回、
// disposition eventId 与当前 GET eventId 逐条相等。
// golden 向量由旧时代实际实现生成（tests/fixtures/message-version-golden.json）。
// 生产账本形态据 krarm 只读核实（字段名/形态脱敏）：两条三段键、
// registerOnly=true 且 stateApplied=true、无 formula 对象、无
// boundMessageVersion、fingerprint 存在、history 空。
// 全部合成数据，不含真实姓名/群ID/原文。
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAdminAuth } from '../../../backend/middleware/auth.js';
import { generateApiToken } from '../../../backend/routes/api-token.js';
import {
  buildMuseRouter, collectProtectedDispositionIds,
} from '../../../backend/routes/muse.js';
import {
  classifyWhatsAppTextExtraction, createMessageEventMapperMethods,
  extractWhatsAppTextContent,
} from '../../../api/whatsapp-enhanced/message-event-mapper.js';
import { CheckinOrchestrator } from '../../../backend/domain/checkin/orchestrator.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
let dir, app, db, chiefToken, sendStats, currentNow, previewHook;
let messagesByGroup, inboxByGroup, auditByGroup, users, recordsByGroup, detectorOverride, auditQueryDates;

const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });
const at = time => Date.parse(`${DATE}T${time}+08:00`);
const partitionFile = groupId => path.join(
  dir,
  `muse-message-dispositions.${createHash('sha256').update(groupId).digest('hex').slice(0, 16)}.json`,
);
const legacyFile = () => path.join(dir, 'muse-message-dispositions.json');

async function messageEvents(groupId = G1, date = DATE) {
  const res = await request(app).get('/api/muse/message-events')
    .query({ groupId, date }).set(auth(chiefToken));
  expect(res.status).toBe(200);
  return res.body;
}
const postDisposition = body => request(app)
  .post('/api/muse/message-events/dispositions').set(auth(chiefToken)).send(body);
function correctionBody(eventId, overrides = {}) {
  return {
    groupId: G1, date: DATE, eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 1 },
    correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成人工核对', approvalBasis: 'designated_handler',
    ...overrides,
  };
}
function seedUnrecorded({ senderId = '10000000001@s.whatsapp.net', auditUserId = 'u1', text = '合成补读汇报' } = {}) {
  messagesByGroup[G1] = [{
    id: 'msg-syn-1', chatId: G1,
    from: { id: senderId, name: 'Synthetic Sender' },
    message: text, timestamp: at('17:00:00'),
  }];
  auditByGroup[G1] = [{
    id: 'a-syn-1', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'invalid_date', userId: auditUserId,
    details: {
      saved: 0,
      results: [{
        success: false, saved: false, reason: 'invalid_date',
        date: '2027-27-31', userId: auditUserId,
      }],
    },
  }];
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dual-r2-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  users = [
    { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000001@s.whatsapp.net' },
    { id: 'u1b', name: 'Synthetic User B', primaryGroupId: G1, isRead: false, unreadDays: 4, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000011@s.whatsapp.net' },
    { id: 'u2', name: 'Synthetic User C', primaryGroupId: G2, isRead: true, unreadDays: 0, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000002@s.whatsapp.net' },
  ];
  messagesByGroup = { [G1]: [], [G2]: [] };
  inboxByGroup = { [G1]: [], [G2]: [] };
  auditByGroup = { [G1]: [], [G2]: [] };
  recordsByGroup = { [G1]: [], [G2]: [] };
  currentNow = new Date(`${DATE}T23:35:00+08:00`);
  previewHook = null;
  detectorOverride = null;
  auditQueryDates = [];
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-version-secret-0123456789';
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [G1, G2] })),
    listGroupMemberSnapshots: jest.fn(async () => [G1, G2].map(groupId => ({ groupId, groupName: 'Synthetic' }))),
    listNoKeywordInbox: jest.fn(async ({ groupId }) => inboxByGroup[groupId] || []),
    getWhatsAppMessages: jest.fn(async ({ chatId }) => messagesByGroup[chatId] || []),
    getCheckinRecords: jest.fn(async ({ chatId, messageId }) => (recordsByGroup[chatId] || [])
      .filter(record => !messageId || record.messageId === messageId)),
    listReadingStateEvents: jest.fn(async () => []),
    listReadingStateAuditEntries: jest.fn(async () => []),
    modifyUser: jest.fn(async (id, transform) => {
      const user = users.find(item => item.id === id);
      const next = transform(user, { resetHour: 4, resetMinute: 5 });
      if (next) Object.assign(user, next);
      return user;
    }),
    updateUser: jest.fn(async (id, updates) => ({ ...(users.find(user => user.id === id) || {}), ...updates })),
    appendReadingStateEvent: jest.fn(async event => ({ id: event.id || 'ev-syn', ...event })),
    appendReadingStateAuditEntry: jest.fn(async audit => ({ id: audit.id || 'au-syn', ...audit })),
    // 原子事务桩（双模第三轮 P0-3）：transform（含 guard）+事件+
    // 审计同调用完成，模拟 applyReadingStateMutation 语义。
    applyReadingStateMutation: jest.fn(async (id, transform, { buildEvent, buildAudit } = {}) => {
      const before = { ...(users.find(item => item.id === id) || {}) };
      const user = await db.modifyUser(id, transform);
      const changed = Boolean(user) && (before.unreadDays !== user.unreadDays
        || before.isRead !== user.isRead || before.frozen !== user.frozen);
      if (!changed) return { found: Boolean(user), changed: false, user, event: null, audit: null };
      const eventPayload = buildEvent ? buildEvent(user) : null;
      const event = eventPayload ? await db.appendReadingStateEvent(eventPayload) : null;
      const auditPayload = buildAudit ? buildAudit(user, event) : null;
      const audit = auditPayload ? await db.appendReadingStateAuditEntry(auditPayload) : null;
      return { found: true, changed: true, user, event, audit };
    }),
  };
  sendStats = jest.fn(async () => ({ success: true }));
  await buildApp();
});
async function buildApp() {
  app = express();
  app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.use('/api/muse', buildMuseRouter({
    db,
    schedulerRegistry: { getTask: jest.fn(id => ({ id, enabled: true, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null })) },
    notify: jest.fn(async () => {}),
    getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send', lastError: null, reconnectAttempts: 0 }),
    getDiagnostics: async () => ({ dayHealth: { totalRecords: 0, consistencyIssues: [] } }),
    fetchPreview: async ({ groupId }) => {
      if (previewHook) previewHook();
      return {
      text: `synthetic stats ${groupId}`,
      snapshot: { groupId, memberCount: 1, syncedAt: currentNow.toISOString() },
      mentionableUsers: [],
      summary: {},
      };
    },
    sendStats,
    nowProvider: () => currentNow,
    detectorOverride: () => detectorOverride,
    listAuditLogs: jest.fn(async ({ groupId, date }) => {
      auditQueryDates.push(date);
      return (auditByGroup[groupId] || [])
        .filter(entry => (entry._fileDate || DATE) === date);
    }),
  }));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message, code: error.code }));
  const res = await request(app).post('/api/auth/tokens').set('Authorization', admin())
    .send({
      name: 'synthetic-chief', role: 'muse', permissions: ['read', 'write'],
      scope: { allowDiagnostics: true, allowReadingStateWrite: true, allowAdminApprovalProxy: true },
    });
  expect(res.status).toBe(200);
  chiefToken = res.body.token;
}
afterEach(async () => {
  delete process.env.DATA_DIR;
  delete process.env.MUSE_ROLE_ENABLED;
  delete process.env.MUSE_STATS_SEND_MODE;
  await fs.rm(dir, { recursive: true, force: true });
});

const seedPartition = async entries => {
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true, entries,
  }));
};
const terminalEntry = (eventId, overrides = {}) => ({
  dispositionId: 'disp-syn-1', eventId, groupId: G1, date: DATE,
  userId: 'u1', classification: 'unrecorded_invalid_date',
  dispositionType: 'corrected', status: 'handled', registerOnly: false,
  action: 'set_unread_days', payload: { unreadDays: 1 }, correctionDays: 5,
  formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
  formulaText: '未读6−5=1', reason: '合成人工核对',
  approvalBasis: 'designated_handler', approvalNote: null,
  handledBy: 'synthetic-chief', handledAt: `${DATE}T15:35:00.000Z`,
  claimedAt: `${DATE}T15:35:00.000Z`, stateApplied: true,
  fingerprint: 'synthetic-fp', history: [], attempts: [],
  ...overrides,
});

// 与路由 computeFingerprint 同口径（合成请求同参构造用）。
const fingerprintOf = body => createHash('sha256').update(JSON.stringify({
  groupId: body.groupId, date: body.date, eventId: body.eventId,
  userId: body.userId ?? null, action: body.action ?? null,
  payload: body.payload ?? {}, correctionDays: body.correctionDays ?? null,
  formulaText: body.formulaText ?? null, formula: body.formula ?? null,
  reason: body.reason.trim(), approvalBasis: body.approvalBasis,
  approvalNote: body.approvalNote?.trim() || null,
  registerOnly: body.registerOnly ?? false,
  dispositionType: body.dispositionType ?? 'corrected',
  memberConfirmation: body.memberConfirmation ?? false,
  linkedDispositionId: body.linkedDispositionId ?? null,
  unresolvedMemberRef: body.unresolvedMemberRef ?? null,
})).digest('hex');


const ADMIN_NOTE = '批准人：合成管理员；出处：合成批准记录';
const legacyRegisterEntry = (eventId, overrides = {}) => terminalEntry(eventId, {
  dispositionId: 'legacy-reg-1', dispositionType: 'registered',
  status: 'registered', registerOnly: true, action: null, payload: {},
  correctionDays: 5, formula: null, formulaText: null,
  approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
  previousState: null, nextState: null,
  ...overrides,
});

test('R7-P1-1 weak legacy registerOnly restored; R6-P0-1 strong tier strict identity/classification/unknown', async () => {
  seedUnrecorded();
  let event = (await messageEvents()).events[0];
  // 弱兼容：stateApplied=false 三段键旧形态恢复 handled。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId, {
      stateApplied: false, approvalNote: '合成批准记录',
    }),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(true);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
  // 弱兼容：无版本四段键、stateApplied 缺失，仍认自身成员。
  const weakFour = legacyRegisterEntry(event.eventId, {
    approvalNote: '合成批准记录',
  });
  delete weakFour.stateApplied;
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: weakFour,
  });
  expect((await messageEvents()).events[0].handled).toBe(true);
  // 弱兼容不享 orphan 豁免：stateApplied=true 四段键事件消失阻塞。
  messagesByGroup[G1] = [];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: legacyRegisterEntry(event.eventId),
  });
  expect((await messageEvents()).summary.orphanExecutedBlocking).toBe(1);
  // 强兼容当前分类 recorded：自动入账证据出现，旧登记 stale 阻塞。
  seedUnrecorded();
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], reason: 'marked_read',
    details: { saved: 1, results: [{ success: true, saved: true, userId: 'u1', days: 5, date: DATE }] },
  };
  recordsByGroup[G1] = [{
    id: 'rec-1', messageId: 'msg-syn-1', chatId: G1, userId: 'u1',
    days: 5, date: DATE, locked: false, needsAdminReview: false,
  }];
  event = (await messageEvents()).events[0];
  expect(event.classification).toBe('recorded');
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
  });
  const recorded = await messageEvents();
  expect(recorded.events[0].disposition.stale).toBe(true);
  expect(recorded.summary.staleStateAppliedBlocking).toBe(1);
  expect(recorded.summary.gate.balanced).toBe(false);
  recordsByGroup[G1] = [];
  // 强兼容零成员 parse:unknown 不解除。
  seedUnrecorded();
  messagesByGroup[G1][0] = {
    ...messagesByGroup[G1][0],
    from: { id: '10000000099@s.whatsapp.net', name: 'Synthetic Sender' },
  };
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], userId: null,
    details: { saved: 0, results: [] },
  };
  detectorOverride = {
    hasKeyword: () => true,
    looksLikeCheckinReport: () => false,
    parseMessage: () => { throw new Error('parse boom'); },
  };
  event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual([]);
  expect(event.unresolvedMemberCount).toBe(1);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId, {
      userId: null,
    }),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(false);
  expect(event.identityUncertainBlocking).toBe(true);
  // 强兼容多成员 some() 不解除 parse:unknown：u1 旧登记 +
  // u1b 普通终态，成员齐全但未知目标仍阻塞。
  seedUnrecorded();
  auditByGroup[G1][0].details.results = [
    { userId: 'u1', reason: 'invalid_date', date: '2027-27-31' },
    { userId: 'u1b', reason: 'invalid_date', date: '2027-27-31' },
  ];
  event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1', 'u1b']);
  expect(event.unresolvedMemberCount).toBe(1);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
    [`${DATE}|${G1}|${event.eventId}|u:u1b`]: terminalEntry(event.eventId, {
      dispositionId: 'term-u1b', userId: 'u1b',
      boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    }),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(false);
  expect(event.identityUncertainBlocking).toBe(true);
  detectorOverride = null;
  // 强兼容无 userId 恰单成员无 fingerprint 归属证明不归属
  // （第九轮 R6-P0-1 收紧，成员替换风险）。
  seedUnrecorded();
  event = (await messageEvents()).events[0];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId, {
      userId: null,
    }),
  });
  expect((await messageEvents()).events[0].handled).toBe(false);
});

test('C-P0-4 keyword/suspected with parse exception blocks; pure chat does not', async () => {
  seedUnrecorded();
  auditByGroup[G1] = [];
  detectorOverride = {
    hasKeyword: () => true,
    looksLikeCheckinReport: () => false,
    parseMessage: () => { throw new Error('parse boom'); },
  };
  let event = (await messageEvents()).events[0];
  expect(event.unresolvedMemberCount).toBe(1);
  expect(event.identityUncertainBlocking).toBe(true);
  detectorOverride = {
    hasKeyword: () => false,
    looksLikeCheckinReport: () => true,
    parseMessage: () => { throw new Error('parse boom'); },
  };
  event = (await messageEvents()).events[0];
  expect(event.classification).toBe('unrecorded_suspected_report');
  expect(event.unresolvedMemberCount).toBe(1);
  detectorOverride = {
    hasKeyword: () => false,
    looksLikeCheckinReport: () => false,
    parseMessage: () => { throw new Error('parse boom'); },
  };
  const chat = await messageEvents();
  expect(chat.events[0].classification).toBe('non_report');
  expect(chat.events[0].unresolvedMemberCount).toBe(0);
  expect(chat.summary.gate.balanced).toBe(true);
  detectorOverride = null;
});

test('C-P0-7/R7-P1-2 nested containers extract; known no-text not blocking; unrecognized marker blocks and disposition clears', async () => {
  // 嵌套普通容器任意组合递归解包。
  expect(extractWhatsAppTextContent({
    ephemeralMessage: { message: { documentWithCaptionMessage: {
      message: { documentMessage: { caption: '补读5天' } },
    } } },
  })).toBe('补读5天');
  expect(extractWhatsAppTextContent({
    viewOnceMessageV2: { message: { ephemeralMessage: {
      message: { protocolMessage: { editedMessage: {
        imageMessage: { caption: '编辑后补读' },
      } } },
    } } },
  })).toBe('编辑后补读');
  expect(extractWhatsAppTextContent({
    locationMessage: { name: '合成地点', address: '合成地址' },
  })).toBe('合成地点\n合成地址');
  expect(classifyWhatsAppTextExtraction({ imageMessage: {} }).status)
    .toBe('no_text');
  expect(classifyWhatsAppTextExtraction({ locationMessage: {} }).status)
    .toBe('no_text');
  expect(classifyWhatsAppTextExtraction({ futureWrapper: { message: {} } }).status)
    .toBe('unrecognized');
  // 已知无正文流水不整日误挡。
  for (const type of ['imageMessage', 'locationMessage', 'contactMessage']) {
    messagesByGroup[G1] = [{
      id: 'msg-nt', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'S' },
      message: '', timestamp: at('17:00:00'), raw: { messageType: type },
    }];
    const result = await messageEvents();
    expect(result.coverage.messagesUnavailable).toBe(false);
    expect(result.summary.gate.balanced).toBe(true);
  }
  // 未知包装标记流水：阻塞且可处置解除，不整日死锁。
  messagesByGroup[G1] = [{
    id: 'msg-unknown', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'S' },
    message: '', timestamp: at('17:00:00'),
    raw: { messageType: 'unrecognizedMessage' },
  }];
  auditByGroup[G1] = [];
  let result = await messageEvents();
  expect(result.events[0].classification).toBe('unrecorded_report_like');
  expect(result.summary.gate.balanced).toBe(false);
  const dismissed = await postDisposition({
    groupId: G1, date: DATE, eventId: result.events[0].eventId,
    userId: 'u1', dispositionType: 'dismissed',
    reason: '合成未知包装人工核对无汇报',
    approvalBasis: 'designated_handler',
  });
  expect(dismissed.status).toBe(201);
  result = await messageEvents();
  expect(result.events[0].handled).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  // mapper 入流：未知包装落标记流水、真无正文不落、嵌套 caption 落正文。
  const saved = [];
  const methods = createMessageEventMapperMethods({
    refreshConnectionActivity: () => {},
    registry: { get: () => null },
    messageBus: { emit: () => {} },
    BusEvents: { MESSAGE_RECEIVED: 'r', MESSAGE_EDITED: 'e', MESSAGE_REVOKED: 'v' },
    resolveOperationalDayWindow: () => ({ businessDate: DATE, windowStart: 0 }),
    shiftOperationalDate: () => DATE,
    recomputeUserStateFromRecordChange: async () => {},
    MAX_HISTORY_MESSAGES: 100,
    MAX_PUSH_NAME_CACHE_SIZE: 100,
    trimMapToSize: () => {},
    db: {
      saveWhatsAppMessages: async rows => { saved.push(...rows); },
      getAutoCheckinConfig: async () => ({ monitoredGroups: [G1] }),
    },
  });
  const ctx = {
    ...methods, messageHistory: [], pushNameCache: new Map(),
    extractMentions: async () => [],
    processGroupMessage: async () => {},
    processAutoCheckin: async () => {},
    isStatisticTrigger: () => false,
    recordIgnoredStatisticTrigger: () => {},
    _savePushNameCache: async () => {},
  };
  const upsert = (id, message) => ({
    messages: [{
      key: { id, remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
      pushName: 'S', message, messageTimestamp: Math.floor(at('17:00:00') / 1000),
    }],
  });
  await methods.handleIncomingMessage.call(ctx, upsert('m-unknown', {
    futureWrapper: { message: { conversation: '补读' } },
  }));
  await methods.handleIncomingMessage.call(ctx, upsert('m-photo', {
    imageMessage: {},
  }));
  await methods.handleIncomingMessage.call(ctx, upsert('m-nested', {
    ephemeralMessage: { message: { documentWithCaptionMessage: {
      message: { documentMessage: { caption: '补读5天' } },
    } } },
  }));
  expect(saved.map(row => [row.id, row.message, row.raw?.messageType])).toEqual([
    ['m-unknown', '', 'unrecognizedMessage'],
    ['m-nested', '补读5天', 'documentMessage'],
  ]);
  // 编辑成未知包装落标记，不静默跳过。
  saved.length = 0;
  await methods.handleMessageUpdate.call(ctx, [{
    key: { id: 'm-edit', remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
    pushName: 'S',
    update: { message: { protocolMessage: {
      type: 3, editedMessage: { futureWrapper: { message: {} } },
    } } },
  }]);
  expect(saved).toHaveLength(1);
  expect(saved[0].raw.messageType).toBe('unrecognizedMessage');
});

test('B-P1-2 mixed rows consume decisions one-to-one; edit audit failure propagates and gate consumes real edit audit', async () => {
  seedUnrecorded();
  users[0].unreadDays = 0;
  const text = '全部补完';
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: text };
  const rowHash = createHash('sha256').update(text).digest('hex').slice(0, 16);
  const decision = {
    userId: 'u1', balance: 0, kind: 'all_catch_up', businessDate: DATE,
    rowKey: `${rowHash}#1`,
  };
  const mkAudit = results => [{
    id: 'a-zero', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'idempotent_zero_balance', userId: 'u1', rawText: text,
    details: {
      saved: 0, results,
      idempotentIgnoredDecisions: [decision],
      rawTextHash: createHash('sha256').update(text).digest('hex'),
    },
  }];
  // 混合行：一决定 + 一带键忽略行 + 一普通行，不得重复消费。
  auditByGroup[G1] = mkAudit([
    { userId: 'u1', reason: 'idempotent_zero_balance', rowKey: `${rowHash}#1` },
    { userId: 'u1', reason: 'duplicate', line: text },
  ]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
  auditByGroup[G1] = mkAudit([
    { userId: 'u1', reason: 'idempotent_zero_balance', rowKey: `${rowHash}#1` },
  ]);
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
  // 编辑审计真实落盘后 gate 直接消费该审计判 duplicate。
  users[0].isRead = true;
  const orchestrator = new CheckinOrchestrator({
    db: {
      getAutoCheckinConfig: async () => ({ enabled: true, resetHour: 4, resetMinute: 5 }),
      getCheckinRecords: async () => [],
      getUsers: async () => users,
      closePendingReviewInbox: async () => ({ closedIds: [] }),
    },
    messageBus: { on: () => {}, emit: () => {} },
  });
  const edited = await orchestrator.applyEditedCheckin({
    id: 'msg-syn-1', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: text, timestamp: at('17:00:00'),
  });
  expect(edited.success).toBe(true);
  const dayKey = new Date().toISOString().slice(0, 10);
  const entries = JSON.parse(await fs.readFile(
    path.join(dir, `auto-checkin-audit-${dayKey}.json`), 'utf8',
  ));
  const editEntry = entries.find(entry => entry.phase === 'edit');
  expect(editEntry.details.idempotentIgnoredDecisions).toHaveLength(1);
  expect(editEntry.details.results[0].rowKey)
    .toBe(editEntry.details.idempotentIgnoredDecisions[0].rowKey);
  auditByGroup[G1] = [editEntry];
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
  // 编辑审计写失败传播：审计文件路径被目录占位，决定未落盘
  // 不得返回成功。
  await fs.rm(path.join(dir, `auto-checkin-audit-${dayKey}.json`));
  await fs.mkdir(path.join(dir, `auto-checkin-audit-${dayKey}.json`));
  await expect(orchestrator.applyEditedCheckin({
    id: 'msg-syn-1', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: text, timestamp: at('17:00:00'),
  })).rejects.toBeTruthy();
});

test('N-P0-3 golden per-era bound era hits incl records/members fixtures', async () => {
  const golden = JSON.parse(await fs.readFile(
    path.join(process.cwd(), 'tests/fixtures/message-version-golden.json'),
    'utf8',
  ));
  const prevSecret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  process.env.MUSE_MESSAGE_VERSION_SECRET = golden.secret;
  try {
    const setup = fixture => {
      messagesByGroup[G1] = [{
        id: fixture.message.id, chatId: G1,
        from: { id: fixture.message.fromId, name: fixture.message.fromName },
        message: fixture.message.text,
        timestamp: Date.parse(fixture.message.timestamp),
        ...(fixture.message.rawEdited ? { raw: { edited: true } } : {}),
      }];
      auditByGroup[G1] = [{
        id: 'a-syn-1', createdAt: `${DATE}T09:00:00.000Z`,
        phase: 'event_driven', groupId: G1, messageId: fixture.message.id,
        result: 'processed', reason: fixture.audit.reason,
        userId: fixture.audit.userId,
        details: {
          saved: 0,
          results: [
            { success: false, saved: false, reason: fixture.audit.reason, date: fixture.audit.resultDate, userId: fixture.audit.resultUserId },
            ...(fixture.audit.extraResultUserId
              ? [{ success: false, saved: false, reason: fixture.audit.reason, date: fixture.audit.resultDate, userId: fixture.audit.extraResultUserId }]
              : []),
          ],
        },
      }];
      recordsByGroup[G1] = fixture.records || [];
    };
    for (const [name, fixture] of Object.entries(golden.fixtures)) {
      setup(fixture);
      const event = (await messageEvents()).events[0];
      for (const [eraKey, version] of Object.entries(fixture.vectors)) {
        const era = Number(eraKey.slice(3, 4));
        await seedPartition({
          [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
            boundMessageVersion: version, boundMessageVersionEra: era,
            ...(event.unresolvedMemberRefs.length
              ? {
                memberConfirmation: true, approvalBasis: 'admin_approved',
                approvalNote: ADMIN_NOTE,
                unresolvedMemberRef: event.unresolvedMemberRefs[0],
              }
              : {}),
          }),
        });
        const checked = (await messageEvents()).events[0];
        // rawedit 的 era1/era2 候选被 raw 编辑保护拒绝（不降级），
        // 其余逐时代指定绑定必须命中对应时代候选。
        const expectStale = name === 'rawedit' && era < 3;
        expect([name, eraKey, checked.disposition.stale])
          .toEqual([name, eraKey, expectStale]);
      }
    }
    recordsByGroup[G1] = [];
  } finally {
    if (prevSecret === undefined) delete process.env.MUSE_MESSAGE_VERSION_SECRET;
    else process.env.MUSE_MESSAGE_VERSION_SECRET = prevSecret;
  }
});

test('item7 production-shape two legacy: migrate, legacy file gone re-init, both resubmit twice zero writes', async () => {
  const BIZ = '2026-12-31';
  const note23 = '合成管理员批准出处记录一二三四五六七八九十甲乙'; // 23 字非结构化
  expect(note23).toHaveLength(23);
  const handledBy18 = 'synthetic-operator'; // 18 字
  expect(handledBy18).toHaveLength(18);
  users[0].unreadDays = 1;
  users[1].unreadDays = 1;
  const mkMsg = (id, sender, time) => ({
    id, chatId: G1, from: { id: sender, name: 'Synthetic Sender' },
    message: '12月27-31日补读完成', timestamp: Date.parse(`${BIZ}T${time}+08:00`),
  });
  messagesByGroup[G1] = [
    mkMsg('msg-leg-1', '10000000001@s.whatsapp.net', '17:00:00'),
    mkMsg('msg-leg-2', '10000000011@s.whatsapp.net', '22:18:00'),
  ];
  auditByGroup[G1] = messagesByGroup[G1].map((msg, i) => ({
    id: `a-leg-${i}`, _fileDate: BIZ,
    createdAt: `${BIZ}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: msg.id, result: 'processed',
    reason: 'invalid_date', userId: i === 0 ? 'u1' : 'u1b',
    details: {
      saved: 0,
      results: [{
        success: false, saved: false, reason: 'invalid_date',
        date: '2026-27-31', userId: i === 0 ? 'u1' : 'u1b',
      }],
    },
  }));
  const before = await messageEvents(G1, BIZ);
  expect(before.events).toHaveLength(2);
  for (const [i, event] of before.events.entries()) {
    expect(event.classification).toBe('unrecorded_invalid_date');
    expect(event.keywordHit).toBe(true);
    expect(event.memberUserIds).toEqual([i === 0 ? 'u1' : 'u1b']);
    expect(event.unresolvedMemberCount).toBe(0);
    expect(event.edited).toBe(false);
    expect(event.revoked).toBe(false);
  }
  const entryFor = (event, userId, days, prev) => ({
    dispositionId: `legacy-prod-${userId}`, eventId: event.eventId,
    groupId: G1, date: BIZ, userId,
    classification: 'unrecorded_invalid_date',
    dispositionType: 'registered', status: 'registered',
    registerOnly: true, action: null, payload: {},
    correctionDays: days, formula: null,
    formulaText: `未读${prev}−${days}=1`,
    reason: '合成补登记人工修正', approvalBasis: 'admin_approved',
    approvalNote: note23, handledBy: handledBy18,
    handledAt: `${BIZ}T15:35:00.000Z`, claimedAt: `${BIZ}T15:35:00.000Z`,
    stateApplied: true, previousState: null, nextState: null,
    fingerprint: `legacy-prod-fp-${userId}`, history: [], attempts: [],
  });
  const keys = before.events.map(event => `${BIZ}|${G1}|${event.eventId}`);
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [keys[0]]: entryFor(before.events[0], 'u1', 5, 6),
      [keys[1]]: entryFor(before.events[1], 'u1b', 3, 4),
    },
  }));
  await buildApp();
  let result = await messageEvents(G1, BIZ);
  expect(result.events).toHaveLength(2);
  expect(result.events.every(event => event.handled)).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  expect(result.summary.staleStateAppliedBlocking).toBe(0);
  expect(result.summary.pendingExecutedBlocking).toBe(0);
  expect(result.summary.orphanExecutedBlocking).toBe(0);
  let partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.legacyMigrationComplete).toBe(true);
  expect(Object.keys(partition.entries).sort()).toEqual([...keys].sort());
  // 旧共享文件不可用后再次初始化，分区独立识别两条。
  await fs.rm(legacyFile(), { force: true });
  await buildApp();
  result = await messageEvents(G1, BIZ);
  expect(result.events).toHaveLength(2);
  expect(result.events.every(event => event.handled)).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  expect(result.summary.staleStateAppliedBlocking).toBe(0);
  expect(result.summary.pendingExecutedBlocking).toBe(0);
  expect(result.summary.orphanExecutedBlocking).toBe(0);
  expect(result.summary.identityUncertainBlocking).toBe(0);
  // 两条各两轮同参重交：零状态/事件/审计写入，分区不变。
  const partitionBefore = await fs.readFile(partitionFile(G1), 'utf8');
  const bodyFor = (event, userId, days, prev) => ({
    groupId: G1, date: BIZ, eventId: event.eventId, userId,
    registerOnly: true, correctionDays: days,
    formulaText: `未读${prev}−${days}=1`,
    reason: '合成补登记人工修正', approvalBasis: 'admin_approved',
    approvalNote: note23,
  });
  for (let round = 0; round < 2; round += 1) {
    for (const [event, userId, days, prev] of [
      [before.events[0], 'u1', 5, 6],
      [before.events[1], 'u1b', 3, 4],
    ]) {
      const res = await postDisposition(bodyFor(event, userId, days, prev));
      expect(res.status).toBe(200);
      expect(res.body.idempotent).toBe(true);
      // 准确命中原处置身份（第八轮第7项 S3）。
      expect(res.body.disposition.dispositionId).toBe(`legacy-prod-${userId}`);
    }
  }
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(db.appendReadingStateEvent).not.toHaveBeenCalled();
  expect(db.appendReadingStateAuditEntry).not.toHaveBeenCalled();
  expect(await fs.readFile(partitionFile(G1), 'utf8')).toBe(partitionBefore);
  expect(users[0].unreadDays).toBe(1);
  expect(users[1].unreadDays).toBe(1);
  partition = JSON.parse(partitionBefore);
  expect(Object.keys(partition.entries)).toHaveLength(2);
  // 重交后最终 gate 复核（S7）。
  result = await messageEvents(G1, BIZ);
  expect(result.events).toHaveLength(2);
  expect(result.events.every(event => event.handled)).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  expect(result.summary.staleStateAppliedBlocking).toBe(0);
  expect(result.summary.pendingExecutedBlocking).toBe(0);
  expect(result.summary.orphanExecutedBlocking).toBe(0);
});

test('C-P0-2 future intent uncertain; quarantined history credentials protected', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {},
    quarantined: [{
      key: 'q1', expiresAt: new Date(currentNow.getTime() + 86400000).toISOString(),
      entry: terminalEntry(event.eventId, {
        dispositionId: 'q-done',
        history: [terminalEntry(event.eventId, {
          dispositionId: 'q-hist-pend', status: 'uncertain',
          executionStage: 'uncertain',
        })],
      }),
    }],
  }));
  expect(await collectProtectedDispositionIds()).toContain('q-hist-pend');
  const body = correctionBody(event.eventId);
  const future = new Date(currentNow.getTime() + 86400000).toISOString();
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'disp-future', status: 'applying',
      executionStage: 'state_executing', stateApplied: false,
      claimedAt: future, handledAt: null,
      fingerprint: fingerprintOf({
        ...body,
        formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
      }),
      executionIntent: {
        credentialAtomic: true, executionId: 'disp-future', startedAt: future,
      },
    }),
  });
  const res = await postDisposition(body);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('C-P1-3 migration failure skips cleanup; repaired legacy recovers unmigrated group', async () => {
  seedUnrecorded();
  messagesByGroup[G2] = [{
    id: 'msg-g2', chatId: G2,
    from: { id: '10000000002@s.whatsapp.net', name: 'Synthetic User C' },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  }];
  auditByGroup[G2] = [{
    id: 'a-g2', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G2, messageId: 'msg-g2', result: 'processed',
    reason: 'invalid_date', userId: 'u2',
    details: {
      saved: 0,
      results: [{ success: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u2' }],
    },
  }];
  const g2Event = (await messageEvents(G2, DATE)).events[0];
  const old = new Date(currentNow.getTime() - 400 * 86400000).toISOString();
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [`2025-01-01|${G1}|msg:dddddddddddddddd|u:u1`]: {
        dispositionId: 'expired-r7', eventId: 'msg:dddddddddddddddd',
        groupId: G1, date: '2025-01-01', userId: 'u1', status: 'handled',
        dispositionType: 'dismissed', handledAt: old, claimedAt: old,
        stateApplied: false, history: [], attempts: [],
      },
    },
  }));
  await fs.writeFile(legacyFile(), '{corrupt');
  await buildApp();
  await new Promise(resolve => setTimeout(resolve, 50));
  // 迁移失败：清理未启动，过期条目未被删改；G2 fail-closed。
  let partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toHaveLength(1);
  expect((await messageEvents(G2, DATE)).coverage.dispositionsUnavailable)
    .toBe(true);
  // 修复旧文件（含 G2 旧登记）后重启：G2 迁入可用，清理恢复。
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G2}|${g2Event.eventId}`]: {
        ...legacyRegisterEntry(g2Event.eventId, { userId: 'u2' }),
        groupId: G2,
      },
    },
  }));
  await buildApp();
  await new Promise(resolve => setTimeout(resolve, 50));
  const g2 = await messageEvents(G2, DATE);
  expect(g2.coverage.dispositionsUnavailable).toBe(false);
  expect(g2.events[0].handled).toBe(true);
  partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toHaveLength(0);
});

test('R4-P1-3 unscoped muse token proxy denied; approval bound to disposition', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const mkToken = async (name, scope) => {
    const res = await request(app).post('/api/auth/tokens')
      .set('Authorization', admin())
      .send({
        name, role: 'muse', permissions: ['read', 'write'],
        ...(scope ? { scope } : {}),
      });
    expect(res.status).toBe(200);
    return res.body.token;
  };
  const unscoped = await mkToken('synthetic-unscoped', null);
  const caps = await request(app).get('/api/muse/capabilities')
    .set(auth(unscoped));
  expect(caps.body.adminApprovalProxyAllowed).toBe(false);
  const adminCaps = await request(app).get('/api/muse/capabilities')
    .set('Authorization', admin());
  expect(adminCaps.body.adminApprovalProxyAllowed).toBe(true);
  const body = correctionBody(event.eventId, {
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
  });
  const noProxy = await mkToken('synthetic-noproxy', {
    allowDiagnostics: true, allowReadingStateWrite: true,
  });
  const denied = await request(app)
    .post('/api/muse/message-events/dispositions')
    .set(auth(noProxy)).send(body);
  expect(denied.status).toBe(403);
  expect(denied.body.code).toBe('MUSE_ADMIN_APPROVAL_PROXY_FORBIDDEN');
  expect(users[0].unreadDays).toBe(6);
  const allowed = await postDisposition(body);
  expect(allowed.status).toBe(201);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  const entry = Object.values(partition.entries)[0];
  expect(entry.approvalProxy).toEqual({
    approver: '合成管理员', source: '合成批准记录',
    operator: 'synthetic-chief',
    scope: {
      userId: 'u1', eventId: event.eventId,
      linkedDispositionId: null, netDays: 5,
    },
  });
  expect(entry.userId).toBe('u1');
});

test('R6-P1-1异 ref historical short note does not exempt new execution', async () => {
  seedUnrecorded();
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], userId: null,
    details: {
      saved: 0,
      results: [{ userName: 'Unknown Proxy', reason: 'invalid_date', date: '2027-27-31' }],
    },
  };
  const event = (await messageEvents()).events[0];
  expect(event.unresolvedMemberRefs).toHaveLength(1);
  const body = correctionBody(event.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '群批复', reason: '合成确认',
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:bbbbbbbbbbbbbbbb`]:
      terminalEntry(event.eventId, {
        dispositionId: 'ref-b-terminal', memberConfirmation: true,
        approvalBasis: 'admin_approved', approvalNote: '群批复',
        reason: '合成确认', unresolvedMemberRef: 'bbbbbbbbbbbbbbbb',
        boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
      }),
  });
  const res = await postDisposition(body);
  expect(res.status).toBe(400);
  expect(users[0].unreadDays).toBe(6);
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('P1-N2 admin direct reversal of valid terminal; admin corrected cover blocks non-admin continuation', async () => {
  seedUnrecorded();
  let event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const sourceId = created.body.disposition.dispositionId;
  expect(users[0].unreadDays).toBe(1);
  // 管理员直接冲销当前有效终态（无编辑、无 no_action 先行）。
  const reversed = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 6 },
    correctionDays: 5,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    formulaText: '未读1+5=6', reason: '合成管理员直接冲销',
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
    linkedDispositionId: sourceId,
  });
  expect(reversed.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
  let result = await messageEvents();
  expect(result.events[0].handled).toBe(true);
  expect(result.events[0].disposition.stale).toBe(false);
  expect(result.summary.staleStateAppliedBlocking).toBe(0);
  expect(result.summary.gate.balanced).toBe(true);
  // 管理员 corrected supersede 覆盖后，非管理员续冲被拒。
  seedUnrecorded();
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], id: 'msg-syn-2' };
  auditByGroup[G1][0] = { ...auditByGroup[G1][0], messageId: 'msg-syn-2' };
  users[0].unreadDays = 6;
  event = (await messageEvents()).events
    .find(item => item.classification === 'unrecorded_invalid_date');
  const first = await postDisposition(correctionBody(event.eventId));
  expect(first.status).toBe(201);
  const firstId = first.body.disposition.dispositionId;
  messagesByGroup[G1][0] = {
    ...messagesByGroup[G1][0], message: '合成补读汇报改二',
  };
  const redo = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 0 }, correctionDays: 1,
    formulaText: '未读1−1=0', reason: '合成管理员重处置',
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
  }));
  expect(redo.status).toBe(201);
  expect(users[0].unreadDays).toBe(0);
  const cont = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 3 },
    correctionDays: 3,
    formula: { previousUnreadDays: 0, completedDays: 3, nextUnreadDays: 3, kind: 'adjustment' },
    formulaText: '未读0+3=3', reason: '合成非管理员续冲',
    approvalBasis: 'designated_handler', linkedDispositionId: firstId,
  });
  expect(cont.status).toBe(409);
  expect(cont.body.code).toBe('MUSE_DISPOSITION_ADMIN_NET_CONFIRMED');
  expect(users[0].unreadDays).toBe(0);
  result = await messageEvents();
  expect(result.summary.gate.balanced).toBe(true);
});

test('C-P0-5 concurrent adjustments quota isolated by remaining balance', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const sourceId = created.body.disposition.dispositionId;
  const adj = (prev, reason) => ({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: prev + 3 },
    correctionDays: 3,
    formula: { previousUnreadDays: prev, completedDays: 3, nextUnreadDays: prev + 3, kind: 'adjustment' },
    formulaText: `未读${prev}+3=${prev + 3}`, reason,
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
    linkedDispositionId: sourceId,
  });
  // 前置态衔接并发：X 1->4、Y 4->7，来源只剩 2 天额度给 Y。
  const [r1, r2] = await Promise.all([
    postDisposition(adj(1, '合成冲销甲')),
    postDisposition(adj(4, '合成冲销乙')),
  ]);
  expect([r1.status, r2.status].sort()).toEqual([201, 409]);
  expect(users[0].unreadDays).toBe(4);
  // 串行同前置态再冲：余额前置成立，拒绝原因只能是额度不足。
  const over = await postDisposition(adj(4, '合成冲销丙'));
  expect(over.status).toBe(409);
  expect(over.body.code).toBe('MUSE_DISPOSITION_ADJUSTMENT_QUOTA_EXCEEDED');
  expect(users[0].unreadDays).toBe(4);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  const reversedTotal = Object.values(partition.entries)
    .flatMap(entry => [entry, ...(entry.history || [])])
    .filter(item => item.formula?.kind === 'adjustment'
      && item.stateApplied === true)
    .reduce((sum, item) => sum
      + (item.nextState.unreadDays - item.previousState.unreadDays), 0);
  expect(reversedTotal).toBe(3);
  const result = await messageEvents();
  expect(result.summary.staleStateAppliedBlocking).toBe(1);
});
