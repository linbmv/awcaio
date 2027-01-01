// 第三阶段合成演练：未入账处置落库、gate 由挡变通、statistics/send
// 服务端拒绝与放行、三组独立校验。全部合成数据，不含真实姓名/群ID/原文。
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
  acquireDispositionClaim, appendSnippetAccessAudit, buildMuseRouter,
  pruneSnippetAccessAudit, startSnippetAccessAuditCleanup,
} from '../../../backend/routes/muse.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const G3 = '100000000000000003@g.us';
const DATE = '2027-01-01';
let dir, app, db, chiefToken, g1Token, noWriteToken, sendStats;
let messagesByGroup, inboxByGroup, auditByGroup, users;

const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });
const at = time => Date.parse(`${DATE}T${time}+08:00`);

function unrecordedRangeMessage(id, groupId, name) {
  return {
    id, chatId: groupId,
    from: { id: '10000000001@s.whatsapp.net', name },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  };
}
function invalidDateAudit(id, groupId, messageId) {
  return {
    id, createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven', groupId,
    messageId, result: 'processed', reason: 'invalid_date',
    details: { saved: 0, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2027-27-31' }] },
  };
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dispositions-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  users = [
    { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000001@s.whatsapp.net' },
    { id: 'u2', name: 'Synthetic User B', primaryGroupId: G2, isRead: true, unreadDays: 0, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000002@s.whatsapp.net' },
    { id: 'u3', name: 'Synthetic User C', primaryGroupId: G3, isRead: false, unreadDays: 2, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000003@s.whatsapp.net' },
  ];
  messagesByGroup = { [G1]: [], [G2]: [], [G3]: [] };
  inboxByGroup = { [G1]: [], [G2]: [], [G3]: [] };
  auditByGroup = { [G1]: [], [G2]: [], [G3]: [] };
  const currentNow = new Date(`${DATE}T23:35:00+08:00`);
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [G1, G2, G3] })),
    listGroupMemberSnapshots: jest.fn(async () => [G1, G2, G3].map(groupId => ({ groupId, groupName: 'Synthetic' }))),
    listNoKeywordInbox: jest.fn(async ({ groupId }) => inboxByGroup[groupId] || []),
    getWhatsAppMessages: jest.fn(async ({ chatId }) => messagesByGroup[chatId] || []),
    getCheckinRecords: jest.fn(async ({ chatId }) => (chatId === G2
      ? [{ id: 'r-syn-1', userId: 'u2', chatId: G2, date: DATE, days: 3, messageId: 'msg-syn-recorded', timestamp: at('18:00:00') }]
      : [])),
    listReadingStateEvents: jest.fn(async () => []),
    listReadingStateAuditEntries: jest.fn(async () => []),
    modifyUser: jest.fn(async (id, transform) => {
      const user = users.find(item => item.id === id);
      const next = transform(user, { resetHour: 4, resetMinute: 5 });
      if (next) Object.assign(user, next);
      return user;
    }),
    updateUser: jest.fn(async (id, updates) => ({ ...(users.find(user => user.id === id) || {}), ...updates })),
    appendReadingStateEvent: jest.fn(async event => ({ id: 'ev-syn', ...event })),
    appendReadingStateAuditEntry: jest.fn(async audit => ({ id: 'au-syn', ...audit })),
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

  const makeToken = async (name, scope) => {
    const res = await request(app).post('/api/auth/tokens').set('Authorization', admin())
      .send({ name, role: 'muse', permissions: ['read', 'write'], scope });
    expect(res.status).toBe(200);
    return res.body.token;
  };
  chiefToken = await makeToken('synthetic-chief', {
    allowDiagnostics: true, allowReadingStateWrite: true, allowAdminApprovalProxy: true,
  });
  g1Token = await makeToken('synthetic-g1', {
    allowedGroupIds: [G1], allowDiagnostics: true, allowReadingStateWrite: true, allowAdminApprovalProxy: true,
  });
  noWriteToken = await makeToken('synthetic-readonly', {
    allowedGroupIds: [G1], allowDiagnostics: true,
  });
});
afterEach(async () => {
  delete process.env.DATA_DIR;
  delete process.env.MUSE_ROLE_ENABLED;
  delete process.env.MUSE_STATS_SEND_MODE;
  await fs.rm(dir, { recursive: true, force: true });
});

async function readinessHash(groupId, token = chiefToken) {
  const res = await request(app).get('/api/muse/statistics/readiness')
    .query({ groupId }).set(auth(token));
  expect(res.status).toBe(200);
  return res.body;
}
async function messageEvents(groupId, token = chiefToken) {
  const res = await request(app).get('/api/muse/message-events')
    .query({ groupId, date: DATE }).set(auth(token));
  expect(res.status).toBe(200);
  return res.body;
}
function seedUnrecordedG1() {
  messagesByGroup[G1] = [unrecordedRangeMessage('msg-syn-unrecorded-1', G1, 'Synthetic User A')];
  auditByGroup[G1] = [invalidDateAudit('a-syn-1', G1, 'msg-syn-unrecorded-1')];
}

test('send is server-blocked on unrecorded, disposition flips gate, re-fetched previewHash then sends', async () => {
  seedUnrecordedG1();
  const readiness = await readinessHash(G1);
  expect(readiness.ready).toBe(true);

  const blocked = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G1, previewHash: readiness.previewHash });
  expect(blocked.status).toBe(409);
  expect(blocked.body.code).toBe('MUSE_SEND_BLOCKED_UNRECORDED');
  expect(blocked.body.unhandledUnrecorded).toBe(1);
  expect(sendStats).not.toHaveBeenCalled();

  const before = await messageEvents(G1);
  expect(before.summary).toMatchObject({
    unrecordedReportLike: 1, handledUnrecorded: 0, unhandledUnrecorded: 1,
    gate: { balanced: false },
  });
  const event = before.events[0];
  expect(event.classification).toBe('unrecorded_invalid_date');
  expect(event.handled).toBe(false);
  expect(event.disposition).toBeNull();
  // 待审片段已启用：未处置未入账条目只带必要片段，短消息
  // 绝不回完整原文（Astra P0）。
  expect(event.snippet).toBe('补读');
  expect(JSON.stringify(before)).not.toContain('合成补读汇报');
  expect(JSON.stringify(before)).not.toContain('msg-syn-unrecorded-1');
  // 访问审计落账：只记 eventId，不记片段原文。
  const auditRaw = await fs.readFile(
    path.join(dir, 'muse-pending-snippet-access.json'), 'utf8',
  );
  const audit = JSON.parse(auditRaw);
  expect(audit.entries).toHaveLength(1);
  expect(audit.entries[0]).toMatchObject({
    accessedBy: 'synthetic-chief', groupId: G1, date: DATE,
    eventIds: [event.eventId], count: 1,
  });
  expect(auditRaw).not.toContain('合成补读汇报');

  const dispositionBody = {
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 1 },
    correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成不规则补读人工核对', approvalBasis: 'designated_handler',
  };
  const created = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send(dispositionBody);
  expect(created.status).toBe(201);
  expect(created.body.disposition).toMatchObject({
    eventId: event.eventId, userId: 'u1', dispositionType: 'corrected',
    status: 'handled', handled: true, registerOnly: false,
    correctionDays: 5, formulaText: '未读6−5=1',
    approvalBasis: 'designated_handler', handledBy: 'synthetic-chief',
  });
  expect(created.body.reconciliation).toMatchObject({
    unhandledUnrecorded: 0, handledUnrecorded: 1, gate: { balanced: true },
  });
  expect(users[0].unreadDays).toBe(1);
  expect(db.appendReadingStateAuditEntry).toHaveBeenCalledWith(
    expect.objectContaining({ userId: 'u1', eventId: event.eventId }),
  );

  const after = await messageEvents(G1);
  expect(after.summary.gate.balanced).toBe(true);
  expect(after.events[0].handled).toBe(true);
  expect(after.events[0].disposition.handledBy).toBe('synthetic-chief');
  // 已处置条目不再输出片段。
  expect(after.events[0]).not.toHaveProperty('snippet');

  // 处置后必须重取 readiness/previewHash 再发送，不沿用处置前 hash。
  const readinessAfter = await readinessHash(G1);
  const sent = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G1, previewHash: readinessAfter.previewHash });
  expect(sent.status).toBe(200);
  expect(sendStats).toHaveBeenCalledTimes(1);

  const eventWrites = db.appendReadingStateEvent.mock.calls.length;
  const repeat = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send(dispositionBody);
  expect(repeat.status).toBe(200);
  expect(repeat.body.idempotent).toBe(true);
  expect(db.appendReadingStateEvent).toHaveBeenCalledTimes(eventWrites);
  expect(users[0].unreadDays).toBe(1);

  const conflict = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken))
    .send({ ...dispositionBody, correctionDays: 4, formulaText: '未读6−4=2', payload: { unreadDays: 2 } });
  expect(conflict.status).toBe(409);
  expect(conflict.body.code).toBe('MUSE_DISPOSITION_CONFLICT');
  expect(users[0].unreadDays).toBe(1);
});

test('three groups reconcile independently: clean group sends while others blocked', async () => {
  seedUnrecordedG1();
  messagesByGroup[G2] = [{
    id: 'msg-syn-recorded', chatId: G2,
    from: { id: '10000000002@s.whatsapp.net', name: 'Synthetic User B' },
    message: '补读三天完成', timestamp: at('18:00:00'),
  }];
  messagesByGroup[G3] = [{
    id: 'msg-syn-ambiguous', chatId: G3,
    from: { id: '10000000003@s.whatsapp.net', name: 'Synthetic User C' },
    message: '合成含糊汇报', timestamp: at('19:00:00'),
  }];
  inboxByGroup[G3] = [{
    id: 'inbox-syn-1', type: 'pending_review', reason: 'ambiguous',
    groupId: G3, date: DATE, messageId: 'msg-syn-ambiguous', status: 'pending',
  }];

  const g2Events = await messageEvents(G2);
  expect(g2Events.summary.byClassification).toEqual({ recorded: 1 });
  expect(g2Events.summary.gate.balanced).toBe(true);
  const g3Events = await messageEvents(G3);
  expect(g3Events.summary.byClassification).toEqual({ pending_review: 1 });
  expect(g3Events.summary.gate.balanced).toBe(false);

  const g2Readiness = await readinessHash(G2);
  const g2Sent = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G2, previewHash: g2Readiness.previewHash });
  expect(g2Sent.status).toBe(200);

  const g3Readiness = await readinessHash(G3);
  const g3Blocked = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G3, previewHash: g3Readiness.previewHash });
  expect(g3Blocked.status).toBe(409);
  expect(g3Blocked.body.code).toBe('MUSE_SEND_BLOCKED_UNRECORDED');
  expect(sendStats).toHaveBeenCalledTimes(1);

  const dismissed = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({
      groupId: G3, date: DATE, eventId: g3Events.events[0].eventId, userId: 'u3',
      dispositionType: 'dismissed', reason: '合成含糊条目人工确认非汇报',
      approvalBasis: 'standing_authorization',
    });
  expect(dismissed.status).toBe(201);
  expect((await messageEvents(G3)).summary.gate.balanced).toBe(true);
  // 处置不绕过既有 readiness 检查：pending inbox 未清时仍不得发送。
  // 处置后重取 readiness/previewHash 再尝试发送。
  const g3ReadinessDismissed = await readinessHash(G3);
  const stillNotReady = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G3, previewHash: g3ReadinessDismissed.previewHash });
  expect(stillNotReady.status).toBe(409);
  expect(stillNotReady.body.code).toBe('MUSE_STATS_NOT_READY');
  inboxByGroup[G3] = [];
  const g3ReadinessAfter = await readinessHash(G3);
  const g3Sent = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G3, previewHash: g3ReadinessAfter.previewHash });
  expect(g3Sent.status).toBe(200);
});

test('registerOnly records audit without changing state and unblocks gate', async () => {
  seedUnrecordedG1();
  users[0].unreadDays = 1;
  const event = (await messageEvents(G1)).events[0];
  const created = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token)).send({
      groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
      registerOnly: true, correctionDays: 5, formulaText: '未读6−5=1',
      reason: '合成补登记部署前已人工修正', approvalBasis: 'admin_approved',
      approvalNote: '批准人：合成管理员；出处：合成批准记录',
    });
  expect(created.status).toBe(201);
  expect(created.body.disposition).toMatchObject({
    status: 'registered', handled: true, registerOnly: true,
    dispositionType: 'registered', handledBy: 'synthetic-g1',
    stateApplied: false, stateCommandRequired: false,
  });
  expect(users[0].unreadDays).toBe(1);
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(db.appendReadingStateAuditEntry).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'message_disposition_registered', eventId: event.eventId }),
  );
  expect((await messageEvents(G1)).summary.gate.balanced).toBe(true);
  const readiness = await readinessHash(G1, g1Token);
  const sent = await request(app).post('/api/muse/statistics/send')
    .set(auth(g1Token)).send({ groupId: G1, previewHash: readiness.previewHash });
  expect(sent.status).toBe(200);
});

test('disposition auth, scope, and payload validation fail closed', async () => {
  seedUnrecordedG1();
  messagesByGroup[G2] = [unrecordedRangeMessage('msg-syn-unrecorded-2', G2, 'Synthetic User B')];
  auditByGroup[G2] = [invalidDateAudit('a-syn-2', G2, 'msg-syn-unrecorded-2')];
  const event = (await messageEvents(G1)).events[0];
  const base = {
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    registerOnly: true, correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成校验', approvalBasis: 'admin_approved', approvalNote: '批准人：合成管理员；出处：合成批准记录',
  };
  const noWrite = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(noWriteToken)).send(base);
  expect(noWrite.status).toBe(403);

  const g2Event = (await messageEvents(G2)).events[0];
  const crossGroup = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token)).send({ ...base, groupId: G2, eventId: g2Event.eventId, userId: 'u2' });
  expect(crossGroup.status).toBe(403);

  const badBasis = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({ ...base, approvalBasis: 'self_approved' });
  expect(badBasis.status).toBe(403);

  const registerWithAction = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({ ...base, action: 'mark_read' });
  expect(registerWithAction.status).toBe(400);
  expect(registerWithAction.body.code).toBe('INVALID_DISPOSITION_PAYLOAD');

  const formulaMismatch = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({ ...base, formulaText: '未读6−4=2' });
  expect(formulaMismatch.status).toBe(400);

  const unknownEvent = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({ ...base, eventId: 'msg:0000000000000000' });
  expect(unknownEvent.status).toBe(404);
  expect(unknownEvent.body.code).toBe('MUSE_DISPOSITION_EVENT_NOT_FOUND');

  messagesByGroup[G1] = [{
    id: 'msg-syn-chat', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '大家晚上好', timestamp: at('20:00:00'),
  }];
  auditByGroup[G1] = [];
  const chatEvent = (await messageEvents(G1)).events[0];
  expect(chatEvent.classification).toBe('non_report');
  const notRequired = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({ ...base, eventId: chatEvent.eventId });
  expect(notRequired.status).toBe(409);
  expect(notRequired.body.code).toBe('MUSE_DISPOSITION_NOT_REQUIRED');
});

test('send fails closed when reconciliation is unavailable', async () => {
  const readiness = await readinessHash(G1);
  db.getWhatsAppMessages.mockRejectedValue(new Error('synthetic outage'));
  const res = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G1, previewHash: readiness.previewHash });
  expect(res.status).toBe(503);
  expect(res.body.code).toBe('MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE');
  expect(sendStats).not.toHaveBeenCalled();
});

test('capabilities expose disposition write and pending snippet enabled', async () => {
  const cap = await request(app).get('/api/muse/capabilities').set(auth(chiefToken));
  expect(cap.body.messageDispositionWriteAllowed).toBe(true);
  expect(cap.body.pendingSnippetEnabled).toBe(true);
  expect(cap.body.pendingSnippetFieldAvailable).toBe(true);
  const readOnlyCap = await request(app).get('/api/muse/capabilities').set(auth(noWriteToken));
  expect(readOnlyCap.body.messageDispositionWriteAllowed).toBe(false);
});

test('snippet only on unhandled pending entries, masked; recorded and chat never carry it', async () => {
  // G1 未入账（带手机号样式数字串，须掩码）、G2 已入账、G1 闲聊。
  messagesByGroup[G1] = [
    {
      id: 'msg-syn-snippet-1', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: '合成12月27-31日补读完成 电话+65 8123-4567', timestamp: at('17:00:00'),
    },
    {
      id: 'msg-syn-chat-1', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: '大家晚上好', timestamp: at('20:00:00'),
    },
  ];
  auditByGroup[G1] = [invalidDateAudit('a-syn-snippet', G1, 'msg-syn-snippet-1')];
  messagesByGroup[G2] = [{
    id: 'msg-syn-recorded', chatId: G2,
    from: { id: '10000000002@s.whatsapp.net', name: 'Synthetic User B' },
    message: '合成已读完成', timestamp: at('18:00:00'),
  }];

  const g1 = await messageEvents(G1);
  const pending = g1.events.find(event => event.classification === 'unrecorded_invalid_date');
  expect(pending.snippet).toContain('补读');
  expect(pending.snippet).not.toContain('8123');
  expect(pending.snippet).toContain('[redacted-phone]');
  const chat = g1.events.find(event => event.classification === 'non_report');
  expect(chat).not.toHaveProperty('snippet');
  expect(JSON.stringify(g1)).not.toContain('msg-syn-snippet-1');

  const g2 = await messageEvents(G2);
  expect(g2.events[0].classification).toBe('recorded');
  expect(g2.events[0]).not.toHaveProperty('snippet');
  expect(JSON.stringify(g2)).not.toContain('合成已读完成');
});

test('snippet audit failure strips snippets fail-closed', async () => {
  seedUnrecordedG1();
  // 审计账本路径被目录占用 -> updateJSON 写失败。
  await fs.mkdir(path.join(dir, 'muse-pending-snippet-access.json'));
  const body = await messageEvents(G1);
  expect(body.snippetAuditUnavailable).toBe(true);
  expect(body.events[0]).not.toHaveProperty('snippet');
  expect(JSON.stringify(body)).not.toContain('合成补读汇报');
});

test('pending_review carries snippet; out-of-retention date never does', async () => {
  messagesByGroup[G1] = [{
    id: 'msg-syn-pending-1', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成含糊补读几天', timestamp: at('17:00:00'),
  }];
  inboxByGroup[G1] = [{
    id: 'inbox-syn-1', groupId: G1, date: DATE, status: 'pending',
    type: 'ambiguous_days', reason: 'ambiguous', messageId: 'msg-syn-pending-1',
  }];
  const body = await messageEvents(G1);
  expect(body.events[0].classification).toBe('pending_review');
  expect(body.events[0].snippet).toContain('补读');
  const auditBefore = JSON.parse(await fs.readFile(
    path.join(dir, 'muse-pending-snippet-access.json'), 'utf8',
  ));

  // 超期业务日确定存在未处置待审事件：先断言事件存在、分类与
  // 未处置状态，再断言无片段、无新增访问审计（Astra P2-2，
  // 防空循环假绿）。
  messagesByGroup[G1] = [{
    id: 'msg-syn-pending-old', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成含糊补读几天',
    timestamp: Date.parse('2026-12-01T17:00:00+08:00'),
  }];
  inboxByGroup[G1] = [{
    id: 'inbox-syn-old', groupId: G1, date: '2026-12-01', status: 'pending',
    type: 'ambiguous_days', reason: 'ambiguous', messageId: 'msg-syn-pending-old',
  }];
  const old = await request(app).get('/api/muse/message-events')
    .query({ groupId: G1, date: '2026-12-01' }).set(auth(chiefToken));
  expect(old.status).toBe(200);
  expect(old.body.coverage.withinRetention).toBe(false);
  expect(old.body.events).toHaveLength(1);
  expect(old.body.events[0].classification).toBe('pending_review');
  expect(old.body.events[0].handled).toBe(false);
  expect(old.body.events[0]).not.toHaveProperty('snippet');
  const auditAfter = JSON.parse(await fs.readFile(
    path.join(dir, 'muse-pending-snippet-access.json'), 'utf8',
  ));
  expect(auditAfter.entries).toHaveLength(auditBefore.entries.length);
});

test('snippet audit prunes after 7 days without new access, even with kill switch off', async () => {
  const accessedAt = new Date(`${DATE}T10:00:00+08:00`);
  await appendSnippetAccessAudit({
    accessedBy: 'synthetic-chief', groupId: G1, date: DATE,
    eventIds: ['msg:synthetic-old'], now: accessedAt,
  });
  const auditPath = path.join(dir, 'muse-pending-snippet-access.json');
  expect(JSON.parse(await fs.readFile(auditPath, 'utf8')).entries).toHaveLength(1);

  // 模拟时钟推进 8 天且无新增访问：独立清理删除超期审计；
  // kill switch 关闭片段输出后清理照常（Astra P1-2）。
  process.env.MUSE_PENDING_SNIPPET_ENABLED = 'false';
  try {
    const removed = await pruneSnippetAccessAudit({
      now: new Date(accessedAt.getTime() + 8 * 24 * 60 * 60 * 1000),
    });
    expect(removed).toBe(1);
    expect(JSON.parse(await fs.readFile(auditPath, 'utf8')).entries).toEqual([]);

    // 启动清理同样独立执行：再种一条超期记录，启动即清。
    await appendSnippetAccessAudit({
      accessedBy: 'synthetic-chief', groupId: G1, date: DATE,
      eventIds: ['msg:synthetic-old-2'], now: accessedAt,
    });
    const cleanup = startSnippetAccessAuditCleanup({
      intervalMs: 60 * 1000,
      nowProvider: () => new Date(accessedAt.getTime() + 8 * 24 * 60 * 60 * 1000),
    });
    try {
      await cleanup.ready;
      expect(JSON.parse(await fs.readFile(auditPath, 'utf8')).entries).toEqual([]);
    } finally {
      cleanup.stop();
    }
  } finally {
    delete process.env.MUSE_PENDING_SNIPPET_ENABLED;
  }
});

test('malformed snippet audit ledger fails closed and preserves the original file', async () => {
  seedUnrecordedG1();
  const auditPath = path.join(dir, 'muse-pending-snippet-access.json');
  // 既有账本 entries 非数组：不得静默重建丢历史（Astra P1-3）。
  const malformed = JSON.stringify({ version: 1, entries: { legacy: true } });
  await fs.writeFile(auditPath, malformed, 'utf8');
  const body = await messageEvents(G1);
  expect(body.snippetAuditUnavailable).toBe(true);
  expect(body.events[0]).not.toHaveProperty('snippet');
  expect(JSON.stringify(body)).not.toContain('合成补读汇报');
  expect(await fs.readFile(auditPath, 'utf8')).toBe(malformed);

  // 版本异常同样 fail-closed、原文件不变；清理也不覆盖。
  const wrongVersion = JSON.stringify({ version: 99, entries: [] });
  await fs.writeFile(auditPath, wrongVersion, 'utf8');
  await expect(pruneSnippetAccessAudit({ now: new Date() }))
    .rejects.toMatchObject({ code: 'SNIPPET_ACCESS_LEDGER_MALFORMED' });
  expect(await fs.readFile(auditPath, 'utf8')).toBe(wrongVersion);
});

test('zero-balance all-catch-up and plain today classify duplicate, gate balanced', async () => {
  // 定案 A：余额 0 全部补完/明确今日入账 0 幂等忽略，
  // message-events 不得误判 unrecorded 挡 gate。
  users[0].unreadDays = 0;
  users[0].whatsapp_contact_id = '10000000001@s.whatsapp.net';
  messagesByGroup[G1] = [
    {
      id: 'msg-syn-zero-all', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: '全部补完', timestamp: at('17:00:00'),
    },
    {
      id: 'msg-syn-zero-plain', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: '读经完成', timestamp: at('18:00:00'),
    },
  ];
  // B-P1-2：gate 只消费处理时持久化的忽略决定（审计 details），
  // 不再按当前余额重新推断；无决定时不判 duplicate。
  const noDecision = await messageEvents(G1);
  expect(noDecision.events.map(event => event.classification))
    .not.toEqual(['duplicate', 'duplicate']);
  auditByGroup[G1] = messagesByGroup[G1].map((message, index) => ({
    id: `a-zero-${index}`, createdAt: `${DATE}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: message.id,
    result: 'processed', reason: 'idempotent_zero_balance', userId: 'u1',
    rawText: message.message,
    details: {
      saved: 0, results: [],
      idempotentIgnoredDecisions: [{
        userId: 'u1', balance: 0, businessDate: DATE,
        kind: index === 0 ? 'all_catch_up' : 'plain_today',
      }],
    },
  }));
  // 余额后来上调，决定仍有效不无故阻塞。
  users[0].unreadDays = 3;
  const body = await messageEvents(G1);
  expect(body.events.map(event => event.classification)).toEqual(['duplicate', 'duplicate']);
  expect(body.summary.gate.balanced).toBe(true);
  for (const event of body.events) expect(event).not.toHaveProperty('snippet');
});

test('snippet kill switch suppresses field and capabilities', async () => {
  seedUnrecordedG1();
  process.env.MUSE_PENDING_SNIPPET_ENABLED = 'false';
  try {
    const cap = await request(app).get('/api/muse/capabilities').set(auth(chiefToken));
    expect(cap.body.pendingSnippetEnabled).toBe(false);
    expect(cap.body.pendingSnippetFieldAvailable).toBe(false);
    const body = await messageEvents(G1);
    expect(body.events[0]).not.toHaveProperty('snippet');
  } finally {
    delete process.env.MUSE_PENDING_SNIPPET_ENABLED;
  }
});


function correctionBody(eventId, overrides = {}) {
  return {
    groupId: G1, date: DATE, eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 1 },
    correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成不规则补读人工核对', approvalBasis: 'designated_handler',
    ...overrides,
  };
}
function fingerprintFor(body) {
  return createHash('sha256').update(JSON.stringify({
    groupId: body.groupId, date: body.date, eventId: body.eventId,
    userId: body.userId ?? null, action: body.action ?? null,
    payload: body.payload ?? {}, correctionDays: body.correctionDays ?? null,
    formulaText: body.formulaText ?? null, reason: body.reason.trim(),
    approvalBasis: body.approvalBasis, approvalNote: body.approvalNote ?? null,
    registerOnly: body.registerOnly ?? false,
    dispositionType: body.dispositionType ?? 'corrected',
  })).digest('hex');
}
async function seedDispositionLedger(entry) {
  const key = `${entry.date}|${entry.groupId}|${entry.eventId}|u:${entry.userId}`;
  await fs.writeFile(
    path.join(dir, 'muse-message-dispositions.json'),
    JSON.stringify({ version: 1, entries: { [key]: entry } }),
  );
}
function seededEntry(body, overrides = {}) {
  return {
    dispositionId: 'seed-disposition', eventId: body.eventId, groupId: G1, date: DATE,
    userId: 'u1', classification: 'unrecorded_invalid_date',
    dispositionType: 'corrected', status: 'applying', registerOnly: false,
    action: body.action, payload: body.payload, correctionDays: body.correctionDays,
    formulaText: body.formulaText, reason: body.reason,
    approvalBasis: body.approvalBasis, approvalNote: null,
    handledBy: 'synthetic-chief', handledAt: null,
    claimedAt: new Date(at('23:35:00')).toISOString(),
    claimNonce: 'seed-nonce', claimReleased: false,
    executionStage: 'claimed', executionIntent: { credentialAtomic: true },
    stateApplied: false, previousState: null, nextState: null, changed: null,
    auditEntryId: null, fingerprint: fingerprintFor(body), history: [],
    ...overrides,
  };
}

test('concurrent identical dispositions execute state change exactly once', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents(G1)).events[0];
  const originalModify = db.modifyUser.getMockImplementation();
  db.modifyUser.mockImplementation(async (...args) => {
    await new Promise(resolve => { setTimeout(resolve, 80); });
    return originalModify(...args);
  });
  const body = correctionBody(event.eventId);
  const post = () => request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send(body);
  const results = await Promise.all([post(), post()]);
  // 执行锁串行（C-P0-3）：第二请求等锁后同参幂等，不再
  // in_progress；状态命令仍只执行一次。
  expect(results.map(res => res.status).sort()).toEqual([200, 201]);
  expect(results.find(res => res.status === 200).body.idempotent).toBe(true);
  expect(db.appendReadingStateEvent).toHaveBeenCalledTimes(1);
  expect(users[0].unreadDays).toBe(1);
  expect((await messageEvents(G1)).summary.gate.balanced).toBe(true);
});

test('fresh applying claim blocks same and different params with in-progress', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents(G1)).events[0];
  const body = correctionBody(event.eventId);
  await seedDispositionLedger(seededEntry(body));
  const same = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token)).send(body);
  expect(same.status).toBe(409);
  expect(same.body.code).toBe('MUSE_DISPOSITION_IN_PROGRESS');
  const different = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token))
    .send(correctionBody(event.eventId, {
      payload: { unreadDays: 2 }, correctionDays: 4, formulaText: '未读6−4=2',
    }));
  expect(different.status).toBe(409);
  expect(different.body.code).toBe('MUSE_DISPOSITION_IN_PROGRESS');
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(db.appendReadingStateEvent).not.toHaveBeenCalled();
});

test('failed disposition retries same params and handledBy follows executor', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents(G1)).events[0];
  const body = correctionBody(event.eventId);
  db.modifyUser.mockRejectedValueOnce(new Error('synthetic state failure'));
  const failed = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send(body);
  expect(failed.status).toBe(400);
  expect(failed.body.code).toBe('MUSE_DISPOSITION_STATE_FAILED');
  const blocked = await messageEvents(G1);
  expect(blocked.summary.gate.balanced).toBe(false);
  expect(blocked.events[0].disposition.status).toBe('failed');

  const retried = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token)).send(body);
  expect(retried.status).toBe(200);
  expect(retried.body.disposition).toMatchObject({ status: 'handled', handledBy: 'synthetic-g1' });
  expect(db.appendReadingStateAuditEntry).toHaveBeenCalledWith(
    expect.objectContaining({ operatorId: 'synthetic-g1', eventId: event.eventId }),
  );
  expect(users[0].unreadDays).toBe(1);
  expect((await messageEvents(G1)).summary.gate.balanced).toBe(true);
});

test('failed disposition can be superseded by changed params, old record in history', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents(G1)).events[0];
  db.modifyUser.mockRejectedValueOnce(new Error('synthetic state failure'));
  const failed = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send(correctionBody(event.eventId));
  expect(failed.status).toBe(400);

  const superseded = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken))
    .send(correctionBody(event.eventId, {
      payload: { unreadDays: 2 }, correctionDays: 4, formulaText: '未读6−4=2',
    }));
  expect(superseded.status).toBe(201);
  expect(superseded.body.disposition).toMatchObject({ status: 'handled', correctionDays: 4 });
  expect(superseded.body.disposition.history).toHaveLength(1);
  expect(superseded.body.disposition.history[0]).toMatchObject({
    status: 'failed', correctionDays: 5, formulaText: '未读6−5=1',
  });
  expect(superseded.body.disposition.history[0].supersededAt).toBeTruthy();
  expect(users[0].unreadDays).toBe(2);
  const after = await messageEvents(G1);
  expect(after.summary.gate.balanced).toBe(true);
  expect(after.events[0].disposition.history).toHaveLength(1);
});

test('stale unapplied applying can be superseded by changed params', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents(G1)).events[0];
  const body = correctionBody(event.eventId);
  await seedDispositionLedger(seededEntry(body, {
    claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
  }));
  const superseded = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token))
    .send(correctionBody(event.eventId, {
      payload: { unreadDays: 2 }, correctionDays: 4, formulaText: '未读6−4=2',
    }));
  expect(superseded.status).toBe(201);
  expect(superseded.body.disposition.history).toHaveLength(1);
  expect(superseded.body.disposition.history[0]).toMatchObject({
    status: 'applying', correctionDays: 5, handledBy: 'synthetic-chief',
  });
  expect(users[0].unreadDays).toBe(2);
  expect((await messageEvents(G1)).summary.gate.balanced).toBe(true);
});

test('stateApplied retry only finalizes: no re-execution, handledBy and audit stay original', async () => {
  seedUnrecordedG1();
  users[0].unreadDays = 1;
  const event = (await messageEvents(G1)).events[0];
  const body = correctionBody(event.eventId);
  const previousState = { isRead: false, unreadDays: 6, frozen: false };
  const nextState = { isRead: false, unreadDays: 1, frozen: false };
  await seedDispositionLedger(seededEntry(body, {
    claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
    claimReleased: true, stateApplied: true, previousState, nextState, changed: true,
  }));

  const different = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token))
    .send(correctionBody(event.eventId, {
      payload: { unreadDays: 2 }, correctionDays: 4, formulaText: '未读6−4=2',
    }));
  expect(different.status).toBe(409);
  expect(different.body.code).toBe('MUSE_DISPOSITION_CONFLICT');

  const finalized = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(g1Token)).send(body);
  expect(finalized.status).toBe(200);
  expect(finalized.body.disposition).toMatchObject({
    status: 'handled', handledBy: 'synthetic-chief', stateApplied: true,
  });
  expect(finalized.body.previousState).toEqual(previousState);
  expect(finalized.body.nextState).toEqual(nextState);
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(db.appendReadingStateEvent).not.toHaveBeenCalled();
  expect(db.appendReadingStateAuditEntry).toHaveBeenCalledTimes(1);
  expect(db.appendReadingStateAuditEntry).toHaveBeenCalledWith(
    expect.objectContaining({ operatorId: 'synthetic-chief', previousState, nextState }),
  );
  expect((await messageEvents(G1)).summary.gate.balanced).toBe(true);
});

test('concurrent finalize takeover of stale stateApplied: serialized, audit once', async () => {
  seedUnrecordedG1();
  users[0].unreadDays = 1;
  const event = (await messageEvents(G1)).events[0];
  const body = correctionBody(event.eventId);
  const previousState = { isRead: false, unreadDays: 6, frozen: false };
  const nextState = { isRead: false, unreadDays: 1, frozen: false };
  await seedDispositionLedger(seededEntry(body, {
    claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
    claimReleased: false, stateApplied: true, previousState, nextState, changed: true,
  }));
  // 延迟审计写入，拉长 finalize 窗口：接管者须刷新 claimedAt，
  // 否则并发同参重试会再次拿到 finalize 并重复写审计。
  db.appendReadingStateAuditEntry.mockImplementation(async audit => {
    await new Promise(resolve => { setTimeout(resolve, 80); });
    return { id: 'au-syn', ...audit };
  });
  const post = () => request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send(body);
  const results = await Promise.all([post(), post()]);
  expect(results.map(res => res.status).sort()).toEqual([200, 200]);
  expect(db.appendReadingStateAuditEntry).toHaveBeenCalledTimes(1);
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect((await messageEvents(G1)).summary.gate.balanced).toBe(true);
});

test('acquireDispositionClaim supersede without record returns retry and leaves ledger unchanged', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents(G1)).events[0];
  const bodyFp1 = correctionBody(event.eventId);
  const bodyFp2 = correctionBody(event.eventId, {
    payload: { unreadDays: 2 }, correctionDays: 4, formulaText: '未读6−4=2',
  });
  // 账本并发变化后的形态：failed 且 fingerprint=fp2；本次预读时同参
  // 故 record=null、fingerprint=fp1，走到 supersede 分支。
  const seeded = seededEntry(bodyFp2, { status: 'failed' });
  await seedDispositionLedger(seeded);
  const ledgerPath = path.join(dir, 'muse-message-dispositions.json');
  const before = await fs.readFile(ledgerPath, 'utf8');
  const claim = await acquireDispositionClaim(
    `${DATE}|${G1}|${event.eventId}|u:u1`,
    {
      record: null, fingerprint: fingerprintFor(bodyFp1),
      handledBy: 'synthetic-g1', now: new Date(at('23:35:00')),
    },
  );
  expect(claim.outcome).toBe('retry');
  expect(claim.outcome).not.toBe('claimed');
  expect(claim.claimNonce).toBeNull();
  expect(claim.entry.fingerprint).toBe(fingerprintFor(bodyFp2));
  expect(await fs.readFile(ledgerPath, 'utf8')).toBe(before);
});

test('admin_approved requires approvalNote and registerOnly requires userId', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents(G1)).events[0];
  const noNote = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({
      groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
      registerOnly: true, correctionDays: 5, formulaText: '未读6−5=1',
      reason: '合成校验', approvalBasis: 'admin_approved',
    });
  expect(noNote.status).toBe(400);
  expect(noNote.body.code).toBe('INVALID_DISPOSITION_PAYLOAD');

  const noUser = await request(app).post('/api/muse/message-events/dispositions')
    .set(auth(chiefToken)).send({
      groupId: G1, date: DATE, eventId: event.eventId,
      registerOnly: true, correctionDays: 5, formulaText: '未读6−5=1',
      reason: '合成校验', approvalBasis: 'standing_authorization',
    });
  expect(noUser.status).toBe(400);
  expect(noUser.body.code).toBe('INVALID_DISPOSITION_PAYLOAD');
  expect((await messageEvents(G1)).summary.gate.balanced).toBe(false);
});
