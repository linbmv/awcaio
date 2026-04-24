import { defineStore } from 'pinia'
import { ref } from 'vue'
import apiService from '../services/api'
import { useAuthStore } from './auth-store'

function normalizeMonitoredGroups(config = {}) {
  const groups = Array.isArray(config?.monitoredGroups) ? config.monitoredGroups : []
  return groups.map(groupId => String(groupId || '').trim()).filter(Boolean).slice(0, 3)
}

function normalizeUserId(userId) {
  const normalized = String(userId ?? '').trim()
  if (!normalized) {
    throw new Error('\u7528\u6237\u7f16\u53f7\u65e0\u6548\uff0c\u8bf7\u5237\u65b0\u9875\u9762\u540e\u91cd\u8bd5')
  }
  return normalized
}

export const useUserStore = defineStore('user', () => {
  const users = ref([])
  const groupTabs = ref([])
  const userGroupMap = ref({})
  const groupColors = ref({})
  const activeGroupId = ref('')
  const ungroupedUserIds = ref([])
  const authStore = useAuthStore()

  function ensureAdmin() {
    if (authStore.role !== 'admin') {
      throw new Error('当前账号无权限执行该操作')
    }
  }

  async function fetchUsers() {
    const response = await apiService.getUsers()
    users.value = response.data
    await fetchGroupTabs()
    return response.data
  }

  async function fetchUserById(userId) {
    const response = await apiService.getUser(userId)
    const nextUser = response.data
    const index = users.value.findIndex(user => String(user.id) === String(userId))
    if (index === -1) {
      users.value = [...users.value, nextUser]
    } else {
      const nextUsers = [...users.value]
      nextUsers.splice(index, 1, nextUser)
      users.value = nextUsers
    }
    return nextUser
  }

  async function fetchGroupTabs() {
    try {
      const [tabsResponse, configResponse] = await Promise.all([
        apiService.getGroupTabs(),
        apiService.getAutoCheckinConfig().catch(() => ({ data: {} }))
      ])
      const monitoredGroups = normalizeMonitoredGroups(configResponse?.data?.config || {})
      if (monitoredGroups.length === 0) {
        groupTabs.value = []
        userGroupMap.value = {}
        groupColors.value = {}
        activeGroupId.value = ''
        ungroupedUserIds.value = []
        return
      }

      const monitoredSet = new Set(monitoredGroups)
      const data = tabsResponse.data || {}
      groupTabs.value = (data.groups || []).filter(group => monitoredSet.has(String(group.groupId || '').trim()))
      userGroupMap.value = Object.fromEntries(
        Object.entries(data.userGroupMap || {}).map(([userId, groupIds]) => [
          userId,
          Array.isArray(groupIds)
            ? groupIds.filter(groupId => monitoredSet.has(String(groupId || '').trim()))
            : []
        ])
      )
      groupColors.value = Object.fromEntries(
        Object.entries(data.groupColors || {}).filter(([groupId]) => monitoredSet.has(String(groupId || '').trim()))
      )
      ungroupedUserIds.value = data.ungroupedUserIds || []

      if (!groupTabs.value.some(group => group.groupId === activeGroupId.value)) {
        activeGroupId.value = groupTabs.value[0]?.groupId || ''
      }
    } catch (error) {
      console.error('获取群组标签失败:', error)
      groupTabs.value = []
      userGroupMap.value = {}
      groupColors.value = {}
      activeGroupId.value = ''
      ungroupedUserIds.value = []
    }
  }

  function setActiveGroup(groupId) {
    activeGroupId.value = groupId || ''
  }

  async function addUsers(names) {
    ensureAdmin()
    const existingNames = users.value.map(user => String(user.name || '').toLowerCase())
    const newNames = names.filter(name => !existingNames.includes(String(name || '').toLowerCase()))
    if (newNames.length === 0) {
      alert('没有新用户需要添加（所有用户名已存在）')
      return null
    }
    if (newNames.length < names.length) {
      alert(`已过�?${names.length - newNames.length} 个重复用户名，仅添加新用户`)
    }
    const response = await apiService.addUsers(newNames)
    await fetchUsers()
    return response.data
  }

  async function updateUser(userId, data) {
    const response = await apiService.updateUser(userId, data)
    await fetchUsers()
    return response.data
  }

  async function executeReadingStateCommand(command = {}) {
    const response = await apiService.executeReadingStateCommand({
      ...command,
      userId: normalizeUserId(command?.userId)
    })
    await fetchUsers()
    return response.data
  }

  async function executeReadingStateBatch(commands = []) {
    const response = await apiService.executeReadingStateBatch(
      commands.map(command => ({
        ...command,
        userId: normalizeUserId(command?.userId)
      }))
    )
    await fetchUsers()
    return response.data
  }

  async function deleteUser(userId) {
    ensureAdmin()
    const response = await apiService.deleteUser(userId)
    await fetchUsers()
    return response.data
  }

  async function sendStatistics(stats) {
    const response = await apiService.sendStatistics(stats)
    return response.data
  }

  async function markUserAsReadToday(userId) {
    return executeReadingStateCommand({
      userId: normalizeUserId(userId),
      action: 'mark_read',
      source: 'admin_card'
    })
  }

  async function setUserUnreadDays(userId, unreadDays) {
    return executeReadingStateCommand({
      userId: normalizeUserId(userId),
      action: 'set_unread_days',
      payload: { unreadDays },
      source: 'admin_card'
    })
  }

  async function freezeUser(userId) {
    return executeReadingStateCommand({
      userId: normalizeUserId(userId),
      action: 'freeze_user',
      source: 'admin_card'
    })
  }

  async function unfreezeUser(userId) {
    return executeReadingStateCommand({
      userId: normalizeUserId(userId),
      action: 'unfreeze_user',
      source: 'admin_card'
    })
  }

  return {
    users,
    groupTabs,
    userGroupMap,
    groupColors,
    activeGroupId,
    ungroupedUserIds,
    fetchUsers,
    fetchUserById,
    fetchGroupTabs,
    setActiveGroup,
    addUsers,
    updateUser,
    executeReadingStateCommand,
    executeReadingStateBatch,
    deleteUser,
    sendStatistics,
    markUserAsReadToday,
    setUserUnreadDays,
    freezeUser,
    unfreezeUser
  }
})



