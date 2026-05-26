<template>
  <div
    class="user-card"
    :class="cardClasses"
    :style="cardStyle"
    :title="cardTitle"
    :data-user-id="user.id"
    @click="handleClick"
    @contextmenu="handleContextMenu"
    @touchstart="handleTouchStart"
    @touchmove="handleTouchMove"
    @touchend="handleTouchEnd"
    @touchcancel="handleTouchCancel"
  >
    <span class="user-name">{{ user.name }}</span>

    <div
      v-if="!user.isRead && !user.frozen && user.unreadDays > 0"
      class="unread-badge"
    >
      {{ user.unreadDays }}
    </div>
  </div>
</template>

<script setup>
import { computed, onUnmounted, ref } from 'vue'

const props = defineProps({
  user: {
    type: Object,
    required: true
  },
  groupColor: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['state-change', 'context-menu'])

const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
const lastTap = ref(0)
const touchStartTime = ref(0)
const longPressTimer = ref(null)
const preventClick = ref(false)
const touchStartY = ref(0)
const hasMoved = ref(false)

const stateMeta = computed(() => props.user?.readingStateMeta || {})
const cardTitle = computed(() => {
  const parts = [props.user?.name || '']
  if (stateMeta.value?.currentSummary) {
    parts.push(`当前状态：${stateMeta.value.currentSummary}`)
  }
  if (props.user?.statisticsExcluded) {
    parts.push('不参与统计')
  }
  return parts.filter(Boolean).join('\n')
})

const cardClasses = computed(() => ({
  read: props.user.isRead && !props.user.frozen,
  unread: !props.user.isRead && !props.user.frozen && !props.groupColor,
  frozen: props.user.frozen,
  'statistics-excluded': props.user.statisticsExcluded,
}))

const cardStyle = computed(() => {
  if (props.user.frozen || props.user.isRead || !props.groupColor) return {}
  return { backgroundColor: props.groupColor, color: 'white' }
})

function clearLongPressTimer() {
  if (!longPressTimer.value) return
  clearTimeout(longPressTimer.value)
  longPressTimer.value = null
}

function emitStateChange() {
  emit('state-change', props.user)
}

function handleDoubleClick(event) {
  if (!isMobile) return

  event.preventDefault()
  event.stopPropagation()

  const now = Date.now()
  const doubleTapDelay = 300
  if (lastTap.value && now - lastTap.value < doubleTapDelay) {
    emitStateChange()
    lastTap.value = 0
    return
  }

  lastTap.value = now
}

function handleTouchStart(event) {
  if (!isMobile) return

  event.stopPropagation()
  touchStartTime.value = Date.now()
  touchStartY.value = event.touches[0].clientY
  hasMoved.value = false

  longPressTimer.value = setTimeout(() => {
    if (hasMoved.value) return
    preventClick.value = true
    lastTap.value = 0
    emit('context-menu', event, props.user)
  }, 500)
}

function handleTouchMove(event) {
  if (!isMobile) return

  event.stopPropagation()
  const deltaY = Math.abs(event.touches[0].clientY - touchStartY.value)
  if (deltaY > 10) {
    hasMoved.value = true
    clearLongPressTimer()
    lastTap.value = 0
  }
}

function handleTouchEnd(event) {
  if (!isMobile) return

  event.stopPropagation()
  clearLongPressTimer()

  const touchDuration = Date.now() - touchStartTime.value
  if (!hasMoved.value && touchDuration < 500 && !preventClick.value) {
    handleDoubleClick(event)
  }

  preventClick.value = false
}

function handleTouchCancel() {
  if (!isMobile) return
  clearLongPressTimer()
  preventClick.value = false
  hasMoved.value = false
  lastTap.value = 0
}

function handleClick(event) {
  if (isMobile) return
  event.stopPropagation()
  emitStateChange()
}

function handleContextMenu(event) {
  if (isMobile) return
  event.preventDefault()
  event.stopPropagation()
  emit('context-menu', event, props.user)
}

onUnmounted(() => {
  clearLongPressTimer()
})
</script>

<style scoped>
.user-card {
  position: relative;
}

.statistics-excluded::after {
  content: "不统计";
  position: absolute;
  right: 0.25rem;
  bottom: 0.25rem;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.72);
  color: #fff;
  font-size: 0.625rem;
  font-weight: 700;
  line-height: 1;
  padding: 0.1875rem 0.375rem;
}

</style>
