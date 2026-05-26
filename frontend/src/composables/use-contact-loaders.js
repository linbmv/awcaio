import * as contactsApi from '../services/contacts-api'

export function useContactLoaders(options) {
  let searchTimer = null

  async function refreshUserMappings({ reloadContacts = false } = {}) {
    const tasks = [
      loadLinkableUsers(),
      loadBindingAudit(),
      options.userStore.fetchUsers()
    ]
    if (reloadContacts) tasks.unshift(loadContacts())
    await Promise.all(tasks)
  }

  async function loadBindingAudit() {
    try {
      options.bindingAudit.value = await contactsApi.getBindingAudit()
    } catch {
      options.bindingAudit.value = null
    }
  }

  async function loadContacts() {
    options.loading.value = true
    try {
      const payload = await contactsApi.listContacts(buildContactParams(options))
      options.contacts.value = Array.isArray(payload.contacts) ? payload.contacts : []
      options.total.value = Number(payload.total || 0)
      clearMissingSelectedContact(options)
      await reloadWhenPageOutOfRange(options, loadContacts)
    } catch (error) {
      resetContactList(options)
      options.setError(error.message || '加载联系人失败')
    } finally {
      options.loading.value = false
    }
  }

  async function loadLinkableUsers() {
    try {
      const payload = await contactsApi.getLinkableUsers()
      options.linkableUsers.value = Array.isArray(payload.users) ? payload.users : []
      options.monitoredGroups.value = Array.isArray(payload.monitoredGroups) ? payload.monitoredGroups : []
      options.whatsappGroups.value = Array.isArray(payload.whatsappGroups)
        ? payload.whatsappGroups
        : options.monitoredGroups.value
    } catch {
      options.linkableUsers.value = []
      options.monitoredGroups.value = []
      options.whatsappGroups.value = []
    }
  }

  function debouncedLoadContacts() {
    options.page.value = 1
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => loadContacts(), 300)
  }

  async function prevPage() {
    if (options.page.value <= 1) return
    options.page.value -= 1
    await loadContacts()
  }

  async function nextPage() {
    if (options.page.value >= options.totalPages.value) return
    options.page.value += 1
    await loadContacts()
  }

  async function jumpToPage(targetPage) {
    const next = Number(targetPage)
    if (!Number.isInteger(next) || next < 1) return
    const clamped = Math.min(next, options.totalPages.value || 1)
    if (clamped === options.page.value) return
    options.page.value = clamped
    await loadContacts()
  }

  return { refreshUserMappings, loadBindingAudit, loadContacts, loadLinkableUsers, debouncedLoadContacts, prevPage, nextPage, jumpToPage }
}

function buildContactParams(options) {
  const params = new URLSearchParams({
    page: String(options.page.value),
    pageSize: String(options.pageSize.value)
  })
  if (options.search.value) params.set('q', options.search.value)
  if (options.filterGroupId.value) params.set('groupId', options.filterGroupId.value)
  if (options.filterReadingUser.value) params.set('linked', 'reading-user')
  return Object.fromEntries(params.entries())
}

function clearMissingSelectedContact(options) {
  const selectedId = options.selectedContactId.value
  if (selectedId && !options.contacts.value.some(contact => contact.id === selectedId)) {
    options.selectedContactId.value = null
  }
}

async function reloadWhenPageOutOfRange(options, loadContacts) {
  if (options.page.value <= options.totalPages.value) return
  options.page.value = options.totalPages.value
  await loadContacts()
}

function resetContactList(options) {
  options.contacts.value = []
  options.selectedContactId.value = null
  options.total.value = 0
}
