import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const API_TOKENS = Object.freeze({
  read: `awc_${'1'.repeat(64)}`,
  write: `awc_${'2'.repeat(64)}`,
  both: `awc_${'3'.repeat(64)}`,
  assistantBoth: `awc_${'4'.repeat(64)}`,
  missingPermissions: `awc_${'5'.repeat(64)}`,
  malformedPermissions: `awc_${'6'.repeat(64)}`,
});

const tokenPayloads = new Map([
  [API_TOKENS.read, {
    id: 'read-token', name: 'read only', role: 'admin', permissions: ['read'],
  }],
  [API_TOKENS.write, {
    id: 'write-token', name: 'write only', role: 'admin', permissions: ['write'],
  }],
  [API_TOKENS.both, {
    id: 'both-token', name: 'read write', role: 'admin', permissions: ['read', 'write'],
  }],
  [API_TOKENS.assistantBoth, {
    id: 'assistant-token', name: 'assistant', role: 'assistant', permissions: ['read', 'write'],
  }],
  [API_TOKENS.missingPermissions, {
    id: 'missing-scope-token', name: 'missing scope', role: 'admin',
  }],
  [API_TOKENS.malformedPermissions, {
    id: 'malformed-scope-token', name: 'malformed scope', role: 'admin', permissions: ['read', 'owner'],
  }],
]);

const verifyApiTokenMock = jest.fn(async token => tokenPayloads.get(token) || null);
const apiTokenModulePath = new URL('../../../backend/routes/api-token.js', import.meta.url).pathname;

jest.unstable_mockModule(apiTokenModulePath, () => ({
  verifyApiToken: verifyApiTokenMock,
}));

const authModuleUrl = new URL('../../../backend/middleware/auth.js', import.meta.url);
authModuleUrl.searchParams.set('api-token-scope', `${Date.now()}-${Math.random()}`);
const {
  requireAdminAuth,
  requireAssistantAuth,
} = await import(authModuleUrl.href);
const { signTokens } = await import(new URL('../../../backend/auth/jwt.js', import.meta.url).href);

function bearer(token) {
  return { authorization: `Bearer ${token}` };
}

async function runGuard(guard, token, method = 'GET') {
  const req = { headers: bearer(token), method };
  const res = {};
  const next = jest.fn();
  await guard(req, res, next);
  expect(next).toHaveBeenCalledTimes(1);
  return {
    error: next.mock.calls[0][0],
    req,
  };
}

function expectInsufficientScope(error) {
  expect(error).toEqual(expect.objectContaining({
    statusCode: 403,
    code: 'INSUFFICIENT_SCOPE',
  }));
}

beforeEach(() => {
  verifyApiTokenMock.mockClear();
});

describe('A3 API Token scope enforcement', () => {
  test.each(['GET', 'HEAD'])('read permission allows %s requests', async (method) => {
    const { error, req } = await runGuard(requireAdminAuth, API_TOKENS.read, method);

    expect(error).toBeUndefined();
    expect(req.admin).toEqual(expect.objectContaining({
      authenticated: true,
      id: 'read-token',
      method: 'api-token',
      permissions: ['read'],
      role: 'admin',
    }));
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('read-only token rejects %s requests', async (method) => {
    const { error, req } = await runGuard(requireAdminAuth, API_TOKENS.read, method);

    expectInsufficientScope(error);
    expect(req.admin).toBeUndefined();
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('write permission allows %s requests', async (method) => {
    const { error, req } = await runGuard(requireAdminAuth, API_TOKENS.write, method);

    expect(error).toBeUndefined();
    expect(req.admin).toEqual(expect.objectContaining({
      id: 'write-token',
      method: 'api-token',
      permissions: ['write'],
    }));
  });

  test.each(['GET', 'HEAD'])('write-only token rejects %s requests', async (method) => {
    const { error, req } = await runGuard(requireAdminAuth, API_TOKENS.write, method);

    expectInsufficientScope(error);
    expect(req.admin).toBeUndefined();
  });

  test.each(['GET', 'POST', 'DELETE'])('read/write token allows %s requests', async (method) => {
    const { error } = await runGuard(requireAdminAuth, API_TOKENS.both, method);
    expect(error).toBeUndefined();
  });

  test.each([
    ['missing permissions', API_TOKENS.missingPermissions],
    ['unknown permissions', API_TOKENS.malformedPermissions],
  ])('fails closed for %s in an otherwise valid API token', async (_label, token) => {
    const { error, req } = await runGuard(requireAdminAuth, token, 'GET');

    expectInsufficientScope(error);
    expect(req.admin).toBeUndefined();
  });

  test('scope never elevates an assistant API token to an admin role', async () => {
    const adminAttempt = await runGuard(requireAdminAuth, API_TOKENS.assistantBoth, 'POST');
    expect(adminAttempt.error).toEqual(expect.objectContaining({
      statusCode: 403,
      code: 'FORBIDDEN',
    }));

    const assistantAttempt = await runGuard(requireAssistantAuth, API_TOKENS.assistantBoth, 'POST');
    expect(assistantAttempt.error).toBeUndefined();
    expect(assistantAttempt.req.admin).toEqual(expect.objectContaining({ role: 'assistant' }));
  });

  test.each(['GET', 'POST', 'DELETE'])('scope checks do not constrain an admin JWT on %s', async (method) => {
    const jwt = signTokens({ role: 'admin', method: 'test' }).accessToken;
    const { error, req } = await runGuard(requireAdminAuth, jwt, method);

    expect(error).toBeUndefined();
    expect(req.admin).toEqual(expect.objectContaining({
      authenticated: true,
      method: 'jwt',
      role: 'admin',
    }));
  });
});
