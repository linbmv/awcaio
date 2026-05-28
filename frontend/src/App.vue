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
    <header>
      <h1>泛亚中文读经</h1>
    </header>

    <!-- 姣忔棩璇荤粡璁″垝 -->
    <DailyBiblePlan />

    <!-- 杩愯惀缇ょ粍鏍囩鏍?-->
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

    <!-- 娣诲姞鐢ㄦ埛鎸夐挳 -->
    <button v-if="canManageUsers" class="add-user-btn" @click="showAddUserModal = true">+</button>

    <!-- 鐢ㄦ埛鍗＄墖鍖哄煙 -->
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

    <!-- 绠＄悊鍜岀粺璁′俊鎭尯鍩?-->
    <div class="admin-stats-section">
      <div class="stats-header">
        <!-- 鏇存柊鎸夐挳锛氭寔缁湪绾垮悗鏆傛椂闅愯棌锛屽埛鏂版祻瑙堝櫒鍗冲彲鑾峰彇鏈€鏂扮姸鎬?-->
        <!--
        <button
          class="send-stats-btn"
          :disabled="!canRunUpdate || updateLoading"
          @click="runUpdateWorkflow"
          title="鏇存柊"
        >
          <span class="btn-text">{{ updateLoading ? '鏇存柊涓?..' : '鏇存柊' }}</span>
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


    <!-- 娣诲姞鐢ㄦ埛妯℃€佹 -->
    <AddUserModal
      v-if="canManageUsers"
      :show="showAddUserModal"
      @close="showAddUserModal = false"
      @add-users="addUsers"
    />

    <!-- 鏈澶╂暟妯℃€佹 -->
    <UnreadDaysModal
      :show="showUnreadDaysModal"
      :current-days="currentUnreadDays"
      @close="showUnreadDaysModal = false"
      @confirm="confirmUnreadDays"
    />

    <!-- 缁熻闈㈡澘 -->
    <StatisticsPanel
      :users="users"
      :active-group-id="effectiveActiveGroupId"
      @update-statistics="liveStatistics = $event"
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
import { useFeedback } from './composables/use-feedback'
import { useUserStore } from './stores/user-store'
import { useAuthStore } from './stores/auth-store'
import { useCheckinLiveStore } from './stores/checkin-live-store'
import apiService, { resolvePreferredGroupId } from './services/api'

const userStore = useUserStore()
const authStore = useAuthStore()
const checkinLiveStore = useCheckinLiveStore()
const feedback = useFeedback()

const DIRECTORY_ROLES = new Set(['directory_full', 'directory_public'])

const isAuthenticated = computed(() => authStore.isAuthenticated)
const userRole = computed(() => authStore.role)
const isDirectoryRole = computed(() => DIRECTORY_ROLES.has(authStore.role))
const canManageUsers = computed(() => authStore.role === 'admin')
const canSendStatistics = computed(() => ['admin', 'assistant'].includes(authStore.role))
const canRunUpdate = computed(() => ['admin', 'assistant'].includes(authStore.role))
const loginHint = computed(() => isDirectoryRole.value
  ? '名册入口已停用，请使用管理员或助理账号登录'
  : '请使用管理员或助理账号登录')

// Route state
const route = useRoute()
const isStandaloneRoute = computed(() => ['admin'].includes(route.name))
const canAccessMainApp = computed(() => !isStandaloneRoute.value && isAuthenticated.value && !isDirectoryRole.value)

// 鐘舵€?
const showAddUserModal = ref(false)
const showUnreadDaysModal = ref(false)
const currentUnreadDays = ref(1)
const currentUser = ref(null)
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
  if (!authStore.isAuthenticated || isStandaloneRoute.value || isDirectoryRole.value) return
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
    if (loggedIn && !isDirectoryRole.value && !isStandaloneRoute.value) {
      await userStore.fetchUsers()
    } else {
      userStore.users = []
    }
  }
)

watch(
  () => [authStore.isAuthenticated, isStandaloneRoute.value],
  ([loggedIn, standalone]) => {
    if (loggedIn && !standalone && !isDirectoryRole.value) {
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
    if (!authStore.isAuthenticated || isStandaloneRoute.value || isDirectoryRole.value) return
    if (version === previousValue?.version) return
    scheduleMainPageLiveRefresh(lastEvent, checkinLiveStore.connectionStatus === 'connected' ? 0 : 200)
  }
)

watch(canManageUsers, (allowed) => {
  if (!allowed) {
    showAddUserModal.value = false
  }
})

// 鍔犺浇鐢ㄦ埛鏁版嵁
onMounted(async () => {
  const restored = await authStore.restoreSession()
  if (restored && isDirectoryRole.value) {
    authStore.clearSession()
    return
  }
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
    if (isDirectoryRole.value) {
      authStore.clearSession()
      showError('名册入口已停用，请使用管理员或助理账号登录')
      return
    }
    await userStore.fetchUsers()
  } catch (error) {
    showError(error?.response?.data?.error || '登录失败，请稍后再试')
    throw error
  }
}

// 鐢ㄦ埛鍒楄〃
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

// 璁＄畻缇ょ粍鏍囩鐨勫凡璇?鏈璁℃暟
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

// 鏍规嵁鐢ㄦ埛鎵€灞炵兢缁勮В鏋愬崱鐗囧簳鑹诧紙鏈鐘舵€佺敤锛?
function resolveUserGroupColor(userId) {
  const colors = userStore.groupColors
  if (!colors || Object.keys(colors).length === 0) return ''
  // 閫変腑鍏蜂綋缇ょ粍鏃朵紭鍏堜娇鐢ㄥ綋鍓嶇兢缁勯鑹?
  if (activeGroupId.value && activeGroupId.value !== UNGROUPED_TAB_ID && colors[activeGroupId.value]) {
    return colors[activeGroupId.value]
  }
  // 鏃犳槑纭€変腑缇ょ粍鏃跺洖閫€鍒扮敤鎴锋墍灞炵殑绗竴涓繍钀ョ兢缁勯鑹?
  const userGroups = userStore.userGroupMap[String(userId)] || userStore.userGroupMap[userId]
  if (!Array.isArray(userGroups) || userGroups.length === 0) return ''
  return colors[userGroups[0]] || ''
}

// 鎸夊綋鍓嶇兢缁勮繃婊ょ敤鎴?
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

// 涓烘湭鍒嗙粍鐢ㄦ埛鎸囧畾缇ょ粍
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

// 鐢ㄦ埛鐘舵€佸彉鏇村鐞?
async function handleUserStateChange(user) {
  if (!isAuthenticated.value) return
  if (!canManageUsers.value) {
    showError('只有管理员可以在用户卡片上裁定状态')
    return
  }
  try {
    if (user.isRead) {
      // 宸茶鐘舵€侊細璁剧疆鏈澶╂暟
      currentUser.value = user
      currentUnreadDays.value = user.unreadDays || 1
      showUnreadDaysModal.value = true
    } else {
      // 鏈鐘舵€侊細鍒囨崲涓哄凡璇?
      await userStore.markUserAsReadToday(user.id)
    }
  } catch (error) {
    showError(error?.response?.data?.error || error?.message || '用户状态更新失败')
  }
}

// 纭鏈澶╂暟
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

// 鏄剧ず涓婁笅鏂囪彍鍗?
function showContextMenu(event, user) {
  if (!canManageUsers.value) {
    showError('只有管理员可以管理用户')
    return
  }
  // 鍒涘缓绉诲姩绔搷浣滆彍鍗?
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
    flex-wrap: wrap;
    gap: 10px;
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    touch-action: none;
  `

  const renameBtn = document.createElement('button')
  renameBtn.textContent = '改名'
  renameBtn.style.cssText = `
    flex: 1;
    padding: 10px;
    border: none;
    border-radius: 6px;
    background: #64748b;
    color: white;
    font-size: 16px;
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
  `

  const deleteBtn = document.createElement('button')
  deleteBtn.textContent = '删除'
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
  freezeBtn.textContent = user.frozen ? '解冻' : '冻结'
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
    const confirmed = await feedback.confirm(`确定要删除“${user.name}”吗？`, { variant: 'danger', confirmText: '删除' })
    if (confirmed) {
      try {
        await userStore.deleteUser(user.id)
      } catch (error) {
        showError(error?.response?.data?.error || error?.message || '删除失败')
      }
    }
  }

  freezeBtn.onclick = async () => {
    closeContextMenu()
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

  renameBtn.onclick = async () => {
    closeContextMenu()
    const currentName = String(user?.name || '').trim()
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

  dialog.appendChild(deleteBtn)
  dialog.appendChild(freezeBtn)
  dialog.appendChild(renameBtn)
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
  // 浼樺厛浣跨敤褰撳墠閫変腑鐨勭兢缁勶紙鎺掗櫎鈥滄湭鍒嗙粍鈥濊櫄鎷熸爣绛撅級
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

    // 鎸夊綋鍓嶇兢缁勮幏鍙栫粺璁?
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

// 閿欒鎻愮ず
function showError(message) {
  console.error(message)
  feedback.error(message)
}

// 鎴愬姛鎻愮ず
function showSuccess(message) {
  // 杩欓噷鍙互瀹炵幇鎴愬姛鎻愮ず閫昏緫
  console.log(message)
}
</script>

<style>
/* 鏍峰紡灏嗕粠main.css瀵煎叆 */

/* 绠＄悊闈㈡澘妯℃€佹鏍峰紡 */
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

</style>

