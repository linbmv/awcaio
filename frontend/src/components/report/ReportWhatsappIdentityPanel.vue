<template>
  <section class="identity-panel" aria-label="WhatsApp 身份排错">
    <header class="identity-header">
      <h3>WhatsApp 身份</h3>
      <span class="identity-count">{{ rows.length }}</span>
    </header>

    <div v-if="rows.length === 0" class="identity-empty">暂无需要排查的身份</div>

    <div v-else class="identity-table">
      <div class="identity-row identity-row--head">
        <span>姓名</span>
        <span>打卡群</span>
        <span>状态</span>
        <span>操作</span>
      </div>

      <div v-for="row in rows" :key="row.id" class="identity-row">
        <span class="cell-main">{{ row.name }}</span>
        <span>{{ row.groupName || '-' }}</span>
        <span><mark :class="`status status--${row.statusTone}`">{{ row.status }}</mark></span>
        <span class="identity-actions">
          <template v-if="row.kind === 'user'">
            <input
              v-if="!row.jid"
              v-model.trim="draftJids[row.user.id]"
              class="identity-input"
              placeholder="JID / LID"
            />
            <button
              v-if="!row.jid"
              type="button"
              :disabled="!draftJids[row.user.id]"
              @click="$emit('bind-user', { user: row.user, whatsappId: draftJids[row.user.id] })"
            >绑定身份</button>
            <button v-else type="button" @click="$emit('complete-user', row.user)">补全身份</button>
          </template>
          <template v-else>
            <button type="button" @click="$emit('bind-sender', row.source)">绑定身份</button>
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

const props = defineProps({
  users: { type: Array, default: () => [] },
  pendingItems: { type: Array, default: () => [] },
  groups: { type: Array, default: () => [] },
  ignoredSenders: { type: Array, default: () => [] },
})

defineEmits([
  'bind-user',
  'complete-user',
  'bind-sender',
  'create-user',
  'ignore-sender',
  'unignore-sender',
])

const draftJids = ref({})

const groupNameById = computed(() => {
  const entries = props.groups.map(group => [
    String(group?.id || group?.groupId || '').trim(),
    group?.name || group?.groupName || group?.subject || group?.id || group?.groupId || '',
  ]).filter(([groupId]) => groupId)
  return new Map(entries)
})

const rows = computed(() => {
  const pendingItems = props.pendingItems.filter(item => item?.type === 'unlinked_sender')
  const linkedPendingByUserId = new Map()
  const unlinkedPending = []

  for (const item of pendingItems) {
    const user = resolveLinkedUser(item)
    if (!user?.id) {
      unlinkedPending.push(item)
      continue
    }
    const list = linkedPendingByUserId.get(user.id) || []
    list.push(item)
    linkedPendingByUserId.set(user.id, list)
  }

  return [
    ...props.users.map(user => buildUserRow(user, linkedPendingByUserId.get(user.id) || [])),
    ...unlinkedPending.map(buildPendingRow),
  ].sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'zh-CN'))
})

const ignoredRows = computed(() => props.ignoredSenders
  .filter(item => normalizeJid(item?.senderJid))
  .map(buildIgnoredRow)
  .sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'zh-CN')))

function normalizeJid(value) {
  return String(value || '').trim()
}

function phoneFromJid(jid) {
  const normalized = normalizeJid(jid)
  if (!/@(?:s\.whatsapp\.net|c\.us)$/.test(normalized)) return ''
  return normalized.split('@')[0].replace(/\D/g, '')
}

function localPart(value) {
  return normalizeJid(value).split('@')[0].split(':')[0].replace(/\D/g, '')
}

function normalizePhone(value) {
  const source = normalizeJid(value)
  const local = source.includes('@') ? source.split('@')[0] : source
  return local.replace(/\D/g, '')
}

function identityKeys({ jid = '', lid = '', phone = '' } = {}) {
  const keys = new Set()
  for (const value of [jid, lid]) {
    const normalized = normalizeJid(value).toLowerCase()
    if (!normalized) continue
    keys.add(`jid:${normalized}`)
    const local = localPart(normalized)
    if (local) keys.add(`local:${local}`)
  }
  const normalizedPhone = normalizePhone(phone || jid)
  if (normalizedPhone) keys.add(`phone:${normalizedPhone}`)
  return keys
}

function userIdentity(user = {}) {
  const rawJid = normalizeJid(user.whatsapp_contact_id)
  const jid = rawJid.endsWith('@lid') ? '' : rawJid
  return {
    jid,
    lid: normalizeJid(user.whatsapp_lid || (rawJid.endsWith('@lid') ? rawJid : '')),
    phone: String(user.whatsapp_phone || user.phone || phoneFromJid(jid)).trim(),
  }
}

function senderIdentity(item = {}) {
  const rawJid = normalizeJid(item.senderId || item.senderJid)
  const isLid = rawJid.endsWith('@lid')
  return {
    jid: isLid ? '' : rawJid,
    lid: isLid ? rawJid : '',
    phone: String(item.phone || item.senderPhone || phoneFromJid(rawJid)).trim(),
  }
}

function hasSharedIdentity(a, b) {
  const aKeys = identityKeys(a)
  const bKeys = identityKeys(b)
  return [...aKeys].some(key => bKeys.has(key))
}

function resolveLinkedUser(item) {
  const sender = senderIdentity(item)
  return props.users.find(user => hasSharedIdentity(userIdentity(user), sender)) || null
}

function resolveGroupName(groupId) {
  const normalized = String(groupId || '').trim()
  return groupNameById.value.get(normalized) || normalized
}

function buildUserRow(user, linkedPending = []) {
  const base = userIdentity(user)
  const merged = linkedPending.reduce((acc, item) => {
    const sender = senderIdentity(item)
    return {
      jid: acc.jid || sender.jid,
      lid: acc.lid || sender.lid,
      phone: acc.phone || sender.phone,
    }
  }, base)
  const canMention = Boolean(merged.jid || merged.lid)
  const status = canMention ? '可真实@' : '待绑定'
  const statusTone = canMention ? 'ok' : 'warn'
  return {
    id: `user:${user?.id}`,
    kind: 'user',
    user: { ...user, whatsapp_contact_id: merged.jid, whatsapp_lid: merged.lid, whatsapp_phone: merged.phone },
    name: user?.name || user?.username || '未命名用户',
    jid: merged.jid,
    lid: merged.lid,
    phone: merged.phone,
    groupName: resolveGroupName(user?.primaryGroupId),
    status,
    statusTone,
    sortKey: `${canMention ? '2' : '0'}:${user?.name || ''}`,
  }
}

function buildPendingRow(item) {
  const identity = senderIdentity(item)
  const rawJid = identity.jid || identity.lid
  return {
    id: `pending:${item?.id || rawJid}`,
    kind: 'pending',
    source: item,
    name: item?.senderName || item?.parsedUserName || identity.jid || identity.lid || '未命名发送者',
    jid: identity.jid,
    lid: identity.lid,
    phone: identity.phone,
    groupName: item?.groupName || resolveGroupName(item?.groupId),
    status: '未绑定',
    statusTone: 'danger',
    sortKey: `1:${item?.senderName || rawJid}`,
  }
}

function buildIgnoredRow(item) {
  const groupId = String(item?.groupId || '*').trim() || '*'
  const senderJid = normalizeJid(item?.senderJid)
  return {
    id: `ignored:${groupId}:${senderJid}`,
    source: item,
    name: item?.displayName || senderJid,
    senderJid,
    groupName: groupId === '*' ? '全部群组' : resolveGroupName(groupId),
    ignoredAt: item?.ignoredAt || '',
    sortKey: `${groupId}:${item?.displayName || senderJid}`,
  }
}
</script>

<style scoped src="./ReportWhatsappIdentityPanel.scoped.css"></style>
