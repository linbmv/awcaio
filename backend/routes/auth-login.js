// backend/routes/auth-login.js
import { signTokens } from '../auth/jwt.js'
import { AUTH_ROLES } from '../middleware/auth.js'
import { validateEnvOrExit, checkPasswordStrength } from '../../config/env-validator.js'

const ASSISTANT_PASSWORD_SPLIT_REGEX = /[\n,;]/
const STRONG_PASSWORD_ERROR = '口令不满足强度要求（至少12位，含大小写、数字、特殊字符）'
const DIRECTORY_ROLES = new Set([AUTH_ROLES.DIRECTORY_FULL, AUTH_ROLES.DIRECTORY_PUBLIC])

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

export function getDirectoryFullPasswords() {
  const passwords = parsePasswordList('DIRECTORY_FULL_PASSWORDS')
  assertStrongPasswords('DIRECTORY_FULL_PASSWORDS', passwords)
  return passwords
}

export function getDirectoryPublicPasswords() {
  const passwords = parsePasswordList('DIRECTORY_PUBLIC_PASSWORDS')
  assertStrongPasswords('DIRECTORY_PUBLIC_PASSWORDS', passwords)
  return passwords
}

export function validateConfiguredLoginPasswords() {
  getAdminPasswords()
  getAssistantPasswords()
  getDirectoryFullPasswords()
  getDirectoryPublicPasswords()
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
  const directoryFullPasswords = getDirectoryFullPasswords()
  if (directoryFullPasswords.includes(password)) {
    return AUTH_ROLES.DIRECTORY_FULL
  }
  const directoryPublicPasswords = getDirectoryPublicPasswords()
  if (directoryPublicPasswords.includes(password)) {
    return AUTH_ROLES.DIRECTORY_PUBLIC
  }
  return null
}

function resolveLoginMethod(role) {
  if (role === AUTH_ROLES.ADMIN) return 'password'
  if (role === AUTH_ROLES.ASSISTANT) return 'assistant-password'
  return `${role}-password`
}

function resolveTokenOptions(role) {
  if (!DIRECTORY_ROLES.has(role)) return {}
  return {
    accessTtl: process.env.DIRECTORY_JWT_ACCESS_TTL || process.env.JWT_ACCESS_TTL || '15m',
    refreshTtl: process.env.DIRECTORY_JWT_REFRESH_TTL || process.env.JWT_REFRESH_TTL || '7d'
  }
}

function resolveAccessTokenTtl(role) {
  return resolveTokenOptions(role).accessTtl || process.env.JWT_ACCESS_TTL || '15m'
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

    // 注册设备
    const { registerDevice } = await import('./device-manager.js')
    const deviceInfo = await registerDevice(req, role)

    // 如果设备已被信任，返回长期 Token
    if (deviceInfo.trusted && deviceInfo.longTermToken) {
      return res.json({
        valid: true,
        role,
        accessToken: deviceInfo.longTermToken,
        refreshToken: deviceInfo.longTermToken,
        expiresIn: 'never',
        deviceTrusted: true
      })
    }

    // 否则返回普通 JWT Token
    const { accessToken, refreshToken } = signTokens({
      role,
      method: resolveLoginMethod(role),
      issuedAt: Date.now()
    }, resolveTokenOptions(role))

    res.json({
      valid: true,
      role,
      accessToken,
      refreshToken,
      expiresIn: resolveAccessTokenTtl(role),
      deviceTrusted: false,
      deviceId: deviceInfo.deviceId
    })
  } catch (error) {
    console.error('登录失败:', error)
    res.status(500).json({ error: '登录失败' })
  }
}
