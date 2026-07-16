import { beforeEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import AdminPage from './AdminPage.vue'

const { authStoreMock } = vi.hoisted(() => ({
  authStoreMock: {
    isAuthenticated: true,
    role: 'admin',
    restoreSession: vi.fn(async () => true),
    login: vi.fn(async () => ({ role: 'admin' })),
    logout: vi.fn(),
  }
}))

vi.mock('../stores/auth-store', () => ({
  useAuthStore: () => authStoreMock,
}))

vi.mock('../composables/use-feedback', () => ({
  useFeedback: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    toast: vi.fn(),
    dismiss: vi.fn(),
    confirm: vi.fn(async () => true),
  }),
}))

vi.mock('../components/FeedbackOverlay.vue', () => ({
  default: { name: 'FeedbackOverlay', template: '<div class="feedback-overlay-stub" />' },
}))

vi.mock('../components/LoginModal.vue', () => ({
  default: {
    name: 'LoginModal',
    props: ['show'],
    template: '<div class="login-modal-stub" />',
  }
}))

vi.mock('../components/WhatsAppStatus.vue', () => ({
  default: {
    name: 'WhatsAppStatus',
    template: '<div class="whatsapp-status-stub" />',
  }
}))

vi.mock('../components/ReportSummaryPanel.vue', () => ({
  default: {
    name: 'ReportSummaryPanel',
    template: '<div class="report-panel-stub" />',
  }
}))

vi.mock('../components/MessageSenderPanel.vue', () => ({
  default: {
    name: 'MessageSenderPanel',
    template: '<div class="message-panel-stub" />',
  }
}))

vi.mock('../components/DevotionalBookImportPanel.vue', () => ({
  default: {
    name: 'DevotionalBookImportPanel',
    template: '<div class="devotional-panel-stub" />',
  }
}))

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

async function createTestRouter(initialPath = '/lh') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/lh', name: 'admin', component: AdminPage },
    ],
  })

  await router.push(initialPath)
  await router.isReady()

  return router
}

describe('AdminPage 壳层导航与深链', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    authStoreMock.isAuthenticated = true
    authStoreMock.role = 'admin'
    authStoreMock.restoreSession.mockReset().mockResolvedValue(true)
    authStoreMock.logout.mockReset()

    localStorage.clear()

    vi.stubGlobal('alert', vi.fn())
    vi.stubGlobal('requestAnimationFrame', (cb) => cb())
  })

  test('初始化优先级：query 覆盖 localStorage，localStorage 覆盖默认值', async () => {
    // 默认值（无 query / 无 storage）
    let router = await createTestRouter('/lh')
    let wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })
    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('report')

    // localStorage 覆盖默认值
    localStorage.setItem('awcaio.admin.active-section', 'message')
    router = await createTestRouter('/lh')
    wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })
    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('message')

    // query 覆盖 localStorage
    localStorage.setItem('awcaio.admin.active-section', 'message')
    router = await createTestRouter('/lh?section=devotional')
    wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })
    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('devotional')
  })

  test('联系人管理深链已停用并回落到报告汇总', async () => {
    localStorage.setItem('awcaio.admin.active-section', 'contacts')
    const router = await createTestRouter('/lh?section=contacts')
    const wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })

    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('report')
    expect(router.currentRoute.value.query.section).toBe('report')
    expect(wrapper.find('#admin-nav-contacts').exists()).toBe(false)
    expect(wrapper.find('.contacts-panel-stub').exists()).toBe(false)
  })

  test('非法 query.section 会自动回退并规范化 URL', async () => {
    const router = await createTestRouter('/lh?section=not-exists')
    const wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })

    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('report')
    expect(router.currentRoute.value.query.section).toBe('report')
  })

  test('点击侧边栏导航会写入 localStorage 并更新 query', async () => {
    const router = await createTestRouter('/lh?section=report')
    const wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })

    await flushPromises()

    await wrapper.find('#admin-nav-message').trigger('click')
    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('message')
    expect(localStorage.getItem('awcaio.admin.active-section')).toBe('message')
    expect(router.currentRoute.value.query.section).toBe('message')
  })

  test('桌面侧边栏方向键可切换分区', async () => {
    const router = await createTestRouter('/lh?section=report')
    const wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })

    await flushPromises()

    const reportButton = wrapper.find('#admin-nav-report')
    await reportButton.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('message')
    expect(router.currentRoute.value.query.section).toBe('message')
  })

  test('移动端底部切换栏方向键可切换分区', async () => {
    const router = await createTestRouter('/lh?section=report')
    const wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })

    await flushPromises()

    const reportButton = wrapper.find('#admin-mobile-nav-report')
    await reportButton.trigger('keydown', { key: 'ArrowRight' })
    await flushPromises()

    expect(wrapper.vm.activeSection).toBe('message')
    expect(router.currentRoute.value.query.section).toBe('message')
  })

  test('未认证时只显示登录模态框，不渲染管理壳层', async () => {
    authStoreMock.isAuthenticated = false
    authStoreMock.restoreSession.mockReset().mockResolvedValue(false)

    const router = await createTestRouter('/lh')
    const wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })

    await flushPromises()

    expect(wrapper.find('.admin-page').exists()).toBe(false)
    expect(wrapper.find('.skip-link').exists()).toBe(false)

    const login = wrapper.findComponent({ name: 'LoginModal' })
    expect(login.exists()).toBe(true)
    expect(login.props('show')).toBe(true)
  })

  test('点击退出按钮会清理当前会话', async () => {
    const router = await createTestRouter('/lh')
    const wrapper = mount(AdminPage, {
      global: { plugins: [router] }
    })

    await flushPromises()
    await wrapper.find('.logout-button').trigger('click')

    expect(authStoreMock.logout).toHaveBeenCalledTimes(1)
  })
})
