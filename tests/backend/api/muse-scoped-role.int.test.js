import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAdminAuth, requireKnownAuth } from '../../../backend/middleware/auth.js';
import { generateApiToken } from '../../../backend/routes/api-token.js';
import { buildMuseRouter, installMuseDevotionalImportBodyParser } from '../../../backend/routes/muse.js';
import { evaluateMuseRequest } from '../../../backend/middleware/muse-policy.js';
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
  const devotionalBooks = {
    kuangye: {
      key: 'kuangye',
      name: '旷野的筵席',
      author: '倪柝声',
      citationTitle: '旷野的筵席',
      honorific: '弟兄',
      file: 'kuangye-calendar.json',
      active: true,
      items: new Map([['2026-01-01', { id: '1-1', date: '2026-01-01', content: 'active book' }]]),
    },
    qcgl: {
      key: 'qcgl',
      name: '清晨甘露',
      author: '司布真',
      citationTitle: '清晨甘露',
      honorific: '弟兄',
      file: 'qcgl-calendar.json',
      active: false,
      items: new Map(),
    },
    mrlg: {
      key: 'mrlg',
      name: '每日灵粮',
      author: '慕安德烈',
      citationTitle: '每日灵粮',
      honorific: '弟兄',
      file: 'mrlg-calendar.json',
      active: false,
      items: new Map(),
    },
  };
  const summarizeBook = book => {
    const dates = Array.from(book.items.values(), item => item.date).sort();
    const commonDays = new Set(
      Array.from(book.items.values(), item => `${String(item.month).padStart(2, '0')}-${String(item.day).padStart(2, '0')}`)
        .filter(md => md !== '02-29'),
    );
    return {
      key: book.key,
      name: book.name,
      author: book.author,
      citationTitle: book.citationTitle,
      honorific: book.honorific,
      file: book.file,
      active: book.active,
      contentSource: book.items.size > 0 ? 'runtime' : 'missing',
      contentCount: book.items.size,
      coveredDayCount: commonDays.size,
      missingDayCount: 365 - commonDays.size,
      ready: commonDays.size === 365,
      coverageStart: dates[0] || null,
      coverageEnd: dates[dates.length - 1] || null,
    };
  };
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5 })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [WEST, EAST, NORTH] })),
    listGroupMemberSnapshots: jest.fn(async () => [{ groupId: WEST, groupName: 'West' }, { groupId: EAST, groupName: 'East' }, { groupId: NORTH, groupName: 'North' }]),
    listNoKeywordInbox: jest.fn(async () => []),
    getWhatsAppMessages: jest.fn(async () => []),
    addUser: jest.fn(async user => { const created = { id: 'new-1', ...user }; users.push(created); return created; }),
    getCheckinRecords: jest.fn(async () => []), listReadingStateEvents: jest.fn(async () => []), listReadingStateAuditEntries: jest.fn(async () => []),
    findContactByJid: jest.fn(async () => null), addContact: jest.fn(async contact => ({ id: 'c1', ...contact })),
    getContactById: jest.fn(async () => ({ id: 'c1', displayName: 'New', whatsappJids: [], phones: [], linkedUserIds: [] })),
    updateContact: jest.fn(async (_id, updates) => ({ id: 'c1', ...updates })),
    updateUser: jest.fn(async (id, updates) => ({ ...(users.find(user => user.id === id) || {}), ...updates })),
    modifyUser: jest.fn(async (id, transform) => { const user = users.find(item => item.id === id); const next = transform(user, { resetHour: 4, resetMinute: 5 }); if (next) Object.assign(user, next); return user; }),
    appendReadingStateEvent: jest.fn(async event => ({ id: 'ev1', ...event })),
    appendReadingStateAuditEntry: jest.fn(async audit => ({ id: 'au1', ...audit })),
    getActiveDevotionalBookKey: jest.fn(async () => 'kuangye'),
    getDevotionalBook: jest.fn(async bookKey => (devotionalBooks[bookKey] ? summarizeBook(devotionalBooks[bookKey]) : null)),
    saveDevotionalCalendar: jest.fn(async (bookKey, items = []) => {
      const book = devotionalBooks[bookKey];
      if (!book) throw Object.assign(new Error('not found'), { code: 'DEVOTIONAL_BOOK_NOT_FOUND', statusCode: 404 });
      let added = 0;
      let updated = 0;
      for (const item of items) {
        const key = `${String(item.month).padStart(2, '0')}-${String(item.day).padStart(2, '0')}`;
        if (book.items.has(key)) updated += 1;
        else added += 1;
        book.items.set(key, { ...item });
      }
      return {
        bookKey,
        file: book.file,
        added,
        updated,
        skipped: 0,
        total: book.items.size,
        parsed: items.length,
        rejected: 0,
        duplicates: 0,
        authoritySynced: false,
        authorityTotal: null,
      };
    }),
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
  const west = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({ name: 'west', role: 'muse', permissions: ['read', 'write'], scope: { allowedGroupIds: [WEST], allowDiagnostics: true, allowReadingStateWrite: true, allowAdminApprovalProxy: true, allowOnboardingProposal: true } });
  expect(west.status).toBe(200); westToken = west.body.token;
  const global = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({ name: 'global', role: 'muse', permissions: ['read', 'write'] });
  expect(global.status).toBe(200); globalToken = global.body.token;
  const chief = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({
    name: 'chief-ops',
    role: 'muse',
    permissions: ['read', 'write'],
    scope: {
      allowDiagnostics: true,
      allowReadingStateWrite: true, allowAdminApprovalProxy: true,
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
    devotionalImportAllowed: true,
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

test('message-events reconciles received reports against recorded ones without leaking text or ids', async () => {
  expect((await request(app).get('/api/muse/capabilities').set(auth(chiefToken))).body.messageEventsReadAllowed).toBe(true);
  expect((await request(app).get('/api/muse/capabilities').set(auth(globalToken))).body.messageEventsReadAllowed).toBe(false);

  const at = time => Date.parse(`2026-12-31T${time}+08:00`);
  db.getWhatsAppMessages.mockResolvedValue([
    { id: 'msg-recorded-1', chatId: WEST, from: { id: '6581111111@s.whatsapp.net', name: 'West User' }, message: '读经完成 secret-a', timestamp: at('06:23:38') },
    { id: 'msg-invalid-1', chatId: WEST, from: { id: '6582222222@s.whatsapp.net', name: 'Range User' }, message: '12月27-31日补读完成 secret-b', timestamp: at('17:00:00') },
    { id: 'msg-invalid-2', chatId: WEST, from: { id: '6583333333@lid', name: 'Range Two' }, message: '12月29-31日补读完成 secret-c', timestamp: at('22:18:00') },
    { id: 'msg-chat-1', chatId: WEST, from: { id: '6584444444@s.whatsapp.net', name: '+65 8444-4444' }, message: '大家晚上好 secret-d', timestamp: at('20:00:00') },
  ]);
  db.getCheckinRecords.mockResolvedValue([
    { id: 'r1', userId: 'w1', userName: 'West User', chatId: WEST, date: '2026-12-31', days: 1, messageId: 'msg-recorded-1', timestamp: at('06:23:38') },
  ]);
  listAuditLogs.mockImplementation(async ({ date }) => (date === '2026-12-31' ? [
    {
      id: 'a1', createdAt: '2026-12-31T09:00:00.000Z', phase: 'event_driven', groupId: WEST,
      messageId: 'msg-invalid-1', senderId: '6582222222@s.whatsapp.net', senderName: 'Range User',
      rawText: 'secret-b', userId: null, userName: null, result: 'processed', reason: 'invalid_date',
      details: { saved: 0, skipped: 0, userUpdated: false, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2026-27-31' }] },
    },
    {
      id: 'a2', createdAt: '2026-12-31T14:18:00.000Z', phase: 'event_driven', groupId: WEST,
      messageId: 'msg-invalid-2', senderId: '6583333333@lid', senderName: 'Range Two',
      rawText: 'secret-c', userId: null, userName: null, result: 'processed', reason: 'invalid_date',
      details: { saved: 0, skipped: 0, userUpdated: false, results: [{ success: false, saved: false, reason: 'invalid_date', date: '2026-29-31' }] },
    },
  ] : []));

  const res = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(res.status).toBe(200);
  expect(res.body.summary).toMatchObject({
    totalReceived: 4,
    reportLike: 3,
    recorded: 1,
    recordedPartial: 0,
    recordedLocked: 0,
    unrecordedReportLike: 2,
    appliedRecordCount: 1,
    lockedRecordCount: 0,
    byClassification: { recorded: 1, unrecorded_invalid_date: 2, non_report: 1 },
    gate: { balanced: false },
  });
  const invalid = res.body.events.filter(event => event.classification === 'unrecorded_invalid_date');
  expect(invalid.map(event => [event.senderName, event.receivedAt, event.parsedDate, event.parsedDateInvalid, event.applied])).toEqual([
    ['Range User', '2026-12-31T17:00:00+08:00', null, true, false],
    ['Range Two', '2026-12-31T22:18:00+08:00', null, true, false],
  ]);
  // 未来日期不得 balanced（覆盖不完整）
  const future = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2027-01-05' })
    .set(auth(westToken));
  expect(future.body.summary.gate.balanced).toBe(false);
  expect(future.body.coverage.withinRetention).toBe(false);
  expect(JSON.stringify(res.body)).not.toMatch(
    /secret-|msg-recorded|msg-invalid|msg-chat|6581111111|6582222222|6583333333|@s\.whatsapp\.net|@lid|"(rawText|senderId|messageId|message)"/,
  );
  // 业务日窗口：04:05 切分，跨两个 UTC 审计日
  expect(db.getWhatsAppMessages).toHaveBeenCalledWith(expect.objectContaining({
    chatId: WEST,
    fromTimestamp: Date.parse('2026-12-31T04:05:00+08:00'),
    toTimestamp: Date.parse('2027-01-01T04:04:59.999+08:00'),
  }));

  const crossGroup = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: EAST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(crossGroup.status).toBe(403);
  expect(crossGroup.body.code).toBe('MUSE_GROUP_SCOPE_FORBIDDEN');

  for (const deniedToken of [globalToken, partialGlobalToken]) {
    const denied = await request(app)
      .get('/api/muse/message-events')
      .query({ groupId: WEST, date: '2026-12-31' })
      .set(auth(deniedToken));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('MUSE_MESSAGE_EVENTS_FORBIDDEN');
  }

  for (const badQuery of [{}, { groupId: 'invalid-group' }, { groupId: WEST, date: '2026-02-30' }]) {
    const bad = await request(app)
      .get('/api/muse/message-events')
      .query(badQuery)
      .set(auth(westToken));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_MESSAGE_EVENTS_QUERY');
  }

  // 撤回闲聊不挡 gate；撤回汇报挡 gate
  db.getWhatsAppMessages.mockResolvedValue([
    { id: 'msg-chat-revoked', chatId: WEST, from: { id: '6584444444@s.whatsapp.net', name: 'Chat User' }, message: '大家晚上好', timestamp: at('20:00:00') },
    { id: 'msg-report-revoked', chatId: WEST, from: { id: '6581111111@s.whatsapp.net', name: 'West User' }, message: '读经完成', timestamp: at('21:00:00') },
  ]);
  db.getCheckinRecords.mockResolvedValue([]);
  listAuditLogs.mockImplementation(async ({ date }) => (date === '2026-12-31' ? [
    { id: 'ar1', createdAt: '2026-12-31T12:01:00.000Z', phase: 'revoke', groupId: WEST, messageId: 'msg-chat-revoked', result: 'processed', reason: 'message_revoked', details: { revoked: [], protected: [] } },
    { id: 'ar2', createdAt: '2026-12-31T13:01:00.000Z', phase: 'revoke', groupId: WEST, messageId: 'msg-report-revoked', result: 'processed', reason: 'message_revoked', details: { revoked: ['r9'], protected: [] } },
    // 管理员闲聊、编辑闲聊的审计不是汇报证据
    { id: 'ar3', createdAt: '2026-12-31T11:00:00.000Z', phase: 'event_driven', groupId: WEST, messageId: 'msg-chat-revoked', result: 'ignored', reason: 'admin_ignored', details: { saved: 0, results: [] } },
    { id: 'ar4', createdAt: '2026-12-31T11:30:00.000Z', phase: 'edit', groupId: WEST, messageId: 'msg-chat-revoked', result: 'processed', reason: 'edit_revoked', details: { revoked: [], rebuilt: false, saved: 0 } },
  ] : []));
  const revokeRes = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(revokeRes.body.summary.byClassification).toEqual({ non_report: 1, revoked: 1 });
  expect(revokeRes.body.summary.unrecordedReportLike).toBe(1);
  expect(revokeRes.body.summary.gate.balanced).toBe(false);

  // 审计数据源失败不得报 complete/balanced
  listAuditLogs.mockRejectedValue(new Error('audit read failed'));
  const auditDown = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(auditDown.body.coverage.auditUnavailable).toBe(true);
  expect(auditDown.body.coverage.complete).toBe(false);
  expect(auditDown.body.summary.gate.balanced).toBe(false);

  db.getWhatsAppMessages.mockRejectedValueOnce(new Error('db read failed'));
  const unavailable = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(unavailable.status).toBe(503);
  expect(unavailable.body.code).toBe('MUSE_MESSAGE_EVENTS_UNAVAILABLE');
});

test('message-events pending_review inbox items block the gate', async () => {
  const at = time => Date.parse(`2026-12-31T${time}+08:00`);
  db.getWhatsAppMessages.mockResolvedValue([
    { id: 'msg-pending-1', chatId: WEST, from: { id: '6581111111@s.whatsapp.net', name: 'West User' }, message: '13月40日补读完成', timestamp: at('17:00:00') },
    { id: 'msg-pending-2', chatId: WEST, from: { id: '6582222222@s.whatsapp.net', name: 'Suspected User' }, message: '经文看完啦', timestamp: at('18:00:00') },
  ]);
  db.getCheckinRecords.mockResolvedValue([]);
  db.listNoKeywordInbox.mockResolvedValue([
    {
      id: 'pending-review-1', type: 'pending_review', reason: 'invalid_date', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-pending-1', rawText: '13月40日补读完成', status: 'pending',
    },
    {
      id: 'nokeyword-1', type: 'no_keyword', reason: 'no_keyword', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-pending-2', rawText: '经文看完啦', status: 'pending',
    },
  ]);
  listAuditLogs.mockResolvedValue([]);

  const res = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(res.status).toBe(200);
  expect(res.body.summary.byClassification).toEqual({ pending_review: 1, pending_no_keyword: 1 });
  expect(res.body.summary.unrecordedReportLike).toBe(2);
  expect(res.body.summary.gate.balanced).toBe(false);
  const pendingReview = res.body.events.find(event => event.classification === 'pending_review');
  expect(pendingReview).toEqual(expect.objectContaining({
    pendingType: 'pending_review', pendingReason: 'invalid_date', applied: false,
  }));
  expect(JSON.stringify(res.body)).not.toMatch(/msg-pending|13月40日|经文看完啦/);
});

test('message-events partially recorded messages with pending inbox block the gate', async () => {
  const at = time => Date.parse(`2026-12-31T${time}+08:00`);
  db.getWhatsAppMessages.mockResolvedValue([
    // 代打卡部分入账：一人已应用、一人未绑定待审
    { id: 'msg-partial-proxy', chatId: WEST, from: { id: '6581111111@s.whatsapp.net', name: 'Proxy Sender' }, message: '张三、李四读经完成', timestamp: at('17:00:00') },
    // 多行部分入账：一行已应用、一行无效日期待审
    { id: 'msg-partial-line', chatId: WEST, from: { id: '6582222222@s.whatsapp.net', name: 'Line User' }, message: '读经完成；13月40日补读完成', timestamp: at('18:00:00') },
    // 锁定记录 + 待审：pending 优先于 recorded_locked
    { id: 'msg-locked-pending', chatId: WEST, from: { id: '6583333333@s.whatsapp.net', name: 'Locked User' }, message: '李四读经完成', timestamp: at('19:00:00') },
  ]);
  db.getCheckinRecords.mockResolvedValue([
    { id: 'rp1', userId: 'w1', userName: 'West User', chatId: WEST, date: '2026-12-31', days: 1, messageId: 'msg-partial-proxy', timestamp: at('17:00:00') },
    { id: 'rp2', userId: null, userName: '李四', chatId: WEST, date: '2026-12-31', days: 1, locked: true, messageId: 'msg-partial-proxy', timestamp: at('17:00:00') },
    { id: 'rp3', userId: 'w1', userName: 'West User', chatId: WEST, date: '2026-12-31', days: 1, messageId: 'msg-partial-line', timestamp: at('18:00:00') },
    { id: 'rp4', userId: null, userName: '李四', chatId: WEST, date: '2026-12-31', days: 1, locked: true, messageId: 'msg-locked-pending', timestamp: at('19:00:00') },
  ]);
  db.listNoKeywordInbox.mockResolvedValue([
    {
      id: 'pending-proxy', type: 'pending_review', reason: 'user_unbound', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-partial-proxy', rawText: '张三、李四读经完成', status: 'pending',
    },
    {
      id: 'pending-line', type: 'pending_review', reason: 'invalid_date', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-partial-line', rawText: '13月40日补读完成', status: 'pending',
    },
    {
      id: 'pending-locked', type: 'pending_review', reason: 'user_unbound', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-locked-pending', rawText: '李四读经完成', status: 'pending',
    },
    // superseded 旧条目不得挡 gate（同 messageId 已有 pending 时取 pending）
    {
      id: 'pending-old', type: 'pending_review', reason: 'invalid_date', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-partial-line', rawText: '旧文本', status: 'superseded',
    },
  ]);
  listAuditLogs.mockResolvedValue([]);

  const res = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(res.status).toBe(200);
  expect(res.body.summary.byClassification).toEqual({ recorded_partial: 2, pending_review: 1 });
  expect(res.body.summary.recorded).toBe(0);
  expect(res.body.summary.unrecordedReportLike).toBe(3);
  expect(res.body.summary.gate.balanced).toBe(false);
  const partials = res.body.events.filter(event => event.classification === 'recorded_partial');
  expect(partials.map(event => event.pendingReason).sort()).toEqual(['invalid_date', 'user_unbound']);
  expect(partials.every(event => event.applied)).toBe(true);
});

test('message-events applied with only superseded/processed inbox classifies recorded', async () => {
  const at = time => Date.parse(`2026-12-31T${time}+08:00`);
  db.getWhatsAppMessages.mockResolvedValue([
    { id: 'msg-superseded-only', chatId: WEST, from: { id: '6581111111@s.whatsapp.net', name: 'West User' }, message: '读经完成', timestamp: at('17:00:00') },
    { id: 'msg-processed-only', chatId: WEST, from: { id: '6582222222@s.whatsapp.net', name: 'West User' }, message: '补读完成', timestamp: at('18:00:00') },
  ]);
  db.getCheckinRecords.mockResolvedValue([
    { id: 'rs1', userId: 'w1', userName: 'West User', chatId: WEST, date: '2026-12-31', days: 1, messageId: 'msg-superseded-only', timestamp: at('17:00:00') },
    { id: 'rs2', userId: 'w1', userName: 'West User', chatId: WEST, date: '2026-12-31', days: 1, messageId: 'msg-processed-only', timestamp: at('18:00:00') },
  ]);
  // N3：inbox 只选 status=pending，已关闭/已裁决条目不得挡 gate
  db.listNoKeywordInbox.mockResolvedValue([
    {
      id: 'inbox-superseded', type: 'pending_review', reason: 'invalid_date', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-superseded-only', rawText: '旧文本', status: 'superseded',
    },
    {
      id: 'inbox-processed', type: 'pending_review', reason: 'user_unbound', groupId: WEST,
      date: '2026-12-31', messageId: 'msg-processed-only', rawText: '旧文本', status: 'processed',
    },
  ]);
  listAuditLogs.mockResolvedValue([]);

  const res = await request(app)
    .get('/api/muse/message-events')
    .query({ groupId: WEST, date: '2026-12-31' })
    .set(auth(westToken));
  expect(res.status).toBe(200);
  expect(res.body.summary.byClassification).toEqual({ recorded: 2 });
  expect(res.body.summary.unrecordedReportLike).toBe(0);
  expect(res.body.events.every(event => event.pendingType === null && event.pendingReason === null)).toBe(true);
});

test('message-events retention window covers seven business days', async () => {
  // 当前业务日 2026-12-31：保留含今日 7 个业务日 => 最老 2026-12-25
  const previousNow = currentNow;
  currentNow = new Date('2026-12-31T12:00:00+08:00');
  try {
  const cases = [
    ['2026-12-31', true],
    ['2026-12-25', true],
    ['2026-12-24', false],
    ['2027-01-01', false],
  ];
  for (const [date, expected] of cases) {
    const res = await request(app)
      .get('/api/muse/message-events')
      .query({ groupId: WEST, date })
      .set(auth(westToken));
    expect(res.status).toBe(200);
    expect(res.body.coverage.withinRetention).toBe(expected);
    expect(res.body.coverage.limitation).toContain('消息流水只留近 7 个业务日');
    expect(res.body.coverage.limitation).toContain('审计留 7 天');
    expect(res.body.coverage.limitation).toContain('UTC 日期文件保留 8 个');
    expect(res.body.coverage.limitation).toContain('未收到服务器的消息不在此列');
    expect(res.body.coverage.limitation).toContain('非文本消息可能未入流水');
  }
  } finally {
    currentNow = previousNow;
  }
});

test('devotional content import enforces capabilities, active book protection, atomic validation, merge/replace, and error sanitization', async () => {
  expect((await request(app).get('/api/muse/capabilities').set(auth(chiefToken))).body.devotionalImportAllowed).toBe(true);
  expect((await request(app).get('/api/muse/capabilities').set(auth(globalToken))).body.devotionalImportAllowed).toBe(true);
  expect((await request(app).get('/api/muse/capabilities').set(auth(westToken))).body.devotionalImportAllowed).toBe(false);
  expect((await request(app).get('/api/muse/capabilities').set(auth(partialGlobalToken))).body.devotionalImportAllowed).toBe(false);

  expect(evaluateMuseRequest({ method: 'PUT', originalUrl: '/api/muse/devotional-books/qcgl/content' }, { role: 'muse', scope: { allowDevotionalWrite: true } }).allowed).toBe(true);
  expect(evaluateMuseRequest({ method: 'PUT', originalUrl: '/api/muse/devotional-books/qcgl/content' }, { role: 'muse', scope: { allowedGroupIds: [WEST], allowDevotionalWrite: true } }).code).toBe('MUSE_DEVOTIONAL_IMPORT_FORBIDDEN');

  for (const deniedToken of [westToken, partialGlobalToken]) {
    const denied = await request(app)
      .put('/api/muse/devotional-books/qcgl/content')
      .set(auth(deniedToken))
      .send({ entries: [{ date: '01-01', body: 'test' }] });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('MUSE_DEVOTIONAL_IMPORT_FORBIDDEN');
  }

  const assistantToken = signAccessToken({ role: 'assistant', name: 'helper' });
  const assistantDenied = await request(app)
    .put('/api/muse/devotional-books/qcgl/content')
    .set('Authorization', `Bearer ${assistantToken}`)
    .send({ entries: [{ date: '01-01', body: 'test' }] });
  expect(assistantDenied.status).toBe(403);
  expect(assistantDenied.body.code).toBe('MUSE_DEVOTIONAL_IMPORT_FORBIDDEN');

  const readOnly = await request(app)
    .post('/api/auth/tokens')
    .set('Authorization', admin())
    .send({ name: 'muse-readonly', role: 'muse', permissions: ['read'], scope: { allowDevotionalWrite: true } });
  expect(readOnly.status).toBe(200);
  const readOnlyRes = await request(app)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(readOnly.body.token))
    .send({ entries: [{ date: '01-01', body: 'test' }] });
  expect(readOnlyRes.status).toBe(403);
  expect(readOnlyRes.body.code).toBe('INSUFFICIENT_SCOPE');

  const notFound = await request(app)
    .put('/api/muse/devotional-books/nonexistent_book/content')
    .set(auth(chiefToken))
    .send({ entries: [{ date: '01-01', body: 'test' }] });
  expect(notFound.status).toBe(404);
  expect(notFound.body.code).toBe('DEVOTIONAL_BOOK_NOT_FOUND');

  const activeProtected = await request(app)
    .put('/api/muse/devotional-books/kuangye/content')
    .set(auth(chiefToken))
    .send({ entries: [{ date: '01-01', body: 'overwrite active' }] });
  expect(activeProtected.status).toBe(409);
  expect(activeProtected.body.code).toBe('ACTIVE_DEVOTIONAL_BOOK_IMPORT_FORBIDDEN');

  for (const [badKey, payload] of [
    ['bad..key', { entries: [{ date: '01-01', body: 'ok' }] }],
    ['qcgl', []],
    ['qcgl', { entries: [] }],
    ['qcgl', { entries: [{ date: '01-01', body: 'ok' }], active: true }],
    ['qcgl', { mode: 'delete', entries: [{ date: '01-01', body: 'ok' }] }],
    ['qcgl', { reason: 'x'.repeat(201), entries: [{ date: '01-01', body: 'ok' }] }],
  ]) {
    const bad = await request(app)
      .put(`/api/muse/devotional-books/${badKey}/content`)
      .set(auth(chiefToken))
      .send(payload);
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_DEVOTIONAL_IMPORT_PAYLOAD');
  }

  const atomicFail = await request(app)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(chiefToken))
    .send({
      mode: 'merge',
      entries: [
        { date: '01-01', body: 'valid first entry' },
        { date: '02-30', body: 'invalid day' },
        { date: '2026-02-29', body: 'non-leap feb 29' },
        { date: '01-01', body: 'duplicate month-day' },
        { date: '01-02', body: '   ' },
        { date: '01-03', body: 'extra field', extra: 1 },
      ],
    });
  expect(atomicFail.status).toBe(400);
  expect(atomicFail.body.code).toBe('INVALID_DEVOTIONAL_IMPORT_PAYLOAD');
  expect(atomicFail.body.failedEntries).toHaveLength(5);
  expect(atomicFail.body.failedEntries.map(item => item.index)).toEqual([1, 2, 3, 4, 5]);
  expect(db.saveDevotionalCalendar).not.toHaveBeenCalled();

  const tooManyFails = await request(app)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(chiefToken))
    .send({
      entries: Array.from({ length: 25 }, (_, i) => ({ date: '99-99', body: `bad-${i}` })),
    });
  expect(tooManyFails.status).toBe(400);
  expect(tooManyFails.body.failedEntries).toHaveLength(20);
  expect(db.saveDevotionalCalendar).not.toHaveBeenCalled();

  const validMerge = await request(app)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(chiefToken))
    .send({
      mode: 'merge',
      reason: 'import sample entries',
      entries: [
        {
          date: '01-01',
          title: '新年吃迦南的出产',
          scripture: '「那一年，他们却吃迦南地的出产。」（书5:12）',
          body: '以色列人不再漂流了，他们已经得了所应许的安息。',
        },
        {
          date: '2026-01-02',
          scripture: '「恒切祷告」（西4:2）',
          body: '「恒切祷告」（西4:2）\n\n这节经文里有一个很大的论到祷告的题目。',
        },
        {
          date: '02-29',
          body: '闰日灵修内容',
        },
      ],
    });
  expect(validMerge.status).toBe(200);
  expect(validMerge.body).toEqual({
    success: true,
    key: 'qcgl',
    name: '清晨甘露',
    mode: 'merge',
    importedCount: 3,
    added: 3,
    updated: 0,
    totalCount: 3,
    coveredDayCount: 2,
    missingDayCount: 363,
    ready: false,
    active: false,
    coverageStart: '2024-02-29',
    coverageEnd: '2026-01-02',
  });
  expect(db.saveDevotionalCalendar).toHaveBeenCalledWith(
    'qcgl',
    [
      expect.objectContaining({
        id: '1-1',
        date: '2026-01-01',
        title: '新年吃迦南的出产',
        verse: '「那一年，他们却吃迦南地的出产。」（书5:12）',
        content: '新年吃迦南的出产\n\n「那一年，他们却吃迦南地的出产。」（书5:12）\n\n以色列人不再漂流了，他们已经得了所应许的安息。',
        source: '清晨甘露',
        author: '司布真',
        honorific: '弟兄',
      }),
      expect.objectContaining({
        id: '1-2',
        date: '2026-01-02',
        verse: '「恒切祷告」（西4:2）',
        content: '「恒切祷告」（西4:2）\n\n这节经文里有一个很大的论到祷告的题目。',
      }),
      expect.objectContaining({
        id: '2-29',
        date: '2024-02-29',
        year: 2024,
        month: 2,
        day: 29,
        content: '闰日灵修内容',
      }),
    ],
    { overwrite: true, defaultYear: 2026 },
  );
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({
    title: 'Muse 导入属灵书籍内容',
    severity: 'info',
  }));

  db.saveDevotionalCalendar.mockRejectedValueOnce(new Error('disk failed at /app/data/qcgl-calendar.json'));
  const unavailableImport = await request(app)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(chiefToken))
    .send({ entries: [{ date: '01-03', body: 'ok' }] });
  expect(unavailableImport.status).toBe(503);
  expect(unavailableImport.body.code).toBe('DEVOTIONAL_IMPORT_UNAVAILABLE');
  expect(JSON.stringify(unavailableImport.body)).not.toMatch(/\/|\\|qcgl-calendar/);
});

test('installMuseDevotionalImportBodyParser gates auth before 2MB parsing, enforces 413, and matches server.js wiring', async () => {
  const wiredApp = express();
  installMuseDevotionalImportBodyParser(wiredApp);
  wiredApp.use(express.json({ encoding: 'utf-8' }));
  wiredApp.use('/api/muse', buildMuseRouter({ db, schedulerRegistry, notify }));
  wiredApp.use((error, _req, res, _next) => res.status(error.statusCode || error.status || 500).json({
    success: false,
    code: error.code || error.type || 'REQUEST_FAILED',
    error: error.message,
  }));

  const fullYearEntries = Array.from({ length: 365 }, (_, offset) => {
    const date = new Date(Date.UTC(2026, 0, offset + 1)).toISOString().slice(0, 10);
    return {
      date: date.slice(5),
      title: `第 ${offset + 1} 篇`,
      scripture: `经文 ${offset + 1}`,
      body: '属灵灵修正文内容。'.repeat(60),
    };
  });
  const largeValid = await request(wiredApp)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(chiefToken))
    .send({ mode: 'replace', entries: fullYearEntries });
  expect(largeValid.status).toBe(200);
  expect(largeValid.body.importedCount).toBe(365);
  expect(largeValid.body.ready).toBe(true);
  expect(largeValid.body.active).toBe(false);

  const oversizedPayload = JSON.stringify({
    mode: 'merge',
    entries: [{ date: '01-01', body: 'x'.repeat(2 * 1024 * 1024 + 512) }],
  });
  const unauthOversized = await request(wiredApp)
    .put('/api/muse/devotional-books/qcgl/content')
    .set('Content-Type', 'application/json')
    .send(oversizedPayload);
  expect(unauthOversized.status).toBe(401);

  const westOversized = await request(wiredApp)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(westToken))
    .set('Content-Type', 'application/json')
    .send(oversizedPayload);
  expect(westOversized.status).toBe(403);
  expect(westOversized.body.code).toBe('MUSE_DEVOTIONAL_IMPORT_FORBIDDEN');

  const chiefOversized = await request(wiredApp)
    .put('/api/muse/devotional-books/qcgl/content')
    .set(auth(chiefToken))
    .set('Content-Type', 'application/json')
    .send(oversizedPayload);
  expect(chiefOversized.status).toBe(413);
  expect(chiefOversized.body.code).toBe('DEVOTIONAL_IMPORT_BODY_TOO_LARGE');

  const ordinaryTooLarge = await request(wiredApp)
    .post('/api/muse/reading-state')
    .set(auth(chiefToken))
    .send({ userId: 'e1', action: 'mark_read', reason: 'x'.repeat(150 * 1024) });
  expect(ordinaryTooLarge.status).toBe(413);

  const serverSource = await fs.readFile(path.join(process.cwd(), 'server.js'), 'utf8');
  const orderedMarkers = [
    'app.use(readinessGate(readinessState));',
    'installContentImportBodyParser(app);',
    'installMuseDevotionalImportBodyParser(app);',
    "app.use(express.json({ encoding: 'utf-8' }));",
    "app.use('/api/muse', buildMuseRouter(",
  ];
  let prev = -1;
  for (const marker of orderedMarkers) {
    const idx = serverSource.indexOf(marker);
    expect(idx).toBeGreaterThan(prev);
    prev = idx;
  }
});

test('devotional content import integrates with real reading-plan-repository for replace, merge, static conflict, and rollback', async () => {
  const repoDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-repo-data-'));
  const repoStaticDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-repo-static-'));
  try {
    await fs.writeFile(path.join(repoStaticDir, 'devotional-books.json'), JSON.stringify({
      kuangye: { name: '旷野的筵席', author: '倪柝声', citationTitle: '旷野的筵席', honorific: '弟兄', file: 'kuangye-calendar.json' },
      qcgl: { name: '清晨甘露', author: '司布真', citationTitle: '清晨甘露', honorific: '弟兄', file: 'qcgl-calendar.json' },
      staticbook: { name: '内置静态书', author: '作者', file: 'staticbook-calendar.json' },
    }, null, 2), 'utf8');
    await fs.writeFile(path.join(repoStaticDir, 'kuangye-calendar.json'), JSON.stringify({
      data: Array.from({ length: 365 }, (_, offset) => {
        const d = new Date(Date.UTC(2026, 0, offset + 1)).toISOString().slice(0, 10);
        return { id: `${Number(d.slice(5, 7))}-${Number(d.slice(8, 10))}`, date: d, content: `旷野 ${d}` };
      }),
      total_count: 365,
    }), 'utf8');
    await fs.writeFile(path.join(repoStaticDir, 'staticbook-calendar.json'), JSON.stringify({
      data: [
        { id: '1-1', date: '2026-01-01', content: 'static day 1' },
        { id: '1-2', date: '2026-01-02', content: 'static day 2' },
      ],
      total_count: 2,
    }), 'utf8');
    await fs.copyFile(path.join(dir, 'muse-api-tokens.json'), path.join(repoDataDir, 'muse-api-tokens.json'));
    await fs.copyFile(path.join(dir, 'muse-scoped-tokens.json'), path.join(repoDataDir, 'muse-scoped-tokens.json'));

    const script = `
      import assert from 'node:assert/strict';
      import express from 'express';
      import request from 'supertest';
      import * as repo from './backend/repositories/reading-plan-repository.js';
      import { buildMuseRouter, installMuseDevotionalImportBodyParser } from './backend/routes/muse.js';

      const chiefToken = process.env.TEST_CHIEF_TOKEN;
      const authHeader = { Authorization: 'Bearer ' + chiefToken };
      const noop = async () => {};
      const schedulerRegistry = { getTask: () => null };

      const app = express();
      installMuseDevotionalImportBodyParser(app);
      app.use(express.json({ encoding: 'utf-8' }));
      app.use('/api/muse', buildMuseRouter({ db: repo, schedulerRegistry, notify: noop }));
      app.use((error, _req, res, _next) => res.status(error.statusCode || error.status || 500).json({ error: error.message, code: error.code }));

      const activeBlocked = await request(app)
        .put('/api/muse/devotional-books/kuangye/content')
        .set(authHeader)
        .send({ entries: [{ date: '01-01', body: 'must fail' }] });
      assert.equal(activeBlocked.status, 409);
      assert.equal(activeBlocked.body.code, 'ACTIVE_DEVOTIONAL_BOOK_IMPORT_FORBIDDEN');

      const fullYear = Array.from({ length: 365 }, (_, offset) => {
        const d = new Date(Date.UTC(2026, 0, offset + 1)).toISOString().slice(0, 10);
        return { date: d.slice(5), title: '标题 ' + (offset + 1), scripture: '经文 ' + (offset + 1), body: '正文 ' + (offset + 1) };
      });
      const firstReplace = await request(app)
        .put('/api/muse/devotional-books/qcgl/content')
        .set(authHeader)
        .send({ mode: 'replace', entries: fullYear });
      assert.equal(firstReplace.status, 200);
      assert.equal(firstReplace.body.success, true);
      assert.equal(firstReplace.body.key, 'qcgl');
      assert.equal(firstReplace.body.mode, 'replace');
      assert.equal(firstReplace.body.importedCount, 365);
      assert.equal(firstReplace.body.totalCount, 365);
      assert.equal(firstReplace.body.coveredDayCount, 365);
      assert.equal(firstReplace.body.missingDayCount, 0);
      assert.equal(firstReplace.body.ready, true);
      assert.equal(firstReplace.body.active, false);

      const mergeFeb29 = await request(app)
        .put('/api/muse/devotional-books/qcgl/content')
        .set(authHeader)
        .send({ mode: 'merge', entries: [{ date: '02-29', body: '补齐闰日' }] });
      assert.equal(mergeFeb29.status, 200);
      assert.equal(mergeFeb29.body.totalCount, 366);
      assert.equal(mergeFeb29.body.added, 1);

      const shrinkReplace = await request(app)
        .put('/api/muse/devotional-books/qcgl/content')
        .set(authHeader)
        .send({ mode: 'replace', entries: [{ date: '01-01', body: '只保留元旦' }, { date: '01-02', body: '只保留初二' }] });
      assert.equal(shrinkReplace.status, 200);
      assert.equal(shrinkReplace.body.added, 2);
      assert.equal(shrinkReplace.body.updated, 0);
      assert.equal(shrinkReplace.body.totalCount, 2);
      assert.equal(shrinkReplace.body.coveredDayCount, 2);
      assert.equal(shrinkReplace.body.missingDayCount, 363);
      assert.equal(shrinkReplace.body.ready, false);
      assert.equal(shrinkReplace.body.active, false);
      assert.equal(await repo.getDevotionalCalendarByBook('2026-01-03', 'qcgl'), null);
      assert.equal(await repo.getActiveDevotionalBookKey(), 'kuangye');

      const staticConflict = await request(app)
        .put('/api/muse/devotional-books/staticbook/content')
        .set(authHeader)
        .send({ mode: 'replace', entries: [{ date: '01-01', body: 'missing 01-02' }] });
      assert.equal(staticConflict.status, 409);
      assert.equal(staticConflict.body.code, 'DEVOTIONAL_STATIC_SOURCE_CONFLICT');

      const failingDb = {
        ...repo,
        saveDevotionalCalendar: async () => { throw new Error('simulated save failure'); },
      };
      const rollbackApp = express();
      rollbackApp.use(express.json());
      rollbackApp.use('/api/muse', buildMuseRouter({ db: failingDb, schedulerRegistry, notify: noop }));
      const rollbackRes = await request(rollbackApp)
        .put('/api/muse/devotional-books/qcgl/content')
        .set(authHeader)
        .send({ mode: 'replace', entries: [{ date: '03-01', body: 'trigger rollback' }] });
      assert.equal(rollbackRes.status, 503);
      assert.equal((await repo.getDevotionalBook('qcgl')).contentCount, 2);
      assert.equal((await repo.getDevotionalCalendarByBook('2026-01-01', 'qcgl'))?.content, '只保留元旦');
    `;

    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATA_DIR: repoDataDir,
        STATIC_DATA_DIR: repoStaticDir,
        DEVOTIONAL_BOOK: 'kuangye',
        MUSE_ROLE_ENABLED: 'true',
        TEST_CHIEF_TOKEN: chiefToken,
      },
      stdio: 'pipe',
    });
  } finally {
    await fs.rm(repoDataDir, { recursive: true, force: true });
    await fs.rm(repoStaticDir, { recursive: true, force: true });
  }
});
