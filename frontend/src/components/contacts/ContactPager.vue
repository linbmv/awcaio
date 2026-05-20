<template>
  <footer class="contacts-panel__footer">
    <span>共 {{ total }} 条</span>
    <div class="pager">
      <button type="button" :disabled="page <= 1 || loading" @click="$emit('prev')">上一页</button>
      <span>{{ page }} / {{ totalPages }}</span>
      <button type="button" :disabled="page >= totalPages || loading" @click="$emit('next')">下一页</button>
      <form v-if="totalPages > 1" class="pager-jump" @submit.prevent="submitJump">
        <label class="pager-jump__label">
          跳至
          <input
            v-model.number="jumpInput"
            type="number"
            min="1"
            :max="totalPages"
            :disabled="loading"
            :aria-label="`跳至第 N 页，共 ${totalPages} 页`"
            inputmode="numeric"
            class="pager-jump__input"
          />
          页
        </label>
        <button type="submit" :disabled="loading || !isJumpValid">前往</button>
      </form>
    </div>
  </footer>
</template>

<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({
  total: { type: Number, default: 0 },
  page: { type: Number, default: 1 },
  totalPages: { type: Number, default: 1 },
  loading: { type: Boolean, default: false }
})

const emit = defineEmits(['prev', 'next', 'jump'])

const jumpInput = ref(props.page)

watch(() => props.page, value => {
  jumpInput.value = value
})

const isJumpValid = computed(() => {
  const next = Number(jumpInput.value)
  return Number.isInteger(next) && next >= 1 && next <= props.totalPages && next !== props.page
})

function submitJump() {
  if (!isJumpValid.value) return
  emit('jump', Number(jumpInput.value))
}
</script>

<style scoped>
.contacts-panel__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #475569;
  font-size: 0.9rem;
  flex-wrap: wrap;
  gap: 0.6rem;
}

.pager {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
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

.pager-jump {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding-left: 0.6rem;
  margin-left: 0.2rem;
  border-left: 1px solid #e2e8f0;
}

.pager-jump__label {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  color: #475569;
  font-size: 0.85rem;
}

.pager-jump__input {
  width: 4.2rem;
  padding: 0.35rem 0.5rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.45rem;
  font: inherit;
  text-align: center;
  background: #fff;
}

.pager-jump__input:focus {
  outline: none;
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
}

@media (max-width: 768px) {
  .contacts-panel__footer {
    flex-direction: column;
    gap: 0.6rem;
    align-items: stretch;
  }

  .pager {
    justify-content: center;
  }

  .pager-jump {
    border-left: none;
    margin-left: 0;
    padding-left: 0;
  }
}
</style>
