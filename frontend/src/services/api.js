import axios from 'axios'

const ACCESS_TOKEN_KEY = 'appAccessToken'
const REFRESH_TOKEN_KEY = 'appRefreshToken'
const ROLE_STORAGE_KEY = 'appRole'
const LEGACY_ACCESS_KEYS = ['adminAccessToken']
const LEGACY_REFRESH_KEYS = ['adminRefreshToken']
// 移除简单header回退，强制使用JWT认证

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
  return String(bookKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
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
    suffix,
    file,
    note,
    data,
    text
  } = payload

  const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
  if (!normalizedBookKey) {
    throw new Error('bookKey 不能为空')
  }

  const normalizedName = normalizeOptionalText(name)
  const normalizedAuthor = normalizeOptionalText(author)
  const normalizedEmoji = normalizeOptionalText(emoji)
  const normalizedSuffix = normalizeOptionalText(suffix)
  const normalizedFile = normalizeOptionalText(file)
  const normalizedNote = normalizeOptionalText(note)
  const normalizedText = normalizeOptionalText(text)

  const requestBody = {
    bookKey: normalizedBookKey,
    overwrite: overwrite === true,
    ...(defaultYear ? { defaultYear: Number(defaultYear) } : {}),
    ...(normalizedName ? { name: normalizedName } : {}),
    ...(normalizedAuthor ? { author: normalizedAuthor } : {}),
    ...(normalizedEmoji ? { emoji: normalizedEmoji } : {}),
    ...(normalizedSuffix ? { suffix: normalizedSuffix } : {}),
    ...(normalizedFile ? { file: normalizedFile } : {}),
    ...(normalizedNote ? { note: normalizedNote } : {})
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

// 创建axios实例
// 使用环境变量中的API基础URL
const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE || '/api',
  timeout: 65000, // 增加到65秒，匹配后端60秒超时
  headers: {
    'Content-Type': 'application/json'
  }
});

function resolveAccessToken() {
  const keys = [ACCESS_TOKEN_KEY, ...LEGACY_ACCESS_KEYS];
  for (const key of keys) {
    const value = localStorage.getItem(key);
    if (value) {
      return value;
    }
  }
  return null;
}

// 请求拦截器
api.interceptors.request.use(
  config => {
    // 自动添加认证token
    const token = resolveAccessToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config
  },
  error => {
    return Promise.reject(error)
  }
);

// 响应拦截器
api.interceptors.response.use(
  response => {
    return response
  },
  error => {
    console.error('API请求错误:', error)
    return Promise.reject(error)
  }
);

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

  // 发送统计
  async sendStatistics(stats, channel = 'notification') {  // 添加渠道参数，默认为notification
    return await api.post('/send-statistics', { stats, channel });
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
    return await api.get('/contacts', { params })
  },

  // 手动刷新单群：自动连接 + 增量拉消息 + 自动识别
  async refreshAutoCheckinGroup({ groupId, limit } = {}) {
    return await api.post('/whatsapp/auto-checkin/refresh-group', {
      groupId,
      ...(limit ? { limit } : {})
    });
  },

  // 获取属灵书籍列表
  async listDevotionalBooks() {
    return await api.get('/admin/devotional-books')
  },

  // 获取单本属灵书籍配置
  async getDevotionalBook(bookKey) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    return await api.get(`/admin/devotional-books/${normalizedBookKey}`)
  },

  // 保存属灵书籍配置
  async saveDevotionalBook(book = {}) {
    const normalizedBookKey = normalizeDevotionalBookKey(book.bookKey)
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }

    const normalizedName = normalizeOptionalText(book.name)
    const normalizedAuthor = normalizeOptionalText(book.author)
    const normalizedEmoji = normalizeOptionalText(book.emoji)
    const normalizedSuffix = normalizeOptionalText(book.suffix)
    const normalizedFile = normalizeOptionalText(book.file)
    const normalizedNote = normalizeOptionalText(book.note)

    return await api.post('/admin/devotional-books', {
      bookKey: normalizedBookKey,
      ...(normalizedName ? { name: normalizedName } : {}),
      ...(normalizedAuthor ? { author: normalizedAuthor } : {}),
      ...(normalizedEmoji ? { emoji: normalizedEmoji } : {}),
      ...(normalizedSuffix ? { suffix: normalizedSuffix } : {}),
      ...(normalizedFile ? { file: normalizedFile } : {}),
      ...(normalizedNote ? { note: normalizedNote } : {})
    })
  },

  // 导入属灵书籍内容（专用导入接口）
  async importDevotionalBook(payload = {}) {
    const requestBody = buildDevotionalImportPayload(payload)
    return await api.post('/admin/devotional-books/import', requestBody)
  },

  // 导入属灵书籍内容（按 bookKey 路由）
  async importDevotionalBookContent(payload = {}) {
    const requestBody = buildDevotionalImportPayload(payload)
    return await api.post(`/admin/devotional-books/${requestBody.bookKey}/content`, requestBody)
  },

  // 查询某本书某日期内容
  async getDevotionalCalendarByDate({ bookKey, date } = {}) {
    const normalizedBookKey = normalizeDevotionalBookKey(bookKey)
    const normalizedDate = String(date || '').trim()
    if (!normalizedBookKey) {
      throw new Error('bookKey 不能为空')
    }
    if (!normalizedDate) {
      throw new Error('date 不能为空')
    }
    return await api.get(`/admin/devotional-books/${normalizedBookKey}/calendar`, {
      params: { date: normalizedDate }
    })
  },

  // 登录获取token
  async login(password) {
    return await api.post('/auth/login', { password });
  },

  // 校验会话
  async validateSession() {
    return await api.get('/auth/session');
  },

  // 验证密码（向后兼容）
  async verifyPassword(password) {
    return await api.post('/verify-password', { password });
  },

  // 更新用户每日读经状态
  async updateUserReadingStatus(userId, date) {
    return await api.post('/user-reading-status', { date }, {
      headers: { 'user-id': userId }
    });
  }
}

// 统一获取鉴权头
export function getAuthHeaders() {
  try {
    const token = resolveAccessToken();
    if (!token) return {};
    return { Authorization: `Bearer ${token}` };
  } catch {
    return {};
  }
}

export const AUTH_STORAGE_KEYS = {
  access: ACCESS_TOKEN_KEY,
  refresh: REFRESH_TOKEN_KEY,
  role: ROLE_STORAGE_KEY,
  legacyAccess: LEGACY_ACCESS_KEYS,
  legacyRefresh: LEGACY_REFRESH_KEYS
}

export default apiService
