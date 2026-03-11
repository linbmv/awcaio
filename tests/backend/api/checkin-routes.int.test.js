import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { signTokens } from '../../../backend/auth/jwt.js';
import { ingestManualCheckinEvent } from '../../../backend/domain/checkin/event-service.js';
import { buildContentRouter } from '../../../backend/routes/content.js';

const mockSendReadingPackages = jest.fn();
const mockGetConnectionStatus = jest.fn(() => ({
  phase: 'qr_ready',
  connected: false,
  qrReady: true,
  isConnecting: true,
}));
const configData = { maxUnreadDays: 7, resetHour: 4 };

let activeDb = null;

const dbProxy = new Proxy({}, {
  get(_target, prop) {
    const value = activeDb?.[prop];
    return typeof value === 'function' ? value.bind(activeDb) : value;
  },
});

jest.unstable_mockModule('../../../backend/local-db.js', () => ({
  db: dbProxy,
  default: { db: dbProxy },
  upsertUserJid: async () => null,
  listUserJids: async () => [],
  cleanupOldReadingStatus: async () => {},
}));

jest.unstable_mockModule('../../../api/whatsapp-enhanced.js', () => ({
  default: {
    isConnected: () => false,
    getConnectionStatus: () => ({ connected: false, phase: 'disconnected', hasQR: false, isConnecting: false }),
    getQRCode: () => null,
    messageHistory: [],
  },
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/messaging.js', () => ({
  sendReadingPackages: mockSendReadingPackages,
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  getConnectionStatus: mockGetConnectionStatus,
  ensureConnected: jest.fn(),
  releaseConnection: jest.fn(),
  refreshConnectionActivity: jest.fn(),
  getService: jest.fn(),
}));

const { default: whatsappRouter } = await import('../../../api/whatsapp-api.js');


function createDbStub() {
  const users = [
    { id: 'u1', name: '张三', isRead: true, unreadDays: 0, frozen: false, whatsapp_contact_id: '8613800000000@s.whatsapp.net' },
  ];
  const checkins = [
    {
      id: 'rec-1',
      userId: 'u1',
      userName: '张三',
      whatsappId: '8613800000000@s.whatsapp.net',
      chatId: 'group@g.us',
      date: '2026-03-08',
      messageId: 'msg-1',
      content: '1日读经完成',
      days: 1,
      timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: false,
    },
  ];
  const statuses = new Map();

  return {
    users,
    checkins,
    statuses,
    async getConfig() {
      return { ...configData };
    },
    async getAutoCheckinConfig() {
      return {
        enabled: true,
        monitoredGroups: ['group@g.us'],
        keywords: ['读经完成'],
      };
    },
    async getUsers() {
      return users.map(user => ({ ...user }));
    },
    async getUserById(userId) {
      return users.find(user => String(user.id) === String(userId)) || null;
    },
    async updateUser(userId, updates) {
      const index = users.findIndex(user => String(user.id) === String(userId));
      if (index === -1) return null;
      users[index] = { ...users[index], ...updates };
      return users[index];
    },
    getCheckinRecords: jest.fn(async (filters = {}) => {
      return checkins.filter(record => {
        if (filters.userId && String(record.userId) !== String(filters.userId)) return false;
        if (filters.whatsappId && record.whatsappId !== filters.whatsappId) return false;
        if (filters.chatId && record.chatId !== filters.chatId) return false;
        if (filters.date && record.date !== filters.date) return false;
        if (filters.messageId && record.messageId !== filters.messageId) return false;
        if (filters.fromDate && record.date < filters.fromDate) return false;
        if (filters.toDate && record.date > filters.toDate) return false;
        if (filters.sourceType === 'manual') {
          return record.autoDetected !== true && !String(record.source || '').startsWith('whatsapp-auto');
        }
        return true;
      }).map(record => ({ ...record }));
    }),
    getCheckinRecordById: jest.fn(async (recordId) => {
      const record = checkins.find(item => item.id === recordId);
      return record ? { ...record } : null;
    }),
    async saveCheckinRecord(record) {
      const saved = { ...record, id: record.id || `rec-${checkins.length + 1}` };
      checkins.push(saved);
      return { success: true, checkinId: saved.id };
    },
    async updateCheckinRecordLockById(recordId, locked) {
      const index = checkins.findIndex(record => record.id === recordId);
      if (index === -1) {
        return { success: false, error: 'not_found' };
      }
      const previousRecord = { ...checkins[index] };
      const previousLocked = Boolean(previousRecord.locked);
      const record = { ...previousRecord, locked: Boolean(locked) };
      checkins[index] = record;
      return { success: true, updated: previousLocked === Boolean(locked) ? 0 : 1, record, previousRecord, previousLocked };
    },
    async updateUserReadingStatus(userId, date, status) {
      statuses.set(`${userId}:${date}`, { ...status });
      return status;
    },
    async getUserReadingStatus(userId, date) {
      return statuses.get(`${userId}:${date}`) || null;
    },
    async getWhatsAppMessages() {
      return [
        {
          id: 'audit-msg-1',
          chatId: 'group@g.us',
          from: { id: '8613800000000@s.whatsapp.net', name: '张三' },
          message: '读经完成',
          timestamp: Date.parse('2026-03-08T14:00:00.000Z'),
        },
      ];
    },
    async getBibleReadingPlan() {
      return null;
    },
    async getSaintCalendar() {
      return null;
    },
  };
}

describe('checkin routes integrations', () => {
  let db;
  let app;
  let adminToken;

  beforeEach(() => {
    db = createDbStub();
    activeDb = db;
    adminToken = signTokens({ role: 'admin', method: 'test', issuedAt: Date.now() }).accessToken;
    mockSendReadingPackages.mockReset().mockResolvedValue(undefined);
    delete process.env.WHATSAPP_GROUP_1;
    delete process.env.WHATSAPP_GROUP_2;
    delete process.env.WHATSAPP_GROUP_3;

    app = express();
    app.use(express.json());
    app.use('/api/whatsapp', whatsappRouter);
    app.use('/api', buildContentRouter({
      db,
      ingestManualCheckinEvent,
      buildUserLookupMap: users => new Map(users.map(user => [user.whatsapp_contact_id, user])),
    }));
  });

  afterEach(() => {
    activeDb = null;
  });

  it('toggle-lock 使用 recordId 并按当前时间回算', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-03-10T12:00:00.000Z'));
    const currentAdminToken = signTokens({ role: 'admin', method: 'test', issuedAt: Date.now() }).accessToken;

    try {
      const res = await request(app)
        .post('/api/whatsapp/auto-checkin/toggle-lock')
        .set('Authorization', `Bearer ${currentAdminToken}`)
        .send({
          groupId: 'group@g.us',
          recordId: 'rec-1',
          whatsappId: '8613800000000@s.whatsapp.net',
          date: '2026-03-08',
          locked: true,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.recordId).toBe('rec-1');
      expect(res.body.recompute).toEqual(expect.objectContaining({ success: true }));
      expect(res.body.recompute.window).toEqual(expect.objectContaining({ endDate: '2026-03-10' }));
      expect(db.getCheckinRecordById).toHaveBeenCalledWith('rec-1');
      expect(db.getCheckinRecords.mock.calls.some(([filters]) => Object.keys(filters || {}).length === 0)).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('update-records 通过统一摄取入口跳过锁定记录', async () => {
    db.checkins.push({
      id: 'rec-locked',
      userId: 'u1',
      userName: '张三',
      whatsappId: '8613800000000@s.whatsapp.net',
      chatId: 'group@g.us',
      date: '2026-03-09',
      messageId: 'locked-msg',
      content: '1日读经完成',
      days: 1,
      timestamp: Date.parse('2026-03-09T14:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: true,
    });

    const res = await request(app)
      .post('/api/whatsapp/auto-checkin/update-records')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        groupId: 'group@g.us',
        fromDate: '2026-03-08',
        toDate: '2026-03-09',
        records: [
          {
            id: 'new-1',
            userId: 'u1',
            userName: '张三',
            whatsappId: '8613800000000@s.whatsapp.net',
            date: '2026-03-09',
            content: '1日读经完成',
            timestamp: Date.parse('2026-03-09T15:00:00.000Z'),
          },
          {
            id: 'new-2',
            userId: 'u1',
            userName: '张三',
            whatsappId: '8613800000000@s.whatsapp.net',
            date: '2026-03-10',
            content: '1日读经完成',
            timestamp: Date.parse('2026-03-10T15:00:00.000Z'),
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(1);
    expect(res.body.skipped).toBe(1);
    expect(res.body.results).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: '2026-03-09', saved: false, reason: 'locked_existing_record' }),
      expect.objectContaining({ date: '2026-03-10', saved: true }),
    ]));
  });

  it('audit autoFix 通过手动摄取入口补录缺失记录', async () => {
    db.checkins.length = 0;

    const res = await request(app)
      .post('/api/audit-checkins')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ autoFix: true, days: 7, groupId: 'group@g.us' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.groupId).toBe('group@g.us');
    expect(res.body.fixed).toBe(1);
    expect(db.checkins.some(record => record.source === 'audit-fix')).toBe(true);
  });


  it('refresh-group 在未完成连接时返回明确错误信息', async () => {
    const processGroupIncrementalMessages = jest.fn().mockResolvedValue({
      success: false,
      error: 'WhatsApp未连接',
    });
    global.autoCheckinService = { processGroupIncrementalMessages };
    mockGetConnectionStatus.mockReturnValue({
      phase: 'qr_ready',
      connected: false,
      qrReady: true,
      isConnecting: true,
    });

    const res = await request(app)
      .post('/api/whatsapp/auto-checkin/refresh-group')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ groupId: 'group@g.us' });

    expect(res.status).toBe(503);
    expect(processGroupIncrementalMessages).toHaveBeenCalledWith('group@g.us', expect.objectContaining({
      limit: 200,
      referenceTime: expect.any(Number),
    }));
    expect(res.body).toEqual(expect.objectContaining({
      success: false,
      error: 'WhatsApp未连接',
      phase: 'qr_ready',
      connected: false,
      qrReady: true,
      isConnecting: true,
      message: 'WhatsApp 尚未完成连接，请先扫码登录后再重试刷新',
    }));
  });

  it('refresh-group 成功返回抓取与识别统计', async () => {
    const processGroupIncrementalMessages = jest.fn().mockResolvedValue({
      success: true,
      fetched: 5,
      saved: 5,
      processed: 3,
      detected: 2,
      skipped: 1,
      businessDate: '2026-03-11',
      cursor: { lastMessageId: 'msg-5' },
    });
    global.autoCheckinService = { processGroupIncrementalMessages };

    const res = await request(app)
      .post('/api/whatsapp/auto-checkin/refresh-group')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ groupId: 'group@g.us', limit: 120 });

    expect(res.status).toBe(200);
    expect(processGroupIncrementalMessages).toHaveBeenCalledWith('group@g.us', expect.objectContaining({
      limit: 120,
      referenceTime: expect.any(Number),
    }));
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      groupId: 'group@g.us',
      fetched: 5,
      saved: 5,
      processed: 3,
      detected: 2,
      skipped: 1,
      businessDate: '2026-03-11',
      cursor: { lastMessageId: 'msg-5' },
      message: '刷新完成：拉取 5 条消息，识别 2 条打卡记录',
    }));
  });

  it('send-daily-plan 通过统一发送服务下发每日内容', async () => {
    process.env.WHATSAPP_GROUP_1 = 'group-1@g.us';
    process.env.WHATSAPP_GROUP_2 = 'group-2@g.us';

    db.getBibleReadingPlan = jest.fn(async () => ({ content: '读经计划 {YEAR}' }));
    db.getSaintCalendar = jest.fn(async () => ({ content: '圣徒日历内容' }));

    const res = await request(app)
      .post('/api/send-daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(mockSendReadingPackages).toHaveBeenCalledWith({
      groups: ['group-1@g.us', 'group-2@g.us'],
      planContent: '读经计划 {YEAR}',
      calendarContent: '圣徒日历内容',
      delayMs: 2000,
    });
    expect(res.body).toEqual({
      success: true,
      results: [
        { groupId: 'group-1@g.us', status: 'success' },
        { groupId: 'group-2@g.us', status: 'success' },
      ],
    });
  });
});
