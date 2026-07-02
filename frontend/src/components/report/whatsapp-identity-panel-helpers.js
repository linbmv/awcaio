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

function resolveLinkedUser(item, users = []) {
  const sender = senderIdentity(item)
  return users.find(user => hasSharedIdentity(userIdentity(user), sender)) || null
}

function resolveGroupName(groupNameById, groupId) {
  const normalized = String(groupId || '').trim()
  return groupNameById.get(normalized) || normalized
}

function resolveInferredGroupId(user = {}, userGroupMap = {}) {
  const groupIds = userGroupMap?.[user?.id] || userGroupMap?.[String(user?.id || '')]
  return Array.isArray(groupIds) && groupIds.length > 0 ? String(groupIds[0] || '').trim() : ''
}

function identityTypeText(identity = {}) {
  const parts = []
  if (identity.jid) parts.push('JID')
  if (identity.lid) parts.push('LID')
  if (identity.phone) parts.push('WhatsApp 电话')
  return parts.join(' / ')
}

function collectObservedIdentity(items = []) {
  return items.reduce((acc, item) => {
    const sender = senderIdentity(item)
    return {
      jid: acc.jid || sender.jid,
      lid: acc.lid || sender.lid,
      phone: acc.phone || sender.phone,
    }
  }, { jid: '', lid: '', phone: '' })
}

function collectSenderNames(items = []) {
  return [...new Set(items
    .map(item => String(item?.senderName || item?.parsedUserName || '').trim())
    .filter(Boolean))]
}

function displayUserName(user = {}, fallback = '') {
  return String(user?.name || user?.username || fallback || '').trim()
}

function buildProxyLabel(proxyUser, proxyContactId = '') {
  const proxyName = displayUserName(proxyUser, proxyContactId)
  if (!proxyName) return ''

  const proxyType = proxyUser ? identityTypeText(userIdentity(proxyUser)) : ''
  return proxyType
    ? `由${proxyName}代报 · 代理人已保存 ${proxyType}`
    : `由${proxyName}代报 · 代理人暂无 WhatsApp 身份`
}

function buildIdentityLabel({ base, observed, senderNames, proxyUser, proxyContactId }) {
  const labels = []
  const savedType = identityTypeText(base)
  const observedType = identityTypeText(observed)
  if (senderNames.length) labels.push(`WhatsApp 名称：${senderNames.join('、')}`)
  if (savedType) labels.push(`已保存 ${savedType}`)
  if (observedType) labels.push(`监测到 ${observedType}`)
  const proxyLabel = buildProxyLabel(proxyUser, proxyContactId)
  if (proxyLabel) labels.push(proxyLabel)
  return labels.length ? labels.join(' · ') : '等待该用户在群内发消息'
}

function buildIdentityState({ base, observed }) {
  const hasSavedIdentity = Boolean(base.jid || base.lid || base.phone)
  const hasObservedIdentity = Boolean(observed.jid || observed.lid)
  const needsSaveObservedIdentity = Boolean(
    (observed.lid && observed.lid !== base.lid)
    || (observed.jid && observed.jid !== base.jid)
  )
  const saveWhatsappId = !base.lid && observed.lid
    ? observed.lid
    : (!base.jid && observed.jid ? observed.jid : '')
  const status = hasSavedIdentity
    ? (needsSaveObservedIdentity ? '可@待补' : '可真实@')
    : (hasObservedIdentity ? '待保存' : '待监测')
  return {
    hasSavedIdentity,
    hasObservedIdentity,
    needsSaveObservedIdentity,
    saveWhatsappId,
    status,
    statusTone: hasSavedIdentity && !needsSaveObservedIdentity ? 'ok' : 'warn',
  }
}

function mergeIdentity(base, observed) {
  return {
    jid: base.jid || observed.jid,
    lid: base.lid || observed.lid,
    phone: base.phone || observed.phone,
  }
}

function resolveProxyUser(user = {}, users = []) {
  const proxyContactId = String(user?.checkinProxyContactId || '').trim()
  if (!proxyContactId) return null
  return users.find(item =>
    String(item?.contactId || '').trim() === proxyContactId
    || String(item?.id || '').trim() === proxyContactId
  ) || null
}

function buildUserRow({ user, users, linkedPending, userGroupMap, groupNameById }) {
  const base = userIdentity(user)
  const observed = collectObservedIdentity(linkedPending)
  const merged = mergeIdentity(base, observed)
  const identityState = buildIdentityState({ base, observed })
  const primaryGroupId = String(user?.primaryGroupId || '').trim()
  const inferredGroupId = primaryGroupId ? '' : resolveInferredGroupId(user, userGroupMap)
  const groupId = primaryGroupId || inferredGroupId
  const senderNames = collectSenderNames(linkedPending)
  const needsGroupAssignment = !primaryGroupId && !inferredGroupId
  const autoSaveIdentity = identityState.needsSaveObservedIdentity && Boolean(identityState.saveWhatsappId)
  const proxyUser = resolveProxyUser(user, users)
  const hasProxy = Boolean(String(user?.checkinProxyContactId || '').trim())
  const hasWhatsappBinding = Boolean(base.jid || base.lid || base.phone)
  return {
    id: `user:${user?.id}`,
    kind: 'user',
    user: { ...user, whatsapp_contact_id: merged.jid, whatsapp_lid: merged.lid, whatsapp_phone: merged.phone },
    name: user?.name || user?.username || '未命名用户',
    jid: merged.jid,
    lid: merged.lid,
    phone: merged.phone,
    primaryGroupId,
    inferredGroupId,
    groupName: resolveGroupName(groupNameById, groupId),
    groupMode: primaryGroupId ? 'fixed' : (inferredGroupId ? 'inferred' : 'none'),
    identityLabel: buildIdentityLabel({
      base,
      observed,
      senderNames,
      proxyUser,
      proxyContactId: user?.checkinProxyContactId,
    }),
    needsManualIdentity: !hasProxy && !identityState.hasSavedIdentity && !identityState.hasObservedIdentity,
    needsSaveObservedIdentity: identityState.needsSaveObservedIdentity,
    needsGroupAssignment,
    autoSaveIdentity,
    shouldDisplay: needsGroupAssignment,
    saveWhatsappId: identityState.saveWhatsappId,
    hasWhatsappBinding,
    status: needsGroupAssignment ? '待指定群' : '正确',
    statusTone: needsGroupAssignment ? 'warn' : 'ok',
    sortKey: `${identityState.hasSavedIdentity ? '2' : '0'}:${user?.name || ''}`,
  }
}

function buildPendingRow(item, groupNameById) {
  const identity = senderIdentity(item)
  const rawJid = identity.jid || identity.lid
  return {
    id: `pending:${item?.id || rawJid}`,
    kind: 'pending',
    source: item,
    name: item?.senderName || item?.parsedUserName || rawJid || '未命名发送者',
    jid: identity.jid,
    lid: identity.lid,
    phone: identity.phone,
    groupName: item?.groupName || resolveGroupName(groupNameById, item?.groupId),
    identityLabel: rawJid ? `WhatsApp 已监测 ${identity.lid ? 'LID' : 'JID'}` : '',
    status: '待关联',
    statusTone: 'danger',
    shouldDisplay: true,
    sortKey: `1:${item?.senderName || rawJid}`,
  }
}

export function buildGroupNameMap(groups = []) {
  const entries = groups.map(group => [
    String(group?.id || group?.groupId || '').trim(),
    group?.name || group?.groupName || group?.subject || group?.id || group?.groupId || '',
  ]).filter(([groupId]) => groupId)
  return new Map(entries)
}

export function buildSelectableGroups(groups = []) {
  return groups
    .map(group => ({
      id: String(group?.id || group?.groupId || '').trim(),
      name: group?.name || group?.groupName || group?.subject || group?.id || group?.groupId || '',
    }))
    .filter(group => group.id)
}

export function buildIdentityRows({
  users = [],
  pendingItems = [],
  userGroupMap = {},
  groupNameById = new Map(),
  includeResolved = false,
} = {}) {
  const unlinkedItems = pendingItems.filter(item => item?.type === 'unlinked_sender')
  const linkedPendingByUserId = new Map()
  const unlinkedPending = []
  for (const item of unlinkedItems) {
    const user = resolveLinkedUser(item, users)
    if (!user?.id) {
      unlinkedPending.push(item)
      continue
    }
    const list = linkedPendingByUserId.get(user.id) || []
    list.push(item)
    linkedPendingByUserId.set(user.id, list)
  }
  return [
    ...users.map(user => buildUserRow({
      user,
      users,
      linkedPending: linkedPendingByUserId.get(user.id) || [],
      userGroupMap,
      groupNameById,
    })),
    ...unlinkedPending.map(item => buildPendingRow(item, groupNameById)),
  ]
    .filter(row => includeResolved || row.shouldDisplay)
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'zh-CN'))
}

export function buildIgnoredRows({ ignoredSenders = [], groupNameById = new Map() } = {}) {
  return ignoredSenders
    .filter(item => normalizeJid(item?.senderJid))
    .map(item => {
      const groupId = String(item?.groupId || '*').trim() || '*'
      const senderJid = normalizeJid(item?.senderJid)
      return {
        id: `ignored:${groupId}:${senderJid}`,
        source: item,
        name: item?.displayName || senderJid,
        senderJid,
        groupName: groupId === '*' ? '全部群组' : resolveGroupName(groupNameById, groupId),
        ignoredAt: item?.ignoredAt || '',
        sortKey: `${groupId}:${item?.displayName || senderJid}`,
      }
    })
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'zh-CN'))
}
