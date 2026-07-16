const SHANGHAI_TIME_ZONE = 'Asia/Shanghai'

const shanghaiDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SHANGHAI_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function getShanghaiDateParts(now = new Date()) {
  const values = {}
  for (const part of shanghaiDateFormatter.formatToParts(now)) {
    if (part.type === 'year' || part.type === 'month' || part.type === 'day') {
      values[part.type] = Number(part.value)
    }
  }

  const { year, month, day } = values
  const candidate = new Date(Date.UTC(year, month - 1, day))
  if (
    !Number.isInteger(year)
    || !Number.isInteger(month)
    || !Number.isInteger(day)
    || candidate.getUTCFullYear() !== year
    || candidate.getUTCMonth() !== month - 1
    || candidate.getUTCDate() !== day
  ) {
    throw new RangeError('无法解析 Asia/Shanghai 日历日期')
  }

  return Object.freeze({
    year,
    month,
    day,
    weekdayIndex: candidate.getUTCDay(),
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  })
}

export function getShanghaiDateString(now = new Date()) {
  return getShanghaiDateParts(now).date
}

export { SHANGHAI_TIME_ZONE }
