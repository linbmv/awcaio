<template>
  <Teleport to="body">
    <div class="feedback-toast-stack" aria-live="polite" aria-atomic="false">
      <div
        v-for="toast in feedback.toasts"
        :key="toast.id"
        class="feedback-toast"
        :class="`feedback-toast--${toast.type}`"
        role="status"
        @click="feedback.dismissToast(toast.id)"
      >
        <span class="feedback-toast__msg">{{ toast.message }}</span>
        <button type="button" class="feedback-toast__close" aria-label="关闭提示">×</button>
      </div>
    </div>

    <div
      v-if="feedback.confirmRequest"
      class="feedback-confirm-overlay"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="`feedback-confirm-title-${feedback.confirmRequest.id}`"
      :aria-describedby="`feedback-confirm-msg-${feedback.confirmRequest.id}`"
      tabindex="-1"
      ref="confirmOverlayRef"
      @click.self="handleCancel"
      @keydown.esc="handleCancel"
    >
      <div class="feedback-confirm-card">
        <h3 :id="`feedback-confirm-title-${feedback.confirmRequest.id}`" class="feedback-confirm-title">
          {{ feedback.confirmRequest.title }}
        </h3>
        <p :id="`feedback-confirm-msg-${feedback.confirmRequest.id}`" class="feedback-confirm-msg">
          {{ feedback.confirmRequest.message }}
        </p>
        <div class="feedback-confirm-actions">
          <button type="button" class="feedback-confirm-btn feedback-confirm-btn--cancel" @click="handleCancel">
            {{ feedback.confirmRequest.cancelText }}
          </button>
          <button
            type="button"
            class="feedback-confirm-btn feedback-confirm-btn--ok"
            :class="{ 'feedback-confirm-btn--danger': feedback.confirmRequest.variant === 'danger' }"
            @click="handleConfirm"
            ref="confirmButtonRef"
          >
            {{ feedback.confirmRequest.confirmText }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { useFeedbackStore } from '../stores/feedback-store'
import { useFocusTrap } from '../composables/use-focus-trap'

const feedback = useFeedbackStore()
const confirmOverlayRef = ref(null)
const confirmButtonRef = ref(null)
const confirmActive = computed(() => Boolean(feedback.confirmRequest))

useFocusTrap(confirmActive, confirmOverlayRef)

watch(confirmActive, async (isOpen) => {
  if (isOpen) {
    await nextTick()
    confirmButtonRef.value?.focus?.()
  }
})

function handleConfirm() {
  feedback.resolveConfirm(true)
}

function handleCancel() {
  feedback.resolveConfirm(false)
}
</script>

<style scoped>
.feedback-toast-stack {
  position: fixed;
  top: 1rem;
  right: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  z-index: 100000;
  pointer-events: none;
}

.feedback-toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 240px;
  max-width: 420px;
  padding: 0.75rem 1rem;
  border-radius: 0.5rem;
  background: #fff;
  border-left: 4px solid #2563eb;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.18);
  cursor: pointer;
  font-size: 0.9rem;
  animation: feedback-slide-in 0.18s ease-out;
}

.feedback-toast--success {
  border-left-color: #16a34a;
  color: #14532d;
}

.feedback-toast--error {
  border-left-color: #dc2626;
  color: #7f1d1d;
}

.feedback-toast--info {
  border-left-color: #2563eb;
  color: #1e3a8a;
}

.feedback-toast__msg {
  flex: 1;
  white-space: pre-wrap;
  word-break: break-word;
}

.feedback-toast__close {
  appearance: none;
  background: transparent;
  border: none;
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
  color: inherit;
  opacity: 0.6;
}

.feedback-toast__close:hover { opacity: 1; }

.feedback-confirm-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100001;
  padding: 1rem;
}

.feedback-confirm-card {
  background: #fff;
  border-radius: 0.75rem;
  padding: 1.5rem 1.5rem 1.25rem;
  max-width: 480px;
  width: 100%;
  box-shadow: 0 20px 48px rgba(15, 23, 42, 0.3);
  animation: feedback-pop-in 0.18s ease-out;
}

.feedback-confirm-title {
  margin: 0 0 0.75rem;
  font-size: 1.1rem;
  color: #0f172a;
}

.feedback-confirm-msg {
  margin: 0 0 1.25rem;
  font-size: 0.95rem;
  color: #334155;
  white-space: pre-wrap;
  word-break: break-word;
}

.feedback-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}

.feedback-confirm-btn {
  appearance: none;
  border: 1px solid transparent;
  padding: 0.5rem 1rem;
  border-radius: 0.4rem;
  font-size: 0.9rem;
  cursor: pointer;
}

.feedback-confirm-btn--cancel {
  background: #f1f5f9;
  color: #334155;
  border-color: #cbd5e1;
}

.feedback-confirm-btn--ok {
  background: #2563eb;
  color: #fff;
}

.feedback-confirm-btn--ok.feedback-confirm-btn--danger {
  background: #dc2626;
}

@keyframes feedback-slide-in {
  from { transform: translateX(20px); opacity: 0; }
  to { transform: translateX(0); opacity: 1; }
}

@keyframes feedback-pop-in {
  from { transform: scale(0.96); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}
</style>
