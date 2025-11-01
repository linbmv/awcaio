<template>
  <div class="daily-bible-plan">
    <div class="plan-header">
      <h3>{{ currentDateString }}</h3>
      <button @click="refreshPlan" :disabled="loading" class="refresh-btn">刷新</button>
    </div>

    <div v-if="loading" class="loading">加载中...</div>

    <div v-else-if="readingPlan || saintCalendar" class="plan-content">
      <div v-if="readingPlan" class="reading-plan">
        <pre>{{ readingPlan.content }}</pre>
      </div>

      <div v-if="saintCalendar" class="saint-calendar">
        <pre>{{ saintCalendar.content }}</pre>
      </div>

      <div class="reading-status">
        <button
          @click="markAsRead"
          :disabled="!readingPlan || userReadStatus.is_read"
          class="mark-read-btn"
        >
          {{ userReadStatus.is_read ? '已读' : '标记为已读' }}
        </button>
      </div>
    </div>

    <div v-else class="no-plan">暂无今日读经计划</div>
  </div>
</template>

<script>
import { ref, onMounted } from 'vue'

export default {
  name: 'DailyBiblePlan',
  setup() {
    const readingPlan = ref(null)
    const saintCalendar = ref(null)
    const currentDateString = ref('')
    const loading = ref(false)
    const userReadStatus = ref({ is_read: false })

    const loadPlan = async () => {
      loading.value = true
      try {
        const today = new Date()
        const dateStr = today.toISOString().split('T')[0]
        currentDateString.value = `${today.getMonth() + 1}月${today.getDate()}日 (${getWeekday(today.getDay())})`

        // 获取读经计划
        const planResponse = await fetch(`/api/daily-plan?date=${dateStr}&type=reading`)
        if (planResponse.ok) {
          readingPlan.value = await planResponse.json()
        }

        // 获取圣徒日历
        const calendarResponse = await fetch(`/api/daily-plan?date=${dateStr}&type=calendar`)
        if (calendarResponse.ok) {
          saintCalendar.value = await calendarResponse.json()
        }

        // 获取用户阅读状态
        const token = localStorage.getItem('appPassword')
        if (token) {
          const statusResponse = await fetch(`/api/user-reading-status?date=${dateStr}`, {
            headers: {
              'user-id': token // 使用token作为用户标识
            }
          })
          if (statusResponse.ok) {
            userReadStatus.value = await statusResponse.json()
          }
        }
      } catch (error) {
        console.error('加载读经计划失败:', error)
      } finally {
        loading.value = false
      }
    }

    const refreshPlan = () => {
      loadPlan()
    }

    const markAsRead = async () => {
      const token = localStorage.getItem('appPassword')
      if (!token) {
        alert('请先登录')
        return
      }

      try {
        const today = new Date().toISOString().split('T')[0]
        const response = await fetch('/api/user-reading-status', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'user-id': token
          },
          body: JSON.stringify({ date: today })
        })

        if (response.ok) {
          userReadStatus.value.is_read = true
          alert('已标记为已读')
        } else {
          alert('标记失败，请重试')
        }
      } catch (error) {
        console.error('标记已读失败:', error)
        alert('操作失败，请重试')
      }
    }

    const getWeekday = (dayIndex) => {
      const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
      return weekdays[dayIndex]
    }

    onMounted(() => {
      loadPlan()
    })

    return {
      readingPlan,
      saintCalendar,
      currentDateString,
      loading,
      userReadStatus,
      loadPlan,
      refreshPlan,
      markAsRead
    }
  }
}
</script>

<style scoped>
.daily-bible-plan {
  padding: 20px;
  max-width: 800px;
  margin: 0 auto;
  background: #f9f9f9;
  border-radius: 8px;
  margin-bottom: 20px;
}

.plan-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}

.refresh-btn {
  padding: 8px 16px;
  background: #2196F3;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.refresh-btn:disabled {
  background: #cccccc;
  cursor: not-allowed;
}

.plan-content pre {
  white-space: pre-wrap;
  font-family: inherit;
  line-height: 1.6;
  background: #ffffff;
  padding: 15px;
  border-radius: 8px;
  margin: 10px 0;
  border: 1px solid #e0e0e0;
}

.reading-status {
  text-align: center;
  margin-top: 20px;
}

.mark-read-btn {
  padding: 10px 20px;
  background: #4CAF50;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 16px;
}

.mark-read-btn:disabled {
  background: #cccccc;
  cursor: not-allowed;
}

.loading {
  text-align: center;
  padding: 20px;
}

.no-plan {
  text-align: center;
  padding: 20px;
  color: #666;
}
</style>