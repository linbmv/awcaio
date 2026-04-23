<template>
  <div v-if="selectedCount > 0" class="ledger-batch-toolbar">
    <span class="batch-count">已选 {{ selectedCount }} 项</span>

    <button v-if="canBatchPass" class="btn-primary" :disabled="loading" @click="$emit('pass')">
      批量通过
    </button>
    <button v-if="canBatchRepair" class="btn-secondary" :disabled="loading" @click="$emit('repair')">
      批量修正状态
    </button>
    <button v-if="canBatchAccept" class="btn-secondary" :disabled="loading" @click="$emit('accept-current')">
      接受当前状态
    </button>
    <button v-if="canBatchLock" class="btn-secondary" :disabled="loading" @click="$emit('lock-records')">
      批量锁定记录
    </button>
    <button v-if="canBatchAutoFix" class="btn-secondary" :disabled="loading" @click="$emit('auto-fix')">
      批量自动补录
    </button>
    <button v-if="canBatchKeyword" class="btn-secondary" :disabled="loading" @click="$emit('add-keyword')">
      批量加关键词
    </button>
    <button v-if="canBatchNormalization" class="btn-secondary" :disabled="loading" @click="$emit('add-normalization')">
      批量加归一规则
    </button>
    <button v-if="canBatchDismiss" class="btn-inline danger" :disabled="loading" @click="$emit('dismiss')">
      批量移除
    </button>
  </div>
</template>

<script setup>
defineProps({
  loading: {
    type: Boolean,
    default: false,
  },
  selectedCount: {
    type: Number,
    default: 0,
  },
  canBatchPass: Boolean,
  canBatchRepair: Boolean,
  canBatchAccept: Boolean,
  canBatchLock: Boolean,
  canBatchAutoFix: Boolean,
  canBatchKeyword: Boolean,
  canBatchNormalization: Boolean,
  canBatchDismiss: Boolean,
})

defineEmits([
  'pass',
  'repair',
  'accept-current',
  'lock-records',
  'auto-fix',
  'add-keyword',
  'add-normalization',
  'dismiss',
])
</script>

<style scoped>
.ledger-batch-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 0.75rem;
}

.batch-count {
  color: #475569;
  font-size: 0.8125rem;
  margin-right: 0.25rem;
}

.btn-primary,
.btn-secondary,
.btn-inline {
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: all 0.15s;
  padding: 0.4rem 0.75rem;
  border: 1px solid #e2e8f0;
  background: #fff;
  color: #475569;
}

.btn-primary {
  border-color: #2563eb;
  background: #2563eb;
  color: #fff;
}

.btn-inline.danger {
  color: #dc2626;
  border-color: #fecaca;
}
</style>
