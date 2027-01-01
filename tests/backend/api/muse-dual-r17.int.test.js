// 第十七轮整改合成测试：双模第十六轮唯一 open
// C-P0-7 残留。parseFetchTimestampMs 对同时带 low/high
// 字段与 toNumber() 的混合 Long 对象，须先按有符号
// 32 位整数契约校验字段，非法字段不得经优先执行的
// toNumber() 返回正常时间绕过；字段合法时 toNumber()
// 须与字段换算一致，不一致判无效；无 low/high 字段的
// 纯 toNumber 形态保持第十六轮行为。无效统一进
// originalDayUnknown 分支落持久证据、gate 两日阻塞。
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
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dual-r17-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  previousVersionSecret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-r17-secret';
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

// 原日 2027-01-01 17:00 的秒数（与仓储原行同业务日），
// 次日 04:30 的秒数（业务日 01-02）。混合反例的
// toNumber() 返回这两个正常时间之一，旧解析顺序会优先
// 采信 toNumber() 而完全跳过 low/high 字段校验。
const originalSeconds = seconds(at('17:00:00'));
const targetSeconds = seconds(atDate(NEXT_DATE, '04:30:00'));
// 按 Long 高低位组合方式截断的转换方法：非法 low 经
// >>> 0 取模后恰好得到正常秒数（第十六轮 Astra 反例）。
const truncatingToNumber = function truncatingToNumber() {
  return this.high * 4294967296 + (this.low >>> 0);
};
const mixedIllegalLongs = [
  // Astra 原始反例：low 超 32 位范围，toNumber 截断为
  // 次日 04:30 正常时间。
  { low: 4294967296 + targetSeconds, high: 0, toNumber: truncatingToNumber },
  // 同形态但截断结果与仓储原行同业务日同刻：仓储有效
  // 时也不能靠同日一致静默消解非法字段（排除跨日冲突
  // 替代拒绝，证明是字段校验在起作用）。
  { low: 4294967296 + originalSeconds, high: 0, toNumber: truncatingToNumber },
  // 非整数 high / low + 返回正常时间的 toNumber。
  { low: originalSeconds | 0, high: 0.5, toNumber: () => originalSeconds },
  { low: 0, high: 0.5, toNumber: () => originalSeconds },
  { low: originalSeconds + 0.5, high: 0, toNumber: () => originalSeconds },
  // 超有符号 32 位上下界 + 返回正常时间的 toNumber。
  { low: 2147483648, high: 0, toNumber: () => originalSeconds },
  { low: -2147483649, high: 1, toNumber: () => originalSeconds },
  { low: 0, high: 2147483648, toNumber: () => originalSeconds },
  { low: -1, high: -2147483649, toNumber: () => originalSeconds },
  // 只带 low 或只带 high 任一字段：另一字段缺失即非法，
  // 不得走 toNumber 兜底。
  { low: originalSeconds | 0, toNumber: () => originalSeconds },
  { high: 0, toNumber: () => originalSeconds },
];

test('C-P0-7 非法 low/high+正常 toNumber 混合 Long 一律未知原日（无仓储/仓储有效两路）', () => {
  const methods = historyMethodsWith([]);
  for (const messageTimestamp of mixedIllegalLongs) {
    let marker;
    expect(() => {
      marker = markerOf(methods._normalizeMessages([
        originalMsg(messageTimestamp),
        wrappedEditMsg(),
      ], G1));
    }).not.toThrow();
    // 无仓储原行：originalTimestamp=null、
    // originalDayUnknown=true，不得绑 toNumber 的正常日。
    expectUnknownMarker(marker);
    // 仓储原行有效：同批非法混合 Long 仍进未知原日
    // 分支，不以仓储时间或同日 toNumber 静默消解。
    expectUnknownMarker(markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1, [originalRow()])));
  }
});

test('C-P0-7 合法字段+一致 toNumber 绑原日，不一致判无效，纯 toNumber 不回归', () => {
  const methods = historyMethodsWith([]);
  const legalFields = sec => ({
    low: sec | 0,
    high: Math.floor(sec / 4294967296),
  });
  const expectBoundOriginal = messageTimestamp => {
    const marker = markerOf(methods._normalizeMessages([
      originalMsg(messageTimestamp),
      wrappedEditMsg(),
    ], G1));
    expect(marker.timestamp).toBe(at('17:00:00'));
    expect(marker.raw).toMatchObject({
      originalTimestamp: at('17:00:00'),
      originalDayUnknown: false,
    });
  };
  // 合法字段 + 一致 toNumber（箭头与 this 两种写法）、
  // 合法纯字段、纯 toNumber 正常对照：均绑原业务日。
  expectBoundOriginal({ ...legalFields(originalSeconds), toNumber: () => originalSeconds });
  expectBoundOriginal({ ...legalFields(originalSeconds), toNumber: truncatingToNumber });
  expectBoundOriginal(legalFields(originalSeconds));
  expectBoundOriginal({ toNumber: () => originalSeconds });
  // 2038 年后合法负 low + 一致 toNumber 不得误判。
  const futureSeconds = seconds(atDate('2040-01-01', '17:00:00'));
  expect(futureSeconds | 0).toBeLessThan(0);
  const futureMarker = markerOf(methods._normalizeMessages([
    originalMsg({ ...legalFields(futureSeconds), toNumber: () => futureSeconds }),
    wrappedEditMsg(),
  ], G1));
  expect(futureMarker.raw).toMatchObject({
    originalTimestamp: futureSeconds * 1000,
    originalDayUnknown: false,
  });
  // 合法字段 + 不一致 toNumber：含同业务日偏差（排除
  // 跨日冲突替代拒绝）、跨日、异常类型、抛错与
  // toNumber 非函数，一律判无效进未知原日（两路）。
  for (const messageTimestamp of [
    { ...legalFields(originalSeconds), toNumber: () => originalSeconds + 3600 },
    { ...legalFields(originalSeconds), toNumber: () => targetSeconds },
    { ...legalFields(originalSeconds), toNumber: () => 1n },
    { ...legalFields(originalSeconds), toNumber: () => Symbol('invalid') },
    { ...legalFields(originalSeconds), toNumber: () => String(originalSeconds) },
    {
      ...legalFields(originalSeconds),
      toNumber: () => { throw new Error('synthetic toNumber failure'); },
    },
    { ...legalFields(originalSeconds), toNumber: originalSeconds },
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
  // 纯 toNumber（无 low/high 字段）异常对照保持第十六
  // 轮行为：先验类型/有限/>0，异常判无效不抛错（两路）。
  for (const messageTimestamp of [
    { toNumber: () => 1n },
    { toNumber: () => Symbol('invalid') },
    { toNumber: () => String(originalSeconds) },
    { toNumber: () => true },
    { toNumber: () => null },
    { toNumber: () => NaN },
    { toNumber: () => Infinity },
    { toNumber: () => 0 },
    { toNumber: () => -originalSeconds },
    { toNumber: () => { throw new Error('synthetic toNumber failure'); } },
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
});

test('C-P0-7 非法混合 Long 经完整 fetchMessages 落持久证据且 gate 两日阻塞（无仓储）', async () => {
  // Astra 反例完整路径：无仓储原行 + 超范围 low +
  // 截断 toNumber 返回次日 04:30。旧顺序会绑已确认
  // 原日跳过证据；修正后须落未知原日持久证据。
  const rows = await fetchWith([], [
    originalMsg({
      low: 4294967296 + targetSeconds,
      high: 0,
      toNumber: truncatingToNumber,
    }),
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

test('C-P0-7 仓储有效+同日非法混合 Long 经完整 fetchMessages 落持久证据且 gate 两日阻塞', async () => {
  // 仓储原行 01-01 17:00 有效，同批非法 low 经截断
  // toNumber 恰好也得 01-01 17:00：无跨日冲突可替代
  // 拒绝，仍须因字段非法进未知原日持久证据分支。
  const rows = await fetchWith([originalRow()], [
    originalMsg({
      low: 4294967296 + originalSeconds,
      high: 0,
      toNumber: truncatingToNumber,
    }),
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
