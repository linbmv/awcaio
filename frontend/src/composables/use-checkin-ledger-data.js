export function buildCheckinLedgerDataLoaders({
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
  apiService,
}) {
  async function requestOverview(targetMode = mode.value) {
    if (!hasGroups.value) {
      return { groups: [], pendingQueue: [], ledger: [], businessDate: businessDate.value, rootCauseSummary: { total: 0, groups: [] } }
    }

    const params = new URLSearchParams({
      groupIds: store.pinnedGroupIds.join(','),
      days: '7',
      mode: targetMode,
      businessDate: businessDate.value,
      maxItems: '500',
    })

    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/overview?${params}`, {
      headers: getAuthHeaders(),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.success) {
      throw new Error(data.message || data.error || '加载台账失败')
    }
    return data
  }

  async function loadLedger() {
    if (!hasGroups.value) {
      rows.value = []
      error.value = ''
      rootCauseSummary.value = { total: 0, groups: [] }
      return
    }

    loading.value = true
    error.value = ''
    try {
      const data = await requestOverview(mode.value)
      rows.value = mode.value === 'all'
        ? (Array.isArray(data.ledger) ? data.ledger : [])
        : (Array.isArray(data.pendingQueue) ? data.pendingQueue : [])
      rootCauseSummary.value = data.rootCauseSummary || { total: 0, groups: [] }
      noKeywordSuggestions.value = data.noKeywordSuggestions || { topPhrases: [], keywordSuggestions: [], normalizationSuggestions: [] }
      selectedIds.value = selectedIds.value.filter(id => rows.value.some(row => row.id === id))
    } catch (e) {
      error.value = e.message || '加载台账失败'
    } finally {
      loading.value = false
    }
  }

  async function loadTimeline(userId) {
    if (!userId || timelineByUserId.value[userId]) return
    timelineLoadingByUserId.value = { ...timelineLoadingByUserId.value, [userId]: true }
    try {
      const response = await apiService.getReadingStateTimeline(userId)
      timelineByUserId.value = {
        ...timelineByUserId.value,
        [userId]: Array.isArray(response?.data?.timeline) ? response.data.timeline : [],
      }
    } finally {
      timelineLoadingByUserId.value = { ...timelineLoadingByUserId.value, [userId]: false }
    }
  }

  return {
    loadLedger,
    loadTimeline,
  }
}

export default {
  buildCheckinLedgerDataLoaders,
}
