import { useReportOpsStore } from '../stores/report-ops-store'
import { getAuthHeaders } from '../services/api'
import apiService from '../services/api'

const baseURL = import.meta.env.VITE_API_BASE || '/api'

/**
 * report 域操作 composable
 * 所有 report 域的异步 action 集中在此，组件只消费 store 状态 + 调用这里的方法
 */
export function useReportOperations() {
  const store = useReportOpsStore()

  // 加载群组列表（供选择器使用）
  async function loadGroups() {
    try {
      const res = await fetch(`${baseURL}/whatsapp/contacts`, {
        headers: getAuthHeaders()
      })
      const data = await res.json()
      return data.groups || []
    } catch (e) {
      console.error('加载群组失败:', e)
      return []
    }
  }

  // 加载单群消息
  async function loadMessages(groupId) {
    const params = new URLSearchParams({ chatId: groupId })
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/messages?${params}`, {
      headers: getAuthHeaders()
    })
    if (!res.ok) throw new Error('加载消息失败')
    const data = await res.json()
    return Array.isArray(data?.messages) ? data.messages : []
  }

  // 加载单群打卡记录
  async function loadRecords(groupId) {
    const params = new URLSearchParams()
    if (groupId) params.set('chatId', groupId)
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/records?${params.toString()}`, {
      headers: getAuthHeaders()
    })
    if (!res.ok) throw new Error('加载记录失败')
    const data = await res.json()

    const today = new Date().toISOString().split('T')[0]
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().split('T')[0]

    return Array.isArray(data?.records)
      ? data.records
          .filter(r => r.date === today || r.date === yesterday)
          .map(r => ({ ...r, locked: r.locked || false }))
      : []
  }

  // 加载单群自动打卡记录
  async function loadAutoRecords(groupId) {
    const params = new URLSearchParams()
    if (groupId) params.set('chatId', groupId)
    params.set('sourceType', 'auto')
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/records?${params.toString()}`, {
      headers: getAuthHeaders()
    })
    if (!res.ok) throw new Error('加载自动记录失败')
    const data = await res.json()
    return Array.isArray(data?.records)
      ? data.records.map(r => ({ ...r, locked: r.locked || false }))
      : []
  }

  async function loadStatisticsPreview(groupId) {
    const response = await apiService.getStatisticsPreview(groupId)
    const data = response?.data || {}
    if (data?.error) {
      throw new Error(data.error)
    }
    return data
  }

  // 加载单群详情（消息 + 记录 + 自动记录）
  async function loadGroupDetail(groupId) {
    const version = store.bumpRequestVersion(groupId)
    store.setLoading(groupId, 'detail', true)
    store.clearError(groupId)

    try {
      const [messages, records, autoRecords, previewResult] = await Promise.all([
        loadMessages(groupId),
        loadRecords(groupId),
        loadAutoRecords(groupId),
        loadStatisticsPreview(groupId)
          .then(statisticsPreview => ({
            statisticsPreview,
            statisticsPreviewError: ''
          }))
          .catch(error => ({
            statisticsPreview: null,
            statisticsPreviewError: error?.message || '统计预览加载失败'
          }))
      ])

      const detail = {
        messages,
        records,
        autoRecords,
        statisticsPreview: previewResult.statisticsPreview,
        statisticsPreviewError: previewResult.statisticsPreviewError,
        auditResult: null
      }
      const accepted = store.setGroupDetail(groupId, detail, version)
      if (!accepted) {
        console.warn(`[report] 群组 ${groupId} 的详情请求已过期（version=${version}），丢弃`)
        return
      }
      if (previewResult.statisticsPreviewError) {
        console.warn(`[report] 群组 ${groupId} 的统计预览加载失败：${previewResult.statisticsPreviewError}`)
      }
    } catch (e) {
      if (store.isRequestVersionValid(groupId, version)) {
        store.setError(groupId, e.message || '加载详情失败')
      }
    } finally {
      store.setLoading(groupId, 'detail', false)
    }
  }

  // 加载多群总览（调用后端聚合接口，一次请求返回所有群组数据 + 待处理队列）
  async function loadOverview(groupIds) {
    store.overviewLoading = true
    store.queueLoading = true
    groupIds.forEach(gid => store.setLoading(gid, 'overview', true))

    try {
      const params = new URLSearchParams({
        groupIds: groupIds.join(','),
        days: '7'
      })
      const res = await fetch(`${baseURL}/whatsapp/auto-checkin/overview?${params}`, {
        headers: getAuthHeaders()
      })
      if (!res.ok) throw new Error('加载总览失败')
      const data = await res.json()

      if (data.success && Array.isArray(data.groups)) {
        for (const g of data.groups) {
          store.setGroupOverview(g.groupId, {
            messageCount: g.messageCount,
            recordCount: g.recordCount,
            autoRecordCount: g.autoRecordCount,
            pendingCount: g.pendingCount,
            latestMessageAt: g.latestMessageAt,
            lastRefreshAt: g.lastRefreshAt
          })
        }
      }

      // 写入全群待处理队列
      store.queueItems = Array.isArray(data.pendingQueue) ? data.pendingQueue : []
      store.lastOverviewLoadedAt = Date.now()
    } catch (e) {
      groupIds.forEach(gid => store.setError(gid, e.message || '加载总览失败'))
    } finally {
      groupIds.forEach(gid => store.setLoading(gid, 'overview', false))
      store.overviewLoading = false
      store.queueLoading = false
    }
  }

  // 刷新单群数据（自动连接 + 增量拉消息 + 自动检测 + reload 详情 + 重新拉取总览）
  async function refreshGroup(groupId) {
    store.setLoading(groupId, 'refresh', true)
    store.clearError(groupId)

    try {
      const res = await fetch(`${baseURL}/whatsapp/auto-checkin/refresh-group`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ groupId })
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok || !data.success) {
        throw new Error(data.message || data.error || '刷新失败')
      }

      // 重新加载详情
      await loadGroupDetail(groupId)

      // 重新拉取所有固定群组的总览（确保队列和计数器都更新）
      if (store.pinnedGroupIds.length > 0) {
        await loadOverview(store.pinnedGroupIds)
      }

      return data
    } catch (e) {
      const message = e.message || '刷新失败'
      store.setError(groupId, message)
      throw new Error(message)
    } finally {
      store.setLoading(groupId, 'refresh', false)
    }
  }


  // 手动补跑统计（只发送统计，不触发 fetch/detect）
  async function rerunStatistics(groupId) {
    store.setLoading(groupId, 'statistics', true)
    try {
      const res = await fetch(`${baseURL}/statistics-to-channel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ groupId })
      })
      const data = await res.json()
      if (!res.ok || !data.success) {
        throw new Error(data.message || '统计发送失败')
      }
      return data
    } finally {
      store.setLoading(groupId, 'statistics', false)
    }
  }

  // 审核打卡（带 groupId 维度）
  async function auditGroup(groupId, { autoFix = false } = {}) {
    const response = await apiService.auditCheckins({ groupId, autoFix, days: 7 })
    const data = response?.data || {}
    if (data?.success === false || !data?.stats) {
      throw new Error(data?.message || data?.error || (autoFix ? '修复失败' : '审核请求失败'))
    }
    return data
  }

  // 切换记录锁定
  async function toggleRecordLock(groupId, record) {
    const prevLocked = record.locked
    record.locked = !record.locked

    try {
      const res = await fetch(`${baseURL}/whatsapp/auto-checkin/toggle-lock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({
          groupId,
          recordId: record.id,
          whatsappId: record.whatsappId,
          date: record.date,
          locked: record.locked
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) {
        record.locked = prevLocked
        throw new Error(data.message || data.error || '更新锁定状态失败')
      }
    } catch (e) {
      record.locked = prevLocked
      throw e
    }
  }

  // 加载关键词配置
  async function loadKeywords() {
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/config`, {
      headers: getAuthHeaders()
    })
    if (!res.ok) throw new Error('加载关键词失败')
    const data = await res.json()
    return data?.config || {}
  }

  // 保存关键词配置
  async function saveKeywords(config) {
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify(config)
    })
    if (!res.ok) throw new Error('保存关键词失败')
    const data = await res.json()
    return data?.config || {}
  }

  // 保存监控群组列表到后端配置
  async function saveMonitoredGroups(groupIds) {
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ monitoredGroups: groupIds })
    })
    if (!res.ok) throw new Error('保存监控群组失败')
    const data = await res.json()
    return data?.config || {}
  }

  async function addNoKeywordAsKeyword({ ids, keyword }) {
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/no-keyword-inbox/keyword`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ ids, keyword })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.success) {
      throw new Error(data.message || data.error || '加入关键词失败')
    }
    return data
  }

  async function dismissNoKeywordItems(ids) {
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/no-keyword-inbox/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ ids })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.success) {
      throw new Error(data.message || data.error || '忽略失败')
    }
    return data
  }

  async function forceCheckinNoKeywordItems(ids) {
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/no-keyword-inbox/force-checkin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ ids })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.success) {
      throw new Error(data.message || data.error || '确认打卡失败')
    }
    return data
  }

  async function addNoKeywordAsNormalization({ ids, from, to }) {
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/no-keyword-inbox/normalization`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ ids, from, to })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.success) {
      throw new Error(data.message || data.error || '加入归一规则失败')
    }
    return data
  }

  // 加载联系人
  async function loadContacts() {
    const res = await fetch(`${baseURL}/whatsapp/contacts`, {
      headers: getAuthHeaders()
    })
    const result = await res.json()
    return result.contacts || []
  }

  // 关联用户
  async function linkUser(userId, whatsappContactId) {
    const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ readingUserId: userId, whatsappId: whatsappContactId })
    })
    if (!res.ok) throw new Error('关联失败')
    return await res.json()
  }

  // 取消关联
  async function unlinkUser(userId) {
    const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ readingUserId: userId })
    })
    if (!res.ok) throw new Error('取消关联失败')
    return await res.json()
  }

  return {
    loadGroups,
    loadGroupDetail,
    loadOverview,
    refreshGroup,
    rerunStatistics,
    auditGroup,
    toggleRecordLock,
    loadKeywords,
    saveKeywords,
    saveMonitoredGroups,
    addNoKeywordAsKeyword,
    addNoKeywordAsNormalization,
    dismissNoKeywordItems,
    forceCheckinNoKeywordItems,
    loadContacts,
    linkUser,
    unlinkUser,
  }
}
