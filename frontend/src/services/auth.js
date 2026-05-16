// frontend/src/services/auth.js
// 仅保留 login —— refresh/logout/cookie 路径为遗留死代码（后端无对应路由），已清理
import api from './http-client'

export async function login(password) {
  try {
    const { data } = await api.post('/auth/login', { password })
    return data
  } catch (error) {
    const message = error?.response?.data?.error || '登录失败'
    throw new Error(message)
  }
}
