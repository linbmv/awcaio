// 第十六轮整改合成测试：双模第十五轮唯一 open
// C-P0-7 残留。parseFetchTimestampMs 的 Long 形态须先验
// 有符号 32 位整数 low/high 字段范围，超范围/带小数不得
// 经位运算截断冒充合法原时间；toNumber() 返回 BigInt/
// Symbol 等异常类型须判无效不抛错。无效统一进
// originalDayUnknown 分支落持久证据、gate 两日阻塞；
// 正常 Long 对照继续正确绑原日。全部合成数据，不触生产。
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
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dual-r16-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  previousVersionSecret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-r16-secret';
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

// 第十五轮反例目标秒数：2027-01-02 04:30（业务日
// 01-02）的正常秒级时间戳，非法 Long 经旧位运算截断
// 后恰好得到该正常日期。
const targetSeconds = seconds(atDate(NEXT_DATE, '04:30:00'));
const abnormalLongs = [
  // low 超 32 位范围，旧 >>> 0 取模后冒充 targetSeconds。
  { low: 4294967296 + targetSeconds, high: 0 },
  // 非整数 high，旧算法得 2147483648 秒的正常日期。
  { low: 0, high: 0.5 },
  // 非整数 low，旧 >>> 0 截断小数后冒充 targetSeconds。
  { low: targetSeconds + 0.5, high: 0 },
  // low 超有符号 32 位上界（无符号写法不属所支持契约）。
  { low: 2147483648, high: 0 },
  // low 低于有符号 32 位下界，旧 >>> 0 回绕后与
  // high=1 合成有限正数正常日期。
  { low: -2147483649, high: 1 },
  // high 超有符号 32 位上下界。
  { low: 0, high: 2147483648 },
  { low: -1, high: -2147483649 },
  // 非整数 high 与正常 low 组合，旧算法仍得正常日期。
  { low: targetSeconds | 0, high: 0.5 },
];

test('C-P0-7 异常 Long 字段一律未知原日：不截断冒充（无仓储/仓储有效两路）', () => {
  const methods = historyMethodsWith([]);
  for (const messageTimestamp of abnormalLongs) {
    // 无仓储原行、异常 Long、同批编辑：
    // originalTimestamp=null、originalDayUnknown=true。
    expectUnknownMarker(markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1)));
    // 仓储原行有效、同批异常 Long：按保守契约进未知
    // 原日分支，不以仓储时间静默消解异常同批时间。
    expectUnknownMarker(markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1, [originalRow()])));
  }
});

test('C-P0-7 toNumber 返回异常类型判无效不抛错，正常 Long/toNumber 对照绑原日', () => {
  const methods = historyMethodsWith([]);
  for (const messageTimestamp of [
    { toNumber: () => 1n },
    { toNumber: () => Symbol('invalid') },
    { toNumber: () => String(seconds(at('17:00:00'))) },
    { toNumber: () => true },
    { toNumber: () => null },
  ]) {
    let marker;
    expect(() => {
      marker = markerOf(methods._normalizeMessages([
        originalMsg(messageTimestamp),
        wrappedEditMsg(),
      ], G1));
    }).not.toThrow();
    expectUnknownMarker(marker);
    expectUnknownMarker(markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1, [originalRow()])));
  }
  // 正常有效 Long（有符号 32 位 low/high）与正常
  // toNumber 对照：无仓储时正确绑原业务日 01-01。
  for (const messageTimestamp of [
    {
      low: seconds(at('17:00:00')) | 0,
      high: Math.floor(seconds(at('17:00:00')) / 4294967296),
    },
    { toNumber: () => seconds(at('17:00:00')) },
  ]) {
    const marker = markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1));
    expect(marker.timestamp).toBe(at('17:00:00'));
    expect(marker.raw).toMatchObject({
      originalTimestamp: at('17:00:00'),
      originalDayUnknown: false,
    });
  }
  // 2038 年后秒数在有符号 Long 中 low 为负数，属合法
  // 契约内表示，不得误判无效。
  const futureSeconds = seconds(atDate('2040-01-01', '17:00:00'));
  const futureMarker = markerOf(methods._normalizeMessages([
    originalMsg({
      low: futureSeconds | 0,
      high: Math.floor(futureSeconds / 4294967296),
    }),
    wrappedEditMsg(),
  ], G1));
  expect(futureSeconds | 0).toBeLessThan(0);
  expect(futureMarker.raw).toMatchObject({
    originalTimestamp: futureSeconds * 1000,
    originalDayUnknown: false,
  });
});

test('C-P0-7 非法 Long 截断反例经完整 fetchMessages 落持久证据且 gate 两日阻塞', async () => {
  // 无仓储原行 + {low:4294967296+validSeconds,high:0}：
  // 旧算法截断为 2027-01-02 04:30 正常日期冒充已确认
  // 原日；修正后须进未知原日持久证据分支。
  const rows = await fetchWith([], [
    originalMsg({ low: 4294967296 + targetSeconds, high: 0 }),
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

test('C-P0-7 仓储有效+同批非整数 high Long 经完整 fetchMessages 落持久证据且 gate 两日阻塞', async () => {
  const rows = await fetchWith([originalRow()], [
    originalMsg({ low: 0, high: 0.5 }),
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
