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
    deleteUser: vi.fn()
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

function mockGroupApis({
  groups = [],
  userGroupMap = {},
  groupColors = {},
  monitoredGroups = []
} = {}) {
  apiServiceMock.getGroupTabs.mockResolvedValue({
    data: { groups, userGroupMap, groupColors, ungroupedUserIds: [] }
  })
  apiServiceMock.getAutoCheckinConfig.mockResolvedValue({
    data: { config: { monitoredGroups } }
  })
}

describe('useUserStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    authStoreMock.role = 'admin'
    Object.values(apiServiceMock).forEach(fn => fn.mockReset())
  })

  test('fetchGroupTabs ? monitoredGroups ??????????', async () => {
    const store = useUserStore()
    store.groupTabs = [{ groupId: 'legacy@g.us', groupName: '???' }]
    store.userGroupMap = { 'user-1': ['legacy@g.us'] }
    store.groupColors = { 'legacy@g.us': '#94a3b8' }
    store.setActiveGroup('legacy@g.us')

    mockGroupApis({
      groups: [{ groupId: 'g1@g.us', groupName: '???' }],
      userGroupMap: { 'user-1': ['g1@g.us'] },
      groupColors: { 'g1@g.us': '#2563eb' },
      monitoredGroups: []
    })

    await store.fetchGroupTabs()

    expect(store.groupTabs).toEqual([])
    expect(store.userGroupMap).toEqual({})
    expect(store.groupColors).toEqual({})
    expect(store.activeGroupId).toBe('')
  })

  test('fetchGroupTabs ??? monitoredGroups ?????????', async () => {
    const store = useUserStore()
    store.setActiveGroup('g4@g.us')

    mockGroupApis({
      groups: [
        { groupId: 'g1@g.us', groupName: '???' },
        { groupId: 'g2@g.us', groupName: '???' },
        { groupId: 'g4@g.us', groupName: '???' }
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
      },
      monitoredGroups: [' g1@g.us ', 'g2@g.us']
    })

    await store.fetchGroupTabs()

    expect(store.groupTabs).toEqual([
      { groupId: 'g1@g.us', groupName: '???' },
      { groupId: 'g2@g.us', groupName: '???' }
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
    expect(store.activeGroupId).toBe('')
  })

  test('fetchGroupTabs keeps all monitored groups', async () => {
    const store = useUserStore()

    mockGroupApis({
      groups: [
        { groupId: 'g1@g.us', groupName: '???' },
        { groupId: 'g2@g.us', groupName: '???' },
        { groupId: 'g3@g.us', groupName: '???' },
        { groupId: 'g4@g.us', groupName: '???' }
      ],
      userGroupMap: {
        'user-1': ['g1@g.us', 'g4@g.us'],
        'user-2': ['g2@g.us', 'g3@g.us']
      },
      groupColors: {
        'g1@g.us': '#a855f7',
        'g2@g.us': '#2563eb',
        'g3@g.us': '#16a34a',
        'g4@g.us': '#94a3b8'
      },
      monitoredGroups: ['g1@g.us', 'g2@g.us', 'g3@g.us', 'g4@g.us']
    })

    await store.fetchGroupTabs()

    expect(store.groupTabs).toEqual([
      { groupId: 'g1@g.us', groupName: '???' },
      { groupId: 'g2@g.us', groupName: '???' },
      { groupId: 'g3@g.us', groupName: '???' },
      { groupId: 'g4@g.us', groupName: '???' }
    ])
    expect(store.userGroupMap).toEqual({
      'user-1': ['g1@g.us', 'g4@g.us'],
      'user-2': ['g2@g.us', 'g3@g.us']
    })
    expect(store.groupColors).toEqual({
      'g1@g.us': '#a855f7',
      'g2@g.us': '#2563eb',
      'g3@g.us': '#16a34a',
      'g4@g.us': '#94a3b8'
    })
    expect(store.activeGroupId).toBe('')
  })

  test('markUserAsReadToday ?????????', async () => {
    const store = useUserStore()
    apiServiceMock.executeReadingStateCommand.mockResolvedValue({ data: { success: true } })
    apiServiceMock.getUsers.mockResolvedValue({ data: [] })
    mockGroupApis()

    await store.markUserAsReadToday('u-1')

    expect(apiServiceMock.executeReadingStateCommand).toHaveBeenCalledWith({
      userId: 'u-1',
      action: 'mark_read',
      source: 'admin_card'
    })
  })

  test('setUserUnreadDays ?????????', async () => {
    const store = useUserStore()
    apiServiceMock.executeReadingStateCommand.mockResolvedValue({ data: { success: true } })
    apiServiceMock.getUsers.mockResolvedValue({ data: [] })
    mockGroupApis()

    await store.setUserUnreadDays('u-2', 3)

    expect(apiServiceMock.executeReadingStateCommand).toHaveBeenCalledWith({
      userId: 'u-2',
      action: 'set_unread_days',
      payload: { unreadDays: 3 },
      source: 'admin_card'
    })
  })

  test('?????????? number ?? userId ?????', async () => {
    const store = useUserStore()
    apiServiceMock.executeReadingStateCommand.mockResolvedValue({ data: { success: true } })
    apiServiceMock.getUsers.mockResolvedValue({ data: [] })
    mockGroupApis()

    await store.markUserAsReadToday(1777000977985)

    expect(apiServiceMock.executeReadingStateCommand).toHaveBeenCalledWith({
      userId: '1777000977985',
      action: 'mark_read',
      source: 'admin_card'
    })
  })

  test('setStatisticsExcluded 使用独立统计参与字段', async () => {
    const store = useUserStore()
    apiServiceMock.updateUser.mockResolvedValue({
      data: { id: 'u-1', statisticsExcluded: true }
    })
    apiServiceMock.getUsers.mockResolvedValue({
      data: [{ id: 'u-1', name: '张三', statisticsExcluded: true }]
    })
    mockGroupApis()

    await store.setStatisticsExcluded('u-1', true)

    expect(apiServiceMock.updateUser).toHaveBeenCalledWith('u-1', {
      statisticsExcluded: true
    })
    expect(store.users).toEqual([{ id: 'u-1', name: '张三', statisticsExcluded: true }])
  })

  test('fetchUserById ???????????', async () => {
    const store = useUserStore()
    store.users = [{ id: 'u-1', name: '???', isRead: false, unreadDays: 1, frozen: false }]
    apiServiceMock.getUser.mockResolvedValue({
      data: { id: 'u-1', name: '???', isRead: true, unreadDays: 0, frozen: false }
    })

    await store.fetchUserById('u-1')

    expect(apiServiceMock.getUser).toHaveBeenCalledWith('u-1')
    expect(store.users).toEqual([
      { id: 'u-1', name: '???', isRead: true, unreadDays: 0, frozen: false }
    ])
  })

  test('addUsers 透传后端去重结果并刷新用户列表', async () => {
    const store = useUserStore()
    apiServiceMock.addUsers.mockResolvedValue({
      data: {
        createdUsers: [{ id: 'u-3', name: '王五' }],
        skippedNames: ['李四']
      }
    })
    apiServiceMock.getUsers.mockResolvedValue({ data: [{ id: 'u-3', name: '王五' }] })
    mockGroupApis()

    const result = await store.addUsers(['王五', '李四'])

    expect(apiServiceMock.addUsers).toHaveBeenCalledWith(['王五', '李四'])
    expect(result).toEqual({
      createdUsers: [{ id: 'u-3', name: '王五' }],
      skippedNames: ['李四']
    })
    expect(store.users).toEqual([{ id: 'u-3', name: '王五' }])
  })
})
