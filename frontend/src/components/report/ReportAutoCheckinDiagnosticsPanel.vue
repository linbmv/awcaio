<template>
  <section class="diagnostics-panel">
    <div class="panel-header">
      <div>
        <h3>自动统计诊断</h3>
        <p>发现状态不正常时使用；正常审核无误时不需要打开。</p>
      </div>
      <div class="panel-actions">
        <button class="btn-secondary diagnostics-toggle" type="button" @click="toggleOpen">
          {{ isOpen ? '收起排错' : '打开排错' }}
        </button>
      </div>
    </div>

    <p class="usage-text">
      用途：查原因、看证据、导出数据。它不发送统计，也不修改用户状态。
    </p>

    <div v-if="isOpen" class="diagnostics-body">
      <div class="panel-actions">
        <button class="btn-secondary query-diagnostics" type="button" :disabled="loading" @click="loadDiagnostics">
          {{ loading ? '查询中...' : '查询原因' }}
        </button>
        <button class="btn-secondary load-logs" type="button" :disabled="logsLoading" @click="loadLogs">
          {{ logsLoading ? '加载中...' : '最近日志' }}
        </button>
        <button class="btn-primary download-json" type="button" :disabled="downloadLoading" @click="downloadBundle">
          {{ downloadLoading ? '导出中...' : '导出诊断 JSON' }}
        </button>
      </div>

      <div class="filters">
        <label>
          日期
          <input v-model="date" type="date">
        </label>
        <label>
          用户/手机号/JID
          <input v-model.trim="query" type="text" placeholder="如：杨起圣 / 257651497795700">
        </label>
        <label>
          群组
          <select v-model="groupId">
            <option value="">全部监控群</option>
            <option
              v-for="group in normalizedGroups"
              :key="group.id"
              :value="group.id"
            >
              {{ group.name }}
            </option>
          </select>
        </label>
      </div>

      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="diagnostics" class="reason-text">{{ reasonHint }}</p>

      <section
        v-if="lockedRecordRows.length"
        class="locked-record-panel"
      >
        <div class="locked-panel-header">
          <div>
            <h4>需要人工裁定的锁定记录</h4>
            <p>仅显示缺少 WhatsApp 身份的记录；身份完整的读经用户应在用户卡片区改名。</p>
          </div>
          <strong>{{ lockedRecordRows.length }}</strong>
        </div>
        <ul class="locked-record-list">
          <li v-for="row in lockedRecordRows" :key="row.key" class="locked-record-item">
            <div class="locked-record-main">
              <strong>{{ row.userName }}</strong>
              <span>{{ row.date }}</span>
              <span>{{ row.content }}</span>
            </div>
            <div class="locked-record-meta">
              <span>{{ row.reasonLabel }}</span>
              <span>{{ row.source }}</span>
              <span>{{ row.whatsappId }}</span>
              <span>{{ row.messageId }}</span>
            </div>
          </li>
        </ul>
      </section>

      <div v-if="diagnostics" class="summary-grid">
        <article class="summary-card">
          <span class="summary-label">正式记录</span>
          <strong>{{ diagnostics.dayHealth?.totalRecords || 0 }}</strong>
        </article>
        <article class="summary-card">
          <span class="summary-label">自动记录</span>
          <strong>{{ diagnostics.dayHealth?.autoRecords || 0 }}</strong>
        </article>
        <article class="summary-card">
          <span class="summary-label">锁定记录</span>
          <strong>{{ diagnostics.dayHealth?.lockedRecords || 0 }}</strong>
        </article>
        <article class="summary-card danger">
          <span class="summary-label">状态不一致</span>
          <strong>{{ mismatchCount }}</strong>
        </article>
        <article class="summary-card danger">
          <span class="summary-label">一致性问题</span>
          <strong>{{ consistencyIssueCount }}</strong>
        </article>
      </div>

      <div v-if="diagnostics" class="detail-grid">
        <section class="detail-card">
          <h4>命中用户</h4>
          <p v-if="matchedUserNames.length === 0" class="empty-text">当前查询未限定用户，已返回当天全局诊断。</p>
          <p v-else>{{ matchedUserNames.join('、') }}</p>
        </section>

        <section class="detail-card">
          <h4>状态不一致线索</h4>
          <p v-if="mismatchCount === 0" class="ok-text">当前没有“有记录但仍未读”的状态错位。</p>
          <ul v-else class="compact-list">
            <li v-for="user in diagnostics.dayHealth.recordStateMismatches" :key="user.id">
              {{ user.name }} / unreadDays={{ user.unreadDays }} / frozen={{ user.frozen }}
            </li>
          </ul>
        </section>

        <section class="detail-card wide-card">
          <h4>一致性问题明细</h4>
          <p v-if="consistencyIssueCount === 0" class="ok-text">当前没有发现三份状态不同步。</p>
          <ul v-else class="compact-list issue-list">
            <li v-for="issue in consistencyIssueRows" :key="issue.key">
              <strong>{{ issue.userName }}</strong>
              <span>{{ issue.typeLabel }}</span>
              <span>当前：{{ issue.currentLabel }}</span>
              <span>应有：{{ issue.expectedLabel }}</span>
              <span>打卡：{{ issue.recordLabel }}</span>
              <span>管理员后续裁定：{{ issue.hasAdminDecision ? '有' : '无' }}</span>
            </li>
          </ul>
        </section>

        <section class="detail-card">
          <h4>用户记录</h4>
          <ul v-if="recordRows.length" class="compact-list mono-list">
            <li v-for="row in recordRows" :key="row.key">
              {{ row.date }} | {{ row.userName }} | {{ row.content }} | {{ row.source }} | locked={{ row.locked }}
            </li>
          </ul>
          <p v-else class="empty-text">当天没有匹配到相关打卡记录。</p>
        </section>

        <section class="detail-card">
          <h4>诊断日志</h4>
          <ul v-if="logRows.length" class="compact-list mono-list">
            <li v-for="row in logRows" :key="row.key">
              {{ row.createdAt }} | {{ row.phase }} | {{ row.reason || row.result || 'n/a' }} | {{ row.userName || row.senderName || 'system' }}
            </li>
          </ul>
          <p v-else class="empty-text">最近 3 天暂无匹配日志。</p>
        </section>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import apiService from '../../services/api'

const props = defineProps({
  groups: {
    type: Array,
    default: () => []
  }
})

const date = ref(new Date().toISOString().slice(0, 10))
const query = ref('')
const groupId = ref('')
const diagnostics = ref(null)
const logs = ref([])
const isOpen = ref(false)
const loading = ref(false)
const logsLoading = ref(false)
const downloadLoading = ref(false)
const error = ref('')

const normalizedGroups = computed(() => (Array.isArray(props.groups) ? props.groups : [])
  .map(group => ({
    id: String(group?.id || '').trim(),
    name: String(group?.name || group?.subject || group?.id || '').trim()
  }))
  .filter(group => group.id))

const mismatchCount = computed(() => diagnostics.value?.dayHealth?.recordStateMismatches?.length || 0)
const consistencyIssues = computed(() => diagnostics.value?.dayHealth?.consistencyIssues || [])
const consistencyIssueCount = computed(() => consistencyIssues.value.length)

const matchedUserNames = computed(() => (diagnostics.value?.matchedUsers || [])
  .map(user => String(user?.name || '').trim())
  .filter(Boolean))

const recordRows = computed(() => (diagnostics.value?.userRecords || [])
  .slice(0, 30)
  .map(record => buildRecordRow(record)))

const lockedRecordRows = computed(() => (diagnostics.value?.userRecords || [])
  .filter(record => Boolean(record?.locked))
  .filter(record => !hasUsableWhatsappIdentity(record))
  .map(record => buildRecordRow(record)))

const logRows = computed(() => (logs.value || []).slice(0, 40).map(item => ({
  key: item.id,
  createdAt: String(item.createdAt || '').replace('T', ' ').slice(0, 19),
  phase: item.phase || '-',
  reason: item.reason || '',
  result: item.result || '',
  userName: item.userName || '',
  senderName: item.senderName || ''
})))

function formatStateLabel(state = {}) {
  if (state?.frozen) return `冻结/未读${state.unreadDays || 0}天`
  if (state?.isRead) return '已读'
  return `未读${state?.unreadDays || 0}天`
}

function formatIssueType(type = '') {
  const labels = {
    record_saved_but_user_card_not_green: '记录已入账，但用户卡片未转绿',
    record_saved_but_status_file_not_read: '记录已入账，但 reading-status 未同步',
    record_saved_but_apply_event_missing: '记录已入账，但缺少状态应用事件',
    reading_status_record_missing: 'reading-status 已读，但缺少对应记录',
    apply_event_record_missing: '状态应用事件存在，但缺少对应记录',
    user_card_state_unexplained: '用户卡片状态无法由记录/重置/后续事件解释',
    admin_final_after_record: '管理员后续裁定覆盖',
    record_saved_but_user_card_state_mismatch: '记录已入账，但用户卡片状态不匹配',
  }
  return labels[type] || type || '未知问题'
}

function formatLockedReason(source = '') {
  const normalized = String(source || '')
  if (normalized.includes('pending-activation')) return '待补身份'
  if (normalized.includes('review')) return '待人工复核'
  return '已锁定'
}

function hasUsableWhatsappIdentity(record = {}) {
  return Boolean(normalizeWhatsappIdentity(record.whatsappId))
}

function normalizeWhatsappIdentity(value = '') {
  const text = String(value || '').trim()
  if (!text) return ''
  if (/@(?:lid|s\.whatsapp\.net|c\.us)$/i.test(text)) return text
  const digits = text.replace(/\D/g, '')
  return digits ? text : ''
}

function buildRecordRow(record = {}) {
  return {
    key: `${record.id || record.messageId || 'no-message'}-${record.userId || record.userName}-${record.date}`,
    date: record.date || '-',
    userName: record.userName || record.whatsappId || '-',
    whatsappId: record.whatsappId || '-',
    messageId: record.messageId || '-',
    content: record.content || '-',
    source: record.source || '-',
    locked: Boolean(record.locked),
    reasonLabel: formatLockedReason(record.source),
  }
}

const consistencyIssueRows = computed(() => consistencyIssues.value.map(issue => ({
  key: `${issue.userId}-${issue.record?.messageId || issue.record?.id || issue.type}`,
  userName: issue.userName || '-',
  typeLabel: formatIssueType(issue.type),
  currentLabel: formatStateLabel(issue.currentState),
  expectedLabel: formatStateLabel(issue.expectedState),
  recordLabel: `${issue.record?.createdAt || issue.record?.date || '-'} / ${issue.record?.content || '-'}`,
  hasAdminDecision: Boolean(issue.administratorDecisionAfterRecord),
})))

const reasonHint = computed(() => {
  if (!diagnostics.value) return ''
  if (consistencyIssueCount.value > 0) {
    return '发现三份状态不同步：请查看“一致性问题明细”，系统修复记录会随 JSON 导出供复核。'
  }
  if (mismatchCount.value > 0) {
    return '发现状态不一致：请核对用户记录和诊断日志；需要进一步判断时导出 JSON。'
  }
  if (recordRows.value.length === 0) {
    return '未看到匹配记录：优先检查是否未命中关键词、归一规则、群组监控或发送者绑定。'
  }
  if (lockedRecordRows.value.length > 0) {
    return '存在缺少 WhatsApp 身份的锁定记录：请核对是否属于真正歧义代报或需要最终裁定。'
  }
  return '当前诊断未发现记录状态错位。'
})

function buildParams() {
  return {
    date: date.value,
    ...(query.value ? { user: query.value, userName: query.value } : {}),
    ...(groupId.value ? { groupId: groupId.value } : {})
  }
}

function toUtcDayStart(day) {
  return `${day}T00:00:00.000Z`
}

function toUtcDayEnd(day) {
  return `${day}T23:59:59.999Z`
}

function shiftDate(day, offset) {
  const parsed = new Date(`${day}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + offset)
  return parsed.toISOString().slice(0, 10)
}

function buildEvidenceWindow() {
  const selectedDate = date.value || new Date().toISOString().slice(0, 10)
  const fromDate = shiftDate(selectedDate, -1)
  return {
    selectedDate,
    fromDate,
    toDate: selectedDate,
    fromTimestamp: toUtcDayStart(fromDate),
    toTimestamp: toUtcDayEnd(selectedDate)
  }
}

function toggleOpen() {
  isOpen.value = !isOpen.value
}

async function loadDiagnostics() {
  loading.value = true
  error.value = ''
  try {
    const response = await apiService.exportAutoCheckinDiagnostics(buildParams())
    diagnostics.value = response?.data?.diagnostics || null
  } catch (err) {
    diagnostics.value = null
    error.value = err?.response?.data?.error || err?.message || '查询诊断失败'
  } finally {
    loading.value = false
  }
}

async function loadLogs() {
  logsLoading.value = true
  error.value = ''
  try {
    const response = await apiService.getAutoCheckinDiagnosticsLogs({
      ...buildParams(),
      limit: 200
    })
    logs.value = Array.isArray(response?.data?.items) ? response.data.items : []
  } catch (err) {
    logs.value = []
    error.value = err?.response?.data?.error || err?.message || '加载诊断日志失败'
  } finally {
    logsLoading.value = false
  }
}

function readResponseArray(response, key) {
  const value = response?.data?.[key]
  return Array.isArray(value) ? value : []
}

function buildQueryContext(evidenceWindow) {
  return {
    filters: buildParams(),
    evidenceWindow,
    selectedGroupId: groupId.value || null,
    selectedUserQuery: query.value || null,
  }
}

function triggerJsonDownload(bundle) {
  const text = JSON.stringify(bundle, null, 2)
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `auto-checkin-evidence-${date.value || 'unknown'}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

function buildEvidenceBundlePayload({ responses, evidenceWindow }) {
  const [diagnosticsRes, logsRes, messagesRes, recordsRes, usersRes, contactsRes, configRes] = responses
  return {
    generatedAt: new Date().toISOString(),
    schema: 'auto-checkin-evidence-bundle/v1',
    context: buildQueryContext(evidenceWindow),
    files: {
      autoCheckinDiagnostics: diagnosticsRes?.data || {},
      autoCheckinAuditLogs: logsRes?.data || {},
      whatsappMessages: { items: readResponseArray(messagesRes, 'messages') },
      checkinRecords: { items: readResponseArray(recordsRes, 'records') },
      localUsers: { items: Array.isArray(usersRes?.data) ? usersRes.data : [] },
      contacts: { items: readResponseArray(contactsRes, 'contacts') },
      autoCheckinConfig: configRes?.data || {},
    },
  }
}

async function fetchEvidenceBundle() {
  const evidenceWindow = buildEvidenceWindow()
  const params = buildParams()
  const scoped = groupId.value ? { chatId: groupId.value } : {}
  const responses = await Promise.all([
    apiService.exportAutoCheckinDiagnostics(params),
    apiService.getAutoCheckinDiagnosticsLogs({ ...params, limit: 1000 }),
    apiService.getAutoCheckinMessages({
      ...scoped,
      fromDate: evidenceWindow.fromTimestamp,
      toDate: evidenceWindow.toTimestamp,
      limit: 2000,
    }),
    apiService.getAutoCheckinRecords({
      ...scoped,
      fromDate: evidenceWindow.fromDate,
      toDate: evidenceWindow.toDate,
    }),
    apiService.getUsers(),
    apiService.getContacts({ page: 1, pageSize: 500 }),
    apiService.getAutoCheckinConfig(),
  ])
  return buildEvidenceBundlePayload({ responses, evidenceWindow })
}

async function downloadBundle() {
  downloadLoading.value = true
  error.value = ''
  try {
    const bundle = await fetchEvidenceBundle()
    diagnostics.value = bundle.files.autoCheckinDiagnostics.diagnostics
    logs.value = bundle.files.autoCheckinAuditLogs.items
    triggerJsonDownload(bundle)
  } catch (err) {
    error.value = err?.response?.data?.error || err?.message || '导出诊断 JSON 失败'
  } finally {
    downloadLoading.value = false
  }
}
</script>

<style scoped>
.diagnostics-panel {
  display: grid;
  gap: 1rem;
  padding: 1rem;
  border: 1px solid #dbe4f0;
  border-radius: 0.75rem;
  background: #f8fbff;
}

.diagnostics-body {
  display: grid;
  gap: 1rem;
}

.panel-header,
.filters,
.summary-grid,
.detail-grid {
  display: grid;
  gap: 0.75rem;
}

.panel-header {
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
}

.panel-header h3,
.detail-card h4 {
  margin: 0;
  color: #1e293b;
}

.panel-header p,
.usage-text,
.empty-text,
.ok-text {
  margin: 0.25rem 0 0;
  color: #475569;
}

.usage-text {
  max-width: 56rem;
}

.panel-actions,
.filters {
  display: flex;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.filters label {
  display: grid;
  gap: 0.35rem;
  min-width: 180px;
  color: #334155;
  font-size: 0.92rem;
}

.filters input,
.filters select,
.btn-secondary,
.btn-primary {
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  padding: 0.55rem 0.75rem;
  background: white;
}

.btn-secondary,
.btn-primary {
  cursor: pointer;
  color: #1e293b;
}

.btn-primary {
  background: #1f6feb;
  border-color: #1f6feb;
  color: white;
}

.reason-text {
  margin: 0;
  padding: 0.75rem;
  border-radius: 0.5rem;
  background: #fff7ed;
  color: #9a3412;
}

.locked-record-panel {
  display: grid;
  gap: 0.75rem;
  padding: 0.9rem;
  border: 1px solid #f0b47a;
  border-radius: 0.65rem;
  background: #fff8ed;
}

.locked-panel-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.75rem;
  align-items: start;
}

.locked-panel-header h4 {
  margin: 0;
  color: #7c2d12;
}

.locked-panel-header p {
  margin: 0.25rem 0 0;
  color: #9a3412;
}

.locked-panel-header strong {
  color: #7c2d12;
  font-size: 1.35rem;
}

.locked-record-list {
  display: grid;
  gap: 0.6rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.locked-record-item {
  display: grid;
  gap: 0.4rem;
  padding: 0.7rem;
  border: 1px solid #fed7aa;
  border-radius: 0.5rem;
  background: white;
}

.locked-record-main,
.locked-record-meta {
  display: flex;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.locked-record-main {
  color: #1e293b;
}

.locked-record-main strong {
  min-width: 6rem;
}

.locked-record-meta {
  color: #9a3412;
  font-family: Consolas, Monaco, monospace;
  font-size: 0.82rem;
}

.summary-grid,
.detail-grid {
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
}

.summary-card,
.detail-card {
  padding: 0.9rem;
  border-radius: 0.65rem;
  background: white;
  border: 1px solid #e2e8f0;
}

.wide-card {
  grid-column: 1 / -1;
}

.summary-card strong {
  display: block;
  margin-top: 0.35rem;
  font-size: 1.35rem;
  color: #0f172a;
}

.summary-label {
  color: #64748b;
  font-size: 0.82rem;
}

.summary-card.danger strong,
.error-text {
  color: #b91c1c;
}

.compact-list {
  margin: 0.5rem 0 0;
  padding-left: 1rem;
  color: #334155;
}

.mono-list {
  font-family: Consolas, Monaco, monospace;
  font-size: 0.82rem;
  word-break: break-word;
}

.issue-list li {
  display: grid;
  gap: 0.25rem;
  margin-bottom: 0.75rem;
}

@media (max-width: 720px) {
  .panel-header {
    grid-template-columns: 1fr;
  }
}
</style>
