<template>
  <!-- 登录模态框 -->
  <LoginModal
    :show="!isAuthenticated"
    @login="handleLogin"
  />

  <!-- 管理面板内容 - 仅在认证后显示 -->
  <div v-if="isAuthenticated" class="admin-page">
    <div class="admin-header">
      <h2>管理面板</h2>
      <div class="header-actions">
        <WhatsAppStatus />
      </div>
    </div>

    <!-- 标签页导航 -->
    <div class="tabs">
      <button @click="activeTab = 'report'" :class="{ active: activeTab === 'report' }">
        📊 报告汇总
      </button>
      <button @click="activeTab = 'message'" :class="{ active: activeTab === 'message' }">
        ✉️ 消息发送
      </button>
    </div>

    <div class="admin-content">
      <KeepAlive>
        <!-- 报告汇总面板 -->
        <ReportSummaryPanel v-if="activeTab === 'report'" />

        <!-- 消息发送面板 -->
        <MessageSenderPanel v-else-if="activeTab === 'message'" />
      </KeepAlive>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import LoginModal from '../components/LoginModal.vue'
import WhatsAppStatus from '../components/WhatsAppStatus.vue'
import ReportSummaryPanel from '../components/ReportSummaryPanel.vue'
import MessageSenderPanel from '../components/MessageSenderPanel.vue'
import apiService, { AUTH_STORAGE_KEYS } from '../services/api'

// 状态
const isAuthenticated = ref(false)
const activeTab = ref('report')
const ACCESS_TOKEN_KEY = AUTH_STORAGE_KEYS.access
const REFRESH_TOKEN_KEY = AUTH_STORAGE_KEYS.refresh

// 检查本地存储的密码并迁移到 token
onMounted(async () => {
  const legacyPassword = localStorage.getItem('appPassword')
  if (legacyPassword) {
    localStorage.removeItem('appPassword')
    console.warn('已移除 legacy appPassword，系统已升级为 token 认证')
  }
  await restoreSession()
})

// 登录处理
async function handleLogin(inputPassword) {
  try {
    const response = await apiService.login(inputPassword)
    persistTokens(response.data)
    isAuthenticated.value = true
  } catch (error) {
    if (error.response?.status === 401) {
      alert('密码错误，请重试')
    } else {
      alert('登录失败，请稍后再试')
    }
  }
}

// 恢复会话
async function restoreSession() {
  const storedToken = localStorage.getItem(ACCESS_TOKEN_KEY)
  if (!storedToken) {
    isAuthenticated.value = false
    return
  }

  const valid = await verifySession()
  if (valid) {
    isAuthenticated.value = true
  } else {
    clearStoredTokens()
  }
}

// 验证会话
async function verifySession() {
  try {
    await apiService.validateSession()
    return true
  } catch (error) {
    console.error('会话验证失败:', error)
    return false
  }
}

// 持久化 tokens
function persistTokens(tokens) {
  if (tokens?.accessToken) {
    localStorage.setItem(ACCESS_TOKEN_KEY, tokens.accessToken)
  }
  if (tokens?.refreshToken) {
    localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken)
  }
}

// 清理 tokens
function clearStoredTokens() {
  localStorage.removeItem(ACCESS_TOKEN_KEY)
  localStorage.removeItem(REFRESH_TOKEN_KEY)
}
</script>

<style scoped>
.admin-page {
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px;
  background: #f8f9fa;
  min-height: 100vh;
}

.admin-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  padding-bottom: 10px;
  border-bottom: 2px solid #eee;
}

.admin-header h2 {
  margin: 0;
  color: #2c3e50;
  font-size: 1.8em;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 15px;
}

.tabs {
  display: flex;
  gap: 10px;
  margin-bottom: 20px;
}

.tabs button {
  padding: 12px 24px;
  background: white;
  border: 2px solid #ddd;
  border-radius: 8px;
  cursor: pointer;
  font-size: 16px;
  font-weight: 500;
  transition: all 0.2s;
}

.tabs button:hover {
  border-color: #007bff;
  color: #007bff;
}

.tabs button.active {
  background: #007bff;
  color: white;
  border-color: #007bff;
}

.admin-content {
  background: white;
  border-radius: 12px;
  padding: 20px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
}
</style>