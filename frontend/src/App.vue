<template>
  <!-- Route-only pages (e.g., Message Sender, Admin) -->
  <router-view v-if="isStandaloneRoute" />

  <LoginModal
    v-if="!isStandaloneRoute && !canAccessMainApp"
    :show="!canAccessMainApp"
    :hint="loginHint"
    @login="handleLogin"
  />

  <!-- Main app - always shown for non-standalone routes -->
  <div v-if="canAccessMainApp" class="container">
    <!-- 头部 -->
    <header class="app-header">
      <h1>泛亚中文读经</h1>
      <button
        type="button"
        class="app-logout-button"
        title="退出登录"
        aria-label="退出登录"
        @click="handleLogout"
      >
        <i class="fas fa-sign-out-alt" aria-hidden="true"></i>
      </button>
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
    />

    <UserActionDialog
      v-if="contextMenuUser"
      :user="contextMenuUser"
      @close="contextMenuUser = null"
      @rename="renameContextUser"
      @toggle-freeze="toggleContextUserFreeze"
      @delete="deleteContextUser"
    />
  </div>

  <FeedbackOverlay />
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
import FeedbackOverlay from './components/FeedbackOverlay.vue'
import UserActionDialog from './components/UserActionDialog.vue'
import { useFeedback } from './composables/use-feedback'
import { useUserStore } from './stores/user-store'
import { useAuthStore } from './stores/auth-store'
import { useCheckinLiveStore } from './stores/checkin-live-store'
import apiService, { resolvePreferredGroupId } from './services/api'

const userStore = useUserStore()
const authStore = useAuthStore()
const checkinLiveStore = useCheckinLiveStore()
const feedback = useFeedback()

const isAuthenticated = computed(() => authStore.isAuthenticated)
const userRole = computed(() => authStore.role)
const canManageUsers = computed(() => authStore.role === 'admin')
const canSendStatistics = computed(() => ['admin', 'assistant'].includes(authStore.role))
const canRunUpdate = computed(() => ['admin', 'assistant'].includes(authStore.role))
const loginHint = '请使用管理员或助理账号登录'

// Route state
const route = useRoute()
const isStandaloneRoute = computed(() => ['admin'].includes(route.name))
const canAccessMainApp = computed(() => !isStandaloneRoute.value && isAuthenticated.value)

// 状态
const showAddUserModal = ref(false)
const showUnreadDaysModal = ref(false)
const currentUnreadDays = ref(1)
const currentUser = ref(null)
const contextMenuUser = ref(null)
const liveStatistics = ref('')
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
    if (loggedIn && !isStandaloneRoute.value) {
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
  if (restored && !isStandaloneRoute.value) {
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

function handleLogout() {
  authStore.logout()
}

// 用户列表
const users = computed(() => userStore.users)

const ALL_GROUPS_TAB_ID = '__all__'
const UNGROUPED_TAB_ID = '__ungrouped__'
const ALL_GROUP_LABEL = '\u5168\u90e8'

// 未分组用户需先声明，后面的 watch 初始化时会读取它。
const ungroupedUsers = computed(() => {
  const ids = new Set(userStore.ungroupedUserIds.map(String))
  return users.value.filter(u => ids.has(String(u.id)))
})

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

// 为未分组用户指定群组
async function assignUserGroup(user, event) {
  const groupId = event.target.value
  if (!groupId) return
  try {
    await userStore.updateUser(user.id, { primaryGroupId: groupId })
  } catch (error) {
    console.error('指定群组失败:', error)
    feedback.error('指定群组失败')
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
function showContextMenu(_event, user) {
  if (!canManageUsers.value) {
    showError('只有管理员可以管理用户')
    return
  }
  contextMenuUser.value = user
}

async function deleteContextUser() {
  const user = contextMenuUser.value
  if (!user) return
  const confirmed = await feedback.confirm(`确定要删除“${user.name}”吗？`, { variant: 'danger', confirmText: '删除' })
  if (!confirmed) return
  try {
    await userStore.deleteUser(user.id)
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || '删除失败')
  }
}

async function toggleContextUserFreeze() {
  const user = contextMenuUser.value
  if (!user) return
  try {
    if (user.frozen) {
      await userStore.unfreezeUser(user.id)
      return
    }
    await userStore.freezeUser(user.id)
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || (user.frozen ? '解冻失败' : '冻结失败'))
  }
}

async function renameContextUser() {
  const user = contextMenuUser.value
  if (!user) return
  const currentName = String(user.name || '').trim()
  const nextName = window.prompt('请输入新的读经姓名', currentName)
  if (nextName === null) return
  const normalizedName = nextName.trim()
  if (!normalizedName) {
    showError('姓名不能为空')
    return
  }
  if (normalizedName === currentName) return
  try {
    await userStore.renameUser(user.id, normalizedName)
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || '改名失败')
  }
}

// 添加用户
async function addUsers(names) {
  if (!canManageUsers.value) {
    showError('只有管理员可以添加用户')
    return
  }

  try {
    const result = await userStore.addUsers(names)
    if ((result?.createdUsers || []).length > 0) {
      showAddUserModal.value = false
    }
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || '添加用户失败')
  }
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
    // 批量补扫/手动刷新已下线（后端只处理实时群消息），更新流程直接刷新用户与统计。
    await resolveUpdateGroupId()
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

  try {
    // 统计发送必须由后端统一生成，前端只传群组，避免把预览用机器 mention 文本发到群里。
    await apiService.sendStatisticsToChannel(effectiveActiveGroupId.value || undefined)
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || '发送统计失败')
  }
}

// 错误提示
function showError(message) {
  console.error(message)
  feedback.error(message)
}

// 鎴愬姛鎻愮ず
function showSuccess(message) {
  // 这里可以实现成功提示逻辑
  console.log(message)
}
</script>

<style src="./App.css"></style>
