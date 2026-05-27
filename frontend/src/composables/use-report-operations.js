import { useReportOpsStore } from '../stores/report-ops-store'
import api from '../services/http-client'
import apiService from '../services/api'
import {
  ensureWhatsappIdentityContact,
  listAmbiguousDuplicates,
  linkContactUser,
  mergeContacts,
} from '../services/contacts-api'

function extractError(error, fallback) {
  const payload = error?.response?.data
  return payload?.message || payload?.error || error?.message || fallback
}

/**
 * report 域操作 composable
 * 所有 report 域的异步 action 集中在此，组件只消费 store 状态 + 调用这里的方法
 */
export function useReportOperations() {
  const store = useReportOpsStore()

  // 加载群组列表（供选择器使用）
  async function loadGroups() {
    try {
      const { data } = await api.get('/whatsapp/groups')
      return data?.groups || []
    } catch (e) {
      console.error('加载群组失败:', e)
      return []
    }
  }

  // 加载单群消息
  async function loadMessages(groupId) {
    try {
      const { data } = await api.get('/whatsapp/auto-checkin/messages', { params: { chatId: groupId } })
      return Array.isArray(data?.messages) ? data.messages : []
    } catch (error) {
      throw new Error(extractError(error, '加载消息失败'))
    }
  }

  // 加载单群打卡记录
  async function loadRecords(groupId) {
    const params = {}
    if (groupId) params.chatId = groupId
    try {
      const { data } = await api.get('/whatsapp/auto-checkin/records', { params })
      const today = new Date().toISOString().split('T')[0]
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().split('T')[0]
      return Array.isArray(data?.records)
        ? data.records
            .filter(r => r.date === today || r.date === yesterday)
            .map(r => ({ ...r, locked: r.locked || false }))
        : []
    } catch (error) {
      throw new Error(extractError(error, '加载记录失败'))
    }
  }

  // 加载单群自动打卡记录
  async function loadAutoRecords(groupId) {
    const params = { sourceType: 'auto' }
    if (groupId) params.chatId = groupId
    try {
      const { data } = await api.get('/whatsapp/auto-checkin/records', { params })
      return Array.isArray(data?.records)
        ? data.records.map(r => ({ ...r, locked: r.locked || false }))
        : []
    } catch (error) {
      throw new Error(extractError(error, '加载自动记录失败'))
    }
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
        statisticsPreviewError: previewResult.statisticsPreviewError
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
      const { data } = await api.get('/whatsapp/auto-checkin/overview', {
        params: { groupIds: groupIds.join(','), days: '7' }
      })

      if (data?.success && Array.isArray(data.groups)) {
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

      store.queueItems = Array.isArray(data?.pendingQueue) ? data.pendingQueue : []
      store.lastOverviewLoadedAt = Date.now()
    } catch (error) {
      const message = extractError(error, '加载总览失败')
      groupIds.forEach(gid => store.setError(gid, message))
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
      const { data } = await api.post('/whatsapp/auto-checkin/refresh-group', { groupId })

      if (!data?.success) {
        throw new Error(data?.message || data?.error || '刷新失败')
      }

      await loadGroupDetail(groupId)

      if (store.pinnedGroupIds.length > 0) {
        await loadOverview(store.pinnedGroupIds)
      }

      return data
    } catch (e) {
      const message = extractError(e, '刷新失败')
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
      const { data } = await api.post('/statistics-to-channel', { groupId })
      if (!data?.success) {
        throw new Error(data?.message || '统计发送失败')
      }
      return data
    } catch (error) {
      throw new Error(extractError(error, '统计发送失败'))
    } finally {
      store.setLoading(groupId, 'statistics', false)
    }
  }

  // 切换记录锁定
  async function toggleRecordLock(groupId, record) {
    const prevLocked = record.locked
    record.locked = !record.locked

    try {
      const { data } = await api.post('/whatsapp/auto-checkin/toggle-lock', {
        groupId,
        recordId: record.id,
        whatsappId: record.whatsappId,
        date: record.date,
        locked: record.locked
      })
      if (!data?.success) {
        record.locked = prevLocked
        throw new Error(data?.message || data?.error || '更新锁定状态失败')
      }
    } catch (e) {
      record.locked = prevLocked
      throw new Error(extractError(e, '更新锁定状态失败'))
    }
  }

  // 加载关键词配置
  async function loadKeywords() {
    try {
      const { data } = await api.get('/whatsapp/auto-checkin/config')
      return data?.config || {}
    } catch (error) {
      throw new Error(extractError(error, '加载关键词失败'))
    }
  }

  // 保存关键词配置
  async function saveKeywords(config) {
    try {
      const { data } = await api.post('/whatsapp/auto-checkin/config', config)
      return data?.config || {}
    } catch (error) {
      throw new Error(extractError(error, '保存关键词失败'))
    }
  }

  // 保存监控群组列表到后端配置
  async function saveMonitoredGroups(groupIds) {
    try {
      const { data } = await api.post('/whatsapp/auto-checkin/config', { monitoredGroups: groupIds })
      return data?.config || {}
    } catch (error) {
      throw new Error(extractError(error, '保存监控群组失败'))
    }
  }

  async function addNoKeywordAsKeyword({ ids, keyword }) {
    try {
      const { data } = await api.post('/whatsapp/auto-checkin/no-keyword-inbox/keyword', { ids, keyword })
      if (!data?.success) {
        throw new Error(data?.message || data?.error || '加入关键词失败')
      }
      return data
    } catch (error) {
      throw new Error(extractError(error, '加入关键词失败'))
    }
  }

  async function dismissNoKeywordItems(ids) {
    try {
      const { data } = await api.post('/whatsapp/auto-checkin/no-keyword-inbox/dismiss', { ids })
      if (!data?.success) {
        throw new Error(data?.message || data?.error || '忽略失败')
      }
      return data
    } catch (error) {
      throw new Error(extractError(error, '忽略失败'))
    }
  }

  async function forceCheckinNoKeywordItems(ids) {
    try {
      const { data } = await api.post('/whatsapp/auto-checkin/no-keyword-inbox/force-checkin', { ids })
      if (!data?.success) {
        throw new Error(data?.message || data?.error || '确认打卡失败')
      }
      return data
    } catch (error) {
      throw new Error(extractError(error, '确认打卡失败'))
    }
  }

  async function addNoKeywordAsNormalization({ ids, from, to }) {
    try {
      const { data } = await api.post('/whatsapp/auto-checkin/no-keyword-inbox/normalization', { ids, from, to })
      if (!data?.success) {
        throw new Error(data?.message || data?.error || '加入归一规则失败')
      }
      return data
    } catch (error) {
      throw new Error(extractError(error, '加入归一规则失败'))
    }
  }

  // 加载联系人
  async function loadContacts() {
    try {
      const { data } = await api.get('/whatsapp/contacts')
      return data?.contacts || []
    } catch (error) {
      throw new Error(extractError(error, '加载联系人失败'))
    }
  }

  async function loadAmbiguousDuplicates() {
    try {
      const data = await listAmbiguousDuplicates()
      return Array.isArray(data?.items) ? data.items : []
    } catch (error) {
      throw new Error(extractError(error, '加载疑似重复联系人失败'))
    }
  }

  async function mergeAmbiguousDuplicate({ targetId, sourceId } = {}) {
    const normalizedTargetId = String(targetId || '').trim()
    const normalizedSourceId = String(sourceId || '').trim()
    if (!normalizedTargetId || !normalizedSourceId) {
      throw new Error('缺少目标联系人或源联系人')
    }
    return await mergeContacts(normalizedTargetId, normalizedSourceId)
  }

  // 关联用户
  async function linkUser(userId, whatsappContactId, options = {}) {
    try {
      const ensured = await ensureWhatsappIdentityContact({
        whatsappId: whatsappContactId,
        displayName: options?.displayName || ''
      })
      const contactId = ensured?.contact?.id
      if (!contactId) throw new Error('缺少联系人 ID')
      return await linkContactUser(contactId, userId)
    } catch (error) {
      throw new Error(extractError(error, '关联失败'))
    }
  }

  async function markSenderAsReadingUser(item = {}) {
    const groupId = String(item?.groupId || '').trim()
    const senderJid = String(item?.senderId || item?.senderJid || '').trim()
    if (!groupId || !senderJid) throw new Error('缺少群组或发送者身份')
    try {
      const { data } = await api.post(
        `/whatsapp/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(senderJid)}/mark-devotional`,
        { displayName: item?.parsedUserName || item?.senderName || '' }
      )
      return data
    } catch (error) {
      throw new Error(extractError(error, '创建读经用户失败'))
    }
  }

  async function ignoreIdentitySender(item = {}) {
    const senderJid = String(item?.senderId || item?.senderJid || '').trim()
    if (!senderJid) throw new Error('缺少发送者身份')
    try {
      const { data } = await api.post('/whatsapp/auto-checkin/ignored-senders', {
        senderJid,
        groupId: item?.groupId || '',
        displayName: item?.senderName || item?.parsedUserName || '',
        reason: 'identity_panel_ignore'
      })
      return data
    } catch (error) {
      throw new Error(extractError(error, '忽略发送者失败'))
    }
  }

  async function unignoreIdentitySender(item = {}) {
    const senderJid = String(item?.senderJid || item?.senderId || '').trim()
    if (!senderJid) throw new Error('缺少发送者身份')
    try {
      const { data } = await api.delete('/whatsapp/auto-checkin/ignored-senders', {
        data: {
          senderJid,
          groupId: item?.groupId || '',
        }
      })
      return data
    } catch (error) {
      throw new Error(extractError(error, '取消忽略发送者失败'))
    }
  }

  return {
    loadGroups,
    loadGroupDetail,
    loadOverview,
    refreshGroup,
    rerunStatistics,
    toggleRecordLock,
    loadKeywords,
    saveKeywords,
    saveMonitoredGroups,
    addNoKeywordAsKeyword,
    addNoKeywordAsNormalization,
    dismissNoKeywordItems,
    forceCheckinNoKeywordItems,
    loadContacts,
    loadAmbiguousDuplicates,
    mergeAmbiguousDuplicate,
    linkUser,
    markSenderAsReadingUser,
    ignoreIdentitySender,
    unignoreIdentitySender,
  }
}
