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
      <router-link to="/message-sender" class="message-sender-link">
        ✉️ 消息发送
      </router-link>
    </div>

    <div class="admin-content">
      <!-- 选项卡导航 -->
      <div class="tab-nav">
        <button
          :class="['tab-btn', { active: activeTab === 'whatsapp' }]"
          @click="activeTab = 'whatsapp'"
        >
          WhatsApp
        </button>
        <button
          :class="['tab-btn', { active: activeTab === 'scheduled' }]"
          @click="activeTab = 'scheduled'"
        >
          消息管理
        </button>
        <button
          :class="['tab-btn', { active: activeTab === 'reading' }]"
          @click="activeTab = 'reading'"
        >
          报告汇总
        </button>
      </div>

      <!-- WhatsApp管理面板 -->
      <WhatsAppPanel v-if="activeTab === 'whatsapp'" />

      <!-- 消息管理面板 -->
      <ScheduledMessagesPanel v-if="activeTab === 'scheduled'" :adminSecret="storedPassword" />

      <!-- 报告汇总面板 -->
      <ReportSummaryPanel v-if="activeTab === 'reading'" />
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import LoginModal from '../components/LoginModal.vue'
import WhatsAppPanel from '../components/WhatsAppPanel.vue'
import ScheduledMessagesPanel from '../components/ScheduledMessagesPanel.vue'
import ReportSummaryPanel from '../components/ReportSummaryPanel.vue'
import apiService from '../services/api'

// 状态
const activeTab = ref('whatsapp')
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

/* 选项卡导航 */
.tab-nav {
  display: flex;
  border-bottom: 2px solid #eee;
  margin-bottom: 20px;
}

.tab-btn {
  flex: 1;
  padding: 12px 20px;
  border: none;
  background: none;
  color: #666;
  font-size: 14px;
  cursor: pointer;
  transition: all 0.3s ease;
  border-bottom: 3px solid transparent;
}

.tab-btn:hover {
  background: #f8f9fa;
  color: #2c3e50;
}

.tab-btn.active {
  color: #3498db;
  border-bottom-color: #3498db;
  background: #f8f9fa;
}

.control-bar {
  display: flex;
  gap: 8px;
  padding: 12px 0;
  margin-bottom: 20px;
  border-bottom: 1px solid #eee;
}
.ctrl-btn {
  padding: 8px 16px;
  border: none;
  background: #6c757d;
  color: #fff;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
}
.ctrl-btn:hover {
  background: #5a6268;
}
</style>