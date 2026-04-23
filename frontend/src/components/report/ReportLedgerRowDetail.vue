<template>
  <div class="ledger-row-detail">
    <div v-if="item.mismatchDetails" class="detail-section">
      <h5>状态对比</h5>
      <div class="detail-grid">
        <div>
          <span class="detail-label">当前用户状态</span>
          <div>{{ item.mismatchDetails.currentSummary }}</div>
        </div>
        <div>
          <span class="detail-label">系统推导状态</span>
          <div>{{ item.mismatchDetails.expectedSummary }}</div>
        </div>
        <div>
          <span class="detail-label">依据记录</span>
          <div>{{ item.mismatchDetails.basisSummary || '-' }}</div>
        </div>
        <div>
          <span class="detail-label">冲突来源</span>
          <div>{{ item.mismatchDetails.conflictSource || '-' }}</div>
        </div>
      </div>
    </div>

    <div v-if="item.latestFinalDecision || item.statusSemantic" class="detail-section">
      <h5>当前生效语义</h5>
      <div class="semantic-line">
        <span>{{ semanticLabel }}</span>
        <span v-if="semanticSource">· {{ semanticSource }}</span>
      </div>
    </div>

    <div v-if="timelineLoading" class="detail-section">
      加载状态时间线中...
    </div>

    <div v-else-if="timeline.length > 0" class="detail-section">
      <h5>状态时间线</h5>
      <ul class="timeline-list">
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
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  item: {
    type: Object,
    required: true,
  },
  timeline: {
    type: Array,
    default: () => [],
  },
  timelineLoading: {
    type: Boolean,
    default: false,
  },
})

const semanticLabel = computed(() =>
  props.item?.statusSemantic?.label
  || props.item?.mismatchDetails?.latestFinalDecision?.semantic?.label
  || '记录回算',
)

const semanticSource = computed(() =>
  props.item?.statusSemantic?.sourceLabel
  || props.item?.mismatchDetails?.latestFinalDecision?.semantic?.sourceLabel
  || '',
)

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
.ledger-row-detail {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.25rem 0;
}

.detail-section h5 {
  margin: 0 0 0.35rem;
  font-size: 0.8125rem;
  color: #0f172a;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 0.75rem;
}

.detail-label {
  display: block;
  font-size: 0.75rem;
  color: #64748b;
  margin-bottom: 0.15rem;
}

.semantic-line,
.timeline-summary {
  font-size: 0.8125rem;
  color: #334155;
}

.timeline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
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
</style>
