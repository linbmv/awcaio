<template>
  <div v-if="error" class="ledger-error">{{ error }}</div>
  <div v-if="loading" class="ledger-loading">加载中...</div>
  <div v-else-if="filteredRows.length === 0" class="ledger-empty">当前没有符合条件的台账记录</div>

  <div v-else class="ledger-table-wrap">
    <table class="ledger-table">
      <thead>
        <tr>
          <th v-if="selectableIds.length > 0" class="col-check">
            <input type="checkbox" :checked="allSelectableChecked" @change="$emit('toggle-all', $event)">
          </th>
          <th>类型</th>
          <th>群组</th>
          <th>发送者/用户</th>
          <th>内容</th>
          <th>日期</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody v-for="group in groupedRows" :key="group.type">
        <tr class="group-divider-row">
          <td :colspan="selectableIds.length > 0 ? 7 : 6">
            <strong>{{ typeLabel(group.type) }}</strong>
            <span class="group-divider-count">{{ group.items.length }} 项</span>
          </td>
        </tr>
        <template v-for="item in group.items" :key="item.id">
          <tr>
            <td v-if="selectableIds.length > 0" class="col-check">
              <input
                v-if="selectableIds.includes(item.id)"
                type="checkbox"
                :checked="selectedIds.includes(item.id)"
                @change="$emit('toggle-one', { id: item.id, checked: $event.target.checked })"
              >
            </td>
            <td>
              <span class="type-badge" :class="typeClass(item.type)">{{ typeLabel(item.type) }}</span>
            </td>
            <td class="cell-group">{{ item.groupName || item.groupId || '-' }}</td>
            <td class="cell-user">{{ item.userName || item.senderName || item.senderId || '-' }}</td>
            <td class="cell-text">
              <div class="raw-text">{{ item.rawText || item.summary || '-' }}</div>
              <div v-if="item.normalizedText && item.normalizedText !== item.rawText" class="normalized-text">归一后：{{ item.normalizedText }}</div>
              <div v-if="item.mismatchReason" class="normalized-text">异常原因：{{ item.mismatchReason }}</div>
              <div v-if="item.quality" class="meta-text">置信度 {{ item.quality.score }} 分 · {{ item.quality.level }}</div>
              <div v-if="item.quality?.riskTags?.length" class="meta-text">高风险：{{ item.quality.riskTags.join(' / ') }}</div>
              <div v-if="item.statusSemantic?.label" class="meta-text">{{ item.statusSemantic.label }}<span v-if="item.statusSemantic.sourceLabel"> · {{ item.statusSemantic.sourceLabel }}</span></div>
              <div v-if="item.days || item.parsedDate" class="meta-text">
                <span v-if="item.parsedDate">{{ item.parsedDate }}</span>
                <span v-if="item.days"> · {{ item.days }} 天</span>
              </div>
            </td>
            <td class="cell-date">{{ item.parsedDate || item.date || '-' }}</td>
            <td class="cell-actions">
              <button v-if="item.type === 'no_keyword'" class="btn-inline" @click="$emit('row-action', { action: 'add-keyword', item })">加关键词</button>
              <button v-if="item.type === 'no_keyword'" class="btn-inline" @click="$emit('row-action', { action: 'add-normalization', item })">加归一</button>
              <button v-if="item.type === 'missing_checkin'" class="btn-inline" @click="$emit('row-action', { action: 'auto-fix', item })">自动补录</button>
              <button v-if="item.type === 'unlinked_sender'" class="btn-inline" @click="$emit('row-action', { action: 'open-link', item })">关联成员</button>
              <button v-if="item.type === 'needs_review_locked'" class="btn-inline" @click="$emit('row-action', { action: 'unlock-and-apply', item })">通过并解锁</button>
              <button v-if="item.type === 'auto_success'" class="btn-inline" @click="$emit('row-action', { action: 'pass', item })">通过</button>
              <button v-if="item.type === 'state_mismatch'" class="btn-inline" @click="$emit('row-action', { action: 'repair', item })">修正状态</button>
              <button v-if="item.type === 'state_mismatch'" class="btn-inline" @click="$emit('row-action', { action: 'accept-current', item })">接受当前状态</button>
              <button v-if="item.type === 'candidate_pending' || item.type === 'no_keyword'" class="btn-inline danger" @click="$emit('row-action', { action: 'dismiss', item })">移除</button>
              <button v-if="item.userId" class="btn-inline" @click="$emit('toggle-expanded', item)">
                {{ expandedIds.includes(item.id) ? '收起' : '查看对比' }}
              </button>
              <span v-if="!item.userId && !['no_keyword','candidate_pending','missing_checkin','unlinked_sender','needs_review_locked','auto_success','state_mismatch'].includes(item.type)" class="action-hint">{{ actionHint(item) }}</span>
            </td>
          </tr>
          <tr v-if="expandedIds.includes(item.id)" class="detail-row">
            <td :colspan="selectableIds.length > 0 ? 7 : 6">
              <ReportLedgerRowDetail
                :item="item"
                :timeline="timelineByUserId[item.userId] || []"
                :timeline-loading="Boolean(timelineLoadingByUserId[item.userId])"
              />
            </td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>

<script setup>
import ReportLedgerRowDetail from './ReportLedgerRowDetail.vue'

defineProps({
  loading: Boolean,
  error: {
    type: String,
    default: '',
  },
  filteredRows: {
    type: Array,
    default: () => [],
  },
  groupedRows: {
    type: Array,
    default: () => [],
  },
  selectableIds: {
    type: Array,
    default: () => [],
  },
  selectedIds: {
    type: Array,
    default: () => [],
  },
  allSelectableChecked: Boolean,
  expandedIds: {
    type: Array,
    default: () => [],
  },
  timelineByUserId: {
    type: Object,
    default: () => ({}),
  },
  timelineLoadingByUserId: {
    type: Object,
    default: () => ({}),
  },
  typeLabel: {
    type: Function,
    required: true,
  },
  typeClass: {
    type: Function,
    required: true,
  },
  actionHint: {
    type: Function,
    required: true,
  },
})

defineEmits(['toggle-all', 'toggle-one', 'toggle-expanded', 'row-action'])
</script>

<style scoped>
.ledger-error {
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 0.5rem;
  padding: 0.75rem;
  margin-bottom: 0.75rem;
  font-size: 0.8125rem;
}

.ledger-loading,
.ledger-empty {
  padding: 1rem 0.5rem;
  color: #64748b;
  font-size: 0.875rem;
}

.ledger-table-wrap {
  overflow-x: auto;
}

.ledger-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8125rem;
}

.ledger-table th,
.ledger-table td {
  padding: 0.625rem 0.5rem;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: top;
  text-align: left;
}

.ledger-table th {
  color: #64748b;
  font-size: 0.75rem;
  font-weight: 600;
}

.group-divider-row td {
  background: #f8fafc;
  color: #475569;
}

.group-divider-count {
  margin-left: 0.5rem;
  color: #94a3b8;
}

.col-check {
  width: 2rem;
}

.type-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.15rem 0.5rem;
  border-radius: 9999px;
  font-size: 0.75rem;
  font-weight: 600;
}

.type--nokeyword {
  background: #ede9fe;
  color: #6d28d9;
}

.type--unlinked {
  background: #fef9c3;
  color: #a16207;
}

.type--missing {
  background: #fee2e2;
  color: #b91c1c;
}

.type--locked {
  background: #fde68a;
  color: #92400e;
}

.type--mismatch {
  background: #ffedd5;
  color: #c2410c;
}

.type--success {
  background: #dcfce7;
  color: #166534;
}

.cell-group,
.cell-user,
.cell-date {
  white-space: nowrap;
  color: #475569;
}

.cell-text {
  min-width: 18rem;
  max-width: 32rem;
}

.raw-text {
  color: #334155;
  word-break: break-word;
}

.normalized-text {
  margin-top: 0.25rem;
  color: #64748b;
  word-break: break-word;
}

.meta-text {
  margin-top: 0.25rem;
  color: #94a3b8;
  font-size: 0.75rem;
}

.cell-actions {
  min-width: 12rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.btn-inline {
  padding: 0.4rem 0.75rem;
  border: 1px solid #e2e8f0;
  background: #fff;
  color: #475569;
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  cursor: pointer;
}

.btn-inline.danger {
  color: #dc2626;
  border-color: #fecaca;
}

.action-hint {
  color: #94a3b8;
  font-size: 0.75rem;
}

.detail-row td {
  background: #fafafa;
}
</style>
