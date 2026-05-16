import api from '../services/http-client'

function extractError(error, fallback) {
  const payload = error?.response?.data
  const message = payload?.error || payload?.message
  if (message) return message
  if (error?.response?.status) return `${fallback}(${error.response.status})`
  return error?.message || fallback
}

export function useContactProfiles() {
  async function getContactProfile(contactId) {
    try {
      const { data } = await api.get(`/contacts/${contactId}/profile`)
      return data || {}
    } catch (error) {
      throw new Error(extractError(error, '加载联系人详情失败'))
    }
  }

  async function updateContactProfile(contactId, payload) {
    try {
      const { data } = await api.put(`/contacts/${contactId}/profile`, payload)
      return data || {}
    } catch (error) {
      throw new Error(extractError(error, '保存联系人详情失败'))
    }
  }

  async function addContactRelationship(contactId, payload) {
    try {
      const { data } = await api.post(`/contacts/${contactId}/relationships`, payload)
      return data || {}
    } catch (error) {
      throw new Error(extractError(error, '新增联系人关系失败'))
    }
  }

  async function deleteContactRelationship(contactId, relationshipId) {
    try {
      const { data } = await api.delete(`/contacts/${contactId}/relationships/${relationshipId}`)
      return data || {}
    } catch (error) {
      throw new Error(extractError(error, '删除联系人关系失败'))
    }
  }

  async function uploadContactPhoto(contactId, file) {
    try {
      const { data } = await api.post(`/contacts/${contactId}/photo`, file, {
        headers: { 'Content-Type': file.type },
        transformRequest: [(payload) => payload]
      })
      return data || {}
    } catch (error) {
      throw new Error(extractError(error, '上传联系人照片失败'))
    }
  }

  async function getContactPhotoBlob(contactId) {
    try {
      const { data } = await api.get(`/contacts/${contactId}/photo`, { responseType: 'blob' })
      return data
    } catch (error) {
      if (error?.response?.status === 404) return null
      throw new Error(extractError(error, '加载联系人照片失败'))
    }
  }

  async function deleteContactPhoto(contactId) {
    try {
      const { data } = await api.delete(`/contacts/${contactId}/photo`)
      return data || {}
    } catch (error) {
      throw new Error(extractError(error, '删除联系人照片失败'))
    }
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
