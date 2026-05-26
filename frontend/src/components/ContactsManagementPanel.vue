<template>
  <section class="contacts-panel" aria-label="联系人管理面板">
    <!-- 顶部标题 + 同步菜单 -->
    <header class="contacts-panel__header">
      <div class="contacts-panel__title">
        <h3>联系人管理</h3>
        <p>维护联系人主档、查看联系人与读经用户的对应关系，并同步 WhatsApp。</p>
      </div>

      <ContactSyncMenu
        :open="syncMenuOpen"
        :syncing="syncing"
        :importing-users="importingUsers"
        :importing-spreadsheet="importingSpreadsheet"
        :exporting-spreadsheet="exportingSpreadsheet"
        @toggle="toggleSyncMenu"
        @sync="runSync()"
        @sync-groups-only="runSync({ mode: 'groups-only' })"
        @pick-groups="openGroupPicker"
        @import-users="runImportUsers"
        @import-spreadsheet="openSpreadsheetPicker"
        @export-spreadsheet="exportSpreadsheet"
      />
      <button
        v-if="canManageSnapshots"
        type="button"
        class="snapshot-button"
        @click="openSnapshotsModal"
      >
        编辑回溯
      </button>
      <input
        ref="spreadsheetInput"
        class="file-input-hidden"
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        @change="importSpreadsheet"
      />
    </header>

    <!-- 绑定审计折叠卡 -->
    <ContactBindingAuditCard
      v-if="bindingAudit"
      :audit="bindingAudit"
      :open="isAuditExpanded"
      @toggle="toggleAuditExpanded"
      @refresh="loadBindingAudit"
    />

    <!-- 工具栏 -->
    <!-- Toolbar -->
    <ContactToolbar
      :search="search"
      :filter-group-id="filterGroupId"
      :filter-reading-user="filterReadingUser"
      :group-options="whatsappGroups"
      @update:search="setSearch"
      @update:filter-group-id="setFilterGroupId"
      @update:filter-reading-user="setFilterReadingUser"
      @change="debouncedLoadContacts"
      @refresh="loadContacts"
    />

    <p class="contacts-panel__hint">修改姓名会同步覆盖已关联读经用户；如果只是换绑定对象请使用"改绑/解绑"。</p>

    <!-- 批量选择工具栏 -->
    <div class="batch-toolbar" :class="{ 'batch-toolbar--active': selectionMode }">
      <button
        type="button"
        class="batch-toolbar__btn"
        :class="{ 'batch-toolbar__btn--active': selectionMode }"
        @click="toggleSelectionMode"
      >
        {{ selectionMode ? '退出多选' : '批量选择' }}
      </button>
      <template v-if="selectionMode">
        <button type="button" class="batch-toolbar__btn" @click="toggleSelectAllOnPage">
          {{ allCurrentPageSelected ? '取消本页全选' : '本页全选' }}
        </button>
        <button
          type="button"
          class="batch-toolbar__btn"
          :disabled="!selectedCount"
          @click="clearSelection"
        >
          清空选择
        </button>
        <span class="batch-toolbar__count">已选 {{ selectedCount }} 位</span>
        <button
          type="button"
          class="batch-toolbar__btn batch-toolbar__btn--danger"
          :disabled="!selectedCount || batchDeleting"
          @click="batchDeleteSelected"
        >
          {{ batchDeleting ? '删除中…' : `批量删除（${selectedCount}）` }}
        </button>
      </template>
    </div>

    <!-- 卡片网格 -->
    <!-- Contact cards -->
    <div v-if="loading" class="contacts-empty">加载中…</div>
    <div v-else-if="!sortedContacts.length" class="contacts-empty">暂无联系人</div>
    <div v-else class="contacts-grid">
      <ContactCard
        v-for="contact in sortedContacts"
        :key="contact.id"
        :contact="contact"
        :editing="editingId === contact.id"
        :edit-form="editForm"
        :menu-open="openMenuId === contact.id"
        :can-merge="Boolean(mergeCandidate(contact))"
        :audit-issue="hasAuditIssue(contact)"
        :audit-issue-text="auditIssueText(contact)"
        :relinking="relinkingContactId === contact.id"
        :linked-users="cardLinkedUsers(contact)"
        :linkable-users="cardLinkableUsers(contact)"
        :primary-group-options="primaryGroupOptions(contact)"
        :primary-group-id="resolveLinkedUserPrimaryGroupId(contact.linkedUserIds)"
        :selection-mode="selectionMode"
        :selected="isContactSelected(contact.id)"
        @update-edit-form="setEditForm"
        @save-edit="saveEdit(contact)"
        @cancel-edit="cancelEdit"
        @toggle-menu="toggleCardMenu(contact.id)"
        @menu-action="handleCardMenuAction($event, contact)"
        @toggle-relink="toggleRelink(contact)"
        @unlink-user="unlinkUser(contact)"
        @link-user="linkUser(contact, $event)"
        @set-primary-group="setPrimaryGroup(contact, $event)"
        @toggle-selected="toggleContactSelected(contact.id)"
      />
    </div>

    <ContactPager
      :total="total"
      :page="page"
      :total-pages="totalPages"
      :loading="loading"
      @prev="prevPage"
      @next="nextPage"
      @jump="jumpToPage"
    />

    <!-- Contact detail modal -->
    <div v-if="selectedContact" class="modal-backdrop" @click.self="closeSelectedContact">
      <div class="modal-shell">
        <ContactDetailPanel
          :contact="selectedContact"
          :contacts="contacts"
          :saving-directory="savingDirectoryContactId === selectedContact.id"
          @close="closeSelectedContact"
          @save-directory="saveDirectorySettings(selectedContact, $event)"
          @contact-updated="refreshUserMappings({ reloadContacts: true })"
        />
      </div>
    </div>

    <!-- 编辑回溯模态框 -->
    <ContactGroupPickerModal
      :open="groupPickerOpen"
      :groups="whatsappGroups"
      :syncing="syncing"
      @cancel="cancelGroupPicker"
      @confirm="confirmGroupPickerSync"
    />

    <div v-if="showSnapshotsModal" class="modal-backdrop" @click.self="closeSnapshotsModal">
      <div class="snapshot-modal" role="dialog" aria-modal="true" aria-labelledby="snapshot-modal-title">
        <header class="snapshot-modal__header">
          <h3 id="snapshot-modal-title">编辑回溯</h3>
          <button type="button" class="snapshot-modal__close" aria-label="关闭编辑回溯" @click="closeSnapshotsModal">×</button>
        </header>
        <p class="snapshot-modal__hint">点击"回溯"会将当前联系人详情数据覆盖为该快照；当前数据会自动另存为 pre-restore 快照，可再次回溯撤销。</p>
        <div class="snapshot-modal__toolbar">
          <input
            type="search"
            placeholder="搜索文件名 / 角色 / 操作 / 联系人ID"
            :value="snapshotsSearch"
            @input="setSnapshotsSearch($event.target.value)"
          />
          <button type="button" :disabled="snapshotsLoading" @click="loadSnapshots">刷新</button>
        </div>
        <div v-if="snapshotsLoading" class="snapshot-modal__empty">加载中…</div>
        <div v-else-if="!snapshotsItems.length" class="snapshot-modal__empty">没有匹配的快照</div>
        <table v-else class="snapshot-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>角色</th>
              <th>操作</th>
              <th>联系人 ID</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in snapshotsItems" :key="item.fileName">
              <td>{{ item.timestamp }}</td>
              <td>{{ item.role }}</td>
              <td>{{ item.action }}</td>
              <td class="snapshot-table__id">{{ item.contactId }}</td>
              <td>
                <button
                  type="button"
                  :disabled="snapshotRestoringFile === item.fileName"
                  @click="confirmRestoreSnapshot(item)"
                >
                  {{ snapshotRestoringFile === item.fileName ? '回溯中…' : '回溯' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <footer class="snapshot-modal__footer">
          <span>共 {{ snapshotsTotal }} 条 · 第 {{ snapshotsPage }} / {{ snapshotsTotalPages }} 页</span>
          <div>
            <button type="button" :disabled="snapshotsPage <= 1 || snapshotsLoading" @click="snapshotsPrevPage">上一页</button>
            <button type="button" :disabled="snapshotsPage >= snapshotsTotalPages || snapshotsLoading" @click="snapshotsNextPage">下一页</button>
          </div>
        </footer>
      </div>
    </div>
  </section>
</template>

<script setup>
import ContactBindingAuditCard from './contacts/ContactBindingAuditCard.vue'
import ContactCard from './contacts/ContactCard.vue'
import ContactDetailPanel from './contacts/ContactDetailPanel.vue'
import ContactGroupPickerModal from './contacts/ContactGroupPickerModal.vue'
import ContactPager from './contacts/ContactPager.vue'
import ContactSyncMenu from './contacts/ContactSyncMenu.vue'
import ContactToolbar from './contacts/ContactToolbar.vue'
import { useContactsManagement } from '../composables/use-contacts-management'
import { useFeedback } from '../composables/use-feedback'

const feedback = useFeedback()

const {
  contacts,
  total,
  page,
  search,
  loading,
  syncing,
  importingUsers,
  importingSpreadsheet,
  exportingSpreadsheet,
  filterGroupId,
  filterReadingUser,
  relinkingContactId,
  savingDirectoryContactId,
  spreadsheetInput,
  editingId,
  editForm,
  whatsappGroups,
  bindingAudit,
  isAuditExpanded,
  syncMenuOpen,
  groupPickerOpen,
  openGroupPicker,
  cancelGroupPicker,
  confirmGroupPickerSync,
  openMenuId,
  totalPages,
  selectedContact,
  sortedContacts,
  cardLinkedUsers,
  cardLinkableUsers,
  primaryGroupOptions,
  resolveLinkedUserPrimaryGroupId,
  hasAuditIssue,
  auditIssueText,
  toggleRelink,
  toggleCardMenu,
  handleCardMenuAction,
  refreshUserMappings,
  loadBindingAudit,
  setPrimaryGroup,
  loadContacts,
  debouncedLoadContacts,
  runSync,
  runImportUsers,
  openSpreadsheetPicker,
  importSpreadsheet,
  exportSpreadsheet,
  mergeCandidate,
  cancelEdit,
  saveEdit,
  saveDirectorySettings,
  unlinkUser,
  linkUser,
  prevPage,
  nextPage,
  jumpToPage,
  setSearch,
  setFilterGroupId,
  setFilterReadingUser,
  setEditForm,
  toggleAuditExpanded,
  toggleSyncMenu,
  closeSelectedContact,
  selectionMode,
  selectedCount,
  batchDeleting,
  allCurrentPageSelected,
  isContactSelected,
  toggleSelectionMode,
  toggleContactSelected,
  toggleSelectAllOnPage,
  clearSelection,
  batchDeleteSelected,
  canManageSnapshots,
  showSnapshotsModal,
  snapshotsLoading,
  snapshotsItems,
  snapshotsTotal,
  snapshotsPage,
  snapshotsTotalPages,
  snapshotsSearch,
  snapshotRestoringFile,
  openSnapshotsModal,
  closeSnapshotsModal,
  setSnapshotsSearch,
  snapshotsPrevPage,
  snapshotsNextPage,
  restoreSnapshot,
  loadSnapshots,
} = useContactsManagement()

async function confirmRestoreSnapshot(item) {
  if (!item?.fileName) return
  const confirmed = await feedback.confirm(
    `确认回溯到该快照？\n\n${item.fileName}\n\n当前数据会自动另存为 pre-restore 快照，可再次回溯撤销。`,
    { confirmText: '回溯' }
  )
  if (!confirmed) return
  restoreSnapshot(item)
}
</script>

<style scoped>
.contacts-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  position: relative;
}

.contacts-panel__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.contacts-panel__title h3 {
  margin: 0;
  font-size: 1.25rem;
  color: #0f172a;
}

.contacts-panel__title p {
  margin: 0.25rem 0 0;
  color: #64748b;
  font-size: 0.9rem;
}

.contacts-panel__hint {
  margin: -0.25rem 0 0;
  color: #92400e;
  font-size: 0.82rem;
}

.batch-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0.55rem 0.75rem;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 0.6rem;
}

.batch-toolbar--active {
  background: #eff6ff;
  border-color: #bfdbfe;
}

.batch-toolbar__btn {
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #1e293b;
  padding: 0.4rem 0.85rem;
  border-radius: 0.5rem;
  cursor: pointer;
  font-size: 0.875rem;
  font-weight: 600;
}

.batch-toolbar__btn:hover:not(:disabled) {
  background: #f1f5f9;
}

.batch-toolbar__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.batch-toolbar__btn--active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.batch-toolbar__btn--active:hover:not(:disabled) {
  background: #1d4ed8;
}

.batch-toolbar__btn--danger {
  background: #dc2626;
  border-color: #dc2626;
  color: #ffffff;
  margin-left: auto;
}

.batch-toolbar__btn--danger:hover:not(:disabled) {
  background: #b91c1c;
}

.batch-toolbar__count {
  font-size: 0.875rem;
  color: #475569;
  font-weight: 600;
}

.file-input-hidden {
  display: none;
}

/* 工具栏 */
.contacts-empty {
  padding: 3rem 1rem;
  text-align: center;
  color: #64748b;
  background: #f8fafc;
  border: 1px dashed #cbd5e1;
  border-radius: 0.75rem;
}

.contacts-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 0.9rem;
  align-items: start;
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 4vh 1rem 2rem;
  z-index: 50;
  overflow-y: auto;
}

.modal-shell {
  width: min(720px, 100%);
}

.snapshot-button {
  align-self: flex-start;
  padding: 0.45rem 0.9rem;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #0f172a;
  border-radius: 0.5rem;
  cursor: pointer;
  font-size: 0.875rem;
}

.snapshot-button:hover {
  background: #f1f5f9;
}

.snapshot-modal {
  width: min(900px, 100%);
  max-height: 80vh;
  background: #ffffff;
  border-radius: 0.75rem;
  padding: 1.25rem 1.25rem 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  box-shadow: 0 24px 48px rgba(15, 23, 42, 0.22);
  overflow: hidden;
}

.snapshot-modal__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.snapshot-modal__header h3 {
  margin: 0;
  font-size: 1.125rem;
  color: #0f172a;
}

.snapshot-modal__close {
  border: none;
  background: transparent;
  font-size: 1.5rem;
  line-height: 1;
  cursor: pointer;
  color: #64748b;
}

.snapshot-modal__hint {
  margin: 0;
  font-size: 0.8125rem;
  color: #92400e;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
}

.snapshot-modal__toolbar {
  display: flex;
  gap: 0.5rem;
}

.snapshot-modal__toolbar input {
  flex: 1;
  padding: 0.45rem 0.75rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  font-size: 0.875rem;
}

.snapshot-modal__toolbar button {
  padding: 0.45rem 0.9rem;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  border-radius: 0.5rem;
  cursor: pointer;
}

.snapshot-modal__empty {
  padding: 2rem 1rem;
  text-align: center;
  color: #64748b;
  background: #f8fafc;
  border: 1px dashed #cbd5e1;
  border-radius: 0.5rem;
}

.snapshot-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8125rem;
  overflow-y: auto;
}

.snapshot-table th,
.snapshot-table td {
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid #f1f5f9;
  text-align: left;
  vertical-align: middle;
}

.snapshot-table th {
  background: #f8fafc;
  color: #475569;
  font-weight: 600;
  position: sticky;
  top: 0;
}

.snapshot-table__id {
  font-family: monospace;
  word-break: break-all;
  max-width: 220px;
}

.snapshot-table button {
  padding: 0.3rem 0.7rem;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  border-radius: 0.4rem;
  cursor: pointer;
  font-size: 0.8125rem;
}

.snapshot-table button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.snapshot-modal__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.8125rem;
  color: #64748b;
}

.snapshot-modal__footer button {
  padding: 0.35rem 0.75rem;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  border-radius: 0.4rem;
  cursor: pointer;
  margin-left: 0.5rem;
}

.snapshot-modal__footer button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-width: 768px) {
  .contacts-panel__header {
    flex-direction: column;
    align-items: stretch;
  }

  .contacts-grid {
    grid-template-columns: 1fr;
  }

  .modal-backdrop {
    padding: 2vh 0.5rem;
  }
}
</style>
