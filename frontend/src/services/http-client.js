import axios from 'axios'

const ACCESS_TOKEN_KEY = 'appAccessToken'
const REFRESH_TOKEN_KEY = 'appRefreshToken'
const ROLE_STORAGE_KEY = 'appRole'
const LEGACY_ACCESS_KEYS = ['adminAccessToken']
const LEGACY_REFRESH_KEYS = ['adminRefreshToken']

export function resolveAccessToken() {
  const keys = [ACCESS_TOKEN_KEY, ...LEGACY_ACCESS_KEYS]
  for (const key of keys) {
    const value = localStorage.getItem(key)
    if (value) return value
  }
  return null
}

export function getAuthHeaders() {
  try {
    const token = resolveAccessToken()
    if (!token) return {}
    return { Authorization: `Bearer ${token}` }
  } catch {
    return {}
  }
}

export const AUTH_STORAGE_KEYS = {
  access: ACCESS_TOKEN_KEY,
  refresh: REFRESH_TOKEN_KEY,
  role: ROLE_STORAGE_KEY,
  legacyAccess: LEGACY_ACCESS_KEYS,
  legacyRefresh: LEGACY_REFRESH_KEYS
}

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE || '/api',
  timeout: 65000,
  headers: {
    'Content-Type': 'application/json'
  }
})

api.interceptors.request.use(
  config => {
    const token = resolveAccessToken()
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  error => Promise.reject(error)
)

api.interceptors.response.use(
  response => response,
  error => {
    console.error('API请求错误:', error)
    return Promise.reject(error)
  }
)

export default api
