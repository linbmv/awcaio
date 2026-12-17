import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { evaluateMuseRequest, getMuseStatsSendMode } from '../../../backend/middleware/muse-policy.js';
import { requireAdminAuth } from '../../../backend/middleware/auth.js';
import { generateApiToken, deleteApiToken, verifyApiToken, listApiTokens } from '../../../backend/routes/api-token.js';
import { buildMuseRouter, evaluateMuseStatisticsReadiness } from '../../../backend/routes/muse.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const GROUP = '120000000000000000@g.us';
let directory;
let app;
let token;
let originalEnv;
let db;

function policy(method, url, body = {}, query) { return evaluateMuseRequest({ method, originalUrl: url, body, query }); }

beforeEach(async () => {
  originalEnv = { ...process.env };
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-muse-test-'));
  process.env.DATA_DIR = directory;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'off';
  db = {
    getUsers: jest.fn(async () => [
      { id: 'u1', name: '成员一', primaryGroupId: GROUP, isRead: false, unreadDays: 2, frozen: false, maxUnreadDays: 7, whatsapp_phone: 'secret', whatsapp_contact_id: 'secret', whatsapp_lid: 'secret', checkinProxyContactId: 'secret' },
      { id: 'u2', name: '成员二', primaryGroupId: 'other@g.us', isRead: true, unreadDays: 0, frozen: true, maxUnreadDays: 7, whatsapp_phone: 'secret2' },
    ]),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5 })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [GROUP] })),
    listNoKeywordInbox: jest.fn(async () => []),
  };
  app = express();
  app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.delete('/api/auth/tokens/:id', requireAdminAuth, deleteApiToken);
  app.use('/api/muse', buildMuseRouter({ db, schedulerRegistry: { getTask: () => null } }));
  const issued = await request(app).post('/api/auth/tokens').set('Authorization', `Bearer ${signAccessToken({ role: 'admin' })}`)
    .send({ name: 'muse-test', role: 'muse', permissions: ['read', 'write'] });
  expect(issued.status).toBe(200);
  token = issued.body.token;
});

afterEach(async () => { process.env = originalEnv; await fs.rm(directory, { recursive: true, force: true }); });

 describe('Muse minimum policy', () => {
  test('disabled by default and sensitive paths are blocked', () => {
    delete process.env.MUSE_ROLE_ENABLED;
    expect(policy('GET', '/api/statistics').allowed).toBe(false);
    process.env.MUSE_ROLE_ENABLED = 'true';
    for (const pathName of ['/api/users', '/api/users/u1', '/api/contacts', '/api/contacts/u1/profile', '/api/contacts/u1/relationships', '/api/reading-state/timeline/u1', '/api/whatsapp/auto-checkin/no-keyword-inbox']) expect(policy('GET', pathName).allowed).toBe(false);
    for (const [method, pathName] of [['POST', '/api/contacts'], ['PUT', '/api/contacts/u1'], ['POST', '/api/contacts/u1/link-user'], ['POST', '/api/contacts/u1/relationships'], ['PUT', '/api/users/u1'], ['POST', '/api/reading-state/commands'], ['POST', '/api/reading-state/commands/batch']]) expect(policy(method, pathName).allowed).toBe(false);
  });
  test('allows only approved reads and limited management writes', () => {
    expect(policy('GET', '/api/muse/users').allowed).toBe(true);
    expect(policy('GET', '/api/daily-plan').allowed).toBe(true);
    expect(policy('PUT', '/api/admin/devotional-books/active', { bookKey: 'kuangye' }).allowed).toBe(true);
    expect(policy('PUT', '/api/admin/devotional-books/active', { bookKey: '', extra: 1 }).allowed).toBe(false);
    expect(policy('PUT', '/api/admin/devotional-footnote', { enabled: true, template: '来源' }).allowed).toBe(true);
    expect(policy('PUT', '/api/admin/devotional-footnote', { template: 'x'.repeat(501) }).allowed).toBe(false);
  });
  test('closes schedule variables schema and protects built-in messages', () => {
    expect(policy('PUT', '/api/scheduled-messages?id=daily-reading-plan', { enabled: true }).allowed).toBe(false);
    expect(policy('PUT', '/api/scheduled-messages?id=meeting-1', { template: '文案', enabled: true, variables: { meetingDay: '一' } }).allowed).toBe(true);
    expect(policy('PUT', '/api/scheduled-messages?id=meeting-1', { variables: { includeDailyPlan: true } }).allowed).toBe(false);
    expect(policy('PUT', '/api/scheduled-messages?id=meeting-1', { enabled: 'true' }).allowed).toBe(false);
  });
});

describe('Muse readiness snapshot timing', () => {
  test('accepts a snapshot created during the preview call but rejects excessive future skew', async () => {
    const groupId = GROUP;
    const now = new Date('2026-12-16T01:00:00.000Z');
    const base = {
      db: {
        getConfig: async () => ({ resetHour: 4, resetMinute: 5 }),
        getAutoCheckinConfig: async () => ({ monitoredGroups: [groupId] }),
        listNoKeywordInbox: async () => [],
      },
      schedulerRegistry: { getTask: () => ({ lastSuccessAt: now.toISOString() }) },
      getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
      getDiagnostics: async () => ({ dayHealth: { consistencyIssues: [] } }),
      groupId,
      now,
    };
    const preview = syncedAt => ({
      text: '统计预览',
      snapshot: { groupId, memberCount: 10, syncedAt },
      mentionableUsers: [{ mentionJid: '12345@s.whatsapp.net' }],
    });
    const liveSync = await evaluateMuseStatisticsReadiness({
      ...base,
      fetchPreview: async () => preview(new Date(now.getTime() + 1000).toISOString()),
    });
    expect(liveSync.ready).toBe(true);
    expect(liveSync.checks.find(check => check.name === 'preview_non_empty').pass).toBe(true);
    const excessiveSkew = await evaluateMuseStatisticsReadiness({
      ...base,
      fetchPreview: async () => preview(new Date(now.getTime() + 60001).toISOString()),
    });
    expect(excessiveSkew.ready).toBe(false);
    expect(excessiveSkew.checks.find(check => check.name === 'preview_non_empty').pass).toBe(false);
  });
});

describe('Muse readiness persisted reset evidence', () => {
  test('accepts current persisted reset after restart but rejects stale or missing evidence', async () => {
    const groupId = GROUP;
    const now = new Date('2026-12-16T11:00:00.000Z');
    const preview = {
      text: '统计预览',
      snapshot: { groupId, memberCount: 10, syncedAt: now.toISOString() },
      mentionableUsers: [{ mentionJid: '12345@s.whatsapp.net' }],
    };
    const build = lastReset => evaluateMuseStatisticsReadiness({
      db: {
        getConfig: async () => ({ resetHour: 4, resetMinute: 5, lastReset }),
        getAutoCheckinConfig: async () => ({ monitoredGroups: [groupId] }),
        listNoKeywordInbox: async () => [],
      },
      schedulerRegistry: { getTask: () => null },
      getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
      getDiagnostics: async () => ({ dayHealth: { consistencyIssues: [] } }),
      fetchPreview: async () => preview,
      groupId,
      now,
    });
    const current = await build('2026-12-16');
    const currentCheck = current.checks.find(check => check.name === 'daily_reset_done');
    expect(currentCheck.pass).toBe(true);
    expect(currentCheck.detail).toContain('持久化重置日志');
    expect(current.ready).toBe(true);
    const stale = await build('2026-12-15');
    const staleCheck = stale.checks.find(check => check.name === 'daily_reset_done');
    expect(staleCheck.pass).toBe(false);
    expect(staleCheck.detail).toContain('2026-12-15');
    expect(stale.ready).toBe(false);
    const missing = await build(null);
    expect(missing.checks.find(check => check.name === 'daily_reset_done').pass).toBe(false);
  });
});

describe('Muse sanitized users endpoint', () => {
  test('returns only group-filtered non-sensitive projection', async () => {
    const response = await request(app).get('/api/muse/users?groupId=' + encodeURIComponent(GROUP)).set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.total).toBe(1);
    expect(response.body.users[0]).toEqual({ id: 'u1', name: '成员一', primaryGroupId: GROUP, isRead: false, unreadDays: 2, frozen: false, maxUnreadDays: 7 });
    expect(JSON.stringify(response.body)).not.toMatch(/whatsapp_phone|whatsapp_contact_id|whatsapp_lid|checkinProxyContactId/);
  });
  test('capabilities declare writes disabled and statistics send remains off', async () => {
    const capabilities = await request(app).get('/api/muse/capabilities').set('Authorization', `Bearer ${token}`);
    expect(capabilities.body.contactWriteAllowed).toBe(false);
    expect(capabilities.body.readingStateWriteAllowed).toBe(false);
    expect((await request(app).post('/api/muse/statistics/send').set('Authorization', `Bearer ${token}`).send({})).status).toBe(403);
    expect(getMuseStatsSendMode()).toBe('off');
  });
});

describe('isolated Muse token store', () => {
  test('muse token is isolated from api-tokens.json and remains manageable', async () => {
    const assistant = await request(app).post('/api/auth/tokens').set('Authorization', `Bearer ${signAccessToken({ role: 'admin' })}`)
      .send({ name: 'assistant-test', role: 'assistant', permissions: ['read'] });
    expect(assistant.status).toBe(200);
    const main = JSON.parse(await fs.readFile(path.join(directory, 'api-tokens.json'), 'utf8'));
    const muse = JSON.parse(await fs.readFile(path.join(directory, 'muse-api-tokens.json'), 'utf8'));
    expect(main.tokens.some(item => item.role === 'assistant')).toBe(true);
    expect(main.tokens.some(item => item.role === 'muse')).toBe(false);
    expect(muse.tokens.some(item => item.role === 'muse')).toBe(true);
    expect(await verifyApiToken(token)).toEqual(expect.objectContaining({ role: 'muse' }));
    let listed;
    await listApiTokens({}, { set: () => {}, setHeader: () => {}, json: value => { listed = value; }, status: () => ({ json: value => { listed = value; } }) });
    expect(listed.tokens.map(item => item.role)).toEqual(expect.arrayContaining(['assistant', 'muse']));
    const museRecord = muse.tokens.find(item => item.role === 'muse');
    const deleted = await request(app).delete('/api/auth/tokens/' + museRecord.id).set('Authorization', `Bearer ${signAccessToken({ role: 'admin' })}`);
    expect(deleted.status).toBe(200);
    expect(await verifyApiToken(token)).toBeNull();
  });
});
