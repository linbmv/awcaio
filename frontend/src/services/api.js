import api, { AUTH_EXPIRED_EVENT, AUTH_STORAGE_KEYS, getAuthHeaders } from './http-client'
import { listContacts as contactsListContacts } from './contacts-api'

const MAX_DEVOTIONAL_BOOK_KEY_LENGTH = 64
const MAX_DEVOTIONAL_FILE_LENGTH = 128
const DEVOTIONAL_FILE_PATTERN = /^[a-z0-9][a-z0-9_-]*-calendar\.json$/
const RESERVED_DEVOTIONAL_FILES = new Set([
  'reading-plans.json',
  'saint-calendar.json',
  'devotional-books.json',
  'devotional-settings.json'
])

export function resolvePreferredGroupId(config = {}, fallbackGroupId = '') {
  const monitoredGroups = Array.isArray(config?.monitoredGroups)
    ? config.monitoredGroups
      .filter(groupId => typeof groupId === 'string')
      .map(groupId => groupId.trim())
      .filter(Boolean)
    : []

  if (monitoredGroups.length > 0) {
    return monitoredGroups[0]
  }

  return typeof fallbackGroupId === 'string' ? fallbackGroupId.trim() : ''
}

export function normalizeDevotionalBookKey(bookKey = '') {
  const normalized = String(bookKey || '')
    .trim()
    .toLowerCase()
  return normalized.length <= MAX_DEVOTIONAL_BOOK_KEY_LENGTH
    && /^[a-z0-9][a-z0-9_-]*$/.test(normalized)
    ? normalized
    : ''
}

function normalizeOptionalText(value) {
  const normalized = String(value || '').trim()
  return normalized || undefined
}

export function buildStatisticsChannelPayload(groupId = '') {
  const normalizedGroupId = String(groupId || '').trim()
  return { groupId: normalizedGroupId }
}

export function buildDevotionalImportPayload(payload = {}) {
  const {
    bookKey,
    overwrite = false,
    defaultYear,
    name,
    author,
    emoji,
    citationTitle,
    honorific,
    file,
    note,
    deliveryLanguage,
    data,
    text
  } = payload

  const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
  if (!normalizedBookKey) {
    throw new Error('bookKey 必须是长度不超过 64 的安全标识符')
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'overwrite') && typeof overwrite !== 'boolean') {
    throw new Error('overwrite 必须是布尔值')
  }
  if (
    defaultYear !== undefined
    && (!Number.isInteger(defaultYear) || defaultYear < 1900 || defaultYear > 2999)
  ) {
    throw new Error('defaultYear 必须是 1900-2999 的整数')
  }

  const normalizedName = normalizeOptionalText(name)
  const normalizedAuthor = normalizeOptionalText(author)
  const normalizedEmoji = normalizeOptionalText(emoji)
  const normalizedCitationTitle = normalizeOptionalText(citationTitle)
  const normalizedHonorific = normalizeOptionalText(honorific)
  const normalizedFile = normalizeOptionalText(file)
  const normalizedNote = normalizeOptionalText(note)
  const normalizedDeliveryLanguage = normalizeOptionalText(deliveryLanguage)
  const normalizedText = normalizeOptionalText(text)

  if (
    normalizedFile
    && (
      normalizedFile.length > MAX_DEVOTIONAL_FILE_LENGTH
      || !DEVOTIONAL_FILE_PATTERN.test(normalizedFile)
      || RESERVED_DEVOTIONAL_FILES.has(normalizedFile)
    )
  ) {
    throw new Error('file 必须是不超过 128 字符的安全 *-calendar.json 文件名')
  }
  if (normalizedDeliveryLanguage && !['zh', 'en', 'bilingual'].includes(normalizedDeliveryLanguage)) {
    throw new Error('deliveryLanguage 必须是 zh、en 或 bilingual')
  }

  const requestBody = {
    bookKey: normalizedBookKey,
    overwrite: overwrite === true,
    ...(defaultYear !== undefined ? { defaultYear } : {}),
    ...(normalizedName ? { name: normalizedName } : {}),
    ...(normalizedAuthor ? { author: normalizedAuthor } : {}),
    ...(normalizedEmoji ? { emoji: normalizedEmoji } : {}),
    ...(normalizedCitationTitle ? { citationTitle: normalizedCitationTitle } : {}),
    ...(normalizedHonorific ? { honorific: normalizedHonorific } : {}),
    ...(normalizedFile ? { file: normalizedFile } : {}),
    ...(normalizedNote ? { note: normalizedNote } : {}),
    ...(normalizedDeliveryLanguage ? { deliveryLanguage: normalizedDeliveryLanguage } : {})
  }

  if (data !== undefined) {
    requestBody.data = data
  } else if (normalizedText) {
    requestBody.text = normalizedText
  } else {
    throw new Error('请提供导入内容')
  }

  return requestBody
}

// API方法
export const apiService = {
  // 获取用户列表
  async getUsers() {
    return await api.get('/users');
  },

  async getUser(userId) {
    return await api.get(`/users/${userId}`);
  },

  // 添加用户
  async addUsers(names) {
    return await api.post('/users', { names });
  },

  // 更新用户
  async updateUser(userId, data) {
    return await api.put(`/users/${userId}`, data);
  },

  async executeReadingStateCommand(command = {}) {
    return await api.post('/reading-state/commands', command)
  },

  async executeReadingStateBatch(commands = []) {
    return await api.post('/reading-state/commands/batch', { commands })
  },

  async getReadingStateTimeline(userId) {
    return await api.get(`/reading-state/timeline/${userId}`)
  },

  async getReadingStateHealth() {
    return await api.get('/reading-state/health')
  },

  // 删除用户
  async deleteUser(userId) {
    return await api.delete(`/users/${userId}`);
  },

  // 发送 WhatsApp 统计：前端只触发群组，统计正文由后端统一生成。
  async sendStatisticsToChannel(groupId = null) {
    const finalGroupId = groupId || import.meta.env.VITE_STATS_GROUP_ID || import.meta.env.VITE_WHATSAPP_STATS_GROUP_ID || '';
    return await api.post('/statistics-to-channel', buildStatisticsChannelPayload(finalGroupId));
  },

  // 获取群组维度统计预览
  async getStatisticsPreview(groupId) {
    const normalizedGroupId = String(groupId || '').trim()
    if (!normalizedGroupId) {
      throw new Error('groupId 不能为空')
    }
    return await api.get('/statistics-preview', {
      params: { groupId: normalizedGroupId }
    })
  },

  // 获取统计
  async getStatistics() {
    return await api.get('/statistics');
  },

  // 获取群组标签列表
  async getGroupTabs() {
    return await api.get('/group-tabs');
  },

  // 获取自动打卡配置
  async getAutoCheckinConfig() {
    return await api.get('/whatsapp/auto-checkin/config');
  },

  async getAutoCheckinDiagnosticsLogs(params = {}) {
    return await api.get('/whatsapp/auto-checkin/diagnostics/logs', { params })
  },

  async exportAutoCheckinDiagnostics(params = {}) {
    return await api.get('/whatsapp/auto-checkin/diagnostics/export', { params })
  },

  async getAutoCheckinMessages(params = {}) {
    return await api.get('/whatsapp/auto-checkin/messages', { params })
  },

  async getAutoCheckinRecords(params = {}) {
    return await api.get('/whatsapp/auto-checkin/records', { params })
  },

  async getContacts(params = {}) {
    return contactsListContacts(params)
  },

  // 获取属灵书籍列表
  async listDevotionalBooks() {
    return await api.get('/admin/devotional-books')
  },

  async getDevotionalFootnoteSettings() {
    return await api.get('/admin/devotional-footnote')
  },

  async saveDevotionalFootnoteSettings(settings = {}) {
    return await api.put('/admin/devotional-footnote', settings)
  },

  // 获取单本属灵书籍配置
  async getDevotionalBook(bookKey) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    return await api.get(`/admin/devotional-books/${normalizedBookKey}`)
  },

  // 保存书籍配置；当前启用书更改发送模式时后端会同步重建发送权威源
  async saveDevotionalBook(bookKey, bookInfo = {}) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    return await api.post('/admin/devotional-books', {
      bookKey: normalizedBookKey,
      ...bookInfo
    })
  },

  // 物理删除书籍配置及内容文件
  async deleteDevotionalBook(bookKey) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    return await api.delete(`/admin/devotional-books/${normalizedBookKey}`)
  },

  // 切换每日发送使用的属灵书籍
  async setActiveDevotionalBook(bookKey) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    return await api.put('/admin/devotional-books/active', { bookKey: normalizedBookKey })
  },

  // 导入属灵书籍内容（专用导入接口）
  async importDevotionalBook(payload = {}) {
    const requestBody = buildDevotionalImportPayload(payload)
    return await api.post('/admin/devotional-books/import', requestBody)
  },

  // 查询某本书某日期内容
  async getDevotionalCalendarByDate({ bookKey, date, forSend = false } = {}) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    const normalizedDate = String(date || '').trim()
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    if (!normalizedDate) {
      throw new Error('date 不能为空')
    }
    return await api.get(`/admin/devotional-books/${normalizedBookKey}/calendar`, {
      params: {
        date: normalizedDate,
        ...(forSend === true ? { forSend: 'true' } : {})
      }
    })
  },

  // 预览或应用整本书的繁简转换与词语替换
  async transformDevotionalBook(bookKey, payload = {}) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    return await api.post(`/admin/devotional-books/${normalizedBookKey}/transform`, payload)
  },

  // 渲染预览（走后端同一管线，确保预览与真实发送一致）
  async renderDevotionalPreview(payload = {}) {
    return await api.post('/admin/devotional-books/preview', payload)
  },

  // 登录获取token
  async login(password) {
    return await api.post('/auth/login', { password });
  },

  // 校验会话
  async validateSession() {
    return await api.get('/auth/session');
  }
}

export { AUTH_EXPIRED_EVENT, AUTH_STORAGE_KEYS, getAuthHeaders }

export default apiService
