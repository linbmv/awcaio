<template>
  <div class="overview-grid">
    <div v-if="loading && !items.length" class="grid-loading">
      正在加载群组总览...
    </div>
    <div v-else-if="error" class="grid-error">
      {{ error }}
    </div>
    <div v-else class="cards">
      <ReportGroupOverviewCard
        v-for="item in items"
        :key="item.groupId"
        :group="item.group"
        :overview="item.overview"
        :loading-state="item.loadingState"
        @open="$emit('open-group', item.groupId)"
        @refresh="$emit('refresh-group', item.groupId)"
        @rerun-statistics="$emit('rerun-statistics', item.groupId)"
      />
      <!-- 空卡位占位 -->
      <div
        v-for="n in Math.max(0, 3 - items.length)"
        :key="'placeholder-' + n"
        class="card-placeholder"
      >
        <span class="placeholder-text">未配置群组</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import ReportGroupOverviewCard from './ReportGroupOverviewCard.vue'

defineProps({
  items: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' }
})

defineEmits(['open-group', 'refresh-group', 'rerun-statistics'])
</script>

<style scoped>
.overview-grid {
  margin-bottom: 1.5rem;
}

.grid-loading,
.grid-error {
  padding: 2rem;
  text-align: center;
  color: #64748b;
  font-size: 0.875rem;
}

.grid-error {
  color: #dc2626;
}

.cards {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 1rem;
}

.card-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 10rem;
  border: 2px dashed #e2e8f0;
  border-radius: 0.75rem;
  background: #fafafa;
}

.placeholder-text {
  color: #94a3b8;
  font-size: 0.875rem;
}

@media (max-width: 960px) {
  .cards {
    grid-template-columns: 1fr;
  }
}
</style>
