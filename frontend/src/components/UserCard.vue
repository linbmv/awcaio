<template>
  <div
    class="user-card"
    :class="{
      'read': user.isRead && !user.frozen,
      'unread': !user.isRead && !user.frozen && !groupColor,
      'frozen': user.frozen
    }"
    :style="cardStyle"
    :title="rootTitle"
    @click="handleClick"
    @contextmenu="handleContextMenu"
    @touchstart="handleTouchStart"
    @touchmove="handleTouchMove"
    @touchend="handleTouchEnd"
    @touchcancel="handleTouchCancel"
  >
    <span class="user-name">{{ user.name }}</span>
    <span
      class="binding-badge"
      :class="bindingStatus.className"
      :title="bindingStatus.tooltip"
      :aria-label="bindingStatus.label"
    >{{ bindingStatus.icon }}</span>
    <div
      v-if="!user.isRead && !user.frozen && user.unreadDays > 0"
      class="unread-badge"
    >
      {{ user.unreadDays }}
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'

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

// 未读状态下使用群组颜色
const cardStyle = computed(() => {
  if (props.user.frozen || props.user.isRead || !props.groupColor) return {}
  return { backgroundColor: props.groupColor, color: 'white' }
})

const bindingStatus = computed(() => {
  const jid = String(props.user?.whatsapp_contact_id || '').trim()
  const lid = String(props.user?.whatsapp_lid || '').trim()
  const phone = String(props.user?.whatsapp_phone || props.user?.phone || '').replace(/\D/g, '')
  const missing = []
  if (!jid) missing.push('JID')
  if (!lid) missing.push('LID')
  if (!phone) missing.push('电话')

  const detail = [
    `JID: ${jid || '未绑定'}`,
    `LID: ${lid || '未绑定'}`,
    `电话: ${phone || '未绑定'}`
  ].join('\n')

  if (missing.length === 0) {
    return {
      icon: '绿',
      className: 'binding--ok',
      label: '身份绑定完整',
      tooltip: `身份绑定完整\n${detail}`
    }
  }

  if (missing.length === 3) {
    return {
      icon: '红',
      className: 'binding--missing',
      label: '身份未绑定',
      tooltip: `身份未绑定\n${detail}`
    }
  }

  return {
    icon: '黄',
    className: 'binding--partial',
    label: `身份部分缺失：${missing.join('、')}`,
    tooltip: `缺失：${missing.join('、')}\n${detail}`
  }
})

const rootTitle = computed(() => `${props.user?.name || '未命名用户'}\n${bindingStatus.value.tooltip}`)

// 设备检测
const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)

// 触摸事件相关状态
const lastTap = ref(0)
const touchStartTime = ref(0)
const longPressTimer = ref(null)
const preventClick = ref(false)
const touchStartY = ref(0)
const hasMoved = ref(false)

// 禁用文字选择的样式
const disableSelectionStyle = `
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  -khtml-user-select: none;
  -moz-user-select: none;
  -ms-user-select: none;
  user-select: none;
  touch-action: manipulation;
`

// 双击处理
const handleDoubleClick = (e) => {
  if (!isMobile) return

  e.preventDefault()
  e.stopPropagation()

  const now = Date.now()
  const DOUBLE_TAP_DELAY = 300

  if (lastTap.value && (now - lastTap.value) < DOUBLE_TAP_DELAY) {
    // 是双击
    if (props.user.frozen) {
      // 如果是冻结状态，切换冻结状态（解冻）
      emit('state-change', props.user)
    } else {
      // 非冻结状态，切换读经状态
      emit('state-change', props.user)
    }
    lastTap.value = 0
  } else {
    lastTap.value = now
  }
}

// 触摸开始处理
const handleTouchStart = (e) => {
  if (!isMobile) return

  e.stopPropagation()
  touchStartTime.value = Date.now()
  touchStartY.value = e.touches[0].clientY
  hasMoved.value = false

  longPressTimer.value = setTimeout(() => {
    if (!hasMoved.value) {
      preventClick.value = true
      lastTap.value = 0 // 清除双击状态

      // 显示移动端操作菜单
      emit('context-menu', e, props.user)
    }
  }, 500)
}

// 触摸移动处理
const handleTouchMove = (e) => {
  if (!isMobile) return

  e.stopPropagation()
  const touchY = e.touches[0].clientY
  const deltaY = Math.abs(touchY - touchStartY.value)

  if (deltaY > 10) {
    hasMoved.value = true
    clearTimeout(longPressTimer.value)
    lastTap.value = 0 // 清除双击状态
  }
}

// 触摸结束处理
const handleTouchEnd = (e) => {
  if (!isMobile) return

  e.stopPropagation()
  clearTimeout(longPressTimer.value)

  const touchEndTime = Date.now()
  const touchDuration = touchEndTime - touchStartTime.value

  if (!hasMoved.value && touchDuration < 500 && !preventClick.value) {
    handleDoubleClick(e)
  }

  preventClick.value = false
}

// 触摸取消处理
const handleTouchCancel = () => {
  if (!isMobile) return

  clearTimeout(longPressTimer.value)
  preventClick.value = false
  hasMoved.value = false
  lastTap.value = 0 // 清除双击状态
}

// 点击处理
const handleClick = (e) => {
  if (isMobile) return // 移动端使用触摸事件

  e.stopPropagation()
  emit('state-change', props.user)
}

// 右键菜单处理
const handleContextMenu = (e) => {
  if (isMobile) return // 移动端使用触摸长按

  e.preventDefault()
  e.stopPropagation()
  emit('context-menu', e, props.user)
}
</script>

<style scoped>
.user-card {
  position: relative;
}

.user-name {
  display: inline-block;
  max-width: calc(100% - 1.5rem);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.binding-badge {
  position: absolute;
  top: 0.25rem;
  right: 0.35rem;
  font-size: 0.625rem;
  line-height: 1;
  padding: 0.15rem 0.2rem;
  border-radius: 9999px;
  background: rgba(255, 255, 255, 0.9);
}

.binding--ok {
  color: #16a34a;
}

.binding--partial {
  color: #ca8a04;
}

.binding--missing {
  color: #dc2626;
}
</style>