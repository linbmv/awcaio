import { computed, onMounted, watch } from 'vue'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import UserCard from '../components/UserCard.vue'
import { useUserStore } from '../stores/user-store'
import { useCheckinLiveStore } from '../stores/checkin-live-store'

const { apiServiceMock, subscribeMock } = vi.hoisted(() => ({
  apiServiceMock: {
    getUsers: vi.fn(),
    getGroupTabs: vi.fn(),
    getAutoCheckinConfig: vi.fn(),
  },
  subscribeMock: vi.fn(),
}))

vi.mock('../services/api', () => ({
  default: apiServiceMock,
  getAuthHeaders: () => ({ Authorization: 'Bearer test-token' }),
}))

vi.mock('../services/checkin-live-sync', () => ({
  subscribeCheckinLiveEvents: (listener) => subscribeMock(listener),
}))

vi.mock('../stores/auth-store', () => ({
  useAuthStore: () => ({
    role: 'admin',
    isAuthenticated: true,
  }),
}))

const Harness = {
  components: { UserCard },
  setup() {
    const userStore = useUserStore()
    const liveStore = useCheckinLiveStore()
    const currentUser = computed(() => userStore.users[0] || null)
    const readCount = computed(() => userStore.users.filter(user => user.isRead && !user.frozen).length)

    async function refreshUsers() {
      await userStore.fetchUsers()
    }

    onMounted(async () => {
      await refreshUsers()
      liveStore.retain()
    })

    watch(() => liveStore.versions.users, async (next, previous) => {
      if (next === previous) return
      await refreshUsers()
    })

    return { currentUser, readCount }
  },
  template: `
    <div>
      <UserCard v-if="currentUser" :user="currentUser" />
      <div class="stats-text">已读 {{ readCount }}</div>
    </div>
  `,
}

describe('devotional live sync e2e', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    apiServiceMock.getGroupTabs.mockResolvedValue({ data: { groups: [] } })
    apiServiceMock.getAutoCheckinConfig.mockResolvedValue({ data: { config: { monitoredGroups: [] } } })
    subscribeMock.mockReset().mockImplementation(() => () => {})
  })

  test('WhatsApp 来消息后卡片会实时变绿', async () => {
    let listener = null
    subscribeMock.mockImplementation(fn => {
      listener = fn
      return () => {}
    })
    apiServiceMock.getUsers
      .mockResolvedValueOnce({
        data: [{ id: 'u1', name: '敏姜', isRead: false, unreadDays: 1, frozen: false, readingStateMeta: { semanticLabel: '人工裁定', semanticKey: 'manual_decision' } }],
      })
      .mockResolvedValueOnce({
        data: [{ id: 'u1', name: '敏姜', isRead: true, unreadDays: 0, frozen: false, readingStateMeta: { semanticLabel: '记录回算', semanticKey: 'record_recomputed' } }],
      })

    const wrapper = mount(Harness)
    await flushPromises()

    listener({ type: 'user_state_recomputed' })
    await flushPromises()

    expect(wrapper.find('.user-card').classes()).toContain('read')
    expect(wrapper.find('.unread-badge').exists()).toBe(false)
    expect(wrapper.text()).toContain('已读 1')
  })

  test('冻结用户恢复打卡后会实时解冻并转为已读', async () => {
    let listener = null
    subscribeMock.mockImplementation(fn => {
      listener = fn
      return () => {}
    })
    apiServiceMock.getUsers
      .mockResolvedValueOnce({
        data: [{ id: 'u2', name: '王华', isRead: false, unreadDays: 7, frozen: true, readingStateMeta: { semanticLabel: '人工冻结', semanticKey: 'manual_freeze' } }],
      })
      .mockResolvedValueOnce({
        data: [{ id: 'u2', name: '王华', isRead: true, unreadDays: 0, frozen: false, readingStateMeta: { semanticLabel: '记录回算', semanticKey: 'record_recomputed' } }],
      })

    const wrapper = mount(Harness)
    await flushPromises()

    listener({ type: 'reading_state_command_applied' })
    await flushPromises()

    expect(wrapper.find('.user-card').classes()).toContain('read')
    expect(wrapper.find('.user-card').classes()).not.toContain('frozen')
  })

  test('管理员在卡片区域终裁后卡片与统计会一起实时更新', async () => {
    let listener = null
    subscribeMock.mockImplementation(fn => {
      listener = fn
      return () => {}
    })
    apiServiceMock.getUsers
      .mockResolvedValueOnce({
        data: [{ id: 'u3', name: '周莹莹', isRead: false, unreadDays: 1, frozen: false, readingStateMeta: { semanticLabel: '人工裁定', semanticKey: 'manual_decision' } }],
      })
      .mockResolvedValueOnce({
        data: [{ id: 'u3', name: '周莹莹', isRead: true, unreadDays: 0, frozen: false, readingStateMeta: { semanticLabel: '人工审核入账', semanticKey: 'audit_confirmed' } }],
      })

    const wrapper = mount(Harness)
    await flushPromises()

    listener({ type: 'reading_state_command_applied', userId: 'u3' })
    await flushPromises()

    expect(wrapper.find('.user-card').classes()).toContain('read')
    expect(wrapper.find('.unread-badge').exists()).toBe(false)
    expect(wrapper.text()).toContain('已读 1')
  })
})
