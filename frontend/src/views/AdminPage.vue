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
          <button
            type="button"
            class="logout-button"
            title="退出登录"
            aria-label="退出登录"
            @click="handleLogout"
          >
            <i class="fas fa-sign-out-alt" aria-hidden="true"></i>
          </button>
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

function handleLogout() {
  authStore.logout()
}
</script>

<style scoped src="./AdminPage.scoped.css"></style>
