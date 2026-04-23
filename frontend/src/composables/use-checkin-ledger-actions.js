import { normalizeIds } from './checkin-ledger-helpers'

function buildPassRows(items = []) {
  return (Array.isArray(items) ? items : [])
    .map(item => ({
      id: String(item?.id || '').trim(),
      userId: item?.userId ?? null,
      recordId: item?.recordId ?? null,
      groupId: item?.groupId ?? null,
      parsedDate: item?.parsedDate || item?.date || null,
      date: item?.date || item?.parsedDate || null,
      messageId: item?.messageId ?? null,
      rawText: item?.rawText || item?.summary || '',
      days: item?.days ?? 1,
      locked: Boolean(item?.locked),
    }))
    .filter(item => item.id)
}

export function buildCheckinLedgerActions({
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
}) {
  async function passIds(ids, items = []) {
    const normalizedIds = normalizeIds(ids)
    if (normalizedIds.length === 0) return

    actionLoading.value = true
    error.value = ''
    try {
      const res = await fetch(`${baseURL}/whatsapp/auto-checkin/overview/pass`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({
          groupIds: store.pinnedGroupIds,
          businessDate: businessDate.value,
          ids: normalizedIds,
          rows: buildPassRows(items),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) {
        throw new Error(data.message || data.error || '批量通过失败')
      }

      await refreshUsers()
      await loadLedger()
    } catch (e) {
      error.value = e.message || '批量通过失败'
      window.alert(`批量通过失败: ${error.value}`)
    } finally {
      actionLoading.value = false
    }
  }

  async function acceptCurrentRows(items = selectedRows.value) {
    const commands = items
      .filter(item => item?.userId)
      .map(item => ({
        userId: item.userId,
        acceptCurrent: true,
        businessDate: businessDate.value,
        source: 'ledger_accept_current_state',
      }))

    if (commands.length === 0) return
    actionLoading.value = true
    error.value = ''
    try {
      await userStore.executeReadingStateBatch(commands)
      await loadLedger()
    } catch (e) {
      error.value = e.message || '接受当前状态失败'
      window.alert(`接受当前状态失败: ${error.value}`)
    } finally {
      actionLoading.value = false
    }
  }

  async function lockRecordRows(items = selectedRows.value) {
    const lockableRows = items.filter(item => item?.recordId && item?.groupId)
    if (lockableRows.length === 0) return
    actionLoading.value = true
    error.value = ''
    try {
      for (const item of lockableRows) {
        await ops.toggleRecordLock(item.groupId, {
          id: item.recordId,
          whatsappId: item.senderId,
          date: item.parsedDate || item.date,
          locked: false,
        })
      }
      await refreshUsers()
      await loadLedger()
    } catch (e) {
      error.value = e.message || '批量锁定记录失败'
      window.alert(`批量锁定记录失败: ${error.value}`)
    } finally {
      actionLoading.value = false
    }
  }

  async function autoFixRows(items = selectedRows.value) {
    const groupIds = [...new Set(items.map(item => item?.groupId).filter(Boolean))]
    if (groupIds.length === 0) return
    actionLoading.value = true
    error.value = ''
    try {
      for (const groupId of groupIds) {
        await ops.auditGroup(groupId, { autoFix: true })
      }
      await refreshUsers()
      await loadLedger()
    } catch (e) {
      error.value = e.message || '批量自动补录失败'
      window.alert(`批量自动补录失败: ${error.value}`)
    } finally {
      actionLoading.value = false
    }
  }

  async function addKeywordRows(items = selectedRows.value) {
    const ids = items.map(item => item.id).filter(Boolean)
    if (ids.length === 0) return
    const defaultKeyword = noKeywordSuggestions.value.keywordSuggestions?.[0]
      || items[0]?.ruleSuggestion?.keyword
      || items[0]?.rawText
      || ''
    const keywordValue = window.prompt('请输入要加入的关键词', defaultKeyword)
    if (!keywordValue || !keywordValue.trim()) return
    actionLoading.value = true
    error.value = ''
    try {
      await ops.addNoKeywordAsKeyword({ ids, keyword: keywordValue.trim() })
      await loadLedger()
    } catch (e) {
      error.value = e.message || '批量加关键词失败'
      window.alert(`批量加关键词失败: ${error.value}`)
    } finally {
      actionLoading.value = false
    }
  }

  async function addNormalizationRows(items = selectedRows.value) {
    const ids = items.map(item => item.id).filter(Boolean)
    if (ids.length === 0) return
    const sample = items[0]?.ruleSuggestion?.normalization || noKeywordSuggestions.value.normalizationSuggestions?.[0] || {}
    const from = window.prompt('请输入归一规则原文 from', sample.from || items[0]?.rawText || '')
    if (!from || !from.trim()) return
    const to = window.prompt('请输入归一规则目标 to', sample.to || items[0]?.normalizedText || '')
    if (!to || !to.trim()) return
    actionLoading.value = true
    error.value = ''
    try {
      await ops.addNoKeywordAsNormalization({ ids, from: from.trim(), to: to.trim() })
      await loadLedger()
    } catch (e) {
      error.value = e.message || '批量加归一规则失败'
      window.alert(`批量加归一规则失败: ${error.value}`)
    } finally {
      actionLoading.value = false
    }
  }

  async function dismissRows(items = selectedRows.value) {
    const ids = items.map(item => item.id).filter(Boolean)
    if (ids.length === 0) return
    actionLoading.value = true
    error.value = ''
    try {
      await ops.dismissNoKeywordItems(ids)
      await loadLedger()
    } catch (e) {
      error.value = e.message || '批量移除失败'
      window.alert(`批量移除失败: ${error.value}`)
    } finally {
      actionLoading.value = false
    }
  }

  return {
    acceptCurrentRows,
    addKeywordRows,
    addNormalizationRows,
    autoFixRows,
    dismissRows,
    lockRecordRows,
    passIds,
  }
}

export default {
  buildCheckinLedgerActions,
}
