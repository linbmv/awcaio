import { defineStore } from 'pinia'
import { ref } from 'vue'
import apiService from '../services/api'
import { useAuthStore } from './auth-store'

function normalizeMonitoredGroups(config = {}) {
  const groups = Array.isArray(config?.monitoredGroups) ? config.monitoredGroups : []
  return groups.map(groupId => String(groupId || '').trim()).filter(Boolean)
}

function normalizeUserId(userId) {
  const normalized = String(userId ?? '').trim()
  if (!normalized) {
    throw new Error('用户编号无效，请刷新页面后重试')
  }
  return normalized
}

function normalizeUserName(name) {
  return String(name ?? '').trim()
}

function extractCreatedUsers(payload) {
  if (Array.isArray(payload)) return payload
  return Array.isArray(payload?.createdUsers) ? payload.createdUsers : []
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
        activeGroupId.value = ''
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
    const normalizedNames = names.map(normalizeUserName).filter(Boolean)
    if (normalizedNames.length === 0) {
      throw new Error('请输入至少一个有效用户名')
    }

    const response = await apiService.addUsers(normalizedNames)
    await fetchUsers()
    return {
      createdUsers: extractCreatedUsers(response.data),
      skippedNames: Array.isArray(response.data?.skippedNames) ? response.data.skippedNames : []
    }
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

  async function renameUser(userId, name) {
    ensureAdmin()
    const normalizedName = normalizeUserName(name)
    if (!normalizedName) {
      throw new Error('姓名不能为空')
    }
    return updateUser(normalizeUserId(userId), { name: normalizedName })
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
    markUserAsReadToday,
    setUserUnreadDays,
    freezeUser,
    unfreezeUser,
    renameUser
  }
})
