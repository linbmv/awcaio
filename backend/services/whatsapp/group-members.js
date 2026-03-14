export async function resolvePreferredGroupMemberSnapshot({ groupId, db, service, getWhatsAppService } = {}) {
  if (!groupId) {
    throw new Error('缺少 groupId')
  }

  let resolvedService = service || null

  if (!resolvedService && typeof getWhatsAppService === 'function') {
    try {
      resolvedService = await getWhatsAppService()
    } catch {
      resolvedService = null
    }
  }

  let snapshot = null
  let source = 'empty'

  if (resolvedService?.getGroupMembers) {
    try {
      snapshot = await resolvedService.getGroupMembers(groupId, { allowCache: true })
      if (snapshot) {
        source = 'live-or-cache'
      }
    } catch {
      snapshot = null
    }
  }

  if (!snapshot && typeof db?.getGroupMemberSnapshot === 'function') {
    snapshot = await db.getGroupMemberSnapshot(groupId)
    if (snapshot) {
      source = 'snapshot'
    }
  }

  return {
    snapshot,
    source,
    groupMembers: Array.isArray(snapshot?.members) ? snapshot.members : []
  }
}
