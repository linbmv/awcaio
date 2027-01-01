// 双模复核第十一轮整改合成测试：open9项逐项区分性
// 证据（真实仓储 noversion 拒绝在 dual-r2-runtime
// R11 用例；生产盘点/GET/golden 原始证据由非施工方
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
  createMessageEventMapperMethods,
} from '../../../api/whatsapp-enhanced/message-event-mapper.js';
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
    listAuditLogs: jest.fn(async ({ groupId, date }) => {
      auditQueryDates.push(date);
      return (auditByGroup[groupId] || [])
        .filter(entry => (entry._fileDate || DATE) === date);
    }),
    ...extra,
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

const editUpdate = (id, editedMessage, extra = {}) => ({
  key: { id, remoteJid: G1, participant: '10000000001@s.whatsapp.net' },
  pushName: 'S',
  update: { message: { protocolMessage: { type: 3, editedMessage, ...extra } } },
});

test('P1-N2 own-source admin partial allows non-admin continuation, identical other-source partial does not', async () => {
  seedUnrecorded();
  const event = (await messageEvents()).events[0];
  // 本源与他源两组除 linkedDispositionId 外完全相同：
  // 同 dispositionType、同部分数额 2、同 kind=adjustment、
  // 同管理员批准。唯一变量是来源指向。
  const seedScenario = async linkedDispositionId => {
    users[0].unreadDays = 3;
    await seedPartition({
      [`${DATE}|${G1}|${event.eventId}|u:u1|m:bbbbbbbbbbbbbbbb`]:
        terminalEntry(event.eventId, {
        dispositionId: 'source-r11',
        memberConfirmation: true,
        unresolvedMemberRef: 'bbbbbbbbbbbbbbbb',
        boundMessageVersion: event.messageVersion,
        boundMessageVersionEra: 4,
      }),
      [`${DATE}|${G1}|${event.eventId}|u:u1|m:aaaaaaaaaaaaaaaa`]:
        terminalEntry(event.eventId, {
          dispositionId: 'admin-partial-r11',
          memberConfirmation: true,
          unresolvedMemberRef: 'aaaaaaaaaaaaaaaa',
          linkedDispositionId,
          approvalBasis: 'admin_approved', approvalNote: ADMIN_NOTE,
          correctionDays: 2,
          formula: {
            previousUnreadDays: 1, completedDays: 2,
            nextUnreadDays: 3, kind: 'adjustment',
          },
          formulaText: '未读1+2=3',
          previousState: { unreadDays: 1 },
          nextState: { unreadDays: 3 },
          boundMessageVersion: event.messageVersion,
          boundMessageVersionEra: 4,
        }),
    });
  };
  const continuation = () => postDisposition({
    groupId: G1, date: DATE, eventId: event.eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 6 },
    correctionDays: 3,
    formula: {
      previousUnreadDays: 3, completedDays: 3,
      nextUnreadDays: 6, kind: 'adjustment',
    },
    formulaText: '未读3+3=6', reason: '合成非管理员续冲',
    approvalBasis: 'designated_handler',
    linkedDispositionId: 'source-r11',
  });

  await seedScenario('other-source-r11');
  const denied = await continuation();
  expect(denied.status).toBe(409);
  expect(denied.body.code)
    .toBe('MUSE_DISPOSITION_ADJUSTMENT_REQUIRES_ADMIN');
  expect(users[0].unreadDays).toBe(3);

  await seedScenario('source-r11');
  const allowed = await continuation();
  expect(allowed.status).toBe(201);
  expect(users[0].unreadDays).toBe(6);
});

test('R9-P1-2 real orchestrator on real bus: internal dependency failure lands gate-visible evidence, control does not', async () => {
  const { CheckinOrchestrator } = await import(
    '../../../backend/domain/checkin/orchestrator.js'
  );
  const { messageBus, BusEvents } = await import(
    '../../../backend/messaging/message-bus.js'
  );
  const {
    resolveOperationalDayWindow, shiftOperationalDate,
    recomputeUserStateFromRecordChange,
  } = await import(
    '../../../backend/domain/checkin/recompute-service.js'
  );
  let failRecords = false;
  const orchDb = {
    getAutoCheckinConfig: async () => ({
      enabled: true, monitoredGroups: [G1], maxUnreadDays: 7,
      resetHour: 4, resetMinute: 5,
    }),
    getCheckinRecords: async () => {
      if (failRecords) throw new Error('synthetic records db down');
      return [];
    },
    getUsers: async () => users,
    closePendingReviewInbox: async () => ({ closedIds: [] }),
    appendNoKeywordInbox: async () => ({ success: true, ids: [] }),
  };
  const orchestrator = new CheckinOrchestrator({
    db: orchDb, messageBus,
  });
  orchestrator.start();
  try {
    const methods = createMessageEventMapperMethods({
      refreshConnectionActivity: () => {},
      registry: { get: () => orchestrator },
      messageBus,
      BusEvents,
      resolveOperationalDayWindow,
      shiftOperationalDate,
      recomputeUserStateFromRecordChange,
      MAX_HISTORY_MESSAGES: 100,
      MAX_PUSH_NAME_CACHE_SIZE: 100,
      trimMapToSize: () => {},
      db: {
        saveWhatsAppMessages: async () => ({ rejectedEdits: [] }),
        getWhatsAppMessages: async () => [{
          id: 'msg-orig', chatId: G1, timestamp: at('17:00:00'),
        }],
      },
    });
    const ctx = {
      ...methods, messageHistory: [], pushNameCache: new Map(),
      extractMentions: async () => [],
      processGroupMessage: async () => {},
      processAutoCheckin: async () => {},
      _savePushNameCache: async () => {},
    };
    const edit = text => editUpdate(
      'msg-orig', { conversation: text },
      { timestampMs: at('18:00:00') },
    );

    // 对照：不注入失败，编排器异步处理完成，无证据，
    // gate 不阻塞。
    await methods.handleMessageUpdate.call(ctx, [edit('合成闲聊')]);
    await orchestrator._editQueue;
    await expect(fs.readFile(messageFailureEvidencePath(), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
    seedUnrecorded();
    expect((await messageEvents()).coverage.messagesUnavailable)
      .toBe(false);

    // 注入点在 applyEditedCheckin 内部依赖
    // db.getCheckinRecords（撤销/重算前读旧记录），不替换
    // 方法本身：异步队列 catch 必须落证据且绑原业务日。
    failRecords = true;
    await methods.handleMessageUpdate.call(ctx, [edit('补读3天')]);
    await orchestrator._editQueue;
    const evidence = (await fs.readFile(
      messageFailureEvidencePath(), 'utf8',
    )).trim().split('\n').map(line => JSON.parse(line));
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({
      groupId: G1,
      timestamp: at('17:00:00'),
      markerId: 'msg-orig',
      kind: 'edit_orchestrator_failed',
    });
    expect((await messageEvents()).coverage.messagesUnavailable)
      .toBe(true);
  } finally {
    messageBus.removeAllListeners(BusEvents.MESSAGE_RECEIVED);
    messageBus.removeAllListeners(BusEvents.MESSAGE_EDITED);
    messageBus.removeAllListeners(BusEvents.MESSAGE_REVOKED);
  }
});

test('R9-P1-3 real orchestrator multi-decision zero-balance audit read back via listAutoCheckinAuditLogs feeds gate duplicate', async () => {
  const { CheckinOrchestrator } = await import(
    '../../../backend/domain/checkin/orchestrator.js'
  );
  const { messageBus } = await import(
    '../../../backend/messaging/message-bus.js'
  );
  const { listAutoCheckinAuditLogs } = await import(
    '../../../backend/domain/checkin/auto-checkin-audit-log-service.js'
  );
  users[0].unreadDays = 0;
  const text = '全部补完\n今日已读完成';
  const orchestrator = new CheckinOrchestrator({
    db: {
      ...db,
      getAutoCheckinConfig: async () => ({
        enabled: true, monitoredGroups: [G1], maxUnreadDays: 7,
        resetHour: 4, resetMinute: 5,
      }),
    },
    messageBus,
  });
  const messageInfo = {
    id: 'msg-syn-1', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: text, timestamp: at('17:00:00'),
  };
  await orchestrator.applyAutoCheckin(messageInfo, '事件驱动', true);

  // 真实编排器写入的审计经真实读回接口取回，外层结构
  // （reason/details/rawTextHash）不经测试手工组装。
  const readBack = (await listAutoCheckinAuditLogs({ groupId: G1 }))
    .filter(entry => entry.messageId === 'msg-syn-1');
  expect(readBack).toHaveLength(1);
  const audit = readBack[0];
  expect(audit.details.idempotentIgnoredDecisions.length)
    .toBeGreaterThanOrEqual(2);
  for (const decision of audit.details.idempotentIgnoredDecisions) {
    expect(decision.rowKey).toMatch(/^[a-f0-9]{16}#[1-9]\d*$/);
  }
  expect(audit.details.results.length).toBeGreaterThanOrEqual(2);
  for (const row of audit.details.results) {
    expect(typeof row.line).toBe('string');
    expect(row.line.trim().length).toBeGreaterThan(0);
  }
  expect(audit.details.rawTextHash)
    .toBe(createHash('sha256').update(text).digest('hex'));

  // 读回审计原样送入 gate。
  seedUnrecorded();
  messagesByGroup[G1][0] = { ...messagesByGroup[G1][0], message: text };
  auditByGroup[G1] = readBack;
  const gate = await messageEvents();
  expect(gate.events[0].classification).toBe('duplicate');
  expect(gate.summary.unhandledUnrecorded).toBe(0);
});

test('R10-P1-2 noversion A-B-A and same-version rejected differing content land gate evidence; Long timestampMs numeric', async () => {
  // 无版本 A→B→A：摘要只绑内容，第三次与第一次同摘要
  // （仓储据此拒绝，真实仓储断言在 dual-r2-runtime R11）。
  const h = mapperHarness();
  for (const text of ['补读5天', '补读3天', '补读5天']) {
    await h.methods.handleMessageUpdate.call(h.ctx, [
      editUpdate('msg-orig', { conversation: text }),
    ]);
  }
  expect(h.saved.map(row => row.raw.editTimestamp))
    .toEqual([null, null, null]);
  expect(h.saved[2].raw.editHash).toBe(h.saved[0].raw.editHash);
  expect(h.saved[1].raw.editHash).not.toBe(h.saved[0].raw.editHash);

  // Long 形态 timestampMs 数值化为毫秒编辑时间。
  const longTs = at('18:00:00');
  await h.methods.handleMessageUpdate.call(h.ctx, [
    editUpdate('msg-orig', { conversation: '补读3天' }, {
      timestampMs: {
        low: longTs % 4294967296,
        high: Math.floor(longTs / 4294967296),
        unsigned: false,
      },
    }),
    editUpdate('msg-orig', { conversation: '补读1天' }, {
      timestampMs: { toNumber: () => longTs + 1000 },
    }),
  ]);
  expect(h.saved.at(-2).raw.editTimestamp).toBe(longTs);
  expect(h.saved.at(-1).raw.editTimestamp).toBe(longTs + 1000);

  // 仓储拒绝且内容不同：无版本与同版本均落证据，
  // 有版本旧编辑拒绝不落（对照）。
  const rejectedHarness = rejectedEdit => mapperHarness({
    saveResult: { rejectedEdits: [rejectedEdit] },
  });
  const noversion = rejectedHarness({
    id: 'msg-orig', reason: 'stale_or_replayed_edit',
    contentDiffers: true, editTimestamp: null,
    existingEditTimestamp: null,
  });
  await noversion.methods.handleMessageUpdate.call(noversion.ctx, [
    editUpdate('msg-orig', { conversation: '补读5天' }),
  ]);
  expect(noversion.emitted).toEqual([]);
  let evidence = (await fs.readFile(
    messageFailureEvidencePath(), 'utf8',
  )).trim().split('\n').map(line => JSON.parse(line));
  expect(evidence).toHaveLength(1);
  expect(evidence[0]).toMatchObject({
    groupId: G1, timestamp: at('17:00:00'),
    kind: 'edit_rejected_unversioned_content_differs',
  });
  seedUnrecorded();
  expect((await messageEvents()).coverage.messagesUnavailable)
    .toBe(true);

  await fs.rm(messageFailureEvidencePath(), { force: true });
  const sameVersion = rejectedHarness({
    id: 'msg-orig', reason: 'stale_or_replayed_edit',
    contentDiffers: true, editTimestamp: longTs,
    existingEditTimestamp: longTs,
  });
  await sameVersion.methods.handleMessageUpdate.call(sameVersion.ctx, [
    editUpdate('msg-orig', { conversation: '补读5天' },
      { timestampMs: longTs }),
  ]);
  evidence = (await fs.readFile(
    messageFailureEvidencePath(), 'utf8',
  )).trim().split('\n').map(line => JSON.parse(line));
  expect(evidence).toHaveLength(1);
  expect(evidence[0].kind)
    .toBe('edit_rejected_unversioned_content_differs');

  await fs.rm(messageFailureEvidencePath(), { force: true });
  const versionedOld = rejectedHarness({
    id: 'msg-orig', reason: 'stale_or_replayed_edit',
    contentDiffers: true, editTimestamp: longTs,
    existingEditTimestamp: longTs + 1000,
  });
  await versionedOld.methods.handleMessageUpdate.call(versionedOld.ctx, [
    editUpdate('msg-orig', { conversation: '补读5天' },
      { timestampMs: longTs }),
  ]);
  await expect(fs.readFile(messageFailureEvidencePath(), 'utf8'))
    .rejects.toMatchObject({ code: 'ENOENT' });
});

test('item7/R7-P1-1 compare on real buildMuseRouter GET output, old-shape fallback marked, inventory raw fields', async () => {
  const { execFileSync } = await import('node:child_process');
  seedUnrecorded();
  const gate = await messageEvents();
  const event = gate.events[0];
  expect(event.memberUserIds).toContain('u1');
  expect(event.unresolvedMemberCount).toBe(0);
  expect(gate.summary.identityUncertainBlocking).toBe(0);
  await seedPartition({
    [`${DATE}|${G1}|${event.eventId}`]: legacyRegisterEntry(
      event.eventId,
    ),
  });
  const env = {
    ...process.env, DATA_DIR: dir,
    INVENTORY_EXECUTOR: 'synthetic-executor',
    EVIDENCE_EXECUTOR: 'synthetic-executor',
    SNAPSHOT_AT: '2027-01-01T20:00:00+08:00',
    SCRIPT_COMMIT: 'synthetic-script-commit',
    SERVER_COMMIT: 'synthetic-server-commit',
  };
  const runCompare = getBody => {
    const getFile = path.join(dir, 'message-events-get.json');
    return fs.writeFile(getFile, JSON.stringify(getBody)).then(() =>
      JSON.parse(execFileSync(process.execPath, [
        'scripts/muse-legacy-evidence-compare.mjs',
        `--date=${DATE}`, `--get=${getFile}`,
      ], { cwd: process.cwd(), encoding: 'utf8', env })));
  };

  // 真实路由输出作输入（非手工 GET）。
  const realGate = await messageEvents();
  const compare = await runCompare(realGate);
  expect(compare.snapshotAt).toBe('2027-01-01T20:00:00+08:00');
  expect(compare.serverCommit).toBe('synthetic-server-commit');
  expect(compare.scriptCommit).toBe('synthetic-script-commit');
  expect(compare.getRange).toMatchObject({
    date: DATE, eventCount: 1, coverageComplete: true,
  });
  expect(compare.rows).toHaveLength(1);
  expect(compare.rows[0]).toMatchObject({
    eventIdMatchesCurrentGet: true,
    memberFieldPresent: true,
    memberSource: 'memberUserIds',
    memberContainsRegisteredUserId: true,
    unresolvedFieldPresent: true,
    unresolvedMemberCount: 0,
    handled: true,
    handledByLegacyRegisterOnly: true,
  });
  expect(compare.global).toMatchObject({
    balanced: true,
    identityUncertainFieldPresent: true,
    identityUncertainBlocking: 0,
    unhandledUnrecorded: 0,
  });

  // 生产旧版形状（自真实输出删新字段）：成员回退
  // userId+reportedUserId 并标 present=false，未解析/
  // 身份为 null 不冒充 0，handled 归属仍可判。
  const oldShape = JSON.parse(JSON.stringify(realGate));
  for (const item of oldShape.events) {
    delete item.memberUserIds;
    delete item.unresolvedMemberCount;
    delete item.unresolvedMemberRefs;
    delete item.memberIdentityUncertain;
    delete item.identityUncertainBlocking;
    item.disposition = item.dispositions?.[0] || item.disposition;
    delete item.dispositions;
  }
  delete oldShape.summary.identityUncertainBlocking;
  const oldCompare = await runCompare(oldShape);
  expect(oldCompare.rows[0]).toMatchObject({
    memberFieldPresent: false,
    memberSource: 'userId+reportedUserId',
    memberContainsRegisteredUserId: true,
    unresolvedFieldPresent: false,
    unresolvedMemberCount: null,
    handled: true,
    handledByLegacyRegisterOnly: true,
  });
  expect(oldCompare.global.identityUncertainFieldPresent).toBe(false);
  expect(oldCompare.global.identityUncertainBlocking).toBeNull();

  // 盘点原始 stdout 字段（全量与当日两份）。
  for (const args of [[], [`--date=${DATE}`]]) {
    const out = execFileSync(process.execPath, [
      'scripts/muse-legacy-inventory.mjs', ...args,
    ], { cwd: process.cwd(), encoding: 'utf8', env });
    const parsed = JSON.parse(out);
    expect(parsed).toMatchObject({
      entries: 1,
      registerOnlyNoVersion: 1,
      registerOnlyNoVersionNoUserId: 0,
      registerOnlyNoVersionWithUserId: 1,
      registerOnlyNoVersionThreeSegmentKey: 1,
      byApprovalBasis: { admin_approved: 1 },
      byClassification: { unrecorded_invalid_date: 1 },
      previousNextStateNull: 1,
      executor: 'synthetic-executor',
      snapshotAt: '2027-01-01T20:00:00+08:00',
      scriptCommit: 'synthetic-script-commit',
    });
    expect(out).not.toContain(G1);
    expect(out).not.toContain(event.eventId);
  }
});
