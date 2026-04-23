<template>
  <div v-if="show" class="modal-overlay" @click="$emit('close')">
    <div class="modal-content" @click.stop>
      <h3 class="modal-title">状态时间线</h3>
      <p class="modal-subtitle">
        {{ user?.name || '未选择用户' }}
        <span v-if="user?.readingStateMeta?.currentSummary">· {{ user.readingStateMeta.currentSummary }}</span>
      </p>

      <div v-if="loading" class="timeline-loading">加载中...</div>
      <div v-else-if="timeline.length === 0" class="timeline-empty">暂无状态时间线</div>
      <ul v-else class="timeline-list">
        <li v-for="entry in timeline" :key="entry.id" class="timeline-item">
          <div class="timeline-head">
            <strong>{{ entry.label }}</strong>
            <span>{{ formatTime(entry.createdAt || entry.timestamp) }}</span>
          </div>
          <div v-if="entry.stateSummary" class="timeline-summary">{{ entry.stateSummary }}</div>
          <div v-if="entry.sourceLabel" class="timeline-summary">{{ entry.sourceLabel }}</div>
          <div v-if="entry.description" class="timeline-summary">{{ entry.description }}</div>
        </li>
      </ul>

      <div class="modal-actions">
        <button class="btn-secondary" @click="$emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
defineProps({
  show: Boolean,
  user: {
    type: Object,
    default: null,
  },
  timeline: {
    type: Array,
    default: () => [],
  },
  loading: Boolean,
})

defineEmits(['close'])

function formatTime(value) {
  if (!value) return '-'
  try {
    return new Date(value).toLocaleString()
  } catch {
    return String(value)
  }
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
}

.modal-content {
  width: min(36rem, 92vw);
  background: #fff;
  border-radius: 0.75rem;
  padding: 1rem;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
}

.modal-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
  color: #0f172a;
}

.modal-subtitle {
  margin: 0.35rem 0 1rem;
  color: #64748b;
  font-size: 0.8125rem;
}

.timeline-loading,
.timeline-empty {
  color: #64748b;
  font-size: 0.875rem;
  padding: 0.5rem 0;
}

.timeline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.timeline-item {
  border-left: 2px solid #cbd5e1;
  padding-left: 0.75rem;
}

.timeline-head {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.8125rem;
}

.timeline-summary {
  color: #334155;
  font-size: 0.8125rem;
  margin-top: 0.2rem;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 1rem;
}

.btn-secondary {
  padding: 0.45rem 0.85rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  background: #fff;
  color: #475569;
  cursor: pointer;
}
</style>
