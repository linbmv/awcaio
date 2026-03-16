import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useUserStore } from './user-store'

const { apiServiceMock, authStoreMock } = vi.hoisted(() => ({
  apiServiceMock: {
    getUsers: vi.fn(),
    getGroupTabs: vi.fn(),
    getAutoCheckinConfig: vi.fn(),
    addUsers: vi.fn(),
    updateUser: vi.fn(),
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
    apiServiceMock.getGroupTabs.mockReset()
    apiServiceMock.getAutoCheckinConfig.mockReset()
    apiServiceMock.addUsers.mockReset()
    apiServiceMock.updateUser.mockReset()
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
})
