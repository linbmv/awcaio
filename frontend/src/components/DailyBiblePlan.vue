<template>
  <div v-if="readingPlan" class="daily-bible-plan">
    <div class="reading-plan">
      <span class="heart">❤️</span>
      <span class="title">2025读经计划</span>
      <span class="heart">❤️</span>
      <span class="date">{{ currentDateString }}</span>
      <span class="content">{{ readingPlanNoNewlines }}</span>
    </div>
  </div>
</template>

<script>
import { ref, onMounted, computed } from 'vue'

export default {
  name: 'DailyBiblePlan',
  setup() {
    const readingPlan = ref(null)
    const currentDateString = ref('')
    const loading = ref(false)

    // 计算属性：去掉换行符的读经计划（仅用于显示，原始数据保持不变）
    const readingPlanNoNewlines = computed(() => {
      if (!readingPlan.value || !readingPlan.value.content) {
        return ''
      }
      return readingPlan.value.content.replace(/\n/g, ' ')
    })

    // 计算属性：格式化日期
    const getFormattedDate = (date) => {
      const month = date.getMonth() + 1
      const day = date.getDate()
      const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
      const weekday = weekdays[date.getDay()]
      return `${month}月${day}日 ${weekday}`
    }

    const loadPlan = async () => {
      loading.value = true
      try {
        const today = new Date()
        const dateStr = today.toISOString().split('T')[0]
        currentDateString.value = getFormattedDate(today)

        // 获取读经计划
        const planResponse = await fetch(`/api/daily-plan?date=${dateStr}&type=reading`)
        if (planResponse.ok) {
          readingPlan.value = await planResponse.json()
        }
      } catch (error) {
        console.error('加载读经计划失败:', error)
      } finally {
        loading.value = false
      }
    }

    onMounted(() => {
      loadPlan()
    })

    return {
      readingPlan,
      readingPlanNoNewlines,
      currentDateString,
      loading
    }
  }
}
</script>

<style scoped>
.daily-bible-plan {
  display: inline-block;
  border: 2px solid #e74c3c;
  border-radius: 8px;
  padding: 10px 15px;
  background-color: #fff;
  font-family: Arial, sans-serif;
  font-size: 14px;
  line-height: 1.4;
  box-shadow: 0 2px 4px rgba(0,0,0,0.1);
  max-width: 100%;
  word-wrap: break-word;
}

.reading-plan {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.heart {
  font-size: 16px;
}

.title {
  font-weight: bold;
  color: #2c3e50;
}

.date {
  color: #7f8c8d;
  font-weight: normal;
}

.content {
  color: #2c3e50;
  font-weight: normal;
  flex: 1;
  min-width: 0;
}
</style>