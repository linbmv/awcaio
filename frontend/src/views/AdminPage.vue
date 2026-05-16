<template>
  <!-- 登录模态框 -->
  <LoginModal
    :show="!canAccessAdmin"
    hint="请使用管理员或助理账号登录"
    @login="handleLogin"
  />

  <!-- 管理面板内容 - 仅在认证后显示 -->
  <div v-if="canAccessAdmin" class="admin-page">
    <!-- 跳过链接：便于键盘用户快速进入主要内容 -->
    <a href="#admin-main" class="skip-link">跳到主要内容</a>

    <div class="admin-shell">
      <header class="admin-header">
        <div class="title-section">
          <h1>管理面板</h1>
          <p class="subtitle">管理您的消息发送与报告汇总</p>
        </div>
        <div class="header-actions">
          <WhatsAppStatus />
        </div>
      </header>

      <div class="admin-layout">
        <aside class="admin-sidebar" aria-label="管理面板分区导航">
          <nav class="sidebar-nav" aria-label="管理功能导航">
            <ul class="sidebar-list">
              <li v-for="(section, index) in sections" :key="section.key" class="sidebar-item">
                <button
                  :id="section.navId"
                  type="button"
                  class="sidebar-button"
                  :class="{ active: activeSection === section.key }"
                  :aria-current="activeSection === section.key ? 'page' : undefined"
                  :tabindex="activeSection === section.key ? 0 : -1"
                  @click="activateSection(section.key)"
                  @keydown="handleSidebarKeydown($event, index)"
                >
                  <span class="sidebar-icon" aria-hidden="true">{{ section.icon }}</span>
                  <div class="sidebar-text">
                    <div class="sidebar-label">{{ section.label }}</div>
                    <div class="sidebar-desc">{{ section.description }}</div>
                  </div>
                </button>
              </li>
            </ul>
          </nav>
        </aside>

        <main id="admin-main" class="admin-main" tabindex="-1">
          <section class="admin-panel" :aria-labelledby="activeSectionMeta.panelHeadingId">
            <header class="panel-header">
              <div class="panel-heading">
                <h2
                  :id="activeSectionMeta.panelHeadingId"
                  ref="panelHeadingRef"
                  tabindex="-1"
                >
                  {{ activeSectionMeta.label }}
                </h2>
                <p class="panel-description">{{ activeSectionMeta.description }}</p>
              </div>
            </header>

            <div class="panel-body">
              <KeepAlive>
                <component :is="activeComponent" />
              </KeepAlive>
            </div>
          </section>
        </main>
      </div>

      <!-- 移动端底部切换栏 -->
      <nav class="mobile-nav" aria-label="移动端分区切换">
        <button
          v-for="(section, index) in sections"
          :key="section.key"
          :id="section.mobileNavId"
          type="button"
          class="mobile-nav-button"
          :class="{ active: activeSection === section.key }"
          :aria-current="activeSection === section.key ? 'page' : undefined"
          :tabindex="activeSection === section.key ? 0 : -1"
          @click="activateSection(section.key)"
          @keydown="handleMobileNavKeydown($event, index)"
        >
          <span class="mobile-nav-icon" aria-hidden="true">{{ section.icon }}</span>
          <span class="mobile-nav-label">{{ section.shortLabel }}</span>
        </button>
      </nav>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import LoginModal from '../components/LoginModal.vue'
import WhatsAppStatus from '../components/WhatsAppStatus.vue'
import ReportSummaryPanel from '../components/ReportSummaryPanel.vue'
import MessageSenderPanel from '../components/MessageSenderPanel.vue'
import ContactsManagementPanel from '../components/ContactsManagementPanel.vue'
import DevotionalBookImportPanel from '../components/DevotionalBookImportPanel.vue'
import { useAuthStore } from '../stores/auth-store'
import { useFeedback } from '../composables/use-feedback'
import FeedbackOverlay from '../components/FeedbackOverlay.vue'

const feedback = useFeedback()

const ADMIN_SECTION_QUERY_KEY = 'section'
const ADMIN_SECTION_STORAGE_KEY = 'awcaio.admin.active-section'
const DEFAULT_SECTION = 'report'

const sections = [
  {
    key: 'report',
    label: '报告汇总',
    shortLabel: '报告',
    icon: '📊',
    description: '查看并管理当前的读经报告、群组统计与自动识别设置',
    component: ReportSummaryPanel,
    navId: 'admin-nav-report',
    mobileNavId: 'admin-mobile-nav-report',
    panelHeadingId: 'admin-panel-heading-report'
  },
  {
    key: 'message',
    label: '消息发送',
    shortLabel: '消息',
    icon: '✉️',
    description: '手动或通过计划任务发送 WhatsApp 消息',
    component: MessageSenderPanel,
    navId: 'admin-nav-message',
    mobileNavId: 'admin-mobile-nav-message',
    panelHeadingId: 'admin-panel-heading-message'
  },
  {
    key: 'contacts',
    label: '联系人管理',
    shortLabel: '联系人',
    icon: '👥',
    description: '管理联系人、映射与统计群组配置',
    component: ContactsManagementPanel,
    navId: 'admin-nav-contacts',
    mobileNavId: 'admin-mobile-nav-contacts',
    panelHeadingId: 'admin-panel-heading-contacts'
  },
  {
    key: 'devotional',
    label: '属灵书籍',
    shortLabel: '书籍',
    icon: '📚',
    description: '导入与管理属灵书籍内容（如圣徒日历）',
    component: DevotionalBookImportPanel,
    navId: 'admin-nav-devotional',
    mobileNavId: 'admin-mobile-nav-devotional',
    panelHeadingId: 'admin-panel-heading-devotional'
  }
]

function safeGetStorageItem(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSetStorageItem(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignore
  }
}

function safeRemoveStorageItem(key) {
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

function normalizeSection(input) {
  if (!input) return null

  const value = Array.isArray(input) ? input[0] : input
  if (typeof value !== 'string') return null

  const trimmed = value.trim()
  if (!trimmed) return null

  return sections.some(section => section.key === trimmed) ? trimmed : null
}

function resolveStoredSection() {
  return normalizeSection(safeGetStorageItem(ADMIN_SECTION_STORAGE_KEY))
}

function resolveInitialSection(routeSection) {
  const fromQuery = normalizeSection(routeSection)
  if (fromQuery) return fromQuery

  const fromStorage = resolveStoredSection()
  if (fromStorage) return fromStorage

  return DEFAULT_SECTION
}

async function syncRouteSection(sectionKey, mode = 'replace') {
  const current = normalizeSection(route.query?.[ADMIN_SECTION_QUERY_KEY])
  if (current === sectionKey) return

  const nextQuery = {
    ...route.query,
    [ADMIN_SECTION_QUERY_KEY]: sectionKey
  }

  try {
    if (mode === 'push') {
      await router.push({ query: nextQuery })
    } else {
      await router.replace({ query: nextQuery })
    }
  } catch {
    // ignore
  }
}

async function activateSection(sectionKey, { syncRoute = true, routeMode = 'push', focusHeading = true } = {}) {
  const normalized = normalizeSection(sectionKey)
  if (!normalized) return

  const changed = activeSection.value !== normalized
  activeSection.value = normalized
  safeSetStorageItem(ADMIN_SECTION_STORAGE_KEY, normalized)

  if (syncRoute) {
    await syncRouteSection(normalized, routeMode)
  }

  if (changed && focusHeading) {
    await nextTick()
    panelHeadingRef.value?.focus()
  }
}

function focusSectionTrigger(triggerId) {
  requestAnimationFrame(() => {
    document.getElementById(triggerId)?.focus()
  })
}

function handleSectionKeydown(event, currentIndex, triggerIdKey) {
  const total = sections.length
  if (total <= 1) return

  const key = event.key
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) {
    return
  }

  event.preventDefault()

  let nextIndex = currentIndex

  if (key === 'ArrowDown' || key === 'ArrowRight') {
    nextIndex = (currentIndex + 1) % total
  } else if (key === 'ArrowUp' || key === 'ArrowLeft') {
    nextIndex = (currentIndex - 1 + total) % total
  } else if (key === 'Home') {
    nextIndex = 0
  } else if (key === 'End') {
    nextIndex = total - 1
  }

  const nextSection = sections[nextIndex]
  activateSection(nextSection.key, { focusHeading: false })
  focusSectionTrigger(nextSection[triggerIdKey])
}

function handleSidebarKeydown(event, currentIndex) {
  handleSectionKeydown(event, currentIndex, 'navId')
}

function handleMobileNavKeydown(event, currentIndex) {
  handleSectionKeydown(event, currentIndex, 'mobileNavId')
}

const authStore = useAuthStore()
const route = useRoute()
const router = useRouter()

const isAuthenticated = computed(() => authStore.isAuthenticated)
const canAccessAdmin = computed(() => isAuthenticated.value && ['admin', 'assistant'].includes(authStore.role))
const panelHeadingRef = ref(null)

const activeSection = ref(resolveInitialSection(route.query?.[ADMIN_SECTION_QUERY_KEY]))
const activeSectionMeta = computed(() => sections.find(s => s.key === activeSection.value) || sections[0])
const activeComponent = computed(() => activeSectionMeta.value.component)

watch(
  () => route.query?.[ADMIN_SECTION_QUERY_KEY],
  (value) => {
    const normalized = normalizeSection(value)

    if (normalized) {
      if (normalized !== activeSection.value) {
        activateSection(normalized, { syncRoute: false })
      }
      return
    }

    const fallback = resolveStoredSection() || DEFAULT_SECTION
    activateSection(fallback, { syncRoute: true, routeMode: 'replace', focusHeading: false })
  }
)

// 检查本地存储的密码并迁移到 token
onMounted(async () => {
  const legacyPassword = safeGetStorageItem('appPassword')
  if (legacyPassword) {
    safeRemoveStorageItem('appPassword')
    console.warn('已移除 legacy appPassword，系统已升级为 token 认证')
  }

  await authStore.restoreSession()

  // 确保 URL 永远可深链（无 query 或非法 query 时做规范化）
  activateSection(activeSection.value, { syncRoute: true, routeMode: 'replace', focusHeading: false })
})

// 登录处理
async function handleLogin(inputPassword) {
  try {
    await authStore.login(inputPassword)
  } catch (error) {
    if (error.response?.status === 401) {
      feedback.error('密码错误，请重试')
    } else {
      feedback.error('登录失败，请稍后再试')
    }
    throw error
  }
}
</script>

<style scoped>
.skip-link {
  position: absolute;
  top: -100px;
  left: 1rem;
  background: #2563eb;
  color: white;
  padding: 0.75rem 1.25rem;
  border-radius: 0.5rem;
  z-index: 9999;
  transition: top 0.2s ease;
  font-weight: 600;
  text-decoration: none;
}

.skip-link:focus {
  top: 1rem;
}

.admin-page {
  min-height: 100vh;
  background: linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%);
  color: #1e293b;
  padding: 2rem 1rem;
}

.admin-shell {
  max-width: 1200px;
  margin: 0 auto;
}

.admin-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 1rem;
  margin-bottom: 1.5rem;
}

.admin-header h1 {
  margin: 0;
  color: #0f172a;
  font-size: 1.875rem;
  font-weight: 800;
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

.admin-layout {
  display: grid;
  grid-template-columns: 260px 1fr;
  gap: 1.5rem;
  align-items: start;
}

.admin-sidebar {
  position: sticky;
  top: 2rem;
}

.sidebar-nav {
  background: white;
  border-radius: 1rem;
  padding: 0.5rem;
  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.08), 0 2px 4px -2px rgba(0, 0, 0, 0.06);
  border: 1px solid #f1f5f9;
}

.sidebar-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.sidebar-button {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.75rem;
  border: none;
  background: transparent;
  border-radius: 0.75rem;
  cursor: pointer;
  text-align: left;
  color: #334155;
  transition: background 0.15s ease, color 0.15s ease;
}

.sidebar-button:hover {
  background: #f1f5f9;
}

.sidebar-button.active {
  background: #eff6ff;
  color: #2563eb;
}

.sidebar-icon {
  font-size: 1.25rem;
  line-height: 1.25rem;
  margin-top: 0.125rem;
}

.sidebar-text {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  min-width: 0;
}

.sidebar-label {
  font-weight: 700;
  font-size: 0.9375rem;
  line-height: 1.2;
}

.sidebar-desc {
  font-size: 0.75rem;
  line-height: 1.2;
  color: #64748b;
}

.admin-main {
  min-width: 0;
  outline: none;
}

.admin-panel {
  background: white;
  border-radius: 1rem;
  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.08), 0 2px 4px -2px rgba(0, 0, 0, 0.06);
  border: 1px solid #f1f5f9;
}

.panel-header {
  padding: 1.5rem 1.5rem 0.75rem;
  border-bottom: 1px solid #f1f5f9;
}

.panel-header h2 {
  margin: 0;
  color: #0f172a;
  font-size: 1.25rem;
  font-weight: 800;
  letter-spacing: -0.02em;
  outline: none;
}

.panel-description {
  margin: 0.5rem 0 0;
  color: #64748b;
  font-size: 0.9375rem;
}

.panel-body {
  padding: 1.5rem;
}

.mobile-nav {
  display: none;
}

@media (max-width: 900px) {
  .admin-layout {
    grid-template-columns: 220px 1fr;
  }

  .sidebar-desc {
    display: none;
  }
}

@media (max-width: 768px) {
  .admin-page {
    padding-bottom: calc(2rem + 4.75rem);
  }

  .admin-header {
    align-items: center;
  }

  .subtitle {
    display: none;
  }

  .admin-layout {
    grid-template-columns: 1fr;
  }

  .admin-sidebar {
    display: none;
  }

  .panel-header {
    padding: 1.25rem 1.25rem 0.75rem;
  }

  .panel-body {
    padding: 1.25rem;
  }

  .mobile-nav {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.25rem;

    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;

    background: white;
    border-top: 1px solid #e2e8f0;
    padding: 0.5rem 0.5rem calc(0.5rem + env(safe-area-inset-bottom));
    z-index: 100;
  }

  .mobile-nav-button {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;

    border: none;
    background: transparent;
    color: #64748b;
    padding: 0.5rem 0.25rem;
    border-radius: 0.75rem;
  }

  .mobile-nav-button.active {
    color: #2563eb;
    background: #eff6ff;
  }

  .mobile-nav-icon {
    font-size: 1.25rem;
    line-height: 1.25rem;
  }

  .mobile-nav-label {
    font-size: 0.75rem;
    font-weight: 700;
  }
}
</style>
