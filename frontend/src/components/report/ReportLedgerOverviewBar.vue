<template>
  <template v-if="hasGroups">
    <header class="ledger-header">
      <div class="ledger-title-wrap">
        <h3 class="ledger-title">每日异常台账</h3>
        <p class="ledger-subtitle">
          默认异常模式，可切换到全量审核，批量通过自动成功项，并导出台账 JSON 做外部分析。
        </p>
      </div>

      <div class="ledger-actions">
        <button class="btn-mode" :class="{ active: mode === 'exceptions' }" :disabled="loading" @click="$emit('update:mode', 'exceptions')">
          异常模式
        </button>
        <button class="btn-mode" :class="{ active: mode === 'all' }" :disabled="loading" @click="$emit('update:mode', 'all')">
          全量审核
        </button>
        <input :value="businessDate" type="date" class="ledger-date" :disabled="loading" @input="$emit('update:business-date', $event.target.value)">
        <input :value="keyword" type="text" class="ledger-search" placeholder="搜索发送者 / 用户 / 原文 / 归一后" :disabled="loading" @input="$emit('update:keyword', $event.target.value)">
        <button class="btn-secondary" :disabled="loading || !hasGroups" @click="$emit('refresh')">刷新</button>
      </div>
    </header>

    <div class="ledger-summary">
      <span>总 {{ stats.total }}</span>
      <span>异常 {{ stats.exception }}</span>
      <span>自动成功 {{ stats.success }}</span>
      <span>已选 {{ selectedCount }}</span>
    </div>

    <div class="root-cause-bar">
      <button class="cause-chip" :class="{ active: !typeFilter }" @click="$emit('update:type-filter', '')">全部</button>
      <button
        v-for="group in rootCauseSummary.groups"
        :key="group.type"
        class="cause-chip"
        :class="{ active: typeFilter === group.type }"
        @click="$emit('update:type-filter', typeFilter === group.type ? '' : group.type)"
      >
        {{ typeLabel(group.type) }} {{ group.count }}
      </button>
    </div>

    <div v-if="noKeywordSuggestions.topPhrases?.length" class="suggestion-panel">
      <strong>规则建议：</strong>
      <span v-for="item in noKeywordSuggestions.topPhrases.slice(0, 3)" :key="item.phrase" class="suggestion-chip">
        {{ item.phrase }} × {{ item.count }}
      </span>
    </div>
  </template>
</template>

<script setup>
defineProps({
  mode: {
    type: String,
    required: true,
  },
  businessDate: {
    type: String,
    required: true,
  },
  keyword: {
    type: String,
    default: '',
  },
  stats: {
    type: Object,
    required: true,
  },
  selectedCount: {
    type: Number,
    default: 0,
  },
  rootCauseSummary: {
    type: Object,
    required: true,
  },
  typeFilter: {
    type: String,
    default: '',
  },
  loading: Boolean,
  hasGroups: Boolean,
  noKeywordSuggestions: {
    type: Object,
    required: true,
  },
  typeLabel: {
    type: Function,
    required: true,
  },
})

defineEmits(['refresh', 'update:mode', 'update:business-date', 'update:keyword', 'update:type-filter'])
</script>

<style scoped>
.ledger-header {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  align-items: flex-start;
  margin-bottom: 1rem;
}

.ledger-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
  color: #0f172a;
}

.ledger-subtitle {
  margin: 0.25rem 0 0;
  font-size: 0.8125rem;
  color: #64748b;
}

.ledger-actions {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
}

.btn-mode,
.btn-secondary {
  padding: 0.4rem 0.75rem;
  border-radius: 0.5rem;
  border: 1px solid #e2e8f0;
  background: #fff;
  color: #475569;
  font-size: 0.8125rem;
  cursor: pointer;
}

.btn-mode.active {
  background: #e0f2fe;
  color: #0369a1;
  border-color: #bae6fd;
  font-weight: 600;
}

.ledger-date,
.ledger-search {
  padding: 0.4rem 0.65rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  background: #fff;
}

.ledger-search {
  min-width: 16rem;
}

.ledger-summary {
  display: flex;
  gap: 1rem;
  flex-wrap: wrap;
  font-size: 0.8125rem;
  color: #475569;
  margin-bottom: 0.75rem;
}

.root-cause-bar {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.75rem;
}

.cause-chip,
.suggestion-chip {
  border: 1px solid #dbeafe;
  background: #eff6ff;
  color: #1d4ed8;
  border-radius: 999px;
  font-size: 0.75rem;
  padding: 0.2rem 0.55rem;
}

.cause-chip.active {
  background: #2563eb;
  color: #fff;
  border-color: #2563eb;
}

.suggestion-panel {
  margin-bottom: 0.75rem;
  font-size: 0.8125rem;
  color: #475569;
}

@media (max-width: 960px) {
  .ledger-header {
    flex-direction: column;
  }

  .ledger-actions {
    justify-content: flex-start;
  }

  .ledger-search {
    min-width: 12rem;
  }
}
</style>
