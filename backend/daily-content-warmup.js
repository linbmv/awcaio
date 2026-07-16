import { sendAlert } from './observability/alerts/notifier.js'

export const DEFAULT_DAILY_CONTENT_TIMEZONE = 'Asia/Shanghai'

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function toValidInstant(now) {
  const instant = now instanceof Date ? new Date(now.getTime()) : new Date(now)
  if (Number.isNaN(instant.getTime())) {
    throw new TypeError('daily content now 必须是有效时间')
  }
  return instant
}

export function isValidISODate(value) {
  if (typeof value !== 'string') return false
  const match = value.match(ISO_DATE_PATTERN)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const candidate = new Date(Date.UTC(year, month - 1, day))
  return candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day
}

export function addDaysToISODate(value, offsetDays = 0) {
  if (!isValidISODate(value)) {
    throw new TypeError('date 必须是有效的 YYYY-MM-DD 日期')
  }
  if (!Number.isInteger(offsetDays)) {
    throw new TypeError('offsetDays 必须是整数')
  }
  const [year, month, day] = value.split('-').map(Number)
  const candidate = new Date(Date.UTC(year, month - 1, day + offsetDays))
  return candidate.toISOString().slice(0, 10)
}

export function getDateInTimezone(
  timezone = DEFAULT_DAILY_CONTENT_TIMEZONE,
  offsetDays = 0,
  now = new Date(),
) {
  if (!Number.isInteger(offsetDays)) {
    throw new TypeError('offsetDays 必须是整数')
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = Object.fromEntries(
    formatter
      .formatToParts(toValidInstant(now))
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value]),
  )
  const localDate = `${parts.year}-${parts.month}-${parts.day}`
  return addDaysToISODate(localDate, offsetDays)
}

export function hasUsableContent(entry = null) {
  return Boolean(entry && typeof entry === 'object' && String(entry.content || '').trim())
}

export class DailyContentNotReadyError extends Error {
  constructor(result) {
    const missing = Array.isArray(result?.missing) ? result.missing : []
    super(`每日内容未就绪: ${missing.join(', ') || 'unknown'}`)
    this.name = 'DailyContentNotReadyError'
    this.code = 'DAILY_CONTENT_NOT_READY'
    this.statusCode = 503
    this.result = result
    this.missing = [...missing]
  }
}

async function sendAlertBestEffort(payload, {
  logger = console,
  level = 'warn',
  failureLogMessage = '每日内容通知发送失败:',
} = {}) {
  try {
    await sendAlert(payload)
    return true
  } catch (error) {
    try {
      const log = logger?.[level]
      if (typeof log === 'function') log.call(logger, failureLogMessage, error)
    } catch {
      // 通知与日志都属于旁路，不能覆盖内容 readiness 或原始仓储异常。
    }
    return false
  }
}

export async function warmupDailyContent({
  db,
  timezone = 'Asia/Shanghai',
  phase = 'warmup',
  includeTomorrowReading = true,
  notifyOnSuccess = false,
  notifyOnFailure = true,
  now = new Date(),
  logger = console,
} = {}) {
  if (!db) {
    throw new Error('daily content warmup requires db')
  }

  const today = getDateInTimezone(timezone, 0, now)
  const tomorrow = getDateInTimezone(timezone, 1, now)

  try {
    const [readingToday, saintToday, readingTomorrow] = await Promise.all([
      db.getBibleReadingPlan(today),
      db.getSaintCalendar(today, { forSend: true }),
      includeTomorrowReading ? db.getBibleReadingPlan(tomorrow) : Promise.resolve(null),
    ])

    const result = {
      today,
      tomorrow,
      phase,
      readingTodayReady: hasUsableContent(readingToday),
      saintTodayReady: hasUsableContent(saintToday),
      readingTomorrowReady: includeTomorrowReading ? hasUsableContent(readingTomorrow) : null,
      readingToday,
      saintToday,
      readingTomorrow,
      success: false,
      missing: [],
    }

    if (!result.readingTodayReady) result.missing.push('reading_today')
    if (!result.saintTodayReady) result.missing.push('saint_today')
    if (includeTomorrowReading && !result.readingTomorrowReady) result.missing.push('reading_tomorrow')

    result.success = result.missing.length === 0

    if (result.success && notifyOnSuccess) {
      await sendAlertBestEffort({
        title: `每日内容预热成功（${phase}）`,
        message: `${today} 读经计划与圣徒日历已就绪${includeTomorrowReading ? `；${tomorrow} 读经计划已预热` : ''}`,
        severity: 'info',
        notifyBark: true,
        metadata: {
          phase,
          today,
          tomorrow,
          includeTomorrowReading,
        },
      }, {
        logger,
        level: 'warn',
        failureLogMessage: `每日内容预热成功通知发送失败（${phase}）:`,
      })
    }

    if (!result.success && notifyOnFailure) {
      await sendAlertBestEffort({
        title: `每日内容预热失败（${phase}）`,
        message: `${today} 数据未就绪：${result.missing.join(', ')}`,
        severity: phase === 'preflight' ? 'critical' : 'error',
        notifyBark: true,
        metadata: {
          phase,
          today,
          tomorrow,
          includeTomorrowReading,
          missing: result.missing,
        },
      }, {
        logger,
        level: 'error',
        failureLogMessage: `每日内容预热失败通知发送失败（${phase}）:`,
      })
    }

    return result
  } catch (error) {
    if (notifyOnFailure) {
      await sendAlertBestEffort({
        title: `每日内容预热异常（${phase}）`,
        message: `${today} 预热异常：${error.message}`,
        severity: phase === 'preflight' ? 'critical' : 'error',
        notifyBark: true,
        metadata: { phase, today, tomorrow, includeTomorrowReading },
      }, {
        logger,
        level: 'error',
        failureLogMessage: `每日内容预热异常通知发送失败（${phase}）:`,
      })
    }
    throw error
  }
}

export async function requireDailyContentWarmup(options = {}) {
  const result = await warmupDailyContent(options)
  if (!result.success) {
    throw new DailyContentNotReadyError(result)
  }
  return result
}

export function createRequiredDailyContentWarmupHandler({
  logger = console,
  failureLogMessage = '每日内容预热任务执行失败:',
  ...options
} = {}) {
  return async () => {
    try {
      return await requireDailyContentWarmup({ ...options, logger })
    } catch (error) {
      try {
        if (typeof logger?.error === 'function') {
          logger.error(failureLogMessage, error)
        }
      } catch {
        // 日志同样是旁路，不能覆盖 readiness 错误或仓储原始异常。
      }
      throw error
    }
  }
}
