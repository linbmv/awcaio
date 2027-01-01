// 双模复核第二轮整改合成测试：高定级 P0/P1 逐项。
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
  acquireDispositionExecutionLock, appendSnippetAccessAudit,
  buildMuseRouter, pruneDispositionLedgers, pruneSnippetAccessAudit,
} from '../../../backend/routes/muse.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';
import { parseMessage, extractCheckinEvents } from '../../../backend/checkin-detector.js';
import { buildPendingSnippet } from '../../../backend/domain/checkin/pending-snippet.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
let dir, app, db, chiefToken, sendStats;
let messagesByGroup, inboxByGroup, auditByGroup, users, recordsByGroup;

const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });
const at = time => Date.parse(`${DATE}T${time}+08:00`);
const partitionFile = groupId => path.join(
  dir,
  `muse-message-dispositions.${createHash('sha256').update(groupId).digest('hex').slice(0, 16)}.json`,
);
const legacyFile = () => path.join(dir, 'muse-message-dispositions.json');

async function messageEvents(groupId = G1) {
  const res = await request(app).get('/api/muse/message-events')
    .query({ groupId, date: DATE }).set(auth(chiefToken));
  expect(res.status).toBe(200);
  return res.body;
}
async function readiness(groupId = G1) {
  const res = await request(app).get('/api/muse/statistics/readiness')
    .query({ groupId }).set(auth(chiefToken));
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
  const currentNow = new Date(`${DATE}T23:35:00+08:00`);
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
  app = express();
  app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.use('/api/muse', buildMuseRouter({
    db,
    schedulerRegistry: { getTask: jest.fn(id => ({ id, enabled: true, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null })) },
    notify: jest.fn(async () => {}),
    getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send', lastError: null, reconnectAttempts: 0 }),
    getDiagnostics: async () => ({ dayHealth: { totalRecords: 0, consistencyIssues: [] } }),
    fetchPreview: async ({ groupId }) => ({
      text: `synthetic stats ${groupId}`,
      snapshot: { groupId, memberCount: 1, syncedAt: currentNow.toISOString() },
      mentionableUsers: [],
      summary: {},
    }),
    sendStats,
    nowProvider: () => currentNow,
    listAuditLogs: jest.fn(async ({ groupId, date }) => (date === DATE ? (auditByGroup[groupId] || []) : [])),
  }));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message, code: error.code }));
  const res = await request(app).post('/api/auth/tokens').set('Authorization', admin())
    .send({
      name: 'synthetic-chief', role: 'muse', permissions: ['read', 'write'],
      scope: { allowDiagnostics: true, allowReadingStateWrite: true, allowAdminApprovalProxy: true },
    });
  expect(res.status).toBe(200);
  chiefToken = res.body.token;
});
afterEach(async () => {
  delete process.env.DATA_DIR;
  delete process.env.MUSE_ROLE_ENABLED;
  delete process.env.MUSE_STATS_SEND_MODE;
  await fs.rm(dir, { recursive: true, force: true });
});

test('C-P0-4 proxy sender not in member set; sender correction rejected', async () => {
  // 发送者 u1 代报 u1b：成员集合只有 u1b，修 u1 被拒。
  seedUnrecorded({ auditUserId: 'u1b' });
  const event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1b']);
  const wrong = await postDisposition(correctionBody(event.eventId));
  expect(wrong.status).toBe(409);
  expect(wrong.body.code).toBe('MUSE_DISPOSITION_MEMBER_MISMATCH');
  expect(users[0].unreadDays).toBe(6);
  const right = await postDisposition(correctionBody(event.eventId, {
    userId: 'u1b', payload: { unreadDays: 1 }, correctionDays: 3, formulaText: '未读4−3=1',
  }));
  expect(right.status).toBe(201);
  expect(users[1].unreadDays).toBe(1);
});

test('C-P0-4 unresolved member identity-uncertain blocks gate until admin-confirmed disposition', async () => {
  seedUnrecorded({ auditUserId: null });
  auditByGroup[G1][0].details.results = [{
    success: false, saved: false, reason: 'invalid_date',
    date: '2027-27-31', userName: 'Synthetic Unknown Person',
  }];
  const event = (await messageEvents()).events[0];
  expect(event.memberIdentityUncertain).toBe(true);
  expect(event.identityUncertainBlocking).toBe(true);
  expect((await messageEvents()).summary.gate.balanced).toBe(false);
  // 无 userId 事件级终态不得通配未解析成员。
  const eventLevel = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId,
    dispositionType: 'dismissed', reason: '合成确认非汇报',
    approvalBasis: 'standing_authorization',
  });
  expect(eventLevel.status).toBe(409);
  expect(eventLevel.body.code).toBe('MUSE_DISPOSITION_MEMBER_REQUIRED');
  // 管理员确认成员后处置解除阻塞。
  const confirmed = await postDisposition(correctionBody(event.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成确认成员身份',
  }));
  expect(confirmed.status).toBe(201);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
});

test('C-P0-4 no-userId terminal does not wildcard multi-member event', async () => {
  messagesByGroup[G1] = [{
    id: 'msg-syn-multi', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成代打卡汇报', timestamp: at('17:00:00'),
  }];
  inboxByGroup[G1] = [
    { id: 'inbox-m1', groupId: G1, date: DATE, status: 'pending', type: 'pending_review', reason: 'ambiguous', messageId: 'msg-syn-multi', userId: 'u1' },
    { id: 'inbox-m2', groupId: G1, date: DATE, status: 'pending', type: 'pending_review', reason: 'ambiguous', messageId: 'msg-syn-multi', userId: 'u1b' },
  ];
  const event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1', 'u1b']);
  // 预置一条无 userId 版本匹配终态（旧通配形态）：不得 handled。
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}|*`]: {
        dispositionId: 'wildcard', eventId: event.eventId, groupId: G1,
        date: DATE, userId: null, classification: event.classification,
        boundMessageVersion: event.messageVersion,
        dispositionType: 'dismissed', status: 'handled',
        stateApplied: false, reason: '合成旧通配', approvalBasis: 'standing_authorization',
        handledBy: 'synthetic-chief', handledAt: `${DATE}T15:00:00.000Z`,
        claimedAt: `${DATE}T15:00:00.000Z`, fingerprint: 'wildcard-fp', history: [],
      },
    },
  }));
  const after = await messageEvents();
  expect(after.events[0].handled).toBe(false);
  expect(after.summary.gate.balanced).toBe(false);
});

test('legacy three-segment terminal: equivalent resubmit idempotent, state command zero calls', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  // 旧三段键 + 旧 fingerprint 口径的已登记等价物（2026-12-31 形态）。
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}`]: {
        dispositionId: 'legacy-1', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
        dispositionType: 'corrected', status: 'handled', registerOnly: false,
        action: body.action, payload: body.payload,
        correctionDays: body.correctionDays, formulaText: body.formulaText,
        reason: body.reason, approvalBasis: body.approvalBasis,
        approvalNote: null, handledBy: 'synthetic-chief',
        handledAt: `${DATE}T15:35:00.000Z`, claimedAt: `${DATE}T15:35:00.000Z`,
        claimNonce: 'legacy-nonce', stateApplied: true,
        auditEntryId: 'au-legacy', fingerprint: 'legacy-old-fingerprint', history: [],
      },
    },
  }));
  users[0].unreadDays = 1; // 旧修正已生效
  const res = await postDisposition(body);
  expect(res.status).toBe(200);
  expect(res.body.idempotent).toBe(true);
  expect(db.modifyUser).not.toHaveBeenCalled();
  // 改参同样查到旧终态冲突，不重执行。
  const different = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 0 }, correctionDays: 6, formulaText: '未读6−6=0',
  }));
  expect(different.status).toBe(409);
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('legacy three-segment applying/uncertain blocks takeover idempotently', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}`]: {
        dispositionId: 'legacy-uncertain', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
        dispositionType: 'corrected', status: 'uncertain',
        executionStage: 'state_executing', stateCommandRequired: true,
        registerOnly: false, action: body.action, payload: body.payload,
        correctionDays: body.correctionDays, formulaText: body.formulaText,
        formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
        reason: body.reason, approvalBasis: body.approvalBasis,
        handledBy: 'synthetic-chief', handledAt: null,
        claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
        claimNonce: 'legacy-nonce', claimReleased: true, executionVersion: 1,
        stateApplied: false, fingerprint: 'legacy-old-fingerprint', history: [],
      },
    },
  }));
  users[0].unreadDays = 0; // 状态已变、无凭证
  const res = await postDisposition(body);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('C-P0-1 stale stateApplied edited to non_report blocks gate until re-disposition', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  expect(users[0].unreadDays).toBe(1);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
  // 编辑成闲聊 non_report：旧修正残留，独立阻塞。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '大家晚上好' };
  auditByGroup[G1] = [{
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  }];
  const after = await messageEvents();
  expect(after.events[0].classification).toBe('non_report');
  expect(after.events[0].staleStateAppliedBlocking).toBe(true);
  expect(after.summary.staleStateAppliedBlocking).toBe(1);
  expect(after.summary.gate.balanced).toBe(false);
  // 发送被挡。
  const ready = await readiness();
  const send = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken))
    .send({ groupId: G1, previewHash: ready.previewHash, dataRevision: ready.dataRevision });
  expect(send.status).toBe(409);
  expect(sendStats).not.toHaveBeenCalled();
  // adjustment 冲销重处置解除阻塞（关联 stale 旧修正）。
  const reversed = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 6 }, correctionDays: 5, formulaText: null,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    reason: '合成编辑后冲销旧修正',
  }));
  expect(reversed.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
});

test('C-P0-2 credential query failure is uncertain, never balance-inferred not-executed', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}|u:u1`]: {
        dispositionId: 'seed-uncertain', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
        dispositionType: 'corrected', status: 'uncertain',
        executionStage: 'state_executing', stateCommandRequired: true,
        registerOnly: false, action: body.action, payload: body.payload,
        correctionDays: body.correctionDays, formulaText: body.formulaText,
        formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
        reason: body.reason, approvalBasis: body.approvalBasis,
        handledBy: 'synthetic-chief', handledAt: null,
        claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
        claimNonce: 'seed-nonce', claimReleased: true, executionVersion: 1,
        stateApplied: false, fingerprint: 'seed-fp', history: [],
      },
    },
  }));
  // 余额恰回修正前 6，但凭证查询失败：不得推断未执行。
  db.listReadingStateEvents.mockRejectedValue(new Error('synthetic query down'));
  const res = await postDisposition(body);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('C-P0-6 previewHash binds dataRevision; stale hash and revision rejected', async () => {
  const ready = await readiness();
  expect(ready.ready).toBe(true);
  expect(ready.dataRevision).toMatch(/^[a-f0-9]{64}$/u);
  // 数据变化但文本不变（成员状态变化）：旧 hash 发送被拒。
  users[0].unreadDays = 5;
  const staleSend = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken))
    .send({ groupId: G1, previewHash: ready.previewHash, dataRevision: ready.dataRevision });
  expect(staleSend.status).toBe(409);
  expect(sendStats).not.toHaveBeenCalled();
  // 重取后带 revision 发送成功。
  const fresh = await readiness();
  const sent = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken))
    .send({ groupId: G1, previewHash: fresh.previewHash, dataRevision: fresh.dataRevision });
  expect(sent.status).toBe(200);
  expect(sendStats).toHaveBeenCalledTimes(1);
});

test('C-P0-7 malformed message element and config failure fail closed', async () => {
  messagesByGroup[G1] = [{}];
  const badElement = await messageEvents();
  expect(badElement.coverage.messagesUnavailable).toBe(true);
  expect(badElement.coverage.complete).toBe(false);
  expect(badElement.summary.gate.balanced).toBe(false);
  messagesByGroup[G1] = [[{ id: 'nested' }]];
  expect((await messageEvents()).coverage.messagesUnavailable).toBe(true);
  messagesByGroup[G1] = [];
  db.getConfig.mockRejectedValue(new Error('synthetic config down'));
  const configDown = await messageEvents();
  expect(configDown.coverage.configUnavailable).toBe(true);
  expect(configDown.coverage.complete).toBe(false);
  db.getConfig.mockResolvedValue(null);
  expect((await messageEvents()).coverage.configUnavailable).toBe(true);
});

test('B-P1-1 alternative days repeated verb and no-question go to review', () => {
  for (const text of ['补了2天，还是补了3天？', '补了2天，还是3天', '补了2天还是补了3天']) {
    const parsed = parseMessage(text, {});
    expect(parsed.needsAdminReview).toBe(true);
    expect(parsed.reviewReasons).toContain('ambiguous_fallback_days');
  }
  const same = parseMessage('补了2天，还是2天？', {});
  expect(same.needsAdminReview).toBe(false);
  expect(same.days).toBe(2);
});

test('B-P1-2 detector persists zero-balance decision shape', async () => {
  const user = {
    id: 'u1', name: 'Synthetic User A', primaryGroupId: G1,
    unreadDays: 0, isRead: true, frozen: false,
    whatsapp_contact_id: '10000000001@s.whatsapp.net',
  };
  const stubDb = {
    getUserById: async () => user,
    getCheckinRecords: async () => [],
    listReadingStateEvents: async () => [],
    getUsers: async () => [user],
  };
  const userMap = new Map([['10000000001@s.whatsapp.net', [user]]]);
  const events = await extractCheckinEvents(
    {
      id: 'msg-zero', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: user.name },
      message: '全部补完', timestamp: at('17:00:00'),
    },
    { monitoredGroups: [G1] }, stubDb, userMap,
  );
  expect(events).toHaveLength(0);
  expect(events.idempotentIgnoredDecisions).toEqual([{
    userId: 'u1', balance: 0, businessDate: DATE, kind: 'all_catch_up',
    rowKey: expect.stringMatching(/^[a-f0-9]{16}#1$/u),
  }]);
});

test('messageVersion is HMAC opaque and textLength not exposed', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  expect(event).not.toHaveProperty('textLength');
  expect(event.messageVersion).toMatch(/^[a-f0-9]{32}$/u);
  const unsalted = createHash('sha256').update(JSON.stringify({
    textHash: createHash('sha256').update('合成补读汇报').digest('hex'),
  })).digest('hex').slice(0, 32);
  expect(event.messageVersion).not.toBe(unsalted);
});

test('S-P1-3 snippet audit bad entry fail-closed, file preserved', async () => {
  const auditPath = path.join(dir, 'muse-pending-snippet-access.json');
  const malformed = JSON.stringify({
    version: 1,
    entries: [
      { accessedAt: `${DATE}T10:00:00.000Z`, groupId: G1, date: DATE, eventIds: ['msg:abc'], count: 1 },
      { accessedAt: 'not-a-date', groupId: G1, eventIds: [] },
    ],
  });
  await fs.writeFile(auditPath, malformed);
  await expect(appendSnippetAccessAudit({
    accessedBy: 'synthetic', groupId: G1, date: DATE,
    eventIds: ['msg:def'], now: new Date(),
  })).rejects.toMatchObject({ code: 'SNIPPET_ACCESS_LEDGER_MALFORMED' });
  expect(await fs.readFile(auditPath, 'utf8')).toBe(malformed);
  await expect(pruneSnippetAccessAudit({ now: new Date() }))
    .rejects.toMatchObject({ code: 'SNIPPET_ACCESS_LEDGER_MALFORMED' });
  expect(await fs.readFile(auditPath, 'utf8')).toBe(malformed);
});

test('C-P0-5 backfill zero rejected; unlinked adjustment rejected', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const zero = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 6 }, correctionDays: 0, formulaText: null,
    formula: { previousUnreadDays: 6, completedDays: 0, nextUnreadDays: 6, kind: 'backfill' },
  }));
  expect(zero.status).toBe(400);
  const unlinked = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 7 }, correctionDays: 1, formulaText: null,
    formula: { previousUnreadDays: 6, completedDays: 1, nextUnreadDays: 7, kind: 'adjustment' },
  }));
  expect(unlinked.status).toBe(409);
  expect(unlinked.body.code).toBe('MUSE_DISPOSITION_ADJUSTMENT_UNLINKED');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('C-P1-1 uncertain takeover verified-not-executed rechecks business state', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}|u:u1`]: {
        dispositionId: 'seed-uncertain', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
        dispositionType: 'corrected', status: 'uncertain',
        executionStage: 'state_executing', stateCommandRequired: true,
        registerOnly: false, action: body.action, payload: body.payload,
        correctionDays: body.correctionDays, formulaText: body.formulaText,
        formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
        reason: body.reason, approvalBasis: body.approvalBasis,
        handledBy: 'synthetic-chief', handledAt: null,
        claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
        claimNonce: 'seed-nonce', claimReleased: true, executionVersion: 1,
        stateApplied: false,
        executionIntent: { credentialAtomic: true, executionId: 'seed-uncertain' },
        fingerprint: createHash('sha256').update(JSON.stringify({
          groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
          action: body.action, payload: body.payload,
          correctionDays: body.correctionDays, formulaText: body.formulaText,
          reason: body.reason, approvalBasis: body.approvalBasis,
          approvalNote: null, registerOnly: false, dispositionType: 'corrected',
        })).digest('hex'),
        history: [],
      },
    },
  }));
  // 原执行未生效（余额仍 6、凭证查询成功无凭证），但成员已
  // 正常入账：接管重执行前业务复核拒绝重复修正。
  recordsByGroup[G1] = [{
    id: 'r-1', userId: 'u1', chatId: G1, date: DATE, days: 5,
    messageId: 'msg-syn-1', timestamp: at('17:05:00'),
  }];
  const res = await postDisposition(body);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_NOT_REQUIRED');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('audit_pending after edit can complete audit, then stale blocks', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  let auditDown = true;
  const originalAudit = db.appendReadingStateAuditEntry.getMockImplementation();
  db.appendReadingStateAuditEntry.mockImplementation(async audit => {
    if (auditDown && String(audit.action).startsWith('message_disposition_')) {
      auditDown = false;
      throw new Error('audit down');
    }
    return originalAudit(audit);
  });
  const first = await postDisposition(correctionBody(event.eventId));
  expect(first.status).toBe(503);
  expect(first.body.code).toBe('MUSE_DISPOSITION_AUDIT_PENDING');
  expect(users[0].unreadDays).toBe(1);
  // 编辑成闲聊后同参重试：补审计落终态，stale 独立阻塞。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '大家晚上好' };
  auditByGroup[G1] = [{
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  }];
  const retried = await postDisposition(correctionBody(event.eventId));
  expect(retried.status).toBe(200);
  expect(retried.body.disposition.status).toBe('handled');
  const after = await messageEvents();
  expect(after.events[0].staleStateAppliedBlocking).toBe(true);
  expect(after.summary.gate.balanced).toBe(false);
  expect(db.modifyUser).toHaveBeenCalledTimes(1);
});

test('C-P1-3 legacy migration marker stops online legacy reads; corrupt legacy only blocks unmigrated', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.legacyMigrationComplete).toBe(true);
  // 旧文件整体损坏：已迁移 G1 不受影响，未迁移 G2 fail-closed。
  await fs.writeFile(legacyFile(), '{corrupt');
  const g1 = await messageEvents(G1);
  expect(g1.coverage.complete).toBe(true);
  expect(g1.summary.gate.balanced).toBe(true);
  const g2 = await messageEvents(G2);
  expect(g2.coverage.dispositionsUnavailable).toBe(true);
  expect(g2.coverage.complete).toBe(false);
  // 分区内容为 JSON null 是损坏不是空账本。
  await fs.writeFile(partitionFile(G2), 'null');
  await fs.rm(legacyFile());
  const g2Null = await messageEvents(G2);
  expect(g2Null.coverage.dispositionsUnavailable).toBe(true);
});

test('C-P1-5 quarantined/attempts cleanup independent expiry and write-back', async () => {
  const old = new Date(Date.parse(`${DATE}T00:00:00Z`) - 400 * 24 * 60 * 60 * 1000).toISOString();
  const recent = `${DATE}T10:00:00.000Z`;
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [`${DATE}|${G1}|msg:2222222222222222|u:u1`]: {
        dispositionId: 'recent', status: 'handled', groupId: G1, date: DATE,
        eventId: 'msg:2222222222222222', handledAt: recent, history: [],
        attempts: [
          { handledBy: 'synthetic', claimedAt: old, outcome: 'failed', finishedAt: old },
          { handledBy: 'synthetic', claimedAt: recent, outcome: 'handled', finishedAt: recent },
        ],
      },
    },
    quarantined: [{
      key: `2025-01-01|${G1}|msg:1111111111111111|u:u1`,
      entry: { dispositionId: 'old-q', status: 'uncertain', handledAt: old },
      quarantinedAt: recent, quarantineReason: 'uncertain_expired',
      expiresAt: old,
    }],
  }));
  const result = await pruneDispositionLedgers({ now: new Date(`${DATE}T23:35:00+08:00`) });
  expect(result.removed).toBeGreaterThanOrEqual(2);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.groupId).toBe(G1);
  expect(partition.legacyMigrationComplete).toBe(true);
  expect(partition.quarantined).toBeUndefined();
  const entry = partition.entries[`${DATE}|${G1}|msg:2222222222222222|u:u1`];
  expect(entry.attempts).toHaveLength(1);
  expect(entry.attempts[0].claimedAt).toBe(recent);
});

test('C-P0-3 disposition execution lock serializes takeover', async () => {
  const releaseA = await acquireDispositionExecutionLock(G1);
  expect(releaseA).toBeTruthy();
  let bAcquired = false;
  const bPromise = acquireDispositionExecutionLock(G1).then(release => {
    bAcquired = true;
    return release;
  });
  await new Promise(resolve => { setTimeout(resolve, 30); });
  expect(bAcquired).toBe(false);
  releaseA();
  const releaseB = await bPromise;
  expect(bAcquired).toBe(true);
  releaseB();
  // 超时放弃排队不堵后续。
  const releaseC = await acquireDispositionExecutionLock(G1);
  const timedOut = await acquireDispositionExecutionLock(G1, { timeoutMs: 20 });
  expect(timedOut).toBeNull();
  releaseC();
  const releaseD = await acquireDispositionExecutionLock(G1, { timeoutMs: 100 });
  expect(releaseD).toBeTruthy();
  releaseD();
});

test('snippet P2 decorative-only difference returns null', () => {
  expect(buildPendingSnippet({
    classification: 'pending_review', text: '补读完成啊',
  })).toBeNull();
  expect(buildPendingSnippet({
    classification: 'pending_review', text: '补读3天完成✅',
  })).toBeNull();
});
