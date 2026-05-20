import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  getDirectoryContact,
  listDirectoryContacts,
  listDirectoryGroups,
  updateDirectoryContact
} from '../services/directory-api'
import { useAuthStore } from '../stores/auth-store'
import { useFeedback } from './use-feedback'

export function useDirectoryPage() {
  const authStore = useAuthStore()
  const feedback = useFeedback()
  const contacts = ref([])
  const groups = ref([])
  const selectedContact = ref(null)
  const access = ref('public')
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(48)
  const search = ref('')
  const groupId = ref('')
  const loading = ref(false)
  const editingContact = ref(false)
  const savingContact = ref(false)
  const errorMessage = ref('')
  const editForm = reactive(createEditForm())
  let searchTimer = null

  const isAuthenticated = computed(() => authStore.isAuthenticated)
  const canEditDirectory = computed(() => access.value === 'editor')
  const hasDirectoryGroups = computed(() => groups.value.length > 0)
  const totalPages = computed(() => Math.max(1, Math.ceil((total.value || 0) / pageSize.value)))

  function applyEditForm(contact = {}) {
    Object.assign(editForm, {
      whatsapp: contact.whatsapp || '',
      homePhone: contact.homePhone || '',
      homeAddress: contact.homeAddress || '',
      englishName: contact.englishName || '',
      birthDate: contact.birthDate || '',
      gender: contact.gender || 'unknown',
      email: contact.email || '',
      faithCategory: contact.faithCategory || 'unknown',
      churchStatus: contact.churchStatus || 'unknown',
      decided: contact.decided ?? null,
      decidedDate: contact.decidedDate || '',
      decidedLocation: contact.decidedLocation || '',
      baptized: contact.baptized ?? null,
      baptizedDate: contact.baptizedDate || '',
      baptizedLocation: contact.baptizedLocation || '',
      attendanceStartDate: contact.attendanceStartDate || '',
      churchMinistry: contact.churchMinistry || '',
      directoryGroupIdsText: Array.isArray(contact.directoryGroupIds) ? contact.directoryGroupIds.join(', ') : ''
    })
  }

  function startEditContact() {
    if (!selectedContact.value) return
    applyEditForm(selectedContact.value)
    editingContact.value = true
  }

  function cancelEditContact() {
    editingContact.value = false
  }

  async function saveDirectoryContact() {
    if (!selectedContact.value || savingContact.value) return
    savingContact.value = true
    errorMessage.value = ''
    try {
      const payload = await updateDirectoryContact(selectedContact.value.id, buildUpdatePayload(editForm))
      selectedContact.value = payload.contact || selectedContact.value
      editingContact.value = false
      await loadGroups()
      await loadContacts()
    } catch (error) {
      errorMessage.value = error.message || '保存失败'
    } finally {
      savingContact.value = false
    }
  }

  async function loadGroups() {
    try {
      const payload = await listDirectoryGroups()
      groups.value = Array.isArray(payload.groups) ? payload.groups : []
      if (groupId.value && !groups.value.some(group => group.id === groupId.value)) groupId.value = ''
    } catch {
      groups.value = []
    }
  }

  async function loadContacts() {
    if (!authStore.isAuthenticated) return
    loading.value = true
    errorMessage.value = ''
    try {
      const payload = await listDirectoryContacts({ page: page.value, pageSize: pageSize.value, q: search.value, groupId: groupId.value })
      contacts.value = Array.isArray(payload.contacts) ? payload.contacts : []
      access.value = payload.access || 'public'
      total.value = Number(payload.total || 0)
      if (selectedContact.value && !contacts.value.some(contact => contact.id === selectedContact.value.id)) {
        selectedContact.value = null
      }
    } catch (error) {
      contacts.value = []
      selectedContact.value = null
      errorMessage.value = error.message || '加载名册失败'
    } finally {
      loading.value = false
    }
  }

  function scheduleLoad() {
    page.value = 1
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => loadContacts(), 250)
  }

  async function handleGroupChange() {
    page.value = 1
    await loadContacts()
  }

  async function refreshSelectedContactDetail() {
    const contact = selectedContact.value
    if (!contact?.id) return
    try {
      const payload = await getDirectoryContact(contact.id)
      selectedContact.value = payload.contact || contact
    } catch {
      // 详情刷新失败不清空当前联系人，避免编辑界面丢失上下文。
    }
  }

  async function selectContact(contact) {
    selectedContact.value = contact
    editingContact.value = false
    await refreshSelectedContactDetail()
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

  async function jumpToPage(target) {
    const next = Number(target)
    if (!Number.isInteger(next) || next < 1) return
    const clamped = Math.min(next, totalPages.value || 1)
    if (clamped === page.value) return
    page.value = clamped
    await loadContacts()
  }

  async function handleLogin(password) {
    try {
      await authStore.login(password)
      await Promise.all([loadGroups(), loadContacts()])
    } catch (error) {
      feedback.error(error?.response?.data?.error || '登录失败')
      throw error
    }
  }

  watch(groupId, () => {
    page.value = 1
  })

  watch(selectedContact, value => {
    if (typeof document === 'undefined') return
    document.body.style.overflow = value && window.matchMedia('(max-width: 800px)').matches ? 'hidden' : ''
  })

  function handleEscape(event) {
    if (event.key === 'Escape' && selectedContact.value) selectedContact.value = null
  }

  onMounted(async () => {
    document.addEventListener('keydown', handleEscape)
    if (await authStore.restoreSession()) await Promise.all([loadGroups(), loadContacts()])
  })

  onBeforeUnmount(() => {
    document.removeEventListener('keydown', handleEscape)
    if (typeof document !== 'undefined') document.body.style.overflow = ''
  })

  return {
    contacts, groups, selectedContact, total, page, search, groupId, loading,
    editingContact, savingContact, errorMessage, editForm, isAuthenticated,
    canEditDirectory, hasDirectoryGroups, totalPages, startEditContact,
    cancelEditContact, saveDirectoryContact, scheduleLoad, handleGroupChange,
    refreshSelectedContactDetail, selectContact, prevPage, nextPage, jumpToPage, handleLogin
  }
}

function createEditForm() {
  return {
    whatsapp: '',
    homePhone: '',
    homeAddress: '',
    englishName: '',
    birthDate: '',
    gender: 'unknown',
    email: '',
    faithCategory: 'unknown',
    churchStatus: 'unknown',
    decided: null,
    decidedDate: '',
    decidedLocation: '',
    baptized: null,
    baptizedDate: '',
    baptizedLocation: '',
    attendanceStartDate: '',
    churchMinistry: '',
    directoryGroupIdsText: ''
  }
}

function buildUpdatePayload(editForm) {
  const isBaptized = editForm.baptized === true
  return {
    whatsapp: editForm.whatsapp,
    homePhone: editForm.homePhone,
    directoryGroupIds: editForm.directoryGroupIdsText,
    profile: {
      homeAddress: editForm.homeAddress,
      englishName: editForm.englishName,
      birthDate: editForm.birthDate,
      gender: editForm.gender,
      email: editForm.email,
      faithCategory: editForm.faithCategory,
      churchStatus: editForm.churchStatus,
      baptized: editForm.baptized ?? null,
      baptizedDate: isBaptized ? (editForm.baptizedDate || '') : '',
      baptizedLocation: isBaptized ? (editForm.baptizedLocation || '') : '',
      // 受浸已包含决志：受浸 = true 时强制 decided = true，决志日期/地点交还为空
      // 用户若想保留决志的单独信息，需先将受浸切回未受浸状态
      decided: isBaptized ? true : (editForm.decided ?? null),
      decidedDate: isBaptized ? '' : (editForm.decided === true ? (editForm.decidedDate || '') : ''),
      decidedLocation: isBaptized ? '' : (editForm.decided === true ? (editForm.decidedLocation || '') : ''),
      attendanceStartDate: editForm.attendanceStartDate,
      churchMinistry: editForm.churchMinistry
    }
  }
}
