<template>
  <section class="ledger-mini-panel">
    <div v-if="!hasGroups" class="ledger-empty">请先在运营台配置监控群组</div>
    <template v-else>
      <ReportLedgerOverviewBar
        :mode="mode"
        :business-date="businessDate"
        :keyword="keyword"
        :stats="stats"
        :selected-count="selectedIds.length"
        :root-cause-summary="rootCauseSummary"
        :type-filter="typeFilter"
        :loading="loading"
        :has-groups="hasGroups"
        :no-keyword-suggestions="noKeywordSuggestions"
        :type-label="typeLabel"
        @refresh="loadLedger"
        @update:mode="mode = $event"
        @update:business-date="businessDate = $event"
        @update:keyword="keyword = $event"
        @update:type-filter="typeFilter = $event"
      />

      <ReportLedgerBatchToolbar
        :loading="actionLoading"
        :selected-count="selectedIds.length"
        :can-batch-pass="canBatchPass"
        :can-batch-repair="canBatchRepair"
        :can-batch-accept="canBatchAccept"
        :can-batch-lock="canBatchLock"
        :can-batch-auto-fix="canBatchAutoFix"
        :can-batch-keyword="canBatchKeyword"
        :can-batch-normalization="canBatchNormalization"
        :can-batch-dismiss="canBatchDismiss"
        @pass="passIds(selectedRows.map(item => item.id), selectedRows)"
        @repair="passIds(selectedRows.map(item => item.id), selectedRows)"
        @accept-current="acceptCurrentRows(selectedRows)"
        @lock-records="lockRecordRows(selectedRows)"
        @auto-fix="autoFixRows(selectedRows)"
        @add-keyword="addKeywordRows(selectedRows)"
        @add-normalization="addNormalizationRows(selectedRows)"
        @dismiss="dismissRows(selectedRows)"
      />

      <ReportLedgerTable
        :loading="loading"
        :error="error"
        :filtered-rows="filteredRows"
        :grouped-rows="groupedRows"
        :selectable-ids="selectableIds"
        :selected-ids="selectedIds"
        :all-selectable-checked="allSelectableChecked"
        :expanded-ids="expandedIds"
        :timeline-by-user-id="timelineByUserId"
        :timeline-loading-by-user-id="timelineLoadingByUserId"
        :type-label="typeLabel"
        :type-class="typeClass"
        :action-hint="actionHint"
        @toggle-all="toggleAllSelectable"
        @toggle-one="toggleOne($event.id, $event.checked)"
        @toggle-expanded="toggleExpanded"
        @row-action="handleRowAction"
      />
    </template>

    <ReportLedgerLinkModal
      :show="showLinkModal"
      :target="linkTarget"
      :selected-user-id="selectedUserId"
      :users="devotionalUsers"
      :loading="actionLoading"
      @close="closeLinkModal"
      @confirm="confirmLink"
      @update:selected-user-id="selectedUserId = $event"
    />
  </section>
</template>

<script setup>
import { ref } from 'vue'
import { useReportOperations } from '../../composables/use-report-operations'
import { useCheckinLedger } from '../../composables/use-checkin-ledger'
import ReportLedgerBatchToolbar from './ReportLedgerBatchToolbar.vue'
import ReportLedgerLinkModal from './ReportLedgerLinkModal.vue'
import ReportLedgerOverviewBar from './ReportLedgerOverviewBar.vue'
import ReportLedgerTable from './ReportLedgerTable.vue'

const ops = useReportOperations()
const {
  actionHint,
  actionLoading,
  allSelectableChecked,
  businessDate,
  canBatchAccept,
  canBatchAutoFix,
  canBatchDismiss,
  canBatchKeyword,
  canBatchLock,
  canBatchNormalization,
  canBatchPass,
  canBatchRepair,
  devotionalUsers,
  error,
  expandedIds,
  filteredRows,
  groupedRows,
  hasGroups,
  keyword,
  loadLedger,
  loading,
  mode,
  noKeywordSuggestions,
  passIds,
  rootCauseSummary,
  selectedIds,
  selectedRows,
  selectableIds,
  stats,
  timelineByUserId,
  timelineLoadingByUserId,
  toggleAllSelectable,
  toggleExpanded,
  toggleOne,
  typeClass,
  typeFilter,
  typeLabel,
  acceptCurrentRows,
  addKeywordRows,
  addNormalizationRows,
  autoFixRows,
  dismissRows,
  lockRecordRows,
} = useCheckinLedger()

const showLinkModal = ref(false)
const linkTarget = ref(null)
const selectedUserId = ref('')

function openLinkModal(item) {
  linkTarget.value = item
  selectedUserId.value = ''
  showLinkModal.value = true
}

function closeLinkModal() {
  showLinkModal.value = false
  linkTarget.value = null
  selectedUserId.value = ''
}

async function confirmLink() {
  if (!linkTarget.value?.senderId || !selectedUserId.value) return
  try {
    await ops.linkUser(selectedUserId.value, linkTarget.value.senderId)
    closeLinkModal()
    await loadLedger()
  } catch (error) {
    window.alert(`关联失败: ${error?.message || '请重试'}`)
  }
}

async function unlockAndApply(item) {
  try {
    await ops.toggleRecordLock(item.groupId, {
      id: item.recordId,
      whatsappId: item.senderId,
      date: item.parsedDate || item.date,
      locked: true,
    })
    await loadLedger()
  } catch (error) {
    window.alert(`通过并解锁失败: ${error?.message || '请重试'}`)
  }
}

async function handleRowAction({ action, item }) {
  switch (action) {
    case 'add-keyword':
      await addKeywordRows([item])
      break
    case 'add-normalization':
      await addNormalizationRows([item])
      break
    case 'auto-fix':
      await autoFixRows([item])
      break
    case 'open-link':
      openLinkModal(item)
      break
    case 'unlock-and-apply':
      await unlockAndApply(item)
      break
    case 'pass':
    case 'repair':
      await passIds([item.id], [item])
      break
    case 'accept-current':
      await acceptCurrentRows([item])
      break
    case 'dismiss':
      await dismissRows([item])
      break
    default:
      break
  }
}
</script>

<style scoped>
.ledger-mini-panel {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  padding: 1rem;
}

.ledger-empty {
  padding: 1rem 0.5rem;
  color: #64748b;
  font-size: 0.875rem;
}
</style>
