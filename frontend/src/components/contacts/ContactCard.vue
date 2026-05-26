<template>
  <article class="contact-card" :class="{ 'contact-card--selected': selectionMode && selected }">
    <div class="contact-card__head">
      <label v-if="selectionMode" class="contact-card__checkbox" @click.stop>
        <input
          type="checkbox"
          :checked="selected"
          :aria-label="`选择联系人 ${bestName(contact)}`"
          @change="$emit('toggle-selected')"
        />
      </label>
      <div class="avatar" :style="{ background: avatarColor(contact) }">
        {{ avatarInitial(contact) }}
      </div>
      <div class="contact-card__title">
        <template v-if="editing">
          <input
            :value="editForm.displayName"
            class="inline-input"
            placeholder="姓名"
            @input="updateEditField('displayName', $event.target.value)"
          />
          <input
            :value="editForm.phone"
            class="inline-input inline-input--phone"
            placeholder="手机号"
            @input="updateEditField('phone', $event.target.value)"
          />
        </template>
        <template v-else>
          <div class="contact-card__name-row">
            <span class="contact-card__name">{{ bestName(contact) }}</span>
            <span v-if="contact.isReadingUser" class="reading-user-badge" title="读经用户">📖</span>
            <span v-if="auditIssue" class="audit-dot" :title="auditIssueText"></span>
          </div>
          <span v-if="shouldShowPushName" class="contact-card__sub">@{{ contact.pushName }}</span>
        </template>
      </div>

      <div v-if="editing" class="contact-card__edit-actions">
        <button type="button" class="btn btn--primary" @click="$emit('save-edit')">保存</button>
        <button type="button" class="btn" @click="$emit('cancel-edit')">取消</button>
      </div>
      <div v-else class="card-menu" :class="{ 'card-menu--open': menuOpen }">
        <button type="button" class="card-menu__trigger" aria-label="更多操作" @click.stop="$emit('toggle-menu')">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="3" r="1.4" fill="currentColor" />
            <circle cx="8" cy="8" r="1.4" fill="currentColor" />
            <circle cx="8" cy="13" r="1.4" fill="currentColor" />
          </svg>
        </button>
        <div v-if="menuOpen" class="card-menu__panel" role="menu" @click.stop>
          <button type="button" class="card-menu__item" @click="$emit('menu-action', 'detail')">查看详情</button>
          <button type="button" class="card-menu__item" @click="$emit('menu-action', 'edit')">编辑信息</button>
          <button v-if="canMerge" type="button" class="card-menu__item" @click="$emit('menu-action', 'merge')">
            合并同名联系人
          </button>
          <button
            type="button"
            class="card-menu__item card-menu__item--danger"
            :disabled="hasLinkedUser"
            :title="hasLinkedUser ? '请先在卡片上点「解绑」，再删除联系人' : ''"
            @click="$emit('menu-action', 'delete')"
          >
            删除联系人{{ hasLinkedUser ? '（需先解绑）' : '' }}
          </button>
        </div>
      </div>
    </div>

    <div class="contact-card__body">
      <div v-if="contact.groups?.length" class="info-row">
        <svg class="info-row__icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="5.5" cy="5.5" r="2.3" fill="none" stroke="currentColor" stroke-width="1.3" />
          <circle cx="11" cy="6" r="1.8" fill="none" stroke="currentColor" stroke-width="1.3" />
          <path
            d="M2 13c0-2 1.5-3.5 3.5-3.5S9 11 9 13M9.5 12c.2-1.5 1.5-2.5 3-2.5s2.5 1 2.5 2.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.3"
            stroke-linecap="round"
          />
        </svg>
        <div class="group-tags">
          <span v-for="group in contact.groups" :key="group.id" class="group-tag" :title="`WhatsApp群：${group.name}`">
            {{ group.name }}
          </span>
        </div>
      </div>

      <div class="link-area">
        <template v-if="contact.linkedUserIds?.length">
          <div class="link-area__header">
            <span class="link-badge">已关联</span>
            <span class="link-area__names">
              <span v-for="user in linkedUsers" :key="user.id" class="link-name" :title="`群组：${user.groupName}`">
                {{ user.name }}
              </span>
            </span>
            <span class="link-area__actions">
              <button type="button" class="link-btn" @click="$emit('toggle-relink')">
                {{ relinking ? '取消' : '改绑' }}
              </button>
              <button type="button" class="link-btn link-btn--danger" @click="$emit('unlink-user')">解绑</button>
            </span>
          </div>
          <ContactUserSelect v-if="relinking" :users="linkableUsers" label="选择新用户…" @select="emitLinkUser" />
          <div class="link-area__row">
            <select class="link-select link-select--full" :value="primaryGroupId" @change="emitPrimaryGroup">
              <option value="">未指定</option>
              <option v-for="group in primaryGroupOptions" :key="group.groupId" :value="group.groupId">
                {{ group.groupName }}
              </option>
            </select>
          </div>
        </template>
        <ContactUserSelect v-else :users="linkableUsers" label="+ 关联读经用户" cta @select="emitLinkUser" />
      </div>
    </div>
  </article>
</template>

<script setup>
import { computed } from 'vue'
import ContactUserSelect from './ContactUserSelect.vue'
import { avatarColor, avatarInitial, bestName, isNumericName } from '../../utils/contact-display'

const props = defineProps({
  contact: { type: Object, required: true },
  editing: { type: Boolean, default: false },
  editForm: { type: Object, default: () => ({ displayName: '', phone: '' }) },
  menuOpen: { type: Boolean, default: false },
  canMerge: { type: Boolean, default: false },
  auditIssue: { type: Boolean, default: false },
  auditIssueText: { type: String, default: '' },
  relinking: { type: Boolean, default: false },
  linkedUsers: { type: Array, default: () => [] },
  linkableUsers: { type: Array, default: () => [] },
  primaryGroupOptions: { type: Array, default: () => [] },
  primaryGroupId: { type: String, default: '' },
  selectionMode: { type: Boolean, default: false },
  selected: { type: Boolean, default: false }
})

const emit = defineEmits([
  'update-edit-form',
  'save-edit',
  'cancel-edit',
  'toggle-menu',
  'menu-action',
  'toggle-relink',
  'unlink-user',
  'link-user',
  'set-primary-group',
  'toggle-selected'
])

const shouldShowPushName = computed(() =>
  isNumericName(bestName(props.contact)) && props.contact.pushName && !isNumericName(props.contact.pushName)
)

const hasLinkedUser = computed(() => (props.linkedUsers?.length || 0) > 0)

function updateEditField(field, value) {
  emit('update-edit-form', { ...props.editForm, [field]: value })
}

function emitLinkUser(userId) {
  emit('link-user', userId)
}

function emitPrimaryGroup(event) {
  emit('set-primary-group', event.target.value)
}
</script>

<style scoped src="./ContactCard.scoped.css"></style>
