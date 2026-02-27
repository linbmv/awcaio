import { jest } from '@jest/globals';
import { requireAdminAuth } from '../../../backend/middleware/auth.js';
import { signTokens } from '../../../backend/auth/jwt.js';

function createToken(role = 'admin') {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
}

function createRes() {
  const obj = {};
  obj.status = jest.fn().mockReturnValue(obj);
  obj.json = jest.fn().mockReturnValue(obj);
  return obj;
}

describe('requireAdminAuth middleware', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
  });

  it('passes when JWT role is admin', async () => {
    const next = jest.fn();
    const req = { headers: { authorization: `Bearer ${createToken('admin')}` } };

    await requireAdminAuth(req, createRes(), next);

    expect(next).toHaveBeenCalled();
    expect(req.admin).toEqual(expect.objectContaining({ role: 'admin', authenticated: true }));
  });

  it('rejects when header missing', async () => {
    const response = createRes();
    const next = jest.fn(error => {
      response.status(error?.statusCode || 500).json({ error: error?.message, code: error?.code });
    });

    await requireAdminAuth({ headers: {} }, response, next);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'UNAUTHENTICATED' }));
  });

  it('rejects assistant token on admin route', async () => {
    const response = createRes();
    const next = jest.fn(error => {
      response.status(error?.statusCode || 500).json({ error: error?.message, code: error?.code });
    });

    await requireAdminAuth(
      { headers: { authorization: `Bearer ${createToken('assistant')}` } },
      response,
      next
    );

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('rejects malformed token', async () => {
    const response = createRes();
    const next = jest.fn(error => {
      response.status(error?.statusCode || 500).json({ error: error?.message, code: error?.code });
    });

    await requireAdminAuth(
      { headers: { authorization: 'Bearer invalid-token' } },
      response,
      next
    );

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'UNAUTHENTICATED' }));
  });
});
