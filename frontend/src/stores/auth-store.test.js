import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const { apiServiceMock } = vi.hoisted(() => ({
  apiServiceMock: {
    login: vi.fn(),
    validateSession: vi.fn()
  }
}))

vi.mock('../services/api', () => ({
  default: apiServiceMock,
  AUTH_EXPIRED_EVENT: 'awcaio:auth-expired',
  AUTH_STORAGE_KEYS: {
    access: 'appAccessToken',
    refresh: 'appRefreshToken',
    role: 'appRole',
    legacyAccess: ['adminAccessToken'],
    legacyRefresh: ['adminRefreshToken']
  }
}))

const { useAuthStore } = await import('./auth-store')

describe('auth store lifecycle', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.clearAllMocks()
  })

  test('login stores only the access token and removes legacy refresh credentials', async () => {
    localStorage.setItem('appRefreshToken', 'stale-refresh')
    localStorage.setItem('adminRefreshToken', 'stale-legacy-refresh')
    apiServiceMock.login.mockResolvedValue({
      data: {
        role: 'admin',
        accessToken: 'access-token',
        refreshToken: 'must-not-be-persisted'
      }
    })
    const store = useAuthStore()

    await store.login('password')

    expect(store.isAuthenticated).toBe(true)
    expect(store.role).toBe('admin')
    expect(localStorage.getItem('appAccessToken')).toBe('access-token')
    expect(localStorage.getItem('adminAccessToken')).toBe('access-token')
    expect(localStorage.getItem('appRefreshToken')).toBeNull()
    expect(localStorage.getItem('adminRefreshToken')).toBeNull()
  })

  test('logout clears current and legacy credentials', async () => {
    apiServiceMock.login.mockResolvedValue({
      data: { role: 'assistant', accessToken: 'access-token' }
    })
    const store = useAuthStore()
    await store.login('password')
    localStorage.setItem('adminRefreshToken', 'legacy-refresh')

    store.logout()

    expect(store.isAuthenticated).toBe(false)
    expect(store.role).toBeNull()
    expect(localStorage.getItem('appAccessToken')).toBeNull()
    expect(localStorage.getItem('adminAccessToken')).toBeNull()
    expect(localStorage.getItem('adminRefreshToken')).toBeNull()
  })

  test('auth-expired event immediately clears the in-memory session', async () => {
    apiServiceMock.login.mockResolvedValue({
      data: { role: 'admin', accessToken: 'access-token' }
    })
    const store = useAuthStore()
    await store.login('password')

    window.dispatchEvent(new Event('awcaio:auth-expired'))

    expect(store.isAuthenticated).toBe(false)
    expect(store.role).toBeNull()
  })

  test('restoreSession validates a stored token and restores the server role', async () => {
    localStorage.setItem('appAccessToken', 'stored-token')
    apiServiceMock.validateSession.mockResolvedValue({ data: { admin: { role: 'assistant' } } })
    const store = useAuthStore()

    await expect(store.restoreSession()).resolves.toBe(true)

    expect(store.isAuthenticated).toBe(true)
    expect(store.role).toBe('assistant')
  })

  test('restoreSession clears missing or rejected credentials', async () => {
    let store = useAuthStore()
    await expect(store.restoreSession()).resolves.toBe(false)
    expect(apiServiceMock.validateSession).not.toHaveBeenCalled()

    setActivePinia(createPinia())
    localStorage.setItem('adminAccessToken', 'legacy-token')
    apiServiceMock.validateSession.mockRejectedValue(new Error('expired'))
    store = useAuthStore()

    await expect(store.restoreSession()).resolves.toBe(false)
    expect(localStorage.getItem('adminAccessToken')).toBeNull()
    expect(store.isAuthenticated).toBe(false)
  })
})
