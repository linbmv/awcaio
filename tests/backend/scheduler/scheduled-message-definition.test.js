import fs from 'fs/promises';
import path from 'path';
import {
  ScheduleDefinitionError,
  validateScheduledMessageDefinition,
  validateScheduledMessagesConfig,
} from '../../../backend/domain/scheduling/scheduled-message-definition.js';

const validBroadcastGroups = {
  daily: ['120363000000000000@g.us'],
};

function createValidMessage(overrides = {}) {
  return {
    id: 'daily-reading-plan',
    enabled: true,
    name: '每日读经计划',
    weekday: '*',
    time: '04:01',
    timezone: 'Asia/Shanghai',
    broadcastGroup: 'daily',
    template: '{READING}',
    variables: { includeDailyPlan: true },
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

function expectDefinitionFailure(run, expectedDetailCode) {
  try {
    run();
    throw new Error('expected validation to fail');
  } catch (error) {
    expect(error).toBeInstanceOf(ScheduleDefinitionError);
    expect(error).toMatchObject({
      code: 'SCHEDULE_VALIDATION_FAILED',
      statusCode: 422,
      details: expect.arrayContaining([
        expect.objectContaining({ code: expectedDetailCode }),
      ]),
    });
  }
}

describe('scheduled message definition authority', () => {
  test('接受严格的群组 JID、个人 JID、LID 与合法调度字段', () => {
    const message = createValidMessage({
      id: 'safe-job_1',
      weekday: 2,
      recipients: [
        '120363000000000000@g.us',
        '8613800000000@s.whatsapp.net',
        '226297615757551@lid',
      ],
      broadcastGroup: undefined,
      template: '{DATE} {WEEKDAY} {CHAPTER} {YEAR}',
      variables: {},
    });

    expect(validateScheduledMessageDefinition(message, {
      broadcastGroups: validBroadcastGroups,
    })).toBe(message);
  });

  test('接受真实日期、正章节、非负安全计数与七个现行业务聚会日', () => {
    for (const meetingDay of ['一', '二', '三', '四', '五', '六', '日']) {
      const message = createValidMessage({
        template: '{DATE} {WEEKDAY} {CHAPTER}',
        variables: {
          startDate: '2024-02-29',
          startChapter: 1,
          sentCount: 0,
          meetingDay,
        },
      });

      expect(validateScheduledMessageDefinition(message, {
        broadcastGroups: validBroadcastGroups,
      })).toBe(message);
    }
  });

  test.each([
    ['不存在的日期', { startDate: '2026-02-29' }, 'INVALID_VARIABLE_START_DATE'],
    ['非严格日期', { startDate: '2026-2-01' }, 'INVALID_VARIABLE_START_DATE'],
    ['零章节', { startChapter: 0 }, 'INVALID_VARIABLE_START_CHAPTER'],
    ['字符串章节', { startChapter: '1' }, 'INVALID_VARIABLE_START_CHAPTER'],
    ['负发送次数', { sentCount: -1 }, 'INVALID_VARIABLE_SENT_COUNT'],
    ['非安全发送次数', { sentCount: Number.MAX_SAFE_INTEGER + 1 }, 'INVALID_VARIABLE_SENT_COUNT'],
    ['未定义的聚会日', { meetingDay: '周五' }, 'INVALID_VARIABLE_MEETING_DAY'],
  ])('拒绝 variables 中的%s', (_label, variables, detailCode) => {
    expectDefinitionFailure(
      () => validateScheduledMessageDefinition(createValidMessage({ variables }), {
        broadcastGroups: validBroadcastGroups,
      }),
      detailCode,
    );
  });

  test('环境变量接收者只在显式允许时接受，且必须占满整个字符串', () => {
    const placeholderMessage = createValidMessage({
      recipients: ['${WHATSAPP_GROUP_1}'],
      broadcastGroup: undefined,
      template: '通知',
      variables: {},
    });

    expect(validateScheduledMessageDefinition(placeholderMessage, {
      broadcastGroups: {},
      allowEnvPlaceholders: true,
    })).toBe(placeholderMessage);

    expectDefinitionFailure(
      () => validateScheduledMessageDefinition(placeholderMessage, {
        broadcastGroups: {},
        allowEnvPlaceholders: false,
      }),
      'INVALID_RECIPIENT',
    );

    expectDefinitionFailure(
      () => validateScheduledMessageDefinition({
        ...placeholderMessage,
        recipients: ['prefix-${WHATSAPP_GROUP_1}'],
      }, {
        broadcastGroups: {},
        allowEnvPlaceholders: true,
      }),
      'INVALID_RECIPIENT',
    );
  });

  test.each([
    ['不安全 id', { id: '../unsafe' }, 'INVALID_ID'],
    ['空 name', { name: '   ' }, 'INVALID_NAME'],
    ['过长 name', { name: 'n'.repeat(121) }, 'INVALID_NAME'],
    ['非布尔 enabled', { enabled: 'true' }, 'INVALID_ENABLED'],
    ['字符串 weekday', { weekday: '2' }, 'INVALID_WEEKDAY'],
    ['越界 weekday', { weekday: 7 }, 'INVALID_WEEKDAY'],
    ['越界 time 小时', { time: '24:00' }, 'INVALID_TIME'],
    ['越界 time 分钟', { time: '04:60' }, 'INVALID_TIME'],
    ['非零填充 time', { time: '4:01' }, 'INVALID_TIME'],
    ['无效 timezone', { timezone: 'Mars/Olympus' }, 'INVALID_TIMEZONE'],
    ['空 template', { template: '  ' }, 'INVALID_TEMPLATE'],
    ['过长 template', { template: 't'.repeat(20001) }, 'INVALID_TEMPLATE'],
    ['未知占位符', { template: '{UNKNOWN}' }, 'UNKNOWN_PLACEHOLDER'],
    ['本地专用 BOOK 占位符进入定时任务', { template: '{BOOK}' }, 'UNKNOWN_PLACEHOLDER'],
    ['每日占位符未启用', { template: '{SAINT}', variables: {} }, 'DAILY_PLAN_DISABLED'],
    ['variables 非普通对象', { variables: [] }, 'INVALID_VARIABLES'],
    ['同时配置两类目标', { recipients: ['120363000000000000@g.us'] }, 'INVALID_DESTINATION'],
    ['没有配置目标', { broadcastGroup: undefined }, 'INVALID_DESTINATION'],
    ['接收者为空', { broadcastGroup: undefined, recipients: [] }, 'INVALID_RECIPIENTS'],
    ['接收者不是严格 JID', { broadcastGroup: undefined, recipients: ['not-a-jid'] }, 'INVALID_RECIPIENT'],
    ['引用不存在的群组', { broadcastGroup: 'missing' }, 'UNKNOWN_BROADCAST_GROUP'],
  ])('拒绝%s', (_label, overrides, detailCode) => {
    expectDefinitionFailure(
      () => validateScheduledMessageDefinition(createValidMessage(overrides), {
        broadcastGroups: validBroadcastGroups,
      }),
      detailCode,
    );
  });

  test('拒绝空广播群组及群组中的无效接收者', () => {
    expectDefinitionFailure(
      () => validateScheduledMessageDefinition(createValidMessage(), {
        broadcastGroups: { daily: [] },
      }),
      'EMPTY_BROADCAST_GROUP',
    );

    expectDefinitionFailure(
      () => validateScheduledMessageDefinition(createValidMessage(), {
        broadcastGroups: { daily: ['not-a-jid'] },
      }),
      'INVALID_RECIPIENT',
    );
  });

  test('配置级校验拒绝重复 id 并汇总多个错误', () => {
    const first = createValidMessage();
    const second = createValidMessage({
      name: ' ',
      time: '99:99',
    });

    expectDefinitionFailure(
      () => validateScheduledMessagesConfig({
        broadcastGroups: validBroadcastGroups,
        messages: [first, second],
      }),
      'DUPLICATE_ID',
    );

    try {
      validateScheduledMessagesConfig({
        broadcastGroups: validBroadcastGroups,
        messages: [first, second],
      });
    } catch (error) {
      expect(error.details).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_NAME' }),
        expect.objectContaining({ code: 'INVALID_TIME' }),
      ]));
    }
  });

  test('templates 存在时拒绝非数组结构', () => {
    expectDefinitionFailure(
      () => validateScheduledMessagesConfig({
        broadcastGroups: validBroadcastGroups,
        messages: [createValidMessage()],
        templates: {},
      }),
      'INVALID_TEMPLATES',
    );
  });

  test('模板库允许由 weeklySchedule 本地渲染的 BOOK，但不允许定时专用或未知变量', () => {
    const validConfig = {
      broadcastGroups: validBroadcastGroups,
      messages: [createValidMessage()],
      templates: [createValidLocalTemplate()],
    };
    expect(validateScheduledMessagesConfig(validConfig)).toBe(validConfig);

    for (const content of ['{READING}', '{SAINT}', '{UNKNOWN}']) {
      expectDefinitionFailure(
        () => validateScheduledMessagesConfig({
          ...validConfig,
          templates: [createValidLocalTemplate({ content })],
        }),
        'UNKNOWN_LOCAL_TEMPLATE_PLACEHOLDER',
      );
    }
  });

  test('模板库拒绝无法覆盖当天的 weeklySchedule 与重复模板 ID', () => {
    const baseConfig = {
      broadcastGroups: validBroadcastGroups,
      messages: [createValidMessage()],
    };
    expectDefinitionFailure(
      () => validateScheduledMessagesConfig({
        ...baseConfig,
        templates: [createValidLocalTemplate({ weeklySchedule: [
          { day: 1, book: '出埃及记', chapter: 20 },
        ] })],
      }),
      'INVALID_WEEKLY_SCHEDULE',
    );

    expectDefinitionFailure(
      () => validateScheduledMessagesConfig({
        ...baseConfig,
        templates: [createValidLocalTemplate(), createValidLocalTemplate()],
      }),
      'DUPLICATE_TEMPLATE_ID',
    );
  });

  test('仓库现行 scheduled-messages.json 在原始环境变量模式下通过定义校验', async () => {
    const configPath = path.join(process.cwd(), 'data', 'scheduled-messages.json');
    const config = JSON.parse(await fs.readFile(configPath, 'utf8'));

    expect(validateScheduledMessagesConfig(config, {
      allowEnvPlaceholders: true,
    })).toBe(config);
  });
});
