<template>
  <section class="ledger-mini-panel">
    <header class="ledger-header">
      <div class="ledger-title-wrap">
        <h3 class="ledger-title">每日异常台账</h3>
        <p class="ledger-subtitle">
          默认异常模式；可切换到全量审核，批量通过自动成功项，并导出 JSON 做外部分析。
        </p>
      </div>

      <div class="ledger-actions">
        <button
          class="btn-mode"
          :class="{ active: mode === 'exceptions' }"
          :disabled="loading"
          @click="switchMode('exceptions')"
        >
          异常模式
        </button>
        <button
          class="btn-mode"
          :class="{ active: mode === 'all' }"
          :disabled="loading"
          @click="switchMode('all')"
        >
          全量审核
        </button>

        <input
          v-model="businessDate"
          type="date"
          class="ledger-date"
          :disabled="loading"
        />

        <input
          v-model.trim="keyword"
          type="text"
          class="ledger-search"
          placeholder="搜索发送者 / 用户 / 原文 / 归一后"
          :disabled="loading"
        />

        <button class="btn-secondary" :disabled="loading || !hasGroups" @click="reload">
          刷新
        </button>

        <button class="btn-secondary" :disabled="loading || !hasGroups" @click="exportJson">
          导出台账JSON
        </button>

        <button
          v-if="mode === 'all'"
          class="btn-primary"
          :disabled="loading || selectedPassableIds.length === 0"
          @click="passSelected"
        >
          批量通过 {{ selectedPassableIds.length }}
        </button>
      </div>
    </header>

    <div v-if="!hasGroups" class="ledger-empty">
      请先在上方“运营群组”里选择至少一个群组。
    </div>

    <template v-else>
      <div class="ledger-summary">
        <span>总 {{ stats.total }}</span>
        <span>异常 {{ stats.exception }}</span>
        <span>自动成功 {{ stats.success }}</span>
        <span v-if="mode === 'all'">已选 {{ selectedIds.length }}</span>
      </div>

      <div v-if="error" class="ledger-error">
        {{ error }}
      </div>

      <div v-if="loading" class="ledger-loading">
        加载中...
      </div>

      <div v-else-if="filteredRows.length === 0" class="ledger-empty">
        {{ mode === 'all' ? '当前业务日暂无可审核台账。' : '当前业务日暂无待处理异常。' }}
      </div>

      <div v-else class="ledger-table-wrap">
        <table class="ledger-table">
          <thead>
            <tr>
              <th v-if="mode === 'all'" class="col-check">
                <input
                  type="checkbox"
                  :checked="allPassableChecked"
                  :disabled="passableIds.length === 0"
                  @change="toggleAllPassable($event)"
                />
              </th>
              <th>类型</th>
              <th>群组</th>
              <th>发送者/用户</th>
              <th>内容</th>
              <th>日期</th>
              <th>操作</th>
            </tr>
          </thead>

          <tbody>
            <tr v-for="item in filteredRows" :key="item.id">
              <td v-if="mode === 'all'" class="col-check">
                <input
                  v-if="isPassable(item)"
                  type="checkbox"
                  :checked="selectedIds.includes(item.id)"
                  @change="toggleOne(item.id, $event.target.checked)"
                />
              </td>

              <td>
                <span class="type-badge" :class="typeClass(item.type)">
                  {{ typeLabel(item.type) }}
                </span>
              </td>

              <td class="cell-group">
                {{ item.groupName || item.groupId || '-' }}
              </td>

              <td class="cell-user">
                {{ item.userName || item.senderName || item.senderId || '-' }}
              </td>

              <td class="cell-text">
                <div class="raw-text">
                  {{ item.rawText || item.summary || '-' }}
                </div>
                <div
                  v-if="item.normalizedText && item.normalizedText !== item.rawText"
                  class="normalized-text"
                >
                  → {{ item.normalizedText }}
                </div>
                <div
                  v-if="item.type === 'state_mismatch' && item.mismatchReason"
                  class="normalized-text"
                >
                  异常原因：{{ item.mismatchReason }}
                </div>
                <div v-if="item.days || item.parsedDate" class="meta-text">
                  <span v-if="item.parsedDate">{{ item.parsedDate }}</span>
                  <span v-if="item.days"> · {{ item.days }}天</span>
                </div>
              </td>

              <td class="cell-date">
                {{ item.parsedDate || item.date || '-' }}
              </td>

              <td class="cell-actions">
                <template v-if="item.type === 'no_keyword'">
                  <button class="btn-inline" @click="addKeyword(item)">加关键词</button>
                  <button class="btn-inline" @click="addNormalization(item)">纠正写法</button>
                  <button class="btn-inline danger" @click="dismissItem(item)">忽略</button>
                </template>

                <template v-else-if="item.type === 'missing_checkin'">
                  <button class="btn-inline" @click="autoFix(item)">自动补录</button>
                </template>

                <template v-else-if="item.type === 'unlinked_sender'">
                  <button class="btn-inline" @click="openLinkModal(item)">关联成员</button>
                </template>

                <template v-else-if="item.type === 'needs_review_locked'">
                  <button class="btn-inline" @click="unlockAndApply(item)">通过并解锁</button>
                </template>

                <template v-else-if="item.type === 'auto_success'">
                  <button class="btn-inline" @click="passOne(item)">通过</button>
                </template>

                <template v-else-if="item.type === 'state_mismatch'">
                  <button class="btn-inline" @click="repairState(item)">修正状态</button>
                </template>

                <template v-else-if="item.type === 'candidate_pending'">
                  <button class="btn-inline danger" @click="dismissItem(item)">移除</button>
                </template>

                <template v-else>
                  <span class="action-hint">
                    {{ actionHint(item) }}
                  </span>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <div v-if="showLinkModal" class="modal-overlay" @click="closeLinkModal">
      <div class="modal-content" @click.stop>
        <h4 class="modal-title">关联未匹配发送者</h4>

        <div class="modal-row">
          <label>发送者</label>
          <div class="modal-value">
            {{ linkTarget?.senderName || linkTarget?.senderId || '-' }}
          </div>
        </div>

        <div class="modal-row">
          <label>群组</label>
          <div class="modal-value">
            {{ linkTarget?.groupName || linkTarget?.groupId || '-' }}
          </div>
        </div>

        <div class="modal-row">
          <label>选择用户</label>
          <select v-model="selectedUserId" class="modal-select">
            <option value="">请选择</option>
            <option
              v-for="user in devotionalUsers"
              :key="user.id"
              :value="user.id"
            >
              {{ user.name || user.username || user.id }}
            </option>
          </select>
        </div>

        <div class="modal-actions">
          <button class="btn-secondary" @click="closeLinkModal">取消</button>
          <button
            class="btn-primary"
            :disabled="!selectedUserId || actionLoading"
            @click="confirmLink"
          >
            确认关联
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, onActivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useReportOpsStore } from '../../stores/report-ops-store'
import { useReportOperations } from '../../composables/use-report-operations'
import { useUserStore } from '../../stores/user-store'
import { getAuthHeaders } from '../../services/api'
import { subscribeCheckinLiveEvents } from '../../services/checkin-live-sync'

const baseURL = import.meta.env.VITE_API_BASE || '/api'

const store = useReportOpsStore()
const ops = useReportOperations()
const userStore = useUserStore()

function getTodayLocalDate() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

const mode = ref('exceptions')
const businessDate = ref(getTodayLocalDate())
const keyword = ref('')
const rows = ref([])
const loading = ref(false)
const actionLoading = ref(false)
const error = ref('')
const selectedIds = ref([])

const showLinkModal = ref(false)
const linkTarget = ref(null)
const selectedUserId = ref('')
let ledgerLiveSyncTimer = null
let unsubscribeLedgerLiveSync = null

const hasGroups = computed(() => Array.isArray(store.pinnedGroupIds) && store.pinnedGroupIds.length > 0)

const devotionalUsers = computed(() =>
  (Array.isArray(userStore.users) ? userStore.users : [])
    .filter(user => user?.id)
    .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'))
)

const filteredRows = computed(() => {
  const sourceRows = mode.value === 'all'
    ? rows.value
    : rows.value.filter(item => item?.reviewState === 'exception')

  const q = String(keyword.value || '').trim().toLowerCase()
  if (!q) return sourceRows

  return sourceRows.filter(item => {
    const haystack = [
      item?.groupName,
      item?.groupId,
      item?.senderName,
      item?.senderId,
      item?.userName,
      item?.rawText,
      item?.normalizedText,
      item?.summary,
    ]
      .map(value => String(value || '').toLowerCase())
      .join(' ')
    return haystack.includes(q)
  })
})

const stats = computed(() => {
  const items = filteredRows.value
  return {
    total: items.length,
    exception: items.filter(item => item?.reviewState === 'exception').length,
    success: items.filter(item => item?.type === 'auto_success').length,
  }
})

const passableIds = computed(() =>
  filteredRows.value
    .filter(item => item?.type === 'auto_success')
    .map(item => item.id)
)

const selectedPassableIds = computed(() =>
  passableIds.value.filter(id => selectedIds.value.includes(id))
)

const allPassableChecked = computed(() =>
  passableIds.value.length > 0 && selectedPassableIds.value.length === passableIds.value.length
)

function typeLabel(type) {
  const map = {
    no_keyword: '未识别',
    unlinked_sender: '未关联',
    missing_checkin: '缺打卡',
    needs_review_locked: '待复核',
    state_mismatch: '状态异常',
    candidate_pending: '候选待审',
    auto_success: '自动成功',
  }
  return map[type] || type || '未知'
}

function typeClass(type) {
  return {
    'type--nokeyword': type === 'no_keyword',
    'type--unlinked': type === 'unlinked_sender',
    'type--missing': type === 'missing_checkin',
    'type--locked': type === 'needs_review_locked',
    'type--mismatch': type === 'state_mismatch',
    'type--success': type === 'auto_success',
  }
}

function actionHint(item) {
  const map = {
    add_normalization: '加归一/关键词',
    link_sender: '关联成员',
    auto_fix: '自动补录',
    unlock_and_apply: '通过并解锁',
    pass: '可直接通过',
  }
  return map[item?.suggestedAction] || ''
}

function isPassable(item) {
  return item?.type === 'auto_success'
}

function toggleOne(id, checked) {
  const normalizedId = String(id || '').trim()
  if (!normalizedId) return

  const set = new Set(selectedIds.value)
  if (checked) set.add(normalizedId)
  else set.delete(normalizedId)
  selectedIds.value = Array.from(set)
}

function toggleAllPassable(event) {
  const checked = Boolean(event?.target?.checked)
  if (checked) {
    selectedIds.value = Array.from(new Set([...selectedIds.value, ...passableIds.value]))
  } else {
    const removeSet = new Set(passableIds.value)
    selectedIds.value = selectedIds.value.filter(id => !removeSet.has(id))
  }
}

function buildPassRows(items = []) {
  return (Array.isArray(items) ? items : [])
    .map(item => {
      const id = String(item?.id || '').trim()
      if (!id) return null
      return {
        id,
        userId: item?.userId ?? null,
        recordId: item?.recordId ?? null,
        groupId: item?.groupId ?? null,
        parsedDate: item?.parsedDate || item?.date || null,
        date: item?.date || item?.parsedDate || null,
        messageId: item?.messageId ?? null,
        rawText: item?.rawText || item?.summary || '',
        days: item?.days ?? 1,
        locked: Boolean(item?.locked),
      }
    })
    .filter(Boolean)
}

async function refreshUsers() {
  await userStore.fetchUsers()
}

function clearLedgerLiveSyncTimer() {
  if (!ledgerLiveSyncTimer) return
  clearTimeout(ledgerLiveSyncTimer)
  ledgerLiveSyncTimer = null
}

function scheduleLedgerLiveRefresh(delay = 200) {
  clearLedgerLiveSyncTimer()
  ledgerLiveSyncTimer = setTimeout(() => {
    ledgerLiveSyncTimer = null
    void loadLedger().catch(error => {
      console.error('实时同步台账失败:', error)
    })
  }, delay)
}

function ensureLedgerLiveSync() {
  if (unsubscribeLedgerLiveSync) return
  unsubscribeLedgerLiveSync = subscribeCheckinLiveEvents((event = {}) => {
    if (event?.type === 'stream_error') return
    scheduleLedgerLiveRefresh(event?.type === 'connected' ? 0 : 200)
  })
}

function teardownLedgerLiveSync() {
  clearLedgerLiveSyncTimer()
  if (!unsubscribeLedgerLiveSync) return
  unsubscribeLedgerLiveSync()
  unsubscribeLedgerLiveSync = null
}

async function requestOverview(targetMode = mode.value) {
  if (!hasGroups.value) return { groups: [], pendingQueue: [], ledger: [], businessDate: businessDate.value }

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
    return
  }

  loading.value = true
  error.value = ''
  try {
    const data = await requestOverview(mode.value)
    rows.value = mode.value === 'all'
      ? (Array.isArray(data.ledger) ? data.ledger : [])
      : (Array.isArray(data.pendingQueue) ? data.pendingQueue : [])
    selectedIds.value = selectedIds.value.filter(id => rows.value.some(row => row.id === id))
  } catch (e) {
    error.value = e.message || '加载台账失败'
  } finally {
    loading.value = false
  }
}

function switchMode(nextMode) {
  if (mode.value === nextMode) return
  mode.value = nextMode
  selectedIds.value = []
  void loadLedger()
}

async function reload() {
  await loadLedger()
}

async function exportJson() {
  try {
    const data = await requestOverview(mode.value)
    const exportRows = mode.value === 'all'
      ? (Array.isArray(data.ledger) ? data.ledger : [])
      : (Array.isArray(data.pendingQueue) ? data.pendingQueue : [])

    const payload = {
      exportedAtIso: new Date().toISOString(),
      businessDate: data.businessDate || businessDate.value,
      mode: mode.value,
      groupIds: [...store.pinnedGroupIds],
      total: exportRows.length,
      rows: exportRows,
    }

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `ledger-${payload.businessDate}-${payload.mode}.json`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  } catch (e) {
    alert(`导出台账失败: ${e.message || '未知错误'}`)
  }
}

async function passIds(ids, items = []) {
  const normalizedIds = (Array.isArray(ids) ? ids : [])
    .map(id => String(id || '').trim())
    .filter(Boolean)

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
    alert(`批量通过失败: ${error.value}`)
  } finally {
    actionLoading.value = false
  }
}

async function passOne(item) {
  await passIds([item?.id], [item])
}

async function passSelected() {
  const selectedItems = rows.value.filter(item => selectedPassableIds.value.includes(item.id))
  await passIds(selectedPassableIds.value, selectedItems)
}

async function repairState(item) {
  await passIds([item?.id], [item])
}

async function unlockAndApply(item) {
  actionLoading.value = true
  error.value = ''
  try {
    await ops.toggleRecordLock(item.groupId, {
      id: item.recordId,
      whatsappId: item.senderId,
      date: item.parsedDate || item.date,
      locked: true,
    })
    await refreshUsers()
    await loadLedger()
  } catch (e) {
    error.value = e.message || '通过并解锁失败'
    alert(`通过并解锁失败: ${error.value}`)
  } finally {
    actionLoading.value = false
  }
}

async function autoFix(item) {
  actionLoading.value = true
  error.value = ''
  try {
    await ops.auditGroup(item.groupId, { autoFix: true })
    await refreshUsers()
    await loadLedger()
  } catch (e) {
    error.value = e.message || '自动补录失败'
    alert(`自动补录失败: ${error.value}`)
  } finally {
    actionLoading.value = false
  }
}

async function addKeyword(item) {
  const suggestion = String(item?.rawText || item?.normalizedText || '').trim()
  const keywordValue = window.prompt('请输入要加入的关键词', suggestion)
  if (!keywordValue || !keywordValue.trim()) return

  actionLoading.value = true
  error.value = ''
  try {
    await ops.addNoKeywordAsKeyword({
      ids: [item.id],
      keyword: keywordValue.trim(),
    })
    await loadLedger()
  } catch (e) {
    error.value = e.message || '加入关键词失败'
    alert(`加入关键词失败: ${error.value}`)
  } finally {
    actionLoading.value = false
  }
}

async function addNormalization(item) {
  const defaultFrom = String(item?.rawText || '').trim()
  const defaultTo = String(item?.normalizedText || item?.rawText || '').trim()
  const from = window.prompt('请输入归一规则：原文 from', defaultFrom)
  if (!from || !from.trim()) return
  const to = window.prompt('请输入归一规则：目标 to', defaultTo)
  if (!to || !to.trim()) return

  actionLoading.value = true
  error.value = ''
  try {
    await ops.addNoKeywordAsNormalization({
      ids: [item.id],
      from: from.trim(),
      to: to.trim(),
    })
    await loadLedger()
  } catch (e) {
    error.value = e.message || '加入归一规则失败'
    alert(`加入归一规则失败: ${error.value}`)
  } finally {
    actionLoading.value = false
  }
}

async function dismissItem(item) {
  if (!item?.id) return
  actionLoading.value = true
  error.value = ''
  try {
    await ops.dismissNoKeywordItems([item.id])
    await loadLedger()
  } catch (e) {
    error.value = e.message || '忽略失败'
    alert(`忽略失败: ${error.value}`)
  } finally {
    actionLoading.value = false
  }
}

async function openLinkModal(item) {
  linkTarget.value = item
  selectedUserId.value = ''
  showLinkModal.value = true
  try {
    await userStore.fetchUsers()
  } catch {
    // 用户列表仅用于关联操作，加载失败不阻断台账
  }
}

function closeLinkModal() {
  showLinkModal.value = false
  linkTarget.value = null
  selectedUserId.value = ''
}

async function confirmLink() {
  if (!linkTarget.value?.senderId || !selectedUserId.value) return

  actionLoading.value = true
  error.value = ''
  try {
    await ops.linkUser(selectedUserId.value, linkTarget.value.senderId)
    closeLinkModal()
    await loadLedger()
  } catch (e) {
    error.value = e.message || '关联失败'
    alert(`关联失败: ${error.value}`)
  } finally {
    actionLoading.value = false
  }
}

watch(
  () => businessDate.value,
  async (next, prev) => {
    if (!next || next === prev) return
    selectedIds.value = []
    await loadLedger()
  }
)

watch(
  () => store.pinnedGroupIds.slice(),
  async () => {
    selectedIds.value = []
    await loadLedger()
  }
)

onMounted(async () => {
  ensureLedgerLiveSync()
  try {
    await userStore.fetchUsers()
  } catch {
    // 用户列表仅用于关联操作，加载失败不阻断台账
  }
  await loadLedger()
})

onActivated(async () => {
  await loadLedger()
})

onUnmounted(() => {
  teardownLedgerLiveSync()
})
</script>

<style scoped>
.ledger-mini-panel {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  padding: 1rem;
}

.ledger-header {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  align-items: flex-start;
  margin-bottom: 1rem;
}

.ledger-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
  color: #0f172a;
}

.ledger-subtitle {
  margin: 0.25rem 0 0;
  font-size: 0.8125rem;
  color: #64748b;
}

.ledger-actions {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
}

.btn-mode,
.btn-secondary,
.btn-primary,
.btn-inline {
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: all 0.15s;
}

.btn-mode,
.btn-secondary,
.btn-inline {
  padding: 0.4rem 0.75rem;
  border: 1px solid #e2e8f0;
  background: #fff;
  color: #475569;
}

.btn-mode.active {
  background: #e0f2fe;
  color: #0369a1;
  border-color: #bae6fd;
  font-weight: 600;
}

.btn-primary {
  padding: 0.45rem 0.85rem;
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #fff;
}

.btn-inline.danger {
  color: #dc2626;
  border-color: #fecaca;
}

.btn-mode:hover,
.btn-secondary:hover,
.btn-inline:hover {
  background: #f8fafc;
}

.btn-primary:hover {
  background: #1d4ed8;
}

.btn-primary:disabled,
.btn-secondary:disabled,
.btn-mode:disabled,
.btn-inline:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.ledger-date,
.ledger-search,
.modal-select {
  padding: 0.4rem 0.65rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  background: #fff;
}

.ledger-search {
  min-width: 16rem;
}

.ledger-summary {
  display: flex;
  gap: 1rem;
  flex-wrap: wrap;
  font-size: 0.8125rem;
  color: #475569;
  margin-bottom: 0.75rem;
}

.ledger-error {
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 0.5rem;
  padding: 0.75rem;
  margin-bottom: 0.75rem;
  font-size: 0.8125rem;
}

.ledger-loading,
.ledger-empty {
  padding: 1rem 0.5rem;
  color: #64748b;
  font-size: 0.875rem;
}

.ledger-table-wrap {
  overflow-x: auto;
}

.ledger-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8125rem;
}

.ledger-table th,
.ledger-table td {
  padding: 0.625rem 0.5rem;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: top;
  text-align: left;
}

.ledger-table th {
  color: #64748b;
  font-size: 0.75rem;
  font-weight: 600;
}

.col-check {
  width: 2rem;
}

.type-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.15rem 0.5rem;
  border-radius: 9999px;
  font-size: 0.75rem;
  font-weight: 600;
}

.type--nokeyword {
  background: #ede9fe;
  color: #6d28d9;
}

.type--unlinked {
  background: #fef9c3;
  color: #a16207;
}

.type--missing {
  background: #fee2e2;
  color: #b91c1c;
}

.type--locked {
  background: #ffedd5;
  color: #c2410c;
}

.type--mismatch {
  background: #fef3c7;
  color: #b45309;
}

.type--success {
  background: #dcfce7;
  color: #15803d;
}

.cell-group,
.cell-user,
.cell-date {
  white-space: nowrap;
  color: #475569;
}

.cell-text {
  min-width: 18rem;
  max-width: 32rem;
}

.raw-text {
  color: #334155;
  word-break: break-word;
}

.normalized-text {
  margin-top: 0.25rem;
  color: #64748b;
  word-break: break-word;
}

.meta-text {
  margin-top: 0.25rem;
  color: #94a3b8;
  font-size: 0.75rem;
}

.cell-actions {
  min-width: 12rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.action-hint {
  color: #94a3b8;
  font-size: 0.75rem;
}

.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  background: rgba(15, 23, 42, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
}

.modal-content {
  width: min(28rem, 92vw);
  background: #fff;
  border-radius: 0.75rem;
  padding: 1rem;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
}

.modal-title {
  margin: 0 0 1rem;
  font-size: 1rem;
  font-weight: 700;
  color: #0f172a;
}

.modal-row {
  margin-bottom: 0.875rem;
}

.modal-row label {
  display: block;
  margin-bottom: 0.375rem;
  font-size: 0.75rem;
  color: #64748b;
}

.modal-value {
  font-size: 0.875rem;
  color: #334155;
  word-break: break-word;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}

@media (max-width: 960px) {
  .ledger-header {
    flex-direction: column;
  }

  .ledger-actions {
    justify-content: flex-start;
  }

  .ledger-search {
    min-width: 12rem;
  }
}
</style>
