// 双模复核第八轮整改合成测试：并集16项高定级逐项区分性
// 证据（真实 POST/真实仓储贯通在 dual-r2-runtime R8 用例）。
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
import { buildMuseRouter } from '../../../backend/routes/muse.js';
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
async function buildApp(extra = {}) {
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
    ...extra,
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
const ADMIN_NOTE = '批准人：合成管理员；出处：合成批准记录';
const legacyRegisterEntry = (eventId, overrides = {}) => terminalEntry(eventId, {
  dispositionId: 'legacy-reg-1', dispositionType: 'registered',
  status: 'registered', registerOnly: true, action: null, payload: {},
  correctionDays: 5, formula: null, formulaText: null,
  approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
  previousState: null, nextState: null,
  ...overrides,
});


test('C-P0-7/R8-P1-2 nested container contract: all text fields, malformed not no_text, system events no marker, marker failure throws', async () => {
  // 全部正文字段提取（联系人数组/发票/订单留言/多字段拼接）。
  expect(extractWhatsAppTextContent({
    contactsArrayMessage: { contacts: [
      { displayName: '合成补读汇报' }, { displayName: '第二联系人' },
    ] },
  })).toBe('合成补读汇报\n第二联系人');
  expect(extractWhatsAppTextContent({
    invoiceMessage: { note: '补读5天' },
  })).toBe('补读5天');
  expect(extractWhatsAppTextContent({
    orderMessage: { orderTitle: '标题', message: '补读留言' },
  })).toBe('标题\n补读留言');
  expect(extractWhatsAppTextContent({
    deviceSentMessage: { message: { ephemeralMessage: {
      message: { conversation: '自身发送补读' },
    } } },
  })).toBe('自身发送补读');
  // 字段存在但类型不可解释 != 确为空：unrecognized 不冒充 no_text。
  expect(classifyWhatsAppTextExtraction({
    imageMessage: { caption: { unexpected: '补读5天' } },
  }).status).toBe('unrecognized');
  expect(classifyWhatsAppTextExtraction({
    imageMessage: 'not-an-object',
  }).status).toBe('unrecognized');
  expect(classifyWhatsAppTextExtraction({
    messageContextInfo: {},
  }).status).toBe('unrecognized');
  expect(classifyWhatsAppTextExtraction({ imageMessage: {} }).status)
    .toBe('no_text');
  // 系统事件已知非汇报：撤回 protocol / 投票更新判 no_text。
  expect(classifyWhatsAppTextExtraction({
    protocolMessage: { type: 0, key: { id: 'x' } },
  }).status).toBe('no_text');
  expect(classifyWhatsAppTextExtraction({
    pollUpdateMessage: { pollCreationMessageKey: { id: 'x' } },
  }).status).toBe('no_text');

  const saved = [];
  let failSave = false;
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
      saveWhatsAppMessages: async rows => {
        if (failSave) throw new Error('synthetic db down');
        saved.push(...rows);
      },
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
  const upsert = (id, message, extra = {}) => ({
    messages: [{
      key: { id, remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
      pushName: 'S', message, messageTimestamp: Math.floor(at('17:00:00') / 1000),
      ...extra,
    }],
  });
  // stub/撤回/投票/自身发送无正文：不产生阻塞标记。
  await methods.handleIncomingMessage.call(ctx, upsert('m-stub', undefined, { messageStubType: 1 }));
  await methods.handleIncomingMessage.call(ctx, upsert('m-stub2', {}, { messageStubType: 1 }));
  await methods.handleIncomingMessage.call(ctx, upsert('m-revoke', {
    protocolMessage: { type: 0, key: { id: 'orig' } },
  }));
  await methods.handleIncomingMessage.call(ctx, upsert('m-poll', {
    pollUpdateMessage: { pollCreationMessageKey: { id: 'orig' } },
  }));
  await methods.handleIncomingMessage.call(ctx, upsert('m-self', {
    deviceSentMessage: { message: { imageMessage: {} } },
  }));
  expect(saved).toHaveLength(0);
  // 标记保存失败上抛 fail-closed，不静默继续。
  failSave = true;
  await expect(methods.handleIncomingMessage.call(ctx, upsert('m-unknown', {
    futureWrapper: { message: { conversation: '补读' } },
  }))).rejects.toMatchObject({ code: 'UNRECOGNIZED_MARKER_SAVE_FAILED' });
});

test('R8-P1-1 edit to known no-text: row shape, record revoked, state recomputed, repeat edit stable, gate not unavailable', async () => {
  // mapper 编辑落盘形态：空正文 + 已知类型 + edited 标记。
  const saved = [];
  const emitted = [];
  const methods = createMessageEventMapperMethods({
    refreshConnectionActivity: () => {},
    registry: { get: () => ({}) },
    messageBus: { emit: (event, info) => emitted.push([event, info]) },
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
  const ctx = { ...methods, messageHistory: [], pushNameCache: new Map() };
  await methods.handleMessageUpdate.call(ctx, [{
    key: { id: 'msg-edit-nt', remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
    pushName: 'S',
    update: { message: { protocolMessage: {
      type: 3, editedMessage: { imageMessage: {} },
    } } },
  }]);
  expect(saved).toHaveLength(1);
  expect(saved[0].message).toBe('');
  expect(saved[0].raw).toMatchObject({ messageType: 'imageMessage', edited: true });
  expect(saved[0].raw.editHash).toMatch(/^[a-f0-9]{16}$/);
  expect(emitted).toHaveLength(1);
  expect(emitted[0][1].message).toBe('');
  expect(emitted[0][1].raw.messageType).toBe('imageMessage');

  // 编排器：原入账记录撤销 + 状态重算，重复编辑稳定。
  const today = new Date().toISOString().slice(0, 10);
  users[0].unreadDays = 0;
  users[0].isRead = true;
  let records = [{
    id: 'rec-edit-1', messageId: 'msg-edit-nt', chatId: G1, userId: 'u1',
    days: 1, date: today, timestamp: Date.now(), locked: false,
    needsAdminReview: false,
  }];
  const orchestrator = new CheckinOrchestrator({
    db: {
      ...db,
      getAutoCheckinConfig: async () => ({
        enabled: true, resetHour: 4, resetMinute: 5, monitoredGroups: [G1],
      }),
      getCheckinRecords: async ({ messageId, userId } = {}) => records
        .filter(record => (!messageId || record.messageId === messageId)
          && (!userId || record.userId === userId)),
      deleteCheckinRecord: async id => {
        records = records.filter(record => record.id !== id);
      },
      closePendingReviewInbox: async () => ({ closedIds: [] }),
      listReadingStateEvents: async () => [],
    },
    messageBus: { on: () => {}, emit: () => {} },
  });
  const editInfo = {
    id: 'msg-edit-nt', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '', timestamp: Date.now(),
    raw: { messageType: 'imageMessage', edited: true },
  };
  const first = await orchestrator.applyEditedCheckin(editInfo);
  expect(first.success).toBe(true);
  expect(first.revoked).toBe(1);
  expect(records).toHaveLength(0);
  const afterFirst = { unreadDays: users[0].unreadDays, isRead: users[0].isRead };
  expect(afterFirst.isRead).toBe(false);
  const second = await orchestrator.applyEditedCheckin(editInfo);
  expect(second.success).toBe(true);
  expect(second.revoked).toBe(0);
  expect({ unreadDays: users[0].unreadDays, isRead: users[0].isRead })
    .toEqual(afterFirst);

  // gate：编辑后流水行（空正文+已知类型）不整日阻塞。
  messagesByGroup[G1] = [{
    id: 'msg-edit-nt', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'S' },
    message: '', timestamp: at('17:00:00'),
    raw: { messageType: 'imageMessage', edited: true },
  }];
  auditByGroup[G1] = [{
    id: 'a-edit-nt', createdAt: `${DATE}T09:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-edit-nt', result: 'processed',
    reason: 'edit_revoked', userId: 'u1',
    details: { saved: 0, results: [], revoked: ['rec-edit-1'] },
  }];
  recordsByGroup[G1] = [];
  const result = await messageEvents();
  expect(result.coverage.messagesUnavailable).toBe(false);
  expect(result.summary.gate.balanced).toBe(true);
});

test('R6-P0-1 parse:unknown not cleared by legacy; zero-member userId strict; admin ref clears unknown', async () => {
  seedUnrecorded();
  detectorOverride = {
    hasKeyword: () => true,
    looksLikeCheckinReport: () => false,
    parseMessage: () => { throw new Error('parse boom'); },
  };
  let event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1']);
  expect(event.unresolvedMemberCount).toBe(1);
  // 全部已识别成员被强兼容覆盖，仍不得解除未知目标。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(false);
  expect(event.identityUncertainBlocking).toBe(true);
  // 逐 ref 管理员确认终态才解除未知目标。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:${event.unresolvedMemberRefs[0]}`]:
      terminalEntry(event.eventId, {
        dispositionId: 'admin-ref-confirm', memberConfirmation: true,
        approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
        unresolvedMemberRef: event.unresolvedMemberRefs[0],
        boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
      }),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(true);
  expect(event.identityUncertainBlocking).toBe(false);
  detectorOverride = null;
  // 零已识别成员 + 带 userId 旧登记：不冒充归属。
  seedUnrecorded();
  messagesByGroup[G1][0] = {
    ...messagesByGroup[G1][0],
    from: { id: '10000000099@s.whatsapp.net', name: 'Synthetic Sender' },
  };
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], userId: null,
    details: { saved: 0, results: [] },
  };
  event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual([]);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(false);
});

test('B-P1-2 mixed rows: two decisions cover ignored+ordinary by identity; wrong-row ordinary rejected', async () => {
  seedUnrecorded();
  users[0].unreadDays = 0;
  const lineA = '全部补完';
  const lineB = '今日已读';
  messagesByGroup[G1][0] = {
    ...messagesByGroup[G1][0], message: `${lineA}\n${lineB}`,
  };
  const hash = line => createHash('sha256').update(line).digest('hex').slice(0, 16);
  const decisions = [lineA, lineB].map(line => ({
    userId: 'u1', balance: 0, kind: 'all_catch_up', businessDate: DATE,
    rowKey: `${hash(line)}#1`,
  }));
  const mkAudit = results => [{
    id: 'a-zero8', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'idempotent_zero_balance', userId: 'u1',
    rawText: `${lineA}\n${lineB}`,
    details: {
      saved: 0, results, idempotentIgnoredDecisions: decisions,
      rawTextHash: createHash('sha256').update(`${lineA}\n${lineB}`).digest('hex'),
    },
  }];
  // 2 决定 + 1 带键忽略行 + 1 普通行（line 身份对应剩余决定）。
  auditByGroup[G1] = mkAudit([
    { userId: 'u1', reason: 'idempotent_zero_balance', rowKey: `${hash(lineA)}#1` },
    { userId: 'u1', reason: 'duplicate', line: lineB },
  ]);
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
  // 普通行错行（与已消费决定同行）：数量相等也不覆盖。
  auditByGroup[G1] = mkAudit([
    { userId: 'u1', reason: 'idempotent_zero_balance', rowKey: `${hash(lineA)}#1` },
    { userId: 'u1', reason: 'duplicate', line: lineA },
  ]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
  // 普通行无身份：不按数量覆盖。
  auditByGroup[G1] = mkAudit([
    { userId: 'u1', reason: 'idempotent_zero_balance', rowKey: `${hash(lineA)}#1` },
    { userId: 'u1', reason: 'duplicate' },
  ]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
});

test('R7-P1-1 weak legacy: designated_handler approval and classification drift recover; recorded drift does not', async () => {
  seedUnrecorded();
  let event = (await messageEvents()).events[0];
  // designated_handler 带经办人+说明的弱兼容形态。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: legacyRegisterEntry(event.eventId, {
      stateApplied: false, approvalBasis: 'designated_handler',
      approvalNote: '合成指定处理人登记', handledBy: 'synthetic-handler',
    }),
  });
  expect((await messageEvents()).events[0].handled).toBe(true);
  // 分类漂移收窄（第九轮）：原 invalid_date、当前 suspected
  // 另一阻塞类弱兼容不沿用，须新处置受控恢复。
  auditByGroup[G1] = [];
  detectorOverride = {
    hasKeyword: () => false,
    looksLikeCheckinReport: () => true,
    parseMessage: () => ({}),
  };
  event = (await messageEvents()).events[0];
  expect(event.classification).toBe('unrecorded_suspected_report');
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: legacyRegisterEntry(event.eventId, {
      stateApplied: false, approvalNote: '合成批准记录',
    }),
  });
  expect((await messageEvents()).events[0].handled).toBe(false);
  detectorOverride = null;
  // 当前已 recorded：弱兼容不沿用，stale 阻塞。
  seedUnrecorded();
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], reason: 'marked_read',
    details: { saved: 1, results: [{ success: true, saved: true, userId: 'u1', days: 5, date: DATE }] },
  };
  recordsByGroup[G1] = [{
    id: 'rec-8', messageId: 'msg-syn-1', chatId: G1, userId: 'u1',
    days: 5, date: DATE, locked: false, needsAdminReview: false,
  }];
  event = (await messageEvents()).events[0];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: legacyRegisterEntry(event.eventId, {
      approvalNote: '合成批准记录',
    }),
  });
  const recorded = await messageEvents();
  expect(recorded.events[0].handled).toBe(false);
  expect(recorded.summary.gate.balanced).toBe(false);
});

test('R4-P1-3 approval scope: structured member/net mismatch and cross-member source reuse rejected', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const mismatch = await postDisposition(correctionBody(event.eventId, {
    approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准甲；成员：u1b；净额：5',
  }));
  expect(mismatch.status).toBe(409);
  expect(mismatch.body.code).toBe('MUSE_ADMIN_APPROVAL_SCOPE_MISMATCH');
  expect(users[0].unreadDays).toBe(6);
  const netMismatch = await postDisposition(correctionBody(event.eventId, {
    approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准甲；成员：u1；净额：3',
  }));
  expect(netMismatch.status).toBe(409);
  expect(netMismatch.body.code).toBe('MUSE_ADMIN_APPROVAL_SCOPE_MISMATCH');
  const ok = await postDisposition(correctionBody(event.eventId, {
    approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准甲；成员：u1；净额：5',
  }));
  expect(ok.status).toBe(201);
  // 同一出处跨成员复用拒绝。
  seedUnrecorded();
  messagesByGroup[G1][0] = {
    ...messagesByGroup[G1][0], id: 'msg-syn-8b',
    from: { id: '10000000011@s.whatsapp.net', name: 'Synthetic Sender' },
  };
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], messageId: 'msg-syn-8b', userId: 'u1b',
    details: {
      saved: 0,
      results: [{ success: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u1b' }],
    },
  };
  const event2 = (await messageEvents()).events
    .find(item => item.memberUserIds.includes('u1b'));
  const reused = await postDisposition(correctionBody(event2.eventId, {
    userId: 'u1b', payload: { unreadDays: 1 }, correctionDays: 3,
    formulaText: '未读4−3=1',
    approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准甲',
  }));
  expect(reused.status).toBe(409);
  expect(reused.body.code).toBe('MUSE_ADMIN_APPROVAL_SCOPE_REUSED');
  expect(users[1].unreadDays).toBe(4);
});

test('R6-P1-1 shadowed legacy short-note resubmit idempotent;异 ref 400 code located', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId, {
    registerOnly: true, action: null, payload: {},
    approvalBasis: 'admin_approved', approvalNote: '群批复',
    reason: '合成补登记',
  });
  delete body.action;
  delete body.payload;
  const legacy = legacyRegisterEntry(event.eventId, {
    dispositionId: 'shadowed-legacy-8', approvalNote: '群批复',
    reason: '合成补登记', formulaText: '未读6−5=1',
  });
  const partitionTerminal = terminalEntry(event.eventId, {
    dispositionId: 'partition-term-8', userId: 'u1b',
    boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacy,
    // 键与条目 userId 一致（第十轮 R6-P1-1 修正构造）。
    [`${DATE}|${G1}|${event.eventId}|u:u1b`]: partitionTerminal,
  });
  users[0].unreadDays = 1;
  const res = await postDisposition(body);
  expect(res.status).toBe(200);
  expect(res.body.idempotent).toBe(true);
  expect(res.body.disposition.dispositionId).toBe('shadowed-legacy-8');
  expect(db.modifyUser).not.toHaveBeenCalled();
  // 异 ref 短说明新执行：400 且错误定位到批准结构校验。
  seedUnrecorded();
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], userId: null,
    details: {
      saved: 0,
      results: [{ userName: 'Unknown Proxy', reason: 'invalid_date', date: '2027-27-31' }],
    },
  };
  const event2 = (await messageEvents()).events[0];
  await seedPartition({
    [`${DATE}|${G1}|${event2.eventId}|u:u1|m:bbbbbbbbbbbbbbbb`]:
      terminalEntry(event2.eventId, {
        dispositionId: 'ref-b-8', memberConfirmation: true,
        approvalBasis: 'admin_approved', approvalNote: '群批复',
        reason: '合成确认', unresolvedMemberRef: 'bbbbbbbbbbbbbbbb',
        boundMessageVersion: event2.messageVersion, boundMessageVersionEra: 4,
      }),
  });
  users[0].unreadDays = 6;
  const denied = await postDisposition(correctionBody(event2.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '群批复', reason: '合成确认',
  }));
  expect(denied.status).toBe(400);
  expect(denied.body.code).toBe('INVALID_DISPOSITION_PAYLOAD');
  expect(denied.body.error).toMatch(/批准出处/);
  expect(users[0].unreadDays).toBe(6);
});

test('P1-N2 admin partial adjustment is not net confirmation; non-admin continues within quota', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const sourceId = created.body.disposition.dispositionId;
  const adj = (prev, days, basis, reason) => ({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: prev + days },
    correctionDays: days,
    formula: { previousUnreadDays: prev, completedDays: days, nextUnreadDays: prev + days, kind: 'adjustment' },
    formulaText: `未读${prev}+${days}=${prev + days}`, reason,
    approvalBasis: basis,
    ...(basis === 'admin_approved' ? { approvalNote: ADMIN_NOTE } : {}),
    linkedDispositionId: sourceId,
  });
  // 管理员部分冲销 2 天（来源扣减 5，剩 3）。
  const partial = await postDisposition(adj(1, 2, 'admin_approved', '合成管理员部分冲销'));
  expect(partial.status).toBe(201);
  expect(users[0].unreadDays).toBe(3);
  // 非管理员续冲剩余 3 天：不得被误判净额确认拒绝。
  const cont = await postDisposition(adj(3, 3, 'designated_handler', '合成非管理员续冲剩余'));
  expect(cont.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
  const result = await messageEvents();
  expect(result.summary.gate.balanced).toBe(true);
});

test('C-P0-5 deterministic order: Y rechecks quota after X commits, quota code, one execution', async () => {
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
  // 挂起 X 的状态事务，Y 排队等锁；释放 X 提交后 Y 才复核。
  const originalMutation = db.applyReadingStateMutation;
  let mutationCalls = 0;
  let releaseX;
  let xEntered;
  const entered = new Promise(resolve => { xEntered = resolve; });
  db.applyReadingStateMutation = jest.fn(async (...args) => {
    mutationCalls += 1;
    if (mutationCalls === 1) {
      xEntered();
      await new Promise(resolve => { releaseX = resolve; });
    }
    return originalMutation(...args);
  });
  const postX = Promise.resolve(postDisposition(adj(1, '合成冲销甲')));
  await entered;
  const postY = Promise.resolve(postDisposition(adj(4, '合成冲销乙')));
  await new Promise(resolve => setTimeout(resolve, 50));
  releaseX();
  const [resX, resY] = await Promise.all([postX, postY]);
  expect(resX.status).toBe(201);
  // Y 前置余额 4 已成立，拒绝只能是同来源额度不足（剩 2）。
  expect(resY.status).toBe(409);
  expect(resY.body.code).toBe('MUSE_DISPOSITION_ADJUSTMENT_QUOTA_EXCEEDED');
  expect(mutationCalls).toBe(1);
  expect(users[0].unreadDays).toBe(4);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  const reversedTotal = Object.values(partition.entries)
    .flatMap(entry => [entry, ...(entry.history || [])])
    .filter(item => item.formula?.kind === 'adjustment'
      && item.stateApplied === true
      && (item.linkedDispositionId === sourceId
        || item.supersedesDispositionId === sourceId))
    .reduce((sum, item) => sum
      + (item.nextState.unreadDays - item.previousState.unreadDays), 0);
  expect(reversedTotal).toBe(3);
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
});

test('C-P1-3 partial migration failure: cleanup skipped, legacy retained, repaired group migrates and reads without legacy', async () => {
  seedUnrecorded();
  messagesByGroup[G2] = [{
    id: 'msg-g2-8', chatId: G2,
    from: { id: '10000000002@s.whatsapp.net', name: 'Synthetic User C' },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  }];
  auditByGroup[G2] = [{
    id: 'a-g2-8', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G2, messageId: 'msg-g2-8', result: 'processed',
    reason: 'invalid_date', userId: 'u2',
    details: {
      saved: 0,
      results: [{ success: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u2' }],
    },
  }];
  const g1Event = (await messageEvents()).events[0];
  const g2Event = (await messageEvents(G2, DATE)).events[0];
  const old = new Date(currentNow.getTime() - 400 * 86400000).toISOString();
  // G1 分区：一条过期 + 一条有效登记（修复后有效须完整保留）。
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [`2025-01-01|${G1}|msg:dddddddddddddddd|u:u1`]: {
        dispositionId: 'expired-r8', eventId: 'msg:dddddddddddddddd',
        groupId: G1, date: '2025-01-01', userId: 'u1', status: 'handled',
        dispositionType: 'dismissed', handledAt: old, claimedAt: old,
        stateApplied: false, history: [], attempts: [],
      },
      [`${DATE}|${G1}|${g1Event.eventId}`]: legacyRegisterEntry(g1Event.eventId),
    },
  }));
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G2}|${g2Event.eventId}`]: {
        ...legacyRegisterEntry(g2Event.eventId, { userId: 'u2' }),
        groupId: G2,
      },
    },
  }));
  // G2 分区路径被目录占用：G2 迁移失败、G1 已迁移 = 部分失败。
  await fs.mkdir(partitionFile(G2));
  await buildApp();
  await new Promise(resolve => setTimeout(resolve, 80));
  let partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  // 部分失败跳过清理：过期条目保留，旧文件保留未删。
  expect(partition.entries[`2025-01-01|${G1}|msg:dddddddddddddddd|u:u1`])
    .toBeTruthy();
  expect(await fs.readFile(legacyFile(), 'utf8')).toContain(g2Event.eventId);
  expect((await messageEvents(G2, DATE)).coverage.dispositionsUnavailable)
    .toBe(true);
  // 修复 G2 分区后重启：实际迁入分区，脱离旧文件仍可读；
  // 清理恢复删过期、G1 有效登记完整。
  await fs.rm(partitionFile(G2), { recursive: true, force: true });
  await buildApp();
  await new Promise(resolve => setTimeout(resolve, 80));
  const g2Partition = JSON.parse(await fs.readFile(partitionFile(G2), 'utf8'));
  expect(g2Partition.legacyMigrationComplete).toBe(true);
  expect(Object.keys(g2Partition.entries))
    .toEqual([`${DATE}|${G2}|${g2Event.eventId}`]);
  await fs.rm(legacyFile(), { force: true });
  await buildApp();
  const g2 = await messageEvents(G2, DATE);
  expect(g2.coverage.dispositionsUnavailable).toBe(false);
  expect(g2.events[0].handled).toBe(true);
  partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.entries[`2025-01-01|${G1}|msg:dddddddddddddddd|u:u1`])
    .toBeUndefined();
  const valid = partition.entries[`${DATE}|${G1}|${g1Event.eventId}`];
  expect(valid.dispositionId).toBe('legacy-reg-1');
  expect(valid.correctionDays).toBe(5);
  expect((await messageEvents()).events[0].handled).toBe(true);
});

test('N-P0-3 golden change detection: cross-fixture and record/member changes stale per era', async () => {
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
    const bindAndCheck = async (fixture, boundFixture) => {
      setup(fixture);
      const event = (await messageEvents()).events[0];
      const staleByEra = {};
      for (const [eraKey, version] of Object.entries(boundFixture.vectors)) {
        const era = Number(eraKey.slice(3, 4));
        await seedPartition({
          [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
            boundMessageVersion: version, boundMessageVersionEra: era,
          }),
        });
        staleByEra[eraKey] = (await messageEvents()).events[0].disposition.stale;
      }
      return staleByEra;
    };
    // base 绑定 -> 当前新增记录/成员：逐时代失效。
    expect(await bindAndCheck(golden.fixtures.records, golden.fixtures.base))
      .toEqual({ era1_127bd49: true, era2_b91a548: true, era3_d90088f: true });
    expect(await bindAndCheck(golden.fixtures.members, golden.fixtures.base))
      .toEqual({ era1_127bd49: true, era2_b91a548: true, era3_d90088f: true });
    // records 绑定 -> 记录减少：逐时代失效。
    const fewerRecords = {
      ...golden.fixtures.records,
      records: golden.fixtures.records.records.slice(0, 1),
    };
    expect(await bindAndCheck(fewerRecords, golden.fixtures.records))
      .toEqual({ era1_127bd49: true, era2_b91a548: true, era3_d90088f: true });
    // members 绑定 -> 成员减少：逐时代失效。
    expect(await bindAndCheck(golden.fixtures.base, golden.fixtures.members))
      .toEqual({ era1_127bd49: true, era2_b91a548: true, era3_d90088f: true });
    recordsByGroup[G1] = [];
  } finally {
    if (prevSecret === undefined) delete process.env.MUSE_MESSAGE_VERSION_SECRET;
    else process.env.MUSE_MESSAGE_VERSION_SECRET = prevSecret;
  }
});
