import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAdminAuth, requireKnownAuth } from '../../../backend/middleware/auth.js';
import { generateApiToken } from '../../../backend/routes/api-token.js';
import { buildMuseRouter } from '../../../backend/routes/muse.js';
import { buildMuseOnboardingAdminRouter } from '../../../backend/routes/muse-onboarding-admin.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const WEST = '120363307329726249@g.us';
const EAST = '120363320187783071@g.us';
const NORTH = '120363322577252489@g.us';
let dir, logDir, app, westToken, globalToken, chiefToken, partialGlobalToken, db, notify, schedulerRegistry, triggerDailyJob, currentNow, processStartedAt, connectionStatus, reconnectWhatsApp, listAuditLogs, onLinkUser;
const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-scope-'));
  logDir = path.join(dir, 'logs');
  await fs.mkdir(logDir, { recursive: true });
  process.env.DATA_DIR = dir; process.env.LOG_DIR = logDir; process.env.MUSE_ROLE_ENABLED = 'true'; process.env.MUSE_STATS_SEND_MODE = 'gated';
  const users = [
    { id: 'w1', name: 'West User', primaryGroupId: WEST, isRead: false, unreadDays: 2, frozen: false, maxUnreadDays: 7 },
    { id: 'e1', name: 'East User', primaryGroupId: EAST, isRead: false, unreadDays: 1, frozen: false, maxUnreadDays: 7 },
  ];
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5 })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [WEST, EAST, NORTH] })),
    listGroupMemberSnapshots: jest.fn(async () => [{ groupId: WEST, groupName: 'West' }, { groupId: EAST, groupName: 'East' }, { groupId: NORTH, groupName: 'North' }]),
    listNoKeywordInbox: jest.fn(async () => []),
    addUser: jest.fn(async user => { const created = { id: 'new-1', ...user }; users.push(created); return created; }),
    getCheckinRecords: jest.fn(async () => []), listReadingStateEvents: jest.fn(async () => []), listReadingStateAuditEntries: jest.fn(async () => []),
    findContactByJid: jest.fn(async () => null), addContact: jest.fn(async contact => ({ id: 'c1', ...contact })),
    getContactById: jest.fn(async () => ({ id: 'c1', displayName: 'New', whatsappJids: [], phones: [], linkedUserIds: [] })),
    updateContact: jest.fn(async (_id, updates) => ({ id: 'c1', ...updates })),
    updateUser: jest.fn(async (id, updates) => ({ ...(users.find(user => user.id === id) || {}), ...updates })),
    modifyUser: jest.fn(async (id, transform) => { const user = users.find(item => item.id === id); const next = transform(user, { resetHour: 4, resetMinute: 5 }); if (next) Object.assign(user, next); return user; }),
    appendReadingStateEvent: jest.fn(async event => ({ id: 'ev1', ...event })),
    appendReadingStateAuditEntry: jest.fn(async audit => ({ id: 'au1', ...audit })),
  };
  notify = jest.fn(async () => {});
  schedulerRegistry = { getTask: jest.fn(id => ({ id, enabled: true, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null })) };
  triggerDailyJob = jest.fn(async id => ({ success: true, status: 'success', jobId: id }));
  currentNow = new Date('2026-12-11T04:12:00+08:00');
  processStartedAt = new Date('2026-12-11T03:30:00+08:00');
  connectionStatus = { connected: true, phase: 'ready_for_send', lastError: null, reconnectAttempts: 0, since: 1700000000000 };
  reconnectWhatsApp = jest.fn(async () => {
    connectionStatus = { connected: true, phase: 'ready_for_send', lastError: null, reconnectAttempts: 1, since: 1700000001000 };
    return {};
  });
  listAuditLogs = jest.fn(async () => []);
  onLinkUser = jest.fn(async () => ({ synced: true }));
  app = express(); app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.get('/api/users', requireKnownAuth, (_req, res) => res.json([{ id: 'sensitive' }]));
  app.delete('/api/users/:id', requireAdminAuth, (_req, res) => res.json({ success: true }));
  app.get('/api/statistics', requireKnownAuth, (_req, res) => res.json({}));
  app.get('/api/group-tabs', requireKnownAuth, (_req, res) => res.json({}));
  app.get('/api/statistics-preview', requireKnownAuth, (_req, res) => res.json({}));
  app.put('/api/scheduled-messages', requireKnownAuth, (_req, res) => res.json({}));
  app.put('/api/admin/devotional-books/active', requireKnownAuth, (_req, res) => res.json({}));
  app.put('/api/admin/devotional-footnote', requireKnownAuth, (_req, res) => res.json({}));
  app.post('/api/admin/devotional-books/preview', requireKnownAuth, (_req, res) => res.json({}));
  app.use('/api/muse', buildMuseRouter({
    db, schedulerRegistry, notify, getConnectionStatus: async () => connectionStatus,
    getDiagnostics: async () => ({ dayHealth: { totalRecords: 1, autoRecords: 1, consistencyIssues: [{ code: 'BAD', userId: 'e1', phone: 'secret' }, { code: 'WARN', userId: 'w1', senderId: 'secret' }] } }),
    triggerDailyJob, nowProvider: () => currentNow, processStartedAt: () => processStartedAt,
    reconnectWhatsApp, listAuditLogs, onLinkUser,
  }));
  app.use('/api/admin/muse-onboarding-requests', buildMuseOnboardingAdminRouter({ db }));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message, code: error.code }));
  const west = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({ name: 'west', role: 'muse', permissions: ['read', 'write'], scope: { allowedGroupIds: [WEST], allowDiagnostics: true, allowReadingStateWrite: true, allowOnboardingProposal: true } });
  expect(west.status).toBe(200); westToken = west.body.token;
  const global = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({ name: 'global', role: 'muse', permissions: ['read', 'write'] });
  expect(global.status).toBe(200); globalToken = global.body.token;
  const chief = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({
    name: 'chief-ops',
    role: 'muse',
    permissions: ['read', 'write'],
    scope: {
      allowDiagnostics: true,
      allowReadingStateWrite: true,
      allowOnboardingProposal: true,
      allowOnboardingReview: true,
      allowScheduleWrite: true,
      allowDevotionalWrite: true,
      allowDailyResend: true,
      allowLogsRead: true,
      allowWhatsAppReconnect: true,
    },
  });
  expect(chief.status).toBe(200); chiefToken = chief.body.token;
  const partial = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({
    name: 'partial-global',
    role: 'muse',
    permissions: ['read', 'write'],
    scope: { allowLogsRead: true },
  });
  expect(partial.status).toBe(200); partialGlobalToken = partial.body.token;
});
afterEach(async () => { delete process.env.DATA_DIR; delete process.env.LOG_DIR; delete process.env.MUSE_ROLE_ENABLED; delete process.env.MUSE_STATS_SEND_MODE; await fs.rm(dir, { recursive: true, force: true }); });

test('scoped/global Muse tokens are stored in separate stores and groups are isolated', async () => {
  const scopedStore = JSON.parse(await fs.readFile(path.join(dir, 'muse-scoped-tokens.json'), 'utf8'));
  const globalStore = JSON.parse(await fs.readFile(path.join(dir, 'muse-api-tokens.json'), 'utf8'));
  const mainStore = JSON.parse(await fs.readFile(path.join(dir, 'api-tokens.json'), 'utf8').catch(() => '{"tokens":[]}'));
  expect(scopedStore.tokens.some(item => item.scope?.allowedGroupIds?.[0] === WEST)).toBe(true);
  expect(globalStore.tokens.some(item => item.scope === null)).toBe(true);
  expect(mainStore.tokens.some(item => item.role === 'muse')).toBe(false);
  const cap = await request(app).get('/api/muse/capabilities').set(auth(westToken)); expect(cap.body.allowedGroupIds).toEqual([WEST]);
  const groups = await request(app).get('/api/muse/groups').set(auth(westToken)); expect(groups.body.groups).toEqual([{ groupId: WEST, groupName: 'West' }]);
  const users = await request(app).get('/api/muse/users').set(auth(westToken)); expect(users.body.users.map(item => item.primaryGroupId)).toEqual([WEST]);
  expect((await request(app).get('/api/muse/users').query({ groupId: EAST }).set(auth(westToken))).body.code).toBe('MUSE_GROUP_SCOPE_FORBIDDEN');
  expect((await request(app).get('/api/statistics').set(auth(westToken))).status).toBe(403);
  expect((await request(app).get('/api/group-tabs').set(auth(westToken))).status).toBe(403);
  expect((await request(app).get('/api/users').set(auth(westToken))).body.code).toBe('MUSE_FORBIDDEN');
});

test('scoped Muse cannot cross-read, cross-write, edit core schedules, or delete users', async () => {
  const cases = [
    ['get', `/api/statistics-preview?groupId=${encodeURIComponent(EAST)}`],
    ['get', `/api/muse/statistics/readiness?groupId=${encodeURIComponent(EAST)}`],
    ['get', `/api/muse/diagnostics?groupId=${encodeURIComponent(EAST)}`],
    ['post', '/api/muse/reading-state', { userId: 'e1', action: 'mark_read' }],
    ['post', '/api/muse/onboarding-requests', { groupId: EAST, name: 'x' }],
    ['post', '/api/muse/statistics/send', { groupId: EAST, previewHash: '0'.repeat(64) }],
  ];
  for (const [method, url, body] of cases) expect((await request(app)[method](url).set(auth(westToken)).send(body || {})).status).toBe(403);
  expect((await request(app).put('/api/scheduled-messages?id=x').set(auth(westToken)).send({ enabled: false })).status).toBe(403);
  expect((await request(app).put('/api/admin/devotional-books/active').set(auth(westToken)).send({ bookKey: 'x' })).status).toBe(403);
  expect((await request(app).delete('/api/users/w1').set(auth(westToken))).status).toBe(403);
  expect((await request(app).post('/api/admin/muse-onboarding-requests/fake/approve').set(auth(westToken))).status).toBe(403);
});

test('reading-state payload is closed and cannot override target user', async () => {
  const bad = await request(app).post('/api/muse/reading-state').set(auth(westToken)).send({ userId: 'w1', action: 'set_unread_days', payload: { unreadDays: 0, userId: 'e1' } });
  expect(bad.status).toBe(400); expect((await db.getUserById('e1')).unreadDays).toBe(1);
  const good = await request(app).post('/api/muse/reading-state').set(auth(westToken)).send({ userId: 'w1', action: 'mark_read', reason: 'confirmed' });
  expect(good.status).toBe(200); expect(good.body.user.primaryGroupId).toBe(WEST); expect(db.appendReadingStateEvent).toHaveBeenCalled(); expect(db.appendReadingStateAuditEntry).toHaveBeenCalled();
});

test('diagnostics exposes only West projection and no raw identifiers or text', async () => {
  const response = await request(app).get('/api/muse/diagnostics').query({ groupId: WEST }).set(auth(westToken));
  expect(response.status).toBe(200); expect(JSON.stringify(response.body)).not.toMatch(/secret|textPreview|senderId|phone/);
  expect(response.body.dayHealth.autoDetectedRecords).toBe(1);
  expect(response.body.dayHealth.consistencyIssues).toEqual([{ code: 'WARN', type: null, userId: 'w1', userName: null, date: null }]);
});

test('onboarding approval blocks existing contact binding and never creates user', async () => {
  db.findContactByJid.mockResolvedValue({ id: 'already-linked', linkedUserIds: ['someone-else'] });
  const proposal = await request(app).post('/api/muse/onboarding-requests').set(auth(westToken)).send({ groupId: WEST, name: 'Duplicate binding', phone: '+65 81234567' });
  expect(proposal.status).toBe(202); expect(proposal.body.request.phone).toMatch(/^\*\*\*/);
  const approval = await request(app).post(`/api/admin/muse-onboarding-requests/${proposal.body.request.id}/approve`).set('Authorization', admin());
  expect(approval.status).toBe(409); expect(approval.body.code).toBe('CONTACT_ALREADY_LINKED'); expect(db.addUser).not.toHaveBeenCalled();
});

test('approved onboarding creates and links user; reject does not create user', async () => {
  const proposal = await request(app).post('/api/muse/onboarding-requests').set(auth(westToken)).send({ groupId: WEST, name: 'New West', phone: '+65 81234567' });
  expect(proposal.status).toBe(202); expect(notify).toHaveBeenCalled();
  const approval = await request(app).post(`/api/admin/muse-onboarding-requests/${proposal.body.request.id}/approve`).set('Authorization', admin());
  expect(approval.status).toBe(200); expect(db.addUser).toHaveBeenCalledWith(expect.objectContaining({ name: 'New West', primaryGroupId: WEST }));
  const before = db.addUser.mock.calls.length;
  const second = await request(app).post('/api/muse/onboarding-requests').set(auth(westToken)).send({ groupId: WEST, name: 'Reject me' });
  expect((await request(app).post(`/api/admin/muse-onboarding-requests/${second.body.request.id}/reject`).set('Authorization', admin()).send({ reason: 'not verified' })).status).toBe(200);
  expect(db.addUser).toHaveBeenCalledTimes(before);
});

test('global Muse stays compatible; scoped Muse cannot access daily resend', async () => {
  expect((await request(app).get('/api/muse/users').set(auth(globalToken))).body.total).toBe(2);
  expect((await request(app).get('/api/muse/diagnostics').query({ groupId: WEST }).set(auth(globalToken))).status).toBe(403);
  expect((await request(app).get('/api/muse/daily-message/status').set(auth(westToken))).status).toBe(403);
  expect((await request(app).post('/api/muse/daily-message/resend').set(auth(westToken)).send({ id: 'daily-reading-plan' })).status).toBe(403);
});

test('daily resend fails closed on clock, scheduler state, restart, delivery ambiguity, and duplicates', async () => {
  let check = await request(app).get('/api/muse/daily-message/status').set(auth(globalToken)); expect(check.status).toBe(200);
  currentNow = new Date('2026-12-11T04:05:00+08:00');
  check = await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'daily-reading-plan' }); expect(check.status).toBe(409); expect(check.body.code).toBe('MUSE_DAILY_RESEND_TOO_EARLY');
  currentNow = new Date('2026-12-11T04:12:00+08:00');
  schedulerRegistry.getTask.mockImplementation(id => ({ id, enabled: false, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null }));
  check = await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'daily-reading-plan' }); expect(check.body.code).toBe('MUSE_DAILY_TASK_DISABLED');
  schedulerRegistry.getTask.mockImplementation(id => ({ id, enabled: true, running: true, lastRunAt: null, lastSuccessAt: null, lastResult: null }));
  check = await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'daily-reading-plan' }); expect(check.body.code).toBe('MUSE_DAILY_TASK_RUNNING');
  schedulerRegistry.getTask.mockImplementation(id => ({ id, enabled: true, running: false, lastRunAt: '2026-12-11T04:05:00+08:00', lastSuccessAt: null, lastResult: { status: 'busy' } }));
  check = await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'daily-reading-plan' }); expect(check.body.code).toBe('MUSE_DAILY_DELIVERY_UNCERTAIN');
  schedulerRegistry.getTask.mockImplementation(id => ({ id, enabled: true, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null }));
  processStartedAt = new Date('2026-12-11T04:03:00+08:00');
  check = await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'daily-reading-plan' }); expect(check.body.code).toBe('MUSE_DAILY_RESTART_UNCERTAIN');
  processStartedAt = new Date('2026-12-11T03:30:00+08:00');
  const result = await triggerDailyJob.getMockImplementation();
  triggerDailyJob.mockImplementationOnce(async id => ({ status: 'busy', jobId: id }));
  check = await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'daily-reading-plan' }); expect(check.status).toBe(503); expect(check.body.code).toBe('MUSE_DAILY_RESEND_UNCERTAIN');
  expect(typeof result).toBe('function');
  check = await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'daily-reading-plan' }); expect(check.status).toBe(409); expect(check.body.code).toBe('MUSE_DAILY_ALREADY_RESENT');
  expect((await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({ id: 'msg-1763146584891' })).status).toBe(403);
});

test('Global Chief Muse exposes scoped capabilities, scrubs logs, and enforces devotional/schedule capability flags', async () => {
  const cap = await request(app).get('/api/muse/capabilities').set(auth(chiefToken));
  expect(cap.status).toBe(200);
  expect(cap.body).toEqual(expect.objectContaining({
    allowedGroupIds: null,
    diagnosticsAllowed: true,
    readingStateWriteAllowed: true,
    onboardingProposalAllowed: true,
    onboardingReviewAllowed: true,
    scheduleWriteAllowed: true,
    devotionalWriteAllowed: true,
    dailyResendAllowed: true,
    logsReadAllowed: true,
    whatsappReconnectAllowed: true,
    userDeleteAllowed: false,
  }));

  expect((await request(app).get('/api/muse/diagnostics').query({ groupId: EAST }).set(auth(chiefToken))).status).toBe(200);
  expect((await request(app).post('/api/muse/reading-state').set(auth(chiefToken)).send({ userId: 'e1', action: 'mark_read', reason: 'chief' })).status).toBe(200);

  expect((await request(app).put('/api/scheduled-messages?id=meeting-1').set(auth(chiefToken)).send({ enabled: true })).status).toBe(200);
  expect((await request(app).put('/api/admin/devotional-books/active').set(auth(chiefToken)).send({ bookKey: 'kuangye' })).status).toBe(200);
  expect((await request(app).put('/api/admin/devotional-footnote').set(auth(chiefToken)).send({ enabled: true })).status).toBe(200);
  expect((await request(app).post('/api/admin/devotional-books/preview').set(auth(chiefToken)).send({ bookKey: 'kuangye' })).status).toBe(200);

  expect((await request(app).put('/api/scheduled-messages?id=meeting-1').set(auth(partialGlobalToken)).send({ enabled: true })).status).toBe(403);
  expect((await request(app).put('/api/admin/devotional-books/active').set(auth(partialGlobalToken)).send({ bookKey: 'kuangye' })).status).toBe(403);
  expect((await request(app).put('/api/admin/devotional-footnote').set(auth(partialGlobalToken)).send({ enabled: true })).status).toBe(403);
  expect((await request(app).post('/api/admin/devotional-books/preview').set(auth(partialGlobalToken)).send({ bookKey: 'kuangye' })).status).toBe(403);

  const longMsg = `${'x'.repeat(260)}`;
  const lines = [
    JSON.stringify({
      timestamp: '2026-12-15T15:00:00.000Z',
      level: 'warn',
      message: `[WhatsApp] Connection closed 6581234567@s.whatsapp.net 123456789012345@lid +65 81234567 Bearer awc_0123456789abcdef0123456789abcdef awc_deadbeef1234 ${longMsg}`,
      statusCode: 500,
      reason: 'Stream Errored (ack)',
      phase: 'disconnected',
      error: 'send failed for 13800138000',
      attempt: 1,
      phone: '81234567',
      senderId: '6581234567@s.whatsapp.net',
      extraSecret: 'leak-me-not',
    }),
    JSON.stringify({
      timestamp: '2026-12-15T15:01:00.000Z',
      level: 'info',
      message: 'scheduler daily-reset completed',
    }),
  ].join('\n');
  await fs.writeFile(path.join(logDir, 'app-2026-12-15.log'), `${lines}\n`, 'utf8');
  await fs.writeFile(path.join(logDir, 'error-2026-12-15.log'), `${JSON.stringify({ timestamp: '2026-12-15T15:02:00.000Z', level: 'error', message: '[WhatsApp] Connect failed', statusCode: 500, error: 'Stream Errored (ack) 6588887777' })}\n`, 'utf8');

  const waLogs = await request(app).get('/api/muse/logs').query({ category: 'whatsapp', limit: 10 }).set(auth(chiefToken));
  expect(waLogs.status).toBe(200);
  expect(waLogs.body.total).toBe(1);
  expect(waLogs.body.whatsappStatus).toEqual(expect.objectContaining({ connected: true, phase: 'ready_for_send' }));
  expect(JSON.stringify(waLogs.body)).not.toMatch(/81234567|13800138000|s\.whatsapp\.net|@lid|awc_0123|awc_deadbeef|leak-me-not|senderId|extraSecret/);
  const entry = waLogs.body.entries[0];
  expect(Object.keys(entry).sort()).toEqual(['attempt', 'error', 'level', 'message', 'phase', 'reason', 'statusCode', 'timestamp']);
  expect(entry.message.length).toBeLessThanOrEqual(240);
  expect(entry.statusCode).toBe(500);

  const errLogs = await request(app).get('/api/muse/logs').query({ category: 'error', limit: 5 }).set(auth(chiefToken));
  expect(errLogs.status).toBe(200);
  expect(errLogs.body.entries).toHaveLength(1);
  expect(JSON.stringify(errLogs.body)).not.toMatch(/6588887777/);
});

test('Global Chief Muse guarded WhatsApp reconnect blocks qr_ready/loggedOut and allows safe disconnected reconnect', async () => {
  const already = await request(app).post('/api/muse/whatsapp/reconnect').set(auth(chiefToken)).send({});
  expect(already.status).toBe(200);
  expect(already.body.alreadyConnected).toBe(true);
  expect(reconnectWhatsApp).not.toHaveBeenCalled();

  connectionStatus = { connected: false, phase: 'qr_ready', lastError: null, reconnectAttempts: 0, since: 1700000000000 };
  const qr = await request(app).post('/api/muse/whatsapp/reconnect').set(auth(chiefToken)).send({});
  expect(qr.status).toBe(409);
  expect(qr.body.code).toBe('WHATSAPP_QR_REQUIRED');
  expect(reconnectWhatsApp).not.toHaveBeenCalled();

  for (const authError of ['Connection Failure (logged out)', 'HTTP 401 unauthorized', 'Stream Errored (conflict)', 'connection replaced']) {
    connectionStatus = { connected: false, phase: 'disconnected', lastError: authError, reconnectAttempts: 2, since: 1700000000000 };
    const blocked = await request(app).post('/api/muse/whatsapp/reconnect').set(auth(chiefToken)).send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('WHATSAPP_AUTH_INTERVENTION_REQUIRED');
  }
  expect(reconnectWhatsApp).not.toHaveBeenCalled();

  expect((await request(app).post('/api/muse/whatsapp/reconnect').set(auth(chiefToken)).send({ logout: true })).status).toBe(403);

  connectionStatus = { connected: false, phase: 'disconnected', lastError: 'Stream Errored (ack)', reconnectAttempts: 3, since: 1700000000000 };
  const reconnected = await request(app).post('/api/muse/whatsapp/reconnect').set(auth(chiefToken)).send({ reason: 'recover transient 500' });
  expect(reconnected.status).toBe(200);
  expect(reconnected.body).toEqual(expect.objectContaining({
    success: true,
    reconnected: true,
    status: expect.objectContaining({ connected: true, phase: 'ready_for_send' }),
  }));
  expect(reconnectWhatsApp).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalled();
});

test('Global Chief Muse can review onboarding requests while West Partner Muse and redlines remain blocked', async () => {
  const first = await request(app).post('/api/muse/onboarding-requests').set(auth(westToken)).send({ groupId: WEST, name: 'Chief Approved', phone: '+65 81234567' });
  expect(first.status).toBe(202);
  const second = await request(app).post('/api/muse/onboarding-requests').set(auth(westToken)).send({ groupId: WEST, name: 'Chief Rejected' });
  expect(second.status).toBe(202);

  const list = await request(app).get('/api/muse/onboarding-requests').set(auth(chiefToken));
  expect(list.status).toBe(200);
  expect(list.body.requests).toHaveLength(2);
  expect(JSON.stringify(list.body)).not.toMatch(/81234567/);

  expect((await request(app).post(`/api/muse/onboarding-requests/${first.body.request.id}/approve`).set(auth(chiefToken)).send({ extra: true })).status).toBe(403);
  const approved = await request(app).post(`/api/muse/onboarding-requests/${first.body.request.id}/approve`).set(auth(chiefToken)).send({});
  expect(approved.status).toBe(200);
  expect(db.addUser).toHaveBeenCalledWith(expect.objectContaining({ name: 'Chief Approved', primaryGroupId: WEST }));
  expect(onLinkUser).toHaveBeenCalledTimes(1);

  const beforeReject = db.addUser.mock.calls.length;
  const rejected = await request(app).post(`/api/muse/onboarding-requests/${second.body.request.id}/reject`).set(auth(chiefToken)).send({ reason: 'unverified identity' });
  expect(rejected.status).toBe(200);
  expect(db.addUser).toHaveBeenCalledTimes(beforeReject);

  // West Partner Muse must get 403 on all new Chief endpoints
  expect((await request(app).get('/api/muse/logs').set(auth(westToken))).status).toBe(403);
  expect((await request(app).post('/api/muse/whatsapp/reconnect').set(auth(westToken)).send({})).status).toBe(403);
  expect((await request(app).post(`/api/muse/onboarding-requests/${first.body.request.id}/approve`).set(auth(westToken)).send({})).status).toBe(403);
  expect((await request(app).post(`/api/muse/onboarding-requests/${second.body.request.id}/reject`).set(auth(westToken)).send({})).status).toBe(403);

  // Chief Muse must still be blocked from admin-only endpoints
  expect((await request(app).delete('/api/users/w1').set(auth(chiefToken))).status).toBe(403);
  expect((await request(app).get('/api/users').set(auth(chiefToken))).status).toBe(403);
  expect((await request(app).post('/api/auth/tokens').set(auth(chiefToken)).send({})).status).toBe(403);
  expect((await request(app).get('/api/admin/muse-onboarding-requests').set(auth(chiefToken))).status).toBe(403);
  expect((await request(app).post('/api/admin/muse-onboarding-requests/fake/approve').set(auth(chiefToken)).send({})).status).toBe(403);
});

test('report-events returns sanitized scoped events, enforces capabilities and scope, and validates query parameters', async () => {
  expect((await request(app).get('/api/muse/capabilities').set(auth(chiefToken))).body.reportEventsReadAllowed).toBe(true);
  expect((await request(app).get('/api/muse/capabilities').set(auth(westToken))).body.reportEventsReadAllowed).toBe(true);
  expect((await request(app).get('/api/muse/capabilities').set(auth(globalToken))).body.reportEventsReadAllowed).toBe(false);
  expect((await request(app).get('/api/muse/capabilities').set(auth(partialGlobalToken))).body.reportEventsReadAllowed).toBe(false);

  db.getCheckinRecords.mockResolvedValue([
    {
      id: 'r-today',
      userId: 'w1',
      userName: 'West User',
      chatId: WEST,
      date: '2026-12-17',
      days: 1,
      timestamp: Date.parse('2026-12-17T08:10:00+08:00'),
      autoDetected: true,
      source: 'whatsapp-auto',
      content: 'secret-text-today',
      whatsappId: '6581234567@s.whatsapp.net',
      messageId: 'msg-secret-1',
    },
    {
      id: 'r-backfill',
      userId: 'w1',
      userName: 'West User',
      chatId: WEST,
      date: '2026-12-15',
      days: 2,
      timestamp: Date.parse('2026-12-17T09:15:00+08:00'),
      autoDetected: true,
      source: 'whatsapp-auto',
      content: 'secret-text-backfill',
      whatsappId: '123456789012345@lid',
      messageId: 'msg-secret-2',
    },
    {
      id: 'r-ambiguous',
      userId: 'w1',
      userName: 'West User',
      chatId: WEST,
      date: '2026-12-17',
      days: 1,
      needsAdminReview: true,
      locked: true,
      timestamp: Date.parse('2026-12-17T10:00:00+08:00'),
      autoDetected: false,
      source: 'manual',
      content: 'secret-text-ambiguous',
    },
    {
      id: 'r-east',
      userId: 'e1',
      userName: 'East User',
      chatId: EAST,
      date: '2026-12-17',
      days: 1,
      timestamp: Date.parse('2026-12-17T08:30:00+08:00'),
      content: 'east-secret',
    },
  ]);

  db.listNoKeywordInbox.mockResolvedValue([
    {
      id: `nokeyword-${WEST}-msg-secret-3`,
      groupId: WEST,
      date: '2026-12-17',
      senderId: '6581234567@s.whatsapp.net',
      senderName: '6581234567@s.whatsapp.net',
      messageId: 'msg-secret-3',
      rawText: 'secret-raw-nokeyword',
      normalizedText: 'secret-norm-nokeyword',
      timestamp: Date.parse('2026-12-17T11:00:00+08:00'),
      status: 'pending',
    },
    {
      id: `nokeyword-${EAST}-msg-secret-4`,
      groupId: EAST,
      date: '2026-12-17',
      senderName: 'East Sender',
      messageId: 'msg-secret-4',
      rawText: 'east-raw',
      timestamp: Date.parse('2026-12-17T11:05:00+08:00'),
      status: 'pending',
    },
  ]);

  listAuditLogs.mockResolvedValue([
    {
      id: 'au-dup',
      createdAt: '2026-12-17T12:00:00+08:00',
      groupId: WEST,
      messageId: 'msg-secret-5',
      senderId: '6581234567@s.whatsapp.net',
      rawText: 'secret-dup',
      userId: 'w1',
      userName: 'West User',
      result: 'processed',
      reason: 'duplicate_message_event',
    },
    {
      id: 'au-amb',
      createdAt: '2026-12-17T12:30:00+08:00',
      groupId: WEST,
      messageId: 'msg-secret-6',
      senderId: '123456789012345@lid',
      rawText: 'secret-amb',
      userId: null,
      userName: '13800138000',
      result: 'ignored',
      reason: 'ambiguous_date',
    },
    {
      id: 'au-saved',
      createdAt: '2026-12-17T08:10:00+08:00',
      groupId: WEST,
      userId: 'w1',
      result: 'saved',
      reason: 'ambiguous_override',
    },
    {
      id: 'au-prev-day',
      createdAt: '2026-12-16T20:00:00+08:00',
      groupId: WEST,
      userId: 'w1',
      result: 'processed',
      reason: 'duplicate_message_event',
    },
  ]);

  const westRes = await request(app)
    .get('/api/muse/report-events')
    .query({ groupId: WEST, date: '2026-12-17' })
    .set(auth(westToken));
  expect(westRes.status).toBe(200);
  expect(westRes.body.success).toBe(true);
  expect(westRes.body.groupId).toBe(WEST);
  expect(westRes.body.date).toBe('2026-12-17');
  expect(westRes.body.summary).toEqual({
    totalEvents: 6,
    recordsCoveringDate: 2,
    byParseType: {
      today_read: 1,
      backfill: 1,
      no_keyword: 1,
      duplicate: 1,
      ambiguous: 2,
      other: 0,
    },
  });
  expect(westRes.body.events).toHaveLength(6);
  expect(westRes.body.events.map(item => item.parseType)).toEqual([
    'today_read',
    'backfill',
    'ambiguous',
    'no_keyword',
    'duplicate',
    'ambiguous',
  ]);
  expect(westRes.body.events[0]).toEqual({
    eventId: 'rec:r-today',
    reportedAt: '2026-12-17T08:10:00+08:00',
    userId: 'w1',
    name: 'West User',
    parseType: 'today_read',
    coveredDates: { from: '2026-12-17', to: '2026-12-17', days: 1, includesTargetDate: true },
    applied: true,
    appliedEffect: 'marked_read',
    source: 'auto',
  });
  expect(westRes.body.events[1]).toEqual({
    eventId: 'rec:r-backfill',
    reportedAt: '2026-12-17T09:15:00+08:00',
    userId: 'w1',
    name: 'West User',
    parseType: 'backfill',
    coveredDates: { from: '2026-12-14', to: '2026-12-15', days: 2, includesTargetDate: false },
    applied: true,
    appliedEffect: 'backfill_recorded',
    source: 'auto',
  });
  expect(westRes.body.events[2]).toEqual({
    eventId: 'rec:r-ambiguous',
    reportedAt: '2026-12-17T10:00:00+08:00',
    userId: 'w1',
    name: 'West User',
    parseType: 'ambiguous',
    coveredDates: { from: '2026-12-17', to: '2026-12-17', days: 1, includesTargetDate: true },
    applied: false,
    appliedEffect: 'locked',
    source: 'manual',
  });
  expect(westRes.body.events[3]).toEqual({
    eventId: expect.stringMatching(/^inbox:[a-f0-9]{16}$/u),
    reportedAt: '2026-12-17T11:00:00+08:00',
    userId: null,
    name: '[redacted-jid]',
    parseType: 'no_keyword',
    coveredDates: null,
    applied: false,
    appliedEffect: 'pending',
    source: 'inbox',
  });
  expect(westRes.body.events[4]).toEqual({
    eventId: expect.stringMatching(/^audit:[a-f0-9]{16}$/u),
    reportedAt: '2026-12-17T12:00:00+08:00',
    userId: 'w1',
    name: 'West User',
    parseType: 'duplicate',
    coveredDates: null,
    applied: false,
    appliedEffect: 'none',
    source: 'audit',
  });
  expect(westRes.body.events[5]).toEqual({
    eventId: expect.stringMatching(/^audit:[a-f0-9]{16}$/u),
    reportedAt: '2026-12-17T12:30:00+08:00',
    userId: null,
    name: '[redacted-phone]',
    parseType: 'ambiguous',
    coveredDates: null,
    applied: false,
    appliedEffect: 'none',
    source: 'audit',
  });
  expect(JSON.stringify(westRes.body)).not.toMatch(
    /"(rawText|normalizedText|phone|whatsappId|senderId|messageId)"|@s\.whatsapp\.net|@lid|6581234567|13800138000|nokeyword-|msg-secret|secret-text|secret-raw|secret-norm|secret-dup|secret-amb|east-raw|East Sender|east-secret|r-east/,
  );

  const chiefRes = await request(app)
    .get('/api/muse/report-events')
    .query({ groupId: WEST, date: '2026-12-17' })
    .set(auth(chiefToken));
  expect(chiefRes.status).toBe(200);
  expect(chiefRes.body.summary).toEqual(westRes.body.summary);

  currentNow = new Date('2026-12-11T03:59:00+08:00');
  const defaultDateRes = await request(app)
    .get('/api/muse/report-events')
    .query({ groupId: WEST })
    .set(auth(westToken));
  expect(defaultDateRes.status).toBe(200);
  expect(defaultDateRes.body.date).toBe('2026-12-10');

  const crossGroup = await request(app)
    .get('/api/muse/report-events')
    .query({ groupId: EAST, date: '2026-12-17' })
    .set(auth(westToken));
  expect(crossGroup.status).toBe(403);
  expect(crossGroup.body.code).toBe('MUSE_GROUP_SCOPE_FORBIDDEN');

  for (const deniedToken of [globalToken, partialGlobalToken]) {
    const denied = await request(app)
      .get('/api/muse/report-events')
      .query({ groupId: WEST, date: '2026-12-17' })
      .set(auth(deniedToken));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('MUSE_REPORT_EVENTS_FORBIDDEN');
  }

  for (const badQuery of [
    {},
    { groupId: 'invalid-group' },
    { groupId: WEST, date: 'bad' },
    { groupId: WEST, date: '2026-02-30' },
    { groupId: WEST, date: '2026-12-17extra' },
  ]) {
    const bad = await request(app)
      .get('/api/muse/report-events')
      .query(badQuery)
      .set(auth(westToken));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_REPORT_EVENTS_QUERY');
  }

  db.getCheckinRecords.mockRejectedValueOnce(new Error('db read failed'));
  const unavailable = await request(app)
    .get('/api/muse/report-events')
    .query({ groupId: WEST, date: '2026-12-17' })
    .set(auth(westToken));
  expect(unavailable.status).toBe(503);
  expect(unavailable.body.code).toBe('MUSE_REPORT_EVENTS_UNAVAILABLE');
});
