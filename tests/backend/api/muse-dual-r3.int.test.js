// 双模复核第三轮整改合成测试：高定级 P0/P1 逐项。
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
  acquireDispositionExecutionLock, buildMuseRouter,
  createDispositionClaimGuard, migrateLegacyDispositionLedger,
  pruneDispositionLedgers,
} from '../../../backend/routes/muse.js';
import { resolveDayStartBalance } from '../../../backend/checkin-detector.js';
import { CheckinOrchestrator } from '../../../backend/domain/checkin/orchestrator.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
let dir, app, db, chiefToken, sendStats, currentNow, previewHook;
let messagesByGroup, inboxByGroup, auditByGroup, users, recordsByGroup;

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
  currentNow = new Date(`${DATE}T23:35:00+08:00`);
  previewHook = null;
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
    listAuditLogs: jest.fn(async ({ groupId, date }) => (auditByGroup[groupId] || [])
      .filter(entry => (entry._fileDate || DATE) === date)),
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

test('P0-1 cross-member stale not masked by other member handled', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const staleId = created.body.disposition.dispositionId;
  // 编辑后成员变 u1b，u1b 处置完成，整体 handled 不得掩盖 u1 stale。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '合成代报补读汇报改' };
  auditByGroup[G1] = [{
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1b',
    details: { saved: 0, results: [{ success: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u1b' }] },
  }];
  const edited = (await messageEvents()).events[0];
  expect(edited.memberUserIds).toEqual(['u1b']);
  const other = await postDisposition(correctionBody(event.eventId, {
    userId: 'u1b', payload: { unreadDays: 1 }, correctionDays: 3, formulaText: '未读4−3=1',
  }));
  expect(other.status).toBe(201);
  const after = await messageEvents();
  expect(after.events[0].handled).toBe(true);
  expect(after.events[0].staleStateAppliedBlocking).toBe(true);
  expect(after.summary.gate.balanced).toBe(false);
  // adjustment 冲销 u1 stale 后解除。
  const reversed = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 6 }, correctionDays: 5, formulaText: null,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    linkedDispositionId: staleId, reason: '合成跨成员 stale 冲销',
  }));
  expect(reversed.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
});

test('P0-1 old no-version edit visibility across audit day window', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}`]: {
        dispositionId: 'legacy-noversion', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
        dispositionType: 'corrected', status: 'handled', registerOnly: false,
        action: 'set_unread_days', payload: { unreadDays: 1 }, correctionDays: 5,
        formulaText: '未读6−5=1', reason: '合成人工核对',
        approvalBasis: 'designated_handler', handledBy: 'synthetic-chief',
        handledAt: `${DATE}T15:35:00.000Z`, claimedAt: `${DATE}T15:35:00.000Z`,
        stateApplied: true, fingerprint: 'legacy-fp', history: [],
      },
    },
  }));
  users[0].unreadDays = 1;
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
  // 次日编辑：审计落在次日文件，查询窗口须覆盖到今日。
  currentNow = new Date('2027-01-02T10:00:00+08:00');
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '大家晚上好' };
  auditByGroup[G1] = [{
    id: 'a-edit-next', _fileDate: '2027-01-02',
    createdAt: '2027-01-02T01:00:00.000Z', phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  }];
  const after = await messageEvents();
  expect(after.events[0].edited).toBe(true);
  expect(after.events[0].staleStateAppliedBlocking).toBe(true);
  expect(after.summary.gate.balanced).toBe(false);
});

test('P0-2 double-empty credentials without atomic proof is uncertain', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [`${DATE}|${G1}|${event.eventId}|u:u1`]: {
        dispositionId: 'seed-uncertain-no-proof', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
        dispositionType: 'corrected', status: 'uncertain',
        executionStage: 'state_executing', stateCommandRequired: true,
        registerOnly: false, action: body.action, payload: body.payload,
        correctionDays: 5, formulaText: body.formulaText,
        formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
        reason: body.reason, approvalBasis: body.approvalBasis,
        handledBy: 'synthetic-chief', handledAt: null,
        claimedAt: new Date(at('23:35:00') - 10 * 60 * 1000).toISOString(),
        claimNonce: 'seed-nonce', claimReleased: true, executionVersion: 1,
        stateApplied: false, fingerprint: 'seed-fp', history: [],
      },
    },
  }));
  // 两路查询成功为空、余额恰回修正前 6：无完整性证明不得推断未执行。
  const res = await postDisposition(body);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('P0-4 unresolved members confirmed one by one; self+proxy includes sender', async () => {
  seedUnrecorded({ auditUserId: null });
  auditByGroup[G1][0].details.results = [
    { success: false, reason: 'invalid_date', date: '2027-27-31', userName: 'Synthetic Unknown One' },
    { success: false, reason: 'invalid_date', date: '2027-27-31', userName: 'Synthetic Unknown Two' },
  ];
  const event = (await messageEvents()).events[0];
  expect(event.unresolvedMemberCount).toBe(2);
  expect(event.unresolvedMemberRefs).toHaveLength(2);
  const noRef = await postDisposition(correctionBody(event.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成确认记录',
  }));
  expect(noRef.status).toBe(409);
  expect(noRef.body.code).toBe('MUSE_DISPOSITION_UNRESOLVED_MEMBER_REF_REQUIRED');
  const [ref1, ref2] = event.unresolvedMemberRefs;
  const first = await postDisposition(correctionBody(event.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成确认其一', unresolvedMemberRef: ref1,
  }));
  expect(first.status).toBe(201);
  // 一条确认不得解除全部：仍阻塞。
  const midway = await messageEvents();
  expect(midway.events[0].identityUncertainBlocking).toBe(true);
  expect(midway.summary.gate.balanced).toBe(false);
  const second = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    registerOnly: true, correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成管理员确认其二补登记', approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成确认其二', memberConfirmation: true,
    unresolvedMemberRef: ref2,
  });
  expect(second.status).toBe(201);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);

  // 自报+代报混合含本人。
  seedUnrecorded({ auditUserId: null });
  auditByGroup[G1][0].details.results = [
    { success: false, reason: 'invalid_date', date: '2027-27-31', userName: '我' },
    { success: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u1b' },
  ];
  const mixed = (await messageEvents()).events[0];
  expect(mixed.memberUserIds).toEqual(['u1', 'u1b']);
});

test('P0-5 legacy stale same-params idempotent zero execution; dual-key double terminal blocks', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  const legacyEntry = {
    dispositionId: 'legacy-stale', eventId: event.eventId, groupId: G1,
    date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
    dispositionType: 'corrected', status: 'handled', registerOnly: false,
    action: body.action, payload: body.payload, correctionDays: 5,
    formulaText: body.formulaText,
    formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
    reason: body.reason, approvalBasis: body.approvalBasis, approvalNote: null,
    handledBy: 'synthetic-chief', handledAt: `${DATE}T15:35:00.000Z`,
    claimedAt: `${DATE}T15:35:00.000Z`, stateApplied: true,
    boundMessageVersion: '0'.repeat(32), fingerprint: 'legacy-fp', history: [],
  };
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1, entries: { [`${DATE}|${G1}|${event.eventId}`]: legacyEntry },
  }));
  users[0].unreadDays = 1;
  const resubmit = await postDisposition(body);
  expect(resubmit.status).toBe(200);
  expect(resubmit.body.idempotent).toBe(true);
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect((await messageEvents()).summary.gate.balanced).toBe(false);

  // 双键并存：分区有效终态 + 旧键有效终态（不同 id、都已改状态）阻塞。
  const partitionEntry = {
    ...legacyEntry, dispositionId: 'partition-valid',
    boundMessageVersion: event.messageVersion, fingerprint: 'partition-fp',
  };
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1,
    entries: { [`${DATE}|${G1}|${event.eventId}|u:u1`]: partitionEntry },
  }));
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}`]: {
        ...legacyEntry, boundMessageVersion: event.messageVersion,
      },
    },
  }));
  const dual = await messageEvents();
  expect(dual.events[0].staleStateAppliedBlocking).toBe(true);
  expect(dual.summary.gate.balanced).toBe(false);
});

test('P0-5 2026-12-31 two registerOnly legacy fixture migration+resubmit+gate', async () => {
  const D31 = '2026-12-31';
  users[0].unreadDays = 1;
  users[1].unreadDays = 1;
  messagesByGroup[G1] = [
    {
      id: 'msg-syn-31a', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: '合成补读汇报甲', timestamp: Date.parse(`${D31}T17:00:00+08:00`),
    },
    {
      id: 'msg-syn-31b', chatId: G1,
      from: { id: '10000000011@s.whatsapp.net', name: 'Synthetic User B' },
      message: '合成补读汇报乙', timestamp: Date.parse(`${D31}T22:18:00+08:00`),
    },
  ];
  auditByGroup[G1] = ['msg-syn-31a', 'msg-syn-31b'].map((messageId, index) => ({
    id: `a-31-${index}`, _fileDate: D31,
    createdAt: `${D31}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId, result: 'processed', reason: 'invalid_date',
    userId: index === 0 ? 'u1' : 'u1b',
    details: {
      saved: 0,
      results: [{
        success: false, reason: 'invalid_date', date: '2026-12-27-31',
        userId: index === 0 ? 'u1' : 'u1b',
      }],
    },
  }));
  const before = await messageEvents(G1, D31);
  expect(before.events).toHaveLength(2);
  const [eventA, eventB] = before.events;
  const entryFor = (event, userId, formula) => ({
    dispositionId: `legacy-31-${userId}`, eventId: event.eventId, groupId: G1,
    date: D31, userId, classification: 'unrecorded_invalid_date',
    dispositionType: 'registered', status: 'registered', registerOnly: true,
    action: null, payload: {}, correctionDays: formula.completedDays,
    formulaText: `未读${formula.previousUnreadDays}−${formula.completedDays}=${formula.nextUnreadDays}`,
    formula, reason: '合成补登记', approvalBasis: 'admin_approved',
    approvalNote: '合成批准记录', memberConfirmation: false,
    handledBy: 'synthetic-chief', handledAt: `${D31}T15:35:00.000Z`,
    claimedAt: `${D31}T15:35:00.000Z`, stateApplied: false,
    fingerprint: `legacy-31-fp-${userId}`, history: [],
  });
  const formulaA = { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' };
  const formulaB = { previousUnreadDays: 4, completedDays: 3, nextUnreadDays: 1, kind: 'backfill' };
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${D31}|${G1}|${eventA.eventId}`]: entryFor(eventA, 'u1', formulaA),
      [`${D31}|${G1}|${eventB.eventId}`]: entryFor(eventB, 'u1b', formulaB),
    },
  }));
  expect((await messageEvents(G1, D31)).summary.gate.balanced).toBe(true);
  const bodyFor = (event, userId, formula) => ({
    groupId: G1, date: D31, eventId: event.eventId, userId,
    registerOnly: true, correctionDays: formula.completedDays,
    formulaText: `未读${formula.previousUnreadDays}−${formula.completedDays}=${formula.nextUnreadDays}`,
    formula, reason: '合成补登记', approvalBasis: 'admin_approved',
    approvalNote: '合成批准记录',
  });
  for (const body of [bodyFor(eventA, 'u1', formulaA), bodyFor(eventB, 'u1b', formulaB)]) {
    const res = await postDisposition(body);
    expect(res.status).toBe(200);
    expect(res.body.idempotent).toBe(true);
  }
  expect(db.modifyUser).not.toHaveBeenCalled();
  // 一次性迁移后旧文件损坏不阻断，gate 仍零阻塞、重交仍零执行。
  const migrated = await migrateLegacyDispositionLedger();
  expect(migrated.migratedGroups).toContain(G1);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.legacyMigrationComplete).toBe(true);
  expect(Object.keys(partition.entries)).toHaveLength(2);
  await fs.writeFile(legacyFile(), '{corrupt');
  expect((await messageEvents(G1, D31)).summary.gate.balanced).toBe(true);
  const again = await postDisposition(bodyFor(eventA, 'u1', formulaA));
  expect(again.body.idempotent).toBe(true);
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('P0-6 lock timeout does not delete held dependency; third request waits', async () => {
  const releaseA = await acquireDispositionExecutionLock(G1);
  const timedOut = await acquireDispositionExecutionLock(G1, { timeoutMs: 20 });
  expect(timedOut).toBeNull();
  let cAcquired = false;
  const cPromise = acquireDispositionExecutionLock(G1, { timeoutMs: 500 })
    .then(release => { cAcquired = true; return release; });
  await new Promise(resolve => { setTimeout(resolve, 60); });
  expect(cAcquired).toBe(false);
  releaseA();
  const releaseC = await cPromise;
  expect(cAcquired).toBe(true);
  releaseC();
});

test('P0-7 audit_pending edited to non_report blocks gate until finalize', async () => {
  seedUnrecorded();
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
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '大家晚上好' };
  auditByGroup[G1] = [{
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  }];
  const midway = await messageEvents();
  expect(midway.events[0].classification).toBe('non_report');
  expect(midway.events[0].pendingExecutedBlocking).toBe(true);
  expect(midway.summary.gate.balanced).toBe(false);
  const retried = await postDisposition(correctionBody(event.eventId));
  expect(retried.status).toBe(200);
  expect(db.modifyUser).toHaveBeenCalledTimes(1);
});

test('P1 audit_pending event disappeared can still finalize audit', async () => {
  seedUnrecorded();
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
  expect((await postDisposition(correctionBody(event.eventId))).status).toBe(503);
  messagesByGroup[G1] = [];
  auditByGroup[G1] = [];
  const retried = await postDisposition(correctionBody(event.eventId));
  expect(retried.status).toBe(200);
  expect(retried.body.disposition.status).toBe('handled');
  expect(db.modifyUser).toHaveBeenCalledTimes(1);
});

test('P0-8 legacy boundMessageVersion matches and migrates on resubmit', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const legacyVersion = createHash('sha256').update(JSON.stringify({
    textHash: createHash('sha256').update('合成补读汇报').digest('hex'),
    edited: false, revoked: false,
    recordCount: 0, appliedRecordCount: 0, lockedRecordCount: 0,
    parsedDate: '2027-27-31', parsedDays: null, memberUserIds: ['u1'],
  })).digest('hex').slice(0, 32);
  const body = correctionBody(event.eventId);
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [`${DATE}|${G1}|${event.eventId}|u:u1`]: {
        dispositionId: 'legacy-bound', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', classification: 'unrecorded_invalid_date',
        dispositionType: 'corrected', status: 'handled', registerOnly: false,
        action: body.action, payload: body.payload, correctionDays: 5,
        formulaText: body.formulaText,
        formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
        reason: body.reason, approvalBasis: body.approvalBasis, approvalNote: null,
        handledBy: 'synthetic-chief', handledAt: `${DATE}T15:35:00.000Z`,
        claimedAt: `${DATE}T15:35:00.000Z`, stateApplied: true,
        boundMessageVersion: legacyVersion, fingerprint: 'legacy-bound-fp', history: [],
      },
    },
  }));
  users[0].unreadDays = 1;
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
  const resubmit = await postDisposition(body);
  expect(resubmit.body.idempotent).toBe(true);
  expect(db.modifyUser).not.toHaveBeenCalled();
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  const migrated = partition.entries[`${DATE}|${G1}|${event.eventId}|u:u1`];
  expect(migrated.boundMessageVersion).toBe(event.messageVersion);
  expect(migrated.boundMessageVersionMigratedFrom).toBe('legacy_sha256');
});

test('P0-9 staleRedispose backfill re-deduction rejected, adjustment allowed', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  expect((await postDisposition(correctionBody(event.eventId))).status).toBe(201);
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '大家晚上好' };
  auditByGroup[G1] = [{
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  }];
  const rededuct = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 0 }, correctionDays: 1, formulaText: '未读1−1=0',
    reason: '合成借 stale 再扣',
  }));
  expect(rededuct.status).toBe(409);
  expect(users[0].unreadDays).toBe(1);
  const reversed = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 6 }, correctionDays: 5, formulaText: null,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    reason: '合成冲销',
  }));
  expect(reversed.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
});

test('P0-10 final recheck compares dataRevision', async () => {
  const ready = await readiness();
  expect(ready.ready).toBe(true);
  let calls = 0;
  previewHook = () => {
    calls += 1;
    // send 内 evaluate 顺序：首轮、第二轮、最终复核；最终轮改余额。
    if (calls === 3) users[0].unreadDays = 5;
  };
  const send = await request(app).post('/api/muse/statistics/send')
    .set(auth(chiefToken))
    .send({ groupId: G1, previewHash: ready.previewHash, dataRevision: ready.dataRevision });
  expect(send.status).toBe(409);
  expect(sendStats).not.toHaveBeenCalled();
});

test('C-P0-7 minimal structure empty from / text without body / empty elements fail closed', async () => {
  messagesByGroup[G1] = [{ id: 'm1', chatId: G1, timestamp: at('17:00:00'), from: {}, raw: { messageType: 'text' } }];
  expect((await messageEvents()).coverage.messagesUnavailable).toBe(true);
  messagesByGroup[G1] = [{
    id: 'm1', chatId: G1, timestamp: at('17:00:00'),
    from: { id: '10000000001@s.whatsapp.net' }, raw: { messageType: 'text' },
  }];
  expect((await messageEvents()).coverage.messagesUnavailable).toBe(true);
  messagesByGroup[G1] = [];
  recordsByGroup[G1] = [{}];
  expect((await messageEvents()).coverage.recordsUnavailable).toBe(true);
  recordsByGroup[G1] = [];
  inboxByGroup[G1] = [{}];
  expect((await messageEvents()).coverage.inboxUnavailable).toBe(true);
  inboxByGroup[G1] = [];
  auditByGroup[G1] = [{}];
  expect((await messageEvents()).coverage.auditUnavailable).toBe(true);
});

test('P1 zero-balance decision invalid values, partial coverage, rawTextHash', async () => {
  const seedZero = decisions => {
    messagesByGroup[G1] = [{
      id: 'msg-zero', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: '全部补完', timestamp: at('17:00:00'),
    }];
    auditByGroup[G1] = [{
      id: 'a-zero', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
      groupId: G1, messageId: 'msg-zero', result: 'ignored', reason: 'duplicate',
      userId: 'u1', rawText: '全部补完',
      details: { saved: 0, results: [], idempotentIgnoredDecisions: decisions },
    }];
    users[0].unreadDays = 0;
  };
  seedZero([{ userId: 'u1', balance: null, businessDate: DATE, kind: 'all_catch_up' }]);
  expect((await messageEvents()).events[0].classification).not.toBe('duplicate');
  seedZero([{ userId: 'u1', balance: 0, businessDate: DATE, kind: 'bogus' }]);
  expect((await messageEvents()).events[0].classification).not.toBe('duplicate');
  // 部分覆盖：审计结果含 u1b，决定只有 u1。
  seedZero([{ userId: 'u1', balance: 0, businessDate: DATE, kind: 'all_catch_up' }]);
  auditByGroup[G1][0].details.results = [{ userId: 'u1' }, { userId: 'u1b' }];
  expect((await messageEvents()).events[0].classification).not.toBe('duplicate');
  // rawTextHash 闭环（rawText 截断/缺失时）。
  seedZero([{ userId: 'u1', balance: 0, businessDate: DATE, kind: 'all_catch_up' }]);
  auditByGroup[G1][0].rawText = null;
  auditByGroup[G1][0].details.rawTextHash = createHash('sha256').update('全部补完').digest('hex');
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
});

test('P1 adjustment source action limit and reversal cap', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  const sourceId = created.body.disposition.dispositionId;
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '大家晚上好' };
  auditByGroup[G1] = [{
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  }];
  // 超额冲销 6 > 来源扣减 5。
  const over = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 7 }, correctionDays: 6, formulaText: null,
    formula: { previousUnreadDays: 1, completedDays: 6, nextUnreadDays: 7, kind: 'adjustment' },
    linkedDispositionId: sourceId, reason: '合成超额冲销',
  }));
  expect(over.status).toBe(409);
  expect(users[0].unreadDays).toBe(1);
  const ok = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 6 }, correctionDays: 5, formulaText: null,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    linkedDispositionId: sourceId, reason: '合成足额冲销',
  }));
  expect(ok.status).toBe(201);
  // 同一来源不得重复冲销（再编辑后以原来源再冲）。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '合成补读汇报再改' };
  const again = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 7 }, correctionDays: 1, formulaText: null,
    formula: { previousUnreadDays: 6, completedDays: 1, nextUnreadDays: 7, kind: 'adjustment' },
    linkedDispositionId: sourceId, reason: '合成重复冲销',
  }));
  expect(again.status).toBe(409);
  expect(users[0].unreadDays).toBe(6);
});

test('P1 fingerprint binds memberConfirmation/linked/formula', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  expect((await postDisposition(correctionBody(event.eventId))).status).toBe(201);
  const changedConfirmation = await postDisposition(correctionBody(event.eventId, {
    memberConfirmation: true,
  }));
  expect(changedConfirmation.status).toBe(409);
  expect(changedConfirmation.body.code).toBe('MUSE_DISPOSITION_CONFLICT');
  const changedLinked = await postDisposition(correctionBody(event.eventId, {
    linkedDispositionId: 'some-other-id',
  }));
  expect(changedLinked.status).toBe(409);
  expect(db.modifyUser).toHaveBeenCalledTimes(1);
});

test('P1 lastReset missing does not use fresh balance', async () => {
  const base = {
    userId: 'u1', appliedRecords: [{ id: 'r1', date: DATE }],
    appliedDays: 5, freshBalance: 1, eventDate: DATE, referenceDate: DATE, config: {},
  };
  const missing = await resolveDayStartBalance({
    ...base, db: { getConfig: async () => ({}) },
  });
  expect(missing).toBe(4);
  const empty = await resolveDayStartBalance({
    ...base, db: { getConfig: async () => ({ lastReset: '' }) },
  });
  expect(empty).toBe(4);
  const present = await resolveDayStartBalance({
    ...base, db: { getConfig: async () => ({ lastReset: DATE }) },
  });
  expect(present).toBe(6);
  const invalidDate = await resolveDayStartBalance({
    ...base, db: { getConfig: async () => ({ lastReset: '2027-02-31' }) },
  });
  expect(invalidDate).toBe(4);
});

test('P1 quarantine old format expires by original entry time', async () => {
  const old = new Date(Date.parse(`${DATE}T00:00:00Z`) - 400 * 86400000).toISOString();
  const recent = `${DATE}T10:00:00.000Z`;
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true, entries: {},
    quarantined: [{
      key: `2025-01-01|${G1}|msg:1111111111111111|u:u1`,
      entry: {
        dispositionId: 'old-q', status: 'uncertain', handledAt: old,
        attempts: [{ handledBy: 'synthetic', claimedAt: old, outcome: 'failed', finishedAt: old }],
      },
      quarantinedAt: recent, quarantineReason: 'uncertain_expired',
    }],
  }));
  const result = await pruneDispositionLedgers({ now: new Date(`${DATE}T23:35:00+08:00`) });
  expect(result.removed).toBeGreaterThanOrEqual(1);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.quarantined).toBeUndefined();
});

test('P0-3 guard factory reads real ledger nonce', async () => {
  const key = `${DATE}|${G1}|msg:aaaaaaaaaaaaaaaa|u:u1`;
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [key]: {
        dispositionId: 'guard-1', eventId: 'msg:aaaaaaaaaaaaaaaa', groupId: G1,
        date: DATE, userId: 'u1', status: 'applying',
        executionStage: 'state_executing', claimNonce: 'nonce-b',
        executionVersion: 2, handledAt: null, claimedAt: `${DATE}T15:00:00.000Z`,
        history: [],
      },
    },
  }));
  const staleGuard = createDispositionClaimGuard({
    groupId: G1, key, claimNonce: 'nonce-a', executionVersion: 1,
    structuredFormula: { previousUnreadDays: 6 }, action: 'set_unread_days',
  });
  expect(() => staleGuard({ unreadDays: 6 })).toThrow(
    expect.objectContaining({ code: 'MUSE_DISPOSITION_OWNERSHIP_LOST' }),
  );
  const freshGuard = createDispositionClaimGuard({
    groupId: G1, key, claimNonce: 'nonce-b', executionVersion: 2,
    structuredFormula: { previousUnreadDays: 6 }, action: 'set_unread_days',
  });
  expect(() => freshGuard({ unreadDays: 6 })).not.toThrow();
});

test('P1 orchestrator zero-decision audit failure is not swallowed', async () => {
  const orchestrator = new CheckinOrchestrator({
    db: {
      getAutoCheckinConfig: async () => ({ enabled: true, monitoredGroups: [G1] }),
      getUsers: async () => [{
        id: 'u1', name: 'Synthetic User A', primaryGroupId: G1,
        unreadDays: 0, isRead: true, frozen: false,
        whatsapp_contact_id: '10000000001@s.whatsapp.net',
      }],
      getCheckinRecords: async () => [],
      listReadingStateEvents: async () => [],
      getUserById: async () => null,
    },
    messageBus: { on: () => {}, emit: () => {} },
  });
  // DATA_DIR 指向文件而非目录，使审计落盘失败。
  const blocker = path.join(dir, 'blocker');
  await fs.writeFile(blocker, 'x');
  const previousDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = blocker;
  try {
    await expect(orchestrator.applyAutoCheckin({
      id: 'msg-zero-orch', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
      message: '全部补完', timestamp: at('17:00:00'),
    })).rejects.toThrow();
  } finally {
    process.env.DATA_DIR = previousDataDir;
  }
});
