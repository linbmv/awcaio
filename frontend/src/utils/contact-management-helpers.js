import { bestName } from './contact-display'

export function normalizeId(value) {
  return String(value ?? '').trim()
}

export function resolveLinkedUsers(linkedIds, linkableUsers = []) {
  if (!Array.isArray(linkedIds) || linkedIds.length === 0) return []
  return linkedIds.map(id => {
    const user = linkableUsers.find(item => normalizeId(item.id) === normalizeId(id))
    return user || { id, name: id, linkedJid: null, primaryGroupId: null }
  })
}

export function sortLinkableUsers(contact, linkableUsers = []) {
  const contactName = (bestName(contact) || '').trim().toLowerCase()
  const currentLinkedIds = new Set((contact.linkedUserIds || []).map(normalizeId).filter(Boolean))
  // 候选只保留：未被任何联系人占用 且 未挂 WhatsApp 身份的"自由用户"，加上已经绑给当前联系人的 user。
  // 这样避免下拉里出现一堆"（已关联：xxx）"的占用用户被误选，导致 1 个 user 绑到多个 contact。
  const available = linkableUsers.filter(user => {
    if (currentLinkedIds.has(normalizeId(user.id))) return true
    if (user.linkedJid) return false
    if (user.linkedContactName) return false
    return true
  })
  if (!contactName) return available

  return [...available].sort((a, b) => compareUserNameMatch(a, b, contactName))
    .map(user => ({ ...user, _matchHint: isNameMatched(user.name, contactName) }))
}

function compareUserNameMatch(a, b, contactName) {
  const aName = normalizeName(a.name)
  const bName = normalizeName(b.name)
  const aExact = aName === contactName
  const bExact = bName === contactName
  if (aExact !== bExact) return aExact ? -1 : 1
  const aPartial = aName.includes(contactName) || contactName.includes(aName)
  const bPartial = bName.includes(contactName) || contactName.includes(bName)
  if (aPartial !== bPartial) return aPartial ? -1 : 1
  return 0
}

function normalizeName(name) {
  return (name || '').trim().toLowerCase()
}

function isNameMatched(name, contactName) {
  const normalized = normalizeName(name)
  return normalized === contactName || normalized.includes(contactName) || contactName.includes(normalized)
}

export function isLinkedToAnotherContact(contact, user) {
  const linkedIds = new Set((contact.linkedUserIds || []).map(normalizeId))
  return Boolean(user?.linkedJid) && !linkedIds.has(normalizeId(user?.id))
}

export function buildCardLinkableUsers(contact, linkableUsers = []) {
  return sortLinkableUsers(contact, linkableUsers)
    .map(user => ({ ...user, disabled: isLinkedToAnotherContact(contact, user) }))
}

export function uniqueGroupOptions(groups = []) {
  const seen = new Set()
  return groups.map(normalizeGroupOption).filter(group => {
    if (!group || seen.has(group.groupId)) return false
    seen.add(group.groupId)
    return true
  })
}

function normalizeGroupOption(group) {
  const groupId = normalizeId(group?.groupId || group?.id)
  if (!groupId) return null
  return { groupId, groupName: group?.groupName || group?.name || groupId }
}

export function buildPrimaryGroupOptions(contact, options = {}) {
  const contactGroups = uniqueGroupOptions(contact.groups || [])
  const allGroups = uniqueGroupOptions([
    ...contactGroups,
    ...(options.whatsappGroups || []),
    ...(options.monitoredGroups || [])
  ])
  const contactGroupIds = new Set(contactGroups.map(group => group.groupId))
  const selectedExists = allGroups.some(group => group.groupId === options.selectedGroupId)
  const otherGroups = allGroups.filter(group => !contactGroupIds.has(group.groupId))
  const result = [...contactGroups, ...otherGroups]
  if (options.selectedGroupId && !selectedExists) {
    result.push({ groupId: options.selectedGroupId, groupName: options.resolveGroupName(options.selectedGroupId) })
  }
  return result
}

export function resolveLinkedUserPrimaryGroupId(linkedIds, linkableUsers = []) {
  if (!Array.isArray(linkedIds) || linkedIds.length === 0) return ''
  const user = linkableUsers.find(item => normalizeId(item.id) === normalizeId(linkedIds[0]))
  return user?.primaryGroupId || ''
}

export function findMergeCandidate(contact, contacts = []) {
  const key = mergeKey(contact)
  if (!key || key === '-') return null
  return contacts.find(item => item.id !== contact.id && mergeKey(item) === key) || null
}

export function resolveMergePair(contact, contacts = []) {
  const candidate = findMergeCandidate(contact, contacts)
  if (!candidate) return null
  const target = hasLinkedUser(candidate) && !hasLinkedUser(contact) ? candidate : contact
  const source = target.id === contact.id ? candidate : contact
  return { target, source }
}

function mergeKey(contact) {
  return String(bestName(contact) || '').trim().toLowerCase()
}

function hasLinkedUser(contact) {
  return Array.isArray(contact?.linkedUserIds) && contact.linkedUserIds.length > 0
}
