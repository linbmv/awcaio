<template>
  <section class="contacts-panel" aria-label="联系人管理面板">
    <header class="contacts-panel__header">
      <div>
        <h3>联系人管理</h3>
        <p>维护联系人通讯录并与 WhatsApp 同步。</p>
      </div>
      <button
        type="button"
        class="sync-btn"
        :disabled="syncing"
        @click="syncContacts"
      >
        {{ syncing ? '同步中...' : '从 WhatsApp 同步' }}
      </button>
    </header>

    <div class="contacts-panel__toolbar">
      <input
        v-model.trim="search"
        type="text"
        class="search-input"
        placeholder="按姓名/手机号/JID 搜索"
        @input="debouncedLoadContacts"
      />
      <button type="button" class="refresh-btn" @click="loadContacts">刷新</button>
    </div>

    <p v-if="errorMessage" class="feedback feedback--error">{{ errorMessage }}</p>
    <p v-else-if="successMessage" class="feedback feedback--success">{{ successMessage }}</p>

    <div class="contacts-panel__table-wrap">
      <table class="contacts-table">
        <thead>
          <tr>
            <th>名称</th>
            <th>手机号</th>
            <th>WhatsApp JID</th>
            <th>来源</th>
            <th>更新时间</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading">
            <td colspan="5" class="empty-cell">加载中...</td>
          </tr>
          <tr v-else-if="!contacts.length">
            <td colspan="5" class="empty-cell">暂无联系人数据</td>
          </tr>
          <tr v-for="contact in contacts" :key="contact.id">
            <td>
              <div class="name-cell">
                <span class="primary-name">{{ contact.displayName || contact.pushName || '-' }}</span>
                <span v-if="contact.pushName && contact.pushName !== contact.displayName" class="secondary-name">{{ contact.pushName }}</span>
              </div>
            </td>
            <td>{{ formatPhones(contact.phones) }}</td>
            <td>{{ formatJids(contact.whatsappJids) }}</td>
            <td>{{ contact.source || '-' }}</td>
            <td>{{ formatTime(contact.updatedAt || contact.createdAt) }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="contacts-panel__footer">
      <span>共 {{ total }} 条</span>
      <div class="pager">
        <button type="button" :disabled="page <= 1 || loading" @click="prevPage">上一页</button>
        <span>{{ page }} / {{ totalPages }}</span>
        <button type="button" :disabled="page >= totalPages || loading" @click="nextPage">下一页</button>
      </div>
    </footer>
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { getAuthHeaders } from '../services/api'

const baseURL = import.meta.env.VITE_API_BASE || '/api'

const contacts = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const search = ref('')
const loading = ref(false)
const syncing = ref(false)
const errorMessage = ref('')
const successMessage = ref('')
let searchTimer = null

const totalPages = computed(() => {
  const pages = Math.ceil((total.value || 0) / pageSize.value)
  return pages > 0 ? pages : 1
})

function clearFeedback() {
  errorMessage.value = ''
  successMessage.value = ''
}

function setError(message) {
  errorMessage.value = message || '操作失败'
  successMessage.value = ''
}

function setSuccess(message) {
  successMessage.value = message || '操作成功'
  errorMessage.value = ''
}

function formatTime(value) {
  if (!value) return '-'
  try {
    return new Date(value).toLocaleString('zh-CN')
  } catch {
    return '-'
  }
}

function formatPhones(phones) {
  if (!Array.isArray(phones) || phones.length === 0) return '-'
  return phones.map(item => item?.number).filter(Boolean).join(', ') || '-'
}

function formatJids(jids) {
  if (!Array.isArray(jids) || jids.length === 0) return '-'
  return jids.map(item => item?.jid).filter(Boolean).join(', ') || '-'
}

async function loadContacts() {
  loading.value = true
  clearFeedback()
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      pageSize: String(pageSize.value)
    })
    if (search.value) {
      params.set('q', search.value)
    }

    const res = await fetch(`${baseURL}/contacts?${params.toString()}`, {
      headers: getAuthHeaders()
    })

    if (!res.ok) {
      let detail = ''
      try {
        const payload = await res.json()
        detail = payload?.error || payload?.message || ''
      } catch {
        detail = ''
      }
      throw new Error(detail || `加载联系人失败(${res.status})`)
    }

    const payload = await res.json()
    contacts.value = Array.isArray(payload.contacts) ? payload.contacts : []
    total.value = Number(payload.total || 0)

    if (page.value > totalPages.value) {
      page.value = totalPages.value
      await loadContacts()
    }
  } catch (error) {
    contacts.value = []
    total.value = 0
    setError(error.message || '加载联系人失败')
  } finally {
    loading.value = false
  }
}

function debouncedLoadContacts() {
  page.value = 1
  if (searchTimer) {
    clearTimeout(searchTimer)
  }
  searchTimer = setTimeout(() => {
    loadContacts()
  }, 300)
}

async function syncContacts() {
  syncing.value = true
  clearFeedback()
  try {
    const res = await fetch(`${baseURL}/contacts/sync`, {
      method: 'POST',
      headers: getAuthHeaders()
    })

    if (!res.ok) {
      let detail = ''
      try {
        const payload = await res.json()
        detail = payload?.error || payload?.message || ''
      } catch {
        detail = ''
      }
      throw new Error(detail || `同步失败(${res.status})`)
    }

    const payload = await res.json()
    const message = `同步完成：新增 ${payload.created || 0}，更新 ${payload.updated || 0}，跳过 ${payload.skipped || 0}`
    setSuccess(message)
    page.value = 1
    await loadContacts()
  } catch (error) {
    setError(error.message || '同步失败')
  } finally {
    syncing.value = false
  }
}

async function prevPage() {
  if (page.value <= 1) return
  page.value -= 1
  await loadContacts()
}

async function nextPage() {
  if (page.value >= totalPages.value) return
  page.value += 1
  await loadContacts()
}

onMounted(async () => {
  await loadContacts()
})
</script>

<style scoped>
.contacts-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.contacts-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.contacts-panel__header h3 {
  margin: 0;
  font-size: 1.2rem;
  color: #0f172a;
}

.contacts-panel__header p {
  margin: 0.25rem 0 0;
  color: #64748b;
  font-size: 0.9rem;
}

.sync-btn,
.refresh-btn,
.pager button {
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #1e293b;
  padding: 0.45rem 0.85rem;
  border-radius: 0.5rem;
  cursor: pointer;
}

.sync-btn:disabled,
.refresh-btn:disabled,
.pager button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.contacts-panel__toolbar {
  display: flex;
  gap: 0.75rem;
}

.search-input {
  flex: 1;
  min-width: 240px;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
}

.feedback {
  margin: 0;
  font-size: 0.9rem;
}

.feedback--error {
  color: #dc2626;
}

.feedback--success {
  color: #16a34a;
}

.contacts-panel__table-wrap {
  overflow: auto;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
}

.contacts-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 800px;
}

.contacts-table th,
.contacts-table td {
  text-align: left;
  padding: 0.65rem 0.75rem;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: top;
}

.contacts-table thead {
  background: #f8fafc;
}

.name-cell {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.primary-name {
  font-weight: 600;
  color: #0f172a;
}

.secondary-name {
  color: #64748b;
  font-size: 0.85rem;
}

.empty-cell {
  text-align: center;
  color: #64748b;
  padding: 1rem;
}

.contacts-panel__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #475569;
  font-size: 0.9rem;
}

.pager {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

@media (max-width: 768px) {
  .contacts-panel__header,
  .contacts-panel__toolbar,
  .contacts-panel__footer {
    flex-direction: column;
    align-items: stretch;
  }

  .pager {
    justify-content: center;
  }
}
</style>
