<template>
  <section class="diagnostics-panel">
    <div class="panel-header">
      <div>
        <h3>自动统计诊断</h3>
        <p>只看例外。正常消息应自动入账，异常消息在这里定位原因。</p>
      </div>
      <div class="panel-actions">
        <button class="btn-secondary" type="button" :disabled="loading" @click="loadDiagnostics">
          {{ loading ? '查询中...' : '查询诊断' }}
        </button>
        <button class="btn-secondary" type="button" :disabled="logsLoading" @click="loadLogs">
          {{ logsLoading ? '加载中...' : '最近日志' }}
        </button>
        <button class="btn-secondary" type="button" :disabled="!diagnostics" @click="copyBundle">
          {{ copyLabel }}
        </button>
      </div>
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
    </div>

    <div v-if="diagnostics" class="detail-grid">
      <section class="detail-card">
        <h4>命中用户</h4>
        <p v-if="matchedUserNames.length === 0" class="empty-text">当前查询未限定用户，已返回当天全局诊断。</p>
        <p v-else>{{ matchedUserNames.join('、') }}</p>
      </section>

      <section class="detail-card">
        <h4>需要管理介入</h4>
        <p v-if="mismatchCount === 0" class="ok-text">当前没有“有记录但仍未读”的状态错位。</p>
        <ul v-else class="compact-list">
          <li v-for="user in diagnostics.dayHealth.recordStateMismatches" :key="user.id">
            {{ user.name }} / unreadDays={{ user.unreadDays }} / frozen={{ user.frozen }}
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
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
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
const loading = ref(false)
const logsLoading = ref(false)
const error = ref('')
const copyLabel = ref('复制诊断 JSON')

const normalizedGroups = computed(() => (Array.isArray(props.groups) ? props.groups : [])
  .map(group => ({
    id: String(group?.id || '').trim(),
    name: String(group?.name || group?.subject || group?.id || '').trim()
  }))
  .filter(group => group.id))

const mismatchCount = computed(() => diagnostics.value?.dayHealth?.recordStateMismatches?.length || 0)

const matchedUserNames = computed(() => (diagnostics.value?.matchedUsers || [])
  .map(user => String(user?.name || '').trim())
  .filter(Boolean))

const recordRows = computed(() => (diagnostics.value?.userRecords || [])
  .slice(0, 30)
  .map(record => ({
    key: `${record.messageId || 'no-message'}-${record.userId || record.userName}-${record.date}`,
    date: record.date || '-',
    userName: record.userName || '-',
    content: record.content || '-',
    source: record.source || '-',
    locked: Boolean(record.locked)
  })))

const logRows = computed(() => (logs.value || []).slice(0, 40).map(item => ({
  key: item.id,
  createdAt: String(item.createdAt || '').replace('T', ' ').slice(0, 19),
  phase: item.phase || '-',
  reason: item.reason || '',
  result: item.result || '',
  userName: item.userName || '',
  senderName: item.senderName || ''
})))

function buildParams() {
  return {
    date: date.value,
    ...(query.value ? { user: query.value, userName: query.value } : {}),
    ...(groupId.value ? { groupId: groupId.value } : {})
  }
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

async function copyBundle() {
  if (!diagnostics.value) return
  const text = JSON.stringify({
    diagnostics: diagnostics.value,
    logs: logs.value,
  }, null, 2)
  try {
    await navigator.clipboard.writeText(text)
    copyLabel.value = '已复制'
    setTimeout(() => {
      copyLabel.value = '复制诊断 JSON'
    }, 1500)
  } catch (err) {
    error.value = err?.message || '复制失败'
  }
}

onMounted(() => {
  void loadDiagnostics()
  void loadLogs()
})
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
.empty-text,
.ok-text {
  margin: 0.25rem 0 0;
  color: #475569;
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
.btn-secondary {
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  padding: 0.55rem 0.75rem;
  background: white;
}

.btn-secondary {
  cursor: pointer;
  color: #1e293b;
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

@media (max-width: 720px) {
  .panel-header {
    grid-template-columns: 1fr;
  }
}
</style>
