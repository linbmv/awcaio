<template>
  <div class="report-workbench">
    <!-- 头部：群组选择 + 全局入口 -->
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
      <span v-if="healthLoading">数据健康检查中...</span>
      <template v-else>
        <span>{{ healthSummary.label }}</span>
        <span v-if="healthSummary.unhealthyFiles.length" class="health-files">
          {{ healthSummary.unhealthyFiles.join(' / ') }}
        </span>
      </template>
    </div>

    <ReportLedgerMiniPanel />

    <!-- 中部：三张群组总览卡 -->
    <ReportGroupOverviewGrid
      :items="overviewItems"
      :loading="store.overviewLoading"
      @open-group="handleOpenGroup"
      @refresh-group="handleRefreshGroup"
      @rerun-statistics="handleRerunStatistics"
    />

    <!-- 下部：全群待处理队列 -->
    <ReportPendingQueue
      :items="store.queueItems"
      :loading="store.queueLoading"
      @force-checkin="handleForceCheckinFromQueue"
      @apply-keyword="handleAddKeywordFromQueue"
      @apply-normalization="handleAddNormalizationFromQueue"
      @fix-missing="handleFixMissingFromQueue"
      @associate-sender="handleAssociateSenderFromQueue"
      @dismiss="handleDismissFromQueue"
    />

    <!-- 右侧：群组详情抽屉 -->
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
      @audit="handleAudit"
      @toggle-lock="handleToggleLock"
      @associate-sender="handleAssociateSender"
    />

    <!-- 打卡识别统一配置模态框 -->
    <ReportAutoCheckinConfigModal
      v-model="showConfigModal"
      :config="configDraft"
      @save="handleSaveConfig"
    />

    <!-- 联系人映射模态框 -->
    <ReportContactMappingModal
      v-model="showMappingModal"
      :selected-user="mappingSelectedUser"
      :pending-whatsapp-id="mappingPendingJid"
      :pending-sender="mappingPendingSender"
      :users="users"
      :contacts="contacts"
      :contacts-loading="contactsLoading"
      @link="handleLinkUser"
      @load-contacts="handleLoadContacts"
    />

    <!-- 设备管理模态框 -->
    <div v-if="showDevicesModal" class="modal-overlay" @click="showDevicesModal = false">
      <div class="modal-content devices-modal" @click.stop>
        <h3 class="modal-header">设备管理</h3>
        <DeviceManager />
        <div class="modal-actions">
          <button @click="showDevicesModal = false" class="btn-secondary">关闭</button>
        </div>
      </div>
    </div>

    <!-- 审核结果模态框 -->
    <div v-if="showAuditModal" class="modal-overlay" @click="showAuditModal = false">
      <div class="modal-content audit-modal" @click.stop>
        <h3 class="modal-header">打卡审核结果</h3>
        <div v-if="auditResult" class="audit-content">
          <div class="audit-stats">
            <div class="stat-item">
              <span class="label">总消息数：</span>
              <span class="value">{{ auditResult.stats?.totalMessages }}</span>
            </div>
            <div class="stat-item">
              <span class="label">包含关键词：</span>
              <span class="value">{{ auditResult.stats?.messagesWithKeyword }}</span>
            </div>
            <div class="stat-item">
              <span class="label">已有打卡记录：</span>
              <span class="value valid">{{ auditResult.stats?.hasCheckin }}</span>
            </div>
            <div class="stat-item">
              <span class="label">缺少打卡记录：</span>
              <span class="value error">{{ auditResult.stats?.missingCheckin }}</span>
            </div>
          </div>
          <div v-if="auditResult.issues?.length" class="audit-issues">
            <h4>问题列表（{{ auditResult.issues.length }} 个）：</h4>
            <ul class="issue-list">
              <li v-for="(issue, idx) in auditResult.issues" :key="idx" class="issue-item">
                <span class="issue-type">{{ issue.type }}</span>
                <span class="issue-message">{{ issue.message }}</span>
              </li>
            </ul>
          </div>
          <div v-else class="no-issues">没有发现问题</div>
          <div v-if="auditResult?.fixed !== undefined" class="fix-result">
            已自动修复 {{ auditResult.fixed }} 条记录
          </div>
        </div>
        <div class="modal-actions">
          <button
            v-if="auditResult?.stats?.missingCheckin > 0 && auditResult?.fixed === undefined"
            @click="handleAutoFix"
            class="btn-primary"
            :disabled="fixLoading"
          >
            {{ fixLoading ? '修复中...' : '自动修复' }}
          </button>
          <button @click="showAuditModal = false" class="btn-secondary">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onActivated, onUnmounted, watch } from 'vue'
import { useReportOpsStore } from '../stores/report-ops-store'
import { useUserStore } from '../stores/user-store'
import { useCheckinLiveStore } from '../stores/checkin-live-store'
import { useReportOperations } from '../composables/use-report-operations'
import apiService from '../services/api'
import ReportWorkbenchHeader from './report/ReportWorkbenchHeader.vue'
import ReportLedgerMiniPanel from './report/ReportLedgerMiniPanel.vue'
import ReportGroupOverviewGrid from './report/ReportGroupOverviewGrid.vue'
import ReportPendingQueue from './report/ReportPendingQueue.vue'
import ReportGroupDetailDrawer from './report/ReportGroupDetailDrawer.vue'
import ReportAutoCheckinConfigModal from './report/ReportAutoCheckinConfigModal.vue'
import ReportContactMappingModal from './report/ReportContactMappingModal.vue'
import DeviceManager from './DeviceManager.vue'

const store = useReportOpsStore()
const userStore = useUserStore()
const checkinLiveStore = useCheckinLiveStore()
const ops = useReportOperations()

// 所有群组（用于按 monitoredGroups 重新过滤）
const allGroups = ref([])

// 群组列表（供选择器使用）
const groups = ref([])

// 用户列表
const users = ref([])

// UI 状态
const showConfigModal = ref(false)
const showDevicesModal = ref(false)
const showAuditModal = ref(false)
const showMappingModal = ref(false)
const configDraft = ref({ keywords: [], normalizationRules: [] })
const auditResult = ref(null)
const fixLoading = ref(false)
const currentConfig = ref(null)
const healthLoading = ref(false)
const healthReport = ref({ success: true, healthy: true, files: [] })
let reportLiveSyncTimer = null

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

// 联系人映射状态
const mappingSelectedUser = ref(null)
const mappingPendingJid = ref('')
const mappingPendingSender = ref(null)
const contacts = ref([])
const contactsLoading = ref(false)

async function loadUsers() {
  try {
    await userStore.fetchUsers()
    users.value = Array.isArray(userStore.users) ? [...userStore.users] : []
  } catch (error) {
    console.error('加载用户列表失败:', error)
  }
}

const healthSummary = computed(() => {
  const files = Array.isArray(healthReport.value?.files) ? healthReport.value.files : []
  const unhealthyFiles = files.filter(file => file?.healthy === false).map(file => file.fileName)
  return {
    unhealthyCount: unhealthyFiles.length,
    unhealthyFiles,
    label: unhealthyFiles.length === 0
      ? '关键数据文件健康'
      : `关键数据文件异常 ${unhealthyFiles.length} 项`,
  }
})

function clearReportLiveSyncTimer() {
  if (!reportLiveSyncTimer) return
  clearTimeout(reportLiveSyncTimer)
  reportLiveSyncTimer = null
}

async function refreshReportLiveData(event = null) {
  try {
    const eventType = String(event?.type || '')
    const eventUserId = event?.userId ? String(event.userId).trim() : ''
    const shouldPatchSingleUser = ['reading_state_command_applied', 'user_state_recomputed'].includes(eventType)
      && Boolean(eventUserId)

    if (shouldPatchSingleUser && typeof userStore.fetchUserById === 'function') {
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
  } catch (error) {
    console.error('实时同步运营台数据失败:', error)
  }
}

function scheduleReportLiveRefresh(event = null, delay = 200) {
  clearReportLiveSyncTimer()
  reportLiveSyncTimer = setTimeout(() => {
    reportLiveSyncTimer = null
    void refreshReportLiveData(event)
  }, delay)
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
      files: [{ fileName: 'health-endpoint', healthy: false, error: error?.message || 'health_check_failed' }],
    }
  } finally {
    healthLoading.value = false
  }
}

async function loadConfigData() {
  try {
    const config = await ops.loadKeywords()
    currentConfig.value = config
    syncConfigDraft(config)
    applyMonitoredGroups(config)
  } catch {
    currentConfig.value = { keywords: [], normalizationRules: [] }
    syncConfigDraft(currentConfig.value)
  }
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

function openConfigModal() {
  syncConfigDraft(currentConfig.value || {})
  showConfigModal.value = true
}

watch(showMappingModal, async (open) => {
  if (!open) return
  await loadUsers()
})

watch(
  () => ({
    versions: [
      checkinLiveStore.versions.users,
      checkinLiveStore.versions.overview,
      checkinLiveStore.versions.groupDetail,
    ],
    lastEvent: checkinLiveStore.lastEvent,
  }),
  ({ versions, lastEvent }, previousValue) => {
    const [usersVersion, overviewVersion, detailVersion] = versions
    const [previousUsersVersion, previousOverviewVersion, previousDetailVersion] = previousValue?.versions || []
    const changed = usersVersion !== previousUsersVersion
      || overviewVersion !== previousOverviewVersion
      || detailVersion !== previousDetailVersion
    if (!changed) return
    scheduleReportLiveRefresh(lastEvent, checkinLiveStore.connectionStatus === 'connected' ? 0 : 200)
  }
)

// 计算总览卡片数据
const overviewItems = computed(() =>
  store.pinnedGroupIds.map(gid => ({
    groupId: gid,
    group: groups.value.find(g => g.id === gid) || allGroups.value.find(g => g.id === gid) || { id: gid },
    overview: store.overviewByGroupId[gid] || null,
    loadingState: store.loadingByGroupId[gid] || {}
  }))
)

// 当前活跃群组元数据
const activeGroupMeta = computed(() =>
  groups.value.find(g => g.id === store.activeGroupId) || allGroups.value.find(g => g.id === store.activeGroupId) || null
)

// 初始化
onMounted(async () => {
  // 加载群组列表
  checkinLiveStore.retain()
  allGroups.value = await ops.loadGroups()
  groups.value = allGroups.value

  // 加载用户列表
  await loadUsers()
  await loadReadingStateHealth()

  // 加载配置
  await loadConfigData()
  applyMonitoredGroups(currentConfig.value || {})

  // 如果有固定群组，加载总览
  if (store.pinnedGroupIds.length > 0) {
    await ops.loadOverview(store.pinnedGroupIds)
  }
})

// KeepAlive 恢复时软刷新
onActivated(async () => {
  if (store.pinnedGroupIds.length > 0) {
    await ops.loadOverview(store.pinnedGroupIds)
  }
  await loadReadingStateHealth()
})

onUnmounted(() => {
  clearReportLiveSyncTimer()
  checkinLiveStore.release()
})

// 固定群组变更
async function handlePinnedChange(ids) {
  const normalizedIds = normalizeGroupIds(ids)
  store.setPinnedGroupIds(normalizedIds)

  // 同步到后端 monitoredGroups 配置，确保刷新后不丢失
  try {
    const savedConfig = await ops.saveMonitoredGroups(normalizedIds)
    currentConfig.value = savedConfig
    syncConfigDraft(savedConfig)
  } catch (e) {
    console.error('同步监控群组到后端失败:', e)
  }

  // 重新加载全量总览（聚合接口需要全部群组 ID 才能返回完整的待处理队列）
  if (normalizedIds.length > 0) {
    await ops.loadOverview(normalizedIds)
  } else {
    store.queueItems = []
  }
}

// 打开群组详情
function handleOpenGroup(groupId) {
  store.openGroupDrawer(groupId)
  ops.loadGroupDetail(groupId)
}

// 刷新群组
async function handleRefreshGroup(groupId) {
  try {
    const data = await ops.refreshGroup(groupId)
    alert(data?.message || '刷新完成')
  } catch (e) {
    alert('刷新失败: ' + e.message)
  }
}

// 补跑统计
async function handleRerunStatistics(groupId) {
  try {
    await ops.rerunStatistics(groupId)
    alert('统计发送完成')
  } catch (e) {
    alert('统计失败: ' + e.message)
  }
}

// 刷新当前抽屉群组
async function handleRefreshActiveGroup() {
  if (store.activeGroupId) {
    await handleRefreshGroup(store.activeGroupId)
  }
}

// 补跑当前抽屉群组统计
function handleRerunStatisticsActive() {
  if (store.activeGroupId) {
    handleRerunStatistics(store.activeGroupId)
  }
}

// 审核打卡
async function handleAudit() {
  try {
    const data = await ops.auditGroup(store.activeGroupId)
    auditResult.value = data
    showAuditModal.value = true
  } catch (e) {
    alert('审核失败: ' + e.message)
  }
}

// 自动修复
async function handleAutoFix() {
  fixLoading.value = true
  try {
    const data = await ops.auditGroup(store.activeGroupId, { autoFix: true })
    auditResult.value = data
    alert(`已修复 ${data.fixed} 条记录`)
    if (store.activeGroupId) {
      await ops.loadGroupDetail(store.activeGroupId)
    }
  } catch (e) {
    alert('修复失败: ' + e.message)
  } finally {
    fixLoading.value = false
  }
}

// 切换记录锁定
async function handleToggleLock(record) {
  try {
    await ops.toggleRecordLock(store.activeGroupId, record)
  } catch (e) {
    alert('锁定操作失败: ' + e.message)
  }
}

// 保存统一配置
async function handleSaveConfig(updatedConfig) {
  try {
    const savedConfig = await ops.saveKeywords(updatedConfig)
    currentConfig.value = savedConfig
    syncConfigDraft(savedConfig)
    applyMonitoredGroups(savedConfig)
    await loadUsers()
    alert('打卡识别配置已保存')
    showConfigModal.value = false
  } catch (e) {
    alert('保存失败: ' + e.message)
  }
}

async function handleForceCheckinFromQueue(item) {
  try {
    const text = (item?.rawText || item?.normalizedText || '').trim()
    if (!text) {
      alert('缺少消息内容，无法确认打卡')
      return
    }

    const confirmed = confirm(`确认将这条消息直接记为打卡？\n\n${text}`)
    if (!confirmed) return

    const data = await ops.forceCheckinNoKeywordItems([item.id])
    await reloadOverviewIfNeeded()
    alert(data?.message || '已确认打卡')
  } catch (e) {
    alert('确认打卡失败: ' + e.message)
  }
}

async function handleAddKeywordFromQueue(item) {
  try {
    const suggestion = (item?.rawText || item?.normalizedText || '').trim()
    const keyword = prompt('请输入要加入的关键词', suggestion)
    if (!keyword || !keyword.trim()) return

    await ops.addNoKeywordAsKeyword({
      ids: [item.id],
      keyword: keyword.trim()
    })

    await reloadConfigAndOverview()
    alert('已加入关键词并从待处理移除')
  } catch (e) {
    alert('加入关键词失败: ' + e.message)
  }
}

async function handleAddNormalizationFromQueue(item) {
  try {
    const defaultFrom = (item?.rawText || '').trim()
    const defaultTo = (item?.normalizedText || '').trim() || defaultFrom
    const from = prompt('请输入归一规则：原文 from', defaultFrom)
    if (!from || !from.trim()) return
    const to = prompt('请输入归一规则：目标 to', defaultTo)
    if (!to || !to.trim()) return

    await ops.addNoKeywordAsNormalization({
      ids: [item.id],
      from: from.trim(),
      to: to.trim()
    })

    await reloadConfigAndOverview()
    alert('已加入归一规则并从待处理移除')
  } catch (e) {
    alert('加入归一规则失败: ' + e.message)
  }
}

// 待处理队列：补录缺失打卡记录
async function handleFixMissingFromQueue(item) {
  try {
    const groupId = item.groupId
    if (!groupId) {
      alert('缺少群组信息，无法补录')
      return
    }
    const data = await ops.auditGroup(groupId, { autoFix: true })
    alert(`已自动补录 ${data.fixed || 0} 条记录`)
    await reloadOverviewIfNeeded()
  } catch (e) {
    alert('补录失败: ' + e.message)
  }
}

// 待处理队列：关联未匹配发送者
function handleAssociateSenderFromQueue(item) {
  const jid = item.senderId
  if (!jid) {
    alert('缺少发送者信息，无法关联')
    return
  }
  mappingSelectedUser.value = null
  mappingPendingJid.value = jid
  mappingPendingSender.value = {
    senderName: item.summary || '',
    message: '',
    timestamp: '',
    groupName: ''
  }
  const gid = item.groupId
  if (gid) {
    const g = groups.value.find(x => x.id === gid) || allGroups.value.find(x => x.id === gid)
    if (g) {
      mappingPendingSender.value.groupName = g.name || g.subject || gid
    }
  }
  showMappingModal.value = true
}

// 待处理队列：忽略条目
async function handleDismissFromQueue(items) {
  try {
    const arr = Array.isArray(items) ? items : [items]
    await ops.dismissNoKeywordItems(arr.map(i => i.id))
    await reloadOverviewIfNeeded()
  } catch (e) {
    alert('忽略失败: ' + e.message)
  }
}

// 联系人映射操作
async function handleLoadContacts() {
  contactsLoading.value = true
  try {
    contacts.value = await ops.loadContacts()
  } catch (e) {
    console.error('加载联系人失败:', e)
  } finally {
    contactsLoading.value = false
  }
}

async function handleLinkUser({ userId, whatsappId }) {
  try {
    await ops.linkUser(userId, whatsappId)
    await loadUsers()
    alert('关联成功')
    showMappingModal.value = false
    mappingSelectedUser.value = null
    mappingPendingJid.value = ''
    mappingPendingSender.value = null
    await reloadOverviewIfNeeded()
    if (store.activeGroupId) {
      await ops.loadGroupDetail(store.activeGroupId)
    }
  } catch (e) {
    alert('关联失败: ' + e.message)
  }
}

function openMappingForSender(message) {
  const jid = message?.from?.id
  if (!jid) return
  mappingSelectedUser.value = null
  mappingPendingJid.value = jid
  mappingPendingSender.value = {
    senderName: message?.from?.name || '',
    message: message?.message || '',
    timestamp: message?.timestamp || '',
    groupName: activeGroupMeta.value?.name || activeGroupMeta.value?.subject || activeGroupMeta.value?.id || store.activeGroupId || ''
  }
  showMappingModal.value = true
}

function handleAssociateSender(message) {
  const jid = message?.from?.id
  if (!jid) {
    alert('无法获取发送者 JID')
    return
  }
  openMappingForSender(message)
}
</script>

<style scoped>
.report-workbench {
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.live-sync-banner {
  align-self: flex-start;
  margin-top: -0.25rem;
  font-size: 0.75rem;
  border-radius: 999px;
  padding: 0.25rem 0.65rem;
  background: #e2e8f0;
  color: #334155;
}

.live-sync-banner.status-connected {
  background: #dcfce7;
  color: #166534;
}

.live-sync-banner.status-reconnecting,
.live-sync-banner.status-connecting {
  background: #fef3c7;
  color: #92400e;
}

.live-sync-banner.status-error {
  background: #fee2e2;
  color: #b91c1c;
}

.health-banner {
  align-self: flex-start;
  margin-top: -0.5rem;
  font-size: 0.75rem;
  border-radius: 999px;
  padding: 0.25rem 0.65rem;
  background: #ecfeff;
  color: #0f766e;
  display: inline-flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.health-banner.unhealthy {
  background: #fff7ed;
  color: #c2410c;
}

.health-files {
  color: inherit;
  opacity: 0.9;
}

/* 模态框通用样式 */
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  justify-content: center;
  align-items: center;
}

.modal-content {
  background: white;
  border-radius: 0.75rem;
  padding: 1.5rem;
  max-width: 600px;
  width: 90%;
  max-height: 80vh;
  overflow-y: auto;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
}

.modal-header {
  margin: 0 0 1rem;
  font-size: 1.125rem;
  font-weight: 600;
  color: #1e293b;
}

.modal-actions {
  display: flex;
  gap: 0.5rem;
  justify-content: flex-end;
  margin-top: 1rem;
  padding-top: 0.75rem;
  border-top: 1px solid #f1f5f9;
}

/* 审核结果 */
.audit-stats {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-bottom: 1rem;
}

.stat-item {
  display: flex;
  justify-content: space-between;
  font-size: 0.875rem;
}

.stat-item .label {
  color: #64748b;
}

.stat-item .value {
  font-weight: 600;
  color: #334155;
}

.stat-item .value.valid {
  color: #16a34a;
}

.stat-item .value.error {
  color: #dc2626;
}

.issue-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
}

.issue-item {
  display: flex;
  gap: 0.5rem;
  font-size: 0.8125rem;
  padding: 0.375rem 0.5rem;
  background: #fefce8;
  border-radius: 0.25rem;
}

.issue-type {
  font-weight: 600;
  color: #a16207;
}

.issue-message {
  color: #64748b;
}

.no-issues {
  color: #16a34a;
  font-size: 0.875rem;
  padding: 0.5rem 0;
}

.fix-result {
  color: #16a34a;
  font-size: 0.875rem;
  font-weight: 500;
  margin-top: 0.5rem;
}

/* 设备管理模态框 */
.devices-modal {
  max-width: 700px;
}

/* 按钮 */
.btn-primary,
.btn-secondary {
  padding: 0.5rem 1rem;
  border: none;
  border-radius: 0.5rem;
  cursor: pointer;
  font-size: 0.875rem;
  font-weight: 500;
  transition: background 0.15s;
}

.btn-primary {
  background: #2563eb;
  color: white;
}

.btn-primary:hover:not(:disabled) {
  background: #1d4ed8;
}

.btn-secondary {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #e2e8f0;
}

.btn-secondary:hover {
  background: #e2e8f0;
}

button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
