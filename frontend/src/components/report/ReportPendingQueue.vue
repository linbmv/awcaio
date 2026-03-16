<template>
  <section class="pending-queue">
    <div class="queue-header">
      <h3>全群待处理队列</h3>
      <span v-if="loading" class="loading-hint">加载中...</span>
      <span v-else-if="items.length" class="count-badge">{{ items.length }}</span>
    </div>

    <div v-if="!items.length && !loading" class="queue-empty">
      <span class="empty-icon">&#10003;</span>
      <span class="empty-text">暂无待处理项</span>
    </div>

    <div v-else class="queue-list">
      <div
        v-for="item in items"
        :key="item.id"
        class="queue-item"
      >
        <span class="item-type" :class="typeClass(item.type)">{{ typeLabel(item.type) }}</span>
        <span class="item-group">{{ item.groupName || item.groupId }}</span>
        <span class="item-summary">{{ item.summary }}</span>
        <span class="item-date">{{ item.date }}</span>

        <div class="item-actions">
          <template v-if="item.type === 'no_keyword'">
            <button class="btn-op" @click.stop="$emit('apply-keyword', item)">加入关键词</button>
            <button class="btn-op" @click.stop="$emit('apply-normalization', item)">加入归一</button>
          </template>
          <template v-else-if="item.type === 'missing_checkin'">
            <button class="btn-op btn-fix" @click.stop="$emit('fix-missing', item)">补录</button>
          </template>
          <template v-else-if="item.type === 'unlinked_sender'">
            <button class="btn-op btn-link" @click.stop="$emit('associate-sender', item)">关联</button>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
defineProps({
  items: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false }
})

defineEmits(['apply-keyword', 'apply-normalization', 'fix-missing', 'associate-sender'])

function typeLabel(type) {
  const map = {
    missing_checkin: '缺记录',
    unlinked_sender: '未关联',
    no_keyword: '未命中'
  }
  return map[type] || type || '未知'
}

function typeClass(type) {
  return {
    'type--missing': type === 'missing_checkin',
    'type--unlinked': type === 'unlinked_sender',
    'type--nokeyword': type === 'no_keyword'
  }
}
</script>

<style scoped>
.pending-queue {
  background: white;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  padding: 1rem;
}

.queue-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid #f1f5f9;
}

.queue-header h3 {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 600;
  color: #1e293b;
}

.loading-hint {
  font-size: 0.75rem;
  color: #94a3b8;
}

.count-badge {
  background: #fef2f2;
  color: #dc2626;
  font-size: 0.75rem;
  font-weight: 600;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
}

.queue-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 2rem;
  color: #94a3b8;
  font-size: 0.875rem;
}

.empty-icon {
  font-size: 1.25rem;
  color: #22c55e;
}

.queue-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.queue-item {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid #f1f5f9;
  border-radius: 0.5rem;
  cursor: pointer;
  transition: background 0.15s;
  font-size: 0.8125rem;
}

.queue-item:hover {
  background: #f8fafc;
}

.item-type {
  padding: 0.125rem 0.5rem;
  border-radius: 0.25rem;
  font-size: 0.75rem;
  font-weight: 600;
  flex-shrink: 0;
}

.type--missing {
  background: #fef2f2;
  color: #dc2626;
}

.type--unlinked {
  background: #fef9c3;
  color: #a16207;
}

.type--nokeyword {
  background: #ede9fe;
  color: #6d28d9;
}

.item-group {
  color: #475569;
  font-weight: 500;
  flex-shrink: 0;
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-summary {
  flex: 1;
  color: #64748b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-date {
  color: #94a3b8;
  font-size: 0.75rem;
  flex-shrink: 0;
}

.item-actions {
  display: flex;
  gap: 0.375rem;
  flex-shrink: 0;
}

.btn-op {
  padding: 0.25rem 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  background: white;
  color: #6d28d9;
  font-size: 0.75rem;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s;
}

.btn-op:hover {
  background: #eff6ff;
}

.btn-fix {
  color: #dc2626;
  border-color: #fecaca;
}

.btn-fix:hover {
  background: #fef2f2;
}

.btn-link {
  color: #2563eb;
  border-color: #bfdbfe;
}

.btn-link:hover {
  background: #eff6ff;
}
</style>
