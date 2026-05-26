<template>
  <Teleport to="body">
    <div v-if="modelValue" class="modal-overlay" @click.self="$emit('update:modelValue', false)">
      <div class="modal-content mapping-modal" @click.stop>
        <template v-if="selectedUser">
          <h3 class="modal-header">关联读经用户：{{ selectedUser.name }}</h3>
          <p class="hint-text">
            {{ formatUserIdentity(selectedUser) || '当前尚未绑定 WhatsApp 身份' }}
          </p>

          <div class="search-section">
            <input v-model="contactSearch" placeholder="搜索 WhatsApp 联系人..." class="search-input" />
          </div>

          <div class="contact-list">
            <div v-for="contact in filteredContacts" :key="contact.jid" class="contact-item">
              <div class="contact-main">
                <span class="name">{{ resolveContactName(contact) }}</span>
                <span class="number">{{ contact.jid }}</span>
              </div>
              <button @click="handleLink(selectedUser.id, contact.jid)" class="btn-link">关联</button>
            </div>
            <div v-if="!filteredContacts.length && !contactsLoading" class="empty-hint">
              {{ contactSearch ? '无匹配联系人' : '暂无联系人' }}
            </div>
            <div v-if="contactsLoading" class="empty-hint">加载中...</div>
          </div>
        </template>

        <template v-else-if="pendingWhatsappId">
          <h3 class="modal-header">关联消息发送者</h3>

          <div class="sender-card">
            <div class="sender-name">{{ pendingSender?.senderName || '未命名发送者' }}</div>
            <div class="sender-meta">
              <span>JID：{{ pendingWhatsappId }}</span>
              <span v-if="pendingSender?.groupName">群组：{{ pendingSender.groupName }}</span>
              <span v-if="pendingSender?.timestamp">时间：{{ formatTime(pendingSender.timestamp) }}</span>
            </div>
            <div v-if="pendingSender?.message" class="sender-message">{{ pendingSender.message }}</div>
          </div>

          <div v-if="currentLinkedUser" class="resolved-card">
            <div class="resolved-title">当前已关联读经用户</div>
            <div class="resolved-name">{{ currentLinkedUser.name || currentLinkedUser.id }}</div>
            <div class="resolved-meta">
              <span>用户ID：{{ currentLinkedUser.id }}</span>
              <span>统计群组：{{ currentLinkedUser.primaryGroupId || '未指定' }}</span>
            </div>
          </div>

          <p class="hint-text">{{ currentLinkedUser ? '如需改绑，可选择其他用户重新关联。' : '该发送者尚未关联，可直接选择用户完成关联。' }}</p>
          <div class="user-list">
            <div
              v-for="user in reassignableUsers"
              :key="user.id"
              class="user-item"
              :class="{ 'user-item--current': currentLinkedUser?.id === user.id }"
            >
              <div class="user-main">
                <span class="user-name">{{ user.name }}</span>
                <div class="user-meta">
                  <span>用户ID：{{ user.id }}</span>
                  <span v-if="formatUserIdentity(user)">已绑定：{{ formatUserIdentity(user) }}</span>
                  <span v-else>未绑定 WhatsApp</span>
                </div>
              </div>
              <span v-if="currentLinkedUser?.id === user.id" class="badge-current">当前</span>
              <button v-else @click="handleLink(user.id, pendingWhatsappId)" class="btn-link">
                {{ formatUserIdentity(user) ? '改绑' : '关联' }}
              </button>
            </div>
            <div v-if="!reassignableUsers.length" class="empty-hint">暂无可关联的用户</div>
          </div>
        </template>

        <div class="modal-actions">
          <button @click="handleClose" class="btn-secondary">关闭</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { useFeedback } from '../../composables/use-feedback'

const feedback = useFeedback()

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  selectedUser: { type: Object, default: null },
  pendingWhatsappId: { type: String, default: '' },
  pendingSender: { type: Object, default: null },
  users: { type: Array, default: () => [] },
  contacts: { type: Array, default: () => [] },
  contactsLoading: { type: Boolean, default: false }
})

const emit = defineEmits(['update:modelValue', 'link', 'unlink', 'load-contacts'])

const contactSearch = ref('')

const filteredContacts = computed(() => {
  if (!contactSearch.value) return props.contacts
  const term = contactSearch.value.toLowerCase()
  return props.contacts.filter(c =>
    resolveContactName(c).toLowerCase().includes(term) ||
    String(c.jid || '').toLowerCase().includes(term) ||
    String(c.waid || '').toLowerCase().includes(term)
  )
})

const unassociatedUsers = computed(() =>
  props.users.filter(u => !formatUserIdentity(u))
)

const reassignableUsers = computed(() =>
  [...props.users].sort((a, b) => {
    // 当前已关联的排最前
    const aIsCurrent = currentLinkedUser.value?.id === a.id
    const bIsCurrent = currentLinkedUser.value?.id === b.id
    if (aIsCurrent !== bIsCurrent) return aIsCurrent ? -1 : 1
    // 未绑定的优先
    const aHasJid = Boolean(formatUserIdentity(a))
    const bHasJid = Boolean(formatUserIdentity(b))
    if (aHasJid !== bHasJid) return aHasJid ? 1 : -1
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
  })
)

const currentLinkedUser = computed(() => resolveLinkedUser(props.pendingWhatsappId))

watch(() => props.modelValue, (open) => {
  if (open) {
    contactSearch.value = ''
    if (props.selectedUser) {
      emit('load-contacts')
    }
  }
})

function normalizeJid(value) {
  return String(value || '').trim().toLowerCase()
}

function normalizePhone(value) {
  const source = normalizeJid(value)
  const localPart = source.includes('@') ? source.split('@')[0] : source
  return localPart.replace(/\D/g, '')
}

function formatUserIdentity(user = {}) {
  const identities = [
    user.whatsapp_contact_id,
    user.whatsapp_lid,
    user.whatsapp_phone,
  ].map(value => String(value || '').trim()).filter(Boolean)
  return [...new Set(identities)].join(' / ')
}

function resolveLinkedUser(whatsappId) {
  const jidKey = normalizeJid(whatsappId)
  if (!jidKey) return null

  const matchedByJid = props.users.find(user =>
    normalizeJid(user?.whatsapp_contact_id) === jidKey ||
    normalizeJid(user?.whatsapp_lid) === jidKey
  )
  if (matchedByJid) return matchedByJid

  const phoneKey = normalizePhone(whatsappId)
  if (!phoneKey) return null

  return props.users.find(user =>
    [
      user?.whatsapp_phone,
      user?.whatsapp_contact_id,
      user?.whatsapp_lid,
    ].some(value => normalizePhone(value) === phoneKey)
  ) || null
}

function resolveContactName(contact) {
  return contact?.notify || contact?.pushName || contact?.pushname || contact?.name || contact?.waid || contact?.jid || '未命名联系人'
}

function formatTime(value) {
  if (!value) return '-'
  const date = typeof value === 'number' ? new Date(value) : new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return date.toLocaleString('zh-CN')
}

function handleLink(userId, whatsappId) {
  const valid = /^[0-9]{6,20}@s\.whatsapp\.net$/.test(whatsappId) ||
    /^[0-9]{6,20}@c\.us$/.test(whatsappId) ||
    /^[0-9-]{6,30}@g\.us$/.test(whatsappId) ||
    /^[0-9:]{6,40}@lid$/.test(whatsappId)

  if (!valid) {
    feedback.error('无效的 WhatsApp JID 格式')
    return
  }

  emit('link', { userId, whatsappId })
}

function handleClose() {
  emit('update:modelValue', false)
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  justify-content: center;
  align-items: center;
}

.modal-content {
  background: white;
  border-radius: 0.75rem;
  padding: 1.5rem;
  max-width: 560px;
  width: 90%;
  max-height: 80vh;
  overflow-y: auto;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
}

.modal-header {
  margin: 0 0 0.75rem;
  font-size: 1.125rem;
  font-weight: 600;
  color: #1e293b;
}

.hint-text {
  font-size: 0.8125rem;
  color: #64748b;
  margin: 0 0 0.75rem;
}

.search-section {
  margin-bottom: 0.75rem;
}

.search-input {
  width: 100%;
  padding: 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  font-size: 0.875rem;
  box-sizing: border-box;
}

.sender-card,
.resolved-card {
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  padding: 0.75rem;
  background: #f8fafc;
  margin-bottom: 0.75rem;
}

.sender-name,
.resolved-name {
  font-size: 0.9375rem;
  font-weight: 600;
  color: #0f172a;
}

.sender-meta,
.resolved-meta,
.user-meta {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  margin-top: 0.35rem;
  font-size: 0.75rem;
  color: #64748b;
}

.sender-message {
  margin-top: 0.5rem;
  font-size: 0.8125rem;
  color: #334155;
  white-space: pre-wrap;
  word-break: break-word;
}

.resolved-title {
  font-size: 0.75rem;
  color: #64748b;
  margin-bottom: 0.25rem;
}

.contact-list,
.user-list {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  max-height: 20rem;
  overflow-y: auto;
}

.contact-item,
.user-item {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.625rem;
  border: 1px solid #f1f5f9;
  border-radius: 0.375rem;
  font-size: 0.8125rem;
}

.contact-item:hover,
.user-item:hover {
  background: #f8fafc;
}

.user-item--current {
  background: #f0fdf4;
  border-color: #bbf7d0;
}

.badge-current {
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  background: #dcfce7;
  color: #166534;
  font-size: 0.6875rem;
  font-weight: 600;
  flex-shrink: 0;
}

.contact-main,
.user-main {
  flex: 1;
  min-width: 0;
}

.name,
.user-name {
  display: block;
  font-weight: 500;
  color: #334155;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.number {
  display: block;
  margin-top: 0.25rem;
  color: #94a3b8;
  font-size: 0.75rem;
  word-break: break-all;
}

.btn-link {
  padding: 0.25rem 0.625rem;
  border: 1px solid #bfdbfe;
  border-radius: 0.375rem;
  background: #eff6ff;
  color: #2563eb;
  font-size: 0.75rem;
  cursor: pointer;
  flex-shrink: 0;
}

.btn-link:hover {
  background: #dbeafe;
}

.empty-hint {
  color: #94a3b8;
  font-size: 0.8125rem;
  text-align: center;
  padding: 1rem;
}

.modal-actions {
  display: flex;
  gap: 0.5rem;
  justify-content: flex-end;
  margin-top: 1rem;
  padding-top: 0.75rem;
  border-top: 1px solid #f1f5f9;
}

.btn-secondary {
  padding: 0.5rem 1rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  background: #f1f5f9;
  color: #475569;
  cursor: pointer;
  font-size: 0.875rem;
}

.btn-secondary:hover {
  background: #e2e8f0;
}
</style>
