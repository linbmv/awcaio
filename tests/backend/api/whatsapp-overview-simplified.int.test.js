import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { signTokens } from '../../../backend/auth/jwt.js';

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

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  getConnectionStatus: () => ({ connected: false, phase: 'disconnected', qrReady: false, isConnecting: false }),
  ensureConnected: jest.fn(async () => ({ isConnected: () => false })),
  ensureConnectedWithLease: jest.fn(async () => ({
    service: { isConnected: () => false },
    leaseId: 'overview-test-lease',
    release: jest.fn(),
  })),
  refreshConnectionActivity: jest.fn(),
  releaseConnection: jest.fn(),
  disconnect: jest.fn(async () => {}),
  getQRCode: jest.fn(() => null),
  getService: jest.fn(async () => ({
    isConnected: () => false,
    getConnectionStatus: () => ({ connected: false, phase: 'disconnected', qrReady: false, isConnecting: false }),
    getQRCode: () => null,
  })),
  injectDependencies: jest.fn(async () => {}),
  scheduleConnectionWindows: jest.fn(() => {}),
}));

const { default: whatsappRouter } = await import('../../../api/whatsapp-api.js');

function createAdminHeaders() {
  const token = signTokens({ role: 'admin', method: 'test', issuedAt: Date.now() }).accessToken;
  return { Authorization: `Bearer ${token}` };
}

function createDbStub() {
  const autoCheckinConfig = {
    keywords: ['读经完成'],
    normalizationRules: [],
    monitoredGroups: ['group@g.us'],
    adminReviewKeywords: ['补读完成'],
    adminReviewMinDays: 1,
    noKeywordInbox: [],
  };
  const users = [
    { id: 'u1', name: '张三', isRead: false, unreadDays: 1, frozen: false, whatsapp_contact_id: '8613800000000@s.whatsapp.net' },
    { id: 'u2', name: '文文', isRead: false, unreadDays: 2, frozen: false, whatsapp_contact_id: '8613900000000@s.whatsapp.net' },
  ];
  const noKeywordInbox = [{
    id: 'nok-1',
    type: 'no_keyword',
    groupId: 'group@g.us',
    groupName: '测试群',
    date: '2026-04-23',
    senderId: '8613777777777@s.whatsapp.net',
    senderName: '候选用户',
    messageId: 'msg-nok',
    summary: '未命中关键词：读经完成啦',
    rawText: '读经完成啦',
    normalizedText: '读经完成啦',
    timestamp: Date.parse('2026-04-23T01:00:00.000Z'),
    status: 'pending',
  }];
  const checkins = [{
    id: 'rec-1',
    userId: 'u2',
    userName: '文文',
    whatsappId: '8613900000000@s.whatsapp.net',
    chatId: 'group@g.us',
    date: '2026-04-23',
    messageId: 'msg-mismatch',
    content: '读经完成',
    days: 1,
    timestamp: Date.parse('2026-04-23T02:00:00.000Z'),
    source: 'whatsapp-auto',
    autoDetected: true,
    locked: false,
  }, {
    id: 'rec-locked',
    userId: 'u2',
    userName: '文文',
    whatsappId: '8613900000000@s.whatsapp.net',
    chatId: 'group@g.us',
    date: '2026-04-23',
    messageId: 'msg-locked',
    content: '补读完成',
    days: 1,
    timestamp: Date.parse('2026-04-23T03:00:00.000Z'),
    source: 'whatsapp-auto',
    autoDetected: true,
    locked: true,
  }];

  return {
    autoCheckinConfig,
    users,
    noKeywordInbox,
    checkins,
    async getAutoCheckinConfig() {
      return { ...autoCheckinConfig };
    },
    async getConfig() {
      return { maxUnreadDays: 7, resetHour: 4 };
    },
    async getUsers() {
      return users.map(user => ({ ...user }));
    },
    async getUserByWhatsappContactId(whatsappId) {
      return users.find(user => String(user.whatsapp_contact_id || '') === String(whatsappId || '')) || null;
    },
    async getWhatsAppMessages() {
      return [
        {
          id: 'msg-mismatch',
          chatId: 'group@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '文文' },
          message: '读经完成',
          timestamp: Date.parse('2026-04-23T02:00:00.000Z'),
        },
        {
          id: 'msg-locked',
          chatId: 'group@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '文文' },
          message: '补读完成',
          timestamp: Date.parse('2026-04-23T03:00:00.000Z'),
        },
        {
          id: 'msg-unlinked',
          chatId: 'group@g.us',
          from: { id: '8613999999999@s.whatsapp.net', name: '陌生用户' },
          message: '读经完成',
          timestamp: Date.parse('2026-04-23T04:00:00.000Z'),
        },
        {
          id: 'msg-candidate',
          chatId: 'group@g.us',
          from: { id: '8613777777777@s.whatsapp.net', name: '候选用户' },
          message: '今天已完成',
          timestamp: Date.parse('2026-04-23T05:00:00.000Z'),
        },
      ];
    },
    async getCheckinRecords() {
      return checkins.map(record => ({ ...record }));
    },
    async listNoKeywordInbox() {
      return noKeywordInbox.map(item => ({ ...item }));
    },
    async listReadingStateEvents() {
      return [];
    },
  };
}

describe('whatsapp overview simplified queue', () => {
  let app;

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'whatsapp-overview-test-secret';
    activeDb = createDbStub();
    app = express();
    app.use(express.json());
    app.use('/api/whatsapp', whatsappRouter);
  });

  it('只返回管理员可直接处理的未识别/未关联队列项', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-04-23T12:00:00.000Z'));

    try {
      const res = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'exceptions', businessDate: '2026-04-23' })
        .set(createAdminHeaders());

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.pendingQueue)).toBe(true);
      expect(res.body.pendingQueue.length).toBeGreaterThanOrEqual(3);
      expect(res.body.pendingQueue.every(item => ['no_keyword', 'unlinked_sender'].includes(item.type))).toBe(true);
      expect(res.body.pendingQueue.filter(item => item.type === 'no_keyword').length).toBeGreaterThanOrEqual(2);
      expect(res.body.pendingQueue.some(item => item.type === 'unlinked_sender')).toBe(true);
      expect(res.body.pendingQueue.some(item => item.type === 'state_mismatch')).toBe(false);
      expect(res.body.pendingQueue.some(item => item.type === 'needs_review_locked')).toBe(false);
      expect(res.body.pendingQueue.some(item => item.type === 'missing_checkin')).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});
