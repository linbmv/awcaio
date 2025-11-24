// frontend/src/services/auth.js

const API_BASE = import.meta.env.VITE_API_BASE || '';

export async function login(password) {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ password })
  });

  if (!res.ok) {
    const error = await res.json();
    throw new Error(error.error || '登录失败');
  }

  return await res.json();
}

export async function logout() {
  const res = await fetch(`${API_BASE}/api/auth/logout`, {
    method: 'POST',
    credentials: 'include'
  });

  if (!res.ok) {
    throw new Error('登出失败');
  }

  return await res.json();
}

export async function refreshToken() {
  const res = await fetch(`${API_BASE}/api/auth/refresh`, {
    method: 'POST',
    credentials: 'include'
  });

  if (!res.ok) {
    throw new Error('刷新失败');
  }

  return await res.json();
}

export async function fetchWithAuth(input, init = {}) {
  const response = await fetch(input, {
    ...init,
    credentials: 'include'
  });

  // 如果 token 过期，尝试刷新并重试
  if (response.status === 401) {
    try {
      await refreshToken();
      // 重试原请求
      return fetch(input, {
        ...init,
        credentials: 'include'
      });
    } catch (refreshError) {
      // 刷新失败，需要重新登录
      throw new Error('登录已过期，请重新登录');
    }
  }

  return response;
}

// 检查是否已登录
export function isAuthenticated() {
  // 通过检查是否有访问令牌的 cookie 来判断
  return document.cookie.includes('accessToken');
}

// 自动刷新 token 的定时器
let refreshTimer = null;

export function startTokenRefresh() {
  // 每 10 分钟检查一次 token 是否需要刷新
  refreshTimer = setInterval(async () => {
    if (isAuthenticated()) {
      try {
        await refreshToken();
        console.log('Token 已自动刷新');
      } catch (error) {
        console.warn('Token 自动刷新失败:', error.message);
        // 可以在这里触发登出或要求重新登录
      }
    }
  }, 10 * 60 * 1000); // 10分钟
}

export function stopTokenRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}