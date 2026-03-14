<template>
  <!-- 登录模态框 -->
  <LoginModal
    :show="!isAuthenticated"
    @login="handleLogin"
  />

  <!-- 管理面板内容 - 仅在认证后显示 -->
  <div v-if="isAuthenticated" class="admin-page">
    <div class="admin-container">
      <header class="admin-header">
        <div class="title-section">
          <h2>管理面板</h2>
          <p class="subtitle">管理您的消息发送与报告汇总</p>
        </div>
        <div class="header-actions">
          <WhatsAppStatus />
        </div>
      </header>

      <!-- 标签页导航 -->
      <nav class="tabs-nav" aria-label="管理面板标签页导航">
        <div class="tabs" role="tablist" aria-label="管理面板标签页">
          <button
            id="tab-report"
            role="tab"
            :aria-selected="activeTab === 'report'"
            aria-controls="tabpanel-admin"
            :tabindex="activeTab === 'report' ? 0 : -1"
            @click="activateTab('report')"
            @keydown="handleTabKeydown($event, 'report')"
            :class="{ active: activeTab === 'report' }"
          >
            <span class="icon" aria-hidden="true">📊</span> 报告汇总
          </button>
          <button
            id="tab-message"
            role="tab"
            :aria-selected="activeTab === 'message'"
            aria-controls="tabpanel-admin"
            :tabindex="activeTab === 'message' ? 0 : -1"
            @click="activateTab('message')"
            @keydown="handleTabKeydown($event, 'message')"
            :class="{ active: activeTab === 'message' }"
          >
            <span class="icon" aria-hidden="true">✉️</span> 消息发送
          </button>
          <button
            id="tab-contacts"
            role="tab"
            :aria-selected="activeTab === 'contacts'"
            aria-controls="tabpanel-admin"
            :tabindex="activeTab === 'contacts' ? 0 : -1"
            @click="activateTab('contacts')"
            @keydown="handleTabKeydown($event, 'contacts')"
            :class="{ active: activeTab === 'contacts' }"
          >
            <span class="icon" aria-hidden="true">👥</span> 联系人管理
          </button>
          <button
            id="tab-devotional"
            role="tab"
            :aria-selected="activeTab === 'devotional'"
            aria-controls="tabpanel-admin"
            :tabindex="activeTab === 'devotional' ? 0 : -1"
            @click="activateTab('devotional')"
            @keydown="handleTabKeydown($event, 'devotional')"
            :class="{ active: activeTab === 'devotional' }"
          >
            <span class="icon" aria-hidden="true">属</span> 属灵书籍
          </button>
        </div>
      </nav>

      <main
        id="tabpanel-admin"
        class="admin-content"
        role="tabpanel"
        :aria-labelledby="activeTabId"
      >
        <KeepAlive>
          <component :is="activeComponent" />
        </KeepAlive>
      </main>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import LoginModal from '../components/LoginModal.vue'
import WhatsAppStatus from '../components/WhatsAppStatus.vue'
import ReportSummaryPanel from '../components/ReportSummaryPanel.vue'
import MessageSenderPanel from '../components/MessageSenderPanel.vue'
import ContactsManagementPanel from '../components/ContactsManagementPanel.vue'
import DevotionalBookImportPanel from '../components/DevotionalBookImportPanel.vue'
import { useAuthStore } from '../stores/auth-store'

// 状态
const authStore = useAuthStore()
const isAuthenticated = computed(() => authStore.isAuthenticated)
const activeTab = ref('report')

const tabOrder = ['report', 'message', 'contacts', 'devotional']
const tabIdMap = {
  report: 'tab-report',
  message: 'tab-message',
  contacts: 'tab-contacts',
  devotional: 'tab-devotional'
}

const activeTabId = computed(() => tabIdMap[activeTab.value] || 'tab-report')
const activeComponent = computed(() => {
  if (activeTab.value === 'message') return MessageSenderPanel
  if (activeTab.value === 'contacts') return ContactsManagementPanel
  if (activeTab.value === 'devotional') return DevotionalBookImportPanel
  return ReportSummaryPanel
})

function activateTab(tab) {
  if (!tabOrder.includes(tab)) return
  activeTab.value = tab
}

function handleTabKeydown(event, currentTab) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
    return
  }

  event.preventDefault()

  const currentIndex = tabOrder.indexOf(currentTab)
  if (currentIndex === -1) return

  const delta = event.key === 'ArrowRight' ? 1 : -1
  const nextIndex = (currentIndex + delta + tabOrder.length) % tabOrder.length
  const nextTab = tabOrder[nextIndex]

  activateTab(nextTab)

  requestAnimationFrame(() => {
    document.getElementById(tabIdMap[nextTab])?.focus()
  })
}

// 检查本地存储的密码并迁移到 token
onMounted(async () => {
  const legacyPassword = localStorage.getItem('appPassword')
  if (legacyPassword) {
    localStorage.removeItem('appPassword')
    console.warn('已移除 legacy appPassword，系统已升级为 token 认证')
  }
  await authStore.restoreSession()
})

// 登录处理
async function handleLogin(inputPassword) {
  try {
    await authStore.login(inputPassword)
  } catch (error) {
    if (error.response?.status === 401) {
      alert('密码错误，请重试')
    } else {
      alert('登录失败，请稍后再试')
    }
    throw error
  }
}

</script>

<style scoped>
.admin-page {
  min-height: 100vh;
  background: linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%);
  color: #1e293b;
  padding: 2rem 1rem;
}

.admin-container {
  max-width: 1100px;
  margin: 0 auto;
}

.admin-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  margin-bottom: 2rem;
}

.admin-header h2 {
  margin: 0;
  color: #0f172a;
  font-size: 1.875rem;
  font-weight: 700;
  letter-spacing: -0.025em;
}

.subtitle {
  margin: 0.25rem 0 0;
  color: #64748b;
  font-size: 0.9375rem;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.tabs-nav {
  margin-bottom: 1.5rem;
}

.tabs {
  display: flex;
  background: #f1f5f9;
  padding: 0.25rem;
  border-radius: 0.75rem;
  width: fit-content;
}

.tabs button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.625rem 1.5rem;
  background: transparent;
  border: none;
  border-radius: 0.625rem;
  cursor: pointer;
  font-size: 0.9375rem;
  font-weight: 600;
  color: #64748b;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.tabs button:hover {
  color: #334155;
}

.tabs button.active {
  background: white;
  color: #2563eb;
  box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.1), 0 1px 2px -1px rgba(0, 0, 0, 0.1);
}

.icon {
  font-size: 1.1em;
}

.admin-content {
  background: white;
  border-radius: 1rem;
  padding: 1.5rem;
  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);
  border: 1px solid #f1f5f9;
}

@media (max-width: 640px) {
  .admin-header {
    flex-direction: row;
    align-items: center;
  }

  .subtitle {
    display: none;
  }

  .tabs {
    width: 100%;
  }

  .tabs button {
    flex: 1;
    justify-content: center;
    padding: 0.625rem 0.5rem;
  }
}
</style>