import fs from 'fs/promises';
import path from 'path';
import { jest } from '@jest/globals';
import {
  getTriggerHttpStatus,
  normalizeTriggerResult,
} from '../../../api/_lib/scheduler-trigger-response.js';

const registerCronMock = jest.fn();
const stopTaskMock = jest.fn();
const runTaskMock = jest.fn();
const sendAlertMock = jest.fn().mockResolvedValue({ success: true });
const sendTextMock = jest.fn();
const ensureConnectedMock = jest.fn();
const disconnectMock = jest.fn();

jest.unstable_mockModule('../../../backend/scheduler/registry.js', () => ({
  schedulerRegistry: {
    registerCron: registerCronMock,
    stopTask: stopTaskMock,
    runTask: runTaskMock,
  }
}));

jest.unstable_mockModule('../../../backend/observability/alerts/notifier.js', () => ({
  sendAlert: sendAlertMock,
}));

jest.unstable_mockModule('../../../api/_lib/message-sender.js', () => ({
  sendText: sendTextMock,
  default: { sendText: sendTextMock },
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  ensureConnected: ensureConnectedMock,
  disconnect: disconnectMock,
}));

const { default: MessageScheduler } = await import('../../../backend/scheduler.js');

const tempDir = path.join(process.cwd(), 'tests', 'data-scheduler');
const scheduler = MessageScheduler.getInstance();
const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

beforeEach(async () => {
  jest.clearAllMocks();
  sendTextMock.mockReset();
  sendAlertMock.mockReset().mockResolvedValue({ success: true });
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  await Promise.all(files.map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true })));

  scheduler.stop();
  scheduler.config = { messages: [], broadcastGroups: {} };
  scheduler.configPath = null;
  scheduler.whatsappService = null;
  scheduler.dbModule = null;
  scheduler.inFlightJobs?.clear();

  delete process.env.WHATSAPP_GROUP_1;
  delete process.env.WHATSAPP_GROUP_2;
  delete process.env.WHATSAPP_GROUP_3;
});

afterAll(async () => {
  scheduler.stop();
  await fs.rm(tempDir, { recursive: true, force: true });
  logSpy.mockRestore();
  warnSpy.mockRestore();
  errorSpy.mockRestore();
});

describe('MessageScheduler', () => {
  test('start 支持共享广播群组并通过统一发送出口发送', async () => {
    process.env.WHATSAPP_GROUP_1 = 'group-1@g.us';
    process.env.WHATSAPP_GROUP_2 = 'group-2@g.us';

    const configPath = path.join(tempDir, 'scheduled-messages.json');
    await fs.writeFile(configPath, JSON.stringify({
      broadcastGroups: {
        daily: ['${WHATSAPP_GROUP_1}', '${WHATSAPP_GROUP_2}']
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
          template: '今日通知',
          variables: {},
        }
      ]
    }), 'utf8');

    sendTextMock.mockResolvedValue({ status: 1 });

    await scheduler.loadConfig(configPath);
    await scheduler.start();

    expect(registerCronMock).toHaveBeenCalledTimes(1);
    const registeredJob = registerCronMock.mock.calls[0][0];
    expect(registeredJob.id).toBe('scheduled-msg-daily-reading-plan');

    await registeredJob.handler();

    expect(sendTextMock).toHaveBeenNthCalledWith(1, 'group-1@g.us', '今日通知');
    expect(sendTextMock).toHaveBeenNthCalledWith(2, 'group-2@g.us', '今日通知');
    expect(ensureConnectedMock).not.toHaveBeenCalled();
    expect(disconnectMock).not.toHaveBeenCalled();
  });

  test('loadConfig 拒绝没有显式选择目标的 daily 任务', async () => {
    process.env.WHATSAPP_GROUP_1 = 'group-1@g.us';

    const configPath = path.join(tempDir, 'scheduled-messages.json');
    await fs.writeFile(configPath, JSON.stringify({
      broadcastGroups: {
        daily: ['${WHATSAPP_GROUP_1}']
      },
      messages: [
        {
          id: 'daily-saint-calendar',
          enabled: true,
          name: '圣徒日历',
          weekday: '*',
          time: '04:02',
          timezone: 'Asia/Shanghai',
          template: '圣徒日历内容',
          variables: {},
        }
      ]
    }), 'utf8');

    await expect(scheduler.loadConfig(configPath)).rejects.toMatchObject({
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_DESTINATION' }),
      ]),
    });
    expect(sendTextMock).not.toHaveBeenCalled();
  });

  test('loadConfig 遇到缺失的共享广播群组时快速失败且不注册任务', async () => {
    const configPath = path.join(tempDir, 'scheduled-messages.json');
    await fs.writeFile(configPath, JSON.stringify({
      messages: [
        {
          id: 'daily-reading-plan',
          enabled: true,
          name: '每日读经计划',
          weekday: '*',
          time: '04:01',
          timezone: 'Asia/Shanghai',
          broadcastGroup: 'daily',
          template: '今日通知',
          variables: {},
        }
      ]
    }), 'utf8');

    await expect(scheduler.loadConfig(configPath)).rejects.toThrow(
      '共享广播群组不存在: daily'
    );

    expect(registerCronMock).not.toHaveBeenCalled();
    expect(sendTextMock).not.toHaveBeenCalled();
    expect(scheduler.config).toEqual({ messages: [], broadcastGroups: {} });
    expect(errorSpy).toHaveBeenCalledWith(
      '❌ 加载定期消息配置失败:',
      expect.stringContaining('共享广播群组不存在: daily')
    );
  });

  test('loadConfig 遇到未解析接收者占位符时快速失败且不注册任务', async () => {
    const configPath = path.join(tempDir, 'scheduled-messages.json');
    await fs.writeFile(configPath, JSON.stringify({
      messages: [
        {
          id: 'daily-saint-calendar',
          enabled: true,
          name: '圣徒日历',
          weekday: '*',
          time: '04:02',
          timezone: 'Asia/Shanghai',
          recipients: ['${WHATSAPP_GROUP_1}'],
          template: '圣徒日历内容',
          variables: {},
        }
      ]
    }), 'utf8');

    await expect(scheduler.loadConfig(configPath)).rejects.toMatchObject({
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_RECIPIENT' }),
      ]),
    });

    expect(registerCronMock).not.toHaveBeenCalled();
    expect(sendTextMock).not.toHaveBeenCalled();
    expect(scheduler.config).toEqual({ messages: [], broadcastGroups: {} });
    expect(errorSpy).toHaveBeenCalledWith(
      '❌ 加载定期消息配置失败:',
      expect.stringContaining('定时消息配置校验失败')
    );
  });

  test('loadConfig 对含引号与换行的接收者环境值失败关闭且不改变 JSON 结构', async () => {
    process.env.WHATSAPP_GROUP_1 = 'bad"target\n@g.us';
    const configPath = path.join(tempDir, 'scheduled-messages.json');
    await fs.writeFile(configPath, JSON.stringify({
      broadcastGroups: {},
      messages: [
        {
          id: 'unsafe-env-recipient',
          enabled: true,
          name: '特殊字符环境值',
          weekday: 1,
          time: '09:00',
          timezone: 'Asia/Shanghai',
          recipients: ['${WHATSAPP_GROUP_1}'],
          template: '通知',
          variables: {},
        },
      ],
    }), 'utf8');

    await expect(scheduler.loadConfig(configPath)).rejects.toMatchObject({
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_RECIPIENT' }),
      ]),
    });
    expect(scheduler.config).toEqual({ messages: [], broadcastGroups: {} });
    expect(registerCronMock).not.toHaveBeenCalled();
  });

  test('loadConfig 在注册前拒绝越界时间并失败关闭', async () => {
    const configPath = path.join(tempDir, 'scheduled-messages.json');
    await fs.writeFile(configPath, JSON.stringify({
      broadcastGroups: {},
      messages: [
        {
          id: 'invalid-time-job',
          enabled: true,
          name: '无效时间任务',
          weekday: 1,
          time: '24:30',
          timezone: 'Asia/Shanghai',
          recipients: ['120363000000000000@g.us'],
          template: '通知',
          variables: {},
        }
      ]
    }), 'utf8');

    await expect(scheduler.loadConfig(configPath)).rejects.toMatchObject({
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_TIME' }),
      ]),
    });
    expect(scheduler.config).toEqual({ messages: [], broadcastGroups: {} });
    expect(registerCronMock).not.toHaveBeenCalled();
  });

  test('createJob 不吞注册错误，start 失败时清理已注册任务', async () => {
    const messages = [
      {
        id: 'first-job',
        enabled: true,
        name: '第一个任务',
        weekday: 1,
        time: '10:00',
        timezone: 'Asia/Shanghai',
        recipients: ['120363000000000001@g.us'],
        template: '第一条',
        variables: {},
      },
      {
        id: 'second-job',
        enabled: true,
        name: '第二个任务',
        weekday: 2,
        time: '11:00',
        timezone: 'Asia/Shanghai',
        recipients: ['120363000000000002@g.us'],
        template: '第二条',
        variables: {},
      },
    ];
    scheduler.config = { messages, broadcastGroups: {} };
    registerCronMock
      .mockImplementationOnce(() => ({}))
      .mockImplementationOnce(() => {
        throw new Error('cron registration failed');
      });

    await expect(scheduler.start()).rejects.toThrow('cron registration failed');

    expect(stopTaskMock).toHaveBeenCalledWith('scheduled-msg-first-job');
    expect(scheduler.jobs.size).toBe(0);
  });

  test('模板包含 {READING} 但未启用 includeDailyPlan 时拒绝发送并告警', async () => {
    sendTextMock.mockResolvedValue({ status: 1 });

    await scheduler.executeJob({
      id: 'daily-reading-plan',
      name: '每日读经计划',
      recipients: ['group-1@g.us'],
      template: '{READING}',
      variables: {},
    });

    expect(sendTextMock).not.toHaveBeenCalled();
    expect(sendAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'WhatsApp 定时任务执行失败',
      message: expect.stringContaining('variables.includeDailyPlan 未启用'),
    }));
  });

  test('模板包含 {READING} 但当天读经内容缺失时拒绝发送并告警', async () => {
    scheduler.dbModule = {
      getBibleReadingPlan: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '' }),
      getSaintCalendar: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '圣徒内容' }),
    };

    await scheduler.executeJob({
      id: 'daily-reading-plan',
      name: '每日读经计划',
      recipients: ['group-1@g.us'],
      template: '今日读经：{READING}',
      variables: { includeDailyPlan: true },
    });

    expect(sendTextMock).not.toHaveBeenCalled();
    expect(sendAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'WhatsApp 定时任务执行失败',
      message: expect.stringContaining('当天读经计划数据为空'),
    }));
  });

  test('模板包含 {SAINT} 但当天圣徒内容缺失时拒绝发送并告警', async () => {
    scheduler.dbModule = {
      getBibleReadingPlan: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '读经内容' }),
      getSaintCalendar: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '' }),
    };

    await scheduler.executeJob({
      id: 'daily-saint-calendar',
      name: '圣徒日历',
      recipients: ['group-1@g.us'],
      template: '今日圣徒：{SAINT}',
      variables: { includeDailyPlan: true },
    });

    expect(scheduler.dbModule.getSaintCalendar).toHaveBeenCalledWith(expect.any(String), { forSend: true });
    expect(sendTextMock).not.toHaveBeenCalled();
    expect(sendAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'WhatsApp 定时任务执行失败',
      message: expect.stringContaining('当天圣徒日历数据为空'),
    }));
  });

  test('每日圣徒任务数据完整时允许正常发送', async () => {
    scheduler.dbModule = {
      getBibleReadingPlan: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '读经内容' }),
      getSaintCalendar: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '圣徒内容（带脚标）' }),
    };

    await scheduler.executeJob({
      id: 'daily-saint-calendar',
      name: '圣徒日历',
      recipients: ['group-1@g.us'],
      template: '今日圣徒：{SAINT}',
      variables: { includeDailyPlan: true },
    });

    expect(scheduler.dbModule.getSaintCalendar).toHaveBeenCalledWith(expect.any(String), { forSend: true });
    expect(sendTextMock).toHaveBeenCalledWith('group-1@g.us', '今日圣徒：圣徒内容（带脚标）');
    expect(sendAlertMock).not.toHaveBeenCalled();
  });

  test('模板渲染后仍有未知占位符时拒绝发送并告警', async () => {
    await scheduler.executeJob({
      id: 'job-with-unknown-placeholder',
      name: '未知占位符任务',
      recipients: ['group-1@g.us'],
      template: '今天内容：{UNKNOWN}',
      variables: {},
    });

    expect(sendTextMock).not.toHaveBeenCalled();
    expect(sendAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'WhatsApp 定时任务执行失败',
      message: expect.stringContaining('渲染后仍包含未替换占位符'),
    }));
  });

  test('每日读经任务数据完整时允许正常发送', async () => {
    scheduler.dbModule = {
      getBibleReadingPlan: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '❤️{YEAR}读经计划❤️' }),
      getSaintCalendar: jest.fn().mockResolvedValue({ id: '2026-03-11', content: '圣徒内容' }),
    };
    const currentYear = String(new Date().getFullYear());

    await scheduler.executeJob({
      id: 'daily-reading-plan',
      name: '每日读经计划',
      recipients: ['group-1@g.us'],
      template: '今日读经：{READING}',
      variables: { includeDailyPlan: true },
    });

    expect(sendTextMock).toHaveBeenCalledWith('group-1@g.us', `今日读经：❤️${currentYear}读经计划❤️`);
    expect(sendAlertMock).not.toHaveBeenCalled();
  });

  test('重叠执行任务时仅复用统一发送出口，不再直接建连或断连', async () => {
    let releaseSends;
    const releasePromise = new Promise(resolve => {
      releaseSends = resolve;
    });

    sendTextMock.mockImplementation(async () => {
      await releasePromise;
      return { status: 1 };
    });

    const firstJob = scheduler.executeJob({
      id: 'job-1',
      name: '相邻任务-1',
      recipients: ['group-1@g.us'],
      template: '第一条消息',
      variables: {},
    });
    const secondJob = scheduler.executeJob({
      id: 'job-2',
      name: '相邻任务-2',
      recipients: ['group-2@g.us'],
      template: '第二条消息',
      variables: {},
    });

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendTextMock).toHaveBeenCalledTimes(2);
    expect(sendTextMock).toHaveBeenNthCalledWith(1, 'group-1@g.us', '第一条消息');
    expect(sendTextMock).toHaveBeenNthCalledWith(2, 'group-2@g.us', '第二条消息');
    expect(ensureConnectedMock).not.toHaveBeenCalled();
    expect(disconnectMock).not.toHaveBeenCalled();

    releaseSends();
    await Promise.all([firstJob, secondJob]);

    expect(sendAlertMock).not.toHaveBeenCalled();
  });

  describe('F1 结构化执行结果', () => {
    const createMessage = (overrides = {}) => ({
      id: 'f1-job',
      enabled: true,
      name: 'F1 调度任务',
      weekday: 1,
      time: '10:00',
      timezone: 'Asia/Shanghai',
      recipients: ['group-1@g.us', 'group-2@g.us'],
      template: '调度内容',
      variables: {},
      ...overrides,
    });

    test('2/2 投递成功返回 success 和精确汇总', async () => {
      sendTextMock.mockResolvedValue({ status: 1 });

      const result = await scheduler.executeJob(createMessage());

      expect(result).toEqual({
        success: true,
        status: 'success',
        jobId: 'f1-job',
        summary: { total: 2, succeeded: 2, failed: 0 },
        results: [
          { recipient: 'group-1@g.us', success: true },
          { recipient: 'group-2@g.us', success: true },
        ],
      });
    });

    test('1/2 投递成功返回 partial，且不递增 sentCount', async () => {
      sendTextMock
        .mockResolvedValueOnce({ status: 1 })
        .mockRejectedValueOnce(new Error('second failed'));
      const incrementSpy = jest.spyOn(scheduler, 'incrementSentCount').mockResolvedValue(1);

      const result = await scheduler.executeJob(createMessage({
        variables: { startChapter: 1, sentCount: 0 },
      }));

      expect(result).toEqual({
        success: false,
        status: 'partial',
        jobId: 'f1-job',
        summary: { total: 2, succeeded: 1, failed: 1 },
        results: [
          { recipient: 'group-1@g.us', success: true },
          { recipient: 'group-2@g.us', success: false, error: 'second failed' },
        ],
        code: 'PARTIAL_DELIVERY',
        error: '1/2 个接收者发送失败',
      });
      expect(incrementSpy).not.toHaveBeenCalled();
      incrementSpy.mockRestore();
    });

    test('0/2 投递成功返回 failed 和 DELIVERY_FAILED', async () => {
      sendTextMock
        .mockRejectedValueOnce(new Error('first failed'))
        .mockRejectedValueOnce(new Error('second failed'));

      const result = await scheduler.executeJob(createMessage());

      expect(result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        jobId: 'f1-job',
        summary: { total: 2, succeeded: 0, failed: 2 },
        code: 'DELIVERY_FAILED',
        error: '2/2 个接收者发送失败',
      }));
      expect(result.results).toEqual([
        { recipient: 'group-1@g.us', success: false, error: 'first failed' },
        { recipient: 'group-2@g.us', success: false, error: 'second failed' },
      ]);
    });

    test('部分投递未知保留逐目标语义，并经触发 API 映射为 207', async () => {
      const unknownError = Object.assign(new Error('底层超时，投递状态未知'), {
        code: 'DELIVERY_STATUS_UNKNOWN',
        deliveryStatus: 'unknown',
        retryable: false,
      });
      sendTextMock
        .mockResolvedValueOnce({ status: 1 })
        .mockRejectedValueOnce(unknownError);

      const result = await scheduler.executeJob(createMessage());

      expect(result).toEqual({
        success: false,
        status: 'partial',
        jobId: 'f1-job',
        summary: { total: 2, succeeded: 1, failed: 1 },
        results: [
          { recipient: 'group-1@g.us', success: true },
          {
            recipient: 'group-2@g.us',
            success: false,
            code: 'DELIVERY_STATUS_UNKNOWN',
            error: '底层超时，投递状态未知',
            deliveryUnknown: true,
            deliveryStatus: 'unknown',
            retryable: false,
          },
        ],
        code: 'PARTIAL_DELIVERY',
        error: '1 个接收者投递状态未知；请先核对接收端，避免立即重试',
        deliveryUnknown: true,
        unknownCount: 1,
        retryable: false,
      });
      expect(normalizeTriggerResult(result, 'f1-job')).toBe(result);
      expect(getTriggerHttpStatus(result)).toBe(207);
    });

    test('全部未确认投递保留 DELIVERY_NOT_CONFIRMED，并经触发 API 映射为 502', async () => {
      sendTextMock.mockRejectedValue(Object.assign(new Error('消息 key 缺失'), {
        code: 'DELIVERY_NOT_CONFIRMED',
        deliveryStatus: 'unconfirmed',
        retryable: false,
      }));

      const result = await scheduler.executeJob(createMessage({
        recipients: ['group-1@g.us'],
      }));

      expect(result).toMatchObject({
        success: false,
        status: 'failed',
        code: 'DELIVERY_NOT_CONFIRMED',
        deliveryUnknown: true,
        unknownCount: 1,
        retryable: false,
        summary: { total: 1, succeeded: 0, failed: 1 },
      });
      expect(result.results).toEqual([{
        recipient: 'group-1@g.us',
        success: false,
        code: 'DELIVERY_NOT_CONFIRMED',
        error: '消息 key 缺失',
        deliveryUnknown: true,
        deliveryStatus: 'unconfirmed',
        retryable: false,
      }]);
      expect(normalizeTriggerResult(result, 'f1-job')).toBe(result);
      expect(getTriggerHttpStatus(result)).toBe(502);
    });

    test.each([
      {
        label: '无接收者',
        message: { recipients: [] },
        code: 'NO_RECIPIENTS',
        error: '没有配置接收者',
        summary: { total: 0, succeeded: 0, failed: 0 },
      },
      {
        label: '空内容',
        message: { template: '   ' },
        code: 'EMPTY_CONTENT',
        error: '消息内容为空',
        summary: { total: 2, succeeded: 0, failed: 2 },
      },
      {
        label: '模板错误',
        message: { template: '未解析：{UNKNOWN}' },
        code: 'TEMPLATE_RENDER_FAILED',
        error: '渲染后仍包含未替换占位符',
        summary: { total: 2, succeeded: 0, failed: 2 },
      },
    ])('$label 返回结构化 failed', async ({ message, code, error, summary }) => {
      const result = await scheduler.executeJob(createMessage(message));

      expect(result).toEqual(expect.objectContaining({
        success: false,
        status: 'failed',
        jobId: 'f1-job',
        code,
        error: expect.stringContaining(error),
      }));
      expect(result.summary).toEqual(summary);
      expect(sendTextMock).not.toHaveBeenCalled();
    });

    test('全目标成功且需要计数时只持久化一次 sentCount', async () => {
      const configPath = path.join(tempDir, 'sent-count-success.json');
      const message = createMessage({
        id: 'counted-job',
        recipients: ['group-1@g.us', 'group-2@g.us'],
        variables: { startChapter: 1, sentCount: 0 },
      });
      await fs.writeFile(configPath, JSON.stringify({
        messages: [message],
        broadcastGroups: {},
      }), 'utf8');
      await scheduler.loadConfig(configPath);
      sendTextMock.mockResolvedValue({ status: 1 });

      await expect(scheduler.triggerJob('counted-job')).resolves.toEqual(expect.objectContaining({
        status: 'success',
      }));

      const persisted = JSON.parse(await fs.readFile(configPath, 'utf8'));
      expect(persisted.messages[0].variables.sentCount).toBe(1);
      expect(sendTextMock).toHaveBeenCalledTimes(2);
    });

    test('告警发送失败不覆盖原始投递结果', async () => {
      sendTextMock.mockRejectedValue(new Error('delivery root cause'));
      sendAlertMock.mockRejectedValue(new Error('alert unavailable'));

      const result = await scheduler.executeJob(createMessage({
        recipients: ['group-1@g.us'],
      }));

      expect(result).toEqual({
        success: false,
        status: 'failed',
        jobId: 'f1-job',
        summary: { total: 1, succeeded: 0, failed: 1 },
        results: [
          { recipient: 'group-1@g.us', success: false, error: 'delivery root cause' },
        ],
        code: 'DELIVERY_FAILED',
        error: '1/1 个接收者发送失败',
      });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('发送告警失败'),
        'alert unavailable',
      );
    });

    test('全目标投递成功但 sentCount 持久化失败返回 partial，避免误导整批重发', async () => {
      sendTextMock.mockResolvedValue({ status: 1 });
      const incrementSpy = jest.spyOn(scheduler, 'incrementSentCount')
        .mockRejectedValue(new Error('disk full'));

      const result = await scheduler.executeJob(createMessage({
        variables: { startChapter: 1, sentCount: 0 },
      }));

      expect(result).toEqual({
        success: false,
        status: 'partial',
        jobId: 'f1-job',
        summary: { total: 2, succeeded: 2, failed: 0 },
        results: [
          { recipient: 'group-1@g.us', success: true },
          { recipient: 'group-2@g.us', success: true },
        ],
        code: 'PERSISTENCE_FAILED',
        error: 'disk full',
      });
      incrementSpy.mockRestore();
    });

    test('同一 messageId 重叠执行时第二次立即返回 busy', async () => {
      let releaseSend;
      sendTextMock.mockImplementation(() => new Promise(resolve => {
        releaseSend = resolve;
      }));
      const message = createMessage({ recipients: ['group-1@g.us'] });

      const firstRun = scheduler.executeJob(message);
      await new Promise(resolve => setTimeout(resolve, 0));
      const busyResult = await scheduler.executeJob(message);

      expect(busyResult).toEqual({
        success: false,
        status: 'busy',
        jobId: 'f1-job',
        summary: { total: 0, succeeded: 0, failed: 0 },
        results: [],
        code: 'JOB_BUSY',
        error: '任务正在执行中',
      });
      const normalizedForApi = normalizeTriggerResult(busyResult, 'f1-job');
      expect(normalizedForApi).toBe(busyResult);
      expect(getTriggerHttpStatus(normalizedForApi)).toBe(409);
      expect(sendTextMock).toHaveBeenCalledTimes(1);

      releaseSend({ status: 1 });
      await expect(firstRun).resolves.toEqual(expect.objectContaining({ status: 'success' }));
    });

    test('triggerJob 原样返回执行结果，未知任务抛出带 code 的错误', async () => {
      scheduler.config.messages = [createMessage({ recipients: ['group-1@g.us'] })];
      sendTextMock.mockResolvedValue({ status: 1 });

      await expect(scheduler.triggerJob('f1-job')).resolves.toEqual(expect.objectContaining({
        success: true,
        status: 'success',
        jobId: 'f1-job',
      }));

      await expect(scheduler.triggerJob('missing-job')).rejects.toMatchObject({
        code: 'JOB_NOT_FOUND',
        message: '找不到消息配置: missing-job',
      });
    });

    test('triggerJob 对已注册启用任务通过 registry 统一执行和记录', async () => {
      const message = createMessage({
        enabled: true,
        recipients: ['group-1@g.us'],
      });
      const registryResult = {
        success: true,
        status: 'success',
        jobId: 'f1-job',
        summary: { total: 1, succeeded: 1, failed: 0 },
        results: [{ recipient: 'group-1@g.us', success: true }],
      };
      scheduler.config.messages = [message];
      scheduler.jobs.set('f1-job', 'scheduled-msg-f1-job');
      runTaskMock.mockResolvedValue(registryResult);

      await expect(scheduler.triggerJob('f1-job')).resolves.toEqual(registryResult);

      expect(runTaskMock).toHaveBeenCalledWith('scheduled-msg-f1-job');
      expect(sendTextMock).not.toHaveBeenCalled();
    });

    test('triggerJob 将 registry busy 的内部任务 ID 映射回 messageId', async () => {
      const message = createMessage({ enabled: true });
      scheduler.config.messages = [message];
      scheduler.jobs.set('f1-job', 'scheduled-msg-f1-job');
      runTaskMock.mockResolvedValue({
        success: false,
        status: 'busy',
        jobId: 'scheduled-msg-f1-job',
        summary: { total: 0, succeeded: 0, failed: 0 },
        results: [],
        code: 'JOB_BUSY',
        error: '任务正在执行中',
      });

      await expect(scheduler.triggerJob('f1-job')).resolves.toEqual(expect.objectContaining({
        status: 'busy',
        jobId: 'f1-job',
        code: 'JOB_BUSY',
      }));
    });
  });
});

// P1-5：时区双重偏移修复
// 部署容器 TZ=Asia/Shanghai 时，旧实现手动 +8h 再用本地 getDay/getDate 会二次偏移，
// 北京时间 16:00 后 {DATE}/{WEEKDAY} 会错成次日。此处固定一个 UTC 时间戳
//（对应北京时间当天 20:00），断言计算结果仍为北京时间当天。
describe('MessageScheduler 时区占位符', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('北京时间 20:00 计算 {DATE}/{WEEKDAY} 为北京当天而非次日', async () => {
    // UTC 2026-03-10T12:00:00Z == 北京时间 2026-03-10 20:00（周二）
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-10T12:00:00Z'));

    // meetingDay 设为“二”（周二），daysUntilMeeting=0，聚会日=当天
    const result = await scheduler.replaceTemplateVariables(
      '日期：{DATE} 星期{WEEKDAY}',
      { meetingDay: '二' },
      'tz-test',
    );

    // 修复前手动 +8h 后 getDate() 在北京当天 20:00 会多算一天 → 错成 3月11日
    expect(result).toBe('日期：3月10日 星期二');
  });

  test('loadConfig 不用 process.env.YEAR 固化消息或本地模板，渲染仍取业务年', async () => {
    const originalYear = process.env.YEAR;
    process.env.YEAR = '1999';
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-10T12:00:00Z'));
    const configPath = path.join(tempDir, 'scheduled-messages.json');
    await fs.writeFile(configPath, JSON.stringify({
      broadcastGroups: {},
      messages: [
        {
          id: 'dynamic-year',
          enabled: true,
          name: '动态业务年',
          weekday: 2,
          time: '09:00',
          timezone: 'Asia/Shanghai',
          recipients: ['120363000000000000@g.us'],
          template: '业务年：${YEAR}',
          variables: {},
        },
      ],
      templates: [
        {
          id: 'local-year',
          name: '本地年份模板',
          content: '本地业务年：${YEAR}',
        },
      ],
    }), 'utf8');

    try {
      const loaded = await scheduler.loadConfig(configPath);

      expect(loaded.messages[0].template).toBe('业务年：${YEAR}');
      expect(loaded.templates[0].content).toBe('本地业务年：${YEAR}');
      await expect(scheduler.replaceTemplateVariables(
        loaded.messages[0].template,
        loaded.messages[0].variables,
        loaded.messages[0].id,
      )).resolves.toBe('业务年：2026');
    } finally {
      if (originalYear === undefined) {
        delete process.env.YEAR;
      } else {
        process.env.YEAR = originalYear;
      }
    }
  });

  test('直接渲染非法变量时明确失败，不输出 NaN', async () => {
    await expect(scheduler.replaceTemplateVariables(
      '第{CHAPTER}章',
      { startDate: 'not-a-date', startChapter: 1 },
      'invalid-render-variables',
    )).rejects.toMatchObject({
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_VARIABLE_START_DATE' }),
      ]),
    });
  });
});
