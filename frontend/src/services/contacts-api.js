import api from './http-client'

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

function extractError(error, fallback) {
  const payload = error?.response?.data
  const message = payload?.message || payload?.error
  if (message) return message
  if (error?.response?.status) return `${fallback}(${error.response.status})`
  return error?.message || fallback
}

async function request(path, { method = 'GET', body, contentType, errorMessage = '请求失败' } = {}) {
  try {
    const headers = contentType === undefined
      ? { 'Content-Type': 'application/json' }
      : (contentType ? { 'Content-Type': contentType } : {})
    const { data } = await api.request({
      url: path,
      method,
      data: body,
      headers,
      transformRequest: contentType && contentType !== 'application/json'
        ? [(payload) => payload]
        : undefined
    })
    return data || {}
  } catch (error) {
    throw new Error(extractError(error, errorMessage))
  }
}

export async function getBindingAudit() {
  try {
    const { data } = await api.get('/contacts/binding-audit')
    return data
  } catch {
    return null
  }
}

export function updateUserPrimaryGroup(userId, groupId) {
  return request(`/users/${userId}`, {
    method: 'PUT',
    body: { primaryGroupId: groupId || null },
    errorMessage: '设置群组失败'
  })
}

export function listContacts(params = {}) {
  const searchParams = new URLSearchParams({
    page: String(params.page || 1),
    pageSize: String(params.pageSize || 20)
  })
  if (params.q) searchParams.set('q', params.q)
  if (params.groupId) searchParams.set('groupId', params.groupId)
  return request(`/contacts?${searchParams.toString()}`, { errorMessage: '加载联系人失败' })
}

export function getLinkableUsers() {
  return request('/contacts/linkable-users', { errorMessage: '加载可关联用户失败' })
}

export function listAmbiguousDuplicates() {
  return request('/contacts/ambiguous-duplicates', { errorMessage: '加载疑似重复联系人失败' })
}

export function syncContacts({ mode, groupIds } = {}) {
  const params = new URLSearchParams()
  if (mode) params.set('mode', mode)
  if (Array.isArray(groupIds) && groupIds.length) {
    params.set('groupIds', groupIds.filter(Boolean).join(','))
  }
  const suffix = params.toString() ? `?${params.toString()}` : ''
  return request(`/contacts/sync${suffix}`, {
    method: 'POST',
    contentType: null,
    errorMessage: '同步失败'
  })
}

export function importUsersAsContacts() {
  return request('/contacts/import-users', {
    method: 'POST',
    contentType: null,
    errorMessage: '初始化失败'
  })
}

export function importContactsSpreadsheet(file) {
  return request('/contacts/spreadsheet/import', {
    method: 'POST',
    body: file,
    contentType: XLSX_CONTENT_TYPE,
    errorMessage: '导入失败'
  })
}

export async function exportContactsSpreadsheet() {
  try {
    const { data } = await api.get('/contacts/spreadsheet/export', { responseType: 'blob' })
    return data
  } catch (error) {
    throw new Error(extractError(error, '导出失败'))
  }
}

export function mergeContacts(targetId, sourceId) {
  return request(`/contacts/${targetId}/merge`, {
    method: 'POST',
    body: { sourceId },
    errorMessage: '合并失败'
  })
}

export function updateContact(contactId, body = {}, errorMessage = '保存失败') {
  return request(`/contacts/${contactId}`, {
    method: 'PUT',
    body,
    errorMessage
  })
}

export function deleteContact(contactId) {
  return request(`/contacts/${contactId}`, {
    method: 'DELETE',
    contentType: null,
    errorMessage: '删除失败'
  })
}

export function ensureWhatsappIdentityContact({ whatsappId, displayName = '', phone = '' } = {}) {
  return request('/contacts/ensure-whatsapp-identity', {
    method: 'POST',
    body: { whatsappId, displayName, phone },
    errorMessage: '创建 WhatsApp 联系人失败'
  })
}

export function linkContactUser(contactId, userId) {
  return request(`/contacts/${contactId}/link-user`, {
    method: 'POST',
    body: { userId },
    errorMessage: '关联失败'
  })
}

export function unlinkContactUser(contactId, userId) {
  return request(`/contacts/${contactId}/link-user`, {
    method: 'DELETE',
    body: { userId },
    errorMessage: '取消关联失败'
  })
}

export function listEditSnapshots(params = {}) {
  const searchParams = new URLSearchParams({
    page: String(params.page || 1),
    pageSize: String(params.pageSize || 100)
  })
  if (params.search) searchParams.set('search', params.search)
  return request(`/directory/edit-snapshots?${searchParams.toString()}`, { errorMessage: '加载编辑快照失败' })
}

export function restoreEditSnapshot(fileName) {
  return request('/directory/edit-snapshots/restore', {
    method: 'POST',
    body: { fileName },
    errorMessage: '回溯失败'
  })
}
