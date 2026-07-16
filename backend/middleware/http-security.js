const DEFAULT_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'"
].join('; ')

export function parseCorsAllowedOrigins(value = process.env.CORS_ALLOWED_ORIGINS || '') {
  const origins = String(value)
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)

  return [...new Set(origins.map(origin => {
    if (origin === '*') {
      throw new Error('CORS_ALLOWED_ORIGINS 不允许使用通配符 *')
    }
    const parsed = new URL(origin)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
      throw new Error(`CORS_ALLOWED_ORIGINS 包含非法 Origin: ${origin}`)
    }
    return parsed.origin
  }))]
}

export function createCorsOptions(allowlist = parseCorsAllowedOrigins()) {
  const allowedOrigins = new Set(allowlist)
  return {
    origin(origin, callback) {
      if (!origin) return callback(null, true)
      return callback(null, allowedOrigins.has(origin))
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With']
  }
}

export function resolveCorsOrigin(origin, allowlist = parseCorsAllowedOrigins()) {
  const normalized = String(origin || '').trim()
  return normalized && allowlist.includes(normalized) ? normalized : null
}

export function securityHeadersMiddleware(_req, res, next) {
  res.setHeader('Content-Security-Policy', DEFAULT_CSP)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none')
  next()
}

export function parseTrustProxyHops(value = process.env.TRUST_PROXY_HOPS || '0') {
  const normalized = String(value).trim()
  if (!/^\d+$/.test(normalized)) {
    throw new Error('TRUST_PROXY_HOPS 必须是 0 至 10 的整数')
  }
  const hops = Number(normalized)
  if (!Number.isSafeInteger(hops) || hops < 0 || hops > 10) {
    throw new Error('TRUST_PROXY_HOPS 必须是 0 至 10 的整数')
  }
  return hops
}

export function configureTrustProxy(app, value = process.env.TRUST_PROXY_HOPS || '0') {
  const hops = parseTrustProxyHops(value)
  app.set('trust proxy', hops === 0 ? false : hops)
  return hops
}
