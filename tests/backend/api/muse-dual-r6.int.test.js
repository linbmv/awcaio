// 双模复核第六轮整改合成测试：并集15项高定级逐项。
// golden 向量由旧时代实际实现生成（tests/fixtures/message-version-golden.json）。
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
  buildMuseRouter, collectProtectedDispositionIds,
  acquireDispositionExecutionLock, pruneDispositionLedgers,
} from '../../../backend/routes/muse.js';
import { extractCheckinEvents } from '../../../backend/checkin-detector.js';
import { extractWhatsAppTextContent } from '../../../api/whatsapp-enhanced/message-event-mapper.js';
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


const ADMIN_NOTE = '批准人：合成管理员；出处：合成批准记录';
const legacyRegisterEntry = (eventId, overrides = {}) => terminalEntry(eventId, {
  dispositionId: 'legacy-reg-1', dispositionType: 'registered',
  status: 'registered', registerOnly: true, action: null, payload: {},
  correctionDays: 5, formula: null, formulaText: null,
  approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
  previousState: null, nextState: null,
  ...overrides,
});

test('R6-P0-1 legacy register covers own member only; multi/unresolved/new-write counterexamples', async () => {
  seedUnrecorded();
  // 多成员事件：审计两行 u1/u1b，旧登记只有 u1。
  auditByGroup[G1][0].details.results = [
    { userId: 'u1', reason: 'invalid_date', date: '2027-27-31' },
    { userId: 'u1b', reason: 'invalid_date', date: '2027-27-31' },
  ];
  let event = (await messageEvents()).events[0];
  expect(event.memberUserIds).toEqual(['u1', 'u1b']);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(false);
  expect((await messageEvents()).summary.gate.balanced).toBe(false);
  // 具名未解析成员不被旧登记解除。
  auditByGroup[G1][0].details.results = [
    { userId: 'u1', reason: 'invalid_date', date: '2027-27-31' },
    { userName: 'Unknown Proxy', reason: 'invalid_date', date: '2027-27-31' },
  ];
  event = (await messageEvents()).events[0];
  expect(event.unresolvedMemberCount).toBe(1);
  expect(event.handled).toBe(false);
  expect(event.identityUncertainBlocking).toBe(true);
  // 新写入形态 registerOnly（四段键+boundMessageVersion）不享兼容：
  // 单成员事件也不整表豁免未解析。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: legacyRegisterEntry(event.eventId, {
      boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    }),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(false);
  // 旧登记自身成员单成员事件：正常覆盖。
  auditByGroup[G1][0].details.results = [
    { userId: 'u1', reason: 'invalid_date', date: '2027-27-31' },
  ];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
  });
  event = (await messageEvents()).events[0];
  expect(event.handled).toBe(true);
  expect((await messageEvents()).summary.gate.balanced).toBe(true);
  // orphan 豁免收窄：新写入 registerOnly 事件消失仍阻塞，
  // 旧三段键登记不阻塞。
  messagesByGroup[G1] = [];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: legacyRegisterEntry(event.eventId, {
      boundMessageVersion: 'some-version', boundMessageVersionEra: 4,
    }),
  });
  expect((await messageEvents()).summary.orphanExecutedBlocking).toBe(1);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(event.eventId),
  });
  expect((await messageEvents()).summary.orphanExecutedBlocking).toBe(0);
});

test('R6-P1-1 short approval note historical same-params/finalize accepted; new/changed rejected', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const shortBody = correctionBody(event.eventId, {
    approvalBasis: 'admin_approved', approvalNote: '群批复',
  });
  // 新建短说明拒绝。
  expect((await postDisposition(shortBody)).status).toBe(400);
  // 存量同参终态短说明重交幂等受理。
  const formula = { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' };
  const stock = terminalEntry(event.eventId, {
    approvalBasis: 'admin_approved', approvalNote: '群批复',
    boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    fingerprint: fingerprintOf({ ...shortBody, formula }),
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: stock });
  const again = await postDisposition(shortBody);
  expect(again.status).toBe(200);
  expect(again.body.idempotent).toBe(true);
  expect(db.modifyUser).not.toHaveBeenCalled();
  // 改参短说明拒绝（新校验）。
  const changed = await postDisposition({ ...shortBody, reason: '改参合成' });
  expect(changed.status).toBe(400);
  // 待 finalize 短说明同参补审计受理，不死锁。
  const pending = terminalEntry(event.eventId, {
    dispositionId: 'pend-short', status: 'applying',
    executionStage: 'audit_pending', stateApplied: true, handledAt: null,
    claimedAt: `${DATE}T10:00:00.000Z`,
    approvalBasis: 'admin_approved', approvalNote: '群批复',
    previousState: { unreadDays: 6 }, nextState: { unreadDays: 1 },
    boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    fingerprint: fingerprintOf({ ...shortBody, formula }),
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: pending });
  users[0].unreadDays = 1;
  const finalized = await postDisposition(shortBody);
  expect(finalized.status).toBe(200);
  expect(finalized.body.disposition.status).toBe('handled');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('R4-P1-3 admin approval proxy contract: scope, structured note, approver separation, single source', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  // 无结构批准说明拒绝。
  expect((await postDisposition(correctionBody(event.eventId, {
    approvalBasis: 'admin_approved', approvalNote: '合成管理员批准出处说明',
  }))).status).toBe(400);
  // 批准人=经办人拒绝。
  expect((await postDisposition(correctionBody(event.eventId, {
    approvalBasis: 'admin_approved',
    approvalNote: '批准人：synthetic-chief；出处：合成记录',
  }))).status).toBe(400);
  // 无代录授权 Token 拒绝。
  const tokRes = await request(app).post('/api/auth/tokens')
    .set('Authorization', admin())
    .send({
      name: 'synthetic-no-proxy', role: 'muse',
      permissions: ['read', 'write'],
      scope: { allowDiagnostics: true, allowReadingStateWrite: true },
    });
  expect(tokRes.status).toBe(200);
  const denied = await request(app)
    .post('/api/muse/message-events/dispositions')
    .set(auth(tokRes.body.token))
    .send(correctionBody(event.eventId, {
      approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
    }));
  expect(denied.status).toBe(403);
  expect(denied.body.code).toBe('MUSE_ADMIN_APPROVAL_PROXY_FORBIDDEN');
  // 合规代录成功且 approvalProxy 绑定落账本。
  const ok = await postDisposition(correctionBody(event.eventId, {
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
  }));
  expect(ok.status).toBe(201);
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  const entry = Object.values(partition.entries)[0];
  expect(entry.approvalProxy).toEqual({
    approver: '合成管理员', source: '合成批准记录', operator: 'synthetic-chief',
    scope: {
      userId: 'u1', eventId: event.eventId,
      linkedDispositionId: null, netDays: 5,
    },
  });
  // 一份 no_action 不双覆盖两个来源（linked=A supersedes=B）。
  const srcA = terminalEntry(event.eventId, { dispositionId: 'src-a' });
  const srcB = terminalEntry(event.eventId, { dispositionId: 'src-b' });
  const na = terminalEntry(event.eventId, {
    dispositionId: 'na-1', dispositionType: 'no_action', action: null,
    payload: {}, correctionDays: null, formula: null, formulaText: null,
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
    stateApplied: false, linkedDispositionId: 'src-a',
    supersedesDispositionId: 'src-b',
    boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    history: [srcA, srcB],
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: na });
  // src-b 未被覆盖仍阻塞。
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
});

test('C-P0-4 parse exception generates parse:unknown without keyword/suspected; explicit era2 raw protection', async () => {
  seedUnrecorded();
  recordsByGroup[G1] = [{
    id: 'rec-1', messageId: 'msg-syn-1', userId: 'u1', date: DATE,
    days: 5, timestamp: at('17:00:00'), chatId: G1,
  }];
  auditByGroup[G1][0].reason = 'processed';
  auditByGroup[G1][0].details.results = [{ userId: 'u1', date: DATE, days: 5 }];
  detectorOverride = {
    hasKeyword: () => false,
    looksLikeCheckinReport: () => false,
    parseMessage: () => { throw new Error('parse boom'); },
  };
  let event = (await messageEvents()).events[0];
  expect(event.classification).toBe('recorded');
  expect(event.unresolvedMemberCount).toBe(1);
  expect(event.identityUncertainBlocking).toBe(true);
  expect((await messageEvents()).summary.gate.balanced).toBe(false);
  // 纯闲聊解析异常不误挡。
  recordsByGroup[G1] = [];
  auditByGroup[G1] = [];
  event = (await messageEvents()).events[0];
  expect(event.classification).toBe('non_report');
  expect(event.identityUncertainBlocking).toBe(false);
  // 显式 era2 绑定 + raw 编辑：不绕过 raw 保护变 stale。
  detectorOverride = null;
  seedUnrecorded();
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], raw: { edited: true } };
  event = (await messageEvents()).events[0];
  const era2Version = hmacVersion({
    text: messagesByGroup[G1][0].message, edited: false, revoked: false,
    records: [], parsedDate: '2027-27-31', parsedDays: null,
    memberUserIds: ['u1'], unresolvedMemberCount: 0,
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      boundMessageVersion: era2Version, boundMessageVersionEra: 2,
    }),
  });
  event = (await messageEvents()).events[0];
  expect(event.disposition.stale).toBe(true);
  expect(event.handled).toBe(false);
});

test('C-P0-7 caption types fail-closed in gate; mapper extracts caption text', async () => {
  // 第七轮 R7-P1-2 入流契约：mapper 递归提取全部正文字段，
  // 已知类型空正文流水证明确无正文，不整日误挡；未知类型
  // 空正文仍 fail-closed（见 r7 未知包装标记流水）。
  for (const type of ['imageMessage', 'videoMessage', 'documentMessage',
    'locationMessage', 'pollCreationMessage', 'productMessage']) {
    messagesByGroup[G1] = [{
      id: 'msg-cap', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'S' },
      message: '', timestamp: at('17:00:00'), raw: { messageType: type },
    }];
    const result = await messageEvents();
    expect(result.coverage.messagesUnavailable).toBe(false);
    expect(result.summary.gate.balanced).toBe(true);
  }
  for (const type of ['audioMessage', 'stickerMessage', 'reactionMessage']) {
    messagesByGroup[G1] = [{
      id: 'msg-nt', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: 'S' },
      message: '', timestamp: at('17:00:00'), raw: { messageType: type },
    }];
    expect((await messageEvents()).coverage.messagesUnavailable).toBe(false);
  }
  // mapper 正文提取契约：caption/容器/按钮/列表/模板。
  expect(extractWhatsAppTextContent({
    imageMessage: { caption: '补读5天' },
  })).toBe('补读5天');
  expect(extractWhatsAppTextContent({
    ephemeralMessage: { message: { videoMessage: { caption: '读经完成' } } },
  })).toBe('读经完成');
  expect(extractWhatsAppTextContent({
    documentWithCaptionMessage: {
      message: { documentMessage: { caption: '全部补完' } },
    },
  })).toBe('全部补完');
  expect(extractWhatsAppTextContent({
    buttonsMessage: { contentText: '按钮文案' },
  })).toBe('按钮文案');
  expect(extractWhatsAppTextContent({ imageMessage: {} })).toBe('');
  expect(extractWhatsAppTextContent({
    viewOnceMessage: { message: { conversation: '阅后即焚正文' } },
  })).toBe('阅后即焚正文');
});

test('B-P1-2 rowKey must match actual rows; detector ignored rows align with decisions', async () => {
  seedUnrecorded();
  users[0].unreadDays = 0;
  const text = '全部补完';
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: text };
  const decision = {
    userId: 'u1', balance: 0, kind: 'all_catch_up', businessDate: DATE,
  };
  const rowHash = createHash('sha256').update(text).digest('hex').slice(0, 16);
  const mkAudit = decisions => [{
    id: 'a-zero', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'idempotent_zero_balance', userId: 'u1', rawText: text,
    details: {
      saved: 0,
      results: [{
        userId: 'u1', reason: 'idempotent_zero_balance',
        rowKey: `${rowHash}#1`, line: text,
      }],
      idempotentIgnoredDecisions: decisions,
      rawTextHash: createHash('sha256').update(text).digest('hex'),
    },
  }];
  // 自造 rowKey 不覆盖。
  auditByGroup[G1] = mkAudit([{ ...decision, rowKey: 'row-a#1' }]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
  // 格式对但摘要不对应实际行不覆盖。
  auditByGroup[G1] = mkAudit([{
    ...decision, rowKey: 'aaaaaaaaaaaaaaaa#1',
  }]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
  // 出现序超过实际行数不覆盖。
  auditByGroup[G1] = mkAudit([{ ...decision, rowKey: `${rowHash}#2` }]);
  expect((await messageEvents()).events[0].classification)
    .toBe('unrecorded_report_like');
  // 真实行 rowKey + 审计忽略行精确对应才 duplicate。
  auditByGroup[G1] = mkAudit([{ ...decision, rowKey: `${rowHash}#1` }]);
  expect((await messageEvents()).events[0].classification).toBe('duplicate');
  // detector 真实链路：决定与忽略行同 rowKey。
  const user = { ...users[0], unreadDays: 0, isRead: true };
  const events = await extractCheckinEvents(
    {
      id: 'msg-zero', chatId: G1,
      from: { id: '10000000001@s.whatsapp.net', name: user.name },
      message: text, timestamp: at('17:00:00'),
    },
    { monitoredGroups: [G1] },
    {
      getUserById: async () => user, getCheckinRecords: async () => [],
      listReadingStateEvents: async () => [], getUsers: async () => [user],
    },
    new Map([['10000000001@s.whatsapp.net', [user]]]),
  );
  expect(events.idempotentIgnoredDecisions).toHaveLength(1);
  expect(events.idempotentIgnoredRows).toHaveLength(1);
  expect(events.idempotentIgnoredRows[0].rowKey)
    .toBe(events.idempotentIgnoredDecisions[0].rowKey);
  expect(events.idempotentIgnoredRows[0].reason)
    .toBe('idempotent_zero_balance');
});

test('N-P0-3 golden vectors from old implementations match current candidates; multi-member handled', async () => {
  const golden = JSON.parse(await fs.readFile(
    path.join(process.cwd(), 'tests/fixtures/message-version-golden.json'),
    'utf8',
  ));
  process.env.MUSE_MESSAGE_VERSION_SECRET = golden.secret;
  try {
    // base fixture：era1/era2/era3 golden 绑定均不 stale。
    seedUnrecorded();
    let event = (await messageEvents()).events[0];
    for (const version of Object.values(golden.fixtures.base.vectors)) {
      await seedPartition({
        [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
          boundMessageVersion: version,
        }),
      });
      event = (await messageEvents()).events[0];
      expect(event.disposition.stale).toBe(false);
      expect(event.handled).toBe(true);
    }
    // self fixture：era2（我跳过）与 era3（self:unknown）成员
    // 推导不同，golden 各自命中当前候选重算。
    messagesByGroup[G1] = [{
      id: 'msg-syn-1', chatId: G1,
      from: { id: '10000000099@s.whatsapp.net', name: 'Synthetic Sender' },
      message: '我补读5天', timestamp: at('17:00:00'),
    }];
    auditByGroup[G1] = [{
      id: 'a-syn-1', createdAt: `${DATE}T09:00:00.000Z`,
      phase: 'event_driven', groupId: G1, messageId: 'msg-syn-1',
      result: 'processed', reason: 'invalid_date', userId: null,
      details: {
        saved: 0,
        results: [{ reason: 'invalid_date', date: '2027-27-31', userId: null }],
      },
    }];
    event = (await messageEvents()).events[0];
    expect(event.unresolvedMemberCount).toBe(1);
    for (const key of ['era2_b91a548', 'era3_d90088f']) {
      await seedPartition({
        [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
          boundMessageVersion: golden.fixtures.self.vectors[key],
          memberConfirmation: true, approvalBasis: 'admin_approved',
          approvalNote: ADMIN_NOTE,
          unresolvedMemberRef: event.unresolvedMemberRefs[0],
        }),
      });
      const checked = (await messageEvents()).events[0];
      expect(checked.disposition.stale).toBe(false);
      expect(checked.handled).toBe(true);
    }
    // rawedit fixture：era2 golden（不含 raw 编辑）被 raw 保护
    // 拒绝，era3 golden（含 raw 编辑）命中。
    seedUnrecorded();
    messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], raw: { edited: true } };
    event = (await messageEvents()).events[0];
    await seedPartition({
      [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
        boundMessageVersion: golden.fixtures.rawedit.vectors.era2_b91a548,
      }),
    });
    expect((await messageEvents()).events[0].disposition.stale).toBe(true);
    await seedPartition({
      [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
        boundMessageVersion: golden.fixtures.rawedit.vectors.era3_d90088f,
      }),
    });
    expect((await messageEvents()).events[0].disposition.stale).toBe(false);
  } finally {
    process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-version-secret-0123456789';
  }
  // 多成员逐人处置齐全 handled+balanced（R4-2 补断言）。
  seedUnrecorded();
  auditByGroup[G1][0].details.results = [
    { userId: 'u1', reason: 'invalid_date', date: '2027-27-31' },
    { userId: 'u1b', reason: 'invalid_date', date: '2027-27-31' },
  ];
  const event = (await messageEvents()).events[0];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'm-1', boundMessageVersion: event.messageVersion,
      boundMessageVersionEra: 4,
    }),
    [`${DATE}|${G1}|${event.eventId}|u:u1b`]: terminalEntry(event.eventId, {
      dispositionId: 'm-2', userId: 'u1b',
      boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    }),
  });
  const result = await messageEvents();
  expect(result.events[0].handled).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
});

test('item7 legacy two narrowed rerun: migration marker, zero writes, drift scenarios', async () => {
  const BIZ = '2026-12-31';
  const mkMsg = (id, sender, time) => ({
    id, chatId: G1, from: { id: sender, name: 'Synthetic Sender' },
    message: '合成补读汇报', timestamp: Date.parse(`${BIZ}T${time}+08:00`),
  });
  messagesByGroup[G1] = [
    mkMsg('msg-leg-1', '10000000001@s.whatsapp.net', '17:00:00'),
    mkMsg('msg-leg-2', '10000000011@s.whatsapp.net', '22:18:00'),
  ];
  auditByGroup[G1] = messagesByGroup[G1].map((msg, i) => ({
    id: `a-leg-${i}`, createdAt: `${BIZ}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: msg.id,
    result: 'processed', reason: 'invalid_date',
    userId: i === 0 ? 'u1' : 'u1b', _fileDate: BIZ,
    details: {
      saved: 0,
      results: [{
        reason: 'invalid_date', date: '2026-27-31',
        userId: i === 0 ? 'u1' : 'u1b',
      }],
    },
  }));
  const before = await messageEvents(G1, BIZ);
  expect(before.events).toHaveLength(2);
  const legacyBody = (eventId, userId, days) => ({
    groupId: G1, date: BIZ, eventId, userId, action: null, payload: {},
    correctionDays: days,
    formula: {
      previousUnreadDays: days + 1, completedDays: days, nextUnreadDays: 1,
      kind: 'backfill',
    },
    formulaText: `未读${days + 1}−${days}=1`,
    reason: '合成旧补登记', approvalBasis: 'admin_approved',
    approvalNote: ADMIN_NOTE, registerOnly: true,
    dispositionType: 'registered',
  });
  const legacyEntry = (eventId, userId, days, extra = {}) => ({
    dispositionId: `legacy-${userId}`, eventId, groupId: G1, date: BIZ,
    ...(userId ? { userId } : {}),
    classification: 'unrecorded_invalid_date',
    dispositionType: 'registered', status: 'registered',
    registerOnly: true, stateApplied: true, action: null, payload: {},
    correctionDays: days, reason: '合成旧补登记',
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
    handledBy: 'synthetic-chief',
    handledAt: `${BIZ}T23:00:00.000Z`, claimedAt: `${BIZ}T23:00:00.000Z`,
    previousState: null, nextState: null,
    fingerprint: fingerprintOf(legacyBody(eventId, userId, days)),
    history: [], attempts: [], ...extra,
  });
  await fs.writeFile(legacyFile(), JSON.stringify({
    version: 1,
    entries: {
      [`${BIZ}|${G1}|${before.events[0].eventId}`]:
        legacyEntry(before.events[0].eventId, 'u1', 5),
      [`${BIZ}|${G1}|${before.events[1].eventId}`]:
        legacyEntry(before.events[1].eventId, 'u1b', 3),
    },
  }));
  await buildApp();
  let result = await messageEvents(G1, BIZ);
  expect(result.events).toHaveLength(2);
  expect(result.events.every(e => e.handled)).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  expect(result.summary.staleStateAppliedBlocking).toBe(0);
  expect(result.summary.pendingExecutedBlocking).toBe(0);
  expect(result.summary.orphanExecutedBlocking).toBe(0);
  // 迁移落盘：分区含两条三段键 + 迁移标记。
  const partitionRaw = await fs.readFile(partitionFile(G1), 'utf8');
  const partition = JSON.parse(partitionRaw);
  expect(partition.legacyMigrationComplete).toBe(true);
  expect(Object.keys(partition.entries)).toHaveLength(2);
  // 同参重交两轮零写入：状态命令/事件/审计零新增，分区不变。
  users[0].unreadDays = 1;
  users[1].unreadDays = 1;
  const counts = () => [
    db.modifyUser.mock.calls.length,
    db.appendReadingStateEvent.mock.calls.length,
    db.appendReadingStateAuditEntry.mock.calls.length,
  ];
  const beforeCounts = counts();
  for (let round = 0; round < 2; round += 1) {
    const r1 = await postDisposition(
      legacyBody(before.events[0].eventId, 'u1', 5),
    );
    expect(r1.status).toBe(200);
    expect(r1.body.idempotent).toBe(true);
  }
  expect(counts()).toEqual(beforeCounts);
  expect(await fs.readFile(partitionFile(G1), 'utf8')).toBe(partitionRaw);
  expect(users[0].unreadDays).toBe(1);
  // 审计缺失分类漂移到非阻塞类：旧登记仍覆盖自身成员。
  auditByGroup[G1] = [];
  detectorOverride = {
    hasKeyword: () => false, looksLikeCheckinReport: () => false,
    parseMessage: () => null,
  };
  result = await messageEvents(G1, BIZ);
  expect(result.events).toHaveLength(2);
  expect(result.events.every(e => e.handled)).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  detectorOverride = null;
  // eventId 漂移：旧登记 orphan 豁免，但当前可见事件未处置
  // 仍阻塞（fail-closed，不冒充已处理）。
  messagesByGroup[G1] = [
    mkMsg('msg-leg-drifted', '10000000001@s.whatsapp.net', '17:00:00'),
  ];
  auditByGroup[G1] = [{
    id: 'a-drift', createdAt: `${BIZ}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: 'msg-leg-drifted',
    result: 'processed', reason: 'invalid_date', userId: 'u1',
    _fileDate: BIZ,
    details: {
      saved: 0,
      results: [{ reason: 'invalid_date', date: '2026-27-31', userId: 'u1' }],
    },
  }];
  result = await messageEvents(G1, BIZ);
  expect(result.summary.orphanExecutedBlocking).toBe(0);
  expect(result.summary.unhandledUnrecorded).toBe(1);
  expect(result.summary.gate.balanced).toBe(false);
  // 前后态整数相等变体：扣减量不可证，兼容不成立 fail-closed。
  messagesByGroup[G1] = [
    mkMsg('msg-leg-1', '10000000001@s.whatsapp.net', '17:00:00'),
  ];
  auditByGroup[G1] = [{
    id: 'a-leg-0', createdAt: `${BIZ}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: 'msg-leg-1',
    result: 'processed', reason: 'invalid_date', userId: 'u1',
    _fileDate: BIZ,
    details: {
      saved: 0,
      results: [{ reason: 'invalid_date', date: '2026-27-31', userId: 'u1' }],
    },
  }];
  await seedPartition({
    [`${BIZ}|${G1}|${before.events[0].eventId}`]: legacyEntry(
      before.events[0].eventId, 'u1', 5,
      { previousState: { unreadDays: 1 }, nextState: { unreadDays: 1 } },
    ),
  });
  result = await messageEvents(G1, BIZ);
  expect(result.events[0].handled).toBe(false);
  expect(result.summary.gate.balanced).toBe(false);
});

test('C-P0-2 credential protection ids from ledger; verify double-empty beyond retention uncertain', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      dispositionId: 'pend-1', status: 'applying',
      executionStage: 'audit_pending',
      history: [terminalEntry(event.eventId, {
        dispositionId: 'hist-pend', status: 'uncertain',
        executionStage: 'uncertain',
      })],
    }),
    [`${DATE}|${G1}|msg:aaaaaaaaaaaaaaaa|u:u1`]: terminalEntry(
      'msg:aaaaaaaaaaaaaaaa', { dispositionId: 'done-1' },
    ),
  });
  const protectedIds = await collectProtectedDispositionIds();
  expect(protectedIds).toContain('pend-1');
  expect(protectedIds).toContain('hist-pend');
  expect(protectedIds).not.toContain('done-1');
  // 账本损坏保守返回 null（本轮不清理凭证）。
  await fs.writeFile(partitionFile(G1), '{broken');
  expect(await collectProtectedDispositionIds()).toBeNull();
  // intent 超保留期双空不判未执行。
  const body = correctionBody(event.eventId);
  const old = new Date(currentNow.getTime() - 400 * 86400000).toISOString();
  const entry = terminalEntry(event.eventId, {
    dispositionId: 'disp-old', status: 'applying',
    executionStage: 'state_executing', stateApplied: false,
    claimedAt: old, handledAt: null,
    fingerprint: fingerprintOf({
      ...body,
      formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
    }),
    executionIntent: {
      credentialAtomic: true, executionId: 'disp-old', startedAt: old,
    },
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: entry });
  const res = await postDisposition(body);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('MUSE_DISPOSITION_EXECUTION_UNCERTAIN');
  expect(db.modifyUser).not.toHaveBeenCalled();
});

test('C-P1-3 migration before cleanup; corrupt legacy isolates unmigrated group only', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  // G1 分区已迁移；旧文件损坏只阻断未迁移的 G2，G1 可用。
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}|u:u1`]: terminalEntry(event.eventId, {
      boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    }),
  });
  await fs.writeFile(legacyFile(), '{corrupt');
  await buildApp();
  const ok = await messageEvents(G1, DATE);
  expect(ok.coverage.dispositionsUnavailable).toBe(false);
  expect(ok.events[0].handled).toBe(true);
  const blocked = await messageEvents(G2, DATE);
  expect(blocked.coverage.dispositionsUnavailable).toBe(true);
  expect(blocked.summary.gate.balanced).toBe(false);
  // 清理持同群锁：锁被占时分区清理跳过不竞态，释放后可清。
  const old = new Date(currentNow.getTime() - 400 * 86400000).toISOString();
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [`2025-01-01|${G1}|msg:dddddddddddddddd|u:u1`]: {
        dispositionId: 'expired-1', eventId: 'msg:dddddddddddddddd',
        groupId: G1, date: '2025-01-01', userId: 'u1', status: 'handled',
        dispositionType: 'dismissed', handledAt: old, claimedAt: old,
        stateApplied: false, history: [], attempts: [],
      },
    },
  }));
  await fs.rm(legacyFile(), { force: true });
  const release = await acquireDispositionExecutionLock(G1);
  const skipped = await pruneDispositionLedgers({ now: currentNow });
  expect(skipped.failed).toBeGreaterThanOrEqual(1);
  let partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toHaveLength(1);
  release();
  const pruned = await pruneDispositionLedgers({ now: currentNow });
  expect(pruned.removed).toBeGreaterThanOrEqual(1);
  partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(Object.keys(partition.entries)).toHaveLength(0);
});

test('audit_pending recovery audit content exact and single', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const audits = [];
  let auditDown = true;
  db.appendReadingStateAuditEntry.mockImplementation(async audit => {
    if (auditDown && String(audit.action).startsWith('message_disposition_')) {
      auditDown = false;
      throw new Error('audit down');
    }
    const existing = audits.find(item => item.id === audit.id);
    if (existing) return existing;
    const row = { ...audit };
    audits.push(row);
    return row;
  });
  db.listReadingStateAuditEntries.mockImplementation(async ({ id } = {}) =>
    audits.filter(item => !id || item.id === id));
  expect((await postDisposition(correctionBody(event.eventId))).status)
    .toBe(503);
  const retried = await postDisposition(correctionBody(event.eventId));
  expect(retried.status).toBe(200);
  expect(db.modifyUser).toHaveBeenCalledTimes(1);
  const dispAudits = audits.filter(item =>
    String(item.id).startsWith('disp-audit:'));
  expect(dispAudits).toHaveLength(1);
  const [audit] = dispAudits;
  expect(audit.userId).toBe('u1');
  expect(audit.action).toBe('message_disposition_corrected');
  expect(audit.businessDate).toBe(DATE);
  expect(audit.eventId).toBe(event.eventId);
  expect(audit.previousState.unreadDays).toBe(6);
  expect(audit.nextState.unreadDays).toBe(1);
  expect(audit.reason).toContain('dispositionId=');
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  const entry = Object.values(partition.entries)[0];
  expect(audit.id).toBe(`disp-audit:${entry.dispositionId}`);
  expect(audit.reason).toContain(entry.dispositionId);
});

test('R5-P1-2 second lookup reruns shadowed legacy rejection', async () => {
  seedUnrecorded();
  detectorOverride = {
    hasKeyword: () => true, looksLikeCheckinReport: () => true,
    parseMessage: () => ({ userName: 'Unknown One' }),
  };
  const event = (await messageEvents()).events[0];
  const [refA] = event.unresolvedMemberRefs;
  const body = correctionBody(event.eventId, {
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: ADMIN_NOTE,
  });
  const formula = { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' };
  const pendingA = terminalEntry(event.eventId, {
    dispositionId: 'pend-a', status: 'applying',
    executionStage: 'audit_pending', stateApplied: true, handledAt: null,
    memberConfirmation: true, approvalBasis: 'admin_approved',
    approvalNote: ADMIN_NOTE, unresolvedMemberRef: refA,
    previousState: { unreadDays: 6 }, nextState: { unreadDays: 1 },
    fingerprint: fingerprintOf({ ...body, unresolvedMemberRef: refA, formula }),
  });
  const legacyUncertain = terminalEntry(event.eventId, {
    dispositionId: 'legacy-uncertain', status: 'applying',
    executionStage: 'state_executing', stateApplied: false,
    claimedAt: currentNow.toISOString(), handledAt: null,
    fingerprint: 'legacy-other-fp',
  });
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyUncertain,
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:${refA}`]: pendingA,
    [`${DATE}|${G1}|${event.eventId}|u:u1|m:bbbbbbbbbbbbbbbb`]: {
      ...pendingA, dispositionId: 'pend-b',
      unresolvedMemberRef: 'bbbbbbbbbbbbbbbb',
    },
  });
  users[0].unreadDays = 1;
  const res = await postDisposition(body);
  expect(res.status).toBe(409);
  expect(['MUSE_DISPOSITION_IN_PROGRESS',
    'MUSE_DISPOSITION_EXECUTION_UNCERTAIN']).toContain(res.body.code);
  expect(db.modifyUser).not.toHaveBeenCalled();
  const partition = JSON.parse(await fs.readFile(partitionFile(G1), 'utf8'));
  expect(partition.entries[`${DATE}|${G1}|${event.eventId}|u:u1|m:${refA}`].status)
    .toBe('applying');
});

test('C-P0-5 concurrent different-fingerprint adjustments serial recheck; actual reversed amount', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  expect(created.status).toBe(201);
  const sourceId = created.body.disposition.dispositionId;
  const adj = reason => ({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 4 },
    correctionDays: 3,
    formula: { previousUnreadDays: 1, completedDays: 3, nextUnreadDays: 4, kind: 'adjustment' },
    reason, approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
    linkedDispositionId: sourceId,
  });
  // 两笔各 3 天、来源扣减 5：合计超额，只一笔生效。
  const [r1, r2] = await Promise.all([
    postDisposition(adj('合成冲销甲')), postDisposition(adj('合成冲销乙')),
  ]);
  expect([r1.status, r2.status].sort()).toEqual([201, 409]);
  expect(users[0].unreadDays).toBe(4);
  // 实际恢复量口径：公式 5 但实际 1->4 只恢复 3，stale 仍阻塞。
  const src = terminalEntry(event.eventId, { dispositionId: 'src-x' });
  const adjEntry = terminalEntry(event.eventId, {
    dispositionId: 'adj-x', action: 'set_unread_days',
    payload: { unreadDays: 4 }, correctionDays: 5,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    formulaText: '未读1+5=6', linkedDispositionId: 'src-x',
    previousState: { unreadDays: 1 }, nextState: { unreadDays: 4 },
    boundMessageVersion: event.messageVersion, boundMessageVersionEra: 4,
    history: [src],
  });
  await seedPartition({ [`${DATE}|${G1}|${event.eventId}|u:u1`]: adjEntry });
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
});

test('P1-N2 non-admin history continuation, admin net-confirm guard, admin reversal terminal contract', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  const created = await postDisposition(correctionBody(event.eventId));
  const sourceId = created.body.disposition.dispositionId;
  // 消息编辑使原修正 stale；管理员部分冲销后来源进 history。
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '合成补读汇报改' };
  auditByGroup[G1].push({
    id: 'a-edit', createdAt: `${DATE}T10:00:00.000Z`, phase: 'edit',
    groupId: G1, messageId: 'msg-syn-1', result: 'processed',
    reason: 'edit_rebuilt', userId: 'u1', details: { saved: 0, results: [] },
  });
  const adjBody = (days, from, overrides = {}) => ({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: from + days },
    correctionDays: days,
    formula: {
      previousUnreadDays: from, completedDays: days,
      nextUnreadDays: from + days, kind: 'adjustment',
    },
    reason: '合成续冲', approvalBasis: 'designated_handler',
    linkedDispositionId: sourceId, ...overrides,
  });
  // 非管理员冲销 stale 来源（当前终态已 stale）部分 2 天。
  expect((await postDisposition(adjBody(2, 1))).status).toBe(201);
  expect(users[0].unreadDays).toBe(3);
  expect((await messageEvents()).summary.staleStateAppliedBlocking).toBe(1);
  // 非管理员续冲 history 来源剩余 3 天，解除 stale。
  expect((await postDisposition(adjBody(3, 3))).status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
  let result = await messageEvents();
  expect(result.summary.staleStateAppliedBlocking).toBe(0);
  expect(result.events[0].handled).toBe(true);
  expect(result.summary.gate.balanced).toBe(true);
  // 管理员净额确认后非管理员不得续冲；管理员可反向。
  seedUnrecorded();
  const event2 = (await messageEvents()).events[0];
  const created2 = await postDisposition(correctionBody(event2.eventId));
  const source2 = created2.body.disposition.dispositionId;
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: '合成补读汇报改二' };
  const na = await postDisposition({
    groupId: G1, date: DATE, eventId: event2.eventId, userId: 'u1',
    dispositionType: 'no_action', linkedDispositionId: source2,
    reason: '合成管理员净额确认', approvalBasis: 'admin_approved',
    approvalNote: ADMIN_NOTE,
  });
  expect(na.status).toBe(201);
  const adj2 = overrides => ({
    groupId: G1, date: DATE, eventId: event2.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 6 },
    correctionDays: 5,
    formula: { previousUnreadDays: 1, completedDays: 5, nextUnreadDays: 6, kind: 'adjustment' },
    reason: '合成反向冲销', approvalBasis: 'designated_handler',
    linkedDispositionId: source2, ...overrides,
  });
  expect((await postDisposition(adj2({}))).status).toBe(409);
  expect(users[0].unreadDays).toBe(1);
  const adminAdj = await postDisposition(adj2({
    approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
  }));
  expect(adminAdj.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
  result = await messageEvents();
  expect(result.events[0].handled).toBe(true);
  expect(result.events[0].disposition.stale).toBe(false);
  expect(result.summary.staleStateAppliedBlocking).toBe(0);
  expect(result.summary.gate.balanced).toBe(true);
});

test('orchestrator edit audit with zero decisions awaited and failure propagates', async () => {
  users[0].unreadDays = 0;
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
  const result = await orchestrator.applyEditedCheckin({
    id: 'msg-syn-1', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '全部补完', timestamp: at('17:00:00'),
  });
  expect(result.success).toBe(true);
  const dayKey = new Date().toISOString().slice(0, 10);
  const entries = JSON.parse(await fs.readFile(
    path.join(dir, `auto-checkin-audit-${dayKey}.json`), 'utf8',
  ));
  const editEntry = entries.find(entry => entry.phase === 'edit');
  expect(editEntry).toBeTruthy();
  // 编辑审计带零余额决定+忽略行，await 落盘后立即可读回。
  expect(editEntry.details.idempotentIgnoredDecisions).toHaveLength(1);
  expect(editEntry.details.results.some(row =>
    row.reason === 'idempotent_zero_balance'
    && row.rowKey === editEntry.details.idempotentIgnoredDecisions[0].rowKey))
    .toBe(true);
});
