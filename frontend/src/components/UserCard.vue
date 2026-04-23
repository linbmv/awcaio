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

    <span
      v-if="stateSemanticLabel"
      class="state-semantic-badge"
      :class="`semantic-${stateSemanticKey}`"
    >
      {{ stateSemanticLabel }}
    </span>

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
const stateSemanticLabel = computed(() => stateMeta.value?.semanticLabel || '')
const stateSemanticKey = computed(() => stateMeta.value?.semanticKey || 'unknown')
const cardTitle = computed(() => {
  const parts = [props.user?.name || '']
  if (stateMeta.value?.currentSummary) {
    parts.push(`当前状态：${stateMeta.value.currentSummary}`)
  }
  if (stateMeta.value?.semanticLabel) {
    parts.push(`来源：${stateMeta.value.semanticLabel}`)
  }
  if (stateMeta.value?.sourceLabel) {
    parts.push(`入口：${stateMeta.value.sourceLabel}`)
  }
  return parts.filter(Boolean).join('\n')
})

const cardClasses = computed(() => ({
  read: props.user.isRead && !props.user.frozen,
  unread: !props.user.isRead && !props.user.frozen && !props.groupColor,
  frozen: props.user.frozen,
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

.state-semantic-badge {
  position: absolute;
  left: 8px;
  bottom: 6px;
  max-width: calc(100% - 16px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  line-height: 1.2;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.18);
  color: inherit;
}

.semantic-manual_decision,
.semantic-snapshot_accepted {
  background: rgba(37, 99, 235, 0.18);
}

.semantic-manual_freeze,
.semantic-manual_unfreeze {
  background: rgba(107, 114, 128, 0.22);
}

.semantic-record_recomputed,
.semantic-audit_confirmed,
.semantic-daily_reconcile {
  background: rgba(16, 185, 129, 0.18);
}
</style>
