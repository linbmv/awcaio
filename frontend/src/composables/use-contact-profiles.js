import { getAuthHeaders } from '../services/api'

const baseURL = import.meta.env.VITE_API_BASE || '/api'

async function parseResponse(res, fallbackMessage) {
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}))
    throw new Error(payload?.error || payload?.message || fallbackMessage || `请求失败(${res.status})`)
  }
  return res.json()
}

export function useContactProfiles() {
  async function getContactProfile(contactId) {
    const res = await fetch(`${baseURL}/contacts/${contactId}/profile`, {
      headers: getAuthHeaders()
    })
    return parseResponse(res, '加载联系人详情失败')
  }

  async function updateContactProfile(contactId, payload) {
    const res = await fetch(`${baseURL}/contacts/${contactId}/profile`, {
      method: 'PUT',
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    return parseResponse(res, '保存联系人详情失败')
  }

  async function addContactRelationship(contactId, payload) {
    const res = await fetch(`${baseURL}/contacts/${contactId}/relationships`, {
      method: 'POST',
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    return parseResponse(res, '新增联系人关系失败')
  }

  async function deleteContactRelationship(contactId, relationshipId) {
    const res = await fetch(`${baseURL}/contacts/${contactId}/relationships/${relationshipId}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    })
    return parseResponse(res, '删除联系人关系失败')
  }

  async function uploadContactPhoto(contactId, file) {
    const res = await fetch(`${baseURL}/contacts/${contactId}/photo`, {
      method: 'POST',
      headers: { ...getAuthHeaders(), 'Content-Type': file.type },
      body: file
    })
    return parseResponse(res, '上传联系人照片失败')
  }

  async function getContactPhotoBlob(contactId) {
    const res = await fetch(`${baseURL}/contacts/${contactId}/photo`, {
      headers: getAuthHeaders()
    })
    if (res.status === 404) return null
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}))
      throw new Error(payload?.error || payload?.message || `加载联系人照片失败(${res.status})`)
    }
    return res.blob()
  }

  async function deleteContactPhoto(contactId) {
    const res = await fetch(`${baseURL}/contacts/${contactId}/photo`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    })
    return parseResponse(res, '删除联系人照片失败')
  }

  return {
    getContactProfile,
    updateContactProfile,
    addContactRelationship,
    deleteContactRelationship,
    uploadContactPhoto,
    getContactPhotoBlob,
    deleteContactPhoto
  }
}
