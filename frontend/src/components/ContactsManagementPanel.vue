<template>
  <section class="contacts-panel" aria-label="联系人管理面板">
    <header class="contacts-panel__header">
      <div>
        <h3>联系人管理</h3>
        <p>维护联系人主档、查看联系人与读经用户的对应关系，并同步 WhatsApp。</p>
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
        placeholder="按姓名/手机号搜索"
        @input="debouncedLoadContacts"
      />
      <select v-model="filterGroupId" class="filter-select" @change="debouncedLoadContacts">
        <option value="">全部群组</option>
        <option
          v-for="g in monitoredGroups"
          :key="g.groupId"
          :value="g.groupId"
        >{{ g.groupName }}</option>
      </select>
      <button type="button" class="refresh-btn" @click="loadContacts">刷新</button>
    </div>

    <section class="binding-audit" v-if="bindingAudit">
      <div class="binding-audit__summary">
        <span class="audit-pill audit-pill--ok">完整 {{ bindingAudit.complete }}</span>
        <span class="audit-pill audit-pill--warn">缺失 {{ bindingAudit.incomplete }}</span>
        <button type="button" class="refresh-btn" @click="loadBindingAudit">刷新绑定审计</button>
      </div>
      <div v-if="bindingAudit.incompleteItems?.length" class="binding-audit__list">
        <span
          v-for="item in bindingAudit.incompleteItems.slice(0, 12)"
          :key="item.userId"
          class="binding-audit__item"
          :title="`JID: ${item.whatsappContactId || '未绑定'}\nLID: ${item.whatsappLid || '未绑定'}\n电话: ${item.whatsappPhone || '未绑定'}`"
        >{{ item.name }}（缺：{{ item.missing.join('、') }}）</span>
      </div>
      <p v-else class="binding-audit__empty">所有用户身份字段已完整绑定。</p>
    </section>

    <p v-if="errorMessage" class="feedback feedback--error">{{ errorMessage }}</p>
    <p v-else-if="successMessage" class="feedback feedback--success">{{ successMessage }}</p>

    <div class="contacts-panel__table-wrap">
      <table class="contacts-table">
        <thead>
          <tr>
            <th>姓名</th>
            <th>手机号</th>
            <th>所属群组</th>
            <th>关联用户</th>
            <th>操作</th>
            <th>统计群组</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading">
            <td colspan="6" class="empty-cell">加载中...</td>
          </tr>
          <tr v-else-if="!sortedContacts.length">
            <td colspan="6" class="empty-cell">暂无联系人数据</td>
          </tr>
          <tr v-for="contact in sortedContacts" :key="contact.id">
            <!-- 姓名 -->
            <td>
              <template v-if="editingId === contact.id">
                <input v-model="editForm.displayName" class="inline-input" />
              </template>
              <template v-else>
                <span class="primary-name">{{ bestName(contact) }}</span>
                <span v-if="isNumericName(bestName(contact)) && contact.pushName && !isNumericName(contact.pushName)" class="text-muted sub-name"> ({{ contact.pushName }})</span>
              </template>
            </td>
            <!-- 手机号 -->
            <td>
              <template v-if="editingId === contact.id">
                <input v-model="editForm.phone" class="inline-input" />
              </template>
              <template v-else>
                {{ formatPhones(contact.phones) }}
              </template>
            </td>
            <!-- 所属群组 -->
            <td>
              <div v-if="contact.groups && contact.groups.length" class="group-tags">
                <span v-for="g in contact.groups" :key="g.id" class="group-tag">{{ g.name }}</span>
              </div>
              <span v-else class="text-muted">-</span>
            </td>
            <!-- 关联用户 -->
            <td>
              <template v-if="contact.linkedUserIds && contact.linkedUserIds.length">
                <div class="linked-user-list">
                  <span
                    v-for="linkedUser in resolveLinkedUsers(contact.linkedUserIds)"
                    :key="linkedUser.id"
                    class="linked-badge"
                    :title="`${linkedUser.name} | 群组：${resolveGroupName(linkedUser.primaryGroupId)}`"
                  >{{ linkedUser.name }}</span>
                </div>
              </template>
              <template v-else>
                <select
                  class="link-select"
                  @change="linkUser(contact, $event)"
                >
                  <option value="">关联...</option>
                  <option
                    v-for="u in sortedLinkableUsers(contact)"
                    :key="u.id"
                    :value="u.id"
                    :disabled="!!u.linkedJid"
                  >
                    {{ u.name }}{{ u.linkedContactName ? `（已关联：${u.linkedContactName}）` : '' }}{{ u._matchHint ? ` ★` : '' }}
                  </option>
                </select>
              </template>
            </td>
            <!-- 操作 -->
            <td>
              <template v-if="editingId === contact.id">
                <button type="button" class="btn-small btn-primary" @click="saveEdit(contact)">保存</button>
                <button type="button" class="btn-small" @click="cancelEdit">取消</button>
              </template>
              <template v-else>
                <button type="button" class="btn-small" @click="startEdit(contact)">编辑</button>
                <button type="button" class="btn-small btn-danger" @click="deleteContact(contact)">删除</button>
              </template>
            </td>
            <!-- 统计群组（下拉选择） -->
            <td>
              <select
                class="link-select"
                :value="resolveLinkedUserPrimaryGroupId(contact.linkedUserIds)"
                :disabled="!contact.linkedUserIds || contact.linkedUserIds.length === 0"
                @change="setPrimaryGroup(contact, $event)"
              >
                <option value="">未指定</option>
                <option
                  v-for="g in monitoredGroups"
                  :key="g.groupId"
                  :value="g.groupId"
                >{{ g.groupName }}</option>
              </select>
            </td>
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
import { useUserStore } from '../stores/user-store'

const baseURL = import.meta.env.VITE_API_BASE || '/api'
const userStore = useUserStore()

const contacts = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const search = ref('')
const loading = ref(false)
const syncing = ref(false)
const errorMessage = ref('')
const successMessage = ref('')
const filterGroupId = ref('')
let searchTimer = null

// 内联编辑状态
const editingId = ref(null)
const editForm = ref({ displayName: '', phone: '' })

// 可关联用户列表
const linkableUsers = ref([])

// 运营群组列表
const monitoredGroups = ref([])
const bindingAudit = ref(null)

const monitoredGroupNameMap = computed(() => new Map(
  monitoredGroups.value
    .filter(group => group?.groupId)
    .map(group => [group.groupId, group.groupName || group.groupId])
))

const totalPages = computed(() => {
  const pages = Math.ceil((total.value || 0) / pageSize.value)
  return pages > 0 ? pages : 1
})

// 按群组名排序联系人（群组筛选在后端完成，避免分页后再过滤导致分散）
const sortedContacts = computed(() =>
  [...contacts.value].sort((a, b) => {
    const aGroup = (a.groups || [])[0]?.name || ''
    const bGroup = (b.groups || [])[0]?.name || ''
    if (aGroup && !bGroup) return -1
    if (!aGroup && bGroup) return 1
    return aGroup.localeCompare(bGroup, 'zh-CN')
  })
)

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

function formatPhones(phones) {
  if (!Array.isArray(phones) || phones.length === 0) return '-'
  return phones.map(item => item?.number).filter(Boolean).join(', ') || '-'
}

function isNumericName(name) {
  return /^\d+$/.test(String(name || ''))
}

function bestName(contact) {
  // 优先使用非数字的 displayName 或 pushName
  if (contact.displayName && !isNumericName(contact.displayName)) return contact.displayName
  if (contact.pushName && !isNumericName(contact.pushName)) return contact.pushName
  return contact.displayName || contact.pushName || '-'
}

function resolveLinkedUsers(linkedIds) {
  if (!Array.isArray(linkedIds) || linkedIds.length === 0) return []
  return linkedIds.map(id => {
    const user = linkableUsers.value.find(item => item.id === id)
    return user || { id, name: id, linkedJid: null, primaryGroupId: null }
  })
}

// 按联系人姓名智能排序可关联用户：过滤已关联用户，同名/部分匹配的排在前面
function sortedLinkableUsers(contact) {
  const contactName = (bestName(contact) || '').trim().toLowerCase()
  // 过滤掉已关联其他联系人的用户（保留未关联的）
  const available = linkableUsers.value.filter(u => !u.linkedJid)
  if (!contactName) return available

  return [...available].sort((a, b) => {
    const aName = (a.name || '').trim().toLowerCase()
    const bName = (b.name || '').trim().toLowerCase()
    const aExact = aName === contactName
    const bExact = bName === contactName
    if (aExact !== bExact) return aExact ? -1 : 1
    const aPartial = aName.includes(contactName) || contactName.includes(aName)
    const bPartial = bName.includes(contactName) || contactName.includes(bName)
    if (aPartial !== bPartial) return aPartial ? -1 : 1
    return 0
  }).map(u => {
    const uName = (u.name || '').trim().toLowerCase()
    const match = uName === contactName || uName.includes(contactName) || contactName.includes(uName)
    return { ...u, _matchHint: match }
  })
}

function resolveGroupName(groupId) {
  if (!groupId) return '未指定'
  return monitoredGroupNameMap.value.get(groupId) || groupId
}

function resolveLinkedUserPrimaryGroupId(linkedIds) {
  if (!Array.isArray(linkedIds) || linkedIds.length === 0) return ''
  const user = linkableUsers.value.find(u => u.id === linkedIds[0])
  return user?.primaryGroupId || ''
}

async function refreshUserMappings({ reloadContacts = false, preserveFeedback = true } = {}) {
  const tasks = [
    loadLinkableUsers(),
    loadBindingAudit(),
    userStore.fetchUsers()
  ]

  if (reloadContacts) {
    tasks.unshift(loadContacts({ preserveFeedback }))
  }

  await Promise.all(tasks)
}

async function loadBindingAudit() {
  try {
    const res = await fetch(`${baseURL}/contacts/binding-audit`, {
      headers: getAuthHeaders()
    })
    if (!res.ok) {
      bindingAudit.value = null
      return
    }
    bindingAudit.value = await res.json()
  } catch {
    bindingAudit.value = null
  }
}

async function setPrimaryGroup(contact, event) {
  const groupId = event.target.value
  const userId = (contact.linkedUserIds || [])[0]
  if (!userId) return
  clearFeedback()
  try {
    const res = await fetch(`${baseURL.replace('/contacts', '')}/users/${userId}`, {
      method: 'PUT',
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ primaryGroupId: groupId || null })
    })
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || '设置群组失败')
    }
    await refreshUserMappings()
    setSuccess('统计群组已更新')
  } catch (error) {
    setError(error.message)
  }
}

async function loadContacts({ preserveFeedback = false } = {}) {
  loading.value = true
  if (!preserveFeedback) {
    clearFeedback()
  }
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      pageSize: String(pageSize.value)
    })
    if (search.value) params.set('q', search.value)
    if (filterGroupId.value) params.set('groupId', filterGroupId.value)

    const res = await fetch(`${baseURL}/contacts?${params.toString()}`, {
      headers: getAuthHeaders()
    })

    if (!res.ok) {
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || `加载联系人失败(${res.status})`)
    }

    const payload = await res.json()
    contacts.value = Array.isArray(payload.contacts) ? payload.contacts : []
    total.value = Number(payload.total || 0)

    if (page.value > totalPages.value) {
      page.value = totalPages.value
      await loadContacts({ preserveFeedback })
    }
  } catch (error) {
    contacts.value = []
    total.value = 0
    setError(error.message || '加载联系人失败')
  } finally {
    loading.value = false
  }
}

async function loadLinkableUsers() {
  try {
    const res = await fetch(`${baseURL}/contacts/linkable-users`, {
      headers: getAuthHeaders()
    })
    if (!res.ok) return
    const payload = await res.json()
    linkableUsers.value = Array.isArray(payload.users) ? payload.users : []
    monitoredGroups.value = Array.isArray(payload.monitoredGroups) ? payload.monitoredGroups : []
  } catch {
    linkableUsers.value = []
    monitoredGroups.value = []
  }
}

function debouncedLoadContacts() {
  page.value = 1
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => loadContacts(), 300)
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
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || `同步失败(${res.status})`)
    }

    const payload = await res.json()
    page.value = 1
    await Promise.all([
      loadContacts({ preserveFeedback: true }),
      loadLinkableUsers()
    ])
    setSuccess(`同步完成：新增 ${payload.created || 0}，更新 ${payload.updated || 0}，跳过 ${payload.skipped || 0}`)
  } catch (error) {
    setError(error.message || '同步失败')
  } finally {
    syncing.value = false
  }
}

// 内联编辑
function startEdit(contact) {
  editingId.value = contact.id
  editForm.value = {
    displayName: contact.displayName || '',
    phone: (contact.phones || [])[0]?.number || ''
  }
}

function cancelEdit() {
  editingId.value = null
  editForm.value = { displayName: '', phone: '' }
}

async function saveEdit(contact) {
  clearFeedback()
  try {
    const body = { displayName: editForm.value.displayName }
    // 更新手机号：保留原 phones 结构，仅修改第一个
    const phones = Array.isArray(contact.phones) ? [...contact.phones] : []
    if (editForm.value.phone) {
      if (phones.length > 0) {
        phones[0] = { ...phones[0], number: editForm.value.phone }
      } else {
        phones.push({ number: editForm.value.phone, label: '手机', isPrimary: true })
      }
    }
    body.phones = phones

    const res = await fetch(`${baseURL}/contacts/${contact.id}`, {
      method: 'PUT',
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })

    if (!res.ok) {
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || '保存失败')
    }

    cancelEdit()
    await refreshUserMappings({ reloadContacts: true, preserveFeedback: true })
    setSuccess('联系人已更新，主页用户卡与群组映射已同步刷新')
  } catch (error) {
    setError(error.message)
  }
}

async function deleteContact(contact) {
  if (!confirm(`确认删除联系人「${contact.displayName || contact.id}」？`)) return
  clearFeedback()
  try {
    const res = await fetch(`${baseURL}/contacts/${contact.id}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    })
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || '删除失败')
    }
    await loadContacts({ preserveFeedback: true })
    setSuccess('联系人已删除')
  } catch (error) {
    setError(error.message)
  }
}

// 关联/取消关联
async function linkUser(contact, event) {
  const userId = event.target.value
  if (!userId) return
  event.target.value = ''
  clearFeedback()
  try {
    const res = await fetch(`${baseURL}/contacts/${contact.id}/link-user`, {
      method: 'POST',
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId })
    })
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || '关联失败')
    }
    await refreshUserMappings({ reloadContacts: true, preserveFeedback: true })
    setSuccess('已关联，主页用户卡与群组映射已同步刷新')
  } catch (error) {
    setError(error.message)
  }
}

async function unlinkUser(contact) {
  const userId = (contact.linkedUserIds || [])[0]
  if (!userId) return
  clearFeedback()
  try {
    const res = await fetch(`${baseURL}/contacts/${contact.id}/link-user`, {
      method: 'DELETE',
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId })
    })
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || '取消关联失败')
    }
    await refreshUserMappings({ reloadContacts: true, preserveFeedback: true })
    setSuccess('已取消关联，主页用户卡与群组映射已同步刷新')
  } catch (error) {
    setError(error.message)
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
  await Promise.all([loadContacts(), loadLinkableUsers(), loadBindingAudit()])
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
  min-width: 180px;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
}

.filter-select {
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
  min-width: 120px;
  font-size: 0.875rem;
  color: #334155;
  background: white;
}

.binding-audit {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.875rem 1rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  background: #f8fafc;
}

.binding-audit__summary {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.audit-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.25rem 0.65rem;
  border-radius: 9999px;
  font-size: 0.8rem;
  font-weight: 600;
}

.audit-pill--ok {
  background: #dcfce7;
  color: #166534;
}

.audit-pill--warn {
  background: #fef3c7;
  color: #92400e;
}

.binding-audit__list {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.binding-audit__item {
  display: inline-flex;
  padding: 0.3rem 0.55rem;
  border-radius: 0.5rem;
  background: #fff7ed;
  color: #9a3412;
  font-size: 0.8rem;
}

.binding-audit__empty {
  margin: 0;
  color: #475569;
  font-size: 0.9rem;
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
  min-width: 700px;
}

.contacts-table th,
.contacts-table td {
  text-align: left;
  padding: 0.65rem 0.75rem;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: middle;
}

.contacts-table thead {
  background: #f8fafc;
}

.primary-name {
  font-weight: 600;
  color: #0f172a;
}

.text-muted {
  color: #94a3b8;
}

.sub-name {
  font-size: 0.8rem;
  font-weight: normal;
}

.group-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

.group-tag {
  display: inline-block;
  background: #e0f2fe;
  color: #0369a1;
  padding: 0.15rem 0.5rem;
  border-radius: 0.3rem;
  font-size: 0.8rem;
  white-space: nowrap;
}

.linked-user-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

.linked-badge {
  display: inline-block;
  background: #dcfce7;
  color: #166534;
  padding: 0.15rem 0.5rem;
  border-radius: 0.3rem;
  font-size: 0.85rem;
  cursor: default;
}

.group-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.group-tag {
  display: inline-block;
  background: #ede9fe;
  color: #5b21b6;
  padding: 0.1rem 0.4rem;
  border-radius: 0.25rem;
  font-size: 0.75rem;
  white-space: nowrap;
}

.link-select {
  border: 1px solid #cbd5e1;
  border-radius: 0.4rem;
  padding: 0.3rem 0.5rem;
  font-size: 0.85rem;
  max-width: 140px;
}

.inline-input {
  border: 1px solid #93c5fd;
  border-radius: 0.4rem;
  padding: 0.3rem 0.5rem;
  width: 100%;
  max-width: 160px;
}

.btn-small {
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #1e293b;
  padding: 0.25rem 0.6rem;
  border-radius: 0.4rem;
  cursor: pointer;
  font-size: 0.8rem;
  margin-right: 0.3rem;
}

.btn-small:hover {
  background: #f1f5f9;
}

.btn-primary {
  background: #2563eb;
  color: #fff;
  border-color: #2563eb;
}

.btn-primary:hover {
  background: #1d4ed8;
}

.btn-danger {
  color: #dc2626;
  border-color: #fca5a5;
}

.btn-danger:hover {
  background: #fef2f2;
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
