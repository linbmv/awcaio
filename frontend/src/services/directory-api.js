import api from './http-client'

function extractError(error, fallback) {
  const payload = error?.response?.data
  return payload?.message || payload?.error || error?.message || fallback
}

async function request(path, { method = 'GET', body, errorMessage = '请求失败' } = {}) {
  try {
    const { data } = await api.request({ url: path, method, data: body })
    return data || {}
  } catch (error) {
    throw new Error(extractError(error, errorMessage))
  }
}

export function listDirectoryGroups() {
  return request('/directory/groups', { errorMessage: '加载目录分组失败' })
}

export function listDirectoryContacts(params = {}) {
  const searchParams = new URLSearchParams({
    page: String(params.page || 1),
    pageSize: String(params.pageSize || 48)
  })
  if (params.q) searchParams.set('q', params.q)
  if (params.groupId) searchParams.set('groupId', params.groupId)
  return request(`/directory/contacts?${searchParams.toString()}`, { errorMessage: '加载名册失败' })
}

export function getDirectoryContact(contactId) {
  return request(`/directory/contacts/${encodeURIComponent(contactId)}`, { errorMessage: '加载联系人详情失败' })
}

export function updateDirectoryContact(contactId, body) {
  return request(`/directory/contacts/${encodeURIComponent(contactId)}`, {
    method: 'PUT',
    body,
    errorMessage: '保存失败'
  })
}
