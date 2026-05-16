<template>
  <section class="relationship-editor" aria-label="家庭关系">
    <header>
      <h4>家庭关系</h4>
      <p>配偶关系会双向显示；父母/子女关系会自动推导。</p>
    </header>

    <div class="relationship-form">
      <div class="relationship-type-chips">
        <button
          v-for="opt in typeOptions"
          :key="opt.value"
          type="button"
          :class="{ active: form.type === opt.value }"
          @click="form.type = opt.value"
        >{{ opt.label }}</button>
      </div>
      <div class="contact-search">
        <input
          v-model.trim="contactQuery"
          type="search"
          placeholder="搜索联系人..."
          @focus="showContactResults = true"
        />
        <div v-if="showContactResults" class="contact-results">
          <button
            v-for="contact in filteredContacts"
            :key="contact.id"
            type="button"
            :class="{ active: form.relatedContactId === contact.id }"
            @mousedown.prevent="selectContact(contact)"
          >
            <span>{{ contactLabel(contact) }}</span>
            <small v-if="contactPhone(contact)">{{ contactPhone(contact) }}</small>
          </button>
          <p v-if="!filteredContacts.length" class="contact-results__empty">
            {{ searching ? '搜索中…' : '没有找到联系人' }}
          </p>
        </div>
      </div>
      <button type="button" :disabled="saving || !form.relatedContactId" @click="addRelationship">
        {{ saving ? '保存中...' : '添加关系' }}
      </button>
    </div>

    <p v-if="errorMessage" class="relationship-error">{{ errorMessage }}</p>

    <div v-if="relationships.length" class="relationship-list">
      <div v-for="relationship in relationships" :key="relationship.id" class="relationship-item">
        <div>
          <strong>{{ relationship.relatedContactName || relationship.relatedContactId }}</strong>
          <span class="relationship-label">{{ relationship.label }}</span>
          <span v-if="relationship.derived" class="relationship-derived">系统推导</span>
        </div>
        <button
          v-if="!relationship.derived"
          type="button"
          class="delete-relationship"
          :disabled="saving"
          @click="removeRelationship(relationship.relationshipId)"
        >删除</button>
      </div>
    </div>
    <p v-else class="relationship-empty">暂无家庭关系。</p>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import api from '../../services/http-client'

function extractError(error, fallback) {
  const payload = error?.response?.data
  return payload?.error || payload?.message || error?.message || fallback
}

const props = defineProps({
  contactId: { type: String, required: true },
  contacts: { type: Array, default: () => [] },
  relationships: { type: Array, default: () => [] },
  apiBasePath: { type: String, default: '/contacts' },
  searchBasePath: { type: String, default: '/contacts' }
})

const emit = defineEmits(['updated'])

const saving = ref(false)
const searching = ref(false)
const errorMessage = ref('')
const form = reactive({ type: 'spouse', relatedContactId: '' })
const typeOptions = [
  { value: 'spouse', label: '配偶' },
  { value: 'parent', label: '我是对方父母' },
  { value: 'child', label: '我是对方子女' }
]
const contactQuery = ref('')
const remoteContacts = ref([])
const showContactResults = ref(false)
let searchTimer = null
let selectingContact = false

const availableContacts = computed(() => props.contacts
  .filter(contact => contact?.id && contact.id !== props.contactId)
  .sort((a, b) => String(a.displayName || a.pushName || '').localeCompare(String(b.displayName || b.pushName || ''), 'zh-CN')))

const mergedContacts = computed(() => {
  const map = new Map()
  for (const contact of [...availableContacts.value, ...remoteContacts.value]) {
    if (contact?.id && contact.id !== props.contactId) map.set(contact.id, contact)
  }
  return [...map.values()]
})

const filteredContacts = computed(() => {
  const query = normalizeSearch(contactQuery.value)
  return mergedContacts.value
    .filter(contact => !query || searchableText(contact).includes(query))
    .slice(0, 30)
})

function normalizeSearch(value) {
  return String(value || '').trim().toLowerCase()
}

function contactLabel(contact = {}) {
  return contact.displayName || contact.pushName || contact.id || ''
}

function contactPhone(contact = {}) {
  return contact.whatsapp || contact.homePhone || (contact.phones || [])
    .map(phone => phone?.number)
    .filter(Boolean)[0] || ''
}

function searchableText(contact = {}) {
  return normalizeSearch([
    contact.displayName,
    contact.pushName,
    contact.id,
    contact.whatsapp,
    contact.homePhone,
    ...(contact.phones || []).map(phone => phone?.number)
  ].filter(Boolean).join(' '))
}

function relationshipUrl(path = '') {
  return `${props.apiBasePath}/${encodeURIComponent(props.contactId)}${path}`
}

function selectContact(contact) {
  selectingContact = true
  form.relatedContactId = contact.id
  contactQuery.value = contactLabel(contact)
  showContactResults.value = false
  queueMicrotask(() => { selectingContact = false })
}

async function searchContacts() {
  const query = contactQuery.value.trim()
  if (!query) {
    remoteContacts.value = []
    return
  }
  searching.value = true
  try {
    const { data } = await api.get(props.searchBasePath, {
      params: { q: query, page: '1', pageSize: '30' }
    })
    remoteContacts.value = Array.isArray(data?.contacts) ? data.contacts : []
  } catch {
    // 搜索失败保留原值，不打断用户输入
  } finally {
    searching.value = false
  }
}

function scheduleContactSearch() {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => searchContacts(), 250)
}

async function addRelationship() {
  if (!form.relatedContactId) return
  saving.value = true
  errorMessage.value = ''
  try {
    await api.post(relationshipUrl('/relationships'), {
      type: form.type,
      relatedContactId: form.relatedContactId
    })
    form.relatedContactId = ''
    contactQuery.value = ''
    emit('updated')
  } catch (error) {
    errorMessage.value = extractError(error, '新增关系失败')
  } finally {
    saving.value = false
  }
}

async function removeRelationship(relationshipId) {
  if (!relationshipId) return
  saving.value = true
  errorMessage.value = ''
  try {
    await api.delete(relationshipUrl(`/relationships/${encodeURIComponent(relationshipId)}`))
    emit('updated')
  } catch (error) {
    errorMessage.value = error.message || '删除关系失败'
  } finally {
    saving.value = false
  }
}

watch(contactQuery, value => {
  if (selectingContact) return
  const selected = mergedContacts.value.find(contact => contact.id === form.relatedContactId)
  if (selected && value !== contactLabel(selected)) form.relatedContactId = ''
  showContactResults.value = true
  scheduleContactSearch()
})

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<style scoped src="./ContactRelationshipEditor.scoped.css"></style>
