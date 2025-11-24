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
        <router-link to="/message-sender" class="message-sender-link">
          ✉️ 消息发送
        </router-link>
      </div>
    </div>

    <div class="admin-content">
      <!-- 报告汇总面板 -->
      <ReportSummaryPanel />
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import LoginModal from '../components/LoginModal.vue'
import WhatsAppStatus from '../components/WhatsAppStatus.vue'
import ReportSummaryPanel from '../components/ReportSummaryPanel.vue'
import apiService from '../services/api'

// 状态
const isAuthenticated = ref(false)
const storedPassword = ref(localStorage.getItem('appPassword') || '')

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

.message-sender-link {
  padding: 10px 20px;
  background: #007bff;
  color: white;
  text-decoration: none;
  border-radius: 5px;
  font-weight: bold;
  transition: background 0.2s;
}

.message-sender-link:hover {
  background: #0056b3;
}

.admin-content {
  background: white;
  border-radius: 12px;
  padding: 20px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
}
</style>