<template>
  <section class="identity-panel" aria-label="WhatsApp 身份">
    <header class="identity-header">
      <h3>WhatsApp 身份</h3>
      <span class="identity-count">{{ issueCount }}</span>
    </header>

    <div v-if="userRows.length === 0 && pendingRows.length === 0" class="identity-empty">
      暂无读经用户或待关联发送者。
    </div>

    <div v-if="userRows.length > 0" class="identity-table">
      <div class="identity-row identity-row--head">
        <span>读经用户</span>
        <span>打卡群</span>
        <span>状态</span>
        <span>处理</span>
      </div>

      <div v-for="row in userRows" :key="row.id" class="identity-row">
        <span class="cell-main">
          <strong>{{ row.name }}</strong>
          <small v-if="row.identityLabel">{{ row.identityLabel }}</small>
        </span>
        <span>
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
        </span>
        <span><mark :class="`status status--${row.statusTone}`">{{ row.status }}</mark></span>
        <span class="identity-actions">
          <span v-if="row.needsGroupAssignment" class="identity-done">指定打卡群</span>
          <span v-else class="identity-done">正确</span>
          <button
            v-if="row.hasWhatsappBinding"
            type="button"
            class="ghost unlink-btn"
            @click="$emit('unlink-whatsapp', { userId: row.user.id, userName: row.name })"
            title="解除 WhatsApp 绑定"
          >
            解绑
          </button>
        </span>
      </div>
    </div>

    <div v-if="pendingRows.length > 0" class="pending-section">
      <header class="ignored-header">
        <h4>待关联发送者</h4>
        <span class="identity-count">{{ pendingRows.length }}</span>
      </header>

      <div class="pending-list">
        <div v-for="row in pendingRows" :key="row.id" class="identity-row pending-row">
          <span class="cell-main">
            <strong>{{ row.name }}</strong>
            <small v-if="row.identityLabel">{{ row.identityLabel }}</small>
          </span>
          <span>{{ row.groupName || '-' }}</span>
          <span><mark :class="`status status--${row.statusTone}`">{{ row.status }}</mark></span>
          <span class="identity-actions">
            <button type="button" @click="$emit('bind-sender', row.source)">关联到读经用户</button>
            <button type="button" @click="$emit('create-user', row.source)">创建读经用户</button>
            <button type="button" class="ghost" @click="$emit('ignore-sender', row.source)">忽略该发送者</button>
          </span>
        </div>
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
import { computed, watch } from 'vue'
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

const emit = defineEmits([
  'complete-user',
  'bind-sender',
  'create-user',
  'ignore-sender',
  'unignore-sender',
  'update-user-group',
  'unlink-whatsapp',
])

const groupNameById = computed(() => buildGroupNameMap(props.groups))
const selectableGroups = computed(() => buildSelectableGroups(props.groups))
const rows = computed(() => buildIdentityRows({
  users: props.users,
  pendingItems: props.pendingItems,
  userGroupMap: props.userGroupMap,
  groupNameById: groupNameById.value,
  includeResolved: true,
}))
const allRows = computed(() => buildIdentityRows({
  users: props.users,
  pendingItems: props.pendingItems,
  userGroupMap: props.userGroupMap,
  groupNameById: groupNameById.value,
  includeResolved: true,
}))
const ignoredRows = computed(() => buildIgnoredRows({
  ignoredSenders: props.ignoredSenders,
  groupNameById: groupNameById.value,
}))
const userRows = computed(() => rows.value.filter(row => row.kind === 'user'))
const pendingRows = computed(() => rows.value.filter(row => row.kind === 'pending'))
const issueCount = computed(() => pendingRows.value.length)

const identitySaveKeys = new Set()

watch(allRows, (nextRows) => {
  for (const row of nextRows) {
    if (!row.autoSaveIdentity || !row.saveWhatsappId || !row.user?.id) continue
    const key = `${row.user.id}:${row.saveWhatsappId}`
    if (identitySaveKeys.has(key)) continue
    identitySaveKeys.add(key)
    emit('complete-user', { user: row.user, whatsappId: row.saveWhatsappId })
  }
}, { immediate: true })
</script>

<style scoped src="./ReportWhatsappIdentityPanel.scoped.css"></style>
