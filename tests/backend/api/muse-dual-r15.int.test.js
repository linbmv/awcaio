// 第十五轮整改合成测试：双模第十四轮唯一 open
// C-P0-7。history-cache 原消息时间索引以仓储原行时间为
// 准，同批重复消息不得覆盖；同批时间只在有限正数有效
// 且无仓储原行时采用，缺失/异常的合成回退时间不得冒充
// 已确认原业务日；同 ID 跨业务日冲突或时间无效时按
// originalDayUnknown 落持久证据，gate 原日与编辑日均
// 阻塞。正常对照跨 04:05 重置点原日阻塞、编辑日放行。
// 全部合成数据，不触生产。
import fs from 'node:fs/promises';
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
  createHistoryCacheMethods,
} from '../../../api/whatsapp-enhanced/history-cache.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
const NEXT_DATE = '2027-01-02';
const SENDER = '10000000001@s.whatsapp.net';
let dir, app, db, chiefToken, currentNow;
let messagesByGroup, users;
let previousVersionSecret;

const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });
const at = time => Date.parse(`${DATE}T${time}+08:00`);
const atDate = (date, time) => Date.parse(`${date}T${time}+08:00`);
const seconds = timestamp => Math.floor(timestamp / 1000);

async function messageEvents(groupId = G1, date = DATE) {
  const res = await request(app).get('/api/muse/message-events')
    .query({ groupId, date }).set(auth(chiefToken));
  expect(res.status).toBe(200);
  return res.body;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dual-r15-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  previousVersionSecret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-r15-secret';
  users = [
    { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: SENDER },
    { id: 'u2', name: 'Synthetic User C', primaryGroupId: G2, isRead: true, unreadDays: 0, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000002@s.whatsapp.net' },
  ];
  messagesByGroup = { [G1]: [], [G2]: [] };
  currentNow = new Date(`${NEXT_DATE}T23:35:00+08:00`);
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [G1, G2] })),
    listGroupMemberSnapshots: jest.fn(async () => [G1, G2].map(groupId => ({ groupId, groupName: 'Synthetic' }))),
    listNoKeywordInbox: jest.fn(async () => []),
    getWhatsAppMessages: jest.fn(async ({ chatId, fromTimestamp, toTimestamp }) => (messagesByGroup[chatId] || [])
      .filter(row => (fromTimestamp === undefined || row.timestamp >= fromTimestamp)
        && (toTimestamp === undefined || row.timestamp <= toTimestamp))),
    getCheckinRecords: jest.fn(async () => []),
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
    listAuditLogs: jest.fn(async () => []),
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
const originalRow = (timestamp = at('17:00:00')) => ({
  id: 'm-original', chatId: G1, timestamp,
});
const originalMsg = messageTimestamp => ({
  key: { id: 'm-original', participant: SENDER, remoteJid: G1 },
  pushName: 'Synthetic Sender',
  ...(messageTimestamp === undefined ? {} : { messageTimestamp }),
  message: { conversation: '合成汇报' },
});
const wrappedEditMsg = () => ({
  key: { id: 'm-edit-event', participant: SENDER, remoteJid: G1 },
  pushName: 'Synthetic Sender',
  messageTimestamp: seconds(atDate(NEXT_DATE, '05:00:00')),
  message: {
    ephemeralMessage: {
      message: {
        viewOnceMessage: {
          message: {
            protocolMessage: {
              type: 3,
              key: { id: 'm-original' },
              editedMessage: { conversation: '补读5天' },
              timestampMs: atDate(NEXT_DATE, '05:00:00'),
            },
          },
        },
      },
    },
  },
});
const markerOf = rows => rows.find(row => row.raw?.edited === true);
const evidenceLines = async () => {
  try {
    const raw = await fs.readFile(
      path.join(dir, 'unrecognized-marker-failures.jsonl'), 'utf8',
    );
    return raw.split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
};
const fetchWith = async (originalRows, rawMessages) => {
  const methods = historyMethodsWith(originalRows);
  const ctx = {
    ...methods,
    isConnected: () => true,
    store: { loadMessages: async () => rawMessages },
    markMessagesAsRead: async () => {},
  };
  return methods.fetchMessages.call(ctx, G1, 50);
};
const expectUnknownMarker = marker => {
  expect(marker).toBeDefined();
  expect(marker.timestamp).toBe(atDate(NEXT_DATE, '05:00:00'));
  expect(marker.raw).toMatchObject({
    originalMessageId: 'm-original',
    editTimestamp: atDate(NEXT_DATE, '05:00:00'),
    originalTimestamp: null,
    originalDayUnknown: true,
  });
};
const expectGateBlockedBothDays = async marker => {
  messagesByGroup[G1] = [marker];
  for (const date of [DATE, NEXT_DATE]) {
    const gate = await messageEvents(G1, date);
    expect(gate.coverage.messagesUnavailable).toBe(true);
    expect(gate.summary.gate.balanced).toBe(false);
  }
};

test('C-P0-7 仓储原行优先正常对照：同批同时间/同业务日异时不覆盖，跨重置点原日阻塞编辑日放行', async () => {
  const methods = historyMethodsWith([originalRow()]);
  // 同批时间与仓储一致。
  let marker = markerOf(methods._normalizeMessages([
    originalMsg(seconds(at('17:00:00'))),
    wrappedEditMsg(),
  ], G1, [originalRow()]));
  expect(marker.timestamp).toBe(at('17:00:00'));
  expect(marker.raw).toMatchObject({
    originalTimestamp: at('17:00:00'),
    originalDayUnknown: false,
  });
  // 同批时间同业务日但不同（18:00），仓储 17:00 仍为准，
  // 不得被同批重复消息覆盖。
  marker = markerOf(methods._normalizeMessages([
    originalMsg(seconds(at('18:00:00'))),
    wrappedEditMsg(),
  ], G1, [originalRow()]));
  expect(marker.timestamp).toBe(at('17:00:00'));
  expect(marker.raw).toMatchObject({
    originalTimestamp: at('17:00:00'),
    originalDayUnknown: false,
  });
  // 无仓储原行时，有限正数同批时间（数字字符串/Long
  // 形态）可作已确认原日。
  for (const messageTimestamp of [
    String(seconds(at('17:00:00'))),
    { toNumber: () => seconds(at('17:00:00')) },
    {
      low: seconds(at('17:00:00')) | 0,
      high: Math.floor(seconds(at('17:00:00')) / 4294967296),
    },
  ]) {
    const batchMarker = markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1));
    expect(batchMarker.timestamp).toBe(at('17:00:00'));
    expect(batchMarker.raw.originalDayUnknown).toBe(false);
  }

  const rows = await fetchWith([originalRow()], [
    originalMsg(seconds(at('18:00:00'))),
    wrappedEditMsg(),
  ]);
  marker = markerOf(rows);
  expect(await evidenceLines()).toEqual([]);
  messagesByGroup[G1] = [marker];
  let gate = await messageEvents(G1, DATE);
  expect(gate.events).toHaveLength(1);
  expect(gate.summary.gate.balanced).toBe(false);
  gate = await messageEvents(G1, NEXT_DATE);
  expect(gate.events).toHaveLength(0);
  expect(gate.coverage.messagesUnavailable).toBe(false);
  expect(gate.summary.gate.balanced).toBe(true);
});

test('C-P0-7 同 ID 跨业务日时间冲突：不绑错日，落持久证据且 gate 两日均阻塞（顺序无关）', async () => {
  const methods = historyMethodsWith([originalRow()]);
  // 仓储原行 01-01 17:00，同批同 ID 01-02 04:30
  // （04:05 重置点后，业务日 01-02）：第十四轮反例。
  for (const rawMessages of [
    [
      originalMsg(seconds(atDate(NEXT_DATE, '04:30:00'))),
      wrappedEditMsg(),
    ],
    [
      wrappedEditMsg(),
      originalMsg(seconds(atDate(NEXT_DATE, '04:30:00'))),
    ],
  ]) {
    expectUnknownMarker(markerOf(methods._normalizeMessages(
      rawMessages, G1, [originalRow()],
    )));
  }
  // 无仓储原行、同批重复 ID 跨业务日冲突，两种排列同判。
  const early = originalMsg(seconds(at('17:00:00')));
  const late = originalMsg(seconds(atDate(NEXT_DATE, '04:30:00')));
  for (const rawMessages of [
    [early, late, wrappedEditMsg()],
    [late, early, wrappedEditMsg()],
  ]) {
    expectUnknownMarker(markerOf(methods._normalizeMessages(
      rawMessages, G1,
    )));
  }
  // 跨重置点边界两侧（01-02 04:04 属业务日 01-01 与
  // 仓储同日可消解；04:05 属 01-02 与仓储冲突）。
  const beforeReset = markerOf(methods._normalizeMessages([
    originalMsg(seconds(atDate(NEXT_DATE, '04:04:00'))),
    wrappedEditMsg(),
  ], G1, [originalRow()]));
  expect(beforeReset.timestamp).toBe(at('17:00:00'));
  expect(beforeReset.raw.originalDayUnknown).toBe(false);
  expectUnknownMarker(markerOf(methods._normalizeMessages([
    originalMsg(seconds(atDate(NEXT_DATE, '04:05:00'))),
    wrappedEditMsg(),
  ], G1, [originalRow()])));

  const rows = await fetchWith([originalRow()], [
    originalMsg(seconds(atDate(NEXT_DATE, '04:30:00'))),
    wrappedEditMsg(),
  ]);
  const marker = markerOf(rows);
  expectUnknownMarker(marker);
  const lines = await evidenceLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    groupId: G1, markerId: marker.id,
    kind: 'fetch_edit_original_day_unknown',
    originalMessageId: 'm-original',
    editTimestamp: atDate(NEXT_DATE, '05:00:00'),
  });
  await expectGateBlockedBothDays(marker);
});

test('C-P0-7 同批原消息缺时间戳：回退时间不冒充原日，落持久证据且 gate 两日均阻塞', async () => {
  const methods = historyMethodsWith([]);
  // 无仓储原行、同批原消息缺 messageTimestamp。
  expectUnknownMarker(markerOf(methods._normalizeMessages([
    originalMsg(undefined),
    wrappedEditMsg(),
  ], G1)));
  // 仓储原行有效、同批同 ID 缺时间：不得以回退时间覆盖
  // 或冒充已确认原日，按未知原日阻塞。
  expectUnknownMarker(markerOf(methods._normalizeMessages([
    originalMsg(undefined),
    wrappedEditMsg(),
  ], G1, [originalRow()])));

  const rows = await fetchWith([], [
    originalMsg(undefined),
    wrappedEditMsg(),
  ]);
  const marker = markerOf(rows);
  expectUnknownMarker(marker);
  const lines = await evidenceLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    groupId: G1, markerId: marker.id,
    kind: 'fetch_edit_original_day_unknown',
    originalMessageId: 'm-original',
  });
  await expectGateBlockedBothDays(marker);
});

test('C-P0-7 同批异常时间与仓储异常时间：一律未知原日，不静默绑错日', async () => {
  const methods = historyMethodsWith([]);
  const abnormal = [
    0, -1, NaN, Infinity, -Infinity, 'abc', '', null, true,
    {}, { low: NaN, high: 0 }, { low: 0, high: -1 },
    { toNumber: () => NaN },
    { toNumber: () => { throw new Error('synthetic long failure'); } },
  ];
  for (const messageTimestamp of abnormal) {
    // 无仓储原行：异常同批时间不作已确认原日。
    expectUnknownMarker(markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1)));
    // 仓储原行有效：异常同批时间不覆盖、亦不冒充，
    // 冲突无法消解按未知原日阻塞。
    expectUnknownMarker(markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1, [originalRow()])));
  }
  // 仓储原行时间异常（0/负数/NaN）时不作可信原行，
  // 同批有效时间亦不越过已存在仓储行被采用。
  for (const timestamp of [0, -1000, NaN, Infinity, '1700000000000']) {
    expectUnknownMarker(markerOf(methods._normalizeMessages([
      originalMsg(seconds(at('17:00:00'))),
      wrappedEditMsg(),
    ], G1, [originalRow(timestamp)])));
  }

  const rows = await fetchWith([originalRow()], [
    originalMsg(0),
    wrappedEditMsg(),
  ]);
  const marker = markerOf(rows);
  expectUnknownMarker(marker);
  const lines = await evidenceLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    groupId: G1, markerId: marker.id,
    kind: 'fetch_edit_original_day_unknown',
    originalMessageId: 'm-original',
  });
  await expectGateBlockedBothDays(marker);
});
