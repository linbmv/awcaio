import express from 'express';
import request from 'supertest';
import { requireAssistantAuth, requireAdminAuth } from '../../../backend/middleware/auth.js';
import { signTokens } from '../../../backend/auth/jwt.js';

const ASSISTANT_ALLOWED_FIELDS = ['isRead', 'unreadDays', 'frozen'];

const loginHandler = (req, res) => {
  const adminPasswords = [process.env.APP_PASSWORD, process.env.ADMIN_SECRET].filter(Boolean);
  if (!adminPasswords.length) {
    return res.status(500).json({ error: '服务器配置错误' });
  }
  const assistantPasswords = (process.env.ASSISTANT_PASSWORDS || '')
    .split(/[\n,;]/)
    .map(item => item.trim())
    .filter(Boolean);
  const { password } = req.body || {};
  let role = null;
  if (password && adminPasswords.includes(password)) {
    role = 'admin';
  } else if (password && assistantPasswords.includes(password)) {
    role = 'assistant';
  }
  if (!role) {
    return res.status(401).json({ valid: false, error: '密码错误' });
  }
  res.json({ valid: true, role, accessToken: 'mock', refreshToken: 'mock', expiresIn: '15m' });
};

function buildTestApp() {
  const app = express();
  app.use(express.json());

  const users = [
    { id: '1', name: 'Joy', isRead: false, unreadDays: 3, frozen: false },
    { id: '2', name: 'Hope', isRead: true, unreadDays: 0, frozen: false }
  ];

  app.get('/api/users', requireAssistantAuth, (req, res) => {
    res.json(users);
  });

  app.put('/api/users/:id', requireAssistantAuth, (req, res) => {
    const target = users.find(user => user.id === req.params.id);
    if (!target) {
      return res.status(404).json({ error: '用户不存在' });
    }

    const requestBody = req.body || {};
    if (req.admin?.role === 'assistant') {
      const invalidFields = Object.keys(requestBody).filter(
        key => !ASSISTANT_ALLOWED_FIELDS.includes(key)
      );
      if (invalidFields.length) {
        return res.status(403).json({
          error: '助理仅能修改读经状态相关字段',
          disallowedFields: invalidFields
        });
      }
    }

    Object.assign(target, requestBody);
    res.json(target);
  });

  app.post('/api/statistics-to-channel', requireAssistantAuth, (req, res) => {
    if (!req.body?.groupId) {
      return res.status(400).json({ error: '缺少群组ID' });
    }
    res.json({ success: true, groupId: req.body.groupId });
  });

  app.post('/admin-only', requireAdminAuth, (req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/auth/login', loginHandler);

  return app;
}

const createToken = (role = 'admin') => {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
};

describe('Assistant RBAC integrations', () => {
  const app = buildTestApp();

  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'rbac-secret';
    process.env.APP_PASSWORD = 'root-pass';
    process.env.ADMIN_SECRET = 'legacy-admin';
    process.env.ASSISTANT_PASSWORDS = 'helper-1,helper-2';
  });

  it('allows assistants to fetch users', async () => {
    const res = await request(app)
      .get('/api/users')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('permits assistants to update read status fields', async () => {
    const res = await request(app)
      .put('/api/users/1')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ isRead: true, unreadDays: 0 });

    expect(res.status).toBe(200);
    expect(res.body.isRead).toBe(true);
    expect(res.body.unreadDays).toBe(0);
  });

  it('blocks assistants from editing base profile fields', async () => {
    const res = await request(app)
      .put('/api/users/1')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ name: 'Hacker' });

    expect(res.status).toBe(403);
    expect(res.body.disallowedFields).toContain('name');
  });

  it('allows assistants to trigger statistics broadcast', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('prevents assistant tokens from admin-only endpoints', async () => {
    const res = await request(app)
      .post('/admin-only')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(403);
  });

  it('keeps admin tokens fully privileged', async () => {
    const res = await request(app)
      .post('/admin-only')
      .set('Authorization', `Bearer ${createToken('admin')}`);

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('验证管理员与助理密码登录', async () => {
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ password: 'root-pass' });

    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.role).toBe('admin');

    const assistantLogin = await request(app)
      .post('/api/auth/login')
      .send({ password: 'helper-2' });

    expect(assistantLogin.status).toBe(200);
    expect(assistantLogin.body.role).toBe('assistant');
  });
});
