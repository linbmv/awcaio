<template>
  <Teleport to="body">
    <div v-if="modelValue" class="modal-overlay" @click.self="$emit('update:modelValue', false)">
      <div class="modal-content mapping-modal" @click.stop>
        <!-- 从用户找联系人 -->
        <template v-if="selectedUser">
          <h3 class="modal-header">关联读经用户: {{ selectedUser.name }}</h3>
          <div class="search-section">
            <input v-model="contactSearch" placeholder="搜索WhatsApp联系人..." class="search-input" />
          </div>
          <div class="contact-list">
            <div v-for="contact in filteredContacts" :key="contact.jid" class="contact-item">
              <span class="name">{{ contact.notify || contact.pushname || contact.name || contact.waid }}</span>
              <span class="number">{{ contact.jid }}</span>
              <button @click="handleLink(selectedUser.id, contact.jid)" class="btn-link">关联</button>
            </div>
            <div v-if="!filteredContacts.length && !contactsLoading" class="empty-hint">
              {{ contactSearch ? '无匹配联系人' : '暂无联系人' }}
            </div>
            <div v-if="contactsLoading" class="empty-hint">加载中...</div>
          </div>
        </template>

        <!-- 从消息发送者找用户 -->
        <template v-else-if="pendingWhatsappId">
          <h3 class="modal-header">选择要关联的用户</h3>
          <p class="hint-text">WhatsApp ID: {{ pendingWhatsappId }}</p>
          <div class="user-list">
            <div
              v-for="user in unassociatedUsers"
              :key="user.id"
              class="user-item"
            >
              <span class="user-name">{{ user.name }}</span>
              <button @click="handleLink(user.id, pendingWhatsappId)" class="btn-link">关联</button>
            </div>
            <div v-if="!unassociatedUsers.length" class="empty-hint">所有用户都已关联</div>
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

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  selectedUser: { type: Object, default: null },
  pendingWhatsappId: { type: String, default: '' },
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
    c.notify?.toLowerCase().includes(term) ||
    c.pushname?.toLowerCase().includes(term) ||
    c.name?.toLowerCase().includes(term) ||
    c.waid?.toLowerCase().includes(term) ||
    c.jid?.toLowerCase().includes(term)
  )
})

const unassociatedUsers = computed(() =>
  props.users.filter(u => !u.whatsapp_contact_id)
)

watch(() => props.modelValue, (open) => {
  if (open) {
    contactSearch.value = ''
    if (props.selectedUser) {
      emit('load-contacts')
    }
  }
})

function handleLink(userId, whatsappId) {
  // JID 校验
  const valid = /^[0-9]{6,20}@s\.whatsapp\.net$/.test(whatsappId) ||
                /^[0-9]{6,20}@c\.us$/.test(whatsappId) ||
                /^[0-9-]{6,30}@g\.us$/.test(whatsappId) ||
                /^[0-9:]{6,40}@lid$/.test(whatsappId)
  if (!valid) {
    alert('无效的 WhatsApp JID 格式')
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
  max-width: 520px;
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
  gap: 0.5rem;
  padding: 0.5rem;
  border: 1px solid #f1f5f9;
  border-radius: 0.375rem;
  font-size: 0.8125rem;
}

.contact-item:hover,
.user-item:hover {
  background: #f8fafc;
}

.name,
.user-name {
  flex: 1;
  font-weight: 500;
  color: #334155;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.number {
  color: #94a3b8;
  font-size: 0.75rem;
  flex-shrink: 0;
  max-width: 12rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.btn-link:hover { background: #dbeafe; }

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

.btn-secondary:hover { background: #e2e8f0; }
</style>
