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

const emit = defineEmits(['update-statistics', 'update-send-text'])

let refreshTimer = null
let requestVersion = 0

function scheduleRefresh(delay = 300) {
  if (refreshTimer) {
    clearTimeout(refreshTimer)
  }
  refreshTimer = setTimeout(() => {
    refreshStatistics()
  }, delay)
}

async function refreshStatistics() {
  // 版本号递增，丢弃先前请求的过期响应
  const version = ++requestVersion
  try {
    let payload
    if (props.activeGroupId) {
      const response = await apiService.getStatisticsPreview(props.activeGroupId)
      payload = response?.data || {}
    } else {
      const response = await apiService.getStatistics()
      payload = response?.data || {}
    }
    // 仅接受最新版本的响应
    if (version !== requestVersion) return
    const displayText = payload.displayText || payload.text || payload.statistics || ''
    const sendText = payload.text || payload.statistics || ''
    emit('update-statistics', displayText)
    emit('update-send-text', sendText)
  } catch (error) {
    if (version !== requestVersion) return
    console.error('获取后端统计失败:', error)
    emit('update-statistics', '')
    emit('update-send-text', '')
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

// activeGroupId 通常在 fetchUsers/fetchGroupTabs 完成后才有值，
// 延迟首次加载避免在群组未就绪时请求无过滤的 /statistics
onMounted(() => {
  scheduleRefresh(500)
})
</script>

<style scoped>
/* 样式将在main.css中定义 */
</style>