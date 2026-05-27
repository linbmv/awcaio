import { normalizeJid, normalizePhoneValue, phoneFromJid } from '../../repositories/_shared.js';

function normalizeEntityId(value) {
  return String(value ?? '').trim();
}

function normalizeEntityIdList(values = []) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map(normalizeEntityId)
      .filter(Boolean)
  )];
}

function normalizeIdentityJid(value) {
  return normalizeJid(value) || String(value || '').trim();
}

function uniqueNormalized(values = []) {
  return [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))];
}

function collectContactJids(contact = {}) {
  return uniqueNormalized((contact.whatsappJids || []).map(item => normalizeIdentityJid(item?.jid)));
}

function collectContactPhones(contact = {}) {
  const phones = (contact.phones || []).map(item => normalizePhoneValue(item?.number));
  const jidPhones = collectContactJids(contact).map(jid => normalizePhoneValue(phoneFromJid(jid)));
  return uniqueNormalized([...phones, ...jidPhones]);
}

function resolveContactIdentity(contact = {}) {
  const contactJids = collectContactJids(contact);
  const lidJid = contactJids.find(jid => jid.endsWith('@lid')) || null;
  const phoneJid = contactJids.find(jid => !jid.endsWith('@lid')) || null;
  const phone = collectContactPhones(contact)[0] || null;
  return {
    lidJid,
    phoneJid: phoneJid || (phone ? `${phone}@s.whatsapp.net` : null),
    phone,
  };
}

function collectContactGroupIds(contact = {}, snapshots = [], monitoredGroupIds = []) {
  const contactJids = new Set(collectContactJids(contact));
  const monitoredSet = new Set(monitoredGroupIds.map(groupId => String(groupId || '').trim()).filter(Boolean));
  const groupIds = [];

  for (const snapshot of snapshots || []) {
    const groupId = String(snapshot?.groupId || '').trim();
    if (!groupId) continue;
    if (monitoredSet.size > 0 && !monitoredSet.has(groupId)) continue;
    const matched = (snapshot.members || []).some(member => contactJids.has(normalizeIdentityJid(member?.jid)));
    if (matched) groupIds.push(groupId);
  }
  return [...new Set(groupIds)];
}

async function inferDefaultReadingGroupId(db, contact = {}, preferredGroupId = '') {
  if (typeof db.getAutoCheckinConfig !== 'function' || typeof db.listGroupMemberSnapshots !== 'function') {
    return null;
  }
  const [config, snapshots] = await Promise.all([
    db.getAutoCheckinConfig(),
    db.listGroupMemberSnapshots(),
  ]);
  const groupIds = collectContactGroupIds(contact, snapshots, config?.monitoredGroups || []);
  const normalizedPreferred = String(preferredGroupId || '').trim();
  if (normalizedPreferred && groupIds.includes(normalizedPreferred)) {
    return normalizedPreferred;
  }
  return groupIds.length === 1 ? groupIds[0] : null;
}

function buildUserLinkUpdates({ contact, targetUser, defaultGroupId }) {
  const identity = resolveContactIdentity(contact);
  const updates = {};
  const contactName = contact.displayName || contact.pushName || '';

  // LID 和手机号 JID 含义不同，必须分别落字段，避免后续匹配错身份。
  if (identity.lidJid) updates.whatsapp_lid = identity.lidJid;
  if (identity.phoneJid) updates.whatsapp_contact_id = identity.phoneJid;
  if (identity.phone) updates.whatsapp_phone = identity.phone;
  if (contactName) updates.name = contactName;
  if (defaultGroupId && !targetUser?.primaryGroupId) updates.primaryGroupId = defaultGroupId;

  return updates;
}

function buildPreviousUserClearUpdates(user = {}, identity = {}) {
  const updates = {};
  if (identity.phoneJid && normalizeIdentityJid(user.whatsapp_contact_id) === identity.phoneJid) {
    updates.whatsapp_contact_id = null;
  }
  if (identity.lidJid && normalizeIdentityJid(user.whatsapp_lid) === identity.lidJid) {
    updates.whatsapp_lid = null;
  }
  if (identity.phone && normalizePhoneValue(user.whatsapp_phone) === identity.phone) {
    updates.whatsapp_phone = null;
  }
  return updates;
}

async function clearPreviousLinkedUsers({ db, previousLinkedUserIds, nextUserId, identity }) {
  if (typeof db.getUserById !== 'function') return;
  for (const linkedUserId of previousLinkedUserIds) {
    if (linkedUserId === nextUserId) continue;
    const linkedUser = await db.getUserById(linkedUserId);
    if (!linkedUser) continue;

    const clearUpdates = buildPreviousUserClearUpdates(linkedUser, identity);
    if (Object.keys(clearUpdates).length > 0) {
      await db.updateUser(linkedUserId, clearUpdates);
    }
  }
}

export async function linkReadingUserToContact({ db, contactId, userId, defaultGroupId = '' } = {}) {
  const normalizedUserId = normalizeEntityId(userId);
  if (!db || !contactId || !normalizedUserId) {
    return { success: false, status: 400, error: '缺少 contactId 或 userId 参数' };
  }

  const contact = await db.getContactById(contactId);
  if (!contact) return { success: false, status: 404, error: '联系人不存在' };

  const targetUser = typeof db.getUserById === 'function'
    ? await db.getUserById(normalizedUserId)
    : null;
  if (typeof db.getUserById === 'function' && !targetUser) {
    return { success: false, status: 404, error: '目标用户不存在' };
  }

  const previousLinkedUserIds = normalizeEntityIdList(contact.linkedUserIds || []);
  const identity = resolveContactIdentity(contact);
  const inferredGroupId = await inferDefaultReadingGroupId(db, contact, defaultGroupId);
  const userUpdates = buildUserLinkUpdates({ contact, targetUser, defaultGroupId: inferredGroupId });

  let updatedContact = contact;
  if (!(previousLinkedUserIds.length === 1 && previousLinkedUserIds[0] === normalizedUserId)) {
    updatedContact = await db.updateContact(contactId, { linkedUserIds: [normalizedUserId] });
  }

  let updatedUser = targetUser;
  if (Object.keys(userUpdates).length > 0) {
    updatedUser = await db.updateUser(normalizedUserId, userUpdates);
  }

  await clearPreviousLinkedUsers({
    db,
    previousLinkedUserIds,
    nextUserId: normalizedUserId,
    identity,
  });

  return {
    success: true,
    contact: { ...updatedContact, linkedUserIds: [normalizedUserId] },
    user: updatedUser,
    replacedUserIds: previousLinkedUserIds.filter(id => id !== normalizedUserId),
    userUpdates,
  };
}

export async function unlinkReadingUserFromContact({ db, contactId, userId } = {}) {
  const normalizedUserId = normalizeEntityId(userId);
  if (!db || !contactId || !normalizedUserId) {
    return { success: false, status: 400, error: '缺少 contactId 或 userId 参数' };
  }

  const contact = await db.getContactById(contactId);
  if (!contact) return { success: false, status: 404, error: '联系人不存在' };

  const linkedUserIds = normalizeEntityIdList(contact.linkedUserIds || [])
    .filter(id => id !== normalizedUserId);
  const updatedContact = await db.updateContact(contactId, { linkedUserIds });

  const user = typeof db.getUserById === 'function' ? await db.getUserById(normalizedUserId) : null;
  const clearUpdates = user
    ? buildPreviousUserClearUpdates(user, resolveContactIdentity(contact))
    : { whatsapp_contact_id: null, whatsapp_lid: null, whatsapp_phone: null };
  if (Object.keys(clearUpdates).length > 0) {
    await db.updateUser(normalizedUserId, clearUpdates);
  }

  return { success: true, contact: updatedContact, userUpdates: clearUpdates };
}

export async function ensureContactForWhatsappIdentity({
  db,
  whatsappId,
  user = null,
  phone = null,
  source = 'link',
} = {}) {
  const normalizedJid = normalizeIdentityJid(whatsappId);
  if (!db || !normalizedJid) {
    return { success: false, status: 400, error: '缺少有效的 WhatsApp JID' };
  }

  const normalizedPhone = normalizePhoneValue(phone || phoneFromJid(normalizedJid));
  const nowIso = new Date().toISOString();
  const existing = await db.findContactByJid(normalizedJid);
  if (existing) return { success: true, contact: existing, created: false };

  const contact = await db.addContact({
    displayName: user?.name || normalizedJid.split('@')[0],
    pushName: '',
    phones: normalizedPhone ? [{ number: normalizedPhone, label: '手机', isPrimary: true }] : [],
    whatsappJids: [{ jid: normalizedJid, source, addedAt: nowIso }],
    tags: [],
    note: '',
    linkedUserIds: [],
    source,
  });
  return { success: true, contact, created: true };
}

export async function unlinkReadingUserFromAllContacts({ db, userId } = {}) {
  const normalizedUserId = normalizeEntityId(userId);
  if (!db || !normalizedUserId) {
    return { success: false, status: 400, error: '缺少 userId 参数' };
  }
  if (typeof db.readContacts !== 'function') {
    await db.updateUser(normalizedUserId, {
      whatsapp_contact_id: null,
      whatsapp_lid: null,
      whatsapp_phone: null,
    });
    return { success: true, updatedContacts: 0 };
  }

  const data = await db.readContacts();
  let updatedContacts = 0;
  for (const contact of data.contacts || []) {
    const linkedUserIds = normalizeEntityIdList(contact.linkedUserIds || []);
    if (!linkedUserIds.includes(normalizedUserId)) continue;
    await unlinkReadingUserFromContact({ db, contactId: contact.id, userId: normalizedUserId });
    updatedContacts++;
  }
  if (updatedContacts === 0) {
    await db.updateUser(normalizedUserId, {
      whatsapp_contact_id: null,
      whatsapp_lid: null,
      whatsapp_phone: null,
    });
  }
  return { success: true, updatedContacts };
}
