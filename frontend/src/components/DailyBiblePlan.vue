<template>
  <div class="daily-bible-plan">

    <div v-if="loading" class="loading">加载中...</div>

    <div v-else-if="readingPlan" class="plan-content">
      <div v-if="readingPlan" class="reading-plan">
        <pre>{{ readingPlanNoNewlines }}</pre>
      </div>
    </div>

    <div v-else class="no-plan">暂无今日读经计划</div>
  </div>
</template>

<script>
import { ref, onMounted, computed } from 'vue'

export default {
  name: 'DailyBiblePlan',
  setup() {
    const readingPlan = ref(null)
    const loading = ref(false)

    // 计算属性：去掉换行符的读经计划（仅用于显示，原始数据保持不变）
    const readingPlanNoNewlines = computed(() => {
      if (!readingPlan.value || !readingPlan.value.content) {
        return ''
      }
      return readingPlan.value.content.replace(/\n/g, ' ')
    })

    const loadPlan = async () => {
      loading.value = true
      try {
        const today = new Date()
        const dateStr = today.toISOString().split('T')[0]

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
      loading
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

.plan-content pre {
  white-space: pre-wrap;
  font-family: inherit;
  line-height: 1.6;
  background: #ffffff;
  padding: 15px;
  border-radius: 8px;
  margin: 10px 0;
  border: 1px solid #e0e0e0;
  word-wrap: break-word;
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