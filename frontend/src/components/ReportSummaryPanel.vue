<template>
  <div class="report-workbench">
    <ReportWorkbenchHeader
      :groups="groups"
      :all-groups="allGroups"
      :pinned-group-ids="store.pinnedGroupIds"
      :loading="store.overviewLoading"
      @update:pinned-group-ids="handlePinnedChange"
      @open-config="openConfigModal"
      @open-devices="showDevicesModal = true"
    />

    <div class="live-sync-banner" :class="`status-${checkinLiveStore.connectionStatus}`">
      {{ checkinLiveStore.connectionText }}
    </div>

    <div class="health-banner" :class="{ unhealthy: healthSummary.unhealthyCount > 0 }">
      <span v-if="healthLoading">关键数据健康检查中...</span>
      <template v-else>
        <span>{{ healthSummary.label }}</span>
        <span v-if="healthSummary.unhealthyFiles.length" class="health-files">
          {{ healthSummary.unhealthyFiles.join(' / ') }}
        </span>
      </template>
    </div>

    <ReportGroupOverviewGrid
      :items="overviewItems"
      :loading="store.overviewLoading"
      @open-group="handleOpenGroup"
      @refresh-group="handleRefreshGroup"
      @rerun-statistics="handleRerunStatistics"
    />

    <ReportPendingQueue
      :items="store.queueItems"
      :loading="store.queueLoading"
      @force-checkin="handleForceCheckinFromQueue"
      @apply-keyword="handleAddKeywordFromQueue"
      @apply-normalization="handleAddNormalizationFromQueue"
      @associate-sender="handleAssociateSenderFromQueue"
      @dismiss="handleDismissFromQueue"
    />

    <section class="whatsapp-identity-shell">
      <button
        type="button"
        class="whatsapp-identity-toggle"
        :aria-expanded="showWhatsAppIdentity"
        @click="showWhatsAppIdentity = !showWhatsAppIdentity"
      >
        <span>WhatsApp 身份</span>
        <span class="identity-toggle-count">{{ store.queueItems.length }}</span>
        <span class="identity-toggle-icon">{{ showWhatsAppIdentity ? '收起' : '展开' }}</span>
      </button>
      <ReportWhatsappIdentityPanel
        v-show="showWhatsAppIdentity"
        :users="users"
        :pending-items="store.queueItems"
        :groups="groups"
        :user-group-map="userStore.userGroupMap"
        :ignored-senders="currentConfig?.ignoredSenders || []"
        @bind-user="handleBindIdentityUser"
        @unbind-user="handleUnbindIdentityUser"
        @complete-user="handleCompleteIdentityUser"
        @bind-sender="handleAssociateSenderFromQueue"
        @create-user="handleCreateUserFromIdentity"
        @ignore-sender="handleIgnoreIdentitySender"
        @unignore-sender="handleUnignoreIdentitySender"
        @update-user-group="handleUpdateIdentityUserGroup"
        @unlink-whatsapp="handleUnlinkWhatsApp"
      />
    </section>

    <ReportAutoCheckinDiagnosticsPanel :groups="groups" />

    <ReportGroupDetailDrawer
      :model-value="store.drawerOpen"
      :group-id="store.activeGroupId"
      :group-meta="activeGroupMeta"
      :detail-state="store.activeDetail"
      :detail-loading="store.activeLoading?.detail || false"
      :users="users"
      @close="store.closeGroupDrawer()"
      @refresh="handleRefreshActiveGroup"
      @rerun-statistics="handleRerunStatisticsActive"
      @toggle-lock="handleToggleLock"
      @associate-sender="handleAssociateSender"
      @open-timeline="handleOpenTimeline"
    />

    <ReportAutoCheckinConfigModal
      v-model="showConfigModal"
      :config="configDraft"
      @save="handleSaveConfig"
    />

    <ReportContactMappingModal
      v-model="showMappingModal"
      :pending-whatsapp-id="mappingPendingJid"
      :pending-sender="mappingPendingSender"
      :users="users"
      @link="handleLinkUser"
    />

    <ReadingStateTimelineModal
      :show="showTimelineModal"
      :user="timelineUser"
      :timeline="timelineEntries"
      :loading="timelineLoading"
      @close="closeTimelineModal"
    />

    <div v-if="showDevicesModal" class="modal-overlay" @click="showDevicesModal = false">
      <div class="modal-content devices-modal" @click.stop>
        <h3 class="modal-header">设备管理</h3>
        <DeviceManager />
        <div class="modal-actions">
          <button class="btn-secondary" @click="showDevicesModal = false">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useReportOperations } from '../composables/use-report-operations'
import { useFeedback } from '../composables/use-feedback'
import apiService from '../services/api'
import api from '../services/http-client'

const feedback = useFeedback()
import { useCheckinLiveStore } from '../stores/checkin-live-store'
import { useReportOpsStore } from '../stores/report-ops-store'
import { useUserStore } from '../stores/user-store'
import DeviceManager from './DeviceManager.vue'
import ReadingStateTimelineModal from './ReadingStateTimelineModal.vue'
import ReportAutoCheckinConfigModal from './report/ReportAutoCheckinConfigModal.vue'
import ReportAutoCheckinDiagnosticsPanel from './report/ReportAutoCheckinDiagnosticsPanel.vue'
import ReportContactMappingModal from './report/ReportContactMappingModal.vue'
import ReportGroupDetailDrawer from './report/ReportGroupDetailDrawer.vue'
import ReportGroupOverviewGrid from './report/ReportGroupOverviewGrid.vue'
import ReportPendingQueue from './report/ReportPendingQueue.vue'
import ReportWorkbenchHeader from './report/ReportWorkbenchHeader.vue'
import ReportWhatsappIdentityPanel from './report/ReportWhatsappIdentityPanel.vue'

const store = useReportOpsStore()
const userStore = useUserStore()
const checkinLiveStore = useCheckinLiveStore()
const ops = useReportOperations()

const allGroups = ref([])
const groups = ref([])
const users = ref([])
const showConfigModal = ref(false)
const showDevicesModal = ref(false)
const showMappingModal = ref(false)
const configDraft = ref({ keywords: [], normalizationRules: [] })
const currentConfig = ref(null)
const healthLoading = ref(false)
const healthReport = ref({ success: true, healthy: true, files: [] })
const mappingPendingJid = ref('')
const mappingPendingSender = ref(null)
const showTimelineModal = ref(false)
const timelineUser = ref(null)
const timelineEntries = ref([])
const timelineLoading = ref(false)
const showWhatsAppIdentity = ref(false)
let reportLiveSyncTimer = null

const healthSummary = computed(() => {
  const files = Array.isArray(healthReport.value?.files) ? healthReport.value.files : []
  const unhealthyFiles = files.filter(file => file?.healthy === false).map(file => file.fileName)
  return {
    unhealthyCount: unhealthyFiles.length,
    unhealthyFiles,
    label: unhealthyFiles.length === 0
      ? '关键数据文件健康'
      : `关键数据文件异常 ${unhealthyFiles.length} 项`
  }
})

const overviewItems = computed(() => store.pinnedGroupIds.map(groupId => ({
  groupId,
  group: groups.value.find(group => group.id === groupId)
    || allGroups.value.find(group => group.id === groupId)
    || { id: groupId },
  overview: store.overviewByGroupId[groupId] || null,
  loadingState: store.loadingByGroupId[groupId] || {}
})))

const activeGroupMeta = computed(() =>
  groups.value.find(group => group.id === store.activeGroupId)
  || allGroups.value.find(group => group.id === store.activeGroupId)
  || null
)

function normalizeGroupIds(groupIds) {
  return Array.isArray(groupIds)
    ? groupIds.map(groupId => String(groupId || '').trim()).filter(Boolean)
    : []
}

function syncConfigDraft(config = {}) {
  configDraft.value = {
    ...(config || {}),
    keywords: Array.isArray(config?.keywords) ? [...config.keywords] : [],
    normalizationRules: Array.isArray(config?.normalizationRules)
      ? config.normalizationRules.map(rule => ({ ...rule }))
      : []
  }
}

function applyMonitoredGroups(config = {}) {
  const monitoredGroups = normalizeGroupIds(config.monitoredGroups)
  if (monitoredGroups.length === 0) {
    groups.value = []
    store.setPinnedGroupIds([])
    return
  }
  const monitoredSet = new Set(monitoredGroups)
  groups.value = allGroups.value.filter(group => monitoredSet.has(group.id))
  store.setPinnedGroupIds(monitoredGroups)
}

async function loadUsers() {
  await userStore.fetchUsers()
  users.value = Array.isArray(userStore.users) ? [...userStore.users] : []
}

async function loadReadingStateHealth() {
  healthLoading.value = true
  try {
    const response = await apiService.getReadingStateHealth()
    healthReport.value = response?.data || { success: false, healthy: false, files: [] }
  } catch (error) {
    healthReport.value = {
      success: false,
      healthy: false,
      files: [{ fileName: 'health-endpoint', healthy: false, error: error?.message || 'health_check_failed' }]
    }
  } finally {
    healthLoading.value = false
  }
}

async function loadConfigData() {
  const config = await ops.loadKeywords().catch(() => ({ keywords: [], normalizationRules: [] }))
  currentConfig.value = config
  syncConfigDraft(config)
  applyMonitoredGroups(config)
}

async function reloadOverviewIfNeeded() {
  if (store.pinnedGroupIds.length > 0) {
    await ops.loadOverview(store.pinnedGroupIds)
  }
}

async function reloadConfigAndOverview() {
  await loadConfigData()
  await reloadOverviewIfNeeded()
}

function clearReportLiveSyncTimer() {
  if (!reportLiveSyncTimer) return
  clearTimeout(reportLiveSyncTimer)
  reportLiveSyncTimer = null
}

async function refreshReportLiveData(event = null) {
  const eventType = String(event?.type || '')
  const eventUserId = String(event?.userId || '').trim()
  if (['reading_state_command_applied', 'user_state_recomputed'].includes(eventType) && eventUserId) {
    await userStore.fetchUserById(eventUserId)
    users.value = Array.isArray(userStore.users) ? [...userStore.users] : []
  } else {
    await loadUsers()
  }
  if (eventType !== 'stream_error') {
    await reloadOverviewIfNeeded()
  }
  if (store.drawerOpen && store.activeGroupId) {
    await ops.loadGroupDetail(store.activeGroupId)
  }
}

function scheduleReportLiveRefresh(event = null, delay = 200) {
  clearReportLiveSyncTimer()
  reportLiveSyncTimer = setTimeout(() => {
    reportLiveSyncTimer = null
    void refreshReportLiveData(event)
  }, delay)
}

function openConfigModal() {
  syncConfigDraft(currentConfig.value || {})
  showConfigModal.value = true
}

function openMappingModal({ pendingWhatsappId = '', pendingSender = null } = {}) {
  mappingPendingJid.value = pendingWhatsappId
  mappingPendingSender.value = pendingSender
  showMappingModal.value = true
}

watch(showMappingModal, async (open) => {
  if (open) {
    await loadUsers()
  }
})

watch(
  () => ({
    versions: [checkinLiveStore.versions.users, checkinLiveStore.versions.overview, checkinLiveStore.versions.groupDetail],
    lastEvent: checkinLiveStore.lastEvent
  }),
  ({ versions, lastEvent }, previousValue) => {
    const changed = versions.some((version, index) => version !== previousValue?.versions?.[index])
    if (changed) {
      scheduleReportLiveRefresh(lastEvent, checkinLiveStore.connectionStatus === 'connected' ? 0 : 200)
    }
  }
)

// SSE 引用计数守卫：本组件被 <KeepAlive> 包裹，首次挂载会同时触发 onMounted 与 onActivated，
// 之后每次切回分区还会再触发 onActivated。若无配对的 release，listenerCount 只增不减，
// 导致离开页面/登出后 SSE 仍在后台重连。用 isRetained 保证每个组件实例至多持有 1 次引用，
// retain/release 严格配对（onMounted+onActivated 只 retain 一次，onDeactivated+onUnmounted 只 release 一次）。
let isRetained = false
function retainLiveSync() {
  if (isRetained) return
  isRetained = true
  checkinLiveStore.retain()
}
function releaseLiveSync() {
  if (!isRetained) return
  isRetained = false
  checkinLiveStore.release()
}

onMounted(async () => {
  retainLiveSync()
  allGroups.value = await ops.loadGroups()
  groups.value = allGroups.value
  await loadUsers()
  await loadReadingStateHealth()
  await loadConfigData()
  await reloadOverviewIfNeeded()
})

onActivated(async () => {
  retainLiveSync()
  await loadReadingStateHealth()
  await reloadOverviewIfNeeded()
})

onDeactivated(() => {
  clearReportLiveSyncTimer()
  releaseLiveSync()
})

onUnmounted(() => {
  clearReportLiveSyncTimer()
  releaseLiveSync()
})

async function handlePinnedChange(ids) {
  const normalizedIds = normalizeGroupIds(ids)
  store.setPinnedGroupIds(normalizedIds)
  try {
    const savedConfig = await ops.saveMonitoredGroups(normalizedIds)
    currentConfig.value = savedConfig
    syncConfigDraft(savedConfig)
  } catch (error) {
    console.error('同步监控群组失败:', error)
  }
  if (normalizedIds.length > 0) {
    await ops.loadOverview(normalizedIds)
  } else {
    store.queueItems = []
  }
}

function handleOpenGroup(groupId) {
  store.openGroupDrawer(groupId)
  void ops.loadGroupDetail(groupId)
}

async function handleRefreshGroup(groupId) {
  const result = await ops.refreshGroup(groupId)
}

async function handleRerunStatistics(groupId) {
  await ops.rerunStatistics(groupId)
}

async function handleRefreshActiveGroup() {
  if (store.activeGroupId) await handleRefreshGroup(store.activeGroupId)
}

function handleRerunStatisticsActive() {
  if (store.activeGroupId) void handleRerunStatistics(store.activeGroupId)
}

async function handleToggleLock(record) {
  await ops.toggleRecordLock(store.activeGroupId, record)
}

async function handleSaveConfig(updatedConfig) {
  const savedConfig = await ops.saveKeywords(updatedConfig)
  currentConfig.value = savedConfig
  syncConfigDraft(savedConfig)
  applyMonitoredGroups(savedConfig)
  await loadUsers()
  await reloadOverviewIfNeeded()
  showConfigModal.value = false
}

async function handleForceCheckinFromQueue(item) {
  const text = String(item?.rawText || item?.normalizedText || '').trim()
  if (!text) return
  if (!(await feedback.confirm(`确认将这条消息直接记为打卡？\n\n${text}`, { confirmText: '记录打卡' }))) return
  await ops.forceCheckinNoKeywordItems([item.id])
  await reloadOverviewIfNeeded()
}

async function handleAddKeywordFromQueue(item) {
  const suggestion = String(item?.rawText || item?.normalizedText || '').trim()
  const keyword = prompt('请输入要加入的关键词', suggestion)
  if (!keyword || !keyword.trim()) return
  await ops.addNoKeywordAsKeyword({ ids: [item.id], keyword: keyword.trim() })
  await reloadConfigAndOverview()
}

async function handleAddNormalizationFromQueue(item) {
  const defaultFrom = String(item?.rawText || '').trim()
  const defaultTo = String(item?.normalizedText || '').trim() || defaultFrom
  const from = prompt('请输入归一规则原文 from', defaultFrom)
  if (!from || !from.trim()) return
  const to = prompt('请输入归一规则目标 to', defaultTo)
  if (!to || !to.trim()) return
  await ops.addNoKeywordAsNormalization({ ids: [item.id], from: from.trim(), to: to.trim() })
  await reloadConfigAndOverview()
}

async function handleDismissFromQueue(item) {
  await ops.dismissNoKeywordItems([item.id])
  await reloadOverviewIfNeeded()
}

async function refreshAfterIdentityChange(message) {
  await loadUsers()
  await reloadOverviewIfNeeded()
  if (message) feedback.success(message)
}

function handleAssociateSenderFromQueue(item) {
  openMappingModal({
    pendingWhatsappId: item?.senderId || item?.senderJid || '',
    pendingSender: item || null
  })
}

async function handleBindIdentityUser({ user, whatsappId }) {
  if (!user?.id || !whatsappId) return
  await ops.linkUser(user.id, whatsappId)
  await refreshAfterIdentityChange('已绑定 WhatsApp 身份')
}

async function handleCompleteIdentityUser(payload) {
  const user = payload?.user || payload
  const whatsappId = payload?.whatsappId || user?.whatsapp_lid || user?.whatsapp_contact_id || ''
  if (!user?.id || !whatsappId) {
    feedback.error('该读经用户缺少可补全的 WhatsApp 身份')
    return
  }
  await ops.linkUser(user.id, whatsappId)
  await refreshAfterIdentityChange('已补全 WhatsApp 身份')
}

async function handleUnbindIdentityUser({ user } = {}) {
  if (!user?.id) return
  if (!(await feedback.confirm(`确认取消「${user.name || user.id}」的 WhatsApp 关联？`, { confirmText: '取消关联' }))) return
  await ops.unlinkUser(user)
  await refreshAfterIdentityChange('已取消 WhatsApp 关联')
}

async function handleCreateUserFromIdentity(item) {
  await ops.markSenderAsReadingUser(item)
  await refreshAfterIdentityChange('已创建读经用户')
}

async function handleUpdateIdentityUserGroup({ user, groupId }) {
  const userId = String(user?.id || '').trim()
  if (!userId) return
  await userStore.updateUser(userId, { primaryGroupId: groupId || null })
  users.value = Array.isArray(userStore.users) ? [...userStore.users] : []
  await reloadOverviewIfNeeded()
  feedback.success('已更新读经组')
}

async function handleIgnoreIdentitySender(item) {
  await ops.ignoreIdentitySender(item)
  await reloadConfigAndOverview()
  feedback.success('已忽略该发送者')
}

async function handleUnignoreIdentitySender(item) {
  await ops.unignoreIdentitySender(item)
  await reloadConfigAndOverview()
  feedback.success('已取消忽略该发送者')
}

async function handleUnlinkWhatsApp({ userId, userName }) {
  if (!userId) return
  if (!confirm(`确认解除用户"${userName}"的 WhatsApp 绑定？`)) return

  try {
    const response = await api.delete(`/whatsapp/users/${userId}/unlink-whatsapp`)

    if (!response.data?.success) {
      throw new Error(response.data?.error || '解绑失败')
    }

    await loadUsers()
    await reloadOverviewIfNeeded()
    feedback.success(`已解除"${userName}"的 WhatsApp 绑定`)
  } catch (error) {
    console.error('解绑 WhatsApp 失败:', error)
    const message = error.response?.data?.error || error.message || '解绑失败'
    feedback.error(message)
  }
}

function handleAssociateSender(message) {
  openMappingModal({
    pendingWhatsappId: message?.from?.id || '',
    pendingSender: {
      senderName: message?.from?.name || message?.from?.id || '',
      groupName: activeGroupMeta.value?.name || activeGroupMeta.value?.subject || store.activeGroupId,
      message: message?.message || '',
      timestamp: message?.timestamp || null
    }
  })
}

async function handleLinkUser({ userId, whatsappId }) {
  await ops.linkUser(userId, whatsappId)
  await loadUsers()
  await reloadOverviewIfNeeded()
  showMappingModal.value = false
}

async function handleOpenTimeline(user) {
  const userId = String(user?.id || '').trim()
  if (!userId) return
  timelineUser.value = user
  timelineEntries.value = []
  showTimelineModal.value = true
  timelineLoading.value = true
  try {
    const response = await apiService.getReadingStateTimeline(userId)
    timelineEntries.value = Array.isArray(response?.data?.timeline) ? response.data.timeline : []
  } catch (error) {
    console.error('加载状态时间线失败:', error)
    feedback.error('加载状态时间线失败')
  } finally {
    timelineLoading.value = false
  }
}

function closeTimelineModal() {
  showTimelineModal.value = false
  timelineUser.value = null
  timelineEntries.value = []
  timelineLoading.value = false
}
</script>

<style scoped>
.live-sync-banner,
.health-banner {
  align-self: flex-start;
  border-radius: 999px;
  font-size: 0.75rem;
  padding: 0.25rem 0.65rem;
}
.live-sync-banner { background: #e2e8f0; color: #334155; }
.live-sync-banner.status-connected { background: #dcfce7; color: #166534; }
.live-sync-banner.status-reconnecting,
.live-sync-banner.status-connecting { background: #fef3c7; color: #92400e; }
.live-sync-banner.status-error { background: #fee2e2; color: #b91c1c; }
.health-banner { background: #ecfeff; color: #0f766e; display: inline-flex; gap: 0.5rem; flex-wrap: wrap; }
.health-banner.unhealthy { background: #fff7ed; color: #c2410c; }
.modal-overlay { position: fixed; inset: 0; z-index: 900; background: rgba(0, 0, 0, 0.4); display: flex; justify-content: center; align-items: center; }
.modal-content { background: white; border-radius: 0.75rem; padding: 1.5rem; max-width: 600px; width: 90%; max-height: 80vh; overflow-y: auto; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25); }
.modal-header { margin: 0 0 1rem; font-size: 1.125rem; font-weight: 600; color: #1e293b; }
.modal-actions { display: flex; justify-content: flex-end; margin-top: 1rem; }
.btn-secondary { padding: 0.5rem 1rem; border: 1px solid #e2e8f0; border-radius: 0.5rem; background: #f1f5f9; color: #475569; cursor: pointer; }
.devices-modal { max-width: 700px; }
.whatsapp-identity-shell {
  display: grid;
  gap: 0.75rem;
}
.whatsapp-identity-toggle {
  align-items: center;
  align-self: flex-start;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  color: #1e293b;
  cursor: pointer;
  display: inline-flex;
  font-weight: 700;
  gap: 0.5rem;
  padding: 0.625rem 0.875rem;
}
.identity-toggle-count {
  background: #e0f2fe;
  border-radius: 999px;
  color: #0369a1;
  font-size: 0.75rem;
  padding: 0.125rem 0.5rem;
}
.identity-toggle-icon {
  color: #64748b;
  font-size: 0.75rem;
  font-weight: 600;
}
</style>
