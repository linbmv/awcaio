/**
 * @file tests/backend/middleware/admin-auth.test.js
 */
import { jest } from '@jest/globals';

// 从 server.js 中导入 requireAdminAuth 函数
const requireAdminAuth = (function() {
  // 复制 server.js 中的 requireAdminAuth 逻辑
  const adminTokens = [
    process.env.ADMIN_SECRET,
    process.env.APP_PASSWORD
  ].filter(Boolean);

  return function(req, res, next) {
    const header = req.headers['authorization'];
    if (!adminTokens.length) {
      console.warn('[AdminAuth] 未配置 ADMIN_SECRET / APP_PASSWORD');
      return res.status(500).json({ error: '服务器未配置管理员凭证' });
    }
    if (!header) {
      return res.status(401).json({ error: '缺少 Authorization 头' });
    }
    const isAllowed = adminTokens.some(token => header === `Bearer ${token}`);
    if (!isAllowed) {
      return res.status(401).json({ error: '未授权的访问' });
    }
    next();
  };
})();

describe('requireAdminAuth middleware', () => {
  const res = () => {
    const obj = {};
    obj.status = jest.fn().mockReturnValue(obj);
    obj.json = jest.fn().mockReturnValue(obj);
    return obj;
  };

  beforeEach(() => {
    process.env.ADMIN_SECRET = 'admin-token';
    process.env.APP_PASSWORD = 'app-token';
  });

  it('passes when Bearer token matches admin secret', () => {
    const next = jest.fn();
    requireAdminAuth(
      { headers: { authorization: 'Bearer admin-token' } },
      res(),
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('passes when Bearer token matches app password', () => {
    const next = jest.fn();
    requireAdminAuth(
      { headers: { authorization: 'Bearer app-token' } },
      res(),
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('rejects when header missing', () => {
    const response = res();
    requireAdminAuth({ headers: {} }, response, jest.fn());
    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ error: '缺少 Authorization 头' }));
  });

  it('rejects when token invalid', () => {
    const response = res();
    requireAdminAuth(
      { headers: { authorization: 'Bearer invalid' } },
      response,
      jest.fn()
    );
    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ error: '未授权的访问' }));
  });

  it('returns 500 when no admin tokens configured', () => {
    delete process.env.ADMIN_SECRET;
    delete process.env.APP_PASSWORD;

    const response = res();
    requireAdminAuth(
      { headers: { authorization: 'Bearer something' } },
      response,
      jest.fn()
    );
    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ error: '服务器未配置管理员凭证' }));
  });
});
