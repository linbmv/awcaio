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
  },
  activeGroupId: {
    type: String,
    default: ''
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
    let payload
    if (props.activeGroupId) {
      const response = await apiService.getStatisticsPreview(props.activeGroupId)
      payload = response?.data || {}
    } else {
      const response = await apiService.getStatistics()
      payload = response?.data || {}
    }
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

watch(
  () => props.activeGroupId,
  () => {
    scheduleRefresh()
  }
)

onMounted(async () => {
  await refreshStatistics()
})
</script>

<style scoped>
/* 样式将在main.css中定义 */
</style>