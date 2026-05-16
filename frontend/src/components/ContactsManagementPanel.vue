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
        @sync="runSync"
        @import-users="runImportUsers"
        @import-spreadsheet="openSpreadsheetPicker"
        @export-spreadsheet="exportSpreadsheet"
      />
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
      :monitored-groups="monitoredGroups"
      @update:search="setSearch"
      @update:filter-group-id="setFilterGroupId"
      @change="debouncedLoadContacts"
      @refresh="loadContacts"
    />

    <p class="contacts-panel__hint">修改姓名会同步覆盖已关联读经用户；如果只是换绑定对象请使用"改绑/解绑"。</p>

    <!-- 卡片网格 -->
    <!-- Contact cards -->
    <div v-if="loading" class="contacts-empty">????</div>
    <div v-else-if="!sortedContacts.length" class="contacts-empty">???????</div>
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
        @update-edit-form="setEditForm"
        @save-edit="saveEdit(contact)"
        @cancel-edit="cancelEdit"
        @toggle-menu="toggleCardMenu(contact.id)"
        @menu-action="handleCardMenuAction($event, contact)"
        @toggle-relink="toggleRelink(contact)"
        @unlink-user="unlinkUser(contact)"
        @link-user="linkUser(contact, $event)"
        @set-primary-group="setPrimaryGroup(contact, $event)"
      />
    </div>

    <ContactPager
      :total="total"
      :page="page"
      :total-pages="totalPages"
      :loading="loading"
      @prev="prevPage"
      @next="nextPage"
    />

    <!-- Contact detail modal -->
    <div v-if="selectedContact" class="modal-backdrop" @click.self="selectedContactId = null">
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

    <!-- Toast 区域 -->
    <ContactToastStack :toasts="toasts" @dismiss="dismissToast" />
  </section>
</template>

<script setup>
import ContactBindingAuditCard from './contacts/ContactBindingAuditCard.vue'
import ContactCard from './contacts/ContactCard.vue'
import ContactDetailPanel from './contacts/ContactDetailPanel.vue'
import ContactPager from './contacts/ContactPager.vue'
import ContactSyncMenu from './contacts/ContactSyncMenu.vue'
import ContactToastStack from './contacts/ContactToastStack.vue'
import ContactToolbar from './contacts/ContactToolbar.vue'
import { useContactsManagement } from '../composables/use-contacts-management'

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
  relinkingContactId,
  savingDirectoryContactId,
  spreadsheetInput,
  editingId,
  editForm,
  monitoredGroups,
  bindingAudit,
  isAuditExpanded,
  syncMenuOpen,
  openMenuId,
  toasts,
  totalPages,
  selectedContact,
  sortedContacts,
  dismissToast,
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
  setSearch,
  setFilterGroupId,
  setEditForm,
  toggleAuditExpanded,
  toggleSyncMenu,
  closeSelectedContact,
} = useContactsManagement()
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
