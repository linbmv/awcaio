import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { registry, __resetRegistryForTests } from '../../../backend/service-registry.js';

const readJSONMock = jest.fn();
const writeJSONMock = jest.fn();
const reloadMock = jest.fn();
const requireAdminAuthMock = jest.fn((req, res, next) => next());
const requireAssistantAuthMock = jest.fn((req, res, next) => next());
const isInConnectionWindowMock = jest.fn(() => true);
const nextWindowInfoMock = jest.fn(() => ({ start: '03:59' }));
const loggerErrorMock = jest.fn();

jest.unstable_mockModule('../../../backend/middleware/auth.js', () => ({
  requireAdminAuth: requireAdminAuthMock,
  requireAssistantAuth: requireAssistantAuthMock,
}));

jest.unstable_mockModule('../../../backend/data-store.js', () => ({
  readJSON: readJSONMock,
  writeJSON: writeJSONMock,
}));

jest.unstable_mockModule('../../../backend/observability/logger/enhanced.js', () => ({
  default: {
    error: loggerErrorMock,
  }
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-windows.js', () => ({
  isInConnectionWindow: isInConnectionWindowMock,
  nextWindowInfo: nextWindowInfoMock,
}));

const { default: router } = await import('../../../api/scheduled-messages-routes.js');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/scheduled-messages', router);
  app.use((err, req, res, next) => {
    res.status(err.statusCode || 500).json({ error: err.message });
  });
  return app;
}

function createBaseConfig() {
  return {
    broadcastGroups: {
      daily: ['group-1@g.us', 'group-2@g.us']
    },
    messages: [
      {
        id: 'daily-reading-plan',
        enabled: true,
        name: '每日读经计划',
        weekday: '*',
        time: '04:01',
        broadcastGroup: 'daily',
        template: '{READING}',
        variables: { includeDailyPlan: true }
      }
    ],
    templates: []
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  registry.set('messageScheduler', { reload: reloadMock });
  readJSONMock.mockResolvedValue(createBaseConfig());
});

afterEach(() => {
  __resetRegistryForTests();
});

describe('scheduled-messages routes', () => {
  test('GET 返回共享广播群组配置', async () => {
    const app = createApp();

    const response = await request(app).get('/api/scheduled-messages');

    expect(response.status).toBe(200);
    expect(response.body.broadcastGroups).toEqual({
      daily: ['group-1@g.us', 'group-2@g.us']
    });
    expect(requireAssistantAuthMock).toHaveBeenCalled();
  });

  test('PUT scope=broadcast-group-members&action=add 可追加共享群组成员并触发 reload', async () => {
    const app = createApp();

    const response = await request(app)
      .put('/api/scheduled-messages?scope=broadcast-group-members&groupKey=daily&action=add')
      .send({ recipient: 'group-3@g.us' });

    expect(response.status).toBe(200);
    expect(response.body.recipients).toEqual([
      'group-1@g.us',
      'group-2@g.us',
      'group-3@g.us'
    ]);
    expect(writeJSONMock).toHaveBeenCalledWith('data/scheduled-messages.json', expect.objectContaining({
      broadcastGroups: {
        daily: ['group-1@g.us', 'group-2@g.us', 'group-3@g.us']
      }
    }));
    expect(reloadMock).toHaveBeenCalled();
  });

  test('PUT scope=broadcast-group-members&action=remove 可删除共享群组成员', async () => {
    const app = createApp();

    const response = await request(app)
      .put('/api/scheduled-messages?scope=broadcast-group-members&groupKey=daily&action=remove')
      .send({ recipient: 'group-2@g.us' });

    expect(response.status).toBe(200);
    expect(response.body.recipients).toEqual(['group-1@g.us']);
    expect(writeJSONMock).toHaveBeenCalledWith('data/scheduled-messages.json', expect.objectContaining({
      broadcastGroups: {
        daily: ['group-1@g.us']
      }
    }));
  });

  test('POST 创建每日消息时自动绑定 daily 共享群组', async () => {
    const app = createApp();

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send({
        id: 'daily-saint-calendar',
        name: '圣徒日历',
        weekday: '*',
        time: '04:02',
        template: '{SAINT}',
        variables: { includeDailyPlan: true },
        recipients: []
      });

    expect(response.status).toBe(200);
    expect(response.body.message.broadcastGroup).toBe('daily');
    expect(response.body.message.recipients).toBeUndefined();
    expect(writeJSONMock).toHaveBeenCalledWith('data/scheduled-messages.json', expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({
          id: 'daily-saint-calendar',
          broadcastGroup: 'daily'
        })
      ])
    }));
  });

  test('DELETE 正在被消息引用的共享广播群组时返回 400', async () => {
    const app = createApp();

    const response = await request(app)
      .delete('/api/scheduled-messages?scope=broadcast-groups&groupKey=daily');

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('共享广播群组仍被消息引用: daily');
    expect(writeJSONMock).not.toHaveBeenCalled();
  });
});
