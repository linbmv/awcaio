<template>
  <!-- Route-only pages (e.g., Message Sender, Admin) -->
  <router-view v-if="isStandaloneRoute" />

  <LoginModal
    v-if="!isStandaloneRoute"
    :show="!isAuthenticated"
    @login="handleLogin"
  />

  <!-- Main app - always shown for non-standalone routes -->
  <div v-if="!isStandaloneRoute && isAuthenticated" class="container">
    <!-- 头部 -->
    <header>
      <h1>泛亚中文读经</h1>
    </header>

    <!-- 每日读经计划 -->
    <DailyBiblePlan />

    <!-- 运营群组标签栏 -->
    <div v-if="groupTabs.length > 0" class="group-tabs">
      <button
        v-for="tab in groupTabs"
        :key="tab.groupId"
        class="group-tab"
        :class="{ active: activeGroupTabId === tab.groupId }"
        :style="activeGroupTabId === tab.groupId && userStore.groupColors[tab.groupId]
          ? { background: userStore.groupColors[tab.groupId], borderColor: userStore.groupColors[tab.groupId], color: 'white' }
          : userStore.groupColors[tab.groupId]
            ? { borderColor: userStore.groupColors[tab.groupId], color: userStore.groupColors[tab.groupId] }
            : {}"
        @click="selectGroupTab(tab.groupId)"
      >
        <template v-if="tab.groupId === ALL_GROUPS_TAB_ID">
          {{ tab.groupName || tab.groupId }}(<span class="tab-unread">{{ groupTabCounts(tab).unread }}</span>/<span class="tab-read">{{ groupTabCounts(tab).read }}</span>/{{ groupTabCounts(tab).total }})
        </template>
        <template v-else-if="tab.groupId === UNGROUPED_TAB_ID">
          {{ tab.groupName || tab.groupId }}({{ tab.userIds?.length || 0 }})
        </template>
        <template v-else>
          {{ tab.groupName || tab.groupId }}(<span class="tab-unread">{{ groupTabCounts(tab).unread }}</span>/<span class="tab-read">{{ groupTabCounts(tab).read }}</span>/{{ groupTabCounts(tab).total }})
        </template>
      </button>
    </div>

    <div v-if="hasHiddenUsersByFilter" class="group-filter-hint">
      <span class="group-filter-hint__text">{{ groupFilterNoticeText }}</span>
      <button type="button" class="group-filter-reset" @click="selectGroupTab(ALL_GROUPS_TAB_ID)">{{ ALL_GROUP_LABEL }}</button>
    </div>

    <!-- 添加用户按钮 -->
    <button v-if="canManageUsers" class="add-user-btn" @click="showAddUserModal = true">+</button>

    <!-- 用户卡片区域 -->
    <div class="user-cards" id="userCards">
      <UserCard
        v-for="user in sortedUsers"
        :key="user.id"
        :user="user"
        :group-color="resolveUserGroupColor(user.id)"
        @state-change="handleUserStateChange"
        @context-menu="showContextMenu"
      />
    </div>

    <!-- 未分组用户（无 WhatsApp 的代报用户） -->
    <div v-if="canManageUsers && ungroupedUsers.length > 0" class="ungrouped-section">
      <div class="ungrouped-label">未分组用户（请指定群组）</div>
      <div class="ungrouped-list">
        <div v-for="user in ungroupedUsers" :key="user.id" class="ungrouped-item">
          <span class="ungrouped-name">{{ user.name }}</span>
          <select class="ungrouped-select" @change="assignUserGroup(user, $event)">
            <option value="">指定群组...</option>
            <option
              v-for="tab in availableGroupTabsForAssign"
              :key="tab.groupId"
              :value="tab.groupId"
            >{{ tab.groupName || tab.groupId }}</option>
          </select>
        </div>
      </div>
    </div>

    <!-- 管理和统计信息区域 -->
    <div class="admin-stats-section">
      <div class="stats-header">
        <!-- 更新按钮：持续在线后暂时隐藏，刷新浏览器即可获取最新状态 -->
        <!--
        <button
          class="send-stats-btn"
          :disabled="!canRunUpdate || updateLoading"
          @click="runUpdateWorkflow"
          title="更新"
        >
          <span class="btn-text">{{ updateLoading ? '更新中...' : '更新' }}</span>
        </button>
        -->
        <button
          class="send-stats-btn"
          :disabled="!canSendStatistics || updateLoading"
          @click="sendStatistics"
          title="统计"
        >
          <i class="fab fa-whatsapp whatsapp-btn-icon"></i>
          <span class="btn-text">统计</span>
        </button>
      </div>
      <div class="live-statistics" id="liveStatistics">
        {{ liveStatistics }}
      </div>
    </div>


    <!-- 添加用户模态框 -->
    <AddUserModal
      v-if="canManageUsers"
      :show="showAddUserModal"
      @close="showAddUserModal = false"
      @add-users="addUsers"
    />

    <!-- 未读天数模态框 -->
    <UnreadDaysModal
      :show="showUnreadDaysModal"
      :current-days="currentUnreadDays"
      @close="showUnreadDaysModal = false"
      @confirm="confirmUnreadDays"
    />

    <!-- 统计面板 -->
    <StatisticsPanel
      :users="users"
      :active-group-id="effectiveActiveGroupId"
      @update-statistics="liveStatistics = $event"
      @update-send-text="sendableStatistics = $event"
    />
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import UserCard from './components/UserCard.vue'
import AddUserModal from './components/AddUserModal.vue'
import UnreadDaysModal from './components/UnreadDaysModal.vue'
import StatisticsPanel from './components/StatisticsPanel.vue'
import DailyBiblePlan from './components/DailyBiblePlan.vue'
import LoginModal from './components/LoginModal.vue'
import { useUserStore } from './stores/user-store'
import { useAuthStore } from './stores/auth-store'
import { useCheckinLiveStore } from './stores/checkin-live-store'
import apiService, { resolvePreferredGroupId } from './services/api'

const userStore = useUserStore()
const authStore = useAuthStore()
const checkinLiveStore = useCheckinLiveStore()

const isAuthenticated = computed(() => authStore.isAuthenticated)
const userRole = computed(() => authStore.role)
const canManageUsers = computed(() => authStore.role === 'admin')
const canSendStatistics = computed(() => ['admin', 'assistant'].includes(authStore.role))
const canRunUpdate = computed(() => ['admin', 'assistant'].includes(authStore.role))

// Route state
const route = useRoute()
const isStandaloneRoute = computed(() => ['admin'].includes(route.name))

// 状态
const showAddUserModal = ref(false)
const showUnreadDaysModal = ref(false)
const currentUnreadDays = ref(1)
const currentUser = ref(null)
const liveStatistics = ref('')
const sendableStatistics = ref('')
const updateLoading = ref(false)
const currentUpdateGroupId = ref('')
let appLiveSyncTimer = null

function clearAppLiveSyncTimer() {
  if (!appLiveSyncTimer) return
  clearTimeout(appLiveSyncTimer)
  appLiveSyncTimer = null
}

async function refreshMainPageLiveData(event = null) {
  if (!authStore.isAuthenticated || isStandaloneRoute.value) return
  try {
    const eventUserId = event?.userId ? String(event.userId).trim() : ''
    const shouldPatchSingleUser = ['reading_state_command_applied', 'user_state_recomputed'].includes(String(event?.type || ''))
      && Boolean(eventUserId)

    if (shouldPatchSingleUser) {
      await userStore.fetchUserById(eventUserId)
      return
    }

    await userStore.fetchUsers()
  } catch (error) {
    console.error('实时同步用户列表失败:', error)
  }
}

function scheduleMainPageLiveRefresh(event = null, delay = 200) {
  clearAppLiveSyncTimer()
  appLiveSyncTimer = setTimeout(() => {
    appLiveSyncTimer = null
    void refreshMainPageLiveData(event)
  }, delay)
}

watch(
  () => authStore.isAuthenticated,
  async (loggedIn) => {
    if (loggedIn) {
      await userStore.fetchUsers()
    } else {
      userStore.users = []
    }
  }
)

watch(
  () => [authStore.isAuthenticated, isStandaloneRoute.value],
  ([loggedIn, standalone]) => {
    if (loggedIn && !standalone) {
      checkinLiveStore.retain()
      return
    }
    checkinLiveStore.release()
  },
  { immediate: true }
)

watch(
  () => ({
    version: checkinLiveStore.versions.users,
    lastEvent: checkinLiveStore.lastEvent,
  }),
  ({ version, lastEvent }, previousValue) => {
    if (!authStore.isAuthenticated || isStandaloneRoute.value) return
    if (version === previousValue?.version) return
    scheduleMainPageLiveRefresh(lastEvent, checkinLiveStore.connectionStatus === 'connected' ? 0 : 200)
  }
)

watch(canManageUsers, (allowed) => {
  if (!allowed) {
    showAddUserModal.value = false
  }
})

// 加载用户数据
onMounted(async () => {
  const restored = await authStore.restoreSession()
  if (restored) {
    await userStore.fetchUsers()
  }
})

onUnmounted(() => {
  clearAppLiveSyncTimer()
  checkinLiveStore.release()
})

const handleLogin = async (inputPassword) => {
  try {
    await authStore.login(inputPassword)
    await userStore.fetchUsers()
  } catch (error) {
    showError(error?.response?.data?.error || '登录失败，请稍后再试')
    throw error
  }
}

// 用户列表
const users = computed(() => userStore.users)

const ALL_GROUPS_TAB_ID = '__all__'
const UNGROUPED_TAB_ID = '__ungrouped__'
const ALL_GROUP_LABEL = '\u5168\u90e8'

const groupTabs = computed(() => {
  const baseTabs = userStore.groupTabs
  const ungroupedCount = Array.isArray(userStore.ungroupedUserIds) ? userStore.ungroupedUserIds.length : 0
  const allTab = {
    groupId: ALL_GROUPS_TAB_ID,
    groupName: ALL_GROUP_LABEL,
    userIds: users.value.map(user => user.id)
  }

  if (ungroupedCount <= 0) return [allTab, ...baseTabs]

  return [
    allTab,
    ...baseTabs,
    {
      groupId: UNGROUPED_TAB_ID,
      groupName: `\u672a\u5206\u7ec4`,
      userIds: userStore.ungroupedUserIds
    }
  ]
})

const activeGroupId = computed(() => userStore.activeGroupId)
const activeGroupTabId = computed(() => activeGroupId.value || ALL_GROUPS_TAB_ID)

const availableGroupTabsForAssign = computed(() => {
  return groupTabs.value.filter(tab => tab.groupId !== UNGROUPED_TAB_ID && tab.groupId !== ALL_GROUPS_TAB_ID)
})

const effectiveActiveGroupId = computed(() => {
  return activeGroupId.value === UNGROUPED_TAB_ID ? '' : activeGroupId.value
})

const hiddenUsersCount = computed(() => {
  if (!activeGroupId.value) return 0
  return Math.max(0, users.value.length - filteredUsers.value.length)
})

const hasHiddenUsersByFilter = computed(() => hiddenUsersCount.value > 0)

const activeFilterGroupName = computed(() => {
  const activeTab = groupTabs.value.find(tab => tab.groupId === activeGroupTabId.value)
  return activeTab?.groupName || ALL_GROUP_LABEL
})

const groupFilterNoticeText = computed(() => {
  if (!hasHiddenUsersByFilter.value) return ''
  return `\u5f53\u524d\u4ec5\u663e\u793a${activeFilterGroupName.value}\uff0c\u53e6\u6709${hiddenUsersCount.value}\u5f20\u5361\u7247\u672a\u663e\u793a`
})

function selectGroupTab(groupId) {
  userStore.setActiveGroup(groupId === ALL_GROUPS_TAB_ID ? '' : groupId)
}

watch(
  () => ({
    active: activeGroupId.value,
    ungroupedCount: ungroupedUsers.value.length,
  }),
  ({ active, ungroupedCount }) => {
    if (active === UNGROUPED_TAB_ID && ungroupedCount === 0) {
      userStore.setActiveGroup('')
    }
  }
)

// 计算群组标签的已读/未读计数
function groupTabCounts(tab) {
  const allUsers = users.value
  const ids = tab.userIds || []
  const total = ids.length
  let read = 0
  let unread = 0
  for (const id of ids) {
    const user = allUsers.find(u => String(u.id) === String(id))
    if (!user || user.frozen) continue
    if (user.isRead) { read++ } else { unread++ }
  }
  return { read, unread, total }
}

// 根据用户所属群组解析卡片底色（未读状态用）
function resolveUserGroupColor(userId) {
  const colors = userStore.groupColors
  if (!colors || Object.keys(colors).length === 0) return ''
  // 选中具体群组时优先使用当前群组颜色
  if (activeGroupId.value && activeGroupId.value !== UNGROUPED_TAB_ID && colors[activeGroupId.value]) {
    return colors[activeGroupId.value]
  }
  // 无明确选中群组时回退到用户所属的第一个运营群组颜色
  const userGroups = userStore.userGroupMap[String(userId)] || userStore.userGroupMap[userId]
  if (!Array.isArray(userGroups) || userGroups.length === 0) return ''
  return colors[userGroups[0]] || ''
}

// 按当前群组过滤用户
const filteredUsers = computed(() => {
  if (!activeGroupId.value) return users.value

  if (activeGroupId.value === UNGROUPED_TAB_ID) {
    return ungroupedUsers.value
  }

  const map = userStore.userGroupMap
  return users.value.filter(u => {
    const groups = map[String(u.id)] || map[u.id]
    return Array.isArray(groups) && groups.includes(activeGroupId.value)
  })
})

const sortedUsers = computed(() => {
  return [...filteredUsers.value].sort((a, b) => {
    if (a.frozen !== b.frozen) return a.frozen ? 1 : -1
    if (!a.isRead && !b.isRead) return a.unreadDays - b.unreadDays
    if (a.isRead !== b.isRead) return a.isRead ? 1 : -1
    return a.name.localeCompare(b.name)
  })
})

// 未分组用户（无 WhatsApp 的代报用户）
const ungroupedUsers = computed(() => {
  const ids = new Set(userStore.ungroupedUserIds.map(String))
  return users.value.filter(u => ids.has(String(u.id)))
})

// 为未分组用户指定群组
async function assignUserGroup(user, event) {
  const groupId = event.target.value
  if (!groupId) return
  try {
    await userStore.updateUser(user.id, { primaryGroupId: groupId })
  } catch (error) {
    console.error('指定群组失败:', error)
    alert('指定群组失败')
    event.target.value = ''
  }
}

// 用户状态变更处理
async function handleUserStateChange(user) {
  if (!isAuthenticated.value) return
  if (!canManageUsers.value) {
    showError('只有管理员可以在用户卡片上裁定状态')
    return
  }
  try {
    if (user.isRead) {
      // 已读状态：设置未读天数
      currentUser.value = user
      currentUnreadDays.value = user.unreadDays || 1
      showUnreadDaysModal.value = true
    } else {
      // 未读状态：切换为已读
      await userStore.markUserAsReadToday(user.id)
    }
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || '用户状态更新失败')
  }
}

// 确认未读天数
async function confirmUnreadDays(days) {
  try {
    if (currentUser.value && days !== null) {
      await userStore.setUserUnreadDays(currentUser.value.id, days)
    }
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || '未读天数更新失败')
    return
  }
  showUnreadDaysModal.value = false
  currentUser.value = null
}

// 显示上下文菜单
function showContextMenu(event, user) {
  if (!canManageUsers.value) {
    showError('只有管理员可以管理用户')
    return
  }
  // 创建移动端操作菜单
  const dialogContainer = document.createElement('div')
  dialogContainer.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0,0,0,0.5);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 1000;
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    touch-action: none;
  `

  const dialog = document.createElement('div')
  dialog.style.cssText = `
    background: white;
    border-radius: 12px;
    width: 80%;
    max-width: 300px;
    padding: 20px;
    display: flex;
    gap: 10px;
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    touch-action: none;
  `

  const deleteBtn = document.createElement('button')
  deleteBtn.textContent = '删除用户'
  deleteBtn.style.cssText = `
    flex: 1;
    padding: 10px;
    border: none;
    border-radius: 6px;
    background: #f44336;
    color: white;
    font-size: 16px;
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
  `

  const freezeBtn = document.createElement('button')
  freezeBtn.textContent = user.frozen ? '解冻用户' : '冻结用户'
  freezeBtn.style.cssText = `
    flex: 1;
    padding: 10px;
    border: none;
    border-radius: 6px;
    background: #2196F3;
    color: white;
    font-size: 16px;
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
  `

  // Function to close the context menu
  function closeContextMenu() {
    dialogContainer.remove()
    document.removeEventListener('keydown', handleEscKey)
  }

  // Handle ESC key press
  function handleEscKey(event) {
    if (event.key === 'Escape') {
      closeContextMenu()
    }
  }

  // Add event listener for ESC key
  document.addEventListener('keydown', handleEscKey)

  deleteBtn.onclick = async () => {
    closeContextMenu()
    if (confirm(`确定要删除用户 "${user.name}" 吗？`)) {
      await userStore.deleteUser(user.id)
    }
  }

  freezeBtn.onclick = async () => {
    closeContextMenu()
    if (user.frozen) {
      await userStore.unfreezeUser(user.id)
      return
    }
    await userStore.freezeUser(user.id)
  }

  dialog.appendChild(deleteBtn)
  dialog.appendChild(freezeBtn)
  dialogContainer.appendChild(dialog)
  document.body.appendChild(dialogContainer)

  dialogContainer.addEventListener('touchstart', (e) => {
    if (e.target === dialogContainer) {
      e.preventDefault()
      closeContextMenu()
    }
  })
}

// 添加用户
async function addUsers(names) {
  if (!canManageUsers.value) {
    showError('只有管理员可以添加用户')
    return
  }
  await userStore.addUsers(names)
  showAddUserModal.value = false
}

async function resolveUpdateGroupId() {
  // 优先使用当前选中的群组（排除“未分组”虚拟标签）
  if (activeGroupId.value && activeGroupId.value !== UNGROUPED_TAB_ID) {
    return activeGroupId.value
  }

  if (currentUpdateGroupId.value) {
    return currentUpdateGroupId.value
  }

  try {
    const response = await apiService.getAutoCheckinConfig()
    const config = response?.data?.config || {}
    const resolvedGroupId = resolvePreferredGroupId(
      config,
      import.meta.env.VITE_STATS_GROUP_ID || import.meta.env.VITE_WHATSAPP_STATS_GROUP_ID || ''
    )

    if (!resolvedGroupId) {
      throw new Error('未配置读经统计群组，请先在自动打卡配置中选择监控群组')
    }

    currentUpdateGroupId.value = resolvedGroupId
    return resolvedGroupId
  } catch (error) {
    throw new Error(error?.response?.data?.message || error?.response?.data?.error || error?.message || '读取自动打卡配置失败')
  }
}


async function runUpdateWorkflow() {
  if (!canRunUpdate.value || updateLoading.value) {
    return
  }

  updateLoading.value = true
  try {
    const groupId = await resolveUpdateGroupId()
    const refreshResponse = await apiService.refreshAutoCheckinGroup({ groupId })
    const refreshData = refreshResponse?.data || {}

    if (refreshData?.success === false) {
      throw new Error(refreshData?.message || refreshData?.error || '更新失败')
    }

    await userStore.fetchUsers()

    // 按当前群组获取统计
    let payload
    if (effectiveActiveGroupId.value) {
      const response = await apiService.getStatisticsPreview(effectiveActiveGroupId.value)
      payload = response?.data || {}
    } else {
      const response = await apiService.getStatistics()
      payload = response?.data || {}
    }
    liveStatistics.value = payload.displayText || payload.text || payload.statistics || ''
    sendableStatistics.value = payload.text || payload.statistics || ''

    const fetched = Number(refreshData?.fetched || 0)
    const detected = Number(refreshData?.detected || 0)
    showSuccess(`更新完成：拉取 ${fetched} 条消息，识别 ${detected} 条打卡记录`)
  } catch (error) {
    showError(error?.response?.data?.message || error?.response?.data?.error || error?.message || '更新失败，请稍后再试')
  } finally {
    updateLoading.value = false
  }
}

// 发送统计信息
async function sendStatistics() {
  if (!canSendStatistics.value) {
    showError('当前账号无权限发送统计')
    return
  }

  // 剪贴板优先使用展示文案（@姓名），便于人工复核与手动发送
  const clipboardStats = liveStatistics.value || sendableStatistics.value
  if (!clipboardStats.trim()) {
    showError('没有需要发送的统计信息')
    return
  }

  try {
    // 复制到剪贴板
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(clipboardStats)
      showSuccess('统计信息已复制到剪贴板')
    } else {
      const textArea = document.createElement('textarea')
      textArea.value = clipboardStats
      textArea.style.position = 'fixed'
      textArea.style.opacity = '0'
      document.body.appendChild(textArea)
      textArea.focus()
      textArea.select()
      document.execCommand('copy')
      document.body.removeChild(textArea)
      showSuccess('统计信息已复制到剪贴板')
    }

    // 发送时不传 customStats，改为后端实时生成（generateAndSendStatistic）
    // 这样会走后端 mention 解析与 LID -> @s.whatsapp.net 转换
    try {
      const channel = import.meta.env.VITE_NOTIFICATION_CHANNEL || 'whatsapp_baileys';
      await apiService.sendStatisticsToChannel('', channel, effectiveActiveGroupId.value || undefined);
      showSuccess(`统计信息已发送到 ${channel}`);
    } catch (sendError) {
      console.error('发送统计失败:', sendError);
      // 如果发送失败，至少用户已将信息复制到剪贴板
      showSuccess('统计信息已复制到剪贴板（发送通知失败）');
    }
  } catch (error) {
    showError(error.message)
  }
}

// 错误提示
function showError(message) {
  console.error(message)
  if (typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(message)
  }
}

// 成功提示
function showSuccess(message) {
  // 这里可以实现成功提示逻辑
  console.log(message)
}
</script>

<style>
/* 样式将从main.css导入 */

/* 管理面板模态框样式 */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1000;
}

.modal-content {
  background: white;
  border-radius: 12px;
  width: 90%;
  max-width: 800px;
  max-height: 90vh;
  overflow-y: auto;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3);
  animation: modalSlideIn 0.3s ease-out;
}

@keyframes modalSlideIn {
  from {
    transform: translateY(-50px);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 20px 20px 0 20px;
  border-bottom: 2px solid #eee;
}

.modal-header h3 {
  margin: 0;
  color: #2c3e50;
  font-size: 1.5em;
}

.close-btn {
  background: none;
  border: none;
  font-size: 1.5em;
  cursor: pointer;
  color: #7f8c8d;
  padding: 0;
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  transition: background-color 0.2s;
}

.close-btn:hover {
  background-color: #f8f9fa;
  color: #2c3e50;
}

.modal-body {
  padding: 20px;
}

.send-stats-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.group-tabs {
  display: flex;
  gap: 8px;
  padding: 8px 0;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}

.group-tabs::-webkit-scrollbar {
  display: none;
}

.group-tab {
  flex-shrink: 0;
  padding: 6px 14px;
  border: 1px solid #ddd;
  border-radius: 20px;
  background: #f8f9fa;
  color: #555;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.2s;
}

.group-tab:hover {
  background: #e9ecef;
}

.group-tab.active {
  background: #4CAF50;
  color: white;
  border-color: #4CAF50;
}

.tab-unread {
  color: #dc2626;
  font-weight: 700;
}

.tab-read {
  color: #16a34a;
  font-weight: 700;
}

.group-tab.active .tab-unread {
  color: #fca5a5;
}

.group-tab.active .tab-read {
  color: #bbf7d0;
}

.group-filter-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 8px 0 16px;
  padding: 10px 14px;
  border: 1px solid #dbeafe;
  border-radius: 12px;
  background: #eff6ff;
  color: #1d4ed8;
}

.group-filter-hint__text {
  font-size: 14px;
}

.group-filter-reset {
  border: none;
  border-radius: 999px;
  background: #2563eb;
  color: #fff;
  padding: 6px 14px;
  cursor: pointer;
  font-size: 13px;
}

.group-filter-reset:hover {
  background: #1d4ed8;
}

@media (max-width: 768px) {
  .group-filter-hint {
    flex-direction: column;
    align-items: flex-start;
  }
}

</style>
