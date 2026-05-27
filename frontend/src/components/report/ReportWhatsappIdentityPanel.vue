<template>
  <section class="identity-panel" aria-label="WhatsApp 身份排错">
    <header class="identity-header">
      <h3>WhatsApp 身份</h3>
      <span class="identity-count">{{ rows.length }}</span>
    </header>

    <div v-if="rows.length === 0" class="identity-empty">暂无需要排查的身份</div>

    <div v-else class="identity-table">
      <div class="identity-row identity-row--head">
        <span>读经姓名 / 发送者</span>
        <span>打卡群</span>
        <span>状态</span>
        <span>处理方式</span>
      </div>

      <div v-for="row in rows" :key="row.id" class="identity-row">
        <span class="cell-main">
          <strong>{{ row.name }}</strong>
          <small v-if="row.identityLabel">{{ row.identityLabel }}</small>
        </span>
        <span>
          <template v-if="row.kind === 'user'">
            <select
              class="group-select"
              :value="row.primaryGroupId || ''"
              @change="$emit('update-user-group', { user: row.user, groupId: $event.target.value })"
            >
              <option value="">未指定</option>
              <option v-for="group in selectableGroups" :key="group.id" :value="group.id">
                {{ group.name }}
              </option>
            </select>
            <small v-if="row.groupMode === 'inferred'" class="group-hint">
              自动推断：{{ row.groupName }}
            </small>
          </template>
          <template v-else>{{ row.groupName || '-' }}</template>
        </span>
        <span><mark :class="`status status--${row.statusTone}`">{{ row.status }}</mark></span>
        <span class="identity-actions">
          <template v-if="row.kind === 'user'">
            <input
              v-if="row.needsManualIdentity"
              v-model.trim="draftJids[row.user.id]"
              class="identity-input"
              placeholder="JID/LID（兜底）"
              title="只有系统尚未从 WhatsApp 消息监测到该用户身份时才需要手动填写"
            />
            <button
              v-if="row.needsManualIdentity"
              type="button"
              :disabled="!draftJids[row.user.id]"
              @click="$emit('bind-user', { user: row.user, whatsappId: draftJids[row.user.id] })"
            >手动保存</button>
            <button
              v-else-if="row.needsSaveObservedIdentity"
              type="button"
              @click="$emit('complete-user', { user: row.user, whatsappId: row.saveWhatsappId })"
            >保存监测身份</button>
            <span v-else class="identity-done">无需处理</span>
          </template>
          <template v-else>
            <button type="button" @click="$emit('bind-sender', row.source)">关联到读经用户</button>
            <button type="button" @click="$emit('create-user', row.source)">创建读经用户</button>
            <button type="button" class="ghost" @click="$emit('ignore-sender', row.source)">忽略该发送者</button>
          </template>
        </span>
      </div>
    </div>

    <div v-if="ignoredRows.length > 0" class="ignored-section">
      <header class="ignored-header">
        <h4>已忽略发送者</h4>
        <span class="identity-count">{{ ignoredRows.length }}</span>
      </header>

      <div class="ignored-list">
        <div v-for="row in ignoredRows" :key="row.id" class="ignored-row">
          <span class="cell-main">{{ row.name }}</span>
          <span class="cell-code">{{ row.senderJid }}</span>
          <span>{{ row.groupName }}</span>
          <span>{{ row.ignoredAt || '-' }}</span>
          <button type="button" class="ghost" @click="$emit('unignore-sender', row.source)">取消忽略</button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import {
  buildGroupNameMap,
  buildIdentityRows,
  buildIgnoredRows,
  buildSelectableGroups,
} from './whatsapp-identity-panel-helpers'

const props = defineProps({
  users: { type: Array, default: () => [] },
  pendingItems: { type: Array, default: () => [] },
  groups: { type: Array, default: () => [] },
  userGroupMap: { type: Object, default: () => ({}) },
  ignoredSenders: { type: Array, default: () => [] },
})

defineEmits([
  'bind-user',
  'complete-user',
  'bind-sender',
  'create-user',
  'ignore-sender',
  'unignore-sender',
  'update-user-group',
])

const draftJids = ref({})

const groupNameById = computed(() => buildGroupNameMap(props.groups))
const selectableGroups = computed(() => buildSelectableGroups(props.groups))
const rows = computed(() => buildIdentityRows({
  users: props.users,
  pendingItems: props.pendingItems,
  userGroupMap: props.userGroupMap,
  groupNameById: groupNameById.value,
}))
const ignoredRows = computed(() => buildIgnoredRows({
  ignoredSenders: props.ignoredSenders,
  groupNameById: groupNameById.value,
}))
</script>

<style scoped src="./ReportWhatsappIdentityPanel.scoped.css"></style>
