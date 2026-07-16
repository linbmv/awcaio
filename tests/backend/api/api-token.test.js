import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const originalDataDir = process.env.DATA_DIR;
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-api-token-test-'));
const tokensFile = path.join(tempDir, 'api-tokens.json');
process.env.DATA_DIR = tempDir;

// Jest SyntheticModule 对跨 VM Symbol 的身份不稳定；字符串哨兵只存在于该 mock，
// 生产 data-store 的真实 Symbol 身份另由 data-store-update.test.js 覆盖。
const JSON_NO_CHANGE = '__AWCAIO_TEST_JSON_NO_CHANGE__';
let writeQueue = Promise.resolve();
let writeOperations = [];
const dataStoreModulePath = new URL('../../../backend/data-store.js', import.meta.url).pathname;

async function readStore(defaultValue, strict = false) {
  try {
    return JSON.parse(await fs.readFile(tokensFile, 'utf8'));
  } catch (error) {
    if (!strict && error?.code === 'ENOENT') return defaultValue;
    throw error;
  }
}

async function persistStore(data, { mode = null, operation = 'writeJSON' } = {}) {
  await fs.mkdir(tempDir, { recursive: true });
  const tempFile = path.join(
    tempDir,
    `.api-tokens.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  await fs.writeFile(tempFile, JSON.stringify(data, null, 2), {
    encoding: 'utf8',
    ...(mode == null ? {} : { mode }),
  });
  if (mode != null) await fs.chmod(tempFile, mode);
  await fs.rename(tempFile, tokensFile);
  writeOperations.push({ operation, mode });
}

function enqueueWrite(task) {
  const next = writeQueue.catch(() => {}).then(task);
  writeQueue = next;
  return next;
}

jest.unstable_mockModule(dataStoreModulePath, () => ({
  JSON_NO_CHANGE,
  clearCache: jest.fn(),
  readJSON: jest.fn(async (_file, options = {}) => readStore(options.defaultValue ?? null)),
  readJSONStrict: jest.fn(async () => readStore(undefined, true)),
  readJSONIfMissing: jest.fn(async (_file, defaultValue) => readStore(defaultValue)),
  writeJSON: jest.fn(async (_file, data, options = {}) => enqueueWrite(
    () => persistStore(data, { mode: options.mode, operation: 'writeJSON' }),
  )),
  updateJSON: jest.fn(async (_file, mutator, options = {}) => enqueueWrite(async () => {
    const current = await readStore(options.defaultValue ?? null);
    const next = await mutator(structuredClone(current));
    if (next === JSON_NO_CHANGE) return current;
    await persistStore(next, { mode: options.mode, operation: 'updateJSON' });
    return next;
  })),
}));

const apiTokenModuleUrl = new URL('../../../backend/routes/api-token.js', import.meta.url);
apiTokenModuleUrl.searchParams.set('api-token-security', `${Date.now()}-${Math.random()}`);
const apiTokenModule = await import(apiTokenModuleUrl.href);

const {
  deleteApiToken,
  generateApiToken,
  initializeApiTokenStore,
  listApiTokens,
  verifyApiToken,
} = apiTokenModule;

function makeResponse() {
  const res = {
    body: undefined,
    headers: {},
    statusCode: 200,
  };
  res.status = jest.fn((statusCode) => {
    res.statusCode = statusCode;
    return res;
  });
  res.json = jest.fn((body) => {
    res.body = body;
    return res;
  });
  res.setHeader = jest.fn((name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  });
  res.set = jest.fn((name, value) => {
    if (typeof name === 'object') {
      for (const [headerName, headerValue] of Object.entries(name)) {
        res.headers[headerName.toLowerCase()] = headerValue;
      }
    } else {
      res.headers[String(name).toLowerCase()] = value;
    }
    return res;
  });
  return res;
}

async function createToken(overrides = {}) {
  const req = {
    body: {
      name: `automation-${Math.random().toString(16).slice(2)}`,
      permissions: ['read', 'write'],
      role: 'assistant',
      ...overrides,
    },
  };
  const res = makeResponse();
  await generateApiToken(req, res);
  expect(res.statusCode).toBeLessThan(400);
  expect(res.body).toEqual(expect.objectContaining({
    success: true,
    id: expect.any(String),
    token: expect.stringMatching(/^awc_[0-9a-f]{64}$/u),
  }));
  return { ...res.body, response: res };
}

beforeEach(async () => {
  jest.useRealTimers();
  writeQueue = Promise.resolve();
  writeOperations = [];
  await fs.rm(tokensFile, { force: true });
});

afterEach(() => {
  jest.useRealTimers();
});

afterAll(async () => {
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe('A3 API Token secure persistence', () => {
  test('returns plaintext once but persists only a hash in a 0600 file', async () => {
    const created = await createToken({ name: 'ci-reader', permissions: ['read'] });
    const raw = await fs.readFile(tokensFile, 'utf8');
    const stored = JSON.parse(raw);
    const record = stored.tokens.find(item => item.id === created.id);
    const expectedPreview = `awc_…${created.token.slice(-8)}`;
    const ttlMs = new Date(record.expiresAt).getTime() - new Date(record.createdAt).getTime();

    expect(stored.version).toBe(2);
    expect(raw).not.toContain(created.token);
    expect(record).toEqual(expect.objectContaining({
      id: created.id,
      name: 'ci-reader',
      tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/u),
      tokenPreview: expectedPreview,
      role: 'assistant',
      permissions: ['read'],
      expiresAt: expect.any(String),
      createdAt: expect.any(String),
      lastUsed: null,
    }));
    expect(record).not.toHaveProperty('token');
    expect(ttlMs).toBeGreaterThanOrEqual(90 * 24 * 60 * 60 * 1000 - 1_000);
    expect(ttlMs).toBeLessThanOrEqual(90 * 24 * 60 * 60 * 1000 + 1_000);
    expect((await fs.stat(tokensFile)).mode & 0o777).toBe(0o600);
    expect(writeOperations.at(-1)).toEqual(expect.objectContaining({ mode: 0o600 }));
    expect(created.response.headers['cache-control']).toBe('no-store');
    expect(created.response.headers.pragma).toBe('no-cache');
  });

  test('list response exposes neither plaintext nor tokenHash', async () => {
    const created = await createToken({ name: 'list-safe' });
    const res = makeResponse();

    await listApiTokens({}, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.tokens).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toContain(created.token);
    expect(res.body.tokens[0]).not.toHaveProperty('token');
    expect(res.body.tokens[0]).not.toHaveProperty('tokenHash');
    expect(res.body.tokens[0]).toEqual(expect.objectContaining({
      id: created.id,
      name: 'list-safe',
      role: 'assistant',
      permissions: ['read', 'write'],
      tokenPreview: `awc_…${created.token.slice(-8)}`,
    }));
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers.pragma).toBe('no-cache');
  });

  test('startup migration removes and revokes legacy plaintext tokens by default', async () => {
    expect(typeof initializeApiTokenStore).toBe('function');
    const legacyToken = `awc_${'1'.repeat(64)}`;
    await persistStore({
      tokens: [{
        id: 'legacy-token-id',
        name: 'legacy automation',
        token: legacyToken,
        permissions: ['read', 'write'],
        role: 'admin',
        expiresAt: '2099-01-01T00:00:00.000Z',
        createdAt: '2025-01-01T00:00:00.000Z',
        lastUsed: null,
      }],
    }, { mode: 0o600 });

    await initializeApiTokenStore();

    const raw = await fs.readFile(tokensFile, 'utf8');
    const migrated = JSON.parse(raw);
    const legacy = migrated.tokens.find(item => item.id === 'legacy-token-id');
    expect(migrated.version).toBe(2);
    expect(raw).not.toContain(legacyToken);
    expect(legacy).toEqual(expect.objectContaining({
      id: 'legacy-token-id',
      tokenPreview: 'legacy token (revoked)',
      revokedAt: expect.any(String),
      revokedReason: 'legacy_plaintext_token_revoked',
    }));
    expect(legacy).not.toHaveProperty('token');
    await expect(verifyApiToken(legacyToken)).resolves.toBeNull();
  });

  test('corrupt JSON is not treated as an empty store or overwritten during creation', async () => {
    const corrupt = '{"version":2,"tokens":[';
    await fs.writeFile(tokensFile, corrupt, { encoding: 'utf8', mode: 0o600 });
    const res = makeResponse();
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await generateApiToken({
        body: { name: 'must-not-overwrite', role: 'assistant', permissions: ['read'] },
      }, res);
    } finally {
      errorSpy.mockRestore();
    }

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual(expect.objectContaining({ error: expect.any(String) }));
    await expect(fs.readFile(tokensFile, 'utf8')).resolves.toBe(corrupt);
  });

  test('startup initialization fails closed on corrupt JSON and preserves the evidence', async () => {
    expect(typeof initializeApiTokenStore).toBe('function');
    const corrupt = '{"tokens":not-json}';
    await fs.writeFile(tokensFile, corrupt, { encoding: 'utf8', mode: 0o600 });

    await expect(initializeApiTokenStore()).rejects.toBeInstanceOf(Error);
    await expect(fs.readFile(tokensFile, 'utf8')).resolves.toBe(corrupt);
  });

  test('concurrent creation preserves every token without duplicate ids', async () => {
    const count = 20;
    const created = await Promise.all(Array.from({ length: count }, (_, index) =>
      createToken({ name: `concurrent-${index}`, permissions: ['read'] })));

    const raw = await fs.readFile(tokensFile, 'utf8');
    const stored = JSON.parse(raw);
    expect(stored.tokens).toHaveLength(count);
    expect(new Set(stored.tokens.map(item => item.id))).toHaveProperty('size', count);
    expect(new Set(stored.tokens.map(item => item.name))).toEqual(
      new Set(Array.from({ length: count }, (_, index) => `concurrent-${index}`)),
    );
    for (const item of created) expect(raw).not.toContain(item.token);
  });

  test('rejects malformed and unknown tokens, expired tokens, and revoked tokens', async () => {
    await expect(verifyApiToken(null)).resolves.toBeNull();
    await expect(verifyApiToken('')).resolves.toBeNull();
    await expect(verifyApiToken('awc_short')).resolves.toBeNull();
    await expect(verifyApiToken(`awc_${'g'.repeat(64)}`)).resolves.toBeNull();
    await expect(verifyApiToken(`awc_${'f'.repeat(64)}`)).resolves.toBeNull();

    const expired = await createToken({ name: 'expired' });
    const store = JSON.parse(await fs.readFile(tokensFile, 'utf8'));
    store.tokens.find(item => item.id === expired.id).expiresAt = '2020-01-01T00:00:00.000Z';
    await persistStore(store, { mode: 0o600 });
    await expect(verifyApiToken(expired.token)).resolves.toBeNull();

    const revoked = await createToken({ name: 'revoked' });
    const deleteRes = makeResponse();
    await deleteApiToken({ params: { id: revoked.id } }, deleteRes);
    expect(deleteRes.statusCode).toBeLessThan(400);
    expect(deleteRes.body).toEqual(expect.objectContaining({ success: true }));
    await expect(verifyApiToken(revoked.token)).resolves.toBeNull();
  });

  test('deleting an unknown token id returns 404 without rewriting the store', async () => {
    await createToken({ name: 'keep-me' });
    const writesBeforeDelete = writeOperations.length;
    const rawBeforeDelete = await fs.readFile(tokensFile, 'utf8');
    const res = makeResponse();

    await deleteApiToken({ params: { id: 'missing-token-id' } }, res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Token 不存在' });
    expect(writeOperations).toHaveLength(writesBeforeDelete);
    await expect(fs.readFile(tokensFile, 'utf8')).resolves.toBe(rawBeforeDelete);
  });

  test('validates name, role, and permissions before writing', async () => {
    const invalidRequests = [
      { name: '   ', role: 'assistant', permissions: ['read'] },
      { name: 'bad-role', role: 'owner', permissions: ['read'] },
      { name: 'bad-scope', role: 'assistant', permissions: ['admin'] },
      { name: 'bad-shape', role: 'assistant', permissions: 'read' },
      { name: 'empty-scope', role: 'assistant', permissions: [] },
    ];

    for (const body of invalidRequests) {
      const res = makeResponse();
      await generateApiToken({ body }, res);
      expect(res.statusCode).toBe(400);
    }
    await expect(fs.access(tokensFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('throttles lastUsed persistence while still refreshing it after the interval', async () => {
    jest.useFakeTimers({ now: new Date('2026-07-15T00:00:00.000Z') });
    const created = await createToken({ name: 'last-used', permissions: ['read'] });

    await expect(verifyApiToken(created.token)).resolves.toEqual(expect.objectContaining({
      id: created.id,
      role: 'assistant',
      permissions: ['read'],
    }));
    let store = JSON.parse(await fs.readFile(tokensFile, 'utf8'));
    const firstLastUsed = store.tokens.find(item => item.id === created.id).lastUsed;
    const writesAfterFirstUse = writeOperations.length;
    expect(firstLastUsed).toBe('2026-07-15T00:00:00.000Z');

    jest.setSystemTime(new Date('2026-07-15T00:01:00.000Z'));
    await expect(verifyApiToken(created.token)).resolves.toEqual(expect.objectContaining({ id: created.id }));
    store = JSON.parse(await fs.readFile(tokensFile, 'utf8'));
    expect(store.tokens.find(item => item.id === created.id).lastUsed).toBe(firstLastUsed);
    expect(writeOperations).toHaveLength(writesAfterFirstUse);

    jest.setSystemTime(new Date('2026-07-15T00:05:01.000Z'));
    await expect(verifyApiToken(created.token)).resolves.toEqual(expect.objectContaining({ id: created.id }));
    store = JSON.parse(await fs.readFile(tokensFile, 'utf8'));
    expect(store.tokens.find(item => item.id === created.id).lastUsed)
      .toBe('2026-07-15T00:05:01.000Z');
    expect(writeOperations).toHaveLength(writesAfterFirstUse + 1);
  });
});
