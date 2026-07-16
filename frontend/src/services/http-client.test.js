import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  AUTH_EXPIRED_EVENT,
  applyAuthHeader,
  clearAuthStorage,
  getAuthHeaders,
  handleApiResponse,
  handleApiResponseError,
  rejectInterceptorError,
  resolveAccessToken,
  handleUnauthorizedResponse
} from './http-client'

const AUTH_KEYS = [
  'appAccessToken',
  'appRefreshToken',
  'appRole',
  'adminAccessToken',
  'adminRefreshToken'
]

describe('http-client auth lifecycle', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('clearAuthStorage removes current and legacy credentials', () => {
    AUTH_KEYS.forEach(key => localStorage.setItem(key, `${key}-value`))

    clearAuthStorage()

    AUTH_KEYS.forEach(key => expect(localStorage.getItem(key)).toBeNull())
  })

  test('401 clears credentials and emits the auth-expired event', () => {
    AUTH_KEYS.forEach(key => localStorage.setItem(key, `${key}-value`))
    const listener = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, listener, { once: true })

    expect(handleUnauthorizedResponse({ response: { status: 401 } })).toBe(true)

    AUTH_KEYS.forEach(key => expect(localStorage.getItem(key)).toBeNull())
    expect(listener).toHaveBeenCalledTimes(1)
  })

  test('non-401 responses leave the session untouched', () => {
    localStorage.setItem('appAccessToken', 'access-token')

    expect(handleUnauthorizedResponse({ response: { status: 403 } })).toBe(false)
    expect(localStorage.getItem('appAccessToken')).toBe('access-token')
  })

  test('resolves current and legacy access tokens into request headers', () => {
    expect(resolveAccessToken()).toBeNull()
    expect(getAuthHeaders()).toEqual({})

    localStorage.setItem('adminAccessToken', 'legacy-token')
    expect(getAuthHeaders()).toEqual({ Authorization: 'Bearer legacy-token' })

    const config = applyAuthHeader({ headers: {} })
    expect(config.headers.Authorization).toBe('Bearer legacy-token')
  })

  test('named interceptor callbacks preserve responses and reject errors', async () => {
    const response = { status: 200 }
    expect(handleApiResponse(response)).toBe(response)
    await expect(rejectInterceptorError(new Error('request failed'))).rejects.toThrow('request failed')

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(handleApiResponseError({ response: { status: 500 } })).rejects.toEqual({
      response: { status: 500 }
    })
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})
