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
let dir, app, westToken, globalToken, db, notify, schedulerRegistry, triggerDailyJob, currentNow, processStartedAt;
const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-scope-'));
  process.env.DATA_DIR = dir; process.env.MUSE_ROLE_ENABLED = 'true'; process.env.MUSE_STATS_SEND_MODE = 'gated';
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
  app = express(); app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.get('/api/users', requireKnownAuth, (_req, res) => res.json([{ id: 'sensitive' }]));
  app.delete('/api/users/:id', requireAdminAuth, (_req, res) => res.json({ success: true }));
  app.get('/api/statistics', requireKnownAuth, (_req, res) => res.json({}));
  app.get('/api/group-tabs', requireKnownAuth, (_req, res) => res.json({}));
  app.get('/api/statistics-preview', requireKnownAuth, (_req, res) => res.json({}));
  app.put('/api/scheduled-messages', requireKnownAuth, (_req, res) => res.json({}));
  app.put('/api/admin/devotional-books/active', requireKnownAuth, (_req, res) => res.json({}));
  app.use('/api/muse', buildMuseRouter({
    db, schedulerRegistry, notify, getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
    getDiagnostics: async () => ({ dayHealth: { totalRecords: 1, consistencyIssues: [{ code: 'BAD', userId: 'e1', phone: 'secret' }, { code: 'WARN', userId: 'w1', senderId: 'secret' }] } }),
    triggerDailyJob, nowProvider: () => currentNow, processStartedAt: () => processStartedAt,
  }));
  app.use('/api/admin/muse-onboarding-requests', buildMuseOnboardingAdminRouter({ db }));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message, code: error.code }));
  const west = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({ name: 'west', role: 'muse', permissions: ['read', 'write'], scope: { allowedGroupIds: [WEST], allowDiagnostics: true, allowReadingStateWrite: true, allowOnboardingProposal: true } });
  expect(west.status).toBe(200); westToken = west.body.token;
  const global = await request(app).post('/api/auth/tokens').set('Authorization', admin()).send({ name: 'global', role: 'muse', permissions: ['read', 'write'] });
  expect(global.status).toBe(200); globalToken = global.body.token;
});
afterEach(async () => { delete process.env.DATA_DIR; delete process.env.MUSE_ROLE_ENABLED; delete process.env.MUSE_STATS_SEND_MODE; await fs.rm(dir, { recursive: true, force: true }); });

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
