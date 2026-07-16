import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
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
  const auditEntries = [];
  const records = [];
  const readingStatuses = new Map();

  return {
    users,
    stateEvents,
    auditEntries,
    records,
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
    async modifyUser(userId, transformFn) {
      const user = users.find(item => String(item.id) === String(userId));
      if (!user) return null;
      const config = await this.getConfig();
      const updates = transformFn({ ...user }, config);
      if (!updates) return { ...user };
      Object.assign(user, updates);
      return { ...user };
    },
    async getCheckinRecords({ userId } = {}) {
      return records.filter(record => !userId || String(record.userId) === String(userId));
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
    async listReadingStateEvents({ userId } = {}) {
      return stateEvents.filter(event => !userId || String(event.userId) === String(userId));
    },
    async appendReadingStateAuditEntry(entry) {
      const saved = {
        id: entry.id || `audit-${auditEntries.length + 1}`,
        createdAt: entry.createdAt || new Date().toISOString(),
        ...entry,
      };
      auditEntries.unshift(saved);
      return saved;
    },
    async listReadingStateAuditEntries({ userId } = {}) {
      return auditEntries.filter(entry => !userId || String(entry.userId) === String(userId));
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

  it('管理员可通过正式裁定接口将用户设为已读并落正式事件', async () => {
    const res = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('admin')}`)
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
    expect(db.stateEvents[0]).toEqual(expect.objectContaining({
      userId: 'u1',
      action: 'mark_read',
      source: 'admin_card',
    }));
  });

  it('事实已提交但 reading-status I/O 失败时返回 pending 对账而不是整体 500', async () => {
    const ioError = Object.assign(new Error('disk unavailable'), { code: 'EIO' });
    db.updateUserReadingStatus = async () => { throw ioError; };
    const logSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const res = await request(app)
        .post('/api/reading-state/commands')
        .set('Authorization', `Bearer ${createToken('admin')}`)
        .send({
          userId: 'u1',
          action: 'mark_read',
          source: 'admin_card',
          businessDate: '2026-05-18',
        });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(expect.objectContaining({
        success: true,
        changed: true,
        derivedSync: {
          status: 'pending_reconciliation',
          code: 'READING_STATUS_SYNC_PENDING',
          pendingDates: ['2026-05-18'],
        },
      }));
      expect(db.users[0].isRead).toBe(true);
      expect(db.stateEvents).toHaveLength(1);
      expect(logSpy).toHaveBeenCalledWith(
        'reading-status 派生同步失败，已保留事件等待对账:',
        ioError,
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it('正式状态命令接口兼容 number 类型 userId，并统一按字符串处理', async () => {
    db.users.unshift({ id: 1777000977985, name: '数字ID用户', isRead: false, unreadDays: 1, frozen: false });

    const res = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({
        userId: 1777000977985,
        action: 'mark_read',
        source: 'admin_card',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(db.users[0]).toEqual(expect.objectContaining({
      id: 1777000977985,
      isRead: true,
      unreadDays: 0,
      frozen: false,
    }));
    expect(db.stateEvents[0]).toEqual(expect.objectContaining({
      userId: '1777000977985',
      action: 'mark_read',
    }));
  });

  it('助理不能通过正式裁定接口直接改用户状态', async () => {
    const res = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({
        userId: 'u1',
        action: 'mark_read',
        source: 'admin_card',
      });

    expect(res.status).toBe(403);
  });

  it('非法 userId 会返回可读业务错误，而不是笼统校验失败', async () => {
    const res = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({
        userId: {},
        action: 'mark_read',
        source: 'admin_card',
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('用户编号无效，请刷新页面后重试');
    expect(res.body.details).toContain('用户编号无效，请刷新页面后重试');
  });

  it.each([
    '../escape',
    'reader/escape',
    'reader.has-dot',
    'reader\nescape',
    'r'.repeat(89),
  ])('命令入口拒绝不安全 userId 且不产生事实写入：%p', async (userId) => {
    const res = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ userId, action: 'mark_read', businessDate: '2026-04-23' });

    expect(res.status).toBe(400);
    expect(db.users[0]).toEqual(expect.objectContaining({ isRead: false, unreadDays: 2 }));
    expect(db.stateEvents).toHaveLength(0);
    expect(db.auditEntries).toHaveLength(0);
  });

  it.each([
    '2026-02-30',
    '2026/04/23',
    '2026-04-23T00:00:00Z',
    ' 2026-04-23',
  ])('单条命令在 execute 前拒绝非法 businessDate：%p', async (businessDate) => {
    const res = await request(app)
      .post('/api/reading-state/commands')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ userId: 'u1', action: 'mark_read', businessDate });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('YYYY-MM-DD');
    expect(db.users[0]).toEqual(expect.objectContaining({ isRead: false, unreadDays: 2 }));
    expect(db.stateEvents).toHaveLength(0);
    expect(db.auditEntries).toHaveLength(0);
  });

  it('batch 整批预检，后续坏命令不会让前面的合法命令先提交', async () => {
    const res = await request(app)
      .post('/api/reading-state/commands/batch')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({
        commands: [
          { userId: 'u1', action: 'mark_read', businessDate: '2026-04-23' },
          { userId: 'reader/escape', action: 'mark_read', businessDate: '2026-04-23' },
        ],
      });

    expect(res.status).toBe(400);
    expect(db.users[0]).toEqual(expect.objectContaining({ isRead: false, unreadDays: 2 }));
    expect(db.stateEvents).toHaveLength(0);
    expect(db.auditEntries).toHaveLength(0);
  });

  it('timeline 使用相同 userId 契约并在数据库查询前返回 400', async () => {
    const res = await request(app)
      .get('/api/reading-state/timeline/reader.has-dot')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('用户编号无效，请刷新页面后重试');
  });

  it('用户直改接口拒绝读经状态字段直写', async () => {
    const res = await request(app)
      .put('/api/users/u1')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ isRead: true, unreadDays: 0 });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('正式状态裁定接口');
  });

  it('助理可读取单个用户快照并包含状态语义元数据', async () => {
    db.stateEvents.push({
      id: 'evt-user',
      userId: 'u1',
      action: 'mark_read',
      source: 'admin_card',
      state: { isRead: true, unreadDays: 0, frozen: false },
      final: true,
      timestamp: Date.now(),
      createdAt: new Date().toISOString(),
    });

    const res = await request(app)
      .get('/api/users/u1')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.readingStateMeta).toEqual(expect.objectContaining({
      semanticLabel: expect.any(String),
      currentSummary: expect.any(String),
    }));
  });

  it('助理不能冻结用户，管理员可以', async () => {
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

  it('可查询状态时间线与当前语义元数据', async () => {
    db.records.push({
      id: 'rec-1',
      userId: 'u1',
      date: '2026-04-23',
      days: 1,
      content: '读经完成',
      source: 'whatsapp-auto',
      timestamp: Date.now(),
    });
    db.stateEvents.push({
      id: 'evt-1',
      userId: 'u1',
      action: 'mark_read',
      source: 'admin_card',
      state: { isRead: true, unreadDays: 0, frozen: false },
      businessDate: '2026-04-23',
      timestamp: Date.now(),
      final: true,
    });
    db.auditEntries.push({
      id: 'audit-1',
      userId: 'u1',
      action: 'mark_read',
      source: 'admin_card',
      nextState: { isRead: true, unreadDays: 0, frozen: false },
      createdAt: new Date().toISOString(),
      timestamp: Date.now(),
    });

    const res = await request(app)
      .get('/api/reading-state/timeline/u1')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user.readingStateMeta.semanticLabel).toBeTruthy();
    expect(Array.isArray(res.body.timeline)).toBe(true);
    expect(res.body.timeline.length).toBeGreaterThan(0);
  });

  it('可查询关键数据文件健康检查', async () => {
    const res = await request(app)
      .get('/api/reading-state/health')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.files)).toBe(true);
  });
});
