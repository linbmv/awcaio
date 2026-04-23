import { defineStore } from 'pinia'
import { ref } from 'vue'
import apiService from '../services/api'
import { useAuthStore } from './auth-store'

export const useUserStore = defineStore('user', () => {
  const users = ref([])
  const groupTabs = ref([])
  const userGroupMap = ref({})
  const groupColors = ref({})
  const activeGroupId = ref('')
  const ungroupedUserIds = ref([])
  const authStore = useAuthStore()

  const ensureAdmin = () => {
    if (authStore.role !== 'admin') {
      throw new Error('当前账号无权限执行该操作')
    }
  }

  // 获取用户列表
  async function fetchUsers() {
    try {
      const response = await apiService.getUsers()
      users.value = response.data
      await fetchGroupTabs()
      return response.data
    } catch (error) {
      console.error('获取用户列表失败:', error)
      throw error
    }
  }

  async function fetchUserById(userId) {
    try {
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
    } catch (error) {
      console.error('获取单个用户失败:', error)
      throw error
    }
  }

  // 获取群组标签
  async function fetchGroupTabs() {
    try {
      const [tabsResponse, configResponse] = await Promise.all([
        apiService.getGroupTabs(),
        apiService.getAutoCheckinConfig().catch(() => ({ data: {} }))
      ])
      const data = tabsResponse.data || {}
      const config = configResponse?.data?.config || {}
      const allMonitoredGroups = Array.isArray(config.monitoredGroups)
        ? config.monitoredGroups.map(groupId => String(groupId || '').trim()).filter(Boolean)
        : []
      // 与运营台 pinnedGroupIds 一致，最多展示前 3 个监控群组
      const monitoredGroups = allMonitoredGroups.slice(0, 3)
      const monitoredSet = new Set(monitoredGroups)

      if (monitoredSet.size === 0) {
        groupTabs.value = []
        userGroupMap.value = {}
        groupColors.value = {}
        activeGroupId.value = ''
        ungroupedUserIds.value = []
        return
      }

      const nextGroupTabs = (data.groups || []).filter(group => monitoredSet.has(String(group.groupId || '').trim()))
      groupTabs.value = nextGroupTabs

      const nextUserGroupMap = data.userGroupMap || {}
      userGroupMap.value = Object.fromEntries(
        Object.entries(nextUserGroupMap).map(([userId, groupIds]) => [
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
      ungroupedUserIds.value = []
    }
  }

  // 切换当前选中群组
  function setActiveGroup(groupId) {
    activeGroupId.value = groupId || ''
  }

  // 添加用户
  async function addUsers(names) {
    ensureAdmin()
    try {
      // 检查是否有重复的用户名并过滤掉
      const existingNames = users.value.map(user => user.name.toLowerCase())
      const newNames = names.filter(name => 
        !existingNames.includes(name.toLowerCase())
      )
      
      // 如果没有新用户名需要添加，直接返回
      if (newNames.length === 0) {
        alert('没有新用户需要添加（所有用户名已存在）')
        return
      }
      
      // 如果有重复的用户名，提示用户
      if (newNames.length < names.length) {
        const duplicateCount = names.length - newNames.length
        alert(`已过滤 ${duplicateCount} 个重复用户名，仅添加新用户`)
      }
      
      const response = await apiService.addUsers(newNames)
      await fetchUsers() // 刷新用户列表
      return response.data
    } catch (error) {
      console.error('添加用户失败:', error)
      throw error
    }
  }

  // 更新用户
  async function updateUser(userId, data) {
    try {
      const response = await apiService.updateUser(userId, data)
      await fetchUsers() // 刷新用户列表
      return response.data
    } catch (error) {
      console.error('更新用户失败:', error)
      throw error
    }
  }

  async function executeReadingStateCommand(command = {}) {
    try {
      const response = await apiService.executeReadingStateCommand(command)
      await fetchUsers()
      return response.data
    } catch (error) {
      console.error('执行读经状态裁定失败:', error)
      throw error
    }
  }

  async function executeReadingStateBatch(commands = []) {
    try {
      const response = await apiService.executeReadingStateBatch(commands)
      await fetchUsers()
      return response.data
    } catch (error) {
      console.error('批量执行读经状态裁定失败:', error)
      throw error
    }
  }

  async function acceptCurrentState(userId, businessDate = null) {
    try {
      const response = await apiService.acceptCurrentReadingState(userId, businessDate)
      await fetchUsers()
      return response.data
    } catch (error) {
      console.error('接受当前状态为最终裁定失败:', error)
      throw error
    }
  }

  // 删除用户
  async function deleteUser(userId) {
    ensureAdmin()
    try {
      const response = await apiService.deleteUser(userId)
      await fetchUsers() // 刷新用户列表
      return response.data
    } catch (error) {
      console.error('删除用户失败:', error)
      throw error
    }
  }

  // 发送统计
  async function sendStatistics(stats) {
    try {
      const response = await apiService.sendStatistics(stats)
      return response.data
    } catch (error) {
      console.error('发送统计失败:', error)
      throw error
    }
  }

  // 标记用户今天已读
  async function markUserAsReadToday(userId) {
    if (!userId) {
      throw new Error('缺少用户ID')
    }
    return executeReadingStateCommand({
      userId,
      action: 'mark_read',
      source: 'admin_card',
    })
  }

  async function setUserUnreadDays(userId, unreadDays) {
    if (!userId) {
      throw new Error('缺少用户ID')
    }
    return executeReadingStateCommand({
      userId,
      action: 'set_unread_days',
      payload: { unreadDays },
      source: 'admin_card',
    })
  }

  async function freezeUser(userId) {
    if (!userId) {
      throw new Error('缺少用户ID')
    }
    return executeReadingStateCommand({
      userId,
      action: 'freeze_user',
      source: 'admin_card',
    })
  }

  async function unfreezeUser(userId) {
    if (!userId) {
      throw new Error('缺少用户ID')
    }
    return executeReadingStateCommand({
      userId,
      action: 'unfreeze_user',
      source: 'admin_card',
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
    acceptCurrentState,
    deleteUser,
    sendStatistics,
    markUserAsReadToday,
    setUserUnreadDays,
    freezeUser,
    unfreezeUser
  }
})
