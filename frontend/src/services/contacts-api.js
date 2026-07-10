import api from './http-client'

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
