import { defineStore } from 'pinia'
import { ref, computed, onScopeDispose } from 'vue'
import apiService, { AUTH_EXPIRED_EVENT, AUTH_STORAGE_KEYS } from '../services/api'

const {
  access: ACCESS_TOKEN_KEY,
  refresh: REFRESH_TOKEN_KEY,
  role: ROLE_STORAGE_KEY,
  legacyAccess: LEGACY_ACCESS_KEYS = [],
  legacyRefresh: LEGACY_REFRESH_KEYS = []
} = AUTH_STORAGE_KEYS

// 统一管理登录态、角色信息与 JWT 的 Pinia 仓库
export const useAuthStore = defineStore('auth', () => {
  const currentRole = ref(localStorage.getItem(ROLE_STORAGE_KEY))
  const authenticated = ref(false)
  const restoring = ref(false)
  const submitting = ref(false)

  const readFromStorage = (keys = []) => {
    for (const key of keys) {
      const value = localStorage.getItem(key)
      if (value) return value
    }
    return null
  }

  const persistTokens = (tokens = {}) => {
    if (tokens.accessToken) {
      localStorage.setItem(ACCESS_TOKEN_KEY, tokens.accessToken)
      // 向后兼容：同时写入旧的 key，供旧组件使用
      localStorage.setItem('adminAccessToken', tokens.accessToken)
    }
    localStorage.removeItem(REFRESH_TOKEN_KEY)
    // 清理其他遗留的 key（但保留 adminAccessToken 用于向后兼容）
    LEGACY_ACCESS_KEYS.forEach(key => {
      if (key !== ACCESS_TOKEN_KEY && key !== 'adminAccessToken') {
        localStorage.removeItem(key)
      }
    })
    LEGACY_REFRESH_KEYS.forEach(key => {
      if (key !== REFRESH_TOKEN_KEY) {
        localStorage.removeItem(key)
      }
    })
  }

  const persistRole = (roleValue) => {
    if (!roleValue) return
    localStorage.setItem(ROLE_STORAGE_KEY, roleValue)
    currentRole.value = roleValue
  }

  const clearStoredTokens = () => {
    localStorage.removeItem(ACCESS_TOKEN_KEY)
    localStorage.removeItem(REFRESH_TOKEN_KEY)
    LEGACY_ACCESS_KEYS.forEach(key => localStorage.removeItem(key))
    LEGACY_REFRESH_KEYS.forEach(key => localStorage.removeItem(key))
    localStorage.removeItem(ROLE_STORAGE_KEY)
    currentRole.value = null
    authenticated.value = false
  }

  const handleAuthExpired = () => clearStoredTokens()
  if (typeof window !== 'undefined') {
    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired)
    onScopeDispose(() => window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired))
  }

  const login = async (password) => {
    submitting.value = true
    try {
      const response = await apiService.login(password)
      persistTokens(response.data)
      persistRole(response.data?.role || 'admin')
      authenticated.value = true
      return response.data
    } finally {
      submitting.value = false
    }
  }

  const restoreSession = async () => {
    restoring.value = true
    try {
      const token = readFromStorage([ACCESS_TOKEN_KEY, ...LEGACY_ACCESS_KEYS])
      if (!token) {
        clearStoredTokens()
        return false
      }
      const session = await apiService.validateSession()
      persistRole(session.data?.admin?.role || currentRole.value || 'admin')
      authenticated.value = true
      return true
    } catch {
      clearStoredTokens()
      return false
    } finally {
      restoring.value = false
    }
  }

  return {
    role: computed(() => currentRole.value),
    isAuthenticated: computed(() => authenticated.value),
    isRestoring: computed(() => restoring.value),
    isSubmitting: computed(() => submitting.value),
    login,
    restoreSession,
    logout: clearStoredTokens,
    clearSession: clearStoredTokens,
    persistTokens
  }
})
