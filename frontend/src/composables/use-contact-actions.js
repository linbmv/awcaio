import * as contactsApi from '../services/contacts-api'
import { bestName } from '../utils/contact-display'
import { normalizeId } from '../utils/contact-management-helpers'
import { useFeedback } from './use-feedback'

export function useContactActions(options) {
  const feedback = useFeedback()
  async function setPrimaryGroup(contact, groupId) {
    const userId = normalizeId((contact.linkedUserIds || [])[0])
    if (!userId) return
    try {
      await contactsApi.updateUserPrimaryGroup(userId, groupId)
      options.setSuccess('统计群组已更新')
      await options.refreshUserMappings()
    } catch (error) {
      options.setError(error.message)
    }
  }

  async function runSync({ mode, groupIds } = {}) {
    options.syncMenuOpen.value = false
    options.syncing.value = true
    try {
      const payload = await contactsApi.syncContacts({ mode, groupIds })
      options.page.value = 1
      await Promise.all([options.loadContacts(), options.loadLinkableUsers()])
      const filtered = Number(payload?.groupFiltered || 0)
      const created = payload?.created || 0
      const updated = payload?.updated || 0
      let summary
      if (mode === 'groups-only' && Array.isArray(groupIds) && groupIds.length) {
        const names = Array.isArray(payload?.selectedGroups)
          ? payload.selectedGroups.map(g => g.groupName || g.groupId)
          : []
        const groupLabel = names.length <= 2
          ? names.join('、')
          : `${names.slice(0, 2).join('、')} 等 ${names.length} 个群`
        summary = `已按所选群组同步（${groupLabel || groupIds.length + ' 个群'}）：新增 ${created}，更新 ${updated}，跳过 ${filtered}`
      } else if (mode === 'groups-only') {
        summary = `已仅从群组同步：新增 ${created}，更新 ${updated}，跳过手机通讯录 ${filtered}`
      } else {
        summary = '已从 WhatsApp 同步联系人'
      }
      options.setSuccess(summary)
      if (options.groupPickerOpen) options.groupPickerOpen.value = false
    } catch (error) {
      options.setError(error.message || '同步失败')
    } finally {
      options.syncing.value = false
    }
  }

  function openGroupPicker() {
    options.syncMenuOpen.value = false
    if (options.groupPickerOpen) options.groupPickerOpen.value = true
  }

  function cancelGroupPicker() {
    if (options.groupPickerOpen) options.groupPickerOpen.value = false
  }

  async function confirmGroupPickerSync(groupIds) {
    if (!Array.isArray(groupIds) || !groupIds.length) return
    await runSync({ mode: 'groups-only', groupIds })
  }

  async function runImportUsers() {
    options.syncMenuOpen.value = false
    options.importingUsers.value = true
    try {
      const payload = await contactsApi.importUsersAsContacts()
      options.setSuccess(`联系人初始化完成：新增 ${payload.created || 0}，更新 ${payload.updated || 0}，跳过 ${payload.skipped || 0}`)
      options.page.value = 1
      await options.refreshUserMappings({ reloadContacts: true })
    } catch (error) {
      options.setError(error.message || '初始化联系人失败')
    } finally {
      options.importingUsers.value = false
    }
  }

  function openSpreadsheetPicker() {
    options.syncMenuOpen.value = false
    options.spreadsheetInput.value?.click()
  }

  async function importSpreadsheet(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!(await feedback.confirm(`确认导入「${file.name}」到联系人管理？系统会按手机号/姓名合并，不会修改读经状态。`, { confirmText: '导入' }))) return

    options.importingSpreadsheet.value = true
    try {
      const payload = await contactsApi.importContactsSpreadsheet(file)
      options.setSuccess(`Excel 导入完成：新增 ${payload.created || 0}，更新 ${payload.updated || 0}`)
      options.page.value = 1
      await options.refreshUserMappings({ reloadContacts: true })
    } catch (error) {
      options.setError(error.message || '导入失败')
    } finally {
      options.importingSpreadsheet.value = false
    }
  }

  async function exportSpreadsheet() {
    options.syncMenuOpen.value = false
    options.exportingSpreadsheet.value = true
    try {
      const blob = await contactsApi.exportContactsSpreadsheet()
      downloadSpreadsheet(blob)
      options.setSuccess('Excel 已导出')
    } catch (error) {
      options.setError(error.message || '导出失败')
    } finally {
      options.exportingSpreadsheet.value = false
    }
  }

  function startEdit(contact) {
    options.editingId.value = contact.id
    options.editForm.value = {
      displayName: contact.displayName || '',
      phone: (contact.phones || [])[0]?.number || ''
    }
  }

  async function mergeDuplicateContact(contact) {
    const pair = options.mergePair(contact)
    if (!pair) return
    if (!(await feedback.confirm(`确认合并「${bestName(pair.source)}」到「${bestName(pair.target)}」？源联系人会被删除，资料会补齐到目标联系人。`, { variant: 'danger', confirmText: '合并' }))) return
    try {
      await contactsApi.mergeContacts(pair.target.id, pair.source.id)
      options.setSuccess('联系人已合并')
      await options.refreshUserMappings({ reloadContacts: true })
    } catch (error) {
      options.setError(error.message || '合并失败')
    }
  }

  function cancelEdit() {
    options.editingId.value = null
    options.editForm.value = { displayName: '', phone: '' }
  }

  return {
    setPrimaryGroup,
    runSync,
    openGroupPicker,
    cancelGroupPicker,
    confirmGroupPickerSync,
    runImportUsers,
    openSpreadsheetPicker,
    importSpreadsheet,
    exportSpreadsheet,
    startEdit,
    mergeDuplicateContact,
    cancelEdit,
    saveEdit: contact => saveEdit(contact, options, cancelEdit),
    saveDirectorySettings: (contact, settings) => saveDirectorySettings(contact, settings, options),
    deleteContact: contact => deleteContact(contact, options, feedback),
    linkUser: (contact, userId) => linkUser(contact, userId, options),
    unlinkUser: contact => unlinkUser(contact, options, feedback)
  }
}

function downloadSpreadsheet(blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `contacts-${new Date().toISOString().slice(0, 10)}.xlsx`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

async function saveEdit(contact, options, cancelEdit) {
  try {
    await contactsApi.updateContact(contact.id, buildEditPayload(contact, options.editForm.value))
    cancelEdit()
    options.setSuccess('联系人已更新')
    await options.refreshUserMappings({ reloadContacts: true })
  } catch (error) {
    options.setError(error.message)
  }
}

function buildEditPayload(contact, editForm) {
  const body = { displayName: editForm.displayName }
  const phones = Array.isArray(contact.phones) ? [...contact.phones] : []
  if (editForm.phone && phones.length > 0) {
    phones[0] = { ...phones[0], number: editForm.phone }
  } else if (editForm.phone) {
    phones.push({ number: editForm.phone, label: '手机', isPrimary: true })
  }
  body.phones = phones
  return body
}

async function saveDirectorySettings(contact, settings, options) {
  options.savingDirectoryContactId.value = contact.id
  try {
    await contactsApi.updateContact(contact.id, settings, '保存目录设置失败')
    options.setSuccess('目录设置已保存')
    await options.loadContacts()
  } catch (error) {
    options.setError(error.message)
  } finally {
    options.savingDirectoryContactId.value = null
  }
}

async function deleteContact(contact, options, feedback) {
  if (!(await feedback.confirm(`确认删除联系人「${bestName(contact)}」？`, { variant: 'danger', confirmText: '删除' }))) return
  try {
    await contactsApi.deleteContact(contact.id)
    options.setSuccess('联系人已删除')
    await options.loadContacts()
  } catch (error) {
    options.setError(error.message)
  }
}

async function linkUser(contact, userId, options) {
  if (!userId) return
  try {
    await contactsApi.linkContactUser(contact.id, userId)
    options.setSuccess('关联成功')
    await options.refreshUserMappings({ reloadContacts: true })
    options.relinkingContactId.value = null
  } catch (error) {
    options.setError(error.message)
  }
}

async function unlinkUser(contact, options, feedback) {
  const userId = normalizeId((contact.linkedUserIds || [])[0])
  if (!userId) return
  if (!(await feedback.confirm(`确认解绑联系人「${bestName(contact)}」与当前读经用户？`, { confirmText: '解绑' }))) return
  try {
    await contactsApi.unlinkContactUser(contact.id, userId)
    options.setSuccess('已解绑')
    await options.refreshUserMappings({ reloadContacts: true })
    options.relinkingContactId.value = null
  } catch (error) {
    options.setError(error.message)
  }
}
