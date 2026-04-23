import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { subscribeCheckinLiveEvents } from '../services/checkin-live-sync'

function buildEmptyVersions() {
  return {
    users: 0,
    overview: 0,
    ledger: 0,
    groupDetail: 0,
    timeline: 0,
  }
}

function mapEventToVersionBumps(event = {}) {
  const next = buildEmptyVersions()
  const type = String(event?.type || '')

  if (type === 'connected') {
    return next
  }

  if (type === 'reading_state_command_applied' || type === 'user_state_recomputed') {
    next.users += 1
    next.ledger += 1
    next.overview += 1
    next.timeline += 1
    return next
  }

  if (type === 'ledger_passed' || type === 'pending_queue_updated') {
    next.ledger += 1
    next.overview += 1
    next.timeline += 1
    return next
  }

  if (type === 'devotional_state_reconciled') {
    next.users += 1
    next.ledger += 1
    next.overview += 1
    next.timeline += 1
    return next
  }

  next.users += 1
  next.ledger += 1
  next.overview += 1
  next.groupDetail += 1
  return next
}

export const useCheckinLiveStore = defineStore('checkinLive', () => {
  const connectionStatus = ref('idle')
  const lastEvent = ref(null)
  const versions = ref(buildEmptyVersions())
  const errors = ref([])
  const listenerCount = ref(0)
  let unsubscribe = null

  function applyEvent(event = {}) {
    lastEvent.value = event
    if (event?.type === 'stream_connecting') {
      connectionStatus.value = 'connecting'
      return
    }
    if (event?.type === 'stream_reconnecting') {
      connectionStatus.value = 'reconnecting'
      return
    }
    if (event?.type === 'connected') {
      connectionStatus.value = 'connected'
      return
    }
    if (event?.type === 'stream_error') {
      connectionStatus.value = 'error'
      errors.value = [...errors.value.slice(-9), event]
      return
    }

    if (connectionStatus.value === 'idle' || connectionStatus.value === 'error') {
      connectionStatus.value = 'connected'
    }

    const bumps = mapEventToVersionBumps(event)
    versions.value = {
      users: versions.value.users + bumps.users,
      overview: versions.value.overview + bumps.overview,
      ledger: versions.value.ledger + bumps.ledger,
      groupDetail: versions.value.groupDetail + bumps.groupDetail,
      timeline: versions.value.timeline + bumps.timeline,
    }
  }

  function ensureConnected() {
    if (unsubscribe) return
    connectionStatus.value = 'connecting'
    unsubscribe = subscribeCheckinLiveEvents((event = {}) => {
      applyEvent(event)
    })
  }

  function retain() {
    listenerCount.value += 1
    ensureConnected()
  }

  function release() {
    listenerCount.value = Math.max(0, listenerCount.value - 1)
    if (listenerCount.value === 0 && unsubscribe) {
      unsubscribe()
      unsubscribe = null
      connectionStatus.value = 'idle'
    }
  }

  const connectionText = computed(() => {
    switch (connectionStatus.value) {
      case 'connected':
        return '实时同步已连接'
      case 'connecting':
        return '实时同步连接中'
      case 'reconnecting':
        return '实时同步重连中'
      case 'error':
        return '实时同步异常，等待自动重连'
      default:
        return '实时同步未启动'
    }
  })

  return {
    connectionStatus,
    connectionText,
    errors,
    lastEvent,
    versions,
    ensureConnected,
    retain,
    release,
  }
})

export default {
  useCheckinLiveStore,
}
