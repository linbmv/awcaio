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
import apiService from '../services/api'

// 状态
const isAuthenticated = ref(false)
// ⚠️ 安全警告：密码明文存储在 localStorage 存在安全风险
// TODO: 改为服务端颁发短期 token，只缓存 token
const storedPassword = ref(localStorage.getItem('appPassword') || '')
const activeTab = ref('report')

// 检查本地存储的密码
onMounted(async () => {
  const savedPassword = localStorage.getItem('appPassword')
  if (savedPassword) {
    const isValid = await verifyPassword(savedPassword)
    if (isValid) {
      isAuthenticated.value = true
      storedPassword.value = savedPassword
    } else {
      localStorage.removeItem('appPassword')
    }
  }
})

// 登录处理
async function handleLogin(inputPassword) {
  const isValid = await verifyPassword(inputPassword)
  if (isValid) {
    // ⚠️ 安全警告：明文存储密码，建议改为 token 机制
    localStorage.setItem('appPassword', inputPassword)
    isAuthenticated.value = true
    storedPassword.value = inputPassword
  } else {
    alert('密码错误，请重试')
  }
}

// 验证密码
async function verifyPassword(password) {
  try {
    const response = await apiService.verifyPassword(password)
    return response.data.valid
  } catch (error) {
    console.error('密码验证失败:', error)
    return false
  }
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