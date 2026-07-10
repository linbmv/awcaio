import fs from 'fs/promises';
import path from 'path';
import { jest } from '@jest/globals';

const registerCronMock = jest.fn();
const stopTaskMock = jest.fn();
const sendAlertMock = jest.fn().mockResolvedValue({ success: true });
const sendTextMock = jest.fn();
const ensureConnectedMock = jest.fn();
const disconnectMock = jest.fn();

jest.unstable_mockModule('../../../backend/scheduler/registry.js', () => ({
  schedulerRegistry: {
    registerCron: registerCronMock,
    stopTask: stopTaskMock,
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
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  await Promise.all(files.map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true })));

  scheduler.stop();
  scheduler.config = { messages: [], broadcastGroups: {} };
  scheduler.configPath = null;
  scheduler.whatsappService = null;
  scheduler.dbModule = null;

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

  test('daily 任务未显式配置时默认回落到 daily 共享广播群组', async () => {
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
          template: '圣徒日历内容',
          variables: {},
        }
      ]
    }), 'utf8');

    sendTextMock.mockResolvedValue({ status: 1 });

    await scheduler.loadConfig(configPath);
    await scheduler.triggerJob('daily-saint-calendar');

    expect(sendTextMock).toHaveBeenCalledWith('group-1@g.us', '圣徒日历内容');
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
      '共享广播群组不存在: daily'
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
          recipients: ['${WHATSAPP_GROUP_1}'],
          template: '圣徒日历内容',
          variables: {},
        }
      ]
    }), 'utf8');

    await expect(scheduler.loadConfig(configPath)).rejects.toThrow(
      '接收者配置仍包含未解析占位符: ${WHATSAPP_GROUP_1}'
    );

    expect(registerCronMock).not.toHaveBeenCalled();
    expect(sendTextMock).not.toHaveBeenCalled();
    expect(scheduler.config).toEqual({ messages: [], broadcastGroups: {} });
    expect(errorSpy).toHaveBeenCalledWith(
      '❌ 加载定期消息配置失败:',
      '接收者配置仍包含未解析占位符: ${WHATSAPP_GROUP_1}'
    );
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
});
