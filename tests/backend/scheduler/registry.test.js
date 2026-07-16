import { jest } from '@jest/globals';

const scheduledJobs = [];
const validateMock = jest.fn(() => true);
const scheduleMock = jest.fn((_cronTime, handler) => {
  const job = {
    handler,
    stop: jest.fn(),
  };
  scheduledJobs.push(job);
  return job;
});
const counterIncMock = jest.fn();
const successTimestampSetMock = jest.fn();

jest.unstable_mockModule('node-cron', () => ({
  default: {
    validate: validateMock,
    schedule: scheduleMock,
  },
}));

jest.unstable_mockModule('../../../backend/observability/metrics/prometheus.js', () => ({
  cronJobCounter: { inc: counterIncMock },
  cronJobLastSuccessTimestamp: { set: successTimestampSetMock },
}));

const { SchedulerRegistry } = await import('../../../backend/scheduler/registry.js');
const { createRequiredDailyContentWarmupHandler } = await import('../../../backend/daily-content-warmup.js');

const successfulResult = (jobId = 'task-1') => ({
  success: true,
  status: 'success',
  jobId,
  summary: { total: 2, succeeded: 2, failed: 0 },
  results: [],
});

describe('SchedulerRegistry F1 结果语义', () => {
  let registry;

  beforeEach(() => {
    jest.clearAllMocks();
    scheduledJobs.length = 0;
    validateMock.mockReturnValue(true);
    registry = new SchedulerRegistry();
  });

  test('结构化 success 才更新 lastSuccessAt 和成功指标', async () => {
    registry.registerCron({
      id: 'task-1',
      cronTime: '* * * * *',
      handler: jest.fn().mockResolvedValue(successfulResult()),
    });

    await expect(registry.runTask('task-1')).resolves.toEqual(successfulResult());

    const task = registry.getTask('task-1');
    expect(task.lastSuccessAt).not.toBeNull();
    expect(task.lastFailureAt).toBeNull();
    expect(task.lastResult).toEqual(successfulResult());
    expect(task.counts).toEqual({ total: 1, success: 1, partial: 0, failed: 0, busy: 0 });
    expect(counterIncMock).toHaveBeenCalledWith({ job: 'task-1', status: 'success' });
    expect(successTimestampSetMock).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['partial', 'partial', 'partial'],
    ['failed', 'failed', 'failure'],
  ])('结构化 %s 记录失败时间且不更新成功时间', async (_label, status, metricStatus) => {
    const result = {
      success: false,
      status,
      jobId: 'task-1',
      summary: { total: 2, succeeded: status === 'partial' ? 1 : 0, failed: status === 'partial' ? 1 : 2 },
      results: [],
      code: status === 'partial' ? 'PARTIAL_DELIVERY' : 'DELIVERY_FAILED',
      error: 'delivery failed',
    };
    registry.registerCron({
      id: 'task-1',
      cronTime: '* * * * *',
      handler: jest.fn().mockResolvedValue(result),
    });

    await expect(registry.runTask('task-1')).resolves.toEqual(result);

    const task = registry.getTask('task-1');
    expect(task.lastSuccessAt).toBeNull();
    expect(task.lastFailureAt).not.toBeNull();
    expect(task.lastError).toBe('delivery failed');
    expect(task.lastResult).toEqual(result);
    expect(task.counts[status]).toBe(1);
    expect(counterIncMock).toHaveBeenCalledWith({ job: 'task-1', status: metricStatus });
    expect(successTimestampSetMock).not.toHaveBeenCalled();
  });

  test('重叠运行返回 busy，并记录结果但不更新成功或失败时间', async () => {
    let releaseHandler;
    registry.registerCron({
      id: 'task-1',
      cronTime: '* * * * *',
      handler: jest.fn(() => new Promise(resolve => {
        releaseHandler = resolve;
      })),
    });

    const firstRun = registry.runTask('task-1');
    await new Promise(resolve => setTimeout(resolve, 0));
    const busyResult = await registry.runTask('task-1');

    expect(busyResult).toEqual({
      success: false,
      status: 'busy',
      jobId: 'task-1',
      summary: { total: 0, succeeded: 0, failed: 0 },
      results: [],
      code: 'JOB_BUSY',
      error: '任务正在执行中',
    });
    let task = registry.getTask('task-1');
    expect(task.lastSuccessAt).toBeNull();
    expect(task.lastFailureAt).toBeNull();
    expect(task.lastResult).toEqual(busyResult);
    expect(task.counts).toEqual({ total: 1, success: 0, partial: 0, failed: 0, busy: 1 });

    releaseHandler(successfulResult());
    await firstRun;
    task = registry.getTask('task-1');
    expect(task.counts).toEqual({ total: 2, success: 1, partial: 0, failed: 0, busy: 1 });
  });

  test('旧 handler 返回 undefined 仍按成功处理', async () => {
    registry.registerCron({
      id: 'legacy-task',
      cronTime: '* * * * *',
      handler: jest.fn().mockResolvedValue(undefined),
    });

    const result = await registry.runTask('legacy-task');

    expect(result).toEqual({
      success: true,
      status: 'success',
      jobId: 'legacy-task',
      summary: { total: 0, succeeded: 0, failed: 0 },
      results: [],
    });
    expect(registry.getTask('legacy-task').lastSuccessAt).not.toBeNull();
  });

  test('无 status 但显式 success=false 的结构化结果按失败处理', async () => {
    registry.registerCron({
      id: 'reported-failure',
      cronTime: '* * * * *',
      handler: jest.fn().mockResolvedValue({ success: false, error: 'content missing' }),
    });

    const result = await registry.runTask('reported-failure');

    expect(result).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      jobId: 'reported-failure',
      error: 'content missing',
    }));
    const task = registry.getTask('reported-failure');
    expect(task.lastSuccessAt).toBeNull();
    expect(task.lastFailureAt).not.toBeNull();
    expect(task.counts.failed).toBe(1);
  });

  test('handler 抛错记录结构化失败后继续向调用者抛出原错误', async () => {
    const error = Object.assign(new Error('handler exploded'), { code: 'UPSTREAM_FAILED' });
    registry.registerCron({
      id: 'throwing-task',
      cronTime: '* * * * *',
      handler: jest.fn().mockRejectedValue(error),
    });

    await expect(registry.runTask('throwing-task')).rejects.toBe(error);

    const task = registry.getTask('throwing-task');
    expect(task.lastSuccessAt).toBeNull();
    expect(task.lastFailureAt).not.toBeNull();
    expect(task.lastResult).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code: 'UPSTREAM_FAILED',
      error: 'handler exploded',
    }));
    expect(task.counts.failed).toBe(1);
  });

  test('每日内容 success=false 通过 required handler 传播到 registry 失败状态', async () => {
    const logger = { error: jest.fn() };
    const handler = createRequiredDailyContentWarmupHandler({
      db: {
        getBibleReadingPlan: jest.fn().mockResolvedValue(null),
        getSaintCalendar: jest.fn().mockResolvedValue(null),
      },
      timezone: 'Asia/Shanghai',
      includeTomorrowReading: false,
      notifyOnFailure: false,
      now: new Date('2026-03-10T16:01:00.000Z'),
      logger,
    });
    registry.registerCron({
      id: 'daily-content-fetch',
      cronTime: '* * * * *',
      handler,
    });

    await expect(registry.runTask('daily-content-fetch')).rejects.toMatchObject({
      code: 'DAILY_CONTENT_NOT_READY',
      missing: ['reading_today', 'saint_today'],
    });

    const task = registry.getTask('daily-content-fetch');
    expect(task.lastSuccessAt).toBeNull();
    expect(task.lastFailureAt).not.toBeNull();
    expect(task.lastResult).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code: 'DAILY_CONTENT_NOT_READY',
    }));
    expect(task.counts.failed).toBe(1);
    expect(counterIncMock).toHaveBeenCalledWith({ job: 'daily-content-fetch', status: 'failure' });
    expect(successTimestampSetMock).not.toHaveBeenCalled();
  });

  test('同 ID 重新注册保留运行历史并停止旧 cron job', async () => {
    registry.registerCron({
      id: 'task-1',
      cronTime: '* * * * *',
      handler: jest.fn().mockResolvedValue({
        success: false,
        status: 'partial',
        jobId: 'task-1',
        summary: { total: 2, succeeded: 1, failed: 1 },
        results: [],
        error: 'one failed',
      }),
    });
    await registry.runTask('task-1');
    const before = registry.getTask('task-1');
    const oldJob = scheduledJobs[0];

    registry.registerCron({
      id: 'task-1',
      name: 'replacement',
      cronTime: '*/2 * * * *',
      handler: jest.fn().mockResolvedValue(successfulResult()),
    });

    const after = registry.getTask('task-1');
    expect(oldJob.stop).toHaveBeenCalledTimes(1);
    expect(after.lastRunAt).toBe(before.lastRunAt);
    expect(after.lastSuccessAt).toBe(before.lastSuccessAt);
    expect(after.lastFailureAt).toBe(before.lastFailureAt);
    expect(after.lastResult).toEqual(before.lastResult);
    expect(after.counts).toEqual(before.counts);
  });

  test('runTask 对未知任务抛出 typed error', async () => {
    await expect(registry.runTask('missing-task')).rejects.toMatchObject({
      code: 'TASK_NOT_FOUND',
      message: '找不到调度任务: missing-task',
    });
  });
});
