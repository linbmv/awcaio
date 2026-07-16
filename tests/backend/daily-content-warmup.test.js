import { beforeEach, describe, expect, test, jest } from '@jest/globals'

const sendAlertMock = jest.fn().mockResolvedValue({ success: true })

jest.unstable_mockModule('../../backend/observability/alerts/notifier.js', () => ({
  sendAlert: sendAlertMock,
}))

const {
  addDaysToISODate,
  createRequiredDailyContentWarmupHandler,
  getDateInTimezone,
  isValidISODate,
  requireDailyContentWarmup,
  warmupDailyContent,
} = await import('../../backend/daily-content-warmup.js')

describe('daily-content-warmup', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('上海午夜与跨年边界使用同一业务日期并安全计算下一天', () => {
    const beforeShanghaiMidnight = new Date('2025-12-31T15:59:59.999Z')
    const atShanghaiMidnight = new Date('2025-12-31T16:00:00.000Z')

    expect(getDateInTimezone('Asia/Shanghai', 0, beforeShanghaiMidnight)).toBe('2025-12-31')
    expect(getDateInTimezone('Asia/Shanghai', 1, beforeShanghaiMidnight)).toBe('2026-01-01')
    expect(getDateInTimezone('Asia/Shanghai', 0, atShanghaiMidnight)).toBe('2026-01-01')
    expect(addDaysToISODate('2026-12-31', 1)).toBe('2027-01-01')
  })

  test.each([
    ['2026-02-28', true],
    ['2024-02-29', true],
    ['2026-02-29', false],
    ['2026-2-28', false],
    ['', false],
  ])('严格校验 YYYY-MM-DD 日期 %s', (value, expected) => {
    expect(isValidISODate(value)).toBe(expected)
  })

  test('00:01 预热成功时发送 Bark 成功通知', async () => {
    const db = {
      getBibleReadingPlan: jest.fn()
        .mockResolvedValueOnce({ id: '4-4', content: '今日读经计划' })
        .mockResolvedValueOnce({ id: '4-5', content: '明日读经计划' }),
      getSaintCalendar: jest.fn().mockResolvedValue({ id: '2026-04-04', content: '今日圣徒内容' }),
    }

    const result = await warmupDailyContent({
      db,
      timezone: 'Asia/Shanghai',
      phase: 'warmup',
      includeTomorrowReading: true,
      notifyOnSuccess: true,
      notifyOnFailure: true,
      now: new Date('2026-04-03T16:01:00.000Z'),
    })

    expect(result.success).toBe(true)
    expect(result).toEqual(expect.objectContaining({
      today: '2026-04-04',
      tomorrow: '2026-04-05',
    }))
    expect(db.getBibleReadingPlan).toHaveBeenNthCalledWith(1, '2026-04-04')
    expect(db.getBibleReadingPlan).toHaveBeenNthCalledWith(2, '2026-04-05')
    expect(db.getSaintCalendar).toHaveBeenCalledWith('2026-04-04', { forSend: true })
    expect(sendAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining('预热成功'),
      severity: 'info',
      notifyBark: true,
    }))
  })

  test('03:50 兜底失败时发送 Bark critical 通知', async () => {
    const db = {
      getBibleReadingPlan: jest.fn().mockResolvedValue(null),
      getSaintCalendar: jest.fn().mockResolvedValue(null),
    }

    const result = await warmupDailyContent({
      db,
      timezone: 'Asia/Shanghai',
      phase: 'preflight',
      includeTomorrowReading: false,
      notifyOnSuccess: false,
      notifyOnFailure: true,
      now: new Date('2026-04-03T19:50:00.000Z'),
    })

    expect(result.success).toBe(false)
    expect(result.missing).toEqual(expect.arrayContaining(['reading_today', 'saint_today']))
    expect(sendAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining('预热失败'),
      severity: 'critical',
      notifyBark: true,
    }))
  })

  test('成功通知拒绝时只记录 warning，不把已就绪内容改成失败', async () => {
    const alertError = new Error('bark unavailable')
    const logger = { warn: jest.fn(), error: jest.fn() }
    sendAlertMock.mockRejectedValueOnce(alertError)
    const db = {
      getBibleReadingPlan: jest.fn().mockResolvedValue({ content: '读经计划' }),
      getSaintCalendar: jest.fn().mockResolvedValue({ content: '圣徒日历' }),
    }

    const result = await warmupDailyContent({
      db,
      includeTomorrowReading: false,
      notifyOnSuccess: true,
      notifyOnFailure: true,
      now: new Date('2026-04-03T16:01:00.000Z'),
      logger,
    })

    expect(result.success).toBe(true)
    expect(logger.warn).toHaveBeenCalledWith(
      '每日内容预热成功通知发送失败（warmup）:',
      alertError,
    )
    expect(logger.error).not.toHaveBeenCalled()
  })

  test('缺失通知拒绝时仍按 readiness 抛 DAILY_CONTENT_NOT_READY', async () => {
    const alertError = new Error('failure alert unavailable')
    const logger = { warn: jest.fn(), error: jest.fn() }
    sendAlertMock.mockRejectedValueOnce(alertError)
    const db = {
      getBibleReadingPlan: jest.fn().mockResolvedValue(null),
      getSaintCalendar: jest.fn().mockResolvedValue(null),
    }

    await expect(requireDailyContentWarmup({
      db,
      includeTomorrowReading: false,
      notifyOnFailure: true,
      now: new Date('2026-04-03T16:01:00.000Z'),
      logger,
    })).rejects.toMatchObject({
      code: 'DAILY_CONTENT_NOT_READY',
      missing: ['reading_today', 'saint_today'],
    })
    expect(logger.error).toHaveBeenCalledWith(
      '每日内容预热失败通知发送失败（warmup）:',
      alertError,
    )
  })

  test('异常通知拒绝时保留原始仓储异常', async () => {
    const upstreamError = new Error('source read failed')
    const alertError = new Error('exception alert unavailable')
    const logger = { warn: jest.fn(), error: jest.fn() }
    sendAlertMock.mockRejectedValueOnce(alertError)
    const db = {
      getBibleReadingPlan: jest.fn().mockRejectedValue(upstreamError),
      getSaintCalendar: jest.fn().mockResolvedValue({ content: '圣徒日历' }),
    }

    await expect(warmupDailyContent({
      db,
      includeTomorrowReading: false,
      notifyOnFailure: true,
      now: new Date('2026-04-03T16:01:00.000Z'),
      logger,
    })).rejects.toBe(upstreamError)
    expect(logger.error).toHaveBeenCalledWith(
      '每日内容预热异常通知发送失败（warmup）:',
      alertError,
    )
  })

  test('required cron handler 将 success=false 转为 typed 异常并在日志后继续抛出', async () => {
    const logger = { error: jest.fn() }
    const db = {
      getBibleReadingPlan: jest.fn().mockResolvedValue(null),
      getSaintCalendar: jest.fn().mockResolvedValue(null),
    }
    const handler = createRequiredDailyContentWarmupHandler({
      db,
      timezone: 'Asia/Shanghai',
      phase: 'preflight',
      includeTomorrowReading: false,
      notifyOnFailure: false,
      now: new Date('2026-12-31T16:05:00.000Z'),
      logger,
      failureLogMessage: 'preflight failed:',
    })

    await expect(handler()).rejects.toMatchObject({
      name: 'DailyContentNotReadyError',
      code: 'DAILY_CONTENT_NOT_READY',
      statusCode: 503,
      missing: ['reading_today', 'saint_today'],
      result: expect.objectContaining({
        success: false,
        today: '2027-01-01',
      }),
    })
    expect(logger.error).toHaveBeenCalledWith('preflight failed:', expect.any(Error))
  })

  test('required cron handler 记录并传播仓储异常，不能吞错或记录假成功', async () => {
    const upstreamError = Object.assign(new Error('reading source unavailable'), { code: 'SOURCE_FAILED' })
    const logger = { error: jest.fn() }
    const db = {
      getBibleReadingPlan: jest.fn().mockRejectedValue(upstreamError),
      getSaintCalendar: jest.fn().mockResolvedValue({ content: '不会形成成功结果' }),
    }
    const handler = createRequiredDailyContentWarmupHandler({
      db,
      timezone: 'Asia/Shanghai',
      includeTomorrowReading: false,
      notifyOnFailure: false,
      now: new Date('2026-04-03T16:01:00.000Z'),
      logger,
    })

    await expect(handler()).rejects.toBe(upstreamError)
    expect(logger.error).toHaveBeenCalledWith('每日内容预热任务执行失败:', upstreamError)
  })

  test('required cron handler 的 logger 异常不能覆盖原始 readiness 错误', async () => {
    const loggerError = new Error('logger unavailable')
    const logger = { error: jest.fn(() => { throw loggerError }) }
    const handler = createRequiredDailyContentWarmupHandler({
      db: {
        getBibleReadingPlan: jest.fn().mockResolvedValue(null),
        getSaintCalendar: jest.fn().mockResolvedValue(null),
      },
      includeTomorrowReading: false,
      notifyOnFailure: false,
      now: new Date('2026-04-03T16:01:00.000Z'),
      logger,
    })

    await expect(handler()).rejects.toMatchObject({
      code: 'DAILY_CONTENT_NOT_READY',
      missing: ['reading_today', 'saint_today'],
    })
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})
