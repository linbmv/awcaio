import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useUserStore } from './user-store'

const { apiServiceMock, authStoreMock } = vi.hoisted(() => ({
  apiServiceMock: {
    getUsers: vi.fn(),
    getUser: vi.fn(),
    getGroupTabs: vi.fn(),
    getAutoCheckinConfig: vi.fn(),
    addUsers: vi.fn(),
    updateUser: vi.fn(),
    executeReadingStateCommand: vi.fn(),
    executeReadingStateBatch: vi.fn(),
    acceptCurrentReadingState: vi.fn(),
    deleteUser: vi.fn(),
    sendStatistics: vi.fn()
  },
  authStoreMock: {
    role: 'admin'
  }
}))

vi.mock('../services/api', () => ({
  default: apiServiceMock
}))

vi.mock('./auth-store', () => ({
  useAuthStore: () => authStoreMock
}))

describe('useUserStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    authStoreMock.role = 'admin'
    apiServiceMock.getUsers.mockReset()
    apiServiceMock.getUser.mockReset()
    apiServiceMock.getGroupTabs.mockReset()
    apiServiceMock.getAutoCheckinConfig.mockReset()
    apiServiceMock.addUsers.mockReset()
    apiServiceMock.updateUser.mockReset()
    apiServiceMock.executeReadingStateCommand.mockReset()
    apiServiceMock.executeReadingStateBatch.mockReset()
    apiServiceMock.acceptCurrentReadingState.mockReset()
    apiServiceMock.deleteUser.mockReset()
    apiServiceMock.sendStatistics.mockReset()
  })

  test('fetchGroupTabs 在 monitoredGroups 为空时清空旧群组状态', async () => {
    const store = useUserStore()
    store.groupTabs = [{ groupId: 'legacy@g.us', groupName: '旧群组' }]
    store.userGroupMap = { 'user-1': ['legacy@g.us'] }
    store.groupColors = { 'legacy@g.us': '#94a3b8' }
    store.setActiveGroup('legacy@g.us')

    apiServiceMock.getGroupTabs.mockResolvedValue({
      data: {
        groups: [{ groupId: 'g1@g.us', groupName: '群组一' }],
        userGroupMap: { 'user-1': ['g1@g.us'] },
        groupColors: { 'g1@g.us': '#2563eb' }
      }
    })
    apiServiceMock.getAutoCheckinConfig.mockResolvedValue({
      data: {
        config: {
          monitoredGroups: []
        }
      }
    })

    await store.fetchGroupTabs()

    expect(store.groupTabs).toEqual([])
    expect(store.userGroupMap).toEqual({})
    expect(store.groupColors).toEqual({})
    expect(store.activeGroupId).toBe('')
  })

  test('fetchGroupTabs 只保留 monitoredGroups 白名单内的群组映射与颜色，并默认切到首个监控群组', async () => {
    const store = useUserStore()
    store.setActiveGroup('g4@g.us')

    apiServiceMock.getGroupTabs.mockResolvedValue({
      data: {
        groups: [
          { groupId: 'g1@g.us', groupName: '群组一' },
          { groupId: 'g2@g.us', groupName: '群组二' },
          { groupId: 'g4@g.us', groupName: '群组四' }
        ],
        userGroupMap: {
          'user-1': ['g1@g.us', 'g4@g.us'],
          'user-2': ['g2@g.us'],
          'user-3': []
        },
        groupColors: {
          'g1@g.us': '#a855f7',
          'g2@g.us': '#2563eb',
          'g4@g.us': '#94a3b8'
        }
      }
    })
    apiServiceMock.getAutoCheckinConfig.mockResolvedValue({
      data: {
        config: {
          monitoredGroups: [' g1@g.us ', 'g2@g.us']
        }
      }
    })

    await store.fetchGroupTabs()

    expect(store.groupTabs).toEqual([
      { groupId: 'g1@g.us', groupName: '群组一' },
      { groupId: 'g2@g.us', groupName: '群组二' }
    ])
    expect(store.userGroupMap).toEqual({
      'user-1': ['g1@g.us'],
      'user-2': ['g2@g.us'],
      'user-3': []
    })
    expect(store.groupColors).toEqual({
      'g1@g.us': '#a855f7',
      'g2@g.us': '#2563eb'
    })
    expect(store.activeGroupId).toBe('g1@g.us')
  })

  test('fetchGroupTabs 超过 3 个 monitoredGroups 时只保留前 3 个', async () => {
    const store = useUserStore()

    apiServiceMock.getGroupTabs.mockResolvedValue({
      data: {
        groups: [
          { groupId: 'g1@g.us', groupName: '群组一' },
          { groupId: 'g2@g.us', groupName: '群组二' },
          { groupId: 'g3@g.us', groupName: '群组三' },
          { groupId: 'g4@g.us', groupName: '群组四' },
          { groupId: 'g5@g.us', groupName: '群组五' }
        ],
        userGroupMap: {
          'user-1': ['g1@g.us', 'g4@g.us', 'g5@g.us'],
          'user-2': ['g2@g.us', 'g3@g.us']
        },
        groupColors: {
          'g1@g.us': '#a855f7',
          'g2@g.us': '#2563eb',
          'g3@g.us': '#16a34a',
          'g4@g.us': '#94a3b8',
          'g5@g.us': '#dc2626'
        }
      }
    })
    apiServiceMock.getAutoCheckinConfig.mockResolvedValue({
      data: {
        config: {
          monitoredGroups: ['g1@g.us', 'g2@g.us', 'g3@g.us', 'g4@g.us', 'g5@g.us']
        }
      }
    })

    await store.fetchGroupTabs()

    // 只保留前 3 个
    expect(store.groupTabs).toEqual([
      { groupId: 'g1@g.us', groupName: '群组一' },
      { groupId: 'g2@g.us', groupName: '群组二' },
      { groupId: 'g3@g.us', groupName: '群组三' }
    ])
    // userGroupMap 也只保留前 3 个群组的映射
    expect(store.userGroupMap).toEqual({
      'user-1': ['g1@g.us'],
      'user-2': ['g2@g.us', 'g3@g.us']
    })
    expect(store.groupColors).toEqual({
      'g1@g.us': '#a855f7',
      'g2@g.us': '#2563eb',
      'g3@g.us': '#16a34a'
    })
  })

  test('markUserAsReadToday 走正式状态裁定接口', async () => {
    const store = useUserStore()
    apiServiceMock.executeReadingStateCommand.mockResolvedValue({ data: { success: true } })
    apiServiceMock.getUsers.mockResolvedValue({ data: [] })
    apiServiceMock.getGroupTabs.mockResolvedValue({ data: { groups: [] } })
    apiServiceMock.getAutoCheckinConfig.mockResolvedValue({ data: { config: { monitoredGroups: [] } } })

    await store.markUserAsReadToday('u-1')

    expect(apiServiceMock.executeReadingStateCommand).toHaveBeenCalledWith({
      userId: 'u-1',
      action: 'mark_read',
      source: 'admin_card',
    })
  })

  test('setUserUnreadDays 走正式状态裁定接口', async () => {
    const store = useUserStore()
    apiServiceMock.executeReadingStateCommand.mockResolvedValue({ data: { success: true } })
    apiServiceMock.getUsers.mockResolvedValue({ data: [] })
    apiServiceMock.getGroupTabs.mockResolvedValue({ data: { groups: [] } })
    apiServiceMock.getAutoCheckinConfig.mockResolvedValue({ data: { config: { monitoredGroups: [] } } })

    await store.setUserUnreadDays('u-2', 3)

    expect(apiServiceMock.executeReadingStateCommand).toHaveBeenCalledWith({
      userId: 'u-2',
      action: 'set_unread_days',
      payload: { unreadDays: 3 },
      source: 'admin_card',
    })
  })

  test('fetchUserById 会增量更新单个用户快照', async () => {
    const store = useUserStore()
    store.users = [{ id: 'u-1', name: '旧状态', isRead: false, unreadDays: 1, frozen: false }]
    apiServiceMock.getUser.mockResolvedValue({
      data: { id: 'u-1', name: '新状态', isRead: true, unreadDays: 0, frozen: false },
    })

    await store.fetchUserById('u-1')

    expect(apiServiceMock.getUser).toHaveBeenCalledWith('u-1')
    expect(store.users).toEqual([
      { id: 'u-1', name: '新状态', isRead: true, unreadDays: 0, frozen: false },
    ])
  })

  test('acceptCurrentState 走接受当前状态接口', async () => {
    const store = useUserStore()
    apiServiceMock.acceptCurrentReadingState.mockResolvedValue({ data: { success: true } })
    apiServiceMock.getUsers.mockResolvedValue({ data: [] })
    apiServiceMock.getGroupTabs.mockResolvedValue({ data: { groups: [] } })
    apiServiceMock.getAutoCheckinConfig.mockResolvedValue({ data: { config: { monitoredGroups: [] } } })

    await store.acceptCurrentState('u-3', '2026-04-23')

    expect(apiServiceMock.acceptCurrentReadingState).toHaveBeenCalledWith('u-3', '2026-04-23')
  })
})
