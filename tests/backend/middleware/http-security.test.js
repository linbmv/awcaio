import express from 'express'
import { jest } from '@jest/globals'
import {
  configureTrustProxy,
  createCorsOptions,
  parseCorsAllowedOrigins,
  parseTrustProxyHops,
  resolveCorsOrigin,
  securityHeadersMiddleware
} from '../../../backend/middleware/http-security.js'

describe('HTTP security policy', () => {
  test('CORS allowlist accepts exact HTTP(S) origins and removes duplicates', () => {
    expect(parseCorsAllowedOrigins('https://app.example.com, http://localhost:5173,https://app.example.com'))
      .toEqual(['https://app.example.com', 'http://localhost:5173'])
    expect(resolveCorsOrigin('https://app.example.com', ['https://app.example.com']))
      .toBe('https://app.example.com')
    expect(resolveCorsOrigin('https://evil.example.com', ['https://app.example.com']))
      .toBeNull()
  })

  test('CORS allowlist rejects wildcard, paths, and unsupported protocols', () => {
    expect(() => parseCorsAllowedOrigins('*')).toThrow(/通配符/)
    expect(() => parseCorsAllowedOrigins('https://app.example.com/path')).toThrow(/非法 Origin/)
    expect(() => parseCorsAllowedOrigins('file:///tmp/app')).toThrow(/非法 Origin/)
  })

  test('CORS options allow same-origin requests and exact configured origins only', () => {
    const options = createCorsOptions(['https://app.example.com'])
    const callback = jest.fn()

    options.origin(undefined, callback)
    expect(callback).toHaveBeenLastCalledWith(null, true)

    options.origin('https://app.example.com', callback)
    expect(callback).toHaveBeenLastCalledWith(null, true)

    options.origin('https://evil.example.com', callback)
    expect(callback).toHaveBeenLastCalledWith(null, false)
  })

  test('security middleware sets the required browser hardening headers', () => {
    const headers = new Map()
    const res = { setHeader: (name, value) => headers.set(name, value) }
    const next = jest.fn()

    securityHeadersMiddleware({}, res, next)

    expect(headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(headers.get('Content-Security-Policy')).toContain("object-src 'none'")
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(headers.get('X-Frame-Options')).toBe('DENY')
    expect(headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(headers.get('Permissions-Policy')).toContain('camera=()')
    expect(next).toHaveBeenCalledTimes(1)
  })

  test('trust proxy accepts only a bounded hop count', () => {
    expect(parseTrustProxyHops('0')).toBe(0)
    expect(parseTrustProxyHops('2')).toBe(2)
    expect(() => parseTrustProxyHops('true')).toThrow(/0 至 10/)
    expect(() => parseTrustProxyHops('11')).toThrow(/0 至 10/)

    const app = express()
    expect(configureTrustProxy(app, '0')).toBe(0)
    expect(app.get('trust proxy')).toBe(false)
    expect(configureTrustProxy(app, '1')).toBe(1)
    expect(app.get('trust proxy')).toBe(1)
  })
})
