import { useFeedbackStore } from '../stores/feedback-store'

export function useFeedback() {
  const store = useFeedbackStore()

  return {
    success(message, options) { return store.pushToast('success', message, options) },
    error(message, options) { return store.pushToast('error', message, options) },
    info(message, options) { return store.pushToast('info', message, options) },
    toast: (type, message, options) => store.pushToast(type, message, options),
    dismiss: (id) => store.dismissToast(id),
    confirm: (message, options) => store.confirm(message, options)
  }
}
