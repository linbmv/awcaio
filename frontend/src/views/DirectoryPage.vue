<template>
  <LoginModal
    :show="!isAuthenticated"
    hint="请使用名册浏览账号登录"
    @login="handleLogin"
  />

  <main v-if="isAuthenticated" class="directory-page">
    <header class="directory-hero">
      <div>
        <h1>泛亚基督徒聚会</h1>
        <p class="hero-copy">看哪，弟兄和睦同居，是何等的善，何等的美！</p>
      </div>
    </header>

    <section class="directory-toolbar" aria-label="名册筛选">
      <input v-model.trim="search" type="search" placeholder="搜索姓名、身份或职事" @input="scheduleLoad" />
      <select v-if="hasDirectoryGroups" v-model="groupId" title="按管理员设置的目录分组筛选" @change="handleGroupChange">
        <option value="">全部目录分组</option>
        <option v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</option>
      </select>
    </section>

    <p v-if="errorMessage" class="directory-error">{{ errorMessage }}</p>

    <section class="directory-layout">
      <div class="directory-grid" aria-label="联系人列表">
        <p v-if="!loading && contacts.length === 0" class="empty-list">
          暂无可显示的联系人。请管理员确认后台联系人未被归档或隐藏。
        </p>
        <button
          v-for="contact in contacts"
          :key="contact.id"
          type="button"
          class="contact-card"
          :class="{ active: selectedContact?.id === contact.id }"
          @click="selectContact(contact)"
        >
          <span class="avatar">
            <img v-if="contact.photo?.url" :src="contact.photo.url" alt="" />
            <span v-else>{{ initials(contact.displayName) }}</span>
          </span>
          <span class="contact-name">{{ contact.displayName }}</span>
          <span class="contact-meta">{{ faithLabel(contact.faithCategory) }} · {{ statusLabel(contact.churchStatus) }}</span>
        </button>
      </div>

      <aside
        class="directory-detail"
        :class="{ 'directory-detail--mobile-open': selectedContact }"
        aria-label="联系人详情"
      >
        <template v-if="selectedContact">
          <button
            type="button"
            class="detail-close"
            aria-label="关闭详情"
            @click="selectedContact = null"
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
          </button>
          <button
            v-if="canEditDirectory && !editingContact"
            type="button"
            class="detail-edit-icon"
            aria-label="编辑联系人资料"
            title="编辑联系人资料"
            @click="startEditContact"
          >
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          </button>
          <div class="detail-avatar">
            <img v-if="selectedContact.photo?.url" :src="selectedContact.photo.url" alt="" />
            <span v-else>{{ initials(selectedContact.displayName) }}</span>
          </div>
          <h2>{{ selectedContact.displayName }}</h2>
          <p>{{ faithLabel(selectedContact.faithCategory) }} · {{ statusLabel(selectedContact.churchStatus) }}</p>
          <div v-if="canEditDirectory && editingContact" class="detail-edit-actions">
            <button type="button" :disabled="savingContact" @click="saveDirectoryContact">
              {{ savingContact ? '保存中…' : '保存' }}
            </button>
            <button type="button" class="ghost" :disabled="savingContact" @click="cancelEditContact">取消</button>
          </div>

          <template v-if="editingContact">
            <form class="detail-edit-form" @submit.prevent="saveDirectoryContact">
              <section class="edit-section full-row">
                <h3>联系方式</h3>
                <div class="edit-grid">
                  <label>WhatsApp<input v-model.trim="editForm.whatsapp" type="tel" /></label>
                  <label>住宅电话<input v-model.trim="editForm.homePhone" type="tel" /></label>
                  <label>英文名<input v-model.trim="editForm.englishName" type="text" /></label>
                  <label>出生日期<input v-model="editForm.birthDate" type="date" /></label>
                  <label>Email<input v-model.trim="editForm.email" type="email" /></label>
                  <label class="full-row">住址<textarea v-model.trim="editForm.homeAddress" rows="2"></textarea></label>
                </div>
              </section>

              <section class="edit-section full-row">
                <h3>身份与信仰</h3>
                <div class="edit-chip-grid">
                  <div class="edit-chip-group">
                    <span>性别</span>
                    <div class="edit-chips">
                      <button
                        v-for="opt in genderOptions"
                        :key="opt.value"
                        type="button"
                        class="edit-chip"
                        :class="{ active: editForm.gender === opt.value }"
                        @click="editForm.gender = opt.value"
                      >{{ opt.label }}</button>
                    </div>
                  </div>
                  <div class="edit-chip-group">
                    <span>身份</span>
                    <div class="edit-chips">
                      <button
                        v-for="opt in faithOptions"
                        :key="opt.value"
                        type="button"
                        class="edit-chip"
                        :class="{ active: editForm.faithCategory === opt.value }"
                        @click="editForm.faithCategory = opt.value"
                      >{{ opt.label }}</button>
                    </div>
                  </div>
                  <div class="edit-chip-group">
                    <span>当前状态</span>
                    <div class="edit-chips">
                      <button
                        v-for="opt in statusOptions"
                        :key="opt.value"
                        type="button"
                        class="edit-chip"
                        :class="{ active: editForm.churchStatus === opt.value }"
                        @click="editForm.churchStatus = opt.value"
                      >{{ opt.label }}</button>
                    </div>
                  </div>
                  <label>加入聚会<input v-model="editForm.attendanceStartDate" type="date" /></label>
                </div>
              </section>

              <section class="edit-section full-row">
                <h3>决志</h3>
                <div class="edit-chips">
                  <button
                    v-for="opt in decidedOptions"
                    :key="opt.value"
                    type="button"
                    class="edit-chip"
                    :class="{ active: editForm.decided === opt.value }"
                    @click="editForm.decided = opt.value"
                  >{{ opt.label }}</button>
                </div>
              </section>

              <section class="edit-section full-row">
                <h3>受浸</h3>
                <div class="edit-chips">
                  <button
                    v-for="opt in baptizedOptions"
                    :key="opt.value"
                    type="button"
                    class="edit-chip"
                    :class="{ active: editForm.baptized === opt.value }"
                    @click="editForm.baptized = opt.value"
                  >{{ opt.label }}</button>
                </div>
              </section>

              <section class="edit-section full-row">
                <h3>教会职事与目录</h3>
                <div class="edit-grid">
                  <label>教会职事<input v-model.trim="editForm.churchMinistry" type="text" /></label>
                  <label>目录分组<input v-model.trim="editForm.directoryGroupIdsText" type="text" placeholder="用逗号分隔" /></label>
                </div>
              </section>
            </form>

            <ContactRelationshipEditor
              :contact-id="selectedContact.id"
              :contacts="contacts"
              :relationships="selectedContact.relationships || []"
              api-base-path="/directory/contacts"
              search-base-path="/directory/contacts"
              @updated="refreshSelectedContactDetail"
            />
          </template>

          <dl v-else class="detail-list">
            <dt>WhatsApp</dt>
            <dd>{{ displayValue(selectedContact.whatsapp) }}</dd>
            <dt>住宅电话</dt>
            <dd>{{ displayValue(selectedContact.homePhone) }}</dd>
            <dt>住址</dt>
            <dd>{{ displayValue(selectedContact.homeAddress) }}</dd>
            <dt>英文名</dt>
            <dd>{{ selectedContact.englishName || '未填写' }}</dd>
            <dt>出生日期</dt>
            <dd>{{ selectedContact.birthDate || '未填写' }}</dd>
            <dt>性别</dt>
            <dd>{{ genderLabel(selectedContact.gender) }}</dd>
            <dt>Email</dt>
            <dd>{{ selectedContact.email || '未填写' }}</dd>
            <dt>身份</dt>
            <dd>{{ faithLabel(selectedContact.faithCategory) }}</dd>
            <dt>状态</dt>
            <dd>{{ statusLabel(selectedContact.churchStatus) }}</dd>
            <dt>决志</dt>
            <dd>{{ decidedLabel(selectedContact.decided) }}</dd>
            <template v-if="selectedContact.decided === true">
              <dt>决志地点</dt>
              <dd>{{ selectedContact.decidedLocation || '未填写' }}</dd>
            </template>
            <dt>受浸</dt>
            <dd>{{ baptizedLabel(selectedContact.baptized) }}</dd>
            <template v-if="selectedContact.baptized === true">
              <dt>受浸地点</dt>
              <dd>{{ selectedContact.baptizedLocation || '未填写' }}</dd>
            </template>
            <dt>加入聚会</dt>
            <dd>{{ selectedContact.attendanceStartDate || '未填写' }}</dd>
            <dt>教会职事</dt>
            <dd>{{ selectedContact.churchMinistry || '未填写' }}</dd>
            <template v-if="selectedContact.directoryGroupIds?.length">
              <dt>目录分组</dt>
              <dd>{{ selectedContact.directoryGroupIds.join('、') }}</dd>
            </template>
          </dl>

          <section v-if="!editingContact && selectedContact.relationships?.length" class="relationship-list">
            <h3>家庭关系</h3>
            <p v-for="item in selectedContact.relationships" :key="item.id">
              {{ item.label }}：{{ item.relatedContactName }}
            </p>
          </section>
        </template>
        <p v-else class="empty-detail">请选择一个联系人查看详情。</p>
      </aside>
    </section>

    <footer v-if="totalPages > 1" class="directory-footer">
      <button type="button" :disabled="page <= 1 || loading" @click="prevPage">上一页</button>
      <span>{{ page }} / {{ totalPages }}<small class="pager-total"> · 共 {{ total }} 位</small></span>
      <button type="button" :disabled="page >= totalPages || loading" @click="nextPage">下一页</button>
    </footer>
    <p v-else-if="!loading && total > 0" class="directory-count">共 {{ total }} 位联系人</p>
  </main>
</template>

<script setup>
import ContactRelationshipEditor from '../components/contacts/ContactRelationshipEditor.vue'
import LoginModal from '../components/LoginModal.vue'
import { useDirectoryPage } from '../composables/use-directory-page'
import {
  baptizedLabel,
  baptizedOptions,
  decidedLabel,
  decidedOptions,
  displayValue,
  faithLabel,
  faithOptions,
  genderLabel,
  genderOptions,
  initials,
  statusLabel,
  statusOptions
} from '../utils/directory-display'

const {
  contacts, groups, selectedContact, total, page, search, groupId, loading,
  editingContact, savingContact, errorMessage, editForm, isAuthenticated,
  canEditDirectory, hasDirectoryGroups, totalPages, startEditContact,
  cancelEditContact, saveDirectoryContact, scheduleLoad, handleGroupChange,
  refreshSelectedContactDetail, selectContact, prevPage, nextPage, handleLogin
} = useDirectoryPage()
</script>

<style scoped src="./DirectoryPage.scoped.css"></style>
