<template>
  <section class="identity-panel" aria-label="WhatsApp 身份排错">
    <header class="identity-header">
      <h3>WhatsApp 身份</h3>
      <span class="identity-count">{{ issueCount }}</span>
    </header>

    <div v-if="rows.length === 0 && ambiguousRows.length === 0" class="identity-empty">
      暂无需要处理的 WhatsApp 身份或有歧义联系人；已可真实 @ 或可自动补全的用户不会显示在这里。
    </div>

    <div v-if="rows.length > 0" class="identity-table">
      <div class="identity-row identity-row--head">
        <span>读经姓名 / 发送者</span>
        <span>打卡群</span>
        <span>状态</span>
        <span>处理</span>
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
            <span class="identity-done">指定打卡群</span>
          </template>
          <template v-else>
            <button type="button" @click="$emit('bind-sender', row.source)">关联到读经用户</button>
            <button type="button" @click="$emit('create-user', row.source)">创建读经用户</button>
            <button type="button" class="ghost" @click="$emit('ignore-sender', row.source)">忽略该发送者</button>
          </template>
        </span>
      </div>
    </div>

    <div v-if="ambiguousRows.length > 0" class="ambiguous-section">
      <header class="ignored-header">
        <h4>有歧义读经用户身份</h4>
        <span class="identity-count">{{ ambiguousRows.length }}</span>
      </header>
      <p class="section-hint">
        这些身份记录疑似与正式读经用户重复。请选择目标读经用户后合并；系统不会自动合并。
      </p>

      <div class="ambiguous-list">
        <div v-for="row in ambiguousRows" :key="row.id" class="ambiguous-row">
          <span class="cell-main">
            <strong>{{ row.sourceName }}</strong>
            <small v-if="row.identityLabel">{{ row.identityLabel }}</small>
          </span>
          <span>
            <select
              class="group-select"
              :value="selectedAmbiguousTarget(row)"
              @change="setAmbiguousTarget(row, $event.target.value)"
            >
              <option
                v-for="target in row.targetContacts"
                :key="target.id"
                :value="target.id"
              >
                {{ target.name }}（{{ target.reason }}）
              </option>
            </select>
          </span>
          <span><mark :class="`status status--${row.statusTone || 'warn'}`">{{ row.status || '待合并' }}</mark></span>
          <span class="identity-actions">
            <button type="button" @click="mergeAmbiguous(row)">
              合并到指定读经用户
            </button>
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
import { computed, reactive, watch } from 'vue'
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
  ambiguousContactRows: { type: Array, default: () => [] },
})

const emit = defineEmits([
  'complete-user',
  'bind-sender',
  'create-user',
  'ignore-sender',
  'unignore-sender',
  'update-user-group',
  'merge-ambiguous-contact',
])

const groupNameById = computed(() => buildGroupNameMap(props.groups))
const selectableGroups = computed(() => buildSelectableGroups(props.groups))
const rows = computed(() => buildIdentityRows({
  users: props.users,
  pendingItems: props.pendingItems,
  userGroupMap: props.userGroupMap,
  groupNameById: groupNameById.value,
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
const ambiguousRows = computed(() => Array.isArray(props.ambiguousContactRows)
  ? props.ambiguousContactRows
  : [])
const issueCount = computed(() => rows.value.length + ambiguousRows.value.length)

const ambiguousTargetBySource = reactive({})

function selectedAmbiguousTarget(row = {}) {
  return ambiguousTargetBySource[row.sourceId] || row.defaultTargetId || row.targetContacts?.[0]?.id || ''
}

function setAmbiguousTarget(row = {}, targetId = '') {
  if (!row.sourceId) return
  ambiguousTargetBySource[row.sourceId] = String(targetId || '').trim()
}

function mergeAmbiguous(row = {}) {
  const targetId = selectedAmbiguousTarget(row)
  if (!row.sourceId || !targetId) return
  const target = row.targetContacts?.find(item => item.id === targetId) || null
  emit('merge-ambiguous-contact', {
    sourceId: row.sourceId,
    sourceName: row.sourceName,
    targetId,
    targetName: target?.name || targetId,
  })
}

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
