import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import cors from 'cors';

import { buildUsersRouter } from '../../../backend/routes/users.js';
import { signTokens } from '../../../backend/auth/jwt.js';

function createToken(role = 'admin') {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
}

function createApp({ dbOverrides = {}, validateUser = jest.fn(() => true) } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const db = {
    getUsers: jest.fn(async () => []),
    getUserById: jest.fn(async () => null),
    getContactById: jest.fn(async id => ({ id })),
    addUser: jest.fn(async payload => ({ id: `u-${payload.name}`, ...payload })),
    updateUser: jest.fn(async (userId, updates) => ({ id: userId, name: '测试用户', ...updates })),
    deleteUser: jest.fn(async () => true),
    readContacts: jest.fn(async () => ({ contacts: [] })),
    getCheckinRecords: jest.fn(async () => []),
    listReadingStateEvents: jest.fn(async () => []),
    listReadingStateAuditEntries: jest.fn(async () => []),
    ...dbOverrides,
  };

  app.use('/api/users', buildUsersRouter({
    db,
    validateUser,
  }));

  app.use((error, req, res, _next) => {
    res.status(error?.statusCode || 500).json({
      error: error?.message || '内部错误',
      code: error?.code,
    });
  });

  return { app, db };
}

describe('PUT /api/users/:id checkinProxyContactId 校验', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('拒绝非字符串和不存在的代理联系人，不写入数据库', async () => {
    const updateUser = jest.fn(async (id, updates) => ({ id, ...updates }));
    const { app, db } = createApp({ dbOverrides: { updateUser, getContactById: jest.fn(async () => null) } });
    const auth = `Bearer ${createToken('admin')}`;
    for (const value of [123, {}]) {
      const response = await request(app).put('/api/users/u-1').set('Authorization', auth).send({ checkinProxyContactId: value });
      expect(response.status).toBe(400);
    }
    const missing = await request(app).put('/api/users/u-1').set('Authorization', auth).send({ checkinProxyContactId: 'missing' });
    expect(missing.status).toBe(400);
    expect(updateUser).not.toHaveBeenCalled();
    expect(db.getContactById).toHaveBeenCalledWith('missing');
  });

  it('接受已存在代理联系人并规范化，空值可清除', async () => {
    const updateUser = jest.fn(async (id, updates) => ({ id, ...updates }));
    const { app, db } = createApp({ dbOverrides: { updateUser, getContactById: jest.fn(async id => ({ id })) } });
    const auth = `Bearer ${createToken('admin')}`;
    const accepted = await request(app).put('/api/users/u-1').set('Authorization', auth)
      .send({ checkinProxyContactId: '  c-proxy  ' });
    expect(accepted.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith('u-1', { checkinProxyContactId: 'c-proxy' });
    const cleared = await request(app).put('/api/users/u-1').set('Authorization', auth)
      .send({ checkinProxyContactId: '' });
    expect(cleared.status).toBe(200);
    expect(updateUser).toHaveBeenLastCalledWith('u-1', { checkinProxyContactId: null });
    expect(db.getContactById).toHaveBeenCalledWith('c-proxy');
  });
});

describe('GET /api/users', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('批量读取状态事件与审计，避免逐个用户串行 enrich', async () => {
    const { app, db } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [
          { id: 'u-1', name: '张三', isRead: false, unreadDays: 2, frozen: false },
          { id: 'u-2', name: '李四', isRead: true, unreadDays: 0, frozen: false },
        ]),
        listReadingStateEvents: jest.fn(async () => [
          { id: 'evt-1', userId: 'u-1', action: 'set_unread_days', source: 'admin_card', state: { isRead: false, unreadDays: 2, frozen: false } },
          { id: 'evt-2', userId: 'u-2', action: 'mark_read', source: 'admin_card', state: { isRead: true, unreadDays: 0, frozen: false } },
        ]),
        listReadingStateAuditEntries: jest.fn(async () => [
          { id: 'audit-1', userId: 'u-2', action: 'mark_read', source: 'admin_card' },
          { id: 'audit-2', userId: 'u-1', action: 'set_unread_days', source: 'admin_card' },
        ]),
      },
    });

    const res = await request(app)
      .get('/api/users')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(db.listReadingStateEvents).toHaveBeenCalledTimes(1);
    expect(db.listReadingStateEvents).toHaveBeenCalledWith({ final: true });
    expect(db.listReadingStateAuditEntries).toHaveBeenCalledTimes(1);
    expect(db.listReadingStateAuditEntries).toHaveBeenCalledWith();
    expect(res.body).toHaveLength(2);
    expect(res.body[0].readingStateMeta).toBeTruthy();
    expect(res.body[1].readingStateMeta).toBeTruthy();
  });
});

describe('POST /api/users', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('后端负责去重，并返回新增与跳过名单', async () => {
    const addUser = jest.fn(async payload => ({ id: `created-${payload.name}`, ...payload }));
    const { app } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [{ id: 'u-1', name: '李四' }]),
        addUser,
      },
    });

    const res = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ names: [' 张三 ', '李四', '张三', '王五'] });

    expect(res.status).toBe(201);
    expect(addUser).toHaveBeenCalledTimes(2);
    expect(addUser.mock.calls.map(call => call[0].name)).toEqual(['张三', '王五']);
    expect(res.body.createdUsers).toHaveLength(2);
    expect(res.body.skippedNames).toEqual(['李四', '张三']);
  });

  it('全部重复时返回 409，前端可直接提示', async () => {
    const { app, db } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [{ id: 'u-1', name: '李四' }]),
      },
    });

    const res = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ names: ['李四', ' 李四 '] });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('提交的用户均已存在，无需新增');
    expect(res.body.skippedNames).toEqual(['李四']);
    expect(db.addUser).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/users/:id', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('存在关联数据时阻止删除并返回引用摘要', async () => {
    const { app, db } = createApp({
      dbOverrides: {
        getUserById: jest.fn(async () => ({ id: 'u-1', name: '待删用户' })),
        readContacts: jest.fn(async () => ({
          contacts: [
            { id: 'c-1', displayName: '联系人甲', linkedUserIds: [1, 'u-1'] },
          ],
        })),
        getCheckinRecords: jest.fn(async () => [{ id: 'r-1' }, { id: 'r-2' }]),
        listReadingStateEvents: jest.fn(async () => [{ id: 'e-1' }]),
        listReadingStateAuditEntries: jest.fn(async () => [{ id: 'a-1' }, { id: 'a-2' }]),
        deleteUser: jest.fn(async () => true),
      },
    });

    const res = await request(app)
      .delete('/api/users/u-1')
      .set('Authorization', `Bearer ${createToken('admin')}`);

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('用户仍有关联数据');
    expect(res.body.references).toEqual({
      contacts: 1,
      checkinRecords: 2,
      stateEvents: 1,
      auditEntries: 2,
    });
    expect(db.deleteUser).not.toHaveBeenCalled();
  });

  it('无引用时允许删除', async () => {
    const deleteUser = jest.fn(async () => true);
    const { app } = createApp({
      dbOverrides: {
        getUserById: jest.fn(async () => ({ id: 'u-2', name: '可删用户' })),
        deleteUser,
      },
    });

    const res = await request(app)
      .delete('/api/users/u-2')
      .set('Authorization', `Bearer ${createToken('admin')}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: '删除成功' });
    expect(deleteUser).toHaveBeenCalledWith('u-2');
  });
});

describe('PUT /api/users/:id', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('管理员可修改读经姓名', async () => {
    const updateUser = jest.fn(async (userId, updates) => ({
      id: userId,
      name: updates.name || '张三',
      isDevotionalUser: true,
      ...updates,
    }));
    const { app } = createApp({
      dbOverrides: { updateUser },
    });

    const res = await request(app)
      .put('/api/users/u-1')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ name: 'Grace Chen' });

    expect(res.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith('u-1', { name: 'Grace Chen' });
    expect(res.body).toEqual(expect.objectContaining({
      id: 'u-1',
      name: 'Grace Chen',
      isDevotionalUser: true,
    }));
  });

  it('拒绝通过用户更新接口修改读经身份', async () => {
    const { app, db } = createApp();

    const res = await request(app)
      .put('/api/users/u-1')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ isDevotionalUser: false });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('读经用户身份');
    expect(db.updateUser).not.toHaveBeenCalled();
  });

  it('拒绝不支持的用户字段', async () => {
    const { app, db } = createApp();

    const res = await request(app)
      .put('/api/users/u-1')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ unsupportedFlag: true });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('不支持的用户字段');
    expect(res.body.disallowedFields).toEqual(['unsupportedFlag']);
    expect(db.updateUser).not.toHaveBeenCalled();
  });

  it('助理不能改名', async () => {
    const { app, db } = createApp();

    const res = await request(app)
      .put('/api/users/u-1')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ name: 'Grace Chen' });

    expect(res.status).toBe(403);
    expect(res.body.disallowedFields).toEqual(['name']);
    expect(db.updateUser).not.toHaveBeenCalled();
  });
});
