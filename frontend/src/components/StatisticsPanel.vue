<template>
  <!-- 这个组件主要用于统计逻辑，实际UI在App.vue中显示 -->
</template>

<script setup>
import { watch, onMounted } from 'vue'
import apiService from '../services/api'

const props = defineProps({
  users: {
    type: Array,
    required: true
  }
})

const emit = defineEmits(['update-statistics'])

let refreshTimer = null

function scheduleRefresh(delay = 300) {
  if (refreshTimer) {
    clearTimeout(refreshTimer)
  }
  refreshTimer = setTimeout(() => {
    refreshStatistics()
  }, delay)
}

async function refreshStatistics() {
  try {
    const response = await apiService.getStatistics()
    const payload = response?.data || {}
    emit('update-statistics', payload.text || payload.statistics || '')
  } catch (error) {
    console.error('获取后端统计失败:', error)
    emit('update-statistics', '')
  }
}

watch(
  () => props.users,
  () => {
    scheduleRefresh()
  },
  { deep: true }
)

onMounted(async () => {
  await refreshStatistics()
})
</script>

<style scoped>
/* 样式将在main.css中定义 */
</style>