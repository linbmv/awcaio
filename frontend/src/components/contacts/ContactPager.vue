<template>
  <footer class="contacts-panel__footer">
    <span>共 {{ total }} 条</span>
    <div class="pager">
      <button type="button" :disabled="page <= 1 || loading" @click="$emit('prev')">上一页</button>
      <span>{{ page }} / {{ totalPages }}</span>
      <button type="button" :disabled="page >= totalPages || loading" @click="$emit('next')">下一页</button>
    </div>
  </footer>
</template>

<script setup>
defineProps({
  total: { type: Number, default: 0 },
  page: { type: Number, default: 1 },
  totalPages: { type: Number, default: 1 },
  loading: { type: Boolean, default: false }
})

defineEmits(['prev', 'next'])
</script>

<style scoped>
.contacts-panel__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #475569;
  font-size: 0.9rem;
}

.pager {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.pager button {
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #1e293b;
  padding: 0.4rem 0.85rem;
  border-radius: 0.5rem;
  cursor: pointer;
}

.pager button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

@media (max-width: 768px) {
  .contacts-panel__footer {
    flex-direction: column;
    gap: 0.5rem;
  }
}
</style>
