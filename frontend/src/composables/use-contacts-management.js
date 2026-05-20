import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useContactActions } from './use-contact-actions'
import { useContactLoaders } from './use-contact-loaders'
import { useFeedback } from './use-feedback'
import { useUserStore } from '../stores/user-store'
import { useAuthStore } from '../stores/auth-store'
import { listEditSnapshots, restoreEditSnapshot } from '../services/contacts-api'
import {
  buildCardLinkableUsers,
  buildPrimaryGroupOptions,
  findMergeCandidate,
  normalizeId,
  resolveLinkedUserPrimaryGroupId as getPrimaryGroupId,
  resolveLinkedUsers as getLinkedUsers,
  resolveMergePair
} from '../utils/contact-management-helpers'

export function useContactsManagement() {
  const userStore = useUserStore()
  const authStore = useAuthStore()

  const contacts = ref([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const search = ref('')
  const loading = ref(false)
  const syncing = ref(false)
  const importingUsers = ref(false)
  const importingSpreadsheet = ref(false)
  const exportingSpreadsheet = ref(false)
  const filterGroupId = ref('')
  const relinkingContactId = ref(null)
  const selectedContactId = ref(null)
  const savingDirectoryContactId = ref(null)
  const spreadsheetInput = ref(null)
  const editingId = ref(null)
  const editForm = ref({ displayName: '', phone: '' })

  const linkableUsers = ref([])
  const monitoredGroups = ref([])
  const whatsappGroups = ref([])
  const bindingAudit = ref(null)

  const isAuditExpanded = ref(false)
  const syncMenuOpen = ref(false)
  const openMenuId = ref(null)
  const feedback = useFeedback()
  const setError = (message) => feedback.error(message || '操作失败')
  const setSuccess = (message) => feedback.success(message || '操作成功')

  const monitoredGroupNameMap = computed(() => new Map(
    [...whatsappGroups.value, ...monitoredGroups.value]
      .filter(group => group?.groupId)
      .map(group => [group.groupId, group.groupName || group.groupId])
  ))

  const totalPages = computed(() => {
    const pages = Math.ceil((total.value || 0) / pageSize.value)
    return pages > 0 ? pages : 1
  })

  const selectedContact = computed(() => contacts.value.find(contact => contact.id === selectedContactId.value) || null)

  const incompleteUserMap = computed(() => {
    const map = new Map()
    for (const item of bindingAudit.value?.incompleteItems || []) {
      map.set(normalizeId(item.userId), item)
    }
    return map
  })

  const sortedContacts = computed(() =>
    [...contacts.value].sort((a, b) => {
      const aGroup = (a.groups || [])[0]?.name || ''
      const bGroup = (b.groups || [])[0]?.name || ''
      if (aGroup && !bGroup) return -1
      if (!aGroup && bGroup) return 1
      return aGroup.localeCompare(bGroup, 'zh-CN')
    })
  )

  function cardLinkedUsers(contact) {
    return getLinkedUsers(contact.linkedUserIds, linkableUsers.value)
      .map(user => ({ ...user, groupName: resolveGroupName(user.primaryGroupId) }))
  }

  function cardLinkableUsers(contact) {
    return buildCardLinkableUsers(contact, linkableUsers.value)
  }

  function resolveGroupName(groupId) {
    if (!groupId) return '未指定'
    return monitoredGroupNameMap.value.get(groupId) || groupId
  }

  function primaryGroupOptions(contact) {
    return buildPrimaryGroupOptions(contact, {
      selectedGroupId: resolveLinkedUserPrimaryGroupId(contact.linkedUserIds),
      whatsappGroups: whatsappGroups.value,
      monitoredGroups: monitoredGroups.value,
      resolveGroupName
    })
  }

  function resolveLinkedUserPrimaryGroupId(linkedIds) {
    return getPrimaryGroupId(linkedIds, linkableUsers.value)
  }

  function hasAuditIssue(contact) {
    if (!contact.linkedUserIds?.length) return false
    return contact.linkedUserIds.some(id => incompleteUserMap.value.has(normalizeId(id)))
  }

  function auditIssueText(contact) {
    const lines = []
    for (const id of contact.linkedUserIds || []) {
      const item = incompleteUserMap.value.get(normalizeId(id))
      if (item) lines.push(`${item.name}：缺 ${item.missing.join('、')}`)
    }
    return lines.join('\n') || '绑定字段不完整'
  }

  function toggleRelink(contact) {
    relinkingContactId.value = relinkingContactId.value === contact.id ? null : contact.id
  }

  function toggleCardMenu(contactId) {
    openMenuId.value = openMenuId.value === contactId ? null : contactId
  }

  function handleCardMenuAction(action, contact) {
    openMenuId.value = null
    if (action === 'detail') openDetail(contact)
    else if (action === 'edit') startEdit(contact)
    else if (action === 'merge') mergeDuplicateContact(contact)
    else if (action === 'delete') deleteContact(contact)
  }

  function openDetail(contact) {
    selectedContactId.value = contact?.id || null
  }

  function handleDocumentClick() {
    openMenuId.value = null
    syncMenuOpen.value = false
  }

  function handleEscape(event) {
    if (event.key !== 'Escape') return
    if (selectedContactId.value) {
      selectedContactId.value = null
    } else if (openMenuId.value || syncMenuOpen.value) {
      openMenuId.value = null
      syncMenuOpen.value = false
    }
  }

  function mergeCandidate(contact) {
    return findMergeCandidate(contact, contacts.value)
  }

  function mergePair(contact) {
    return resolveMergePair(contact, contacts.value)
  }

  const {
    refreshUserMappings,
    loadBindingAudit,
    loadContacts,
    loadLinkableUsers,
    debouncedLoadContacts,
    prevPage,
    nextPage,
    jumpToPage
  } = useContactLoaders({
    contacts,
    total,
    page,
    pageSize,
    search,
    filterGroupId,
    loading,
    totalPages,
    monitoredGroups,
    whatsappGroups,
    linkableUsers,
    bindingAudit,
    selectedContactId,
    userStore,
    setError
  })

  const {
    setPrimaryGroup,
    runSync,
    runImportUsers,
    openSpreadsheetPicker,
    importSpreadsheet,
    exportSpreadsheet,
    startEdit,
    mergeDuplicateContact,
    cancelEdit,
    saveEdit,
    saveDirectorySettings,
    deleteContact,
    linkUser,
    unlinkUser
  } = useContactActions({
    syncing,
    importingUsers,
    importingSpreadsheet,
    exportingSpreadsheet,
    syncMenuOpen,
    spreadsheetInput,
    page,
    editForm,
    editingId,
    savingDirectoryContactId,
    relinkingContactId,
    setSuccess,
    setError,
    loadContacts,
    loadLinkableUsers,
    refreshUserMappings,
    mergePair
  })

  function setSearch(value) {
    search.value = value
  }

  function setFilterGroupId(value) {
    filterGroupId.value = value
  }

  function setEditForm(value) {
    editForm.value = value
  }

  function toggleAuditExpanded() {
    isAuditExpanded.value = !isAuditExpanded.value
  }

  function toggleSyncMenu() {
    syncMenuOpen.value = !syncMenuOpen.value
  }

  function closeSelectedContact() {
    selectedContactId.value = null
  }

  const canManageSnapshots = computed(() => ['admin', 'assistant'].includes(authStore.role))
  const showSnapshotsModal = ref(false)
  const snapshotsLoading = ref(false)
  const snapshotsItems = ref([])
  const snapshotsTotal = ref(0)
  const snapshotsPage = ref(1)
  const snapshotsPageSize = ref(100)
  const snapshotsSearch = ref('')
  const snapshotRestoringFile = ref(null)
  let snapshotSearchTimer = null

  const snapshotsTotalPages = computed(() => {
    const pages = Math.ceil((snapshotsTotal.value || 0) / snapshotsPageSize.value)
    return pages > 0 ? pages : 1
  })

  async function loadSnapshots() {
    if (!canManageSnapshots.value) return
    snapshotsLoading.value = true
    try {
      const payload = await listEditSnapshots({
        page: snapshotsPage.value,
        pageSize: snapshotsPageSize.value,
        search: snapshotsSearch.value
      })
      snapshotsItems.value = Array.isArray(payload.items) ? payload.items : []
      snapshotsTotal.value = Number(payload.total || 0)
    } catch (error) {
      snapshotsItems.value = []
      snapshotsTotal.value = 0
      setError(error.message || '加载编辑快照失败')
    } finally {
      snapshotsLoading.value = false
    }
  }

  async function openSnapshotsModal() {
    if (!canManageSnapshots.value) return
    showSnapshotsModal.value = true
    snapshotsPage.value = 1
    snapshotsSearch.value = ''
    await loadSnapshots()
  }

  function closeSnapshotsModal() {
    showSnapshotsModal.value = false
  }

  function setSnapshotsSearch(value) {
    snapshotsSearch.value = value
    snapshotsPage.value = 1
    if (snapshotSearchTimer) clearTimeout(snapshotSearchTimer)
    snapshotSearchTimer = setTimeout(() => loadSnapshots(), 300)
  }

  async function snapshotsPrevPage() {
    if (snapshotsPage.value <= 1) return
    snapshotsPage.value -= 1
    await loadSnapshots()
  }

  async function snapshotsNextPage() {
    if (snapshotsPage.value >= snapshotsTotalPages.value) return
    snapshotsPage.value += 1
    await loadSnapshots()
  }

  async function restoreSnapshot(item) {
    if (!canManageSnapshots.value || !item?.fileName) return
    snapshotRestoringFile.value = item.fileName
    try {
      await restoreEditSnapshot(item.fileName)
      setSuccess(`已回溯到 ${item.fileName}`)
      await loadContacts()
      await loadSnapshots()
    } catch (error) {
      setError(error.message || '回溯失败')
    } finally {
      snapshotRestoringFile.value = null
    }
  }

  onMounted(async () => {
    document.addEventListener('click', handleDocumentClick)
    document.addEventListener('keydown', handleEscape)
    await Promise.all([loadContacts(), loadLinkableUsers(), loadBindingAudit()])
  })

  onBeforeUnmount(() => {
    document.removeEventListener('click', handleDocumentClick)
    document.removeEventListener('keydown', handleEscape)
  })




  return {
    contacts, total, page, search, loading, filterGroupId, monitoredGroups, bindingAudit,
    syncing, importingUsers, importingSpreadsheet, exportingSpreadsheet, relinkingContactId,
    savingDirectoryContactId, spreadsheetInput, editingId, editForm, isAuditExpanded,
    syncMenuOpen, openMenuId, totalPages, selectedContact, sortedContacts,
    cardLinkedUsers, cardLinkableUsers, primaryGroupOptions,
    resolveLinkedUserPrimaryGroupId, hasAuditIssue, auditIssueText, toggleRelink,
    toggleCardMenu, handleCardMenuAction, refreshUserMappings, loadBindingAudit,
    setPrimaryGroup, loadContacts, debouncedLoadContacts, runSync, runImportUsers,
    openSpreadsheetPicker, importSpreadsheet, exportSpreadsheet, mergeCandidate, cancelEdit,
    saveEdit, saveDirectorySettings, unlinkUser, linkUser, prevPage, nextPage, jumpToPage, setSearch,
    setFilterGroupId, setEditForm, toggleAuditExpanded, toggleSyncMenu, closeSelectedContact,
    canManageSnapshots, showSnapshotsModal, snapshotsLoading, snapshotsItems, snapshotsTotal,
    snapshotsPage, snapshotsPageSize, snapshotsSearch, snapshotsTotalPages, snapshotRestoringFile,
    openSnapshotsModal, closeSnapshotsModal, setSnapshotsSearch, snapshotsPrevPage,
    snapshotsNextPage, restoreSnapshot, loadSnapshots
  }
}
