import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { signTokens } from '../../../backend/auth/jwt.js';
import { ingestManualCheckinEvent } from '../../../backend/domain/checkin/event-service.js';
import { buildContentRouter } from '../../../backend/routes/content.js';
import { buildWhatsAppOpsRouter } from '../../../backend/routes/whatsapp-ops.js';
import { registry, __resetRegistryForTests } from '../../../backend/service-registry.js';

const mockSendReadingPackages = jest.fn();
const mockEnhancedConnect = jest.fn();
const mockEnhancedIsConnected = jest.fn(() => false);
const mockEnhancedGetConnectionStatus = jest.fn(() => ({ connected: false, phase: 'disconnected', hasQR: false, isConnecting: false }));
const mockEnhancedGetQRCode = jest.fn(() => null);
const mockEnhancedGetGroupMembers = jest.fn();
const mockEnhancedSyncGroupMembers = jest.fn();
const mockEnhancedLinkReadingUser = jest.fn();
const mockConnectionStatus = jest.fn(() => ({
  phase: 'qr_ready',
  connected: false,
  qrReady: true,
  isConnecting: true,
}));
const mockEnsureConnected = jest.fn();
const mockRefreshConnectionActivity = jest.fn();
const mockReleaseConnection = jest.fn();
const mockDisconnect = jest.fn(async () => {});
const mockMetricInc = jest.fn();
const mockMetricSet = jest.fn();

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
    isConnected: mockEnhancedIsConnected,
    connect: mockEnhancedConnect,
    getConnectionStatus: mockEnhancedGetConnectionStatus,
    getQRCode: mockEnhancedGetQRCode,
    getGroupMembers: mockEnhancedGetGroupMembers,
    syncGroupMembers: mockEnhancedSyncGroupMembers,
    linkReadingUser: mockEnhancedLinkReadingUser,
    messageHistory: [],
  },
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  ensureConnected: mockEnsureConnected,
  ensureConnectedWithLease: jest.fn(async (...args) => ({
    service: await mockEnsureConnected(...args),
    leaseId: 'checkin-test-lease',
    release: mockReleaseConnection,
  })),
  refreshConnectionActivity: mockRefreshConnectionActivity,
  releaseConnection: mockReleaseConnection,
  disconnect: mockDisconnect,
  getConnectionStatus: mockConnectionStatus,
  getQRCode: mockEnhancedGetQRCode,
  getService: jest.fn(async () => ({
    isConnected: () => false,
    getConnectionStatus: mockConnectionStatus,
    getQRCode: mockEnhancedGetQRCode,
  })),
  injectDependencies: jest.fn(async () => {}),
  scheduleConnectionWindows: jest.fn(() => {}),
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/messaging.js', () => ({
  sendReadingPackages: mockSendReadingPackages,
}));

const { default: whatsappRouter } = await import('../../../api/whatsapp-api.js');

const metricsStub = {
  whatsappConnectionSuccess: { inc: mockMetricInc },
  whatsappConnectionStatus: { set: mockMetricSet },
};

const initWhatsAppServiceStub = jest.fn(async () => ({
  isConnected: () => false,
}));

const disconnectStub = jest.fn(async () => {});
const manualLeaseHandles = [];
const ensureConnectedWithLeaseStub = jest.fn(async () => {
  const handle = {
    service: { isConnected: () => true },
    leaseId: `manual-test-lease-${manualLeaseHandles.length + 1}`,
    release: jest.fn(),
  };
  manualLeaseHandles.push(handle);
  return handle;
});

function createMockConnectedClient() {
  return {
    isConnected: () => true,
    sendMessage: jest.fn(async () => ({ success: true })),
    groupChats: new Map(),
    usernameToJidMap: new Map(),
  };
}

function createApp(db, contentOptions = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api/whatsapp', buildWhatsAppOpsRouter({
    initWhatsAppService: initWhatsAppServiceStub,
    ensureConnectedWithLease: ensureConnectedWithLeaseStub,
    disconnect: disconnectStub,
    metrics: metricsStub,
  }));
  app.use('/api/whatsapp', whatsappRouter);
  app.use('/api', buildContentRouter({
    db,
    ingestManualCheckinEvent,
    ...contentOptions,
  }));
  return app;
}

function createAdminAuthHeaders() {
  const token = signTokens({ role: 'admin', method: 'test', issuedAt: Date.now() }).accessToken;
  return { Authorization: `Bearer ${token}` };
}

async function withMockedSystemTime(isoString, runner) {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(isoString));
  try {
    return await runner();
  } finally {
    jest.useRealTimers();
  }
}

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
  const contacts = [];
  const groupSnapshots = new Map([
    ['group@g.us', {
      groupId: 'group@g.us',
      groupName: '测试群',
      syncedAt: '2026-03-10T00:00:00.000Z',
      memberCount: 1,
      members: [
        {
          jid: '8613800000000@s.whatsapp.net',
          displayName: '张三',
          notify: '张三',
          pushName: '张三',
          phone: '8613800000000',
          isAdmin: false,
          isSuperAdmin: false,
          lastSeenAt: '2026-03-10T00:00:00.000Z',
          source: 'cache',
        },
      ],
    }],
  ]);
  const statuses = new Map();
  const stateEvents = [];

  return {
    users,
    checkins,
    statuses,
    contacts,
    stateEvents,
    groupSnapshots,
    async getConfig() {
      return { ...configData };
    },
    autoCheckinConfig: {
      enabled: true,
      monitoredGroups: ['group@g.us'],
      keywords: ['读经完成'],
      normalizationRules: [],
      adminReviewKeywords: ['读经完成'],
      adminReviewMinDays: 2,
      passedLedgerIds: {},
    },
    async getAutoCheckinConfig() {
      return { ...this.autoCheckinConfig };
    },
    async saveAutoCheckinConfig(nextConfig = {}) {
      this.autoCheckinConfig = { ...this.autoCheckinConfig, ...nextConfig };
      return { success: true };
    },
    async listNoKeywordInbox(filters = {}) {
      const items = Array.isArray(this.noKeywordInbox) ? [...this.noKeywordInbox] : [];
      return items.filter(item => {
        if (filters.groupId && item.groupId !== filters.groupId) return false;
        if (filters.status && item.status !== filters.status) return false;
        if (filters.date && item.date !== filters.date) return false;
        if (filters.fromDate && item.date < filters.fromDate) return false;
        if (filters.toDate && item.date > filters.toDate) return false;
        return true;
      });
    },
    async markNoKeywordInboxProcessed(ids = []) {
      const idSet = new Set(ids.map(id => String(id)));
      let updated = 0;
      this.noKeywordInbox = (this.noKeywordInbox || []).map(item => {
        if (!idSet.has(String(item.id))) return item;
        updated += item.status === 'processed' ? 0 : 1;
        return { ...item, status: 'processed' };
      });
      return { success: true, updated };
    },
    async dismissNoKeywordInbox(ids = []) {
      const idSet = new Set(ids.map(id => String(id)));
      let updated = 0;
      this.noKeywordInbox = (this.noKeywordInbox || []).map(item => {
        if (!idSet.has(String(item.id))) return item;
        updated += item.status === 'dismissed' ? 0 : 1;
        return { ...item, status: 'dismissed' };
      });
      return { success: true, updated };
    },
    noKeywordInbox: [],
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
    async modifyUser(userId, transformFn) {
      const index = users.findIndex(user => String(user.id) === String(userId));
      if (index === -1) return null;
      const config = await this.getConfig?.() || {};
      const updates = transformFn({ ...users[index] }, config);
      if (!updates) return { ...users[index] };
      users[index] = { ...users[index], ...updates };
      return users[index];
    },
    async listReadingStateEvents(filters = {}) {
      return stateEvents.filter(event => {
        if (filters.userId && String(event.userId) !== String(filters.userId)) return false;
        if (filters.final === true && event.final !== true) return false;
        return true;
      }).map(event => ({ ...event, state: { ...event.state } }));
    },
    async appendReadingStateEvent(event) {
      const saved = {
        id: event.id || `state-${stateEvents.length + 1}`,
        final: true,
        createdAt: event.createdAt || new Date().toISOString(),
        ...event,
      };
      stateEvents.push(saved);
      return { ...saved, state: { ...saved.state } };
    },
    async getGroupMemberSnapshot(groupId) {
      return groupSnapshots.get(groupId) || null;
    },
    async saveGroupMemberSnapshot(snapshot) {
      groupSnapshots.set(snapshot.groupId, { ...snapshot });
      return snapshot;
    },
    async getUserByWhatsappContactId(jid) {
      return users.find(user => user.whatsapp_contact_id === jid) || null;
    },
    async getUserByPhone(phone) {
      return users.find(user => String(user.whatsapp_phone || user.whatsapp_contact_id || '').includes(String(phone))) || null;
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
    async createOrPromoteDevotionalUser({ jid, name, phone, primaryGroupId = null, source = 'manual', evidence = null, markedBy = null } = {}) {
      const existing = users.find(user => user.whatsapp_contact_id === jid);
      if (existing) {
        Object.assign(existing, {
          isDevotionalUser: true,
          devotionalSource: existing.devotionalSource || source,
          devotionalMarkedAt: existing.devotionalMarkedAt || '2026-03-10T00:00:00.000Z',
          devotionalMarkedBy: existing.devotionalMarkedBy || markedBy,
          devotionalEvidence: existing.devotionalEvidence || evidence,
          whatsapp_phone: existing.whatsapp_phone || phone || null,
          primaryGroupId: existing.primaryGroupId || primaryGroupId || null,
        });
        return existing;
      }
      const created = {
        id: `u${users.length + 1}`,
        name,
        isRead: false,
        unreadDays: 1,
        frozen: false,
        whatsapp_contact_id: jid,
        whatsapp_phone: phone || null,
        primaryGroupId: primaryGroupId || null,
        isDevotionalUser: true,
        devotionalSource: source,
        devotionalMarkedAt: '2026-03-10T00:00:00.000Z',
        devotionalMarkedBy: markedBy,
        devotionalEvidence: evidence,
      };
      users.push(created);
      return created;
    },
    async markUserAsDevotional(userId, { source = 'manual', markedBy = null, evidence = null, whatsappContactId = null, whatsappPhone = null, primaryGroupId = null } = {}) {
      const user = users.find(item => String(item.id) === String(userId));
      if (!user) {
        return null;
      }
      Object.assign(user, {
        isDevotionalUser: true,
        devotionalSource: source,
        devotionalMarkedAt: user.devotionalMarkedAt || '2026-03-10T00:00:00.000Z',
        devotionalMarkedBy: markedBy,
        devotionalEvidence: evidence,
        whatsapp_contact_id: whatsappContactId || user.whatsapp_contact_id || null,
        whatsapp_phone: whatsappPhone || user.whatsapp_phone || null,
        primaryGroupId: user.primaryGroupId || primaryGroupId || null,
      });
      return user;
    },
    async findContactByJid(jid) {
      return contacts.find(contact => (contact.whatsappJids || []).some(item => item.jid === jid)) || null;
    },
    async getContactById(contactId) {
      return contacts.find(contact => String(contact.id) === String(contactId)) || null;
    },
    async addContact(contact) {
      const created = { id: `c${contacts.length + 1}`, ...contact };
      contacts.push(created);
      return created;
    },
    async updateContact(contactId, updates) {
      const index = contacts.findIndex(contact => String(contact.id) === String(contactId));
      if (index === -1) {
        return null;
      }
      contacts[index] = { ...contacts[index], ...updates };
      return contacts[index];
    },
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
    async getDevotionalCalendarByBook() {
      return null;
    },
    async listDevotionalBooks() {
      return [];
    },
    async getDevotionalBook() {
      return null;
    },
    async saveDevotionalBook(bookKey, bookInfo) {
      return { key: bookKey, ...bookInfo };
    },
    async saveDevotionalCalendar(bookKey, items, options = {}) {
      return {
        bookKey,
        file: `${bookKey}-calendar.json`,
        added: items.length,
        updated: 0,
        skipped: 0,
        total: items.length,
        parsed: items.length,
        rejected: 0,
        duplicates: 0,
        authoritySynced: true,
        authorityTotal: items.length,
        ...options,
      };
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
    mockEnhancedConnect.mockReset().mockResolvedValue(undefined);
    mockEnhancedIsConnected.mockReset().mockReturnValue(false);
    mockEnhancedGetConnectionStatus.mockReset().mockReturnValue({ connected: false, phase: 'disconnected', hasQR: false, isConnecting: false });
    mockEnhancedGetQRCode.mockReset().mockReturnValue(null);
    mockConnectionStatus.mockReset().mockReturnValue({ connected: false, phase: 'disconnected', qrReady: false, isConnecting: false });
    mockEnhancedGetGroupMembers.mockReset();
    mockEnhancedSyncGroupMembers.mockReset();
    mockEnhancedLinkReadingUser.mockReset();
    mockEnsureConnected.mockReset().mockResolvedValue(createMockConnectedClient());
    mockRefreshConnectionActivity.mockReset();
    mockReleaseConnection.mockReset();
    mockDisconnect.mockReset().mockResolvedValue(undefined);

    mockMetricInc.mockReset();
    mockMetricSet.mockReset();
    initWhatsAppServiceStub.mockReset().mockResolvedValue({ isConnected: () => false });
    manualLeaseHandles.length = 0;
    ensureConnectedWithLeaseStub.mockReset().mockImplementation(async () => {
      const handle = {
        service: { isConnected: () => true },
        leaseId: `manual-test-lease-${manualLeaseHandles.length + 1}`,
        release: jest.fn(),
      };
      manualLeaseHandles.push(handle);
      return handle;
    });
    disconnectStub.mockReset().mockResolvedValue(undefined);

    delete process.env.WHATSAPP_GROUP_1;
    delete process.env.WHATSAPP_GROUP_2;
    delete process.env.WHATSAPP_GROUP_3;

    registry.set('autoCheckinService', {
      processGroupIncrementalMessages: jest.fn().mockResolvedValue({
        success: true,
        fetched: 2,
        saved: 2,
        processed: 2,
        detected: 1,
        skipped: 1,
        businessDate: '2026-03-12',
        cursor: { lastMessageId: 'msg-2' },
      }),
    });

    app = createApp(db);
  });

  afterEach(() => {
    activeDb = null;
    __resetRegistryForTests();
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

  it('refresh-group 路由已随批量补扫功能整体下线', async () => {
    const processGroupIncrementalMessages = jest.fn();
    registry.set('autoCheckinService', { processGroupIncrementalMessages });

    const res = await request(app)
      .post('/api/whatsapp/auto-checkin/refresh-group')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ groupId: 'group@g.us' });

    expect(res.status).toBe(404);
    expect(processGroupIncrementalMessages).not.toHaveBeenCalled();
  });

  it('no-keyword 队列支持直接确认打卡', async () => {
    db.noKeywordInbox = [{
      id: 'nok-force-1',
      type: 'no_keyword',
      groupId: 'group@g.us',
      date: '2026-03-30',
      senderId: '8613800000000@s.whatsapp.net',
      senderName: '张三',
      messageId: 'msg-force-1',
      summary: '未命中关键词：✅',
      rawText: '✅',
      normalizedText: '✅',
      timestamp: Date.parse('2026-03-30T02:00:00.000Z'),
      status: 'pending',
    }];

    const res = await request(app)
      .post('/api/whatsapp/auto-checkin/no-keyword-inbox/force-checkin')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ids: ['nok-force-1'] });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.processed).toBe(1);
    expect(res.body.detected).toBe(1);
    expect(db.noKeywordInbox.find(item => item.id === 'nok-force-1')?.status).toBe('processed');
    expect(db.checkins.some(record => record.messageId === 'msg-force-1')).toBe(true);
  });

  it('normalization-rules 支持新增、开关与删除', async () => {
    const addRes = await request(app)
      .post('/api/whatsapp/auto-checkin/normalization-rules/add')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ from: '都已读了', to: '全部读经完成' });

    expect(addRes.status).toBe(200);
    expect(addRes.body.success).toBe(true);
    expect(addRes.body.normalizationRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: '都已读了', to: '全部读经完成', enabled: true })
    ]));

    const listRes = await request(app)
      .get('/api/whatsapp/auto-checkin/normalization-rules')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.success).toBe(true);
    expect(listRes.body.normalizationRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: '都已读了', to: '全部读经完成', enabled: true })
    ]));

    const toggleRes = await request(app)
      .post('/api/whatsapp/auto-checkin/normalization-rules/toggle')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ from: '都已读了', to: '全部读经完成', enabled: false });

    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.success).toBe(true);
    expect(toggleRes.body.normalizationRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: '都已读了', to: '全部读经完成', enabled: false })
    ]));

    const removeRes = await request(app)
      .post('/api/whatsapp/auto-checkin/normalization-rules/remove')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ from: '都已读了', to: '全部读经完成' });

    expect(removeRes.status).toBe(200);
    expect(removeRes.body.success).toBe(true);
    expect(removeRes.body.normalizationRules).toEqual([]);
  });

  it('normalization-rules/save 支持整表保存', async () => {
    const res = await request(app)
      .post('/api/whatsapp/auto-checkin/normalization-rules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        normalizationRules: [
          { from: '全部已读', to: '全部读经完成', enabled: true },
          { from: '全都已读', to: '全部读经完成', enabled: false },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.normalizationRules).toEqual([
      { from: '全部已读', to: '全部读经完成', enabled: true },
      { from: '全都已读', to: '全部读经完成', enabled: false },
    ]);
    expect(db.autoCheckinConfig.normalizationRules).toEqual([
      { from: '全部已读', to: '全部读经完成', enabled: true },
      { from: '全都已读', to: '全部读经完成', enabled: false },
    ]);
  });

  it('GET user-reading-status 将 repository 非法 userId 映射为结构化 400', async () => {
    const repositoryError = Object.assign(new Error('userId 必须是安全标识符'), {
      name: 'ReadingStatusRepositoryError',
      code: 'INVALID_READING_STATUS_USER_ID',
      statusCode: 400,
    });
    db.getUserReadingStatus = jest.fn().mockRejectedValue(repositoryError);

    const res = await request(app)
      .get('/api/user-reading-status')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('user-id', '../escape')
      .query({ date: '2026-03-11' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      code: 'INVALID_READING_STATUS_USER_ID',
      error: 'userId 必须是安全标识符',
    });
    expect(db.getUserReadingStatus).toHaveBeenCalledWith('../escape', '2026-03-11');
  });

  it.each([
    [new SyntaxError('damaged JSON at /secret/data/status.json'), 'READING_STATUS_OPERATION_FAILED', '读经状态操作失败'],
    [Object.assign(new Error('unsafe source /secret/data/status.json'), {
      code: 'READING_STATUS_SOURCE_UNSAFE',
      statusCode: 500,
    }), 'READING_STATUS_SOURCE_UNSAFE', '读经状态数据源不安全'],
  ])('GET user-reading-status 净化坏源或 I/O 500，不能泄露内部消息', async (repositoryError, code, message) => {
    db.getUserReadingStatus = jest.fn().mockRejectedValue(repositoryError);

    const res = await request(app)
      .get('/api/user-reading-status')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('user-id', '123')
      .query({ date: '2026-03-11' });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, code, error: message });
    expect(JSON.stringify(res.body)).not.toContain('/secret/data');
  });

  it('POST user-reading-status 在用户查询和写入前执行 repository 目标预检并映射 400', async () => {
    const repositoryError = Object.assign(new Error('userId 必须是安全标识符'), {
      code: 'INVALID_READING_STATUS_USER_ID',
      statusCode: 400,
    });
    db.getUserReadingStatus = jest.fn().mockRejectedValue(repositoryError);
    db.getUserById = jest.fn();
    const ingestSpy = jest.fn();
    app = createApp(db, { ingestManualCheckinEvent: ingestSpy });

    const res = await request(app)
      .post('/api/user-reading-status')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('user-id', '../escape')
      .send({ date: '2026-03-11', days: 1 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_READING_STATUS_USER_ID');
    expect(db.getUserReadingStatus).toHaveBeenCalledTimes(1);
    expect(db.getUserById).not.toHaveBeenCalled();
    expect(ingestSpy).not.toHaveBeenCalled();
  });

  it('POST user-reading-status 预检坏源时净化 500 且不产生写入副作用', async () => {
    const repositoryError = Object.assign(new Error('invalid source /secret/data/status.json'), {
      code: 'READING_STATUS_SOURCE_INVALID',
      statusCode: 500,
    });
    db.getUserReadingStatus = jest.fn().mockRejectedValue(repositoryError);
    db.getUserById = jest.fn();
    const ingestSpy = jest.fn();
    app = createApp(db, { ingestManualCheckinEvent: ingestSpy });

    const res = await request(app)
      .post('/api/user-reading-status')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('user-id', '123')
      .send({ date: '2026-03-11', days: 1 });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      code: 'READING_STATUS_SOURCE_INVALID',
      error: '读经状态数据源无效',
    });
    expect(JSON.stringify(res.body)).not.toContain('/secret/data');
    expect(db.getUserById).not.toHaveBeenCalled();
    expect(ingestSpy).not.toHaveBeenCalled();
  });

  it('send-daily-plan 使用上海业务日并在发送前按该日期渲染 YEAR', async () => {
    process.env.WHATSAPP_GROUP_1 = 'group-1@g.us';
    process.env.WHATSAPP_GROUP_2 = 'group-2@g.us';
    process.env.WHATSAPP_GROUP_3 = 'invalid-group';

    db.getBibleReadingPlan = jest.fn(async () => ({ content: '读经计划 {YEAR}' }));
    db.getSaintCalendar = jest.fn(async () => ({ content: '圣徒日历 {year}' }));
    app = createApp(db, {
      timezone: 'Asia/Shanghai',
      now: () => new Date('2025-12-31T16:05:00.000Z'),
    });

    const res = await request(app)
      .post('/api/send-daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(db.getBibleReadingPlan).toHaveBeenCalledWith('2026-01-01');
    expect(db.getSaintCalendar).toHaveBeenCalledWith('2026-01-01', { forSend: true });
    expect(mockSendReadingPackages).toHaveBeenCalledWith({
      groups: ['group-1@g.us', 'group-2@g.us'],
      planContent: '读经计划 2026',
      calendarContent: '圣徒日历 2026',
      delayMs: 2000,
    });
    expect(res.body).toEqual({
      success: true,
      date: '2026-01-01',
      results: [
        { groupId: 'group-1@g.us', status: 'success' },
        { groupId: 'group-2@g.us', status: 'success' },
      ],
    });
  });

  it('send-daily-plan 无有效群配置时返回 503 且不读取内容或连接发送', async () => {
    process.env.WHATSAPP_GROUP_1 = 'not-a-group';
    db.getBibleReadingPlan = jest.fn();
    db.getSaintCalendar = jest.fn();
    app = createApp(db, {
      timezone: 'Asia/Shanghai',
      now: () => new Date('2026-03-10T16:05:00.000Z'),
    });

    const res = await request(app)
      .post('/api/send-daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      success: false,
      code: 'DAILY_PLAN_GROUPS_UNAVAILABLE',
      error: '未配置有效的每日内容发送群组',
      date: '2026-03-11',
    });
    expect(db.getBibleReadingPlan).not.toHaveBeenCalled();
    expect(db.getSaintCalendar).not.toHaveBeenCalled();
    expect(mockSendReadingPackages).not.toHaveBeenCalled();
  });

  it.each([
    ['读经计划', null, { content: '圣徒日历' }, ['reading']],
    ['圣徒日历', { content: '读经计划' }, { content: '   ' }, ['calendar']],
  ])('send-daily-plan 缺少%s时返回 503 且不调用发送服务', async (_label, reading, calendar, missing) => {
    process.env.WHATSAPP_GROUP_1 = 'group@g.us';
    db.getBibleReadingPlan = jest.fn(async () => reading);
    db.getSaintCalendar = jest.fn(async () => calendar);
    app = createApp(db, {
      timezone: 'Asia/Shanghai',
      now: () => new Date('2026-03-10T16:05:00.000Z'),
    });

    const res = await request(app)
      .post('/api/send-daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      success: false,
      code: 'DAILY_PLAN_CONTENT_NOT_READY',
      error: '每日内容尚未就绪',
      date: '2026-03-11',
      missing,
    });
    expect(mockSendReadingPackages).not.toHaveBeenCalled();
  });

  it('/connect 在未连接时通过显式入口建连并更新指标', async () => {
    initWhatsAppServiceStub.mockResolvedValue({ isConnected: () => false });
    const res = await request(app)
      .post('/api/whatsapp/connect')
      .set(createAdminAuthHeaders())
      .send({});

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, message: '连接成功' });
    expect(initWhatsAppServiceStub).toHaveBeenCalledTimes(1);
    expect(ensureConnectedWithLeaseStub).toHaveBeenCalledWith(true, {
      reason: 'manual-connect',
      ttlMs: 30 * 60 * 1000,
    });
    expect(mockMetricInc).toHaveBeenCalledWith({ connection_type: 'manual' });
    expect(mockMetricSet).toHaveBeenCalledWith(1);
    expect(mockEnhancedConnect).not.toHaveBeenCalled();
    expect(manualLeaseHandles).toHaveLength(1);
    expect(manualLeaseHandles[0].release).not.toHaveBeenCalled();
  });

  it('/connect 在已连接时仅续租连接且不重复累计指标', async () => {
    initWhatsAppServiceStub.mockResolvedValue({ isConnected: () => true });

    const res = await request(app)
      .post('/api/whatsapp/connect')
      .set(createAdminAuthHeaders())
      .send({});

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, message: '已经连接' });
    expect(initWhatsAppServiceStub).toHaveBeenCalledTimes(1);
    expect(ensureConnectedWithLeaseStub).toHaveBeenCalledWith(false, {
      reason: 'manual-connect',
      ttlMs: 30 * 60 * 1000,
    });
    expect(mockMetricInc).not.toHaveBeenCalled();
    expect(mockMetricSet).not.toHaveBeenCalled();
    expect(mockEnhancedConnect).not.toHaveBeenCalled();
    expect(manualLeaseHandles).toHaveLength(1);
    expect(manualLeaseHandles[0].release).not.toHaveBeenCalled();
  });

  it('/connect 重复成功时用新 handle 续租并且只释放旧 handle', async () => {
    initWhatsAppServiceStub.mockResolvedValue({ isConnected: () => true });

    const first = await request(app)
      .post('/api/whatsapp/connect')
      .set(createAdminAuthHeaders())
      .send({});
    const second = await request(app)
      .post('/api/whatsapp/connect')
      .set(createAdminAuthHeaders())
      .send({});

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(manualLeaseHandles).toHaveLength(2);
    expect(manualLeaseHandles[0].release).toHaveBeenCalledTimes(1);
    expect(manualLeaseHandles[1].release).not.toHaveBeenCalled();
  });

  it('/connect 续租失败时保留旧 manual handle', async () => {
    initWhatsAppServiceStub.mockResolvedValue({ isConnected: () => true });
    const first = await request(app)
      .post('/api/whatsapp/connect')
      .set(createAdminAuthHeaders())
      .send({});
    expect(first.status).toBe(200);
    const originalLease = manualLeaseHandles[0];

    ensureConnectedWithLeaseStub.mockRejectedValueOnce(new Error('renew failed'));
    const failedRenewal = await request(app)
      .post('/api/whatsapp/connect')
      .set(createAdminAuthHeaders())
      .send({});

    expect(failedRenewal.status).toBe(500);
    expect(failedRenewal.body).toEqual({ success: false, error: 'renew failed' });
    expect(originalLease.release).not.toHaveBeenCalled();
    expect(manualLeaseHandles).toHaveLength(1);
    expect(mockMetricSet).not.toHaveBeenCalled();
  });

  it('/logout 先释放 router 自身 manual handle 再断开', async () => {
    initWhatsAppServiceStub.mockResolvedValue({ isConnected: () => true });
    await request(app)
      .post('/api/whatsapp/connect')
      .set(createAdminAuthHeaders())
      .send({});
    const manualLease = manualLeaseHandles[0];

    const response = await request(app)
      .post('/api/whatsapp/logout')
      .set(createAdminAuthHeaders())
      .send({});

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, message: '已断开连接' });
    expect(manualLease.release).toHaveBeenCalledTimes(1);
    expect(disconnectStub).toHaveBeenCalledWith({ logout: true, reason: 'manual-logout' });
    expect(manualLease.release.mock.invocationCallOrder[0])
      .toBeLessThan(disconnectStub.mock.invocationCallOrder[0]);
    expect(mockMetricSet).toHaveBeenCalledWith(0);
  });

  it('/status 使用统一连接状态语义返回 qr_ready', async () => {
    mockConnectionStatus.mockReturnValue({
      connected: false,
      phase: 'qr_ready',
      qrReady: true,
      isConnecting: true,
    });

    const res = await request(app)
      .get('/api/whatsapp/status');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      connected: false,
      phase: 'qr_ready',
      hasQR: true,
      isConnecting: true,
      message: '二维码已就绪，等待扫码',
      mode: 'enhanced-service'
    });
    expect(mockEnhancedGetConnectionStatus).not.toHaveBeenCalled();
    expect(ensureConnectedWithLeaseStub).not.toHaveBeenCalled();
  });

  it('/qr 返回已有二维码且不再隐式触发 connect', async () => {
    mockConnectionStatus.mockReturnValue({
      connected: false,
      phase: 'qr_ready',
      qrReady: true,
      isConnecting: true,
    });
    mockEnhancedGetQRCode.mockReturnValue('qr-payload');

    const res = await request(app)
      .get('/api/whatsapp/qr')
      .set(createAdminAuthHeaders());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hasQR: true,
      phase: 'qr_ready',
      connected: false,
      qrCode: 'qr-payload',
      message: '二维码已生成，请使用 WhatsApp 扫描'
    });
    expect(mockEnhancedConnect).not.toHaveBeenCalled();
    expect(ensureConnectedWithLeaseStub).not.toHaveBeenCalled();
    expect(mockMetricInc).not.toHaveBeenCalled();
    expect(mockMetricSet).not.toHaveBeenCalled();
  });


  it('groups/:groupId/members 离线时返回本地群成员快照', async () => {
    const res = await request(app)
      .get('/api/whatsapp/groups/group@g.us/members')
      .set(createAdminAuthHeaders());

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      source: 'cache',
      snapshot: expect.objectContaining({
        groupId: 'group@g.us',
        groupName: '测试群',
        memberCount: 1,
      }),
    }));
    expect(res.body.snapshot.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ jid: '8613800000000@s.whatsapp.net', displayName: '张三' }),
    ]));
  });

  it('overview 在异常模式下仅返回管理员可直接处理的待办项', async () => {
    await withMockedSystemTime('2026-03-30T12:00:00.000Z', async () => {
      db.users.push({
        id: 'u2',
        name: '文文',
        isRead: false,
        unreadDays: 2,
        frozen: false,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      });
      db.checkins.push({
        id: 'rec-locked-1',
        userId: 'u2',
        userName: '文文',
        whatsappId: '8613900000000@s.whatsapp.net',
        chatId: 'group@g.us',
        date: '2026-03-30',
        messageId: 'msg-locked',
        content: '两日读经完成',
        days: 2,
        timestamp: Date.parse('2026-03-30T03:00:00.000Z'),
        autoDetected: true,
        source: 'whatsapp-auto',
        locked: true,
      });
      db.checkins.push({
        id: 'rec-ok-1',
        userId: 'u2',
        userName: '文文',
        whatsappId: '8613900000000@s.whatsapp.net',
        chatId: 'group@g.us',
        date: '2026-03-30',
        messageId: 'msg-mismatch',
        content: '两日读经完成',
        days: 2,
        timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        autoDetected: true,
        source: 'whatsapp-auto',
        locked: false,
      });
      db.noKeywordInbox.push({
        id: 'nok-1',
        type: 'no_keyword',
        groupId: 'group@g.us',
        date: '2026-03-30',
        senderId: '8613888888888@s.whatsapp.net',
        senderName: '候选用户',
        messageId: 'msg-nok',
        summary: '未命中关键词：读经完成啦',
        rawText: '读经完成啦',
        normalizedText: '读经完成啦',
        timestamp: Date.parse('2026-03-30T02:00:00.000Z'),
        status: 'pending',
      });
      db.getWhatsAppMessages = jest.fn(async () => [
        {
          id: 'msg-locked',
          chatId: 'group@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '文文' },
          message: '两日读经完成',
          timestamp: Date.parse('2026-03-30T03:00:00.000Z'),
        },
        {
          id: 'msg-mismatch',
          chatId: 'group@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '文文' },
          message: '两日读经完成',
          timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        },
        {
          id: 'msg-unlinked',
          chatId: 'group@g.us',
          from: { id: '8613999999999@s.whatsapp.net', name: '陌生用户' },
          message: '读经完成',
          timestamp: Date.parse('2026-03-30T05:00:00.000Z'),
        },
        {
          id: 'msg-candidate',
          chatId: 'group@g.us',
          from: { id: '8613777777777@s.whatsapp.net', name: '候选用户' },
          message: '今天已完成',
          timestamp: Date.parse('2026-03-30T06:00:00.000Z'),
        },
      ]);

      const res = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'exceptions', businessDate: '2026-03-30' })
        .set(createAdminAuthHeaders());

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.businessDate).toBe('2026-03-30');
      expect(Array.isArray(res.body.pendingQueue)).toBe(true);
      expect(res.body.pendingQueue.some(item => item.type === 'no_keyword')).toBe(true);
      expect(res.body.pendingQueue.some(item => item.type === 'unlinked_sender')).toBe(true);
      expect(res.body.pendingQueue.every(item => ['no_keyword', 'unlinked_sender'].includes(item.type))).toBe(true);
      expect(res.body.pendingQueue.some(item => item.type === 'needs_review_locked')).toBe(false);
      expect(res.body.pendingQueue.some(item => item.type === 'state_mismatch')).toBe(false);
    });
  });

  it('ignored-senders 会隐藏指定发送者的未绑定排错项', async () => {
    await withMockedSystemTime('2026-03-30T12:00:00.000Z', async () => {
      db.getWhatsAppMessages = jest.fn(async () => [
        {
          id: 'msg-unlinked',
          chatId: 'group@g.us',
          from: { id: '8613999999999@s.whatsapp.net', name: '陌生用户' },
          message: '读经完成',
          timestamp: Date.parse('2026-03-30T05:00:00.000Z'),
        },
      ]);

      const ignoreRes = await request(app)
        .post('/api/whatsapp/auto-checkin/ignored-senders')
        .set(createAdminAuthHeaders())
        .send({
          groupId: 'group@g.us',
          senderJid: '8613999999999@s.whatsapp.net',
          displayName: '陌生用户',
        });

      expect(ignoreRes.status).toBe(200);
      expect(ignoreRes.body.success).toBe(true);
      expect(db.autoCheckinConfig.ignoredSenders).toEqual([
        expect.objectContaining({
          groupId: 'group@g.us',
          senderJid: '8613999999999@s.whatsapp.net',
        }),
      ]);

      const overviewRes = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'exceptions', businessDate: '2026-03-30' })
        .set(createAdminAuthHeaders());

      expect(overviewRes.status).toBe(200);
      expect(overviewRes.body.pendingQueue.some(item =>
        item.type === 'unlinked_sender' && item.senderId === '8613999999999@s.whatsapp.net'
      )).toBe(false);

      const unignoreRes = await request(app)
        .delete('/api/whatsapp/auto-checkin/ignored-senders')
        .set(createAdminAuthHeaders())
        .send({
          groupId: 'group@g.us',
          senderJid: '8613999999999@s.whatsapp.net',
        });

      expect(unignoreRes.status).toBe(200);
      expect(unignoreRes.body.success).toBe(true);
      expect(db.autoCheckinConfig.ignoredSenders).toEqual([]);

      const restoredOverviewRes = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'exceptions', businessDate: '2026-03-30' })
        .set(createAdminAuthHeaders());

      expect(restoredOverviewRes.status).toBe(200);
      expect(restoredOverviewRes.body.pendingQueue.some(item =>
        item.type === 'unlinked_sender' && item.senderId === '8613999999999@s.whatsapp.net'
      )).toBe(true);
    });
  });

  it('overview 不再把状态异常暴露为管理员审查项', async () => {
    await withMockedSystemTime('2026-03-30T12:00:00.000Z', async () => {
      db.autoCheckinConfig.adminReviewKeywords = ['补读完成'];
      db.autoCheckinConfig.adminReviewMinDays = 99;
      db.users.push({
        id: 'u2',
        name: '文文',
        isRead: false,
        unreadDays: 2,
        frozen: false,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      });
      db.getWhatsAppMessages = jest.fn(async () => [
        {
          id: 'msg-mismatch',
          chatId: 'group@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '文文' },
          message: '两日读经完成',
          timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        },
      ]);
      db.checkins.push({
        id: 'rec-mismatch',
        userId: 'u2',
        userName: '文文',
        whatsappId: '8613900000000@s.whatsapp.net',
        chatId: 'group@g.us',
        date: '2026-03-30',
        messageId: 'msg-mismatch',
        content: '两日读经完成',
        days: 2,
        timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        autoDetected: true,
        source: 'whatsapp-auto',
        locked: false,
      });

      const res = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'exceptions', businessDate: '2026-03-30' })
        .set(createAdminAuthHeaders());

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.pendingQueue.some(item => item.type === 'state_mismatch')).toBe(false);
    });
  });

  it('前端卡片人工裁定后的最终状态仍不会出现在待处理队列', async () => {
    await withMockedSystemTime('2026-03-30T12:00:00.000Z', async () => {
      db.autoCheckinConfig.adminReviewKeywords = ['补读完成'];
      db.autoCheckinConfig.adminReviewMinDays = 99;
      db.users.push({
        id: 'u2',
        name: '林宏',
        isRead: false,
        unreadDays: 2,
        frozen: false,
        whatsapp_contact_id: '8613900000011@s.whatsapp.net',
      });
      db.stateEvents.push({
        id: 'evt-final',
        userId: 'u2',
        action: 'legacy_snapshot',
        source: 'admin_card',
        businessDate: '2026-03-30',
        state: {
          isRead: false,
          unreadDays: 2,
          frozen: false,
        },
        final: true,
        timestamp: Date.parse('2026-03-30T05:00:00.000Z'),
        createdAt: new Date('2026-03-30T05:00:00.000Z').toISOString(),
      });
      db.getWhatsAppMessages = jest.fn(async () => [
        {
          id: 'msg-manual-final',
          chatId: 'group@g.us',
          from: { id: '8613900000011@s.whatsapp.net', name: '林宏' },
          message: '读经完成',
          timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        },
      ]);
      db.checkins.push({
        id: 'rec-manual-final',
        userId: 'u2',
        userName: '林宏',
        whatsappId: '8613900000011@s.whatsapp.net',
        chatId: 'group@g.us',
        date: '2026-03-30',
        messageId: 'msg-manual-final',
        content: '读经完成',
        days: 1,
        timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        autoDetected: true,
        source: 'whatsapp-auto',
        locked: false,
      });

      const res = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'exceptions', businessDate: '2026-03-30' })
        .set(createAdminAuthHeaders());

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.pendingQueue.some(item => item.type === 'state_mismatch' && item.userId === 'u2')).toBe(false);
    });
  });

  it('overview 不再把冻结用户状态差异暴露为审查项', async () => {
    await withMockedSystemTime('2026-03-30T12:00:00.000Z', async () => {
      db.autoCheckinConfig.adminReviewKeywords = ['补读完成'];
      db.autoCheckinConfig.adminReviewMinDays = 99;
      db.users.push({
        id: 'u2',
        name: '冻结成员',
        isRead: false,
        unreadDays: 7,
        frozen: true,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      });
      db.getWhatsAppMessages = jest.fn(async () => [
        {
          id: 'msg-frozen',
          chatId: 'group@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '冻结成员' },
          message: '读经完成',
          timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        },
      ]);
      db.checkins.push({
        id: 'rec-frozen',
        userId: 'u2',
        userName: '冻结成员',
        whatsappId: '8613900000000@s.whatsapp.net',
        chatId: 'group@g.us',
        date: '2026-03-30',
        messageId: 'msg-frozen',
        content: '读经完成',
        days: 1,
        timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        autoDetected: true,
        source: 'whatsapp-auto',
        locked: false,
      });

      const res = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'exceptions', businessDate: '2026-03-30' })
        .set(createAdminAuthHeaders());

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.pendingQueue.some(item => item.type === 'state_mismatch')).toBe(false);
    });
  });

  it('overview 在全量审核模式下返回 auto_success 条目', async () => {
    await withMockedSystemTime('2026-03-30T12:00:00.000Z', async () => {
      db.users.push({
        id: 'u2',
        name: '文文',
        isRead: false,
        unreadDays: 1,
        frozen: false,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      });
      db.getWhatsAppMessages = jest.fn(async () => [
        {
          id: 'msg-success',
          chatId: 'group@g.us',
          from: { id: '8613900000000@s.whatsapp.net', name: '文文' },
          message: '读经完成',
          timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        },
      ]);
      db.checkins.push({
        id: 'rec-success',
        userId: 'u2',
        userName: '文文',
        whatsappId: '8613900000000@s.whatsapp.net',
        chatId: 'group@g.us',
        date: '2026-03-30',
        messageId: 'msg-success',
        content: '读经完成',
        days: 1,
        timestamp: Date.parse('2026-03-30T04:00:00.000Z'),
        autoDetected: true,
        source: 'whatsapp-auto',
        locked: false,
      });

      const res = await request(app)
        .get('/api/whatsapp/auto-checkin/overview')
        .query({ groupIds: 'group@g.us', mode: 'all', businessDate: '2026-03-30' })
        .set(createAdminAuthHeaders());

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.ledger)).toBe(true);
      expect(res.body.ledger.some(item => item.type === 'auto_success')).toBe(true);
    });
  });

  it('groups/:groupId/sync-members 在线时返回实时同步结果', async () => {
    mockEnhancedIsConnected.mockReturnValue(true);
    mockEnhancedSyncGroupMembers.mockResolvedValue({
      groupId: 'group@g.us',
      groupName: '测试群',
      syncedAt: '2026-03-11T00:00:00.000Z',
      memberCount: 2,
      members: [
        { jid: '8613800000000@s.whatsapp.net', displayName: '张三' },
        { jid: '8613900000000@s.whatsapp.net', displayName: '李四' },
      ],
    });

    const res = await request(app)
      .post('/api/whatsapp/groups/group@g.us/sync-members')
      .set(createAdminAuthHeaders())
      .send({});

    expect(res.status).toBe(200);
    expect(mockEnhancedSyncGroupMembers).toHaveBeenCalledWith('group@g.us');
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      message: '群成员同步成功',
      snapshot: expect.objectContaining({
        groupId: 'group@g.us',
        memberCount: 2,
      }),
    }));
  });

  it('groups/:groupId/members/:jid/mark-devotional 可新建读经用户并双写联系人', async () => {
    db.groupSnapshots.set('group@g.us', {
      groupId: 'group@g.us',
      groupName: '测试群',
      syncedAt: '2026-03-10T00:00:00.000Z',
      memberCount: 2,
      members: [
        ...db.groupSnapshots.get('group@g.us').members,
        {
          jid: '8613900000000@s.whatsapp.net',
          displayName: '李四',
          notify: '李四',
          pushName: '李四',
          phone: '8613900000000',
          isAdmin: false,
          isSuperAdmin: false,
          lastSeenAt: '2026-03-10T00:00:00.000Z',
          source: 'cache',
        },
      ],
    });

    const res = await request(app)
      .post('/api/whatsapp/groups/group@g.us/members/8613900000000%40s.whatsapp.net/mark-devotional')
      .set(createAdminAuthHeaders())
      .send({ displayName: '李四' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      message: '已将群成员标记为读经用户',
      user: expect.objectContaining({
        id: 'u2',
        name: '李四',
        isDevotionalUser: true,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
        primaryGroupId: 'group@g.us',
      }),
      member: expect.objectContaining({
        jid: '8613900000000@s.whatsapp.net',
        displayName: '李四',
      }),
    }));
    expect(db.users).toHaveLength(2);
    expect(db.contacts).toHaveLength(1);
    expect(db.contacts[0]).toEqual(expect.objectContaining({
      linkedUserIds: ['u2'],
    }));
    expect(mockEnhancedLinkReadingUser).not.toHaveBeenCalled();
  });

  it('groups/:groupId/members/:jid/mark-devotional 可关联到现有读经用户', async () => {
    db.groupSnapshots.set('group@g.us', {
      groupId: 'group@g.us',
      groupName: '测试群',
      syncedAt: '2026-03-10T00:00:00.000Z',
      memberCount: 2,
      members: [
        ...db.groupSnapshots.get('group@g.us').members,
        {
          jid: '8613900000000@s.whatsapp.net',
          displayName: '李四',
          notify: '李四',
          pushName: '李四',
          phone: '8613900000000',
          isAdmin: false,
          isSuperAdmin: false,
          lastSeenAt: '2026-03-10T00:00:00.000Z',
          source: 'cache',
        },
      ],
    });

    const res = await request(app)
      .post('/api/whatsapp/groups/group@g.us/members/8613900000000%40s.whatsapp.net/mark-devotional')
      .set(createAdminAuthHeaders())
      .send({ userId: 'u1' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      message: '已将群成员标记到现有读经用户',
      user: expect.objectContaining({
        id: 'u1',
        isDevotionalUser: true,
        whatsapp_contact_id: '8613900000000@s.whatsapp.net',
        primaryGroupId: 'group@g.us',
      }),
      member: expect.objectContaining({
        jid: '8613900000000@s.whatsapp.net',
        displayName: '李四',
      }),
    }));
    expect(db.contacts).toHaveLength(1);
    expect(db.contacts[0]).toEqual(expect.objectContaining({
      linkedUserIds: ['u1'],
    }));
  });

  it('daily-plan 默认日期在上海午夜跨年后立即使用新业务日', async () => {
    db.getBibleReadingPlan = jest.fn(async date => ({ id: date, content: '读经计划' }));
    db.getSaintCalendar = jest.fn(async date => ({ id: date, content: '圣徒日历' }));
    app = createApp(db, {
      timezone: 'Asia/Shanghai',
      now: () => new Date('2025-12-31T16:00:00.000Z'),
    });

    const res = await request(app)
      .get('/api/daily-plan')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(db.getBibleReadingPlan).toHaveBeenCalledWith('2026-01-01');
    expect(db.getSaintCalendar).toHaveBeenCalledWith('2026-01-01');
    expect(res.body).toEqual({
      readingPlan: { id: '2026-01-01', content: '读经计划' },
      saintCalendar: { id: '2026-01-01', content: '圣徒日历' },
    });
  });

  it.each(['2026-02-29', '2026-2-28', 'not-a-date'])('daily-plan 拒绝非严格真实日期 %s', async date => {
    db.getBibleReadingPlan = jest.fn();
    db.getSaintCalendar = jest.fn();

    const res = await request(app)
      .get('/api/daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ date });

    expect(res.status).toBe(400);
    expect(res.body).toEqual(expect.objectContaining({
      success: false,
      code: 'INVALID_DAILY_CONTENT_DATE',
    }));
    expect(db.getBibleReadingPlan).not.toHaveBeenCalled();
    expect(db.getSaintCalendar).not.toHaveBeenCalled();
  });

  it('daily-plan 拒绝非法 type 和显式非法 bookKey，不得静默回退 active 书籍', async () => {
    db.getBibleReadingPlan = jest.fn();
    db.getSaintCalendar = jest.fn();
    db.getDevotionalCalendarByBook = jest.fn();

    const invalidType = await request(app)
      .get('/api/daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ type: 'unknown', date: '2026-03-11' });
    expect(invalidType.status).toBe(400);
    expect(invalidType.body.code).toBe('INVALID_DAILY_CONTENT_TYPE');

    const invalidBook = await request(app)
      .get('/api/daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ type: 'calendar', date: '2026-03-11', bookKey: '../kuangye' });
    expect(invalidBook.status).toBe(400);
    expect(invalidBook.body.code).toBe('INVALID_BOOK_KEY');
    expect(db.getBibleReadingPlan).not.toHaveBeenCalled();
    expect(db.getSaintCalendar).not.toHaveBeenCalled();
    expect(db.getDevotionalCalendarByBook).not.toHaveBeenCalled();
  });

  it('daily-plan 组合查询两项都缺失时返回 404 而不是 truthy 空对象', async () => {
    db.getBibleReadingPlan = jest.fn(async () => null);
    db.getSaintCalendar = jest.fn(async () => null);

    const res = await request(app)
      .get('/api/daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ date: '2026-03-11' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: '未找到指定日期内容' });
  });

  it('admin/week-plan 使用安全日期运算跨年生成连续七天并拒绝无效起始日', async () => {
    db.getBibleReadingPlan = jest.fn(async date => ({ id: date, content: date }));

    const valid = await request(app)
      .post('/api/admin/week-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ startDate: '2026-12-29' });

    expect(valid.status).toBe(200);
    expect(db.getBibleReadingPlan.mock.calls.map(([date]) => date)).toEqual([
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
    ]);
    expect(valid.body.count).toBe(7);

    db.getBibleReadingPlan.mockClear();
    const invalid = await request(app)
      .post('/api/admin/week-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ startDate: '2026-02-29' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_WEEK_PLAN_START_DATE');
    expect(db.getBibleReadingPlan).not.toHaveBeenCalled();
  });

  it('daily-plan 按 bookKey 查询圣徒日历时走按书读取函数', async () => {
    db.getDevotionalCalendarByBook = jest.fn(async () => ({ id: '2026-03-11', content: '荒漠甘泉内容' }));

    const res = await request(app)
      .get('/api/daily-plan')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ type: 'calendar', date: '2026-03-11', bookKey: ' KuangYe ' });

    expect(res.status).toBe(200);
    expect(db.getDevotionalCalendarByBook).toHaveBeenCalledWith('2026-03-11', 'kuangye');
    expect(res.body).toEqual(expect.objectContaining({
      id: '2026-03-11',
      content: '荒漠甘泉内容',
    }));
  });

  it.each(['bible-reading-plan', 'saint-calendar'])('admin/content %s 拒绝非真实严格日期', async type => {
    db.getBibleReadingPlan = jest.fn();
    db.getSaintCalendar = jest.fn();

    const res = await request(app)
      .get('/api/admin/content')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ type, date: '2026-02-29' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_DAILY_CONTENT_DATE');
    expect(db.getBibleReadingPlan).not.toHaveBeenCalled();
    expect(db.getSaintCalendar).not.toHaveBeenCalled();
  });

  it('admin/content saint-calendar 拒绝非法显式 bookKey，合法 key 才按书查询', async () => {
    db.getSaintCalendar = jest.fn(async () => ({ id: '2026-03-11', content: '按书内容' }));

    const invalid = await request(app)
      .get('/api/admin/content')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ type: 'saint-calendar', date: '2026-03-11', bookKey: '../kuangye' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_BOOK_KEY');
    expect(db.getSaintCalendar).not.toHaveBeenCalled();

    const valid = await request(app)
      .get('/api/admin/content')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ type: 'saint-calendar', date: '2026-03-11', bookKey: ' KuangYe ' });
    expect(valid.status).toBe(200);
    expect(db.getSaintCalendar).toHaveBeenCalledWith('2026-03-11', { bookKey: 'kuangye' });
  });

  it.each([
    ['bible-reading-plan', 'getBibleReadingPlan'],
    ['saint-calendar', 'getSaintCalendar'],
  ])('admin/content %s 未命中时返回 404 而不是 200 空对象', async (type, method) => {
    db[method] = jest.fn(async () => null);

    const res = await request(app)
      .get('/api/admin/content')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ type, date: '2026-03-11' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: '未找到指定日期内容' });
  });

  it('admin/devotional-books/import 支持 text 文本导入并透传元信息', async () => {
    db.saveDevotionalCalendar = jest.fn(async (_bookKey, items) => ({
      bookKey: 'kuangye',
      file: 'kuangye-calendar.json',
      added: items.length,
      updated: 0,
      skipped: 0,
      total: items.length,
      parsed: items.length,
      rejected: 0,
      duplicates: 0,
      authoritySynced: true,
      authorityTotal: items.length,
    }));

    const res = await request(app)
      .post('/api/admin/devotional-books/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bookKey: ' KuangYe ',
        text: '3月11日\n今日内容A',
        defaultYear: 2026,
        name: '荒漠甘泉',
        file: 'kuangye-calendar.json',
      });

    expect(res.status).toBe(200);
    expect(db.saveDevotionalCalendar).toHaveBeenCalledTimes(1);

    const [bookKeyArg, itemsArg, optionsArg] = db.saveDevotionalCalendar.mock.calls[0];
    expect(bookKeyArg).toBe('kuangye');
    expect(Array.isArray(itemsArg)).toBe(true);
    expect(itemsArg.length).toBe(1);
    expect(itemsArg[0]).toEqual(expect.objectContaining({
      id: '2026-03-11',
      date: '2026-03-11',
      content: '3月11日\n今日内容A',
    }));
    expect(optionsArg).toEqual(expect.objectContaining({
      defaultYear: 2026,
      name: '荒漠甘泉',
      file: 'kuangye-calendar.json',
    }));
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      bookKey: 'kuangye',
      added: 1,
      total: 1,
    }));
  });

  it('admin/devotional-books/:bookKey/calendar 按日期读取指定书籍内容时走按书读取函数', async () => {
    db.getDevotionalCalendarByBook = jest.fn(async () => ({ id: '2026-03-11', content: '指定书籍内容' }));

    const res = await request(app)
      .get('/api/admin/devotional-books/kuangye/calendar')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ date: '2026-03-11' });

    expect(res.status).toBe(200);
    expect(db.getDevotionalCalendarByBook).toHaveBeenCalledWith('2026-03-11', 'kuangye');
    expect(res.body).toEqual(expect.objectContaining({
      id: '2026-03-11',
      content: '指定书籍内容',
    }));
  });
});
