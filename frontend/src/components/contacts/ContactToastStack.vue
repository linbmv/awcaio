<template>
  <div class="toast-stack" aria-live="polite">
    <div
      v-for="toast in toasts"
      :key="toast.id"
      class="toast"
      :class="`toast--${toast.type}`"
      @click="$emit('dismiss', toast.id)"
    >
      {{ toast.message }}
    </div>
  </div>
</template>

<script setup>
defineProps({
  toasts: { type: Array, default: () => [] }
})

defineEmits(['dismiss'])
</script>

<style scoped>
.toast-stack {
  position: fixed;
  right: 1.25rem;
  bottom: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  z-index: 80;
  pointer-events: none;
}

.toast {
  pointer-events: auto;
  min-width: 220px;
  max-width: 360px;
  padding: 0.7rem 0.9rem;
  border-radius: 0.6rem;
  font-size: 0.88rem;
  background: #fff;
  border-left: 4px solid #2563eb;
  box-shadow: 0 14px 28px rgba(15, 23, 42, 0.15);
  cursor: pointer;
  animation: toast-slide 0.22s ease;
}

.toast--success {
  border-left-color: #16a34a;
  color: #14532d;
}

.toast--error {
  border-left-color: #dc2626;
  color: #7f1d1d;
}

@keyframes toast-slide {
  from { transform: translateX(20px); opacity: 0; }
  to { transform: translateX(0); opacity: 1; }
}
</style>
