// backend/routes/auth-login.js
import { signTokens } from '../auth/jwt.js'

const ASSISTANT_PASSWORD_SPLIT_REGEX = /[\n,;]/

export function getAdminPasswords() {
  return [process.env.APP_PASSWORD, process.env.ADMIN_SECRET].filter(Boolean)
}

export function getAssistantPasswords() {
  return (process.env.ASSISTANT_PASSWORDS || '')
    .split(ASSISTANT_PASSWORD_SPLIT_REGEX)
    .map(item => item.trim())
    .filter(Boolean)
}

export function resolveRoleByPassword(password) {
  if (!password) return null
  const adminPasswords = getAdminPasswords()
  if (adminPasswords.includes(password)) {
    return 'admin'
  }
  const assistantPasswords = getAssistantPasswords()
  if (assistantPasswords.includes(password)) {
    return 'assistant'
  }
  return null
}

export function loginHandler(req, res) {
  try {
    const { password } = req.body || {}
    const adminPasswords = getAdminPasswords()

    if (!adminPasswords.length) {
      console.error('❌ 致命错误：未配置管理员密码（APP_PASSWORD 或 ADMIN_SECRET）')
      return res.status(500).json({ error: '服务器配置错误' })
    }

    const role = resolveRoleByPassword(password)
    if (!role) {
      return res.status(401).json({ valid: false, error: '密码错误' })
    }

    const { accessToken, refreshToken } = signTokens({
      role,
      method: role === 'admin' ? 'password' : 'assistant-password',
      issuedAt: Date.now()
    })

    res.json({
      valid: true,
      role,
      accessToken,
      refreshToken,
      expiresIn: process.env.JWT_ACCESS_TTL || '15m'
    })
  } catch (error) {
    console.error('登录失败:', error)
    res.status(500).json({ error: '登录失败' })
  }
}
