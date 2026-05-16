import { getAuthHeaders } from './http-client'

const API_BASE = import.meta.env.VITE_API_BASE || '/api'

async function parsePayload(response) {
  return response.json().catch(() => ({}))
}

async function requestJson(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method || 'GET',
    headers: { ...getAuthHeaders(), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {})
  })
  const payload = await parsePayload(response)
  if (!response.ok) {
    throw new Error(payload?.message || payload?.error || options.errorMessage || '请求失败')
  }
  return payload
}

export function listDirectoryGroups() {
  return requestJson('/directory/groups', { errorMessage: '加载目录分组失败' })
}

export function listDirectoryContacts(params = {}) {
  const searchParams = new URLSearchParams({
    page: String(params.page || 1),
    pageSize: String(params.pageSize || 48)
  })
  if (params.q) searchParams.set('q', params.q)
  if (params.groupId) searchParams.set('groupId', params.groupId)
  return requestJson(`/directory/contacts?${searchParams.toString()}`, { errorMessage: '加载名册失败' })
}

export function getDirectoryContact(contactId) {
  return requestJson(`/directory/contacts/${encodeURIComponent(contactId)}`, { errorMessage: '加载联系人详情失败' })
}

export function updateDirectoryContact(contactId, body) {
  return requestJson(`/directory/contacts/${encodeURIComponent(contactId)}`, {
    method: 'PUT',
    body,
    errorMessage: '保存失败'
  })
}
