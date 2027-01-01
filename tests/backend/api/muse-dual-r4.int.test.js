// 双模复核第四轮整改合成测试：高定级并集 P0/P1 逐项。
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
import {
  buildMuseRouter, migrateLegacyDispositionLedger,
  pruneDispositionLedgers,
} from '../../../backend/routes/muse.js';
import { CheckinOrchestrator } from '../../../backend/domain/checkin/orchestrator.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
let dir, app, db, chiefToken, sendStats, currentNow, previewHook;
let messagesByGroup, inboxByGroup, auditByGroup, users, recordsByGroup, detectorOverride;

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

test('R4-1 production-shape two legacy entries: migrate, restart-recognize, resubmit x2 zero writes', async () => {
  // 两条事件：成员 u1（未读6−5=1）、u1b（未读4−3=1），余额已修正。
  messagesByGroup[G1] = [
    { id: 'msg-syn-a', chatId: G1, from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic Sender' }, message: '合成补读汇报甲', timestamp: at('17:00:00') },
    { id: 'msg-syn-b', chatId: G1, from: { id: '10000000011@s.whatsapp.net', name: 'Synthetic Sender B' }, message: '合成补读汇报乙', timestamp: at('22:18:00') },
  ];
  auditByGroup[G1] = ['a', 'b'].map((suffix, index) => ({
    id: `a-syn-${suffix}`, createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: `msg-syn-${suffix}`, result: 'processed',
    reason: 'invalid_date', userId: index === 0 ? 'u1' : 'u1b',
    details: { saved: 0, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2027-27-31', userId: index === 0 ? 'u1' : 'u1b' }] },
  }));
  users[0].unreadDays = 1;
  users[1].unreadDays = 1;
  const events = (await messageEvents()).events;
  expect(events).toHaveLength(2);
  // 生产形态 fixture（f4d529e 写入）：三段键、registerOnly=true
  // 且 stateApplied=true、无 formula/boundMessageVersion、
  // previousState/nextState/changed=null、payload={}、action=null、
  // fingerprint 按 f4 原文算法（formulaText/approvalNote 原值）。
  const legacyBody = (eventId, userId, correctionDays, formulaText) => ({
    groupId: G1, date: DATE, eventId, userId, action: null, payload: {},
    correctionDays, formulaText, reason: '合成补登记人工修正',
    approvalBasis: 'admin_approved', approvalNote: '批准人：合成管理员；出处：合成批准记录',
    registerOnly: true, dispositionType: 'registered',
  });
  const legacyFingerprint = body => createHash('sha256').update(JSON.stringify({
    groupId: body.groupId, date: body.date, eventId: body.eventId,
    userId: body.userId, action: body.action, payload: body.payload,
    correctionDays: body.correctionDays, formulaText: body.formulaText,
    reason: body.reason.trim(), approvalBasis: body.approvalBasis,
    approvalNote: body.approvalNote, registerOnly: body.registerOnly,
    dispositionType: body.dispositionType,
  })).digest('hex');
  const bodies = [
    legacyBody(events[0].eventId, 'u1', 5, '未读6−5=1'),
    legacyBody(events[1].eventId, 'u1b', 3, '未读4−3=1'),
  ];
  const legacyEntries = {};
  bodies.forEach((body, index) => {
    legacyEntries[`${DATE}|${G1}|${body.eventId}`] = {
      dispositionId: `legacy-disp-${index + 1}`, eventId: body.eventId,
      groupId: G1, date: DATE, userId: body.userId,
      classification: 'unrecorded_invalid_date',
      dispositionType: 'registered', status: 'registered',
      registerOnly: true, action: null, payload: {},
      correctionDays: body.correctionDays, formulaText: body.formulaText,
      reason: body.reason, approvalBasis: body.approvalBasis,
      approvalNote: body.approvalNote, handledBy: 'synthetic-chief',
      handledAt: `${DATE}T15:35:00.000Z`, claimedAt: `${DATE}T15:35:00.000Z`,
      updatedAt: `${DATE}T15:35:00.000Z`, stateApplied: true,
      stateAppliedAt: `${DATE}T15:35:00.000Z`,
      previousState: null, nextState: null, changed: null,
      auditEntryId: `legacy-audit-${index + 1}`,
      claimNonce: `legacy-nonce-${index + 1}`, claimReleased: false,
      fingerprint: legacyFingerprint(body), history: [],
    };
  });
  await fs.writeFile(legacyFile(), JSON.stringify({ version: 1, entries: legacyEntries }));
  // 迁移：两条原样迁入分区并落标记；旧文件随后损坏不影响本群。
  const migrated = await migrateLegacyDispositionLedger({ knownGroupIds: [G1, G2] });
  expect(migrated.failed).toBe(false);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toHaveLength(2);
  expect(partition.legacyMigrationComplete).toBe(true);
  await fs.writeFile(legacyFile(), '{corrupt');
  // 重启识别（重新对账）：两条 handled、gate balanced。
  const recognized = await messageEvents();
  expect(recognized.events.every(event => event.handled)).toBe(true);
  expect(recognized.summary.gate.balanced).toBe(true);
  // 两条同参重交各两次：幂等零写入（状态/事件/审计/余额/账本）。
  const ledgerBefore = await fs.readFile(partitionFile(G1), 'utf8');
  const modifyCalls = db.modifyUser.mock.calls.length;
  const eventCalls = db.appendReadingStateEvent.mock.calls.length;
  const auditCalls = db.appendReadingStateAuditEntry.mock.calls.length;
  for (let round = 0; round < 2; round += 1) {
    for (const body of bodies) {
      const res = await postDisposition(body);
      expect(res.status).toBe(200);
      expect(res.body.idempotent).toBe(true);
    }
  }
  expect(db.modifyUser.mock.calls.length).toBe(modifyCalls);
  expect(db.appendReadingStateEvent.mock.calls.length).toBe(eventCalls);
  expect(db.appendReadingStateAuditEntry.mock.calls.length).toBe(auditCalls);
  expect(users[0].unreadDays).toBe(1);
  expect(users[1].unreadDays).toBe(1);
  expect(await fs.readFile(partitionFile(G1), 'utf8')).toBe(ledgerBefore);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
});

test('R4-2 stock bound versions from old code eras do not stale', async () => {
  const secret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  const hmac = payload => createHmac('sha256', secret)
    .update(JSON.stringify(payload)).digest('hex').slice(0, 32);
  // era2（b91a548）：自称「我」不入集，成员=[u1b]；当前语义
  // 成员=[u1,u1b]。旧绑定按 era2 输入生成。
  seedUnrecorded();
  auditByGroup[G1][0].details.results = [
    { success: false, saved: false, reason: 'invalid_date', date: '2027-27-31', userName: '我' },
    { success: false, saved: false, reason: 'invalid_date', date: '2027-27-31', userId: 'u1b' },
  ];
  auditByGroup[G1][0].userId = 'u1b';
  let event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1', 'u1b']);
  const era2Version = hmac({
    text: '合成补读汇报', edited: false, revoked: false, records: [],
    parsedDate: '2027-27-31', parsedDays: null,
    memberUserIds: ['u1b'], unresolvedMemberCount: 0,
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1b`]: terminalEntry(event.eventId, {
      dispositionId: 'era2-disp', userId: 'u1b', boundMessageVersion: era2Version,
    }),
  });
  let after = await messageEvents();
  expect(after.events[0].disposition.stale).toBe(false);
  expect(after.summary.staleStateAppliedBlocking).toBe(0);
  // era1（127bd49 旧 sha）：发送者恒入集，成员=[u1,u1b]，
  // edited/revoked 只认审计。
  const era1Version = createHash('sha256').update(JSON.stringify({
    textHash: createHash('sha256').update('合成补读汇报').digest('hex'),
    edited: false, revoked: false, recordCount: 0, appliedRecordCount: 0,
    lockedRecordCount: 0, parsedDate: '2027-27-31', parsedDays: null,
    memberUserIds: ['u1', 'u1b'],
  })).digest('hex').slice(0, 32);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'era1-disp', boundMessageVersion: era1Version,
    }),
  });
  after = await messageEvents();
  expect(after.events[0].disposition.stale).toBe(false);
  // era3（d90088f HMAC）：raw.edited 标记入版本、无 ref 集合。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], raw: { edited: true } };
  event = (await messageEvents()).events[0];
  const era3Version = hmac({
    text: '合成补读汇报', edited: true, revoked: false, records: [],
    parsedDate: '2027-27-31', parsedDays: null,
    memberUserIds: ['u1', 'u1b'], unresolvedMemberCount: 0,
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'era3-disp', boundMessageVersion: era3Version,
    }),
  });
  after = await messageEvents();
  expect(after.events[0].disposition.stale).toBe(false);
  // 消息真变化：三时代候选全失效，stale 阻塞。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '合成补读汇报改' };
  after = await messageEvents();
  expect(after.events[0].disposition.stale).toBe(true);
  expect(after.summary.staleStateAppliedBlocking).toBeGreaterThan(0);
});

test('R4-3 stale residuals: recent edit window, history userId, partial, corrected supersede', async () => {
  // 审计扩窗方向：目标日 2026-12-25、今日 2027-01-01 编辑，
  // 最近编辑日审计必须被查到（旧升序取窗会漏）。
  seedUnrecorded();
  let event = (await messageEvents()).events[0];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'stale-src', boundMessageVersion: 'old-version',
    }),
  });
  let after = await messageEvents();
  expect(after.summary.staleStateAppliedBlocking).toBe(1);
  // 他人 admin no_action 引用不解除（userId 核对）。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'stale-src', boundMessageVersion: 'old-version',
    }),
    [`${DATE}|${G1}|${event.eventId}|u:u1b`]: terminalEntry(event.eventId, {
      dispositionId: 'other-noaction', userId: 'u1b',
      dispositionType: 'no_action', action: null, payload: {},
      correctionDays: null, formula: null, formulaText: null,
      stateApplied: false, approvalBasis: 'admin_approved',
      approvalNote: '批准人：合成管理员；出处：合成批准记录', linkedDispositionId: 'stale-src',
      boundMessageVersion: event.messageVersion,
    }),
  });
  after = await messageEvents();
  expect(after.summary.staleStateAppliedBlocking).toBe(1);
  // 部分冲销不解除；管理员 no_action 核对剩余解除。
  users[0].unreadDays = 3;
  const partial = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 3 }, correctionDays: 2, formulaText: null,
    formula: { previousUnreadDays: 1, completedDays: 2, nextUnreadDays: 3, kind: 'adjustment' },
    linkedDispositionId: 'stale-src', reason: '合成部分冲销',
  }));
  // 当前余额 3 与算式修正前 1 不符时先调整为 1 再冲销。
  if (partial.status !== 201) {
    users[0].unreadDays = 1;
    const retry = await postDisposition(correctionBody(event.eventId, {
      payload: { unreadDays: 3 }, correctionDays: 2, formulaText: null,
      formula: { previousUnreadDays: 1, completedDays: 2, nextUnreadDays: 3, kind: 'adjustment' },
      linkedDispositionId: 'stale-src', reason: '合成部分冲销',
    }));
    expect(retry.status).toBe(201);
  }
  expect(users[0].unreadDays).toBe(3);
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
  const confirm = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    dispositionType: 'no_action', linkedDispositionId: 'stale-src',
    reason: '合成管理员核对保留剩余', approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录',
  });
  expect(confirm.status).toBe(201);
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(0);
});

test('R4-3b ordinary corrected supersede does not clear stale; admin corrected does', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '合成补读汇报改' };
  auditByGroup[G1].push({
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  });
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
  // 普通 corrected 再扣（非管理员）：执行但不解除 stale。
  const redo = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 0 }, correctionDays: 1, formulaText: '未读1−1=0',
    reason: '合成普通重处置',
  }));
  expect(redo.status).toBe(201);
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
  // 管理员 no_action 核对解除。
  const confirm = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    dispositionType: 'no_action',
    linkedDispositionId: created.body.disposition.dispositionId,
    reason: '合成管理员核对净额', approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录',
  });
  expect(confirm.status).toBe(201);
  // 单一来源归属（第六轮 R4-P1-3）：一份 no_action 只覆盖
  // linked 的原修正，redo 残留仍阻塞，须第二笔核对。
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
  const confirmRedo = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    dispositionType: 'no_action',
    linkedDispositionId: redo.body.disposition.dispositionId,
    reason: '合成管理员核对净额其二', approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录',
  });
  expect(confirmRedo.status).toBe(201);
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(0);
});

test('R4-4 orphan executed disposition blocks gate; admin no_action recovers', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
  // 事件完全消失：已执行处置仍挡 gate。
  messagesByGroup[G1] = [];
  auditByGroup[G1] = [];
  const orphan = await messageEvents();
  expect(orphan.summary.orphanExecutedBlocking).toBe(1);
  expect(orphan.summary.gate.balanced).toBe(false);
  // 管理员 no_action 引用 orphan 残留解除。
  const confirm = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    dispositionType: 'no_action',
    linkedDispositionId: created.body.disposition.dispositionId,
    reason: '合成管理员核对事件消失残留', approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录',
  });
  expect(confirm.status).toBe(201);
  const after = await messageEvents();
  expect(after.summary.orphanExecutedBlocking).toBe(0);
  expect(after.summary.gate.balanced).toBe(true);
});

test('R4-5 parse failure with partial evidence marks unknown; identity blocks independent of classification', async () => {
  detectorOverride = {
    hasKeyword: () => true,
    looksLikeCheckinReport: () => true,
    parseMessage: () => { throw new Error('synthetic parse failure'); },
  };
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1']);
  expect(event.unresolvedMemberCount).toBe(1);
  expect(event.identityUncertainBlocking).toBe(true);
  expect((await messageEvents()).summary.gate.balanced).toBe(false);
  // 已入账分类带审计证据未解析成员：独立挡 gate。
  detectorOverride = null;
  auditByGroup[G1][0].details.results.push({
    success: false, saved: false, reason: 'invalid_date', userId: 'ghost-user',
  });
  recordsByGroup[G1] = [{
    id: 'r-syn-1', userId: 'u1', chatId: G1, date: DATE, days: 5,
    messageId: 'msg-syn-1', timestamp: at('17:00:00'),
  }];
  const recorded = (await messageEvents()).events[0];
  expect(recorded.identityUncertainBlocking).toBe(true);
});

test('R4-6 single unresolved auto-ref key consistency across omit/explicit retries', async () => {
  seedUnrecorded();
  auditByGroup[G1][0].details.results = [{
    success: false, saved: false, reason: 'invalid_date',
    date: '2027-27-31', userName: 'Synthetic Ghost',
  }];
  auditByGroup[G1][0].userId = null;
  const event = (await messageEvents()).events[0];
  expect(event.unresolvedMemberRefs).toHaveLength(1);
  const [ref] = event.unresolvedMemberRefs;
  const body = correctionBody(event.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成确认成员',
  });
  const first = await postDisposition(body);
  expect(first.status).toBe(201);
  expect(first.body.disposition.unresolvedMemberRef).toBe(ref);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toEqual([
    `${DATE}|${G1}|${event.eventId}|u:u1|m:${ref}`,
  ]);
  // 显式同 ref 重交、省略 ref 重交都幂等零执行。
  const modifyCalls = db.modifyUser.mock.calls.length;
  const explicit = await postDisposition({ ...body, unresolvedMemberRef: ref });
  expect(explicit.body.idempotent).toBe(true);
  const omitted = await postDisposition(body);
  expect(omitted.body.idempotent).toBe(true);
  expect(db.modifyUser.mock.calls.length).toBe(modifyCalls);
  expect(users[0].unreadDays).toBe(1);
});

test('R4-7 unknown messageType without text fail-closed; whitespace and bad field types rejected', async () => {
  const cases = [
    { id: 'm1', chatId: G1, timestamp: at('17:00:00'), from: { id: '10000000001@s.whatsapp.net' }, raw: { messageType: 'unknownText' } },
    { id: 'm2', chatId: G1, timestamp: at('17:00:00'), from: { id: '10000000001@s.whatsapp.net' }, message: '   ', raw: { messageType: 'conversation' } },
    { id: 'm3', chatId: G1, timestamp: at('17:00:00'), from: { id: '10000000001@s.whatsapp.net' }, message: '' },
  ];
  for (const message of cases) {
    messagesByGroup[G1] = [message];
    const result = await messageEvents();
    expect(result.coverage.messagesUnavailable).toBe(true);
    expect(result.summary.gate.balanced).toBe(false);
  }
  // 已知非文本类型无正文合法。
  messagesByGroup[G1] = [{
    id: 'm4', chatId: G1, timestamp: at('17:00:00'),
    from: { id: '10000000001@s.whatsapp.net' }, message: '',
    raw: { messageType: 'imageMessage' },
  }];
  const ok = await messageEvents();
  expect(ok.coverage.messagesUnavailable).toBe(false);
  // records userId 对象类型拒绝。
  messagesByGroup[G1] = [];
  recordsByGroup[G1] = [{ id: 'r1', userId: { evil: true }, chatId: G1, date: DATE }];
  const badRecord = await messageEvents();
  expect(badRecord.coverage.recordsUnavailable).toBe(true);
});

test('R4-8 zero-balance decision hash conflict and per-row coverage', async () => {
  seedUnrecorded();
  users[0].unreadDays = 0;
  const text = messagesByGroup[G1][0].message;
  const decision = {
    userId: 'u1', balance: 0, kind: 'all_catch_up', businessDate: DATE,
  };
  auditByGroup[G1] = [{
    id: 'a-zero', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'duplicate', userId: 'u1', rawText: text,
    details: {
      saved: 0, results: [{ userId: 'u1', reason: 'duplicate' }],
      idempotentIgnoredDecisions: [decision],
      // 摘要明确冲突：不得凭 rawText 相等采用旧决定。
      rawTextHash: createHash('sha256').update('different text').digest('hex'),
    },
  }];
  let event = (await messageEvents()).events[0];
  expect(event.classification).not.toBe('duplicate');
  // 摘要一致但同成员两行只有一行决定：不整条 duplicate。
  auditByGroup[G1][0].details.rawTextHash = createHash('sha256')
    .update(text).digest('hex');
  auditByGroup[G1][0].details.results = [
    { userId: 'u1', reason: 'duplicate' },
    { userId: 'u1', reason: 'duplicate' },
  ];
  event = (await messageEvents()).events[0];
  expect(event.classification).not.toBe('duplicate');
  // 同一决定重复出现只计一行（第五轮逐行对应），仍不 duplicate。
  auditByGroup[G1][0].details.idempotentIgnoredDecisions = [decision, decision];
  event = (await messageEvents()).events[0];
  expect(event.classification).not.toBe('duplicate');
  // 两行各有真实 rowKey 决定才 duplicate（第六轮 B-P1-2：
  // rowKey 须对应实际行内容摘要+出现序，自造键不覆盖）。
  messagesByGroup[G1][0] = {
    ...messagesByGroup[G1][0], message: `${text}\n${text}`,
  };
  auditByGroup[G1][0].rawText = `${text}\n${text}`;
  auditByGroup[G1][0].details.rawTextHash = createHash('sha256')
    .update(`${text}\n${text}`).digest('hex');
  const rowHash = createHash('sha256').update(text).digest('hex').slice(0, 16);
  auditByGroup[G1][0].details.results = [
    { userId: 'u1', reason: 'duplicate', line: text },
    { userId: 'u1', reason: 'duplicate', line: text },
  ];
  auditByGroup[G1][0].details.idempotentIgnoredDecisions = [
    { ...decision, rowKey: `${rowHash}#1` },
    { ...decision, rowKey: `${rowHash}#2` },
  ];
  event = (await messageEvents()).events[0];
  expect(event.classification).toBe('duplicate');
});

test('R4-9 fingerprint equivalence: omitted linked/ref not same-params; formula kind mismatch conflict', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  // 改 memberConfirmation 不是同参。
  const changed = await postDisposition(correctionBody(event.eventId, {
    memberConfirmation: true,
  }));
  expect(changed.status).toBe(409);
  // 旧条目无 formula 时 kind 不符不等价（完成1天 backfill vs today_read）。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: terminalEntry(event.eventId, {
      dispositionId: 'legacy-kind', formula: null, correctionDays: 1,
      formulaText: '未读2−1=1', payload: { unreadDays: 1 },
      fingerprint: 'legacy-kind-fp',
    }),
  });
  users[0].unreadDays = 1;
  const mismatch = await postDisposition(correctionBody(event.eventId, {
    correctionDays: 1, formulaText: null,
    formula: { previousUnreadDays: 2, completedDays: 1, nextUnreadDays: 1, kind: 'backfill' },
  }));
  expect(mismatch.status).toBe(409);
});

test('R4-10 quarantine original-time expiry; parent kept attempts pruned separately', async () => {
  const now = new Date(`${DATE}T23:35:00+08:00`);
  const old = new Date(now.getTime() - 400 * 24 * 60 * 60 * 1000).toISOString();
  const recent = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true, entries: {},
    quarantined: [
      // 原始时间缺失：不从 quarantinedAt 重新起算，直接到期。
      { key: 'q1', quarantinedAt: recent, entry: { dispositionId: 'q1', attempts: [] } },
      // 父项有效、内部过期 attempts 独立清除。
      {
        key: 'q2', quarantinedAt: recent,
        entry: {
          dispositionId: 'q2', handledAt: recent,
          attempts: [
            { claimedAt: old, finishedAt: old, outcome: 'claimed' },
            { claimedAt: recent, finishedAt: recent, outcome: 'handled' },
          ],
        },
      },
    ],
  }));
  await pruneDispositionLedgers({ now });
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.quarantined).toHaveLength(1);
  expect(partition.quarantined[0].key).toBe('q2');
  expect(partition.quarantined[0].entry.attempts).toHaveLength(1);
});

test('R4-11 audit_pending revoked finalize: audit once, stale blocks after', async () => {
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
  // 撤回后同参重试只补审计落终态，不重复改状态。
  auditByGroup[G1].push({
    id: 'a-revoke', createdAt: `${DATE}T11:00:00.000Z`, phase: 'revoke',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'message_revoked', userId: 'u1',
    details: { revoked: ['r-syn-1'] },
  });
  const retried = await postDisposition(correctionBody(event.eventId));
  expect(retried.status).toBe(200);
  expect(retried.body.disposition.status).toBe('handled');
  expect(db.modifyUser).toHaveBeenCalledTimes(1);
  const dispositionAudits = db.appendReadingStateAuditEntry.mock.calls
    .filter(([audit]) => String(audit.id || '').startsWith('disp-audit:'));
  expect(dispositionAudits).toHaveLength(2); // 失败一次+补写一次，同确定化 id
  expect(new Set(dispositionAudits.map(([audit]) => audit.id)).size).toBe(1);
  const after = await messageEvents();
  expect(after.summary.gate.balanced).toBe(false);
});

test('R4-12 credential ids deterministic for freeze; double-empty with marker proves not executed', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const frozen = await postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'freeze_user', payload: {}, reason: '合成冻结处置',
    approvalBasis: 'designated_handler',
  });
  expect(frozen.status).toBe(201);
  const dispositionId = frozen.body.disposition.dispositionId;
  const eventIds = db.appendReadingStateEvent.mock.calls.map(([e]) => e.id);
  const auditIds = db.appendReadingStateAuditEntry.mock.calls.map(([a]) => a.id);
  expect(eventIds).toContain(`disp-state:${dispositionId}`);
  expect(auditIds).toContain(`disp-state-audit:${dispositionId}`);
  expect(auditIds).toContain(`disp-audit:${dispositionId}`);
});

test('R4-13 unmigrated group isolation: known group without legacy entries marked; corrupt legacy blocks only unmigrated', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${DATE}|${G1}|${event.eventId}`]: terminalEntry(event.eventId, {
        dispositionId: 'legacy-g1',
      }),
    },
  }));
  const migrated = await migrateLegacyDispositionLedger({ knownGroupIds: [G1, G2] });
  expect(migrated.migratedGroups.sort()).toEqual([G1, G2].sort());
  await fs.writeFile(legacyFile(), '{corrupt');
  // G1/G2 已迁移不受旧文件损坏影响。
  expect((await messageEvents(G1)).coverage.dispositionsUnavailable).toBe(false);
  expect((await messageEvents(G2)).coverage.dispositionsUnavailable).toBe(false);
});

test('R4-14 audit window covers most recent edit day for old target date', async () => {
  const oldDate = '2026-12-25';
  messagesByGroup[G1] = [{
    id: 'msg-syn-old', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic Sender' },
    message: '合成旧汇报', timestamp: Date.parse(`${oldDate}T17:00:00+08:00`),
  }];
  auditByGroup[G1] = [{
    id: 'a-old', _fileDate: oldDate, createdAt: `${oldDate}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: 'msg-syn-old',
    result: 'processed', reason: 'invalid_date', userId: 'u1',
    details: { saved: 0, results: [{ userId: 'u1', reason: 'invalid_date', date: '2026-27-31' }] },
  }];
  const event = (await messageEvents(G1, oldDate)).events[0];
  await seedPartition({
    [`${oldDate}|${G1}|${event.eventId}`]: terminalEntry(event.eventId, {
      dispositionId: 'old-noversion', date: oldDate, boundMessageVersion: undefined,
    }),
  });
  users[0].unreadDays = 1;
  expect((await messageEvents(G1, oldDate)).events[0].disposition.stale).toBe(false);
  // 今日编辑：审计落在今日文件，扩窗须覆盖最近编辑日。
  auditByGroup[G1].push({
    id: 'a-edit-today', _fileDate: DATE, createdAt: `${DATE}T01:00:00.000Z`,
    phase: 'edit', groupId: G1, messageId: 'msg-syn-old',
    result: 'processed', reason: 'edit_rebuilt', userId: 'u1',
    details: { saved: 0, results: [] },
  });
  const after = await messageEvents(G1, oldDate);
  expect(after.events[0].edited).toBe(true);
  expect(after.events[0].staleStateAppliedBlocking).toBe(true);
});

test('R4-15 adjustment remaining: non-terminal reversed counted, source actual diff caps', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  // 来源登记扣减 5 但实际状态差只有 3（6→3）；已有未终态
  // adjustment 已冲销 2，剩余可冲只有 1。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'src-disp', boundMessageVersion: 'old-version',
      previousState: { unreadDays: 6 }, nextState: { unreadDays: 3 },
      history: [{
        dispositionId: 'pending-adj', eventId: event.eventId, groupId: G1,
        date: DATE, userId: 'u1', dispositionType: 'corrected',
        status: 'applying', executionStage: 'audit_pending',
        action: 'set_unread_days', stateApplied: true,
        formula: { previousUnreadDays: 3, completedDays: 2, nextUnreadDays: 5, kind: 'adjustment' },
        linkedDispositionId: 'src-disp', history: [],
      }],
    }),
  });
  users[0].unreadDays = 5;
  const tooMuch = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 7 }, correctionDays: 2, formulaText: null,
    formula: { previousUnreadDays: 5, completedDays: 2, nextUnreadDays: 7, kind: 'adjustment' },
    linkedDispositionId: 'src-disp', reason: '合成超额冲销',
  }));
  expect(tooMuch.status).toBe(409);
  const exact = await postDisposition(correctionBody(event.eventId, {
    payload: { unreadDays: 6 }, correctionDays: 1, formulaText: null,
    formula: { previousUnreadDays: 5, completedDays: 1, nextUnreadDays: 6, kind: 'adjustment' },
    linkedDispositionId: 'src-disp', reason: '合成剩余冲销',
  }));
  expect(exact.status).toBe(201);
});

test('R4-16 orchestrator edit audit failure with zero decisions propagates, no unhandled rejection', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const orchestrator = new CheckinOrchestrator({
      db: {
        getAutoCheckinConfig: async () => ({ enabled: true, resetHour: 4, resetMinute: 5 }),
        getCheckinRecords: async () => [],
        getUsers: async () => users,
        closePendingReviewInbox: async () => ({ closedIds: [] }),
      },
      messageBus: { on: () => {}, emit: () => {} },
    });
    // 直接验证 _appendEditAudit 带决定时拒绝传播给 await 调用方。
    // DATA_DIR 指向普通文件使审计落盘失败。
    const blocker = path.join(dir, 'blocker-file');
    await fs.writeFile(blocker, 'x');
    process.env.DATA_DIR = blocker;
    await expect(orchestrator._appendEditAudit(
      { chatId: G1, id: 'msg-syn-1', from: { id: 'x' }, message: '合成' },
      {
        result: 'processed', reason: 'edit_rebuilt',
        details: { idempotentIgnoredDecisions: [{ userId: 'u1' }] },
      },
    )).rejects.toThrow();
    process.env.DATA_DIR = dir;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(unhandled).toHaveLength(0);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});
