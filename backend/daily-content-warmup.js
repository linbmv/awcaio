import { sendAlert } from './observability/alerts/notifier.js'

export function getDateInTimezone(timezone = 'Asia/Shanghai', offsetDays = 0) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const base = new Date()
  if (offsetDays) {
    base.setUTCDate(base.getUTCDate() + offsetDays)
  }
  return formatter.format(base)
}

function hasUsableContent(entry = null) {
  return Boolean(entry && typeof entry === 'object' && String(entry.content || '').trim())
}

export async function warmupDailyContent({
  db,
  timezone = 'Asia/Shanghai',
  phase = 'warmup',
  includeTomorrowReading = true,
  notifyOnSuccess = false,
  notifyOnFailure = true,
} = {}) {
  if (!db) {
    throw new Error('daily content warmup requires db')
  }

  const today = getDateInTimezone(timezone, 0)
  const tomorrow = getDateInTimezone(timezone, 1)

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
      await sendAlert({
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
      })
    }

    if (!result.success && notifyOnFailure) {
      await sendAlert({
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
      })
    }

    return result
  } catch (error) {
    if (notifyOnFailure) {
      await sendAlert({
        title: `每日内容预热异常（${phase}）`,
        message: `${today} 预热异常：${error.message}`,
        severity: phase === 'preflight' ? 'critical' : 'error',
        notifyBark: true,
        metadata: { phase, today, tomorrow, includeTomorrowReading },
      })
    }
    throw error
  }
}
