// 双模复核第十轮整改合成测试：并集13项逐项区分性
// 证据（真实仓储+编排器+gate 贯通在 dual-r2-runtime
// R10 用例；生产盘点/GET/golden 原始证据由非施工方
// 按手册命令重跑，脚本脱敏性在此断言）。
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
  KNOWN_WHATSAPP_LEAF_KEYS, NO_CONTENT_STUB_TYPES,
} from '../../../api/whatsapp-enhanced/message-event-mapper.js';
import {
  acquireDispositionExecutionLock, migrateLegacyDispositionLedger,
} from '../../../backend/routes/muse.js';
import { messageFailureEvidencePath } from '../../../backend/message-failure-evidence.js';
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


function mapperHarness({ failSaveFor = null, saveResult = null, emitThrows = false } = {}) {
  const saved = [];
  const emitted = [];
  const methods = createMessageEventMapperMethods({
    refreshConnectionActivity: () => {},
    registry: { get: () => ({}) },
    messageBus: { emit: (event, info) => {
      if (emitThrows) throw new Error('synthetic orchestrator down');
      emitted.push([event, info]);
    } },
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
        return saveResult;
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

const editUpdate = (id, editedMessage, extra = {}) => ({
  key: { id, remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
  pushName: 'S',
  update: { message: { protocolMessage: { type: 3, editedMessage, ...extra } } },
});

test('C-P0-3 lock has no wall-clock lease, finally release; C-P1-3 same-round partial migration returns failed:true', async () => {
  const release = await acquireDispositionExecutionLock(G1);
  expect(release).toBeTruthy();
  const started = Date.now();
  // 等待者超时放弃，持有者不被夺锁（无租约自动释放）。
  expect(await acquireDispositionExecutionLock(G1, { timeoutMs: 50 }))
    .toBeNull();
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  expect(await acquireDispositionExecutionLock(G1, { timeoutMs: 50 }))
    .toBeNull();
  release();
  const release2 = await acquireDispositionExecutionLock(G1, { timeoutMs: 50 });
  expect(release2).toBeTruthy();
  // finally 释放路径：异常退出后锁可再取。
  try {
    throw new Error('synthetic');
  } catch { /* expected */ } finally {
    release2();
  }
  const release3 = await acquireDispositionExecutionLock(G1, { timeoutMs: 50 });
  expect(release3).toBeTruthy();
  release3();

  // 同轮部分失败：G1 迁入、G2 分区被目录占用失败。
  await fs.writeFile(path.join(dir, 'muse-message-dispositions.json'), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G1}|msg:aaaaaaaaaaaaaaaa`]: legacyRegisterEntry(
        'msg:aaaaaaaaaaaaaaaa',
      ),
      [`${DATE}|${G2}|msg:bbbbbbbbbbbbbbbb`]: legacyRegisterEntry(
        'msg:bbbbbbbbbbbbbbbb', { groupId: G2, userId: 'u2' },
      ),
    },
  }));
  await fs.mkdir(partitionFile(G2));
  const result = await migrateLegacyDispositionLedger({
    knownGroupIds: [G1, G2],
  });
  expect(result.failed).toBe(true);
  expect(result.migratedGroups).toEqual([G1]);
  expect(result.failedGroups).toEqual([G2]);
  const g1Partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(g1Partition.legacyMigrationComplete).toBe(true);
  expect(Object.keys(g1Partition.entries))
    .toEqual([`${DATE}|${G1}|msg:aaaaaaaaaaaaaaaa`]);
});

test('C-P0-7 stub closed set, failure file same source, edit timestamp is edit time not original day', async () => {
  for (const ok of [1, 20, 27, 37, 72, 132]) {
    expect(NO_CONTENT_STUB_TYPES.has(ok)).toBe(true);
  }
  for (const bad of [0, 2, 3, 47, 48, 68, 220, 999]) {
    expect(NO_CONTENT_STUB_TYPES.has(bad)).toBe(false);
  }
  const h = mapperHarness();
  await h.methods.handleIncomingMessage.call(h.ctx, {
    messages: [
      upsertMsg('m-stub-ok', {}, { messageStubType: 27 }),
      upsertMsg('m-cipher', {}, { messageStubType: 2 }),
      upsertMsg('m-futureproof', {}, { messageStubType: 3 }),
      upsertMsg('m-stub-unknown', {}, { messageStubType: 999 }),
    ],
  });
  expect(h.saved.map(row => row.id))
    .toEqual(['m-cipher', 'm-futureproof', 'm-stub-unknown']);
  expect(messageFailureEvidencePath())
    .toBe(path.join(dir, 'unrecognized-marker-failures.jsonl'));

  // 未知编辑：update.update.messageTimestamp 为次日编辑
  // 时间，标记仍绑原流水行当日；editTimestamp 记编辑时间。
  const editDayTs = Math.floor(at('17:00:00') / 1000) + 86400;
  const unknown = editUpdate('msg-orig', { futureA: { x: 1 } });
  unknown.update.messageTimestamp = editDayTs;
  await h.methods.handleMessageUpdate.call(h.ctx, [unknown]);
  const marker = h.saved.at(-1);
  expect(marker.timestamp).toBe(at('17:00:00'));
  expect(marker.raw.editTimestamp).toBe(editDayTs * 1000);
  expect(marker.raw.originalTimestamp).toBe(at('17:00:00'));
});

test('R10-P1-1 known leaf closed set complete, derived non-text equals legacy 20, accompanying keys still text', async () => {
  const legacy20 = [
    'audioMessage', 'stickerMessage', 'reactionMessage',
    'senderKeyDistributionMessage', 'liveLocationMessage',
    'imageMessage', 'videoMessage', 'documentMessage',
    'locationMessage', 'contactMessage', 'contactsArrayMessage',
    'pollCreationMessage', 'pollCreationMessageV2',
    'pollCreationMessageV3', 'productMessage', 'orderMessage',
    'invoiceMessage', 'buttonsMessage', 'listMessage',
    'templateMessage',
  ];
  expect(KNOWN_WHATSAPP_LEAF_KEYS.size).toBe(25);
  for (const key of [...legacy20, 'conversation', 'extendedTextMessage',
    'protocolMessage', 'pollUpdateMessage', 'messageContextInfo']) {
    expect(KNOWN_WHATSAPP_LEAF_KEYS.has(key)).toBe(true);
  }
  const derived = [...KNOWN_WHATSAPP_LEAF_KEYS].filter(type =>
    !['conversation', 'extendedTextMessage', 'protocolMessage',
      'pollUpdateMessage', 'messageContextInfo'].includes(type));
  expect(new Set(derived)).toEqual(new Set(legacy20));
  // 正文 + 常见伴随键正例仍判 text。
  expect(classifyWhatsAppTextExtraction({
    conversation: '补读5天', messageContextInfo: {},
  })).toMatchObject({ status: 'text', text: '补读5天' });
  expect(classifyWhatsAppTextExtraction({
    conversation: '补读5天', senderKeyDistributionMessage: {},
  }).status).toBe('text');
  expect(classifyWhatsAppTextExtraction({
    extendedTextMessage: { text: '补读5天' },
    messageContextInfo: {}, senderKeyDistributionMessage: {},
  }).status).toBe('text');
  expect(classifyWhatsAppTextExtraction({
    ephemeralMessage: { message: {
      conversation: '补读5天', messageContextInfo: {},
    } },
  }).status).toBe('text');
  expect(classifyWhatsAppTextExtraction({
    viewOnceMessage: { message: {
      imageMessage: { caption: '补读5天' }, messageContextInfo: {},
    } },
  })).toMatchObject({ status: 'text', text: '补读5天' });
});

test('R10-P1-2 repository rejection skips orchestrator, editHash binds version A-B-A; R9-P1-2 orchestrator/save failure gate-visible', async () => {
  const rejected = mapperHarness({
    saveResult: { rejectedEdits: [{ id: 'msg-orig', reason: 'stale_or_replayed_edit' }] },
  });
  await rejected.methods.handleMessageUpdate.call(rejected.ctx, [
    editUpdate('msg-orig', { conversation: '补读3天' },
      { timestampMs: at('18:00:00') }),
  ]);
  expect(rejected.emitted).toEqual([]);

  const h = mapperHarness();
  const base = at('18:00:00');
  await h.methods.handleMessageUpdate.call(h.ctx, [
    editUpdate('msg-orig', { conversation: '补读5天' }, { timestampMs: base }),
    editUpdate('msg-orig', { conversation: '补读3天' }, { timestampMs: base + 1000 }),
    editUpdate('msg-orig', { conversation: '补读5天' }, { timestampMs: base + 2000 }),
    editUpdate('msg-orig', { conversation: '补读5天' }, { timestampMs: base + 2000 }),
  ]);
  const hashes = h.saved.map(row => row.raw.editHash);
  expect(new Set(hashes.slice(0, 3)).size).toBe(3);
  expect(hashes[3]).toBe(hashes[2]);
  expect(h.saved.map(row => row.raw.editTimestamp))
    .toEqual([base, base + 1000, base + 2000, base + 2000]);

  // 保存成功、编排器失败：上抛带码 + gate 可见证据。
  const orchFail = mapperHarness({ emitThrows: true });
  await expect(orchFail.methods.handleMessageUpdate.call(orchFail.ctx, [
    editUpdate('msg-orig', { conversation: '补读3天' },
      { timestampMs: base + 3000 }),
  ])).rejects.toMatchObject({ code: 'EDIT_ORCHESTRATOR_FAILED' });
  let evidence = await fs.readFile(messageFailureEvidencePath(), 'utf8');
  expect(evidence).toContain('edit_orchestrator_failed');
  seedUnrecorded();
  expect((await messageEvents()).coverage.messagesUnavailable).toBe(true);

  // 编辑保存失败（有正文与无正文参数化）：证据落盘。
  await fs.rm(messageFailureEvidencePath(), { force: true });
  for (const editedMessage of [{ conversation: '补读3天' }, { imageMessage: {} }]) {
    const saveFail = mapperHarness({ failSaveFor: row => row.id === 'msg-orig' });
    await expect(saveFail.methods.handleMessageUpdate.call(saveFail.ctx, [
      editUpdate('msg-orig', editedMessage, { timestampMs: base + 4000 }),
    ])).rejects.toMatchObject({ code: 'EDIT_MESSAGE_SAVE_FAILED' });
    expect(saveFail.emitted).toEqual([]);
  }
  evidence = await fs.readFile(messageFailureEvidencePath(), 'utf8');
  expect(evidence.match(/edit_message_save_failed/gu)).toHaveLength(2);
});

test('P1-N2 precise REQUIRES_ADMIN, other-source adjustment does not widen eligibility, admin partial then non-admin continues', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  users[0].unreadDays = 1;
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:aaaaaaaaaaaaaaaa`]:
      terminalEntry(event.eventId, {
        dispositionId: 'source-ref-r10', memberConfirmation: true,
        unresolvedMemberRef: 'aaaaaaaaaaaaaaaa',
        boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
      }),
    // 其他来源的管理员 adjustment：不得计入本来源已冲销
    // 或 adminPartialReversed 资格。
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:cccccccccccccccc`]:
      terminalEntry(event.eventId, {
        dispositionId: 'other-adj-r10', memberConfirmation: true,
        unresolvedMemberRef: 'cccccccccccccccc',
        linkedDispositionId: 'other-source-r10',
        approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
        correctionDays: 5,
        formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
        formulaText: '未读1+5=6',
        previousState: { unreadDays: 1 }, nextState: { unreadDays: 6 },
        boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
      }),
  });
  const direct = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 3 },
    correctionDays: 2,
    formula: { previousUnreadDays: 1, completedDays: 2, nextUnreadDays: 3, kind: 'adjustment' },
    formulaText: '未读1+2=3', reason: '合成非管理员直冲',
    approvalBasis: 'designated_handler',
    linkedDispositionId: 'source-ref-r10',
  });
  expect(direct.status).toBe(409);
  expect(direct.body.code).toBe('MUSE_DISPOSITION_ADJUSTMENT_REQUIRES_ADMIN');
  expect(users[0].unreadDays).toBe(1);

  // 可见正例：管理员部分冲销后非管理员续冲剩余。
  await seedPartition({});
  users[0].unreadDays = 6;
  seedUnrecorded();
  const event2 = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event2.eventId));
  expect(created.status).toBe(201);
  const sourceId = created.body.disposition.dispositionId;
  const adj = (prev, days, basis, reason) => ({
    groupId: G1, date: DATE, eventId: event2.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: prev + days },
    correctionDays: days,
    formula: { previousUnreadDays: prev, completedDays: days, nextUnreadDays: prev + days, kind: 'adjustment' },
    formulaText: `未读${prev}+${days}=${prev + days}`, reason,
    approvalBasis: basis,
    ...(basis === 'admin_approved' ? { approvalNote: ADMIN_NOTE } : {}),
    linkedDispositionId: sourceId,
  });
  expect((await postDisposition(adj(1, 2, 'admin_approved', '合成管理员部分冲销'))).status)
    .toBe(201);
  expect(users[0].unreadDays).toBe(3);
  expect((await postDisposition(adj(3, 3, 'designated_handler', '合成非管理员续冲剩余'))).status)
    .toBe(201);
  expect(users[0].unreadDays).toBe(6);
});

test('R6-P1-1 deferred shadowed legacy resubmit idempotent after auto-ref; different ref short note rejected', async () => {
  seedUnrecorded();
  auditByGroup[G1][0] = {
    ...auditByGroup[G1][0], userId: null,
    details: {
      saved: 0,
      results: [{ userName: 'Unknown Proxy', reason: 'invalid_date', date: '2027-27-31' }],
    },
  };
  const event = (await messageEvents()).events[0];
  expect(event.memberIdentityUncertain).toBe(true);
  expect(event.unresolvedMemberRefs).toHaveLength(1);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId, {
      approvalNote: '群批复', reason: '合成补登记',
      formulaText: '未读6−5=1', memberConfirmation: true,
    }),
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'partition-stale-r10',
      boundMessageVersion: 'stale-version-r10', boundMessageVersionEra: 4,
    }),
  });
  const body = correctionBody(event.eventId, {
    registerOnly: true, memberConfirmation: true,
    approvalBasis: 'admin_approved', approvalNote: '群批复',
    reason: '合成补登记',
  });
  delete body.action;
  delete body.payload;
  const res = await postDisposition(body);
  expect(res.status).toBe(200);
  expect(res.body.idempotent).toBe(true);
  expect(res.body.disposition.dispositionId).toBe('legacy-reg-1');
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(users[0].unreadDays).toBe(6);

  // 异 ref 历史条目不产生豁免：短说明新执行 400。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:bbbbbbbbbbbbbbbb`]:
      terminalEntry(event.eventId, {
        dispositionId: 'ref-b-r10', memberConfirmation: true,
        approvalBasis: 'admin_approved', approvalNote: '群批复',
        reason: '合成确认', unresolvedMemberRef: 'bbbbbbbbbbbbbbbb',
        boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
      }),
  });
  const denied = await postDisposition(correctionBody(event.eventId, {
    memberConfirmation: true,
    unresolvedMemberRef: event.unresolvedMemberRefs[0],
    approvalBasis: 'admin_approved', approvalNote: '群批复',
    reason: '合成确认',
  }));
  expect(denied.status).toBe(400);
  expect(denied.body.code).toBe('INVALID_DISPOSITION_PAYLOAD');
  expect(denied.body.error).toMatch(/批准出处/);
  expect(users[0].unreadDays).toBe(6);
});

test('R9-P1-3 real detector multi-decision zero-balance audit carries rowKey/line and gate duplicate', async () => {
  const { detectAndSave } = await import('../../../backend/checkin-detector.js');
  const { buildUserLookupMap } = await import('../../../api/_lib/user-mapping.js');
  users[0].unreadDays = 0;
  const text = '全部补完\n今日已读完成';
  const result = await detectAndSave(
    {
      id: 'msg-syn-1', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: text, timestamp: at('17:00:00'),
    },
    { enabled: true, monitoredGroups: [G1], maxUnreadDays: 7, resetHour: 4, resetMinute: 5 },
    db, buildUserLookupMap(users),
  );
  expect(result.idempotentIgnoredDecisions.length).toBeGreaterThanOrEqual(2);
  for (const decision of result.idempotentIgnoredDecisions) {
    expect(decision.rowKey).toMatch(/^[a-f0-9]{16}#[1-9]\d*$/);
  }
  expect(result.results.length).toBeGreaterThanOrEqual(2);
  for (const row of result.results) {
    expect(typeof row.line).toBe('string');
    expect(row.line.trim().length).toBeGreaterThan(0);
  }
  // 真实 detector 产出的审计对象原样进 gate。
  seedUnrecorded();
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: text };
  auditByGroup[G1] = [{
    id: 'a-zero-r10', createdAt: `${DATE}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: 'msg-syn-1',
    result: 'processed', reason: 'idempotent_zero_balance',
    userId: 'u1', rawText: text,
    details: {
      saved: 0, results: result.results,
      idempotentIgnoredDecisions: result.idempotentIgnoredDecisions,
      rawTextHash: createHash('sha256').update(text).digest('hex'),
    },
  }];
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
});

test('R7-P1-1/第7项 inventory raw JSON fields and compare script desensitized', async () => {
  const { execFileSync } = await import('node:child_process');
  await seedPartition({
    [`2026-12-31|${G1}|msg:aaaaaaaaaaaaaaaa`]: legacyRegisterEntry(
      'msg:aaaaaaaaaaaaaaaa', { date: '2026-12-31' },
    ),
    [`2026-12-31|${G1}|msg:bbbbbbbbbbbbbbbb`]: legacyRegisterEntry(
      'msg:bbbbbbbbbbbbbbbb', { date: '2026-12-31', userId: null },
    ),
  });
  const env = {
    ...process.env, DATA_DIR: dir,
    INVENTORY_EXECUTOR: 'synthetic-executor',
    EVIDENCE_EXECUTOR: 'synthetic-executor',
    SNAPSHOT_AT: '2027-01-01T20:00:00+08:00',
    SCRIPT_COMMIT: 'synthetic-commit',
  };
  for (const args of [[], ['--date=2026-12-31']]) {
    const out = execFileSync(process.execPath, [
      'scripts/muse-legacy-inventory.mjs', ...args,
    ], { cwd: process.cwd(), encoding: 'utf8', env });
    const parsed = JSON.parse(out);
    expect(parsed.entries).toBe(2);
    expect(parsed.registerOnlyNoVersion).toBe(2);
    expect(parsed.registerOnlyNoVersionNoUserId).toBe(1);
    expect(parsed.registerOnlyNoVersionWithUserId).toBe(1);
    expect(parsed.registerOnlyNoVersionThreeSegmentKey).toBe(2);
    expect(parsed.byApprovalBasis).toEqual({ admin_approved: 2 });
    expect(parsed.byClassification).toEqual({ unrecorded_invalid_date: 2 });
    expect(parsed.previousNextStateNull).toBe(2);
    expect(parsed.executor).toBe('synthetic-executor');
    expect(parsed.snapshotAt).toBe('2027-01-01T20:00:00+08:00');
    expect(parsed.scriptCommit).toBe('synthetic-commit');
    expect(out).not.toContain(G1);
    expect(out).not.toContain('msg:aaaa');
    expect(out).not.toContain('合成管理员');
  }
  const getFile = path.join(dir, 'message-events-get.json');
  await fs.writeFile(getFile, JSON.stringify({
    events: [{
      eventId: 'msg:aaaaaaaaaaaaaaaa',
      classification: 'unrecorded_invalid_date',
      memberUserIds: ['u1'], unresolvedMemberCount: 0, handled: true,
    }],
    summary: {
      gate: { balanced: true }, identityUncertainBlocking: 0,
      unhandledUnrecorded: 0, totalReceived: 1,
    },
  }));
  const compareOut = execFileSync(process.execPath, [
    'scripts/muse-legacy-evidence-compare.mjs',
    '--date=2026-12-31', `--get=${getFile}`,
  ], { cwd: process.cwd(), encoding: 'utf8', env });
  const compare = JSON.parse(compareOut);
  expect(compare.registerOnlyNoVersionRows).toBe(2);
  expect(compare.rows.filter(row => row.eventIdMatchesCurrentGet))
    .toHaveLength(1);
  expect(compare.rows.find(row => row.eventIdMatchesCurrentGet))
    .toMatchObject({
      hasUserId: true, currentClassification: 'unrecorded_invalid_date',
      memberContainsRegisteredUserId: true,
      unresolvedMemberCount: 0, handled: true,
    });
  expect(compare.global).toMatchObject({
    balanced: true, identityUncertainBlocking: 0,
  });
  expect(compareOut).not.toContain('msg:aaaa');
  expect(compareOut).not.toContain(G1);
  expect(compareOut).not.toContain('合成管理员');
});
