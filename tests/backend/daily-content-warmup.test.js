import { beforeEach, describe, expect, test, jest } from '@jest/globals'

const sendAlertMock = jest.fn().mockResolvedValue({ success: true })

jest.unstable_mockModule('../../backend/observability/alerts/notifier.js', () => ({
  sendAlert: sendAlertMock,
}))

const { warmupDailyContent } = await import('../../backend/daily-content-warmup.js')

describe('daily-content-warmup', () => {
  beforeEach(() => {
    jest.clearAllMocks()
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
    })

    expect(result.success).toBe(true)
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
    })

    expect(result.success).toBe(false)
    expect(result.missing).toEqual(expect.arrayContaining(['reading_today', 'saint_today']))
    expect(sendAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining('预热失败'),
      severity: 'critical',
      notifyBark: true,
    }))
  })
})
