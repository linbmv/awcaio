// 双模复核第五轮整改合成测试：高定级并集 P0x10+P1 逐项。
// 生产账本形态据 krarm 只读核实（字段名/形态脱敏）：两条三段键、
// registerOnly=true 且 stateApplied=true、无 formula 对象、无
// boundMessageVersion、fingerprint 存在、history 空。
// 全部合成数据，不含真实姓名/群ID/原文。
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAdminAuth } from '../../../backend/middleware/auth.js';
import { generateApiToken } from '../../../backend/routes/api-token.js';
import { buildMuseRouter } from '../../../backend/routes/muse.js';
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
const hmacVersion = payload => createHmac('sha256', 'synthetic-version-secret-0123456789')
  .update(JSON.stringify(payload)).digest('hex').slice(0, 32);

test('R5-1 audit window span>retention: window days kept, retained files all queried, coverage incomplete', async () => {
  auditQueryDates = [];
  const result = await messageEvents(G1, '2026-12-01');
  const queried = [...new Set(auditQueryDates)].sort();
  // 目标窗口 UTC 日必含 + 保留窗最近 8 个 UTC 日，无中间已清理日冒充。
  expect(queried).toEqual([
    '2026-11-30', '2026-12-01',
    '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28',
    '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01',
  ]);
  expect(result.coverage.withinRetention).toBe(false);
  expect(result.coverage.complete).toBe(false);
  expect(result.summary.gate.balanced).toBe(false);
});

test('R5-1b history admin approval version-checked before covering stale', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const staleSource = terminalEntry(event.eventId, { dispositionId: 'src-a' });
  const adminNoAction = terminalEntry(event.eventId, {
    dispositionId: 'admin-na', dispositionType: 'no_action', action: null,
    payload: {}, correctionDays: null, formula: null, formulaText: null,
    approvalBasis: 'admin_approved', approvalNote: '批准人：合成管理员；出处：合成批准记录',
    stateApplied: false, linkedDispositionId: 'src-a',
    boundMessageVersion: 'old-version-not-current',
  });
  const top = terminalEntry(event.eventId, {
    dispositionId: 'top-b', boundMessageVersion: event.messageVersion,
    history: [staleSource, adminNoAction],
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: top });
  // 旧版本管理员批准不覆盖当前 stale。
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
  adminNoAction.boundMessageVersion = event.messageVersion;
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: top });
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(0);
  // 批准字段不全（approvalNote 空）的 admin_approved 不产生效力。
  adminNoAction.approvalNote = '';
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: top });
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
});

test('R5-2 stock intent without executionId not credential-complete; with executionId double-empty proves not executed', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const body = correctionBody(event.eventId);
  const entry = terminalEntry(event.eventId, {
    dispositionId: 'disp-stock', status: 'applying',
    executionStage: 'state_executing', stateApplied: false,
    claimedAt: `${DATE}T10:00:00.000Z`, handledAt: null,
    fingerprint: fingerprintOf({
      ...body,
      formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
    }),
    executionIntent: { credentialAtomic: true },
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: entry });
  const uncertainRes = await postDisposition(body);
  expect(uncertainRes.status).toBe(409);
  expect(uncertainRes.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(users[0].unreadDays).toBe(6);
  entry.executionIntent = { credentialAtomic: true, executionId: 'disp-stock' };
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: entry });
  const retried = await postDisposition(body);
  expect(retried.status).toBe(200);
  expect(users[0].unreadDays).toBe(1);
});

test('R5-4 pure-parse unresolved target blocks recorded; era3 stock binds ref', async () => {
  seedUnrecorded();
  recordsByGroup[G1] = [{
    id: 'rec-1', messageId: 'msg-syn-1', userId: 'u1', date: DATE,
    days: 5, timestamp: at('17:00:00'), chatId: G1,
  }];
  detectorOverride = {
    hasKeyword: () => true,
    looksLikeCheckinReport: () => true,
    parseMessage: () => ({ userName: 'Unknown Proxy Person' }),
  };
  auditByGroup[G1][0].reason = 'processed';
  auditByGroup[G1][0].details.results = [{ userId: 'u1', date: DATE, days: 5 }];
  let event = (await messageEvents()).events[0];
  expect(event.classification).toBe('recorded');
  expect(event.unresolvedMemberCount).toBe(1);
  expect(event.identityUncertainBlocking).toBe(true);
  expect((await messageEvents()).summary.gate.balanced).toBe(false);
  // era3 存量绑定只绑未解析数量：无 ref 不沿用，带当前 ref 才认。
  const era3Version = hmacVersion({
    text: messagesByGroup[G1][0].message, edited: false, revoked: false,
    records: [['u1', 5, DATE, false, false]],
    parsedDate: DATE, parsedDays: 5,
    memberUserIds: ['u1'], unresolvedMemberCount: 1,
  });
  const stock = terminalEntry(event.eventId, { boundMessageVersion: era3Version });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: stock });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(false);
  stock.unresolvedMemberRef = event.unresolvedMemberRefs[0];
  stock.memberConfirmation = true;
  stock.approvalBasis = 'admin_approved';
  stock.approvalNote = '合成管理员批准出处';
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: stock });
  event = (await messageEvents()).events[0];
  expect(event.disposition.stale).toBe(false);
});

test('R5-5 container message types without text fail-closed; true non-text ok', async () => {
  // R7 契约：buttons/list/template 正文已完整提取，空正文
  // 证明确无正文不误挡（见下）；容器壳类型仍 fail-closed。
  for (const type of ['ephemeralMessage', 'viewOnceMessage', 'protocolMessage',
    'deviceSentMessage']) {
    messagesByGroup[G1] = [{
      id: 'msg-c', chatId: G1, from: { id: '10000000001@s.whatsapp.net', name: 'S' },
      message: '', timestamp: at('17:00:00'), raw: { messageType: type },
    }];
    const result = await messageEvents();
    expect(result.coverage.messagesUnavailable).toBe(true);
    expect(result.summary.gate.balanced).toBe(false);
  }
  messagesByGroup[G1] = [{
    id: 'msg-img', chatId: G1, from: { id: '10000000001@s.whatsapp.net', name: 'S' },
    message: '', timestamp: at('17:00:00'), raw: { messageType: 'imageMessage' },
  }];
  expect((await messageEvents()).coverage.messagesUnavailable).toBe(false);
  for (const type of ['buttonsMessage', 'listMessage', 'templateMessage']) {
    messagesByGroup[G1] = [{
      id: 'msg-c', chatId: G1, from: { id: '10000000001@s.whatsapp.net', name: 'S' },
      message: '', timestamp: at('17:00:00'), raw: { messageType: type },
    }];
    expect((await messageEvents()).coverage.messagesUnavailable).toBe(false);
  }
});

test('R5-7 era2 stock candidate does not downgrade raw edit detection', async () => {
  seedUnrecorded();
  const era2Version = hmacVersion({
    text: messagesByGroup[G1][0].message, edited: false, revoked: false,
    records: [], parsedDate: '2027-27-31', parsedDays: null,
    memberUserIds: ['u1'], unresolvedMemberCount: 0,
  });
  const event = (await messageEvents()).events[0];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      boundMessageVersion: era2Version,
    }),
  });
  expect((await messageEvents()).events[0].disposition.stale).toBe(false);
  messagesByGroup[G1][0].raw = { edited: true };
  const after = await messageEvents();
  expect(after.events[0].edited).toBe(true);
  expect(after.events[0].disposition.stale).toBe(true);
  expect(after.summary.staleStateAppliedBlocking).toBeGreaterThan(0);
});

test('R5-8 admin partial adjustment does not early-cover; deduction by actual diff both directions', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const mkTop = (source, cover) => terminalEntry(event.eventId, {
    dispositionId: 'top-c', boundMessageVersion: event.messageVersion,
    history: [source], ...cover,
  });
  // 登记3实际5：冲销3仍阻塞，冲销5才解除。
  const sourceUnder = terminalEntry(event.eventId, {
    dispositionId: 'src-under', correctionDays: 3,
    previousState: { unreadDays: 6 }, nextState: { unreadDays: 1 },
  });
  const adj = days => ({
    dispositionId: `adj-${days}`, dispositionType: 'corrected',
    formula: { previousUnreadDays: 1, completedDays: days, nextUnreadDays: 1 + days, kind: 'adjustment' },
    correctionDays: days, formulaText: `未读1+${days}=${1 + days}`,
    linkedDispositionId: 'src-under',
    approvalBasis: 'admin_approved', approvalNote: '批准人：合成管理员；出处：合成批准记录',
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: mkTop(sourceUnder, adj(3)),
  });
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: mkTop(sourceUnder, adj(5)),
  });
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(0);
  // 登记5实际3：足额冲销3可解除（P1 足额可解除）。
  const sourceOver = terminalEntry(event.eventId, {
    dispositionId: 'src-over', correctionDays: 5,
    previousState: { unreadDays: 6 }, nextState: { unreadDays: 3 },
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: mkTop(sourceOver, {
      ...adj(3), linkedDispositionId: 'src-over',
    }),
  });
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(0);
});

test('R5-9 orphan history pending adjustment counts pending', async () => {
  const orphanTop = terminalEntry('msg:aaaaaaaaaaaaaaaa', {
    dispositionId: 'orphan-top', dispositionType: 'no_action', action: null,
    payload: {}, correctionDays: null, formula: null, formulaText: null,
    approvalBasis: 'admin_approved', approvalNote: '批准人：合成管理员；出处：合成批准记录',
    stateApplied: false, linkedDispositionId: 'orphan-src',
    history: [
      terminalEntry('msg:aaaaaaaaaaaaaaaa', { dispositionId: 'orphan-src' }),
      terminalEntry('msg:aaaaaaaaaaaaaaaa', {
        dispositionId: 'orphan-adj', status: 'applying',
        executionStage: 'audit_pending', stateApplied: true,
        formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
        linkedDispositionId: 'orphan-src',
      }),
    ],
  });
  await seedPartition({ [`${DATE}|${G1}|msg:aaaaaaaaaaaaaaaa|u:u1`]: orphanTop });
  const result = await messageEvents();
  expect(result.summary.orphanExecutedBlocking).toBeGreaterThanOrEqual(1);
  expect(result.summary.pendingExecutedBlocking).toBeGreaterThanOrEqual(1);
  expect(result.summary.gate.balanced).toBe(false);
});

test('R5-10 one adjustment linked/supersedes different deductions does not double-cover', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const a = terminalEntry(event.eventId, { dispositionId: 'src-a5' });
  const b = terminalEntry(event.eventId, {
    dispositionId: 'src-b1', correctionDays: 1,
    formula: { previousUnreadDays: 1, completedDays: 1, nextUnreadDays: 0, kind: 'today_read' },
    formulaText: '未读1−1=0',
    previousState: { unreadDays: 1 }, nextState: { unreadDays: 0 },
  });
  const c = terminalEntry(event.eventId, {
    dispositionId: 'adj-c', boundMessageVersion: event.messageVersion,
    formula: { previousUnreadDays: 0, completedDays: 5, nextUnreadDays: 5, kind: 'adjustment' },
    correctionDays: 5, formulaText: '未读0+5=5',
    linkedDispositionId: 'src-a5', supersedesDispositionId: 'src-b1',
    history: [a, b],
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: c });
  // A 已覆盖、B 未覆盖：仍阻塞恰 1。
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
});

test('R5-6 legacy two 2026-12-31: restart recognize, shape-extra/missing fields, orphan/parse/audit-missing no re-block', async () => {
  const BIZ = '2026-12-31';
  messagesByGroup[G1] = [
    { id: 'msg-leg-a', chatId: G1, from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic Sender' }, message: '合成补读汇报甲', timestamp: Date.parse(`${BIZ}T17:00:00+08:00`) },
    { id: 'msg-leg-b', chatId: G1, from: { id: '10000000011@s.whatsapp.net', name: 'Synthetic Sender B' }, message: '合成补读汇报乙', timestamp: Date.parse(`${BIZ}T22:18:00+08:00`) },
  ];
  auditByGroup[G1] = ['a', 'b'].map((suffix, index) => ({
    id: `a-leg-${suffix}`, _fileDate: BIZ, createdAt: `${BIZ}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: `msg-leg-${suffix}`,
    result: 'processed', reason: 'invalid_date', userId: index === 0 ? 'u1' : 'u1b',
    details: { saved: 0, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2026-27-31', userId: index === 0 ? 'u1' : 'u1b' }] },
  }));
  users[0].unreadDays = 1;
  users[1].unreadDays = 1;
  const events = (await messageEvents(G1, BIZ)).events;
  expect(events).toHaveLength(2);
  const legacyBody = (eventId, userId, correctionDays, formulaText) => ({
    groupId: G1, date: BIZ, eventId, userId, action: null, payload: {},
    correctionDays, formulaText, reason: '合成补登记人工修正',
    approvalBasis: 'admin_approved', approvalNote: '批准人：合成管理员；出处：合成批准记录',
    registerOnly: true, dispositionType: 'registered',
  });
  const bodies = [
    legacyBody(events[0].eventId, 'u1', 5, '未读6−5=1'),
    legacyBody(events[1].eventId, 'u1b', 3, '未读4−3=1'),
  ];
  const legacyEntries = {};
  bodies.forEach((body, index) => {
    legacyEntries[`${BIZ}|${G1}|${body.eventId}`] = {
      dispositionId: `legacy-r5-${index + 1}`, eventId: body.eventId,
      groupId: G1, date: BIZ,
      // 第二条形态外：缺 userId、缺 payload/history/attempts 等可选字段，
      // 带未知额外字段，仍须识别不重新阻塞。
      ...(index === 0 ? { userId: body.userId, payload: {}, history: [] } : {}),
      classification: 'unrecorded_invalid_date',
      dispositionType: 'registered', status: 'registered',
      registerOnly: true, action: null,
      correctionDays: body.correctionDays, formulaText: body.formulaText,
      reason: body.reason, approvalBasis: body.approvalBasis,
      approvalNote: body.approvalNote, handledBy: 'synthetic-chief',
      handledAt: `${BIZ}T15:35:00.000Z`, claimedAt: `${BIZ}T15:35:00.000Z`,
      stateApplied: true, previousState: null, nextState: null, changed: null,
      fingerprint: fingerprintOf({
        ...body, formula: {
          previousUnreadDays: index === 0 ? 6 : 4,
          completedDays: body.correctionDays, nextUnreadDays: 1,
          kind: 'backfill',
        },
      }),
      unknownExtraField: { nested: true },
    };
  });
  await fs.writeFile(legacyFile(), JSON.stringify({ version: 1, entries: legacyEntries }));
  // 真实重启识别：重建 router（启动迁移+清理），再对账。
  await buildApp();
  let result = await messageEvents(G1, BIZ);
  expect(result.events).toHaveLength(2);
  expect(result.events.every(event => event.handled)).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  // 两条同参重交各两次零写入。
  const modifyCalls = db.modifyUser.mock.calls.length;
  for (const body of bodies) {
    for (let i = 0; i < 2; i += 1) {
      const res = await postDisposition(body);
      expect(res.status).toBe(200);
      expect(res.body.idempotent).toBe(true);
    }
  }
  expect(db.modifyUser.mock.calls.length).toBe(modifyCalls);
  expect(users[0].unreadDays).toBe(1);
  expect(users[1].unreadDays).toBe(1);
  // 解析异常未知目标不随旧登记解除（第八轮 R6-P0-1）：
  // parse:unknown 归属不明，须逐 ref 管理员确认才放行。
  detectorOverride = {
    hasKeyword: () => true, looksLikeCheckinReport: () => true,
    parseMessage: () => { throw new Error('synthetic parse failure'); },
  };
  result = await messageEvents(G1, BIZ);
  expect(result.summary.identityUncertainBlocking).toBe(2);
  expect(result.summary.gate.balanced).toBe(false);
  // 审计缺失（分类漂移为 report_like）不重新阻塞。
  auditByGroup[G1] = [];
  detectorOverride = {
    hasKeyword: () => true, looksLikeCheckinReport: () => true,
    parseMessage: () => ({}),
  };
  result = await messageEvents(G1, BIZ);
  expect(result.events.every(event => event.handled)).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  // 事件完全消失（orphan）不重新阻塞。
  messagesByGroup[G1] = [];
  result = await messageEvents(G1, BIZ);
  expect(result.summary.orphanExecutedBlocking).toBe(0);
  expect(result.summary.gate.balanced).toBe(true);
});

test('R5-P1 zero-balance unattributed audit row not covered; admin note contract', async () => {
  seedUnrecorded();
  users[0].unreadDays = 0;
  const text = messagesByGroup[G1][0].message;
  auditByGroup[G1] = [{
    id: 'a-zero2', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'duplicate', userId: 'u1', rawText: text,
    details: {
      saved: 0,
      results: [{ userId: 'u1', reason: 'duplicate' }, { userName: 'Nobody Known', reason: 'duplicate' }],
      idempotentIgnoredDecisions: [{
        userId: 'u1', balance: 0, kind: 'all_catch_up', businessDate: DATE, rowKey: 'r#1',
      }],
      rawTextHash: createHash('sha256').update(text).digest('hex'),
    },
  }];
  expect((await messageEvents()).events[0].classification).not.toBe('duplicate');
  const event = (await messageEvents()).events[0];
  const badNote = await postDisposition(correctionBody(event.eventId, {
    approvalBasis: 'admin_approved', approvalNote: 'x',
  }));
  expect(badNote.status).toBe(400);
});

test('R5-P1 concurrent adjustments mutually exclusive; clearingChain non-admin cannot reverse valid terminal', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  expect(users[0].unreadDays).toBe(1);
  const sourceId = created.body.disposition.dispositionId;
  const adjBody = overrides => ({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 6 },
    correctionDays: 5,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    reason: '合成冲销核对', approvalBasis: 'designated_handler',
    linkedDispositionId: sourceId, ...overrides,
  });
  // 非管理员直接冲销当前有效终态被拒。
  const denied = await postDisposition(adjBody({}));
  expect(denied.status).toBe(409);
  expect(users[0].unreadDays).toBe(1);
  // 管理员批准后并发两笔同参冲销只执行一次。
  const adminAdj = adjBody({
    approvalBasis: 'admin_approved', approvalNote: '批准人：合成管理员；出处：合成批准记录',
  });
  const [r1, r2] = await Promise.all([postDisposition(adminAdj), postDisposition(adminAdj)]);
  expect([r1.status, r2.status].sort()).toEqual([200, 201]);
  expect(users[0].unreadDays).toBe(6);
});

test('R5-P1 orphanClearing requires complete coverage', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const sourceId = created.body.disposition.dispositionId;
  // 流水出现结构异常元素：覆盖不完整，事件查不到不等于消失。
  messagesByGroup[G1] = [{ bogus: true }];
  const res = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 6 },
    correctionDays: 5,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    reason: '合成 orphan 冲销', approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录', linkedDispositionId: sourceId,
  });
  expect(res.status).toBe(503);
  expect(users[0].unreadDays).toBe(1);
});

test('R5-P1 explicit different ref not same-params; auto-ref finalizeOnly recomputed', async () => {
  seedUnrecorded();
  detectorOverride = {
    hasKeyword: () => true, looksLikeCheckinReport: () => true,
    parseMessage: () => ({ userName: 'Unknown One' }),
  };
  const event = (await messageEvents()).events[0];
  expect(event.unresolvedMemberRefs).toHaveLength(1);
  const [refA] = event.unresolvedMemberRefs;
  const bodyFor = ref => correctionBody(event.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录',
    ...(ref ? { unresolvedMemberRef: ref } : {}),
  });
  const formula = { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' };
  const pendingEntry = (id, ref) => terminalEntry(event.eventId, {
    dispositionId: id, status: 'applying', executionStage: 'audit_pending',
    stateApplied: true, handledAt: null,
    claimedAt: `${DATE}T10:00:00.000Z`,
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录', unresolvedMemberRef: ref,
    fingerprint: fingerprintOf({ ...bodyFor(ref), formula }),
  });
  // 两条待 finalize 候选（refA 当前、refB 历史）：省略 ref 首次
  // 查找不唯一，自动补 refA 后二次命中须 finalizeOnly 只补审计。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:${refA}`]: pendingEntry('pend-a', refA),
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:bbbbbbbbbbbbbbbb`]: pendingEntry('pend-b', 'bbbbbbbbbbbbbbbb'),
  });
  users[0].unreadDays = 1;
  const res = await postDisposition(bodyFor(null));
  expect(res.status).toBe(200);
  expect(res.body.disposition.status).toBe('handled');
  expect(db.modifyUser).not.toHaveBeenCalled();
  expect(users[0].unreadDays).toBe(1);
  // 显式不同 ref 不判同参：refB 条目未被 finalize。
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.entries[`${DATE}|${G1}|${event.eventId}|u:u1|m:bbbbbbbbbbbbbbbb`].status)
    .toBe('applying');
});

test('R5-P1 revoked finalize binds version and stale-blocks specifically', async () => {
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
  auditByGroup[G1].push({
    id: 'a-revoke2', createdAt: `${DATE}T11:00:00.000Z`, phase: 'revoke',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'message_revoked', userId: 'u1', details: { revoked: ['r-1'] },
  });
  const retried = await postDisposition(correctionBody(event.eventId));
  expect(retried.status).toBe(200);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  const entry = Object.values(partition.entries)[0];
  expect(entry.boundMessageVersion).toBe(event.messageVersion);
  expect(entry.boundMessageVersionEra).toBe(4);
  const after = await messageEvents();
  expect(after.events[0].disposition.stale).toBe(true);
  expect(after.summary.staleStateAppliedBlocking).toBeGreaterThanOrEqual(1);
  expect(db.modifyUser).toHaveBeenCalledTimes(1);
});

test('R5-P1 POST waits migration and cleanup on rebuild', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  // 旧账本含他群条目 + 分区含超期条目：重建后首次 POST 前
  // 迁移标记与清理须已完成。
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G2}|msg:cccccccccccccccc`]: {
        dispositionId: 'legacy-g2', eventId: 'msg:cccccccccccccccc',
        groupId: G2, date: DATE, userId: 'u2', status: 'handled',
        dispositionType: 'dismissed', registerOnly: false, action: null,
        payload: {}, correctionDays: null, formulaText: null,
        reason: '合成', approvalBasis: 'designated_handler',
        handledBy: 'synthetic-chief', handledAt: `${DATE}T10:00:00.000Z`,
        claimedAt: `${DATE}T10:00:00.000Z`, stateApplied: false,
        fingerprint: 'fp-g2', history: [],
      },
    },
  }));
  const old = new Date(currentNow.getTime() - 400 * 86400000).toISOString();
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, entries: {
      [`2025-01-01|${G1}|msg:dddddddddddddddd|u:u1`]: {
        dispositionId: 'expired-1', eventId: 'msg:dddddddddddddddd',
        groupId: G1, date: '2025-01-01', userId: 'u1', status: 'handled',
        dispositionType: 'dismissed', handledAt: old, claimedAt: old,
        stateApplied: false, history: [], attempts: [],
      },
    },
  }));
  await buildApp();
  const res = await postDisposition(correctionBody(event.eventId));
  expect(res.status).toBe(201);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.legacyMigrationComplete).toBe(true);
  expect(Object.keys(partition.entries).some(key => key.includes('dddd'))).toBe(false);
});

test('R5-P1 orchestrator revoke audit awaited at call point', async () => {
  const orchestrator = new CheckinOrchestrator({
    db: {
      getAutoCheckinConfig: async () => ({ enabled: true, resetHour: 4, resetMinute: 5 }),
      getCheckinRecords: async () => [],
      getUsers: async () => users,
      closePendingReviewInbox: async () => ({ closedIds: [] }),
    },
    messageBus: { on: () => {}, emit: () => {} },
  });
  const result = await orchestrator.applyRevokedCheckin({
    id: 'msg-syn-1', chatId: G1, from: { id: 'x' }, timestamp: at('17:00:00'),
  });
  expect(result.success).toBe(true);
  // await 落盘：返回时审计文件已含 revoke 条目，无竞态窗口。
  const dayKey = new Date().toISOString().slice(0, 10);
  const entries = JSON.parse(await fs.readFile(
    path.join(dir, `auto-checkin-audit-${dayKey}.json`), 'utf8',
  ));
  expect(entries.some(entry => entry.phase === 'revoke'
    && entry.messageId === 'msg-syn-1')).toBe(true);
});
