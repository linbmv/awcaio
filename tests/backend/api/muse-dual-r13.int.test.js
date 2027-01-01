// 第十三轮整改合成测试：records 结构校验 fail-closed
// 范围收窄到与目标业务日相关者。窗口外 null userId /
// 无效日期历史记录不阻塞 gate 且不进入对账匹配；
// 窗口内 null userId、窗口内无效日期字符串、时间戳与
// 日期皆不可解析、coveredDates 覆盖目标日、messageId
// 命中窗口流水者仍阻塞。全部合成数据。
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

async function messageEvents(groupId = G1, date = DATE) {
  const res = await request(app).get('/api/muse/message-events')
    .query({ groupId, date }).set(auth(chiefToken));
  expect(res.status).toBe(200);
  return res.body;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dual-r13-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  previousVersionSecret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-r13-secret';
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

// 生产形态的历史无效记录：窗口外 null userId、无效日期
// 但时间戳明确在窗口外、有效旧日期无时间戳。
const historicalInvalidRecords = () => [
  {
    id: 'r-hist-1', userId: null, chatId: G1,
    date: '2026-03-15', timestamp: atDate('2026-03-15', '17:00:00'),
  },
  {
    id: 'r-hist-2', userId: null, chatId: G1,
    date: '2026-13-40', timestamp: atDate('2026-09-20', '17:00:00'),
  },
  { id: 'r-hist-3', userId: null, chatId: G1, date: '2026-01-10' },
  {
    id: 'r-hist-4', userId: 'u1', chatId: G1,
    date: '2026-27-31', timestamp: atDate('2026-06-01', '17:00:00'),
  },
];

test('R13-1 窗口外 null-user/无效日期历史记录不阻塞，balanced 可为 true', async () => {
  recordsByGroup[G1] = historicalInvalidRecords();
  const gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(false);
  expect(gate.summary.gate.balanced).toBe(true);
});

test('R13-2 窗口内 null-user 记录仍阻塞', async () => {
  recordsByGroup[G1] = [{
    id: 'r-now-null', userId: null, chatId: G1,
    date: DATE, timestamp: at('17:00:00'),
  }];
  const gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
});

test('R13-3 窗口内无效日期字符串仍阻塞（userId 正常亦然）', async () => {
  recordsByGroup[G1] = [{
    id: 'r-now-bad-date', userId: 'u1', chatId: G1,
    date: '2027-27-31', timestamp: at('17:00:00'),
  }];
  let gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
  recordsByGroup[G1] = [{
    id: 'r-now-bad-date-null', userId: null, chatId: G1,
    date: 'not-a-date', timestamp: at('17:00:00'),
  }];
  gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
});

test('R13-4 时间戳与日期皆不可解析按可能相关阻塞', async () => {
  recordsByGroup[G1] = [{
    id: 'r-unparseable', userId: null, chatId: G1,
    date: 'not-a-date', timestamp: 'also-not-a-time',
  }];
  let gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
  recordsByGroup[G1] = [{}];
  gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
});

test('R13-5 coveredDates 覆盖目标日或 messageId 命中窗口流水者，日期/时间戳在窗外亦阻塞', async () => {
  // 时间戳在窗外，但覆盖区间含目标日。
  recordsByGroup[G1] = [{
    id: 'r-covers', userId: null, chatId: G1,
    date: DATE, days: 3, timestamp: atDate('2026-12-20', '17:00:00'),
  }];
  let gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
  // 日期与时间戳皆旧，但 messageId 命中窗口内流水。
  messagesByGroup[G1] = [{
    id: 'msg-syn-1', chatId: G1,
    from: { id: SENDER, name: 'Synthetic Sender' },
    message: '合成汇报', timestamp: at('17:00:00'),
  }];
  recordsByGroup[G1] = [{
    id: 'r-linked', userId: null, chatId: G1, messageId: 'msg-syn-1',
    date: '2026-03-15', timestamp: atDate('2026-03-15', '17:00:00'),
  }];
  gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);
});

test('R13-6 正常记录不受影响：与历史无效记录并存仍 recorded 且 balanced', async () => {
  messagesByGroup[G1] = [{
    id: 'msg-syn-1', chatId: G1,
    from: { id: SENDER, name: 'Synthetic Sender' },
    message: '合成汇报', timestamp: at('17:00:00'),
  }];
  recordsByGroup[G1] = [
    ...historicalInvalidRecords(),
    {
      id: 'r-ok', userId: 'u1', chatId: G1, messageId: 'msg-syn-1',
      date: DATE, timestamp: at('17:00:00'),
    },
  ];
  const gate = await messageEvents();
  expect(gate.coverage.recordsUnavailable).toBe(false);
  expect(gate.events).toHaveLength(1);
  expect(gate.events[0]).toMatchObject({ classification: 'recorded' });
  expect(gate.summary.unhandledUnrecorded).toBe(0);
  expect(gate.summary.gate.balanced).toBe(true);
});
