#!/usr/bin/env node
// AWCAIO 对账合成演练（第三阶段）：不连生产、不发 WhatsApp、全合成数据。
// 覆盖：不规则补读未入账挡 gate 与 send、含糊进待审、处置落库后
// gate 由挡变通、send 服务端拒绝与放行、registerOnly 补登记、幂等。
// 用法：node scripts/awcaio-reconciliation-drill.mjs
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-drill-'));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = 'test';
process.env.MUSE_ROLE_ENABLED = 'true';
process.env.MUSE_STATS_SEND_MODE = 'gated';
process.env.JWT_SECRET = 'synthetic-drill-secret';
process.env.ADMIN_SECRET = 'synthetic-drill-admin';
process.env.APP_PASSWORD = 'synthetic-drill-password';
process.env.AWCAIO_RUNTIME_DB = path.join(dir, 'runtime.db');

const express = (await import('express')).default;
const { requireAdminAuth } = await import('../backend/middleware/auth.js');
const { generateApiToken } = await import('../backend/routes/api-token.js');
const { buildMuseRouter } = await import('../backend/routes/muse.js');
const { signAccessToken } = await import('../backend/auth/jwt.js');

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
const at = time => Date.parse(`${DATE}T${time}+08:00`);
const now = new Date(`${DATE}T23:35:00+08:00`);
const users = [
  { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7 },
  { id: 'u2', name: 'Synthetic User B', primaryGroupId: G2, isRead: false, unreadDays: 4, frozen: false, maxUnreadDays: 7 },
];
const messages = {
  [G1]: [{
    id: 'msg-drill-unrecorded', chatId: G1,
    from: { id: '10000000001@s.whatsapp.net', name: 'Synthetic User A' },
    message: '合成不规则补读汇报', timestamp: at('17:00:00'),
  }],
  [G2]: [{
    id: 'msg-drill-ambiguous', chatId: G2,
    from: { id: '10000000002@s.whatsapp.net', name: 'Synthetic User B' },
    message: '合成含糊汇报', timestamp: at('19:00:00'),
  }],
};
const inbox = {
  [G1]: [],
  [G2]: [{
    id: 'inbox-drill-1', type: 'pending_review', reason: 'ambiguous',
    groupId: G2, date: DATE, messageId: 'msg-drill-ambiguous', status: 'pending',
  }],
};
const audit = {
  [G1]: [{
    id: 'a-drill-1', createdAt: `${DATE}T09:00:00.000Z`, phase: 'event_driven',
    groupId: G1, messageId: 'msg-drill-unrecorded', result: 'processed',
    reason: 'invalid_date',
    details: { saved: 0, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2027-27-31' }] },
  }],
  [G2]: [],
};
let sentCount = 0;
const db = {
  getUsers: async () => users,
  getUserById: async id => users.find(user => user.id === id) || null,
  getConfig: async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE }),
  getAutoCheckinConfig: async () => ({ monitoredGroups: [G1, G2] }),
  listGroupMemberSnapshots: async () => [G1, G2].map(groupId => ({ groupId, groupName: 'Synthetic' })),
  listNoKeywordInbox: async ({ groupId }) => inbox[groupId] || [],
  getWhatsAppMessages: async ({ chatId }) => messages[chatId] || [],
  getCheckinRecords: async () => [],
  listReadingStateEvents: async () => [],
  listReadingStateAuditEntries: async () => [],
  modifyUser: async (id, transform) => {
    const user = users.find(item => item.id === id);
    const next = transform(user, { resetHour: 4, resetMinute: 5 });
    if (next) Object.assign(user, next);
    return user;
  },
  updateUser: async (id, updates) => ({ ...(users.find(user => user.id === id) || {}), ...updates }),
  appendReadingStateEvent: async event => ({ id: 'ev-drill', ...event }),
  appendReadingStateAuditEntry: async entry => ({ id: 'au-drill', ...entry }),
};

const app = express();
app.use(express.json());
app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
app.use('/api/muse', buildMuseRouter({
  db,
  schedulerRegistry: { getTask: id => ({ id, enabled: true, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null }) },
  notify: async () => {},
  getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
  getDiagnostics: async () => ({ dayHealth: { totalRecords: 0, consistencyIssues: [] } }),
  fetchPreview: async ({ groupId }) => ({
    text: `synthetic stats ${groupId}`,
    snapshot: { groupId, memberCount: 1, syncedAt: now.toISOString() },
    mentionableUsers: [],
    summary: {},
  }),
  sendStats: async () => { sentCount += 1; return { success: true }; },
  nowProvider: () => now,
  listAuditLogs: async ({ groupId, date }) => (date === DATE ? (audit[groupId] || []) : []),
}));
app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ code: error.code, error: error.message }));

const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let failures = 0;
function check(label, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}
async function call(method, urlPath, token, body) {
  const response = await fetch(base + urlPath, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

try {
  const adminToken = signAccessToken({ role: 'admin', name: 'synthetic-admin' });
  const tokenRes = await call('POST', '/api/auth/tokens', adminToken, {
    name: 'synthetic-drill', role: 'muse', permissions: ['read', 'write'],
    scope: { allowDiagnostics: true, allowReadingStateWrite: true },
  });
  const token = tokenRes.body.token;
  check('合成 Token 签发', tokenRes.status === 200 && Boolean(token));

  const events1 = await call('GET', `/api/muse/message-events?groupId=${encodeURIComponent(G1)}&date=${DATE}`, token);
  check('不规则补读未入账挡 gate', events1.body.summary?.gate?.balanced === false
    && events1.body.summary?.unhandledUnrecorded === 1);
  const readiness1 = await call('GET', `/api/muse/statistics/readiness?groupId=${encodeURIComponent(G1)}`, token);
  const blocked = await call('POST', '/api/muse/statistics/send', token,
    { groupId: G1, previewHash: readiness1.body.previewHash });
  check('send 服务端拒绝未处置条目', blocked.status === 409
    && blocked.body.code === 'MUSE_SEND_BLOCKED_UNRECORDED' && sentCount === 0);

  const dispositionBody = {
    groupId: G1, date: DATE, eventId: events1.body.events[0].eventId, userId: 'u1',
    action: 'set_unread_days', payload: { unreadDays: 1 },
    correctionDays: 5, formulaText: '未读6−5=1',
    reason: '合成演练人工核对', approvalBasis: 'designated_handler',
  };
  const created = await call('POST', '/api/muse/message-events/dispositions', token, dispositionBody);
  check('处置落库并修正状态', created.status === 201 && users[0].unreadDays === 1
    && created.body.disposition?.handledBy === 'synthetic-drill');
  const repeat = await call('POST', '/api/muse/message-events/dispositions', token, dispositionBody);
  check('重复处置幂等', repeat.status === 200 && repeat.body.idempotent === true && users[0].unreadDays === 1);
  const events1After = await call('GET', `/api/muse/message-events?groupId=${encodeURIComponent(G1)}&date=${DATE}`, token);
  check('gate 由挡变通且显示 handled', events1After.body.summary?.gate?.balanced === true
    && events1After.body.events[0].handled === true);
  // 处置后必须重取 readiness/previewHash 再发送，不沿用处置前 hash。
  const readinessAfter = await call('GET', `/api/muse/statistics/readiness?groupId=${encodeURIComponent(G1)}`, token);
  const sent = await call('POST', '/api/muse/statistics/send', token,
    { groupId: G1, previewHash: readinessAfter.body.previewHash });
  check('处置后重取 previewHash 放行发送', sent.status === 200 && sentCount === 1);

  const events2 = await call('GET', `/api/muse/message-events?groupId=${encodeURIComponent(G2)}&date=${DATE}`, token);
  check('含糊汇报进待审并挡 gate', events2.body.events[0].classification === 'pending_review'
    && events2.body.summary?.gate?.balanced === false);
  users[1].unreadDays = 1;
  const registered = await call('POST', '/api/muse/message-events/dispositions', token, {
    groupId: G2, date: DATE, eventId: events2.body.events[0].eventId, userId: 'u2',
    registerOnly: true, correctionDays: 3, formulaText: '未读4−3=1',
    reason: '合成演练补登记已人工修正', approvalBasis: 'admin_approved', approvalNote: '合成批准记录',
  });
  check('registerOnly 只登记不改状态', registered.status === 201
    && registered.body.disposition?.status === 'registered' && users[1].unreadDays === 1);
  const events2After = await call('GET', `/api/muse/message-events?groupId=${encodeURIComponent(G2)}&date=${DATE}`, token);
  check('补登记后 gate 放行', events2After.body.summary?.gate?.balanced === true);
} finally {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log(failures === 0 ? 'DRILL PASS' : `DRILL FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
