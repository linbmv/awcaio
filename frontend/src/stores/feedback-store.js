import { defineStore } from 'pinia'
import { ref } from 'vue'

let toastSeed = 0
let confirmSeed = 0

export const useFeedbackStore = defineStore('feedback', () => {
  const toasts = ref([])
  const confirmRequest = ref(null)

  function pushToast(type, message, options = {}) {
    if (!message) return null
    const id = ++toastSeed
    const duration = options.duration ?? (type === 'error' ? 6000 : 3500)
    toasts.value.push({ id, type, message })
    if (duration > 0) {
      setTimeout(() => dismissToast(id), duration)
    }
    return id
  }

  function dismissToast(id) {
    toasts.value = toasts.value.filter(item => item.id !== id)
  }

  function confirm(message, options = {}) {
    return new Promise(resolve => {
      const id = ++confirmSeed
      confirmRequest.value = {
        id,
        message,
        title: options.title || '请确认',
        confirmText: options.confirmText || '确定',
        cancelText: options.cancelText || '取消',
        variant: options.variant || 'default',
        resolve(value) {
          if (confirmRequest.value?.id === id) {
            confirmRequest.value = null
          }
          resolve(value)
        }
      }
    })
  }

  function resolveConfirm(value) {
    if (confirmRequest.value?.resolve) {
      confirmRequest.value.resolve(value)
    }
  }

  return {
    toasts,
    confirmRequest,
    pushToast,
    dismissToast,
    confirm,
    resolveConfirm
  }
})
