<template>
  <div class="daily-bible-plan">
    <!-- 显示加载状态 -->
    <div v-if="loading" class="loading">
      <div class="loading-spinner"></div>
      <span class="loading-text">正在加载读经计划...</span>
    </div>

    <!-- 显示读经计划 -->
    <div v-else-if="readingPlan" class="reading-plan">
      <span class="content">❤️{{ currentYear }}读经计划❤️ {{ formatDate(readingPlan.date) }} {{ readingPlanChapters }}</span>
    </div>

    <!-- 无数据状态 -->
    <div v-else class="no-data">
      <span>暂无读经计划</span>
    </div>
  </div>
</template>

<script>
import { ref, onMounted, computed, watch, onUnmounted } from 'vue'

export default {
  name: 'DailyBiblePlan',
  setup() {
    const readingPlan = ref(null)
    const loading = ref(false)
    const currentDate = ref(new Date().toISOString().split('T')[0]) // 添加当前日期引用

    // 计算属性：获取当前年份
    const currentYear = computed(() => {
      return new Date().getFullYear()
    })

    // 计算属性：格式化日期 - 使用当前系统日期，不依赖API返回的日期字符串
    const formatDate = (dateStr) => {
      // 直接使用当前系统日期计算星期，避免API返回的日期格式解析问题
      const now = new Date()
      const month = now.getMonth() + 1
      const day = now.getDate()
      const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
      const weekday = weekdays[now.getDay()]
      return `${month}月${day}日 (${weekday})`
    }

    // 计算属性：获取读经章节
    const readingPlanChapters = computed(() => {
      if (!readingPlan.value || !readingPlan.value.chapters) {
        return ''
      }
      return readingPlan.value.chapters.join(' ')
    })

    const loadPlan = async () => {
      loading.value = true
      try {
        const today = new Date()
        const dateStr = today.toISOString().split('T')[0]

        // 清理旧日期的缓存
        if (currentDate.value && currentDate.value !== dateStr) {
          const oldCacheKey = `daily-plan-${currentDate.value}`
          const oldTimestampKey = `daily-plan-${currentDate.value}-timestamp`
          localStorage.removeItem(oldCacheKey)
          localStorage.removeItem(oldTimestampKey)
          console.log('已清理旧日期缓存:', currentDate.value)
        }

        currentDate.value = dateStr // 更新当前日期

        // 优先从本地缓存读取，立即显示
        const cachedPlan = localStorage.getItem(`daily-plan-${dateStr}`)
        if (cachedPlan) {
          try {
            readingPlan.value = JSON.parse(cachedPlan)
            // 如果有缓存数据，立即停止加载状态
            loading.value = false
          } catch (e) {
            console.log('缓存数据解析失败:', e)
          }
        }

        // 检查缓存时间，如果缓存不超过1小时，则不重新请求
        const CACHE_MAX_AGE = 60 * 60 * 1000 // 1小时
        const cacheTimestamp = localStorage.getItem(`daily-plan-${dateStr}-timestamp`)
        const isCacheValid = cacheTimestamp && (Date.now() - parseInt(cacheTimestamp)) < CACHE_MAX_AGE

        // 如果没有缓存或缓存已过期，则从服务器获取
        if (!readingPlan.value || !isCacheValid) {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 30000); // 30秒超时

          try {
            const baseURL = import.meta.env.VITE_API_BASE || '/api';
            const planResponse = await fetch(`${baseURL}/daily-plan?date=${dateStr}&type=reading`, {
              signal: controller.signal
            });

            clearTimeout(timeoutId);

            if (planResponse.ok) {
              const freshPlan = await planResponse.json()
              readingPlan.value = freshPlan
              // 保存数据和时间戳
              localStorage.setItem(`daily-plan-${dateStr}`, JSON.stringify(freshPlan))
              localStorage.setItem(`daily-plan-${dateStr}-timestamp`, Date.now().toString())
              console.log('数据已从服务器更新:', dateStr)
            }
          } catch (error) {
            if (error.name !== 'AbortError') {
              console.log('获取数据失败:', error.message)
            }
          } finally {
            loading.value = false
          }
        } else {
          // 缓存有效，不需要请求服务器
          console.log('使用缓存数据:', dateStr)
          loading.value = false
        }
      } catch (error) {
        console.error('加载读经计划失败:', error)
        loading.value = false
      }
    }

    // 检查日期是否变化的函数
    const checkDateChange = () => {
      const today = new Date().toISOString().split('T')[0]
      if (currentDate.value !== today) {
        loadPlan() // 日期变化时重新加载
      }
    }

    // 定时检查日期变化（每分钟检查一次）
    let dateCheckInterval = null

    onMounted(() => {
      loadPlan()
      // 每分钟检查一次日期是否变化
      dateCheckInterval = setInterval(checkDateChange, 60000) // 60秒检查一次
    })

    // 组件卸载时清理定时器
    onUnmounted(() => {
      if (dateCheckInterval) {
        clearInterval(dateCheckInterval)
      }
    })

    return {
      readingPlan,
      currentYear,
      formatDate,
      readingPlanChapters,
      loading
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