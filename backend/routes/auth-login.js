// backend/routes/auth-login.js
import { signAccessToken } from '../auth/jwt.js'
import { AUTH_ROLES } from '../middleware/auth.js'
import { validateEnvOrExit, checkPasswordStrength } from '../../config/env-validator.js'

const ASSISTANT_PASSWORD_SPLIT_REGEX = /[\n,;]/
const STRONG_PASSWORD_ERROR = '口令不满足强度要求（至少12位，含大小写、数字、特殊字符）'

// 启动时立即校验必需口令，防止弱口令/缺失配置
validateEnvOrExit()

function parsePasswordList(envName) {
  return (process.env[envName] || '')
    .split(ASSISTANT_PASSWORD_SPLIT_REGEX)
    .map(item => item.trim())
    .filter(Boolean)
}

function assertStrongPasswords(envName, passwords) {
  for (const password of passwords) {
    if (!checkPasswordStrength(password)) {
      throw new Error(`${envName} ${STRONG_PASSWORD_ERROR}`)
    }
  }
}

export function getAdminPasswords() {
  const passwords = [process.env.APP_PASSWORD, process.env.ADMIN_SECRET].filter(Boolean)
  assertStrongPasswords('管理员', passwords)
  return passwords
}

export function getAssistantPasswords() {
  const passwords = parsePasswordList('ASSISTANT_PASSWORDS')
  assertStrongPasswords('ASSISTANT_PASSWORDS', passwords)
  return passwords
}

export function validateConfiguredLoginPasswords() {
  getAdminPasswords()
  getAssistantPasswords()
}

export function resolveRoleByPassword(password) {
  if (!password) return null
  const adminPasswords = getAdminPasswords()
  if (adminPasswords.includes(password)) {
    return AUTH_ROLES.ADMIN
  }
  const assistantPasswords = getAssistantPasswords()
  if (assistantPasswords.includes(password)) {
    return AUTH_ROLES.ASSISTANT
  }
  return null
}

function resolveLoginMethod(role) {
  if (role === AUTH_ROLES.ADMIN) return 'password'
  return 'assistant-password'
}

function resolveAccessTokenTtl() {
  return process.env.JWT_ACCESS_TTL || '15m'
}

validateConfiguredLoginPasswords()

export async function loginHandler(req, res) {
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

    res.set({
      'Cache-Control': 'no-store',
      Pragma: 'no-cache'
    })

    // 注册设备
    const { registerDevice } = await import('./device-manager.js')
    const deviceInfo = await registerDevice(req, role)

    // 如果设备已被信任，返回长期 Token
    if (deviceInfo.trusted && deviceInfo.longTermToken) {
      return res.json({
        valid: true,
        role,
        accessToken: deviceInfo.longTermToken,
        expiresIn: 'never',
        deviceTrusted: true
      })
    }

    // 普通登录只签发短期 access token；不提供无法持久撤销的 refresh token。
    const accessToken = signAccessToken({
      role,
      method: resolveLoginMethod(role),
      issuedAt: Date.now()
    })

    res.json({
      valid: true,
      role,
      accessToken,
      expiresIn: resolveAccessTokenTtl(),
      deviceTrusted: false,
      deviceId: deviceInfo.deviceId
    })
  } catch (error) {
    console.error('登录失败:', error)
    res.status(500).json({ error: '登录失败' })
  }
}
