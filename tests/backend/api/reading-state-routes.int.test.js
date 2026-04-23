import express from 'express';
import request from 'supertest';
import { signTokens } from '../../../backend/auth/jwt.js';
import { buildReadingStateRouter } from '../../../backend/routes/reading-state.js';
import { buildUsersRouter } from '../../../backend/routes/users.js';

function createToken(role = 'admin') {
  return signTokens({ role, method: 'test', issuedAt: Date.now() }).accessToken;
}

function createDbStub() {
  const users = [
    { id: 'u1', name: '王华', isRead: false, unreadDays: 2, frozen: false },
  ];
  const stateEvents = [];
  const readingStatuses = new Map();

  return {
    users,
    stateEvents,
    async getUsers() {
      return users.map(user => ({ ...user }));
    },
    async getUserById(userId) {
      return users.find(user => String(user.id) === String(userId)) || null;
    },
    async getConfig() {
      return { maxUnreadDays: 7, resetHour: 4 };
    },
    async updateUser(userId, updates) {
      const user = users.find(item => String(item.id) === String(userId));
      if (!user) return null;
      Object.assign(user, updates);
      return { ...user };
    },
    async applyDerivedReadingState(userId, updates) {
      return this.updateUser(userId, updates);
    },
    async appendReadingStateEvent(event) {
      const saved = {
        id: event.id || `state-${stateEvents.length + 1}`,
        createdAt: event.createdAt || new Date().toISOString(),
        final: true,
        ...event,
      };
      stateEvents.push(saved);
      return { ...saved, state: { ...saved.state } };
    },
    async updateUserReadingStatus(userId, businessDate, state) {
      readingStatuses.set(`${userId}:${businessDate}`, { ...state });
      return state;
    },
  };
}

describe('reading state routes integrations', () => {
  let app;
  let db;

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'reading-state-test-secret';
    db = createDbStub();
    app = express();
    app.use(express.json());
    app.use('/api/users', buildUsersRouter({ db, validateUser: () => true }));
    app.use('/api/reading-state', buildReadingStateRouter({ db }));
  });

  it('助手可通过正式裁定接口将用户设为已读并落正式事件', async () => {
    const res = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({
        userId: 'u1',
        action: 'mark_read',
        source: 'admin_card',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(db.users[0]).toEqual(expect.objectContaining({
      isRead: true,
      unreadDays: 0,
      frozen: false,
    }));
    expect(db.stateEvents).toHaveLength(1);
    expect(db.stateEvents[0]).toEqual(expect.objectContaining({
      userId: 'u1',
      action: 'mark_read',
      source: 'admin_card',
    }));
  });

  it('用户直改接口拒绝读经状态字段直写', async () => {
    const res = await request(app)
      .put('/api/users/u1')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ isRead: true, unreadDays: 0 });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('正式状态裁定接口');
  });

  it('助手不能冻结用户，管理员可以', async () => {
    const assistantRes = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({
        userId: 'u1',
        action: 'freeze_user',
        source: 'admin_card',
      });

    expect(assistantRes.status).toBe(403);

    const adminRes = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({
        userId: 'u1',
        action: 'freeze_user',
        source: 'admin_card',
      });

    expect(adminRes.status).toBe(200);
    expect(db.users[0]).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 7,
      frozen: true,
    }));
  });
});
