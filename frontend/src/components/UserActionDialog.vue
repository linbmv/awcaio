<template>
  <Teleport to="body">
    <div
      ref="overlayRef"
      class="user-action-overlay"
      role="presentation"
      @click.self="emit('close')"
    >
      <section
        class="user-action-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="user-action-title"
      >
        <h2 id="user-action-title">{{ user?.name || '读经用户' }}</h2>
        <div class="user-action-buttons">
          <button ref="firstActionRef" type="button" class="rename" @click="emitAction('rename')">
            <i class="fas fa-pen" aria-hidden="true"></i>
            <span>改名</span>
          </button>
          <button type="button" class="freeze" @click="emitAction('toggle-freeze')">
            <i :class="user?.frozen ? 'fas fa-unlock' : 'fas fa-lock'" aria-hidden="true"></i>
            <span>{{ user?.frozen ? '解冻' : '冻结' }}</span>
          </button>
          <button type="button" class="delete" @click="emitAction('delete')">
            <i class="fas fa-trash" aria-hidden="true"></i>
            <span>删除</span>
          </button>
        </div>
        <button type="button" class="close" aria-label="关闭用户操作菜单" @click="emit('close')">
          <i class="fas fa-times" aria-hidden="true"></i>
        </button>
      </section>
    </div>
  </Teleport>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

defineProps({
  user: { type: Object, required: true },
})

const emit = defineEmits(['close', 'rename', 'toggle-freeze', 'delete'])
const overlayRef = ref(null)
const firstActionRef = ref(null)

function emitAction(name) {
  emit(name)
  emit('close')
}

function handleKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

onMounted(async () => {
  document.addEventListener('keydown', handleKeydown)
  await nextTick()
  firstActionRef.value?.focus()
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<style scoped>
.user-action-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.5);
}

.user-action-dialog {
  position: relative;
  width: min(100%, 320px);
  padding: 20px;
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.24);
}

h2 {
  margin: 0 40px 16px 0;
  color: #17202a;
  font-size: 18px;
  line-height: 1.4;
}

.user-action-buttons {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.user-action-buttons button,
.close {
  min-height: 44px;
  border: 0;
  border-radius: 6px;
  color: #fff;
  cursor: pointer;
}

.user-action-buttons button {
  display: grid;
  gap: 4px;
  place-items: center;
  padding: 8px;
}

.rename { background: #52606d; }
.freeze { background: #1769aa; }
.delete { background: #c62828; }

.close {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 36px;
  min-height: 36px;
  background: #52606d;
}

button:focus-visible {
  outline: 3px solid #f9a825;
  outline-offset: 2px;
}

@media (max-width: 420px) {
  .user-action-buttons {
    grid-template-columns: 1fr;
  }
}
</style>
