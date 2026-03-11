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

  // 加载单群详情（消息 + 记录 + 自动记录）
  async function loadGroupDetail(groupId) {
    const version = store.bumpRequestVersion(groupId)
    store.setLoading(groupId, 'detail', true)
    store.clearError(groupId)

    try {
      const [messages, records, autoRecords] = await Promise.all([
        loadMessages(groupId),
        loadRecords(groupId),
        loadAutoRecords(groupId)
      ])

      const detail = { messages, records, autoRecords, auditResult: null }
      const accepted = store.setGroupDetail(groupId, detail, version)
      if (!accepted) {
        console.warn(`[report] 群组 ${groupId} 的详情请求已过期（version=${version}），丢弃`)
      }
    } catch (e) {
      if (store.isRequestVersionValid(groupId, version)) {
        store.setError(groupId, e.message || '加载详情失败')
      }
    } finally {
      store.setLoading(groupId, 'detail', false)
    }
  }

  // 加载多群总览（第一阶段：前端拼装；阶段 5 接 overview 聚合接口后替换）
  async function loadOverview(groupIds) {
    store.overviewLoading = true
    try {
      await Promise.all(
        groupIds.map(async (gid) => {
          store.setLoading(gid, 'overview', true)
          try {
            const [messages, records, autoRecords] = await Promise.all([
              loadMessages(gid),
              loadRecords(gid),
              loadAutoRecords(gid)
            ])
            store.setGroupOverview(gid, {
              messageCount: messages.length,
              recordCount: records.length,
              autoRecordCount: autoRecords.length,
              pendingCount: 0, // 第一阶段无真实待处理
              latestMessageAt: messages[0]?.timestamp || null,
              lastRefreshAt: Date.now()
            })
          } catch (e) {
            store.setError(gid, e.message || '加载总览失败')
          } finally {
            store.setLoading(gid, 'overview', false)
          }
        })
      )
      store.lastOverviewLoadedAt = Date.now()
    } finally {
      store.overviewLoading = false
    }
  }

  // 刷新单群数据（fetch-messages + detect + reload）
  async function refreshGroup(groupId) {
    store.setLoading(groupId, 'refresh', true)
    try {
      // 拉取最新消息
      await fetch(`${baseURL}/whatsapp/auto-checkin/fetch-messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ groupId })
      })

      // 按群执行打卡检测
      await fetch(`${baseURL}/whatsapp/auto-checkin/detect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ groupId })
      })

      // 重新加载详情与总览
      await loadGroupDetail(groupId)

      // 更新该群总览
      const detail = store.detailByGroupId[groupId]
      if (detail) {
        store.setGroupOverview(groupId, {
          messageCount: detail.messages?.length || 0,
          recordCount: detail.records?.length || 0,
          autoRecordCount: detail.autoRecords?.length || 0,
          pendingCount: 0,
          latestMessageAt: detail.messages?.[0]?.timestamp || null,
          lastRefreshAt: Date.now()
        })
      }
    } catch (e) {
      store.setError(groupId, e.message || '刷新失败')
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
    const res = await fetch(`${baseURL}/reading-report-config`, {
      headers: getAuthHeaders()
    })
    if (!res.ok) throw new Error('加载关键词失败')
    return await res.json()
  }

  // 保存关键词配置
  async function saveKeywords(config) {
    const res = await fetch(`${baseURL}/reading-report-config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify(config)
    })
    if (!res.ok) throw new Error('保存关键词失败')
    return await res.json()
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
    loadContacts,
    linkUser,
    unlinkUser,
  }
}
