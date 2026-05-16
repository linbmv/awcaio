import { ref } from 'vue'

export function useContactToasts() {
  const toasts = ref([])
  let toastSeed = 0

  function pushToast(type, message) {
    if (!message) return
    const id = ++toastSeed
    toasts.value.push({ id, type, message })
    setTimeout(() => dismissToast(id), type === 'error' ? 6000 : 3500)
  }

  function dismissToast(id) {
    toasts.value = toasts.value.filter(item => item.id !== id)
  }

  function setError(message) {
    pushToast('error', message || '操作失败')
  }

  function setSuccess(message) {
    pushToast('success', message || '操作成功')
  }

  return { toasts, dismissToast, setError, setSuccess }
}
