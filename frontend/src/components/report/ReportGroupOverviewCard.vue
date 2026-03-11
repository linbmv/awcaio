<template>
  <div class="overview-card" :class="{ 'card-loading': isLoading }" @click="$emit('open')">
    <div class="card-header">
      <h3 class="group-name" :title="group?.name || group?.subject || group?.id">
        {{ group?.name || group?.subject || group?.id || '未知群组' }}
      </h3>
      <span v-if="isLoading" class="loading-dot"></span>
    </div>

    <div class="card-body">
      <div class="stat-row">
        <span class="stat-label">消息数</span>
        <span class="stat-value">{{ overview?.messageCount ?? '-' }}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">打卡记录</span>
        <span class="stat-value">{{ overview?.recordCount ?? '-' }}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">自动记录</span>
        <span class="stat-value">{{ overview?.autoRecordCount ?? '-' }}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">待处理</span>
        <span class="stat-value pending" :class="{ 'has-pending': (overview?.pendingCount || 0) > 0 }">
          {{ overview?.pendingCount ?? '-' }}
        </span>
      </div>
      <div v-if="overview?.lastRefreshAt" class="refresh-time">
        最近刷新：{{ formatTime(overview.lastRefreshAt) }}
      </div>
    </div>

    <div class="card-actions" @click.stop>
      <button
        class="btn-card"
        :disabled="loadingState?.refresh"
        @click="$emit('refresh')"
      >
        {{ loadingState?.refresh ? '刷新中...' : '刷新数据' }}
      </button>
      <button
        class="btn-card btn-card--secondary"
        :disabled="loadingState?.statistics"
        @click="$emit('rerun-statistics')"
      >
        {{ loadingState?.statistics ? '发送中...' : '补跑统计' }}
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  group: { type: Object, default: null },
  overview: { type: Object, default: null },
  loadingState: { type: Object, default: () => ({}) }
})

defineEmits(['open', 'refresh', 'rerun-statistics'])

const isLoading = computed(() =>
  props.loadingState?.overview || props.loadingState?.detail
)

function formatTime(ts) {
  if (!ts) return '-'
  const d = new Date(ts)
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}
</script>

<style scoped>
.overview-card {
  background: white;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  padding: 1rem;
  cursor: pointer;
  transition: all 0.2s;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.overview-card:hover {
  border-color: #93c5fd;
  box-shadow: 0 4px 12px rgba(59, 130, 246, 0.08);
}

.overview-card.card-loading {
  opacity: 0.7;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.group-name {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 600;
  color: #1e293b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.loading-dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: #3b82f6;
  animation: pulse 1.2s ease-in-out infinite;
  flex-shrink: 0;
}

@keyframes pulse {
  0%, 100% { opacity: 0.4; }
  50% { opacity: 1; }
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
}

.stat-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.8125rem;
}

.stat-label {
  color: #64748b;
}

.stat-value {
  font-weight: 600;
  color: #334155;
}

.stat-value.pending.has-pending {
  color: #dc2626;
  font-weight: 700;
}

.refresh-time {
  font-size: 0.75rem;
  color: #94a3b8;
  margin-top: 0.25rem;
}

.card-actions {
  display: flex;
  gap: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px solid #f1f5f9;
}

.btn-card {
  flex: 1;
  padding: 0.375rem 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  background: #2563eb;
  color: white;
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s;
}

.btn-card:hover:not(:disabled) {
  background: #1d4ed8;
}

.btn-card--secondary {
  background: white;
  color: #475569;
  border-color: #e2e8f0;
}

.btn-card--secondary:hover:not(:disabled) {
  background: #f8fafc;
}

.btn-card:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
