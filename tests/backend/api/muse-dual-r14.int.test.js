// 第十四轮整改合成测试：双模第十三轮并集 open 3 项。
// C-P0-7 mapper 普通消息入库失败重试+持久证据+gate
// 阻塞（成功/瞬时失败对照不阻塞），fetch 协议编辑递归
// 提取原消息 ID、绑原业务日（跨 04:05 重置点原日阻塞
// 编辑日放行；原行查不到落持久证据全日阻塞），marker
// 经真实 saveWhatsAppMessages sqlite 与 JSON 两条路径
// 写入读回；第7项 compare 匹配登记自身 handled 与同
// 事件全成员其他 handled 处置排他反例且输出脱敏；
// records days 非正整数相关性与 coveredDates 终点向前
// 语义。grep/盘点/compare 生产复跑由非施工方执行，不
// 在此冒充。全部合成数据。
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAdminAuth } from '../../../backend/middleware/auth.js';
import { generateApiToken } from '../../../backend/routes/api-token.js';
import { buildMuseRouter } from '../../../backend/routes/muse.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';
import {
  createMessageEventMapperMethods,
  extractProtocolEditedMessage,
} from '../../../api/whatsapp-enhanced/message-event-mapper.js';
import {
  createHistoryCacheMethods,
} from '../../../api/whatsapp-enhanced/history-cache.js';
import {
  expandRecordCoverageDates,
} from '../../../backend/domain/checkin/recompute-service.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
const SENDER = '10000000001@s.whatsapp.net';
let dir, app, db, chiefToken, currentNow;
let messagesByGroup, inboxByGroup, auditByGroup, users, recordsByGroup;
let previousVersionSecret;

const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });
const at = time => Date.parse(`${DATE}T${time}+08:00`);
const atDate = (date, time) => Date.parse(`${date}T${time}+08:00`);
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

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dual-r14-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  previousVersionSecret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-r14-secret';
  users = [
    { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: SENDER },
    { id: 'u2', name: 'Synthetic User C', primaryGroupId: G2, isRead: true, unreadDays: 0, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000002@s.whatsapp.net' },
  ];
  messagesByGroup = { [G1]: [], [G2]: [] };
  inboxByGroup = { [G1]: [], [G2]: [] };
  auditByGroup = { [G1]: [], [G2]: [] };
  recordsByGroup = { [G1]: [], [G2]: [] };
  currentNow = new Date(`${DATE}T23:35:00+08:00`);
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [G1, G2] })),
    listGroupMemberSnapshots: jest.fn(async () => [G1, G2].map(groupId => ({ groupId, groupName: 'Synthetic' }))),
    listNoKeywordInbox: jest.fn(async ({ groupId }) => inboxByGroup[groupId] || []),
    getWhatsAppMessages: jest.fn(async ({ chatId, fromTimestamp, toTimestamp }) => (messagesByGroup[chatId] || [])
      .filter(row => (fromTimestamp === undefined || row.timestamp >= fromTimestamp)
        && (toTimestamp === undefined || row.timestamp <= toTimestamp))),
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
    sendStats: jest.fn(async () => ({ success: true })),
    nowProvider: () => currentNow,
    detectorOverride: () => null,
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
  if (previousVersionSecret === undefined) {
    delete process.env.MUSE_MESSAGE_VERSION_SECRET;
  } else {
    process.env.MUSE_MESSAGE_VERSION_SECRET = previousVersionSecret;
  }
  await fs.rm(dir, { recursive: true, force: true });
});


function mapperHarness(saveImpl) {
  const saved = [];
  const emitted = [];
  let attempts = 0;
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
        attempts += 1;
        return saveImpl(rows, attempts, saved);
      },
      getWhatsAppMessages: async () => [],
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
  return { methods, ctx, saved, emitted, attempts: () => attempts };
}
const upsertMsg = (id, message) => ({
  key: { id, remoteJid: G1, participant: SENDER },
  pushName: 'Synthetic Sender', message,
  messageTimestamp: Math.floor(at('17:00:00') / 1000),
});
const evidenceFile = () => path.join(dir, 'unrecognized-marker-failures.jsonl');
const evidenceLines = async () => {
  try {
    const raw = await fs.readFile(evidenceFile(), 'utf8');
    return raw.split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
};

test('C-P0-7 mapper 普通入库失败：重试 3 次后落持久证据阻塞 gate，成功/瞬时失败对照不阻塞', async () => {
  // 成功对照：正常落流水、无证据、gate 不阻塞。
  const ok = mapperHarness((rows, _attempt, saved) => { saved.push(...rows); });
  await ok.methods.handleIncomingMessage.call(ok.ctx, {
    messages: [upsertMsg('m-ok', { conversation: '合成汇报' })],
  });
  expect(ok.saved.map(row => row.id)).toEqual(['m-ok']);
  expect(ok.emitted).toHaveLength(1);
  expect(await evidenceLines()).toEqual([]);
  let gate = await messageEvents();
  expect(gate.coverage.messagesUnavailable).toBe(false);
  expect(gate.summary.gate.balanced).toBe(true);

  // 瞬时失败：前两次抛错、第三次成功，重试后无证据。
  const flaky = mapperHarness((rows, attempt, saved) => {
    if (attempt < 3) throw new Error('synthetic transient db down');
    saved.push(...rows);
  });
  await flaky.methods.handleIncomingMessage.call(flaky.ctx, {
    messages: [upsertMsg('m-flaky', { conversation: '合成汇报' })],
  });
  expect(flaky.attempts()).toBe(3);
  expect(flaky.saved.map(row => row.id)).toEqual(['m-flaky']);
  expect(await evidenceLines()).toEqual([]);

  // 持续失败：重试 3 次、证据落盘绑定群+业务日、编排器
  // 不 emit、上抛带码；同批后续正常消息照常落流水。
  const failing = mapperHarness((rows, _attempt, saved) => {
    if (rows.some(row => row.id === 'm-fail')) {
      throw new Error('synthetic db down');
    }
    saved.push(...rows);
  });
  await expect(failing.methods.handleIncomingMessage.call(failing.ctx, {
    messages: [
      upsertMsg('m-fail', { conversation: '合成汇报' }),
      upsertMsg('m-after', { conversation: '合成闲聊' }),
    ],
  })).rejects.toMatchObject({ code: 'MESSAGE_SAVE_FAILED' });
  expect(failing.attempts()).toBe(4); // m-fail 三次 + m-after 一次
  expect(failing.saved.map(row => row.id)).toEqual(['m-after']);
  expect(failing.emitted.map(([, info]) => info.id)).toEqual(['m-after']);
  const lines = await evidenceLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    groupId: G1, markerId: 'm-fail', kind: 'message_save_failed',
    timestamp: at('17:00:00'),
  });
  gate = await messageEvents();
  expect(gate.coverage.messagesUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
});

const historyMethodsWith = originalRows => createHistoryCacheMethods({
  path,
  fs,
  normalizeJid: value => value,
  formatPhoneNumber: value => value,
  MAX_PUSH_NAME_CACHE_SIZE: 100,
  trimMapToSize: () => {},
  db: { getWhatsAppMessages: async () => originalRows },
});
// 原消息 2027-01-01 17:00（业务日 01-01），编辑
// 2027-01-02 05:00（跨 04:05 重置点，业务日 01-02）。
const wrappedEditMsg = () => ({
  key: { id: 'm-edit-event', participant: SENDER, remoteJid: G1 },
  pushName: 'Synthetic Sender',
  messageTimestamp: Math.floor(atDate('2027-01-02', '05:00:00') / 1000),
  message: {
    ephemeralMessage: {
      message: {
        viewOnceMessage: {
          message: {
            protocolMessage: {
              type: 3,
              key: { id: 'm-original' },
              editedMessage: { conversation: '补读5天' },
              timestampMs: atDate('2027-01-02', '05:00:00'),
            },
          },
        },
      },
    },
  },
});

test('C-P0-7 fetch 包装内编辑：递归原 ID、绑原业务日，跨重置点原日阻塞编辑日放行', async () => {
  expect(extractProtocolEditedMessage(wrappedEditMsg().message))
    .toMatchObject({
      originalMessageId: 'm-original',
      editTimestamp: atDate('2027-01-02', '05:00:00'),
    });
  const methods = historyMethodsWith([{
    id: 'm-original', chatId: G1, timestamp: at('17:00:00'),
  }]);
  const rows = methods._normalizeMessages([wrappedEditMsg()], G1, [{
    id: 'm-original', chatId: G1, timestamp: at('17:00:00'),
  }]);
  expect(rows).toHaveLength(1);
  const marker = rows[0];
  expect(marker.id).toMatch(/^m-edit-event:unrecognized-fetch-edit:[a-f0-9]{16}$/u);
  expect(marker.timestamp).toBe(at('17:00:00'));
  expect(marker.raw).toMatchObject({
    messageType: 'unrecognizedMessage', edited: true,
    originalMessageId: 'm-original',
    editTimestamp: atDate('2027-01-02', '05:00:00'),
    originalTimestamp: at('17:00:00'),
    originalDayUnknown: false,
  });
  // 同批原消息亦可作原行来源（无流水原行传入时）。
  const batchRows = methods._normalizeMessages([
    {
      key: { id: 'm-original', participant: SENDER, remoteJid: G1 },
      pushName: 'Synthetic Sender',
      messageTimestamp: Math.floor(at('17:00:00') / 1000),
      message: { conversation: '合成汇报' },
    },
    wrappedEditMsg(),
  ], G1);
  expect(batchRows.find(row => row.raw?.edited === true)?.timestamp)
    .toBe(at('17:00:00'));

  currentNow = new Date('2027-01-02T23:35:00+08:00');
  messagesByGroup[G1] = [marker];
  let gate = await messageEvents(G1, DATE);
  expect(gate.events).toHaveLength(1);
  expect(gate.summary.gate.balanced).toBe(false);
  gate = await messageEvents(G1, '2027-01-02');
  expect(gate.events).toHaveLength(0);
  expect(gate.coverage.messagesUnavailable).toBe(false);
  expect(gate.summary.gate.balanced).toBe(true);
  expect(await evidenceLines()).toEqual([]);
});

test('C-P0-7 fetch 编辑原行查不到：持久证据幂等落盘，原日与编辑日 gate 均阻塞', async () => {
  const methods = historyMethodsWith([]);
  const ctx = {
    ...methods,
    isConnected: () => true,
    store: { loadMessages: async () => [wrappedEditMsg()] },
    markMessagesAsRead: async () => {},
  };
  const rows = await methods.fetchMessages.call(ctx, G1, 50);
  expect(rows).toHaveLength(1);
  expect(rows[0].raw).toMatchObject({
    originalMessageId: 'm-original', originalTimestamp: null,
    originalDayUnknown: true,
  });
  expect(rows[0].timestamp).toBe(atDate('2027-01-02', '05:00:00'));
  // 反复 fetch 同一编辑不重复落证据行。
  await methods.fetchMessages.call(ctx, G1, 50);
  const lines = await evidenceLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    groupId: G1, markerId: rows[0].id,
    kind: 'fetch_edit_original_day_unknown',
    originalMessageId: 'm-original',
    editTimestamp: atDate('2027-01-02', '05:00:00'),
  });
  currentNow = new Date('2027-01-02T23:35:00+08:00');
  messagesByGroup[G1] = rows;
  // 原业务日（marker 时间戳不在该窗）靠证据阻塞，
  // 不得只阻塞编辑日；编辑日同样阻塞待人工核对。
  let gate = await messageEvents(G1, DATE);
  expect(gate.events).toHaveLength(0);
  expect(gate.coverage.messagesUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
  gate = await messageEvents(G1, '2027-01-02');
  expect(gate.coverage.messagesUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
});

test('C-P0-7 fetch marker 经真实 saveWhatsAppMessages sqlite 与 JSON 两条路径写入并读回', () => {
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
    const root = process.cwd();
    const { createHistoryCacheMethods } = await import(
      'file://' + root + '/api/whatsapp-enhanced/history-cache.js');
    const repository = await import(
      'file://' + root + '/backend/repositories/message-repository.js');
    const G1 = ${JSON.stringify(G1)};
    const SENDER = ${JSON.stringify(SENDER)};
    const originalTs = ${at('17:00:00')};
    const editTs = ${atDate('2027-01-02', '05:00:00')};
    const methods = createHistoryCacheMethods({
      path, fs: await import('node:fs/promises'),
      normalizeJid: v => v, formatPhoneNumber: v => v,
      MAX_PUSH_NAME_CACHE_SIZE: 100, trimMapToSize: () => {},
      db: { getWhatsAppMessages: async () => [
        { id: 'm-original', chatId: G1, timestamp: originalTs }] },
    });
    const rows = methods._normalizeMessages([{
      key: { id: 'm-edit-event', participant: SENDER, remoteJid: G1 },
      pushName: 'Synthetic Sender',
      messageTimestamp: Math.floor(editTs / 1000),
      message: { ephemeralMessage: { message: { protocolMessage: {
        type: 3, key: { id: 'm-original' },
        editedMessage: { conversation: '补读5天' },
        timestampMs: editTs,
      } } } },
    }], G1, [{ id: 'm-original', chatId: G1, timestamp: originalTs }]);
    const marker = rows[0];
    // 先以原日未知形态落库（时间戳=编辑日），再以查到
    // 原行形态同 id 重存，须移回原业务日（两条路径）。
    const unknownMarker = { ...marker, timestamp: editTs,
      raw: { ...marker.raw, originalTimestamp: null,
        originalDayUnknown: true } };
    await repository.saveWhatsAppMessages([unknownMarker]);
    const saveResult = await repository.saveWhatsAppMessages([marker]);
    const sqliteRows = await repository.getWhatsAppMessages({
      chatId: G1, fromTimestamp: 0 });
    const jsonRows = JSON.parse(fs.readFileSync(
      path.join(process.env.DATA_DIR, 'whatsapp-messages.json'), 'utf8'));
    console.log(JSON.stringify({ marker, saveResult, sqliteRows, jsonRows }));
  `;
  const out = execFileSync(process.execPath,
    ['--input-type=module', '-e', script], {
      cwd: process.cwd(), encoding: 'utf8',
      env: {
        ...process.env, DATA_DIR: dir,
        AWCAIO_RUNTIME_DB: path.join(dir, 'runtime.db'),
      },
    });
  const { marker, saveResult, sqliteRows, jsonRows } = JSON.parse(
    out.trim().split('\n').at(-1),
  );
  expect(saveResult).toMatchObject({ success: true, saved: 1, jsonSaved: 1 });
  for (const rows of [sqliteRows, jsonRows]) {
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: marker.id, chatId: G1, message: '',
      timestamp: at('17:00:00'),
      raw: {
        messageType: 'unrecognizedMessage', edited: true,
        originalMessageId: 'm-original',
        originalTimestamp: at('17:00:00'),
        originalDayUnknown: false,
      },
    });
  }
});

test('第7项 compare 排他：跨成员其他 handled 处置与匹配登记未生效均归属 false，输出脱敏', async () => {
  messagesByGroup[G1] = [{
    id: 'msg-syn-1', chatId: G1,
    from: { id: SENDER, name: 'Synthetic Sender' },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  }];
  auditByGroup[G1] = [{
    id: 'a-syn-1', createdAt: `${DATE}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: 'msg-syn-1',
    result: 'processed', reason: 'invalid_date', userId: 'u1',
    details: {
      saved: 0,
      results: [{
        success: false, saved: false, reason: 'invalid_date',
        date: '2027-27-31', userId: 'u1',
      }],
    },
  }];
  const event = (await messageEvents()).events[0];
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: {
      [`${DATE}|${G1}|${event.eventId}`]: {
        dispositionId: 'legacy-reg-1', eventId: event.eventId,
        groupId: G1, date: DATE, userId: 'u1',
        classification: 'unrecorded_invalid_date',
        dispositionType: 'registered', status: 'registered',
        registerOnly: true, action: null, payload: {},
        correctionDays: 5, formula: null, formulaText: null,
        approvalBasis: 'admin_approved',
        approvalNote: '批准人：合成管理员；出处：合成批准记录',
        handledBy: 'synthetic-chief',
        handledAt: `${DATE}T15:35:00.000Z`,
        claimedAt: `${DATE}T15:35:00.000Z`, stateApplied: true,
        fingerprint: 'synthetic-fp', history: [], attempts: [],
        previousState: null, nextState: null,
      },
    },
  }));
  const realGate = await messageEvents();
  expect(realGate.events[0].dispositions).toHaveLength(1);
  expect(realGate.events[0].dispositions[0].handled).toBe(true);
  const env = {
    ...process.env, DATA_DIR: dir,
    EVIDENCE_EXECUTOR: 'synthetic-executor',
    SNAPSHOT_AT: '2027-01-01T20:00:00+08:00',
    SCRIPT_COMMIT: 'synthetic-script-commit',
    SERVER_COMMIT: 'synthetic-server-commit',
  };
  const runCompare = async getBody => {
    const getFile = path.join(dir, 'message-events-get.json');
    await fs.writeFile(getFile, JSON.stringify(getBody));
    const out = execFileSync(process.execPath, [
      'scripts/muse-legacy-evidence-compare.mjs',
      `--date=${DATE}`, `--get=${getFile}`,
    ], { cwd: process.cwd(), encoding: 'utf8', env });
    for (const secret of [event.eventId, G1, 'legacy-reg-1',
      'disp-cross-member', 'Synthetic Sender', '合成补读汇报',
      '"u1"', 'u-other']) {
      expect(out).not.toContain(secret);
    }
    return JSON.parse(out);
  };
  const variant = mutate => {
    const body = JSON.parse(JSON.stringify(realGate));
    mutate(body.events[0]);
    return body;
  };

  // 正例对照：唯一匹配、自身 handled、同事件无其他处置。
  let compare = await runCompare(realGate);
  expect(compare.rows[0]).toMatchObject({
    handled: true, handledByLegacyRegisterOnly: true,
    otherHandledDispositionCount: 0,
  });

  // 反例一：跨成员其他 handled 处置存在，排他不成立。
  compare = await runCompare(variant(item => {
    item.dispositions.push({
      ...item.dispositions[0],
      dispositionId: 'disp-cross-member', userId: 'u-other',
      handled: true,
    });
  }));
  expect(compare.rows[0].handledByLegacyRegisterOnly).toBe(false);
  expect(compare.rows[0].otherHandledDispositionCount).toBe(1);

  // 反例二：匹配登记自身 handled=false、他人处置使事件
  // handled=true，归属仍为 false。
  compare = await runCompare(variant(item => {
    item.dispositions[0] = { ...item.dispositions[0], handled: false };
    item.disposition = item.dispositions[0];
    item.dispositions.push({
      ...item.dispositions[0],
      dispositionId: 'disp-cross-member', userId: 'u-other',
      handled: true,
    });
    item.handled = true;
  }));
  expect(compare.rows[0]).toMatchObject({
    handled: true, handledByLegacyRegisterOnly: false,
    otherHandledDispositionCount: 1,
  });

  // 反例三：匹配登记未生效且无其他处置，归属 false。
  compare = await runCompare(variant(item => {
    item.dispositions[0] = { ...item.dispositions[0], handled: false };
    item.disposition = item.dispositions[0];
    item.handled = true;
  }));
  expect(compare.rows[0]).toMatchObject({
    handledByLegacyRegisterOnly: false,
    otherHandledDispositionCount: 0,
  });
});

test('records days 相关性：小数/负数/非数值不漏挡，终点向前覆盖跨目标日阻塞，窗口外历史不阻塞', async () => {
  // 下游 coveredDates 语义：终点向前覆盖，0.5 不产生
  // 零天区间。
  expect(expandRecordCoverageDates({ date: DATE, days: 0.5 }))
    .toEqual([DATE]);
  expect(expandRecordCoverageDates({ date: '2027-01-03', days: 5 }))
    .toEqual(['2027-01-03', '2027-01-02', DATE, '2026-12-31', '2026-12-30']);

  const gateFor = async records => {
    recordsByGroup[G1] = records;
    return messageEvents();
  };
  // 小数 days、目标日、无 timestamp 的无效记录阻塞；
  // 与正常已匹配记录并存仍阻塞。
  let gate = await gateFor([{
    id: 'r-fractional', userId: null, chatId: G1, date: DATE, days: 0.5,
  }]);
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
  messagesByGroup[G1] = [{
    id: 'msg-syn-1', chatId: G1,
    from: { id: SENDER, name: 'Synthetic Sender' },
    message: '合成汇报', timestamp: at('17:00:00'),
  }];
  gate = await gateFor([
    {
      id: 'r-ok', userId: 'u1', chatId: G1, messageId: 'msg-syn-1',
      date: DATE, timestamp: at('17:00:00'),
    },
    { id: 'r-fractional', userId: null, chatId: G1, date: DATE, days: 0.5 },
  ]);
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
  messagesByGroup[G1] = [];

  // 负数/非数值 days：终点不早于目标日按可能相关阻塞。
  for (const record of [
    { id: 'r-negative', userId: null, chatId: G1, date: DATE, days: -2 },
    { id: 'r-nonnumeric', userId: null, chatId: G1, date: '2027-01-02', days: 'abc' },
    { id: 'r-fractional-future', userId: null, chatId: G1, date: '2027-01-02', days: 0.5 },
  ]) {
    gate = await gateFor([record]);
    expect(gate.coverage.recordsUnavailable).toBe(true);
    expect(gate.summary.gate.balanced).toBe(false);
  }

  // 起点在目标日前、区间跨过目标日（终点 01-03、5 天
  // 向前覆盖 12-30..01-03）阻塞；未来终点向前覆盖
  // 目标日（终点 01-02、2 天）阻塞。
  for (const record of [
    { id: 'r-cross', userId: null, chatId: G1, date: '2027-01-03', days: 5 },
    { id: 'r-future-end', userId: null, chatId: G1, date: '2027-01-02', days: 2 },
  ]) {
    gate = await gateFor([record]);
    expect(gate.coverage.recordsUnavailable).toBe(true);
    expect(gate.summary.gate.balanced).toBe(false);
  }

  // 方向对照：未来终点只覆盖自身（days=1）不覆盖目标日，
  // 窗口外正常历史（含终点明确在目标日前的异常 days）
  // 不阻塞且 balanced=true。
  gate = await gateFor([
    { id: 'r-future-one', userId: null, chatId: G1, date: '2027-01-02', days: 1 },
    {
      id: 'r-hist-1', userId: null, chatId: G1,
      date: '2026-03-15', timestamp: atDate('2026-03-15', '17:00:00'),
    },
    { id: 'r-hist-2', userId: null, chatId: G1, date: '2026-01-10', days: 0.5 },
    {
      id: 'r-hist-3', userId: 'u1', chatId: G1,
      date: '2026-27-31', timestamp: atDate('2026-06-01', '17:00:00'),
    },
  ]);
  expect(gate.coverage.recordsUnavailable).toBe(false);
  expect(gate.summary.gate.balanced).toBe(true);
});
