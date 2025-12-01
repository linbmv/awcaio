// backend/routes/auth-login.js
import { signTokens } from '../auth/jwt.js'
import { validateEnvOrExit, checkPasswordStrength } from '../../config/env-validator.js'

const ASSISTANT_PASSWORD_SPLIT_REGEX = /[\n,;]/

// 启动时立即校验必需口令，防止弱口令/缺失配置
validateEnvOrExit()

export function getAdminPasswords() {
  const passwords = [process.env.APP_PASSWORD, process.env.ADMIN_SECRET].filter(Boolean)
  passwords.forEach(pwd => {
    if (!checkPasswordStrength(pwd)) {
      throw new Error('管理员口令不满足强度要求（至少12位，含大小写、数字、特殊字符）')
    }
  })
  return passwords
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
      method: role === 'admin' ? 'password' : 'assistant-password',
      issuedAt: Date.now()
    })

    res.json({
      valid: true,
      role,
      accessToken,
      refreshToken,
      expiresIn: process.env.JWT_ACCESS_TTL || '15m',
      deviceTrusted: false,
      deviceId: deviceInfo.deviceId
    })
  } catch (error) {
    console.error('登录失败:', error)
    res.status(500).json({ error: '登录失败' })
  }
}
