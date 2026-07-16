import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import cors from 'cors';

const mockSendStatistics = jest.fn();
const mockSendStatisticsBatch = jest.fn();

jest.unstable_mockModule('../../../backend/services/whatsapp/messaging.js', () => ({
  sendStatistics: mockSendStatistics,
  sendStatisticsBatch: mockSendStatisticsBatch,
}));

const { buildStatisticsRouter } = await import('../../../backend/routes/statistics.js');
const { buildStatistics: buildStatisticsActual } = await import('../../../backend/domain/reporting/statistics-service.js');
const { signTokens } = await import('../../../backend/auth/jwt.js');

function createToken(role = 'admin') {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
}

function createApp({ getWhatsAppService, dbOverrides = {}, buildStatisticsImpl } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const db = {
    getUsers: jest.fn(async () => [
      { id: 1, username: 'alice', completed: 10 },
      { id: 2, username: 'bob', completed: 8 }
    ]),
    listGroupMemberSnapshots: jest.fn(async () => []),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [], groupColors: {} })),
    getGroupMemberSnapshot: jest.fn(async () => null),
    ...dbOverrides
  };

  const buildStatistics = jest.fn(buildStatisticsImpl || (() => ({
    text: '统计内容',
    summary: { totalUsers: 2, remindableUsers: 0, mentionableUsers: 0, textOnlyUsers: 0 },
    breakdown: [],
    reminderUsers: [],
    mentionableUsers: [],
    textOnlyUsers: [],
    generatedAt: new Date().toISOString()
  })));

  const metrics = {
    whatsappMessagesSent: { inc: jest.fn() },
    getMetrics: jest.fn(async () => 'ok')
  };

  app.use('/api', buildStatisticsRouter({ db, buildStatistics, metrics, getWhatsAppService }));

  app.use((error, req, res, _next) => {
    res.status(error?.statusCode || 500).json({
      error: error?.message || '鍐呴儴閿欒',
      code: error?.code
    });
  });

  return { app, db, buildStatistics, metrics };
}

describe('GET /api/group-tabs', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('只返回 monitoredGroups 白名单内的群组、映射与颜色', async () => {
    const { app } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [
          { id: 'u-1', whatsapp_contact_id: 'alice@s.whatsapp.net' },
          { id: 'u-2', whatsapp_contact_id: 'bob@s.whatsapp.net', primaryGroupId: 'g2@g.us' },
          { id: 'u-3', whatsapp_contact_id: 'charlie@s.whatsapp.net', primaryGroupId: 'g3@g.us' },
          { id: 'u-4', whatsapp_contact_id: 'david@s.whatsapp.net' }
        ]),
        listGroupMemberSnapshots: jest.fn(async () => [
          {
            groupId: 'g1@g.us',
            groupName: '群组一',
            members: [{ jid: 'alice@s.whatsapp.net' }, { jid: 'nobody@s.whatsapp.net' }]
          },
          {
            groupId: 'g2@g.us',
            groupName: '群组二',
            members: [{ jid: 'someone@s.whatsapp.net' }]
          },
          {
            groupId: 'g4@g.us',
            groupName: '群组四',
            members: [{ jid: 'david@s.whatsapp.net' }]
          }
        ]),
        getAutoCheckinConfig: jest.fn(async () => ({
          monitoredGroups: ['g1@g.us', 'g2@g.us'],
          groupColors: {
            'g1@g.us': '#a855f7',
            'g2@g.us': '#2563eb',
            'g4@g.us': '#94a3b8'
          }
        }))
      }
    });

    const res = await request(app)
      .get('/api/group-tabs')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      groups: [
        { groupId: 'g1@g.us', groupName: '群组一', userIds: ['u-1'] },
        { groupId: 'g2@g.us', groupName: '群组二', userIds: ['u-2'] }
      ],
      userGroupMap: {
        'u-1': ['g1@g.us'],
        'u-2': ['g2@g.us']
      },
      groupColors: {
        'g1@g.us': '#a855f7',
        'g2@g.us': '#2563eb'
      },
      ungroupedUserIds: []
    });
  });

  it('monitoredGroups 为空时返回空结果而不是泄露全量群组', async () => {
    const { app } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [
          { id: 'u-1', whatsapp_contact_id: 'alice@s.whatsapp.net', primaryGroupId: 'g1@g.us' }
        ]),
        listGroupMemberSnapshots: jest.fn(async () => [
          {
            groupId: 'g1@g.us',
            groupName: '群组一',
            members: [{ jid: 'alice@s.whatsapp.net' }]
          }
        ]),
        getAutoCheckinConfig: jest.fn(async () => ({
          monitoredGroups: [],
          groupColors: { 'g1@g.us': '#a855f7' }
        }))
      }
    });

    const res = await request(app)
      .get('/api/group-tabs')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      groups: [],
      userGroupMap: {},
      groupColors: {},
      ungroupedUserIds: []
    });
  });

  it('返回无 WhatsApp 且未指定 primaryGroupId 的未分组用户列表', async () => {
    const { app } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [
          { id: 'u-1', name: '在熙', whatsapp_contact_id: null, primaryGroupId: null },
          { id: 'u-2', name: '唯牧', whatsapp_contact_id: null },
          { id: 'u-3', name: '家长', whatsapp_contact_id: 'parent@s.whatsapp.net', primaryGroupId: 'g1@g.us' }
        ]),
        listGroupMemberSnapshots: jest.fn(async () => [
          {
            groupId: 'g1@g.us',
            groupName: '群组一',
            members: [{ jid: 'parent@s.whatsapp.net' }]
          }
        ]),
        getAutoCheckinConfig: jest.fn(async () => ({
          monitoredGroups: ['g1@g.us'],
          groupColors: { 'g1@g.us': '#a855f7' }
        }))
      }
    });

    const res = await request(app)
      .get('/api/group-tabs')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      groups: [
        { groupId: 'g1@g.us', groupName: '群组一', userIds: ['u-3'] }
      ],
      userGroupMap: {
        'u-3': ['g1@g.us']
      },
      groupColors: {
        'g1@g.us': '#a855f7'
      },
      ungroupedUserIds: ['u-1', 'u-2']
    });
    expect(res.body.userGroupMap['u-1']).toBeUndefined();
    expect(res.body.userGroupMap['u-2']).toBeUndefined();
    expect(res.body.groups[0].userIds).not.toContain('u-1');
    expect(res.body.groups[0].userIds).not.toContain('u-2');
    expect(res.body.ungroupedUserIds).toEqual(['u-1', 'u-2']);
    expect(res.body.ungroupedUserIds).not.toContain('u-3');
    expect(res.body.groups).toHaveLength(1);
  });

  it('重叠成员只归属到监控顺序中的首个群组', async () => {
    const { app } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [
          { id: 'u-1', name: '重叠成员', whatsapp_contact_id: 'shared@s.whatsapp.net' },
          { id: 'u-2', name: '唯一成员', whatsapp_contact_id: 'only-b@s.whatsapp.net' }
        ]),
        listGroupMemberSnapshots: jest.fn(async () => [
          {
            groupId: 'g-a@g.us',
            groupName: '甲组',
            members: [{ jid: 'shared@s.whatsapp.net' }]
          },
          {
            groupId: 'g-b@g.us',
            groupName: '乙组',
            members: [{ jid: 'shared@s.whatsapp.net' }, { jid: 'only-b@s.whatsapp.net' }]
          }
        ]),
        getAutoCheckinConfig: jest.fn(async () => ({
          monitoredGroups: ['g-a@g.us', 'g-b@g.us'],
          groupColors: {}
        }))
      }
    });

    const res = await request(app)
      .get('/api/group-tabs')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.userGroupMap).toEqual({
      'u-1': ['g-a@g.us'],
      'u-2': ['g-b@g.us']
    });
    expect(res.body.groups).toEqual([
      { groupId: 'g-a@g.us', groupName: '甲组', userIds: ['u-1'] },
      { groupId: 'g-b@g.us', groupName: '乙组', userIds: ['u-2'] }
    ]);
  });
});

describe('GET /api/statistics-preview', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
    mockSendStatistics.mockReset().mockResolvedValue({ status: 1 });
  });

  it('validates groupId presence', async () => {
    const { app } = createApp();
    const res = await request(app)
      .get('/api/statistics-preview')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('必须提供 groupId');
  });

  it('prefers live-or-cache group members when WhatsApp service is available', async () => {
    const liveSnapshot = {
      groupId: 'g@g.us',
      groupName: '晨祷群',
      syncedAt: '2026-03-14T08:00:00.000Z',
      members: [{ jid: 'alice@s.whatsapp.net' }]
    };
    const getWhatsAppService = jest.fn(async () => ({
      getGroupMembers: jest.fn(async () => liveSnapshot)
    }));
    const statisticsResult = {
      text: '馃搳 *璇荤粡鎻愰啋*\n\n@alice 浠婃棩鏈',
      summary: { totalUsers: 2, remindableUsers: 1, mentionableUsers: 1, textOnlyUsers: 0 },
      breakdown: [{ days: 1, count: 1, mentionableCount: 1, textOnlyCount: 0, names: ['alice'], labels: ['@alice'] }],
      reminderUsers: [{ userId: 1, name: 'alice', mentionJid: 'alice@s.whatsapp.net', textLabel: '@alice', canMention: true }],
      mentionableUsers: [{ userId: 1, name: 'alice', mentionJid: 'alice@s.whatsapp.net', textLabel: '@alice', canMention: true }],
      textOnlyUsers: [],
      generatedAt: '2026-03-14T08:01:00.000Z'
    };
    const { app, buildStatistics, db } = createApp({
      getWhatsAppService,
      buildStatisticsImpl: () => statisticsResult
    });

    const res = await request(app)
      .get('/api/statistics-preview')
      .query({ groupId: 'g@g.us' })
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(getWhatsAppService).toHaveBeenCalled();
    expect(db.getGroupMemberSnapshot).not.toHaveBeenCalled();
    expect(buildStatistics).toHaveBeenCalledWith(
      expect.any(Array),
      { groupMembers: liveSnapshot.members }
    );
    expect(res.body).toMatchObject({
      groupId: 'g@g.us',
      source: 'live-or-cache',
      snapshot: {
        groupId: 'g@g.us',
        groupName: '晨祷群',
        syncedAt: '2026-03-14T08:00:00.000Z',
        memberCount: 1
      },
      text: statisticsResult.text,
      summary: statisticsResult.summary,
      mentionableUsers: statisticsResult.mentionableUsers,
      textOnlyUsers: statisticsResult.textOnlyUsers
    });
  });

  it('falls back to snapshot members when live service is unavailable', async () => {
    const snapshot = {
      groupId: 'g@g.us',
      subject: '晚祷群',
      syncedAt: '2026-03-13T20:00:00.000Z',
      members: [{ jid: 'bob@s.whatsapp.net' }]
    };
    const getWhatsAppService = jest.fn(async () => ({
      getGroupMembers: jest.fn(async () => {
        throw new Error('service unavailable');
      })
    }));
    const { app, buildStatistics, db } = createApp({
      getWhatsAppService,
      dbOverrides: {
        getGroupMemberSnapshot: jest.fn(async () => snapshot)
      },
      buildStatisticsImpl: () => ({
        text: '📳 *读经提醒*\n\n@bob 2日未读',
        summary: { totalUsers: 2, remindableUsers: 1, mentionableUsers: 0, textOnlyUsers: 1 },
        breakdown: [{ days: 2, count: 1, mentionableCount: 0, textOnlyCount: 1, names: ['bob'], labels: ['@bob'] }],
        reminderUsers: [{ userId: 2, name: 'bob', mentionJid: null, textLabel: '@bob', canMention: false }],
        mentionableUsers: [],
        textOnlyUsers: [{ userId: 2, name: 'bob', mentionJid: null, textLabel: '@bob', canMention: false }],
        generatedAt: '2026-03-14T08:02:00.000Z'
      })
    });

    const res = await request(app)
      .get('/api/statistics-preview')
      .query({ groupId: 'g@g.us' })
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(db.getGroupMemberSnapshot).toHaveBeenCalledWith('g@g.us');
    expect(buildStatistics).toHaveBeenCalledWith(
      expect.any(Array),
      { groupMembers: snapshot.members }
    );
    expect(res.body.source).toBe('snapshot');
    expect(res.body.snapshot.groupName).toBe('晚祷群');
    expect(res.body.textOnlyUsers).toEqual([
      { userId: 2, name: 'bob', mentionJid: null, textLabel: '@bob', canMention: false }
    ]);
  });

  it('预览与真实过滤使用同一归属口径，重叠成员只计入首个监控群组', async () => {
    const groupSnapshots = [
      {
        groupId: 'g-b@g.us',
        groupName: '乙组',
        members: [
          { jid: '226297615757551@lid' },
          { jid: '8613800000000@s.whatsapp.net' },
        ],
      },
      {
        groupId: 'g-a@g.us',
        groupName: '甲组',
        members: [{ jid: '226297615757551@lid' }],
      },
    ];
    const { app } = createApp({
      dbOverrides: {
        getUsers: jest.fn(async () => [
          {
            id: 'u-1',
            name: '重叠成员',
            whatsapp_lid: '226297615757551@lid',
            unreadDays: 1,
            isRead: false,
          },
          {
            id: 'u-2',
            name: '乙组成员',
            whatsapp_contact_id: '8613800000000@s.whatsapp.net',
            unreadDays: 1,
            isRead: false,
          }
        ]),
        listGroupMemberSnapshots: jest.fn(async () => groupSnapshots),
        getGroupMemberSnapshot: jest.fn(async groupId => (
          groupSnapshots.find(snapshot => snapshot.groupId === groupId) || null
        )),
        getAutoCheckinConfig: jest.fn(async () => ({
          monitoredGroups: ['g-a@g.us', 'g-b@g.us'],
          groupColors: {}
        }))
      },
      buildStatisticsImpl: buildStatisticsActual
    });

    const resA = await request(app)
      .get('/api/statistics-preview')
      .query({ groupId: 'g-a@g.us' })
      .set('Authorization', `Bearer ${createToken('assistant')}`);
    const resB = await request(app)
      .get('/api/statistics-preview')
      .query({ groupId: 'g-b@g.us' })
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(resA.body.summary.totalUsers).toBe(1);
    expect(resA.body.mentionableUsers.map(user => user.mentionJid)).toEqual([
      '226297615757551@lid',
    ]);
    expect(resB.body.summary.totalUsers).toBe(1);
    expect(resB.body.mentionableUsers.map(user => user.mentionJid)).toEqual([
      '8613800000000@s.whatsapp.net',
    ]);
    expect(resB.body.text).not.toContain('@226297615757551');
  });
});

describe('POST /api/statistics-to-channel', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';

    mockSendStatistics.mockReset().mockResolvedValue({ status: 1 });
  });

  it('requires auth header', async () => {
    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(401);
  });

  it('validates groupId presence', async () => {
    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('必须提供 groupId');
  });

  it('rejects custom stats so frontend cannot send machine mention text', async () => {
    const { app, metrics } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupId: 'g@g.us', customStats: '@8613800000000\nToday unread' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('\u7edf\u8ba1\u53d1\u9001\u5df2\u7edf\u4e00\u7531\u540e\u7aef\u751f\u6210\uff0c\u4e0d\u5141\u8bb8\u524d\u7aef\u4f20\u5165\u81ea\u5b9a\u4e49\u7edf\u8ba1\u6587\u672c');
    expect(mockSendStatistics).not.toHaveBeenCalled();
    expect(metrics.whatsappMessagesSent.inc).not.toHaveBeenCalled();
  });

  it('allows assistant tokens and delegates official stats generation by groupId only', async () => {
    const { app, db, buildStatistics, metrics } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(200);
    expect(mockSendStatistics).toHaveBeenCalledWith({
      groupId: 'g@g.us'
    });
    expect(db.getUsers).not.toHaveBeenCalled();
    expect(buildStatistics).not.toHaveBeenCalled();
    expect(metrics.whatsappMessagesSent.inc).toHaveBeenCalledWith({ result: 'success' });
  });

  it('returns 503 for WHATSAPP_NOT_READY_FOR_SEND errors', async () => {
    const error = new Error('发送前连接不可用');
    error.code = 'WHATSAPP_NOT_READY_FOR_SEND';
    error.phase = 'connect';
    mockSendStatistics.mockRejectedValueOnce(error);

    const { app, metrics } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(503);
    expect(res.body.error).toBe('发送前连接不可用');
    expect(res.body.phase).toBe('connect');
    expect(metrics.whatsappMessagesSent.inc).toHaveBeenCalledWith({ result: 'failure' });
  });
});

describe('POST /api/statistics-to-channels (批量发送)', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
    mockSendStatisticsBatch.mockReset();
  });

  it('空 groupIds 返回 400', async () => {
    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channels')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupIds: [] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('必须提供非空 groupIds 数组');
  });

  it('非数组 groupIds 返回 400', async () => {
    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channels')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupIds: 'not-array' });

    expect(res.status).toBe(400);
  });

  it('多群批量发送成功', async () => {
    mockSendStatisticsBatch.mockResolvedValueOnce([
      { groupId: 'g1@g.us', success: true },
      { groupId: 'g2@g.us', success: true },
    ]);

    const { app, metrics } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channels')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupIds: ['g1@g.us', 'g2@g.us'] });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.summary).toEqual({ total: 2, success: 2, failed: 0 });
    expect(mockSendStatisticsBatch).toHaveBeenCalledWith({ groupIds: ['g1@g.us', 'g2@g.us'] });
    expect(metrics.whatsappMessagesSent.inc).toHaveBeenCalledWith({ result: 'success' }, 2);
  });

  it('部分群发送失败不影响其它群', async () => {
    mockSendStatisticsBatch.mockResolvedValueOnce([
      { groupId: 'g1@g.us', success: true },
      { groupId: 'g2@g.us', success: false, error: '群组不存在' },
      { groupId: 'g3@g.us', success: true },
    ]);

    const { app, metrics } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channels')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupIds: ['g1@g.us', 'g2@g.us', 'g3@g.us'] });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.summary).toEqual({ total: 3, success: 2, failed: 1 });
    expect(res.body.results[1]).toEqual({ groupId: 'g2@g.us', success: false, error: '群组不存在' });
    expect(metrics.whatsappMessagesSent.inc).toHaveBeenCalledWith({ result: 'success' }, 2);
    expect(metrics.whatsappMessagesSent.inc).toHaveBeenCalledWith({ result: 'failure' }, 1);
  });
});
