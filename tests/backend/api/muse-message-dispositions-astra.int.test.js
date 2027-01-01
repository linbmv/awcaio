// Astra 补审整改 B 路合成测试：第三阶段处置/发送门 P0×7+P1×6+P2。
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
  buildMuseRouter, pruneDispositionLedgers,
} from '../../../backend/routes/muse.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';
import { executeReadingStateCommand } from '../../../backend/domain/checkin/reading-state-command-service.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
let dir, app, db, chiefToken, g1Token, sendStats;
let messagesByGroup, inboxByGroup, auditByGroup, users, recordsByGroup;
let previewTextOverride;

const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });
const at = time => Date.parse(`${DATE}T${time}+08:00`);
const partitionFile = groupId => path.join(
  dir,
  `muse-message-dispositions.${createHash('sha256').update(groupId).digest('hex').slice(0, 16)}.json`,
);

function seedUnrecordedG1() {
  messagesByGroup[G1] = [{
    id: 'msg-syn-1', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  }];
  auditByGroup[G1] = [{
    id: 'a-syn-1', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'invalid_date', userId: 'u1',
    details: { saved: 0, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u1' }] },
  }];
}
async function messageEvents(groupId = G1, token = chiefToken) {
  const res = await request(app).get('/api/muse/message-events')
    .query({ groupId, date: DATE }).set(auth(token));
  expect(res.status).toBe(200);
  return res.body;
}
async function readiness(groupId = G1, token = chiefToken) {
  const res = await request(app).get('/api/muse/statistics/readiness')
    .query({ groupId }).set(auth(token));
  expect(res.status).toBe(200);
  return res.body;
}
function correctionBody(eventId, overrides = {}) {
  return {
    groupId: G1, date: DATE, eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 1 },
    correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成人工核对', approvalBasis: 'designated_handler',
    ...overrides,
  };
}
const postDisposition = (body, token = chiefToken) => request(app)
  .post('/api/muse/message-events/dispositions').set(auth(token)).send(body);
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
async function seedPartitionEntry(entry) {
  const key = `${entry.date}|${entry.groupId}|${entry.eventId}|u:${entry.userId}`;
  await fs.writeFile(partitionFile(entry.groupId), JSON.stringify({
    version: 2, groupId: entry.groupId, entries: { [key]: entry },
  }));
  return key;
}
function executingEntry(body, overrides = {}) {
  return {
    dispositionId: 'seed-disposition', eventId: body.eventId, groupId: G1,
    date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
    dispositionType: 'corrected', status: 'applying',
    executionStage: 'state_executing', stateCommandRequired: true,
    auditStage: 'pending', registerOnly: false,
    action: body.action, payload: body.payload,
    correctionDays: body.correctionDays,
    formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
    formulaText: body.formulaText, reason: body.reason,
    approvalBasis: body.approvalBasis, approvalNote: null,
    handledBy: 'synthetic-chief', handledAt: null,
    claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
    claimNonce: 'seed-nonce', claimReleased: false, executionVersion: 1,
    stateApplied: false, previousState: null, nextState: null, changed: null,
    auditEntryId: null, fingerprint: fingerprintFor(body), history: [],
    attempts: [{ handledBy: 'synthetic-chief', claimedAt: new Date(at('23:25:00')).toISOString(), outcome: 'claimed', finishedAt: null }],
    ...overrides,
  };
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dispositions-astra-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  users = [
    { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000001@s.whatsapp.net' },
    { id: 'u1b', name: 'Synthetic User A2', primaryGroupId: G1, isRead: false, unreadDays: 4, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000011@s.whatsapp.net' },
    { id: 'u2', name: 'Synthetic User B', primaryGroupId: G2, isRead: true, unreadDays: 0, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000002@s.whatsapp.net' },
  ];
  messagesByGroup = { [G1]: [], [G2]: [] };
  inboxByGroup = { [G1]: [], [G2]: [] };
  auditByGroup = { [G1]: [], [G2]: [] };
  recordsByGroup = { [G1]: [], [G2]: [] };
  previewTextOverride = null;
  const currentNow = new Date(`${DATE}T23:35:00+08:00`);
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [G1, G2] })),
    listGroupMemberSnapshots: jest.fn(async () => [G1, G2].map(groupId => ({ groupId, groupName: 'Synthetic' }))),
    listNoKeywordInbox: jest.fn(async ({ groupId }) => inboxByGroup[groupId] || []),
    getWhatsAppMessages: jest.fn(async ({ chatId }) => messagesByGroup[chatId] || []),
    getCheckinRecords: jest.fn(async ({ chatId }) => recordsByGroup[chatId] || []),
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
      text: previewTextOverride || `synthetic stats ${groupId}`,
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
});
afterEach(async () => {
  delete process.env.DATA_DIR;
  delete process.env.MUSE_ROLE_ENABLED;
  delete process.env.MUSE_STATS_SEND_MODE;
  await fs.rm(dir, { recursive: true, force: true });
});

test('P0-1 edit after disposition stales it, re-blocks gate, re-dispose supersedes with manual review flag', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1']);
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  expect(users[0].unreadDays).toBe(1);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);

  // 成员编辑原消息（同 messageId、文本变化 + edit 审计）。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '合成补读汇报改' };
  auditByGroup[G1].push({
    id: 'a-syn-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed', reason: 'edit_rebuilt',
    userId: 'u1', details: { saved: 0, results: [] },
  });
  const afterEdit = await messageEvents();
  expect(afterEdit.events[0].edited).toBe(true);
  expect(afterEdit.events[0].handled).toBe(false);
  expect(afterEdit.events[0].disposition.stale).toBe(true);
  expect(afterEdit.summary.gate.balanced).toBe(false);
  // 旧修正不自动冲销。
  expect(users[0].unreadDays).toBe(1);

  // 按新版本人工部分冲销（adjustment 未读回升 1+2=3）：双模
  // 第四轮 R4-P0-1，部分冲销不解除整笔 stale，剩余 3 天残留
  // 继续挡 gate。
  const originalDispositionId = created.body.disposition.dispositionId;
  const redisposed = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 3 }, correctionDays: 2, formulaText: null,
    formula: { previousUnreadDays: 1, completedDays: 2, nextUnreadDays: 3, kind: 'adjustment' },
    reason: '合成编辑后重新核对冲销',
  }));
  expect(redisposed.status).toBe(201);
  expect(users[0].unreadDays).toBe(3);
  expect(redisposed.body.disposition.history).toHaveLength(1);
  expect(redisposed.body.disposition.history[0].requiresManualStateReview).toBe(true);
  expect((await messageEvents()).summary.gate.balanced).toBe(false);
  // 续冲剩余 3 天（引用原修正）累计足额后才解除。
  const rest = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 6 }, correctionDays: 3, formulaText: null,
    formula: { previousUnreadDays: 3, completedDays: 3, nextUnreadDays: 6, kind: 'adjustment' },
    linkedDispositionId: originalDispositionId,
    reason: '合成续冲剩余残留',
  }));
  expect(rest.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
});

test('P0-2 crash after apply: credential recovery finalizes without replaying over later correct state', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  await seedPartitionEntry(executingEntry(body));
  // 原执行已生效（确定化状态事件凭证），成员随后正常读完未读 0。
  users[0].unreadDays = 0;
  users[0].isRead = true;
  db.listReadingStateEvents.mockResolvedValue([{
    id: 'disp-state:seed-disposition', userId: 'u1', action: 'set_unread_days',
    state: { isRead: false, unreadDays: 1, frozen: false },
    payload: { dispositionId: 'seed-disposition' },
  }]);
  const retried = await postDisposition(body, g1Token);
  expect(retried.status).toBe(200);
  expect(retried.body.disposition.status).toBe('handled');
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(users[0].unreadDays).toBe(0);
});

test('P0-2/P0-3 uncertain execution without credential blocks replay and changed-params takeover', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  await seedPartitionEntry(executingEntry(body));
  users[0].unreadDays = 0; // 状态已变、无凭证：无法证明原执行结果
  const same = await postDisposition(body);
  expect(same.status).toBe(409);
  expect(same.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  const different = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 2 }, correctionDays: 4, formulaText: '未读6−4=2',
  }));
  expect(different.status).toBe(409);
  expect(different.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(users[0].unreadDays).toBe(0);
});

test('P0-3 ownership guard rejects original executor after claim takeover', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  const originalModify = db.modifyUser.getMockImplementation();
  db.modifyUser.mockImplementation(async (id, transform) => {
    // 模拟执行期间 claim 被接管（nonce/版本变化）后原执行者才提交。
    const file = partitionFile(G1);
    const ledger = JSON.parse(await fs.readFile(file, 'utf8'));
    const key = Object.keys(ledger.entries)[0];
    ledger.entries[key] = {
      ...ledger.entries[key], claimNonce: 'takeover-nonce', executionVersion: 99,
    };
    await fs.writeFile(file, JSON.stringify(ledger));
    return originalModify(id, transform);
  });
  const res = await postDisposition(correctionBody(event.eventId));
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_IN_PROGRESS');
  expect(users[0].unreadDays).toBe(6);
});

test('P0-5 guard rejects stale formula at state commit layer', async () => {
  const result = await executeReadingStateCommand({
    db, userId: 'u1', action: 'set_unread_days', payload: { unreadDays: 1 },
    guard: freshUser => {
      if (Number(freshUser.unreadDays) !== 5) {
        throw Object.assign(new Error('stale'), { code: 'MUSE_DISPOSITION_STATE_CHANGED' });
      }
    },
  }).catch(error => error);
  expect(result.code).toBe('MUSE_DISPOSITION_STATE_CHANGED');
  expect(users[0].unreadDays).toBe(6);
});

test('P0-4 member mismatch rejected; unidentified member needs explicit confirmation', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  const wrong = await postDisposition(correctionBody(event.eventId, {
    userId: 'u1b', payload: { unreadDays: 0 }, correctionDays: 4, formulaText: '未读4−4=0',
  }));
  expect(wrong.status).toBe(409);
  expect(wrong.body.code).toBe('MUSE_DISPOSITION_MEMBER_MISMATCH');
  expect(users[1].unreadDays).toBe(4);

  // 发送者未绑定、审计无目标：成员未识别。
  messagesByGroup[G1] = [{
    id: 'msg-syn-unknown', chatId: G1,
    from: { id: '10000009999@s.whatsapp.net', name: 'Unknown' },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  }];
  auditByGroup[G1] = [{
    id: 'a-syn-unknown', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-unknown', result: 'processed',
    reason: 'invalid_date',
    details: { saved: 0, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2027-27-31' }] },
  }];
  const unknownEvent = (await messageEvents()).events[0];
  expect(unknownEvent.memberBinding).toBe('unidentified');
  const unconfirmed = await postDisposition(correctionBody(unknownEvent.eventId));
  expect(unconfirmed.status).toBe(409);
  expect(unconfirmed.body.code).toBe('MUSE_DISPOSITION_MEMBER_UNCONFIRMED');
  const confirmed = await postDisposition(correctionBody(unknownEvent.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成确认成员身份',
  }));
  expect(confirmed.status).toBe(201);
  expect(users[0].unreadDays).toBe(1);
});

test('P0-4 multi-member report needs every member disposition before gate opens', async () => {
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
  expect(event.memberBinding).toBe('multi');
  expect(event.memberUserIds).toEqual(['u1', 'u1b']);
  const first = await postDisposition(correctionBody(event.eventId));
  expect(first.status).toBe(201);
  expect((await messageEvents()).summary.gate.balanced).toBe(false);
  const second = await postDisposition(correctionBody(event.eventId, {
    userId: 'u1b', payload: { unreadDays: 1 }, correctionDays: 3, formulaText: '未读4−3=1',
  }));
  expect(second.status).toBe(201);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
});

test('P0-5 structured formula consistency, stale state, freeze semantics', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  const payloadMismatch = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 0 },
  }));
  expect(payloadMismatch.status).toBe(400);
  const arithmeticMismatch = await postDisposition(correctionBody(event.eventId, {
    formulaText: null,
    formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 0, kind: 'backfill' },
    payload: { unreadDays: 0 },
  }));
  expect(arithmeticMismatch.status).toBe(400);
  const stale = await postDisposition(correctionBody(event.eventId, {
    formulaText: '未读5−4=1', correctionDays: 4,
  }));
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe('MUSE_DISPOSITION_STATE_CHANGED');
  const freezeWithFormula = await postDisposition(correctionBody(event.eventId, {
    action: 'freeze_user', payload: {},
  }));
  expect(freezeWithFormula.status).toBe(400);
  const frozen = await postDisposition(correctionBody(event.eventId, {
    action: 'freeze_user', payload: {}, correctionDays: null, formulaText: null,
    reason: '合成冻结处置',
  }));
  expect(frozen.status).toBe(201);
  expect(frozen.body.disposition.stateApplied).toBe(true);
  expect(users[0].frozen).toBe(true);
});

test('P0-6 preview/reconciliation revision change during send is rejected', async () => {
  const before = await readiness();
  expect(before.ready).toBe(true);
  // 发送途中成员状态变化（并发处置/入账）：dataRevision 变化。
  const originalGetUsers = db.getUsers.getMockImplementation();
  let calls = 0;
  db.getUsers.mockImplementation(async () => {
    calls += 1;
    if (calls >= 2) users[0].unreadDays = 5;
    return originalGetUsers();
  });
  const res = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G1, previewHash: before.previewHash });
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_STATS_REVISION_CHANGED');
  expect(sendStats).not.toHaveBeenCalled();
});

test('P0-7 non-array sources fail closed, empty array is complete', async () => {
  const empty = await messageEvents();
  expect(empty.coverage.complete).toBe(true);
  expect(empty.summary.gate.balanced).toBe(true);

  db.getWhatsAppMessages.mockResolvedValue(null);
  const nullMessages = await messageEvents();
  expect(nullMessages.coverage.messagesUnavailable).toBe(true);
  expect(nullMessages.coverage.complete).toBe(false);
  expect(nullMessages.summary.gate.balanced).toBe(false);
  const ready = await readiness();
  const send = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken)).send({ groupId: G1, previewHash: ready.previewHash });
  expect(send.status).toBe(503);
  expect(send.body.code).toBe('MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE');
  expect(sendStats).not.toHaveBeenCalled();

  db.getWhatsAppMessages.mockResolvedValue([]);
  db.getCheckinRecords.mockResolvedValue({ unexpected: true });
  const badRecords = await messageEvents();
  expect(badRecords.coverage.recordsUnavailable).toBe(true);
  expect(badRecords.coverage.complete).toBe(false);
});

test('P1-1 same-params retry after normal recording is rejected, no re-correction', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  db.modifyUser.mockRejectedValueOnce(new Error('synthetic state failure'));
  const failed = await postDisposition(correctionBody(event.eventId));
  expect(failed.status).toBe(400);
  // 后台随后正常入账。
  recordsByGroup[G1] = [{
    id: 'r-syn-1', userId: 'u1', chatId: G1, date: DATE, days: 5,
    messageId: 'msg-syn-1', timestamp: at('17:05:00'),
  }];
  users[0].unreadDays = 1;
  const modifyCalls = db.modifyUser.mock.calls.length;
  const retried = await postDisposition(correctionBody(event.eventId));
  expect(retried.status).toBe(409);
  expect(retried.body.code).toBe('MUSE_DISPOSITION_NOT_REQUIRED');
  expect(db.modifyUser).toHaveBeenCalledTimes(modifyCalls);
  expect(users[0].unreadDays).toBe(1);
});

test('P1-2 audit failure stays non-terminal audit_pending, retry dedupes by dispositionId', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  const originalAudit = db.appendReadingStateAuditEntry.getMockImplementation();
  let auditDown = true;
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
  expect((await messageEvents()).summary.gate.balanced).toBe(false);

  // 审计其实已落（编号未持久化形态）：重试按确定化 id 查回，不重写。
  const dispositionId = first.body.disposition.dispositionId;
  db.listReadingStateAuditEntries.mockResolvedValue([{ id: `disp-audit:${dispositionId}` }]);
  const auditCalls = db.appendReadingStateAuditEntry.mock.calls.length;
  const modifyCalls = db.modifyUser.mock.calls.length;
  const retried = await postDisposition(correctionBody(event.eventId), g1Token);
  expect(retried.status).toBe(200);
  expect(retried.body.disposition.status).toBe('handled');
  expect(retried.body.disposition.auditEntryId).toBe(`disp-audit:${dispositionId}`);
  expect(db.appendReadingStateAuditEntry).toHaveBeenCalledTimes(auditCalls);
  expect(db.modifyUser).toHaveBeenCalledTimes(modifyCalls);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
});

test('P1-3 corrupt partition blocks only its group; legacy ledger migrates compatibly', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  // 旧全群账本：G1 一条已登记（旧键、无版本摘要）+ G2 一条坏记录。
  const legacyRegistered = {
    dispositionId: 'legacy-registered', eventId: event.eventId, groupId: G1,
    date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
    dispositionType: 'registered', status: 'registered', registerOnly: true,
    action: null, payload: {}, correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成旧补登记', approvalBasis: 'admin_approved',
    approvalNote: '合成批准', handledBy: 'synthetic-chief',
    handledAt: `${DATE}T15:35:00.000Z`, claimedAt: `${DATE}T15:35:00.000Z`,
    claimNonce: 'legacy-nonce', claimReleased: false, stateApplied: false,
    auditEntryId: 'au-legacy', fingerprint: 'legacy-fingerprint', history: [],
  };
  await fs.writeFile(path.join(dir, 'muse-message-dispositions.json'), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}`]: legacyRegistered,
      [`${DATE}|${G2}|msg:0000000000000000`]: { status: 'bogus', groupId: G2 },
    },
  }));
  const g1 = await messageEvents(G1);
  expect(g1.events[0].handled).toBe(true);
  expect(g1.summary.gate.balanced).toBe(true);
  const g2 = await messageEvents(G2);
  expect(g2.coverage.dispositionsUnavailable).toBe(true);
  expect(g2.coverage.complete).toBe(false);

  // G1 新处置写入分区并迁入旧条目，旧文件保留。
  messagesByGroup[G1].push({
    id: 'msg-syn-2', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成补读汇报二', timestamp: at('18:00:00'),
  });
  auditByGroup[G1].push({
    id: 'a-syn-2', createdAt: `${DATE}T10:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-2', result: 'processed',
    reason: 'invalid_date', userId: 'u1',
    details: { saved: 0, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u1' }] },
  });
  users[0].unreadDays = 1;
  const second = (await messageEvents()).events.find(item => !item.handled);
  const created = await postDisposition(correctionBody(second.eventId, {
    payload: { unreadDays: 0 }, correctionDays: 1, formulaText: '未读1−1=0',
  }));
  expect(created.status).toBe(201);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toContain(`${DATE}|${G1}|${event.eventId}`);
  expect(await fs.readFile(path.join(dir, 'muse-message-dispositions.json'), 'utf8'))
    .toContain('legacy-registered');
});

test('P1-4 identity-uncertain message has stable eventId and cannot reach terminal disposition', async () => {
  const uncertainMessage = {
    chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  };
  const other = {
    id: 'msg-syn-other', chatId: G1,
    from: { id: '10000000011@s.whatsapp.net', name: 'Synthetic User A2' },
    message: '大家晚上好', timestamp: at('16:00:00'),
  };
  messagesByGroup[G1] = [other, uncertainMessage];
  inboxByGroup[G1] = [{
    id: 'inbox-uncertain', groupId: G1, date: DATE, status: 'pending',
    type: 'pending_review', reason: 'ambiguous', messageId: 'missing-id', userId: 'u1',
  }];
  // 无 messageId 关联待审时分类靠关键字；直接用审计无效日期形态：
  auditByGroup[G1] = [];
  const first = await messageEvents();
  const uncertain = first.events.find(item => item.identityUncertain);
  expect(uncertain).toBeTruthy();
  messagesByGroup[G1] = [uncertainMessage, other];
  const second = await messageEvents();
  expect(second.events.find(item => item.identityUncertain).eventId)
    .toBe(uncertain.eventId);
  const res = await postDisposition(correctionBody(uncertain.eventId));
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_IDENTITY_UNCERTAIN');
});

test('P1-5 retention cleanup prunes main and history, quarantines bad timestamps', async () => {
  const old = new Date(Date.parse(`${DATE}T00:00:00Z`) - 400 * 24 * 60 * 60 * 1000).toISOString();
  const recent = `${DATE}T10:00:00.000Z`;
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1,
    entries: {
      [`2025-01-01|${G1}|msg:1111111111111111|u:u1`]: {
        dispositionId: 'old', status: 'handled', groupId: G1, date: '2025-01-01',
        eventId: 'msg:1111111111111111', handledAt: old, history: [],
      },
      [`${DATE}|${G1}|msg:2222222222222222|u:u1`]: {
        dispositionId: 'recent', status: 'handled', groupId: G1, date: DATE,
        eventId: 'msg:2222222222222222', handledAt: recent,
        history: [{ dispositionId: 'old-history', status: 'failed', handledAt: old, supersededAt: old }],
      },
      [`${DATE}|${G1}|msg:3333333333333333|u:u1`]: {
        dispositionId: 'bad-time', status: 'failed', groupId: G1, date: DATE,
        eventId: 'msg:3333333333333333', handledAt: 'not-a-date', history: [],
      },
    },
  }));
  const result = await pruneDispositionLedgers({ now: new Date(`${DATE}T23:35:00+08:00`) });
  expect(result.removed).toBeGreaterThanOrEqual(2);
  expect(result.quarantined).toBe(1);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toEqual([`${DATE}|${G1}|msg:2222222222222222|u:u1`]);
  expect(partition.entries[`${DATE}|${G1}|msg:2222222222222222|u:u1`].history).toEqual([]);
  expect(partition.quarantined).toHaveLength(1);
  expect(partition.quarantined[0].quarantineReason).toBe('invalid_timestamps');
});

test('P1-6/P2-1 no-action stateApplied false; attempts keep prior executor', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  db.modifyUser.mockRejectedValueOnce(new Error('synthetic state failure'));
  const failed = await postDisposition(correctionBody(event.eventId));
  expect(failed.status).toBe(400);
  const retried = await postDisposition(correctionBody(event.eventId), g1Token);
  expect(retried.status).toBe(200);
  expect(retried.body.disposition.attempts).toHaveLength(2);
  expect(retried.body.disposition.attempts[0].handledBy).toBe('synthetic-chief');
  expect(retried.body.disposition.attempts[1].handledBy).toBe('synthetic-g1');

  messagesByGroup[G1] = [{
    id: 'msg-syn-noaction', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成含糊汇报', timestamp: at('19:00:00'),
  }];
  inboxByGroup[G1] = [{
    id: 'inbox-na', groupId: G1, date: DATE, status: 'pending',
    type: 'pending_review', reason: 'ambiguous', messageId: 'msg-syn-noaction', userId: 'u1',
  }];
  auditByGroup[G1] = [];
  const naEvent = (await messageEvents()).events[0];
  const noAction = await postDisposition({
    groupId: G1, date: DATE, eventId: naEvent.eventId, userId: 'u1',
    dispositionType: 'no_action', reason: '合成确认无需动作',
    approvalBasis: 'standing_authorization',
  });
  expect(noAction.status).toBe(201);
  expect(noAction.body.disposition).toMatchObject({
    status: 'handled', stateApplied: false, stateCommandRequired: false,
  });
});

test('P0-1 revoke after disposition stales it and re-blocks gate', async () => {
  seedUnrecordedG1();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
  auditByGroup[G1].push({
    id: 'a-syn-revoke', createdAt: `${DATE}T11:00:00.000Z`, phase: 'revoke',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'message_revoked', userId: 'u1', details: {},
  });
  const after = await messageEvents();
  expect(after.events[0].revoked).toBe(true);
  expect(after.events[0].handled).toBe(false);
  expect(after.events[0].disposition.stale).toBe(true);
  expect(after.summary.gate.balanced).toBe(false);
});
