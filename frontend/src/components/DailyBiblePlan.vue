<template>
  <div class="daily-bible-plan" :aria-busy="loading">
    <!-- 显示加载状态 -->
    <div v-if="loading" class="loading" role="status" aria-live="polite">
      <div class="loading-spinner" aria-hidden="true"></div>
      <span class="loading-text">正在加载读经计划...</span>
    </div>

    <!-- 显示错误状态；失败后不继续展示上一业务日内容 -->
    <div v-else-if="errorMessage" class="error-message" role="alert" aria-live="assertive">
      <span>{{ errorMessage }}</span>
    </div>

    <!-- 显示读经计划 -->
    <div v-else-if="readingPlan" class="reading-plan">
      <span class="content">❤️{{ currentYear }}读经计划❤️ {{ formattedPlanDate }} {{ readingPlanChapters }}</span>
    </div>

    <!-- 无数据状态 -->
    <div v-else class="no-data" role="status">
      <span>暂无读经计划</span>
    </div>
  </div>
</template>

<script>
import { ref, onMounted, computed, onUnmounted } from 'vue'
import api from '../services/http-client'
import { getShanghaiDateString } from '../utils/shanghai-date'

const DATE_CHECK_INTERVAL_MS = 60 * 1000
const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

function buildDateParts(year, month, day) {
  const candidate = new Date(Date.UTC(year, month - 1, day))
  if (
    !Number.isInteger(year)
    || !Number.isInteger(month)
    || !Number.isInteger(day)
    || candidate.getUTCFullYear() !== year
    || candidate.getUTCMonth() !== month - 1
    || candidate.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day, weekdayIndex: candidate.getUTCDay() }
}

function parseFullDate(dateStr) {
  const match = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  return buildDateParts(Number(match[1]), Number(match[2]), Number(match[3]))
}

function responseMatchesDate(data, requestDate) {
  const requestDateParts = parseFullDate(requestDate)
  if (!requestDateParts) return false

  let confirmed = false
  for (const rawIdentity of [data?.date, data?.id]) {
    if (rawIdentity === undefined || rawIdentity === null || rawIdentity === '') continue

    const fullDate = parseFullDate(rawIdentity)
    if (fullDate) {
      if (
        fullDate.year !== requestDateParts.year
        || fullDate.month !== requestDateParts.month
        || fullDate.day !== requestDateParts.day
      ) {
        return false
      }
      confirmed = true
      continue
    }

    const recurringMatch = String(rawIdentity).trim().match(/^(\d{1,2})-(\d{1,2})$/)
    const recurringDate = recurringMatch
      ? buildDateParts(
        requestDateParts.year,
        Number(recurringMatch[1]),
        Number(recurringMatch[2])
      )
      : null
    if (
      !recurringDate
      || recurringDate.month !== requestDateParts.month
      || recurringDate.day !== requestDateParts.day
    ) {
      return false
    }
    confirmed = true
  }
  return confirmed
}

function normalizeChapters(chapters) {
  if (!Array.isArray(chapters) || chapters.length === 0) return null
  const normalized = []
  for (const chapter of chapters) {
    if (typeof chapter !== 'string' || !chapter.trim()) return null
    normalized.push(chapter.trim())
  }
  return normalized
}

function normalizePlanDisplay(data) {
  const chapters = normalizeChapters(data?.chapters)
  if (chapters) {
    return { chapters, text: chapters.join(' ') }
  }

  const content = typeof data?.content === 'string' ? data.content.trim() : ''
  if (!content) return null
  return { chapters: [], text: content }
}

export default {
  name: 'DailyBiblePlan',
  setup() {
    const readingPlan = ref(null)
    const loading = ref(false)
    const errorMessage = ref('')
    const loadedDate = ref(null)
    const pendingDate = ref(null)

    const displayedDate = computed(() => parseFullDate(loadedDate.value))
    const currentYear = computed(() => displayedDate.value?.year || '')
    const formattedPlanDate = computed(() => {
      const date = displayedDate.value
      if (!date) return ''
      return `${date.month}月${date.day}日 (${weekdays[date.weekdayIndex]})`
    })

    const readingPlanChapters = computed(() => {
      return readingPlan.value?.displayText || ''
    })

    let requestSequence = 0
    let unmounted = false
    let dateCheckInterval = null

    const loadPlanForDate = async (dateSnapshot) => {
      const requestId = ++requestSequence
      pendingDate.value = dateSnapshot
      loading.value = true
      errorMessage.value = ''
      try {
        const { data } = await api.get('/daily-plan', {
          params: { date: dateSnapshot, type: 'reading' },
          timeout: 30000
        })
        if (unmounted || requestId !== requestSequence) return false
        const responseBusinessDate = getShanghaiDateString()
        if (responseBusinessDate !== dateSnapshot) {
          // 请求可能恰好跨过上海午夜；不要等下一次分钟轮询，也不能短暂提交旧日内容。
          void loadPlanForDate(responseBusinessDate)
          return false
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('读经计划响应格式无效')
        }
        const display = normalizePlanDisplay(data)
        if (!responseMatchesDate(data, dateSnapshot) || !display) {
          throw new Error('读经计划响应内容无效')
        }
        readingPlan.value = {
          ...data,
          chapters: display.chapters,
          displayText: display.text
        }
        loadedDate.value = dateSnapshot
        errorMessage.value = ''
        return true
      } catch (error) {
        if (unmounted || requestId !== requestSequence) return false
        readingPlan.value = null
        errorMessage.value = '读经计划加载失败，将在一分钟后自动重试'
        if (error?.code !== 'ERR_CANCELED') {
          console.error('获取读经计划失败:', error?.message || error)
        }
        return false
      } finally {
        if (!unmounted && requestId === requestSequence) {
          pendingDate.value = null
          loading.value = false
        }
      }
    }

    const checkDateChange = () => {
      const today = getShanghaiDateString()
      if (loadedDate.value !== today && pendingDate.value !== today) {
        void loadPlanForDate(today)
      }
    }

    onMounted(() => {
      const initialDateSnapshot = getShanghaiDateString()
      void loadPlanForDate(initialDateSnapshot)
      dateCheckInterval = setInterval(checkDateChange, DATE_CHECK_INTERVAL_MS)
    })

    onUnmounted(() => {
      unmounted = true
      requestSequence += 1
      if (dateCheckInterval !== null) {
        clearInterval(dateCheckInterval)
        dateCheckInterval = null
      }
    })

    return {
      readingPlan,
      loadedDate,
      currentYear,
      formattedPlanDate,
      readingPlanChapters,
      loading,
      errorMessage
    }
  }
}
</script>

<style scoped>
.daily-bible-plan {
  display: flex;
  justify-content: center;
  align-items: center;
  width: 100%;
  padding: 20px 0;
  font-family: Arial, sans-serif;
  font-size: 14px;
  line-height: 1.4;
  box-sizing: border-box;
  min-height: 60px;
}

/* 加载状态 */
.loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: #7f8c8d;
}

.loading-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid #e0e0e0;
  border-top: 2px solid #3498db;
  border-radius: 50%;
  animation: spin 1s linear infinite;
}

.loading-text {
  font-size: 14px;
  color: #7f8c8d;
}

.error-message {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #b42318;
  text-align: center;
}

@keyframes spin {
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
}

/* 读经计划 */
.reading-plan {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  text-align: center;
  max-width: 100%;
}

.content {
  color: #2c3e50;
  font-weight: normal;
  word-wrap: break-word;
  white-space: normal;
}

/* 无数据状态 */
.no-data {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #95a5a6;
  font-size: 14px;
}
</style>
