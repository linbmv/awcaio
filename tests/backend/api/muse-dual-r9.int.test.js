// 双模复核第九轮整改合成测试：并集14项逐项区分性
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
} from '../../../api/whatsapp-enhanced/message-event-mapper.js';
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


function mapperHarness({ failSaveFor = null } = {}) {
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
      saveWhatsAppMessages: async rows => {
        if (failSaveFor && rows.some(row => failSaveFor(row))) {
          throw new Error('synthetic db down');
        }
        saved.push(...rows);
      },
      getWhatsAppMessages: async () => [{
        id: 'msg-orig', chatId: G1, timestamp: at('17:00:00'),
      }],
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
  return { methods, ctx, saved, emitted };
}
const upsertMsg = (id, message, extra = {}) => ({
  key: { id, remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
  pushName: 'S', message,
  messageTimestamp: Math.floor(at('17:00:00') / 1000), ...extra,
});

test('C-P0-7 batch marker failure: later messages processed, persistent gate block, empty non-stub marked, malformed poll/unknown key', async () => {
  expect(classifyWhatsAppTextExtraction({
    pollCreationMessage: { name: '投票', options: 'not-array' },
  }).status).toBe('unrecognized');
  expect(classifyWhatsAppTextExtraction({
    pollCreationMessageV2: { name: '投票', options: [{ optionName: '补读' }] },
  })).toMatchObject({ status: 'text', text: '投票\n补读' });
  expect(classifyWhatsAppTextExtraction({
    conversation: '补读5天', futureWrapper: { message: { conversation: 'x' } },
  }).status).toBe('unrecognized');

  // 空载荷无 stub 标记：落 unrecognized 标记不丢弃；
  // 带 stub 标记才跳过；非对象 message 同样标记。
  const ok = mapperHarness();
  await ok.methods.handleIncomingMessage.call(ok.ctx, {
    messages: [
      upsertMsg('m-empty', {}),
      upsertMsg('m-stub', {}, { messageStubType: 1 }),
      upsertMsg('m-nonobj', 'garbage'),
    ],
  });
  expect(ok.saved.map(row => row.id)).toEqual(['m-empty', 'm-nonobj']);
  expect(ok.saved.every(row => row.raw.messageType === 'unrecognizedMessage'))
    .toBe(true);

  // 标记保存失败：同批后续正常消息照常落流水，批末上抛，
  // 失败落持久文件且 gate 同群同日 messagesUnavailable。
  const failing = mapperHarness({
    failSaveFor: row => row.raw?.messageType === 'unrecognizedMessage',
  });
  await expect(failing.methods.handleIncomingMessage.call(failing.ctx, {
    messages: [
      upsertMsg('m-unknown', { futureWrapper: { message: { conversation: '补读' } } }),
      upsertMsg('m-normal', { conversation: '合成补读汇报' }),
    ],
  })).rejects.toMatchObject({ code: 'UNRECOGNIZED_MARKER_SAVE_FAILED' });
  expect(failing.saved.map(row => row.id)).toEqual(['m-normal']);
  const failureFile = await fs.readFile(
    path.join(dir, 'unrecognized-marker-failures.jsonl'), 'utf8',
  );
  expect(JSON.parse(failureFile.trim())).toMatchObject({
    groupId: G1, markerId: 'm-unknown',
  });
  seedUnrecorded();
  const gated = await messageEvents();
  expect(gated.coverage.messagesUnavailable).toBe(true);
  expect(gated.summary.gate.balanced).toBe(false);
});

test('C-P0-7 unknown edits distinct and bound to original day; R9-P1-2 edit save failure throws, no orchestrator emit, batch continues', async () => {
  const h = mapperHarness();
  const editUpdate = editedMessage => ({
    key: { id: 'msg-orig', remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
    pushName: 'S',
    update: { message: { protocolMessage: { type: 3, editedMessage } } },
  });
  await h.methods.handleMessageUpdate.call(h.ctx, [
    editUpdate({ futureA: { x: 1 } }),
    editUpdate({ futureB: { x: 2 } }),
    editUpdate({ futureA: { x: 1 } }),
  ]);
  const markerIds = h.saved.map(row => row.id);
  expect(new Set(markerIds).size).toBe(2);
  expect(markerIds[0]).toMatch(/^msg-orig:unrecognized-edit:[a-f0-9]{16}$/);
  expect(h.saved[0].timestamp).toBe(at('17:00:00'));
  expect(h.saved[0].raw.originalMessageId).toBe('msg-orig');

  // 编辑流水保存失败（有正文与无正文）：上抛带码、编排器
  // 不 emit（撤销不静默丢失/不一致），同批后续编辑照常。
  const failing = mapperHarness({
    failSaveFor: row => row.id === 'msg-edit-fail',
  });
  const editKnown = (id, editedMessage) => ({
    key: { id, remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
    pushName: 'S',
    update: { message: { protocolMessage: { type: 3, editedMessage } } },
  });
  await expect(failing.methods.handleMessageUpdate.call(failing.ctx, [
    editKnown('msg-edit-fail', { conversation: '补读5天' }),
    editKnown('msg-edit-ok', { imageMessage: {} }),
  ])).rejects.toMatchObject({ code: 'EDIT_MESSAGE_SAVE_FAILED' });
  expect(failing.emitted.map(([, info]) => info.id)).toEqual(['msg-edit-ok']);
  expect(failing.saved.map(row => row.id)).toEqual(['msg-edit-ok']);
});

test('R6-P0-1/R7-P1-1 no-userId legacy never covers; admin confirmation recovers; weak audit-missing non_report only', async () => {
  seedUnrecorded();
  let event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1']);
  // 无 userId 强兼容登记恰单成员也不覆盖（成员替换风险）。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId, {
      userId: null,
    }),
  });
  expect((await messageEvents()).events[0].handled).toBe(false);
  // 管理员逐成员确认终态受控恢复。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId, {
      userId: null,
    }),
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'admin-confirm-r9', memberConfirmation: true,
      approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
      boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    }),
  });
  expect((await messageEvents()).events[0].handled).toBe(true);

  // 弱兼容审计缺失漂移 non_report：同成员认领不 stale；
  // 漂移另一阻塞类已在 r8 断言不沿用。
  messagesByGroup[G1] = [{
    id: 'msg-chat-r9', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'S' },
    message: '合成闲聊', timestamp: at('17:00:00'),
  }];
  auditByGroup[G1] = [];
  detectorOverride = {
    hasKeyword: () => false,
    looksLikeCheckinReport: () => false,
    parseMessage: () => ({}),
  };
  event = (await messageEvents()).events[0];
  expect(event.classification).toBe('non_report');
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: legacyRegisterEntry(event.eventId, {
      stateApplied: false, approvalNote: '合成批准记录',
    }),
  });
  const drifted = (await messageEvents()).events[0];
  expect(drifted.disposition?.stale).toBe(false);
  detectorOverride = null;
});

test('R9-P1-3/4 zero-balance stock audit: multi no-rowKey decisions cover no-identity rows; mixed shape rejected; production line shape covers', async () => {
  seedUnrecorded();
  users[0].unreadDays = 0;
  const text = '全部补完\n今日已读';
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: text };
  const mkAudit = (decisions, results) => [{
    id: 'a-zero-r9', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'idempotent_zero_balance', userId: 'u1', rawText: text,
    details: {
      saved: 0, results, idempotentIgnoredDecisions: decisions,
      rawTextHash: createHash('sha256').update(text).digest('hex'),
    },
  }];
  const legacyDecisions = [0, 1].map(() => ({
    userId: 'u1', balance: 0, kind: 'all_catch_up', businessDate: DATE,
  }));
  // 存量形态：两决定无 rowKey + 两普通行无身份，一对一覆盖。
  auditByGroup[G1] = mkAudit(legacyDecisions, [
    { userId: 'u1', reason: 'duplicate' },
    { userId: 'u1', reason: 'duplicate' },
  ]);
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
  // 行数超过决定数不覆盖。
  auditByGroup[G1] = mkAudit(legacyDecisions, [
    { userId: 'u1', reason: 'duplicate' },
    { userId: 'u1', reason: 'duplicate' },
    { userId: 'u1', reason: 'duplicate' },
  ]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
  // 混合形态（一决定带键一无键）不兼容。
  const hash = line => createHash('sha256').update(line).digest('hex').slice(0, 16);
  auditByGroup[G1] = mkAudit([
    { ...legacyDecisions[0], rowKey: `${hash('全部补完')}#1` },
    legacyDecisions[1],
  ], [
    { userId: 'u1', reason: 'idempotent_zero_balance', rowKey: `${hash('全部补完')}#1` },
    { userId: 'u1', reason: 'duplicate' },
  ]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
  // 现行生产形态：普通行带 line（detector allResults 恒带
  // line，忽略行带 rowKey+line），逐行身份覆盖。
  auditByGroup[G1] = mkAudit([
    { ...legacyDecisions[0], rowKey: `${hash('全部补完')}#1` },
    { ...legacyDecisions[1], rowKey: `${hash('今日已读')}#1` },
  ], [
    { userId: 'u1', reason: 'idempotent_zero_balance', rowKey: `${hash('全部补完')}#1`, line: '全部补完' },
    { userId: 'u1', reason: 'duplicate', line: '今日已读' },
  ]);
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
});

test('P1-N2 direct non-admin reversal of valid terminal requires admin; R8-P1-1 edited empty text/protocol rows gate-valid', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const sourceId = created.body.disposition.dispositionId;
  const direct = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 3 },
    correctionDays: 2,
    formula: { previousUnreadDays: 1, completedDays: 2, nextUnreadDays: 3, kind: 'adjustment' },
    formulaText: '未读1+2=3', reason: '合成非管理员直冲',
    approvalBasis: 'designated_handler', linkedDispositionId: sourceId,
  });
  expect(direct.status).toBe(409);
  expect(['MUSE_DISPOSITION_ADJUSTMENT_REQUIRES_ADMIN',
    'MUSE_DISPOSITION_CONFLICT']).toContain(direct.body.code);
  expect(users[0].unreadDays).toBe(1);

  // 编辑为空的文本类型/协议类型行：gate 合法不整日不可用；
  // 无 edited 标记的空文本行仍不可用。
  for (const [raw, unavailable] of [
    [{ messageType: 'conversation', edited: true }, false],
    [{ messageType: 'extendedTextMessage', edited: true }, false],
    [{ messageType: 'protocolMessage', edited: true }, false],
    [{ messageType: 'pollUpdateMessage', edited: true }, false],
    [{ messageType: 'conversation' }, true],
  ]) {
    messagesByGroup[G1] = [{
      id: 'msg-edited-empty', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'S' },
      message: '', timestamp: at('17:00:00'), raw,
    }];
    auditByGroup[G1] = [];
    const result = await messageEvents();
    expect(result.coverage.messagesUnavailable).toBe(unavailable);
  }
});

test('R7-P1-1/第7项 legacy inventory script: desensitized counts only, no identifiers in output', async () => {
  const { execFileSync } = await import('node:child_process');
  await seedPartition({
    [`2026-12-31|${G1}|msg:aaaaaaaaaaaaaaaa`]: legacyRegisterEntry(
      'msg:aaaaaaaaaaaaaaaa', { date: '2026-12-31' },
    ),
    [`2026-12-31|${G1}|msg:bbbbbbbbbbbbbbbb`]: legacyRegisterEntry(
      'msg:bbbbbbbbbbbbbbbb', { date: '2026-12-31', userId: null },
    ),
  });
  const out = execFileSync(process.execPath, [
    'scripts/muse-legacy-inventory.mjs', '--date=2026-12-31',
  ], {
    cwd: process.cwd(), encoding: 'utf8',
    env: { ...process.env, DATA_DIR: dir },
  });
  const parsed = JSON.parse(out);
  expect(parsed.registerOnlyNoVersion).toBe(2);
  expect(parsed.registerOnlyNoVersionNoUserId).toBe(1);
  expect(parsed.registerOnlyNoVersionThreeSegmentKey).toBe(2);
  expect(out).not.toContain(G1);
  expect(out).not.toContain('msg:aaaa');
  expect(out).not.toContain('合成管理员');
});
