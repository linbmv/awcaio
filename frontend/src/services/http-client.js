import axios from 'axios'

const ACCESS_TOKEN_KEY = 'appAccessToken'
const REFRESH_TOKEN_KEY = 'appRefreshToken'
const ROLE_STORAGE_KEY = 'appRole'
const LEGACY_ACCESS_KEYS = ['adminAccessToken']
const LEGACY_REFRESH_KEYS = ['adminRefreshToken']
export const AUTH_EXPIRED_EVENT = 'awcaio:auth-expired'

export function clearAuthStorage() {
  const keys = [
    ACCESS_TOKEN_KEY,
    REFRESH_TOKEN_KEY,
    ROLE_STORAGE_KEY,
    ...LEGACY_ACCESS_KEYS,
    ...LEGACY_REFRESH_KEYS
  ]
  for (const key of new Set(keys)) {
    localStorage.removeItem(key)
  }
}

export function handleUnauthorizedResponse(error) {
  if (error?.response?.status !== 401) return false
  clearAuthStorage()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
  }
  return true
}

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

export function applyAuthHeader(config) {
  const token = resolveAccessToken()
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
}

export function rejectInterceptorError(error) {
  return Promise.reject(error)
}

export function handleApiResponse(response) {
  return response
}

export function handleApiResponseError(error) {
  handleUnauthorizedResponse(error)
  console.error('API请求错误:', error)
  return Promise.reject(error)
}

api.interceptors.request.use(applyAuthHeader, rejectInterceptorError)

api.interceptors.response.use(handleApiResponse, handleApiResponseError)

export default api
