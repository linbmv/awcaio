import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { registry, __resetRegistryForTests } from '../../../backend/service-registry.js';

const readJSONMock = jest.fn();
const updateJSONMock = jest.fn();
const reloadMock = jest.fn();
const triggerJobMock = jest.fn();
const requireAdminAuthMock = jest.fn((req, res, next) => next());
const requireAssistantAuthMock = jest.fn((req, res, next) => next());
const isInConnectionWindowMock = jest.fn(() => true);
const nextWindowInfoMock = jest.fn(() => ({ start: '03:59' }));
const loggerErrorMock = jest.fn();
const JSON_NO_CHANGE_MOCK = Symbol('JSON_NO_CHANGE');
let configStore;
let dataStoreQueue;

function cloneJSON(value) {
  return JSON.parse(JSON.stringify(value));
}

jest.unstable_mockModule('../../../backend/middleware/auth.js', () => ({
  requireAdminAuth: requireAdminAuthMock,
  requireAssistantAuth: requireAssistantAuthMock,
}));

jest.unstable_mockModule('../../../backend/data-store.js', () => ({
  JSON_NO_CHANGE: JSON_NO_CHANGE_MOCK,
  readJSON: readJSONMock,
  updateJSON: updateJSONMock,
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
const { default: triggerMessageHandler } = await import('../../../api/trigger-message.js');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/scheduled-messages', router);
  app.post('/api/trigger-message', triggerMessageHandler);
  app.use((err, req, res, _next) => {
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
        timezone: 'Asia/Shanghai',
        broadcastGroup: 'daily',
        template: '{READING}',
        variables: { includeDailyPlan: true }
      }
    ],
    templates: []
  };
}

function createValidMessage(overrides = {}) {
  return {
    id: 'custom-message',
    enabled: false,
    name: '自定义定时消息',
    weekday: 2,
    time: '08:30',
    timezone: 'Asia/Shanghai',
    recipients: ['target@g.us'],
    template: '提醒：{DATE}',
    variables: {},
    ...overrides,
  };
}

function createValidLocalTemplate(overrides = {}) {
  return {
    id: 'weekly-library-template',
    name: '每周聚会模板',
    content: '{DATE} {WEEKDAY} {BOOK} 第{CHAPTER}章',
    weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map(day => ({
      day,
      book: '出埃及记',
      chapter: 20 + day,
    })),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  registry.set('messageScheduler', {
    reload: reloadMock,
    triggerJob: triggerJobMock,
  });
  configStore = createBaseConfig();
  dataStoreQueue = Promise.resolve();
  readJSONMock.mockImplementation(async () => cloneJSON(configStore));
  updateJSONMock.mockImplementation((_path, mutator, { defaultValue } = {}) => {
    const operation = dataStoreQueue.catch(() => {}).then(async () => {
      const current = cloneJSON(configStore ?? defaultValue);
      const next = await mutator(current);
      if (next === JSON_NO_CHANGE_MOCK) {
        return cloneJSON(configStore ?? current);
      }
      configStore = cloneJSON(next);
      return cloneJSON(configStore);
    });
    dataStoreQueue = operation;
    return operation;
  });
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

  test('模板 scope 接受本地 BOOK 契约并以持久化结果响应', async () => {
    const app = createApp();
    const templates = [createValidLocalTemplate()];

    const response = await request(app)
      .put('/api/scheduled-messages?scope=templates')
      .send({ templates });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, templates });
    expect(configStore.templates).toEqual(templates);
  });

  test('模板 scope 拒绝未渲染/未知变量且保持权威配置不变', async () => {
    const app = createApp();
    const before = cloneJSON(configStore);

    const response = await request(app)
      .put('/api/scheduled-messages?scope=templates')
      .send({ templates: [createValidLocalTemplate({ content: '{READING} {UNKNOWN}' })] });

    expect(response.status).toBe(422);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'UNKNOWN_LOCAL_TEMPLATE_PLACEHOLDER' }),
    ]));
    expect(configStore).toEqual(before);
    expect(reloadMock).not.toHaveBeenCalled();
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
    expect(configStore.broadcastGroups).toEqual({
      daily: ['group-1@g.us', 'group-2@g.us', 'group-3@g.us']
    });
    expect(updateJSONMock).toHaveBeenCalledWith(
      'data/scheduled-messages.json',
      expect.any(Function),
      expect.objectContaining({ defaultValue: expect.any(Object) }),
    );
    expect(reloadMock).toHaveBeenCalled();
  });

  test('PUT scope=broadcast-group-members&action=remove 可删除共享群组成员', async () => {
    const app = createApp();

    const response = await request(app)
      .put('/api/scheduled-messages?scope=broadcast-group-members&groupKey=daily&action=remove')
      .send({ recipient: 'group-2@g.us' });

    expect(response.status).toBe(200);
    expect(response.body.recipients).toEqual(['group-1@g.us']);
    expect(configStore.broadcastGroups).toEqual({ daily: ['group-1@g.us'] });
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

    expect(response.status).toBe(201);
    expect(response.body.message.broadcastGroup).toBe('daily');
    expect(response.body.message.recipients).toBeUndefined();
    expect(configStore.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'daily-saint-calendar',
        broadcastGroup: 'daily'
      })
    ]));
  });

  test('DELETE 正在被消息引用的共享广播群组时返回 400', async () => {
    const app = createApp();

    const response = await request(app)
      .delete('/api/scheduled-messages?scope=broadcast-groups&groupKey=daily');

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('共享广播群组仍被消息引用: daily');
    expect(configStore).toEqual(createBaseConfig());
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test('POST 明确返回 201，且 broadcastGroup 会删除陈旧 recipients 副本', async () => {
    const app = createApp();
    const payload = createValidMessage({
      id: 'shared-group-message',
      broadcastGroup: 'daily',
      recipients: ['stale-target@g.us'],
    });

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send(payload);

    expect(response.status).toBe(201);
    expect(response.body.message).toEqual(expect.objectContaining({
      id: 'shared-group-message',
      broadcastGroup: 'daily',
    }));
    expect(response.body.message.recipients).toBeUndefined();
    expect(configStore.messages.find(message => message.id === 'shared-group-message').recipients)
      .toBeUndefined();
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['空白模板', { template: '   ' }, 'INVALID_TEMPLATE'],
    ['非法时间', { time: '99:99' }, 'INVALID_TIME'],
    ['越界 weekday', { weekday: 7 }, 'INVALID_WEEKDAY'],
    ['空目标', { recipients: [] }, 'INVALID_RECIPIENTS'],
    ['未知占位符', { template: '提醒：{UNKNOWN_VALUE}' }, 'UNKNOWN_PLACEHOLDER'],
  ])('POST 拒绝%s并保持配置不变', async (_label, overrides, expectedDetailCode) => {
    const app = createApp();
    const before = cloneJSON(configStore);

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send(createValidMessage(overrides));

    expect(response.status).toBe(422);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      error: '输入校验失败',
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: expectedDetailCode }),
      ]),
    }));
    expect(configStore).toEqual(before);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test.each([
    ['不存在的 startDate', { startDate: '2026-02-29' }, 'INVALID_VARIABLE_START_DATE'],
    ['非正整数 startChapter', { startChapter: 0 }, 'INVALID_VARIABLE_START_CHAPTER'],
    ['负数 sentCount', { sentCount: -1 }, 'INVALID_VARIABLE_SENT_COUNT'],
    ['非安全整数 sentCount', { sentCount: Number.MAX_SAFE_INTEGER + 1 }, 'INVALID_VARIABLE_SENT_COUNT'],
    ['未知 meetingDay', { meetingDay: '周五' }, 'INVALID_VARIABLE_MEETING_DAY'],
  ])('POST 拒绝 variables 中%s且不落盘、不 reload', async (_label, variables, expectedDetailCode) => {
    const app = createApp();
    const before = cloneJSON(configStore);

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send(createValidMessage({ variables }));

    expect(response.status).toBe(422);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: expectedDetailCode }),
    ]));
    expect(configStore).toEqual(before);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test('POST 拒绝重复 ID，且原配置与调度器均不变', async () => {
    const app = createApp();
    const before = cloneJSON(configStore);

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send(createValidMessage({ id: 'daily-reading-plan' }));

    expect(response.status).toBe(422);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'DUPLICATE_ID' }),
    ]));
    expect(configStore).toEqual(before);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test('PUT 拒绝把被引用的共享群组置空，且不落盘、不 reload', async () => {
    const app = createApp();
    const before = cloneJSON(configStore);

    const response = await request(app)
      .put('/api/scheduled-messages?scope=broadcast-groups')
      .send({ broadcastGroups: { daily: [] } });

    expect(response.status).toBe(422);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'EMPTY_BROADCAST_GROUP' }),
    ]));
    expect(configStore).toEqual(before);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test('PUT 消息同样经过权威校验，非法时间返回稳定 422 DTO', async () => {
    const app = createApp();
    const before = cloneJSON(configStore);

    const response = await request(app)
      .put('/api/scheduled-messages?id=daily-reading-plan')
      .send({ time: '99:99' });

    expect(response.status).toBe(422);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_TIME' }),
      ]),
    }));
    expect(configStore).toEqual(before);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test('损坏的持久化 shape 会失败关闭，不被归一化覆盖且不 reload', async () => {
    const app = createApp();
    configStore = {
      messages: { corrupted: true },
      templates: [],
      broadcastGroups: { daily: ['group-1@g.us'] },
    };
    const before = cloneJSON(configStore);

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send(createValidMessage({ id: 'must-not-overwrite-corruption' }));

    expect(response.status).toBe(422);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'messages', code: 'INVALID_MESSAGES' }),
    ]));
    expect(configStore).toEqual(before);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test.each([
    ['id', { id: 'renamed-message' }, 'MESSAGE_ID_IMMUTABLE'],
    ['content', { content: 'legacy content' }, 'CONTENT_FIELD_NOT_SUPPORTED'],
  ])('PUT 禁止修改 %s 字段', async (_field, body, expectedCode) => {
    const app = createApp();

    const response = await request(app)
      .put('/api/scheduled-messages?id=daily-reading-plan')
      .send(body);

    expect(response.status).toBe(400);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      code: expectedCode,
    }));
    expect(updateJSONMock).not.toHaveBeenCalled();
    expect(reloadMock).not.toHaveBeenCalled();
  });

  test('并发 POST 通过同一原子队列保留全部新增消息', async () => {
    const app = createApp();
    const requests = Array.from({ length: 8 }, (_, index) => (
      request(app)
        .post('/api/scheduled-messages')
        .send(createValidMessage({ id: `concurrent-${index}` }))
    ));

    const responses = await Promise.all(requests);

    expect(responses.map(response => response.status)).toEqual(Array(8).fill(201));
    expect(configStore.messages).toHaveLength(9);
    for (let index = 0; index < 8; index += 1) {
      expect(configStore.messages.some(message => message.id === `concurrent-${index}`)).toBe(true);
    }
    expect(reloadMock).toHaveBeenCalledTimes(8);
  });

  test('并发无 ID 创建使用不可碰撞的服务端 ID', async () => {
    const app = createApp();
    const requests = Array.from({ length: 8 }, () => (
      request(app)
        .post('/api/scheduled-messages')
        .send(createValidMessage({ id: undefined }))
    ));

    const responses = await Promise.all(requests);
    const ids = responses.map(response => response.body.message?.id);

    expect(responses.map(response => response.status)).toEqual(Array(8).fill(201));
    expect(ids.every(id => /^msg-[0-9a-f-]{36}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(8);
    expect(configStore.messages).toHaveLength(9);
  });

  test('路由新增与 sentCount 式原子递增并发时互不覆盖', async () => {
    const app = createApp();
    const incrementSentCount = () => updateJSONMock(
      'data/scheduled-messages.json',
      (current) => ({
        ...current,
        messages: current.messages.map(message => (
          message.id === 'daily-reading-plan'
            ? {
                ...message,
                variables: {
                  ...message.variables,
                  sentCount: (message.variables.sentCount || 0) + 1,
                },
              }
            : message
        )),
      }),
      { defaultValue: createBaseConfig() },
    );
    const additions = Array.from({ length: 5 }, (_, index) => (
      request(app)
        .post('/api/scheduled-messages')
        .send(createValidMessage({ id: `route-${index}` }))
    ));
    const increments = Array.from({ length: 5 }, () => incrementSentCount());

    const results = await Promise.all([...additions, ...increments]);

    expect(results.slice(0, additions.length).every(response => response.status === 201)).toBe(true);
    expect(configStore.messages).toHaveLength(6);
    expect(configStore.messages.find(message => message.id === 'daily-reading-plan').variables.sentCount)
      .toBe(5);
  });

  test('reload 失败时仅在版本仍匹配时回滚本次配置', async () => {
    const app = createApp();
    const before = cloneJSON(configStore);
    reloadMock
      .mockRejectedValueOnce(new Error('reload failed'))
      .mockResolvedValueOnce(undefined);

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send(createValidMessage({ id: 'will-rollback' }));

    expect(response.status).toBe(500);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      code: 'SCHEDULER_RELOAD_FAILED',
      rollback: 'restored',
    }));
    expect(configStore).toEqual(before);
    expect(reloadMock).toHaveBeenCalledTimes(2);
  });

  test('reload 失败后的回滚不会覆盖期间发生的 sentCount 更新', async () => {
    const app = createApp();
    reloadMock
      .mockImplementationOnce(async () => {
        await updateJSONMock(
          'data/scheduled-messages.json',
          (current) => ({
            ...current,
            messages: current.messages.map(message => (
              message.id === 'daily-reading-plan'
                ? {
                    ...message,
                    variables: { ...message.variables, sentCount: 1 },
                  }
                : message
            )),
          }),
          { defaultValue: createBaseConfig() },
        );
        throw new Error('reload failed after concurrent update');
      })
      .mockResolvedValueOnce(undefined);

    const response = await request(app)
      .post('/api/scheduled-messages')
      .send(createValidMessage({ id: 'kept-due-to-new-version' }));

    expect(response.status).toBe(500);
    expect(response.body.rollback).toBe('skipped');
    expect(configStore.messages.find(message => message.id === 'daily-reading-plan').variables.sentCount)
      .toBe(1);
    expect(configStore.messages.some(message => message.id === 'kept-due-to-new-version')).toBe(true);
  });

  describe.each([
    ['定时消息路由', '/api/scheduled-messages?action=trigger&id=job-1'],
    ['独立触发入口', '/api/trigger-message?id=job-1'],
  ])('%s 的触发结果映射', (_label, endpoint) => {
    test.each([
      [
        '全部成功返回 200',
        {
          success: true,
          status: 'success',
          jobId: 'job-1',
          summary: { total: 2, succeeded: 2, failed: 0 },
          results: [
            { recipient: 'a@g.us', success: true },
            { recipient: 'b@g.us', success: true },
          ],
        },
        200,
      ],
      [
        '部分成功返回 207',
        {
          success: false,
          status: 'partial',
          jobId: 'job-1',
          code: 'PARTIAL_DELIVERY',
          summary: { total: 2, succeeded: 1, failed: 1 },
          results: [
            { recipient: 'a@g.us', success: true },
            { recipient: 'b@g.us', success: false },
          ],
        },
        207,
      ],
      [
        '部分投递状态未知返回 207 并保留防重元数据',
        {
          success: false,
          status: 'partial',
          jobId: 'job-1',
          code: 'PARTIAL_DELIVERY',
          deliveryUnknown: true,
          unknownCount: 1,
          retryable: false,
          summary: { total: 2, succeeded: 1, failed: 1 },
          results: [
            { recipient: 'a@g.us', success: true },
            {
              recipient: 'b@g.us',
              success: false,
              code: 'DELIVERY_STATUS_UNKNOWN',
              deliveryUnknown: true,
              deliveryStatus: 'unknown',
              retryable: false,
            },
          ],
        },
        207,
      ],
      [
        '全部投递未确认返回 502 并保留防重元数据',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'DELIVERY_NOT_CONFIRMED',
          deliveryUnknown: true,
          unknownCount: 1,
          retryable: false,
          summary: { total: 1, succeeded: 0, failed: 1 },
          results: [{
            recipient: 'a@g.us',
            success: false,
            code: 'DELIVERY_NOT_CONFIRMED',
            deliveryUnknown: true,
            deliveryStatus: 'unconfirmed',
            retryable: false,
          }],
        },
        502,
      ],
      [
        '持久化失败但发送完成返回 207',
        {
          success: false,
          status: 'partial',
          jobId: 'job-1',
          code: 'PERSISTENCE_FAILED',
          summary: { total: 1, succeeded: 1, failed: 0 },
          results: [{ recipient: 'a@g.us', success: true }],
        },
        207,
      ],
      [
        '任务繁忙返回 409',
        {
          success: false,
          status: 'busy',
          jobId: 'job-1',
          code: 'JOB_BUSY',
          error: '任务正在执行',
          summary: { total: 0, succeeded: 0, failed: 0 },
          results: [],
        },
        409,
      ],
      [
        '无接收者返回 422',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'NO_RECIPIENTS',
          error: '没有可用接收者',
          summary: { total: 0, succeeded: 0, failed: 0 },
          results: [],
        },
        422,
      ],
      [
        '内容为空返回 422',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'EMPTY_CONTENT',
          error: '消息内容为空',
          summary: { total: 0, succeeded: 0, failed: 0 },
          results: [],
        },
        422,
      ],
      [
        '模板无效返回 422',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'TEMPLATE_RENDER_FAILED',
          error: '模板渲染失败',
          summary: { total: 0, succeeded: 0, failed: 0 },
          results: [],
        },
        422,
      ],
      [
        '全部下游发送失败返回 502',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'DELIVERY_FAILED',
          error: '全部发送失败',
          summary: { total: 2, succeeded: 0, failed: 2 },
          results: [
            { recipient: 'a@g.us', success: false },
            { recipient: 'b@g.us', success: false },
          ],
        },
        502,
      ],
      [
        '任务不存在返回 404',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'JOB_NOT_FOUND',
          error: '任务不存在',
          summary: { total: 0, succeeded: 0, failed: 0 },
          results: [],
        },
        404,
      ],
      [
        '未知内部失败返回 500',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'INTERNAL_ERROR',
          error: '内部错误',
          summary: { total: 0, succeeded: 0, failed: 0 },
          results: [],
        },
        500,
      ],
    ])('%s 并原样保留结构化结果', async (_caseName, result, expectedStatus) => {
      const app = createApp();
      triggerJobMock.mockResolvedValue(result);

      const response = await request(app).post(endpoint);

      expect(response.status).toBe(expectedStatus);
      expect(response.body).toEqual({
        success: result.success,
        result,
      });
      expect(triggerJobMock).toHaveBeenCalledWith('job-1');
    });

    test('缺少任务 ID 返回 400，且不会调用调度器', async () => {
      const app = createApp();

      const response = await request(app).post(endpoint.replace('&id=job-1', '').replace('?id=job-1', ''));

      expect(response.status).toBe(400);
      expect(response.body.result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        code: 'MISSING_JOB_ID',
      }));
      expect(triggerJobMock).not.toHaveBeenCalled();
    });

    test('调度器未初始化返回 503', async () => {
      const app = createApp();
      registry.delete('messageScheduler');

      const response = await request(app).post(endpoint);

      expect(response.status).toBe(503);
      expect(response.body.result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        code: 'SCHEDULER_UNAVAILABLE',
      }));
      expect(triggerJobMock).not.toHaveBeenCalled();
    });

    test('undefined 调度器结果按内部契约错误返回 500', async () => {
      const app = createApp();
      triggerJobMock.mockResolvedValue(undefined);

      const response = await request(app).post(endpoint);

      expect(response.status).toBe(500);
      expect(response.body.result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        code: 'INVALID_SCHEDULER_RESULT',
        deliveryUnknown: true,
        unknownCount: 0,
        retryable: false,
      }));
    });

    test('计数不自洽的调度器结果按内部契约错误返回 500', async () => {
      const app = createApp();
      triggerJobMock.mockResolvedValue({
        success: true,
        status: 'success',
        jobId: 'job-1',
        summary: { total: 2, succeeded: 1, failed: 0 },
        results: [],
      });

      const response = await request(app).post(endpoint);

      expect(response.status).toBe(500);
      expect(response.body.result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        code: 'INVALID_SCHEDULER_RESULT',
        deliveryUnknown: true,
        unknownCount: 0,
        retryable: false,
      }));
    });

    test.each([
      [
        '逐目标结果与成功汇总矛盾',
        {
          success: true,
          status: 'success',
          jobId: 'job-1',
          summary: { total: 2, succeeded: 2, failed: 0 },
          results: [{
            recipient: 'a@g.us',
            success: false,
            code: 'DELIVERY_STATUS_UNKNOWN',
            deliveryStatus: 'unknown',
          }],
        },
      ],
      [
        'unknown 逐目标字段与顶层声明不成套',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'DELIVERY_STATUS_UNKNOWN',
          deliveryUnknown: true,
          unknownCount: 1,
          retryable: false,
          summary: { total: 1, succeeded: 0, failed: 1 },
          results: [{
            recipient: 'a@g.us',
            success: false,
            code: 'DELIVERY_STATUS_UNKNOWN',
            deliveryStatus: 'unknown',
          }],
        },
      ],
      [
        '普通 failed 状态混入已成功目标',
        {
          success: false,
          status: 'failed',
          jobId: 'job-1',
          code: 'DELIVERY_FAILED',
          summary: { total: 2, succeeded: 1, failed: 1 },
          results: [
            { recipient: 'a@g.us', success: true },
            { recipient: 'b@g.us', success: false },
          ],
        },
      ],
      [
        '成功目标携带确认未发送元数据',
        {
          success: true,
          status: 'success',
          jobId: 'job-1',
          summary: { total: 1, succeeded: 1, failed: 0 },
          results: [{
            recipient: 'a@g.us',
            success: true,
            code: 'SEND_QUEUE_DEADLINE_EXCEEDED',
            deliveryStatus: 'not_sent',
            retryable: true,
          }],
        },
      ],
    ])('%s 时按内部契约错误返回 500', async (_caseName, schedulerResult) => {
      const app = createApp();
      triggerJobMock.mockResolvedValue(schedulerResult);

      const response = await request(app).post(endpoint);

      expect(response.status).toBe(500);
      expect(response.body.result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        code: 'INVALID_SCHEDULER_RESULT',
        deliveryUnknown: true,
        unknownCount: 0,
        retryable: false,
      }));
    });

    test('带 code 的调度器异常沿用同一 HTTP 映射', async () => {
      const app = createApp();
      const error = new Error('任务不存在');
      error.code = 'JOB_NOT_FOUND';
      triggerJobMock.mockRejectedValue(error);

      const response = await request(app).post(endpoint);

      expect(response.status).toBe(404);
      expect(response.body.result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        jobId: 'job-1',
        code: 'JOB_NOT_FOUND',
        error: '任务不存在',
      }));
    });
  });
});
