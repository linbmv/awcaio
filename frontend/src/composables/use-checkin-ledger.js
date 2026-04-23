import { computed, onActivated, onMounted, onUnmounted, ref, watch } from 'vue'
import apiService, { getAuthHeaders } from '../services/api'
import { useCheckinLiveStore } from '../stores/checkin-live-store'
import { useReportOpsStore } from '../stores/report-ops-store'
import { actionHint, getTodayLocalDate, typeClass, typeLabel, TYPE_ORDER } from './checkin-ledger-helpers'
import { useReportOperations } from './use-report-operations'
import { buildCheckinLedgerActions } from './use-checkin-ledger-actions'
import { buildCheckinLedgerDataLoaders } from './use-checkin-ledger-data'
import { useUserStore } from '../stores/user-store'
const baseURL = import.meta.env.VITE_API_BASE || '/api'

export function useCheckinLedger() {
  const store = useReportOpsStore()
  const ops = useReportOperations()
  const userStore = useUserStore()
  const checkinLiveStore = useCheckinLiveStore()

  const mode = ref('exceptions')
  const businessDate = ref(getTodayLocalDate())
  const keyword = ref('')
  const typeFilter = ref('')
  const rows = ref([])
  const loading = ref(false)
  const actionLoading = ref(false)
  const error = ref('')
  const selectedIds = ref([])
  const rootCauseSummary = ref({ total: 0, groups: [] })
  const noKeywordSuggestions = ref({ topPhrases: [], keywordSuggestions: [], normalizationSuggestions: [] })
  const expandedIds = ref([])
  const timelineByUserId = ref({})
  const timelineLoadingByUserId = ref({})
  let refreshTimer = null

  const hasGroups = computed(() => Array.isArray(store.pinnedGroupIds) && store.pinnedGroupIds.length > 0)
  const devotionalUsers = computed(() =>
    (Array.isArray(userStore.users) ? userStore.users : [])
      .filter(user => user?.id)
      .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN')),
  )

  const filteredRows = computed(() => {
    const sourceRows = mode.value === 'all'
      ? rows.value
      : rows.value.filter(item => item?.reviewState === 'exception')
    const q = String(keyword.value || '').trim().toLowerCase()

    return sourceRows.filter(item => {
      if (typeFilter.value && item?.type !== typeFilter.value) {
        return false
      }
      if (!q) return true
      const haystack = [
        item?.groupName,
        item?.groupId,
        item?.senderName,
        item?.senderId,
        item?.userName,
        item?.rawText,
        item?.normalizedText,
        item?.summary,
        item?.mismatchReason,
      ].map(value => String(value || '').toLowerCase()).join(' ')
      return haystack.includes(q)
    })
  })

  const groupedRows = computed(() => {
    const buckets = new Map()
    for (const item of filteredRows.value) {
      const key = String(item?.type || 'unknown')
      const list = buckets.get(key) || []
      list.push(item)
      buckets.set(key, list)
    }
    return [...buckets.entries()]
      .map(([type, items]) => ({ type, items }))
      .sort((left, right) => {
        const leftIndex = TYPE_ORDER.indexOf(left.type)
        const rightIndex = TYPE_ORDER.indexOf(right.type)
        return (leftIndex === -1 ? TYPE_ORDER.length : leftIndex) - (rightIndex === -1 ? TYPE_ORDER.length : rightIndex)
      })
  })

  const stats = computed(() => ({
    total: filteredRows.value.length,
    exception: filteredRows.value.filter(item => item?.reviewState === 'exception').length,
    success: filteredRows.value.filter(item => item?.type === 'auto_success').length,
  }))

  const selectableIds = computed(() =>
    filteredRows.value
      .filter(item => ['auto_success', 'state_mismatch', 'needs_review_locked', 'missing_checkin', 'no_keyword', 'candidate_pending'].includes(item?.type))
      .map(item => item.id),
  )

  const selectedRows = computed(() =>
    filteredRows.value.filter(item => selectedIds.value.includes(item.id)),
  )

  const selectedTypes = computed(() => new Set(selectedRows.value.map(item => item?.type)))
  const allSelectableChecked = computed(() =>
    selectableIds.value.length > 0 && selectableIds.value.every(id => selectedIds.value.includes(id)),
  )

  const canBatchPass = computed(() => selectedRows.value.length > 0 && [...selectedTypes.value].every(type => type === 'auto_success'))
  const canBatchRepair = computed(() => selectedRows.value.length > 0 && [...selectedTypes.value].every(type => type === 'state_mismatch'))
  const canBatchAccept = computed(() => canBatchRepair.value)
  const canBatchLock = computed(() => selectedRows.value.some(item => item?.recordId))
  const canBatchAutoFix = computed(() => selectedRows.value.length > 0 && [...selectedTypes.value].every(type => type === 'missing_checkin'))
  const canBatchKeyword = computed(() => selectedRows.value.length > 0 && [...selectedTypes.value].every(type => type === 'no_keyword'))
  const canBatchNormalization = computed(() => canBatchKeyword.value)
  const canBatchDismiss = computed(() => selectedRows.value.length > 0 && [...selectedTypes.value].every(type => ['no_keyword', 'candidate_pending'].includes(type)))

  function toggleOne(id, checked) {
    const normalizedId = String(id || '').trim()
    if (!normalizedId) return
    const set = new Set(selectedIds.value)
    if (checked) set.add(normalizedId)
    else set.delete(normalizedId)
    selectedIds.value = Array.from(set)
  }

  function toggleAllSelectable(event) {
    const checked = Boolean(event?.target?.checked)
    if (checked) {
      selectedIds.value = Array.from(new Set([...selectedIds.value, ...selectableIds.value]))
      return
    }
    const removeSet = new Set(selectableIds.value)
    selectedIds.value = selectedIds.value.filter(id => !removeSet.has(id))
  }

  function clearRefreshTimer() {
    if (!refreshTimer) return
    clearTimeout(refreshTimer)
    refreshTimer = null
  }

  function scheduleRefresh(delay = 200) {
    clearRefreshTimer()
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void loadLedger()
    }, delay)
  }

  const { loadLedger, loadTimeline } = buildCheckinLedgerDataLoaders({
    apiService,
    baseURL,
    businessDate,
    error,
    getAuthHeaders,
    hasGroups,
    loading,
    mode,
    noKeywordSuggestions,
    rootCauseSummary,
    rows,
    selectedIds,
    store,
    timelineByUserId,
    timelineLoadingByUserId,
  })

  async function refreshUsers() {
    await userStore.fetchUsers()
  }

  const {
    acceptCurrentRows,
    addKeywordRows,
    addNormalizationRows,
    autoFixRows,
    dismissRows,
    lockRecordRows,
    passIds,
  } = buildCheckinLedgerActions({
    actionLoading,
    baseURL,
    businessDate,
    error,
    getAuthHeaders,
    loadLedger,
    noKeywordSuggestions,
    ops,
    refreshUsers,
    selectedRows,
    store,
    userStore,
  })

  async function toggleExpanded(item) {
    const id = String(item?.id || '').trim()
    if (!id) return
    const set = new Set(expandedIds.value)
    if (set.has(id)) {
      set.delete(id)
      expandedIds.value = Array.from(set)
      return
    }
    set.add(id)
    expandedIds.value = Array.from(set)
    if (item?.userId) {
      await loadTimeline(item.userId)
    }
  }

  watch(() => businessDate.value, async (next, previous) => {
    if (!next || next === previous) return
    selectedIds.value = []
    await loadLedger()
  })

  watch(() => mode.value, async (next, previous) => {
    if (!next || next === previous) return
    selectedIds.value = []
    await loadLedger()
  })

  watch(() => store.pinnedGroupIds.slice(), async () => {
    selectedIds.value = []
    await loadLedger()
  })

  watch(
    () => [checkinLiveStore.versions.ledger, checkinLiveStore.versions.overview],
    ([ledgerVersion, overviewVersion], [previousLedgerVersion, previousOverviewVersion]) => {
      if (ledgerVersion === previousLedgerVersion && overviewVersion === previousOverviewVersion) return
      scheduleRefresh(checkinLiveStore.connectionStatus === 'connected' ? 0 : 200)
    },
  )

  onMounted(async () => {
    checkinLiveStore.retain()
    try {
      await userStore.fetchUsers()
    } catch {
      // ignore
    }
    await loadLedger()
  })

  onActivated(async () => {
    await loadLedger()
  })

  onUnmounted(() => {
    clearRefreshTimer()
    checkinLiveStore.release()
  })

  return {
    actionHint,
    actionLoading,
    allSelectableChecked,
    businessDate,
    canBatchAccept,
    canBatchAutoFix,
    canBatchDismiss,
    canBatchKeyword,
    canBatchLock,
    canBatchNormalization,
    canBatchPass,
    canBatchRepair,
    checkinLiveStore,
    devotionalUsers,
    error,
    expandedIds,
    filteredRows,
    groupedRows,
    hasGroups,
    keyword,
    loadLedger,
    loading,
    mode,
    noKeywordSuggestions,
    passIds,
    refreshUsers,
    rootCauseSummary,
    rows,
    selectableIds,
    selectedIds,
    selectedRows,
    stats,
    timelineByUserId,
    timelineLoadingByUserId,
    toggleAllSelectable,
    toggleExpanded,
    toggleOne,
    typeClass,
    typeFilter,
    typeLabel,
    acceptCurrentRows,
    addKeywordRows,
    addNormalizationRows,
    autoFixRows,
    dismissRows,
    lockRecordRows,
  }
}
