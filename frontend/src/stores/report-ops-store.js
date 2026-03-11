import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

/**
 * report 域专用 store
 * 负责多群组运营台的全局状态管理，按 groupId 分桶存储详情数据，防止串组
 */
export const useReportOpsStore = defineStore('reportOps', () => {
  // 固定的运营群组 ID 列表（最多 3 个）
  const pinnedGroupIds = ref(
    JSON.parse(localStorage.getItem('reportPinnedGroupIds') || '[]')
  )

  // 当前打开详情的群组 ID
  const activeGroupId = ref('')

  // 抽屉开关
  const drawerOpen = ref(false)

  // 按群组分桶的总览数据 { [groupId]: { groupName, latestMessageAt, messageCount, recordCount, autoRecordCount, pendingCount, lastRefreshAt } }
  const overviewByGroupId = ref({})

  // 按群组分桶的详情数据 { [groupId]: { messages, records, autoRecords, auditResult, lastLoadedAt } }
  const detailByGroupId = ref({})

  // 全群待处理队列
  const queueItems = ref([])

  // 按群组分桶的加载状态 { [groupId]: { overview: bool, detail: bool, refresh: bool, statistics: bool } }
  const loadingByGroupId = ref({})

  // 按群组分桶的错误状态 { [groupId]: string }
  const errorByGroupId = ref({})

  // 请求版本号：防止快速切群时旧请求覆盖新数据
  const requestVersionByGroupId = ref({})

  // overview 整体加载状态
  const overviewLoading = ref(false)

  // 队列加载状态
  const queueLoading = ref(false)

  // overview 最近加载时间
  const lastOverviewLoadedAt = ref(null)

  // 持久化 pinnedGroupIds
  function setPinnedGroupIds(ids) {
    pinnedGroupIds.value = ids.slice(0, 3)
    localStorage.setItem('reportPinnedGroupIds', JSON.stringify(pinnedGroupIds.value))
  }

  // 打开群组详情抽屉
  function openGroupDrawer(groupId) {
    activeGroupId.value = groupId
    drawerOpen.value = true
  }

  // 关闭群组详情抽屉
  function closeGroupDrawer() {
    drawerOpen.value = false
    // 不清空 activeGroupId，保留上下文供 KeepAlive 恢复
  }

  // 递增请求版本号，返回新版本
  function bumpRequestVersion(groupId) {
    const current = requestVersionByGroupId.value[groupId] || 0
    const next = current + 1
    requestVersionByGroupId.value = {
      ...requestVersionByGroupId.value,
      [groupId]: next
    }
    return next
  }

  // 检查请求版本是否仍然有效
  function isRequestVersionValid(groupId, version) {
    return requestVersionByGroupId.value[groupId] === version
  }

  // 更新单群详情数据（带版本检查）
  function setGroupDetail(groupId, detail, version) {
    if (!isRequestVersionValid(groupId, version)) return false
    detailByGroupId.value = {
      ...detailByGroupId.value,
      [groupId]: { ...detail, lastLoadedAt: Date.now() }
    }
    return true
  }

  // 更新单群总览数据
  function setGroupOverview(groupId, overview) {
    overviewByGroupId.value = {
      ...overviewByGroupId.value,
      [groupId]: overview
    }
  }

  // 更新加载状态
  function setLoading(groupId, key, value) {
    const current = loadingByGroupId.value[groupId] || {}
    loadingByGroupId.value = {
      ...loadingByGroupId.value,
      [groupId]: { ...current, [key]: value }
    }
  }

  // 更新错误状态
  function setError(groupId, message) {
    errorByGroupId.value = {
      ...errorByGroupId.value,
      [groupId]: message
    }
  }

  // 清除错误
  function clearError(groupId) {
    const next = { ...errorByGroupId.value }
    delete next[groupId]
    errorByGroupId.value = next
  }

  // 获取当前群组的详情
  const activeDetail = computed(() => {
    return detailByGroupId.value[activeGroupId.value] || null
  })

  // 获取当前群组的总览
  const activeOverview = computed(() => {
    return overviewByGroupId.value[activeGroupId.value] || null
  })

  // 获取当前群组的加载状态
  const activeLoading = computed(() => {
    return loadingByGroupId.value[activeGroupId.value] || {}
  })

  return {
    pinnedGroupIds,
    activeGroupId,
    drawerOpen,
    overviewByGroupId,
    detailByGroupId,
    queueItems,
    loadingByGroupId,
    errorByGroupId,
    requestVersionByGroupId,
    overviewLoading,
    queueLoading,
    lastOverviewLoadedAt,
    setPinnedGroupIds,
    openGroupDrawer,
    closeGroupDrawer,
    bumpRequestVersion,
    isRequestVersionValid,
    setGroupDetail,
    setGroupOverview,
    setLoading,
    setError,
    clearError,
    activeDetail,
    activeOverview,
    activeLoading,
  }
})
