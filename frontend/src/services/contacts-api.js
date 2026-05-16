import { getAuthHeaders } from './http-client'

const API_BASE = import.meta.env.VITE_API_BASE || '/api'
const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

async function parseErrorPayload(response) {
  const payload = await response.json().catch(() => ({}))
  return payload?.message || payload?.error || ''
}

async function requestJson(path, {
  method = 'GET',
  body,
  contentType = 'application/json',
  errorMessage = '请求失败'
} = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { ...getAuthHeaders(), ...(contentType ? { 'Content-Type': contentType } : {}) },
    ...(body === undefined ? {} : { body })
  })
  if (!response.ok) {
    const message = await parseErrorPayload(response)
    throw new Error(message || `${errorMessage}(${response.status})`)
  }
  return response.json().catch(() => ({}))
}

export async function getBindingAudit() {
  const response = await fetch(`${API_BASE}/contacts/binding-audit`, {
    headers: getAuthHeaders()
  })
  if (!response.ok) return null
  return response.json()
}

export function updateUserPrimaryGroup(userId, groupId) {
  return requestJson(`/users/${userId}`, {
    method: 'PUT',
    body: JSON.stringify({ primaryGroupId: groupId || null }),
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
  return requestJson(`/contacts?${searchParams.toString()}`, { errorMessage: '加载联系人失败' })
}

export function getLinkableUsers() {
  return requestJson('/contacts/linkable-users', { errorMessage: '加载可关联用户失败' })
}

export function syncContacts() {
  return requestJson('/contacts/sync', {
    method: 'POST',
    contentType: null,
    errorMessage: '同步失败'
  })
}

export function importUsersAsContacts() {
  return requestJson('/contacts/import-users', {
    method: 'POST',
    contentType: null,
    errorMessage: '初始化失败'
  })
}

export function importContactsSpreadsheet(file) {
  return requestJson('/contacts/spreadsheet/import', {
    method: 'POST',
    body: file,
    contentType: XLSX_CONTENT_TYPE,
    errorMessage: '导入失败'
  })
}

export async function exportContactsSpreadsheet() {
  const response = await fetch(`${API_BASE}/contacts/spreadsheet/export`, {
    headers: getAuthHeaders()
  })
  if (!response.ok) {
    const message = await parseErrorPayload(response)
    throw new Error(message || '导出失败')
  }
  return response.blob()
}

export function mergeContacts(targetId, sourceId) {
  return requestJson(`/contacts/${targetId}/merge`, {
    method: 'POST',
    body: JSON.stringify({ sourceId }),
    errorMessage: '合并失败'
  })
}

export function updateContact(contactId, body = {}, errorMessage = '保存失败') {
  return requestJson(`/contacts/${contactId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
    errorMessage
  })
}

export function deleteContact(contactId) {
  return requestJson(`/contacts/${contactId}`, {
    method: 'DELETE',
    contentType: null,
    errorMessage: '删除失败'
  })
}

export function linkContactUser(contactId, userId) {
  return requestJson(`/contacts/${contactId}/link-user`, {
    method: 'POST',
    body: JSON.stringify({ userId }),
    errorMessage: '关联失败'
  })
}

export function unlinkContactUser(contactId, userId) {
  return requestJson(`/contacts/${contactId}/link-user`, {
    method: 'DELETE',
    body: JSON.stringify({ userId }),
    errorMessage: '取消关联失败'
  })
}
