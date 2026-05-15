// 联系人仓库：联系人 CRUD、JID/电话查找、标签管理、灵修用户管理
import {
  fs, path,
  readJSON, writeJSON,
  normalizeJid,
  DATA_DIR,
  CONTACTS_FILE,
  normalizePhoneValue,
  phoneFromJid,
} from './_shared.js';
import { getRuntimeDb } from '../runtime-db.js';

const USER_JIDS_FILE = path.join(DATA_DIR, 'user-jids.json');

const writeQueues = new Map();

function runSerialized(queueKey, task) {
  const previous = writeQueues.get(queueKey) || Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tail = next.catch(() => undefined).finally(() => {
    if (writeQueues.get(queueKey) === tail) writeQueues.delete(queueKey);
  });
  writeQueues.set(queueKey, tail);
  return next;
}

function withContactsWriteLock(task) {
  return runSerialized('contacts', task);
}

function withUserJidsWriteLock(task) {
  return runSerialized('user-jids', task);
}

function runSqliteTransaction(runtimeDb, task) {
  runtimeDb.exec('BEGIN IMMEDIATE');
  try {
    const result = task();
    runtimeDb.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      runtimeDb.exec('ROLLBACK');
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  }
}

async function openRuntimeDb() {
  try {
    return await getRuntimeDb();
  } catch {
    return null;
  }
}

function mapRuntimeContact(row = {}) {
  return {
    id: row.id,
    displayName: row.display_name || '',
    pushName: row.push_name || '',
    phones: row.phones_json ? JSON.parse(row.phones_json) : [],
    whatsappJids: row.whatsapp_jids_json ? JSON.parse(row.whatsapp_jids_json) : [],
    tags: row.tags_json ? JSON.parse(row.tags_json) : [],
    note: row.note || '',
    linkedUserIds: row.linked_user_ids_json ? JSON.parse(row.linked_user_ids_json) : [],
    source: row.source || 'manual',
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

async function readContactsFromRuntimeDb() {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return null;
  const rows = runtimeDb.prepare(`
    SELECT id, display_name, push_name, phones_json, whatsapp_jids_json, tags_json, note, linked_user_ids_json, source, created_at, updated_at
    FROM contacts
    ORDER BY COALESCE(updated_at, created_at, '') DESC
  `).all();
  const tagsRow = runtimeDb.prepare('SELECT tags_json FROM contact_tags WHERE id = 1').get();
  return {
    contacts: rows.map(mapRuntimeContact),
    tags: tagsRow?.tags_json ? JSON.parse(tagsRow.tags_json) : [],
    lastSyncAt: null,
  };
}

async function writeContactsToRuntimeDb(data = {}) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return false;

  return runSqliteTransaction(runtimeDb, () => {
    runtimeDb.exec('DELETE FROM contacts');
    const insert = runtimeDb.prepare(`
      INSERT OR REPLACE INTO contacts(
        id, display_name, push_name, phones_json, whatsapp_jids_json, tags_json, note, linked_user_ids_json, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const contact of (data.contacts || [])) {
      insert.run(
        contact.id,
        contact.displayName || '',
        contact.pushName || '',
        JSON.stringify(contact.phones || []),
        JSON.stringify(contact.whatsappJids || []),
        JSON.stringify(contact.tags || []),
        contact.note || '',
        JSON.stringify(contact.linkedUserIds || []),
        contact.source || 'manual',
        contact.createdAt || new Date().toISOString(),
        contact.updatedAt || new Date().toISOString(),
      );
    }

    runtimeDb.prepare('INSERT OR REPLACE INTO contact_tags(id, tags_json) VALUES (1, ?)').run(JSON.stringify(data.tags || []));
    return true;
  });
}

async function readUserJidsFromRuntimeDb() {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return null;
  const rows = runtimeDb.prepare(`
    SELECT jid, display_name, last_seen_at, last_message_id, created_at, updated_at
    FROM user_jids
    ORDER BY updated_at DESC
  `).all();
  return rows.map(row => ({
    jid: row.jid,
    displayName: row.display_name || null,
    lastSeenAt: Number(row.last_seen_at) || null,
    lastMessageId: row.last_message_id || null,
    createdAt: Number(row.created_at) || null,
    updatedAt: Number(row.updated_at) || null,
  }));
}

async function writeUserJidsToRuntimeDb(jids = []) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return false;
  return runSqliteTransaction(runtimeDb, () => {
    runtimeDb.exec('DELETE FROM user_jids');
    const insert = runtimeDb.prepare(`
      INSERT OR REPLACE INTO user_jids(jid, display_name, last_seen_at, last_message_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const row of jids) {
      insert.run(
        row.jid,
        row.displayName || null,
        Number(row.lastSeenAt) || null,
        row.lastMessageId || null,
        Number(row.createdAt) || Date.now(),
        Number(row.updatedAt) || Date.now(),
      );
    }
    return true;
  });
}

// --- User JID 管理 ---

async function readUserJids() {
  const runtimeRows = await readUserJidsFromRuntimeDb();
  if (Array.isArray(runtimeRows)) {
    return runtimeRows;
  }
  try {
    const content = await fs.readFile(USER_JIDS_FILE, 'utf8');
    return JSON.parse(content);
  } catch (error) {
    return [];
  }
}

async function writeUserJidsUnlocked(jids) {
  await writeUserJidsToRuntimeDb(jids);
  await writeJSON(USER_JIDS_FILE, jids);
}

async function upsertUserJid(jid, payload) {
  return withUserJidsWriteLock(async () => {
    const jids = await readUserJids();
    const now = Date.now();
    const idx = jids.findIndex(x => x.jid === jid);
    if (idx >= 0) {
      jids[idx] = {
        ...jids[idx],
        displayName: payload.displayName || jids[idx].displayName,
        lastSeenAt: Math.max(payload.lastSeenAt || 0, jids[idx].lastSeenAt || 0),
        lastMessageId: payload.lastMessageId || jids[idx].lastMessageId,
        updatedAt: now
      };
    } else {
      jids.push({
        jid,
        displayName: payload.displayName || null,
        lastSeenAt: payload.lastSeenAt || now,
        lastMessageId: payload.lastMessageId || null,
        createdAt: now,
        updatedAt: now
      });
    }
    await writeUserJidsUnlocked(jids);
    return jids[idx >= 0 ? idx : jids.length - 1];
  });
}

async function listUserJids() {
  return await readUserJids();
}

// --- 联系人 CRUD ---

async function readContacts() {
  const runtimeData = await readContactsFromRuntimeDb();
  if (runtimeData) {
    return runtimeData;
  }
  const data = await readJSON(CONTACTS_FILE, { defaultValue: { contacts: [], tags: [], lastSyncAt: null } });
  return data;
}

async function writeContactsUnlocked(data) {
  await writeContactsToRuntimeDb(data);
  await writeJSON(CONTACTS_FILE, data);
}

async function writeContacts(data) {
  return withContactsWriteLock(() => writeContactsUnlocked(data));
}

async function updateContactsStore(mutator) {
  return withContactsWriteLock(async () => {
    const data = await readContacts();
    const result = await mutator({
      ...data,
      contacts: Array.isArray(data.contacts) ? [...data.contacts] : [],
    });
    await writeContactsUnlocked(result?.data || data);
    return result?.value;
  });
}

async function getContacts({ q, tag, linked, groupId, page = 1, pageSize = 50 } = {}, listGroupMemberSnapshotsFn) {
  const data = await readContacts();
  let list = data.contacts || [];

  const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
  if (normalizedGroupId && listGroupMemberSnapshotsFn) {
    const snapshots = await listGroupMemberSnapshotsFn();
    const membersByGroupId = new Map(
      snapshots
        .filter(g => g?.groupId)
        .map(g => [
          g.groupId,
          new Set((g.members || []).map(m => m?.jid).filter(Boolean))
        ])
    );

    const members = membersByGroupId.get(normalizedGroupId) || new Set();
    list = list.filter(contact => {
      const jids = (contact.whatsappJids || []).map(j => j?.jid).filter(Boolean);
      return jids.some(jid => members.has(jid));
    });
  }

  if (q) {
    const lower = q.toLowerCase();
    list = list.filter(c =>
      (c.displayName || '').toLowerCase().includes(lower) ||
      (c.pushName || '').toLowerCase().includes(lower) ||
      (c.phones || []).some(p => p.number?.includes(q)) ||
      (c.whatsappJids || []).some(j => j.jid?.includes(q)) ||
      (c.note || '').toLowerCase().includes(lower)
    );
  }

  if (tag) {
    list = list.filter(c => (c.tags || []).includes(tag));
  }

  if (linked === 'yes') {
    list = list.filter(c => (c.linkedUserIds || []).length > 0);
  } else if (linked === 'no') {
    list = list.filter(c => (c.linkedUserIds || []).length === 0);
  }

  const total = list.length;
  const start = (page - 1) * pageSize;
  const items = list.slice(start, start + pageSize);

  return { contacts: items, total, page, pageSize };
}

async function getContactById(id) {
  const data = await readContacts();
  return (data.contacts || []).find(c => c.id === id) || null;
}

async function addContact(contactData) {
  return updateContactsStore(async (data) => {
    const now = new Date().toISOString();
    const newContact = {
      id: `ct_${Date.now()}`,
      displayName: '',
      pushName: '',
      phones: [],
      whatsappJids: [],
      tags: [],
      note: '',
      linkedUserIds: [],
      source: 'manual',
      createdAt: now,
      updatedAt: now,
      ...contactData,
    };
    data.contacts.push(newContact);
    return { data, value: newContact };
  });
}

function uniqueBy(items = [], keyFn = item => item) {
  const seen = new Set();
  return items.filter(item => {
    const key = keyFn(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildSenderPhones(phone) {
  const normalizedPhone = normalizePhoneValue(phone);
  return normalizedPhone ? [{ number: normalizedPhone, label: 'whatsapp' }] : [];
}

function buildSenderWhatsappJids(jid, now) {
  const normalized = normalizeJid(jid);
  return normalized ? [{ jid: normalized, label: 'whatsapp', lastSeenAt: now }] : [];
}

function findContactIndexBySender(contacts = [], { jid, phone }) {
  const normalizedJidVal = normalizeJid(jid);
  const normalizedPhone = normalizePhoneValue(phone);
  return contacts.findIndex(contact => {
    const jidMatched = normalizedJidVal && (contact.whatsappJids || [])
      .some(item => (normalizeJid(item?.jid) || item?.jid) === normalizedJidVal);
    const phoneMatched = normalizedPhone && (contact.phones || [])
      .some(item => normalizePhoneValue(item?.number) === normalizedPhone);
    return jidMatched || phoneMatched;
  });
}

function buildSenderContactId(jid, contacts = []) {
  const base = String(normalizeJid(jid) || jid || 'contact').split('@')[0].replace(/[^a-zA-Z0-9_-]/g, '') || 'contact';
  let candidate = `wa_${base}`;
  let suffix = 1;
  const ids = new Set(contacts.map(contact => contact.id));
  while (ids.has(candidate)) {
    suffix += 1;
    candidate = `wa_${base}_${suffix}`;
  }
  return candidate;
}

function mergeContactFromWhatsAppSender(contact = {}, payload = {}, now = new Date().toISOString()) {
  const displayName = String(payload.name || '').trim();
  return {
    ...contact,
    displayName: contact.displayName || displayName,
    pushName: contact.pushName || displayName,
    phones: uniqueBy([...(contact.phones || []), ...buildSenderPhones(payload.phone)], item => normalizePhoneValue(item?.number)),
    whatsappJids: uniqueBy([...(contact.whatsappJids || []), ...buildSenderWhatsappJids(payload.jid, now)], item => normalizeJid(item?.jid) || item?.jid),
    source: contact.source || payload.source || 'checkin_pending',
    updatedAt: now,
  };
}

function buildContactFromWhatsAppSender(payload = {}, contacts = [], now = new Date().toISOString()) {
  const displayName = String(payload.name || '').trim() || String(payload.jid || '').split('@')[0] || 'Unnamed contact';
  return {
    id: buildSenderContactId(payload.jid, contacts),
    displayName,
    pushName: displayName,
    phones: buildSenderPhones(payload.phone),
    whatsappJids: buildSenderWhatsappJids(payload.jid, now),
    tags: [],
    note: '',
    linkedUserIds: [],
    source: payload.source || 'checkin_pending',
    createdAt: now,
    updatedAt: now,
  };
}

async function ensureContactFromWhatsAppSender(payload = {}) {
  const normalizedJidVal = normalizeJid(payload.jid);
  if (!normalizedJidVal) {
    throw new Error('Missing valid WhatsApp JID');
  }
  const isLid = normalizedJidVal.endsWith('@lid');
  const normalizedPhone = normalizePhoneValue(payload.phone || (!isLid ? phoneFromJid(normalizedJidVal) : null));
  return updateContactsStore(async (data) => {
    const contacts = data.contacts || [];
    const now = new Date().toISOString();
    const index = findContactIndexBySender(contacts, { jid: normalizedJidVal, phone: normalizedPhone });
    if (index >= 0) {
      contacts[index] = mergeContactFromWhatsAppSender(contacts[index], { ...payload, jid: normalizedJidVal, phone: normalizedPhone }, now);
      return { data: { ...data, contacts }, value: { contact: contacts[index], created: false, updated: true } };
    }
    const contact = buildContactFromWhatsAppSender({ ...payload, jid: normalizedJidVal, phone: normalizedPhone }, contacts, now);
    contacts.push(contact);
    return { data: { ...data, contacts }, value: { contact, created: true, updated: false } };
  });
}

async function updateContact(id, updates) {
  return updateContactsStore(async (data) => {
    const idx = data.contacts.findIndex(c => c.id === id);
    if (idx === -1) return { data, value: null };
    data.contacts[idx] = { ...data.contacts[idx], ...updates, updatedAt: new Date().toISOString() };
    return { data, value: data.contacts[idx] };
  });
}

async function deleteContact(id) {
  return updateContactsStore(async (data) => {
    const before = data.contacts.length;
    data.contacts = data.contacts.filter(c => c.id !== id);
    return { data, value: data.contacts.length === before ? null : { success: true } };
  });
}

async function findContactByJid(jid) {
  const normalizedJidVal = normalizeJid(jid) || jid;
  const data = await readContacts();
  return (data.contacts || []).find(c =>
    (c.whatsappJids || []).some(j => (normalizeJid(j.jid) || j.jid) === normalizedJidVal)
  ) || null;
}

async function findContactByPhone(phone) {
  if (!phone) return null;
  const data = await readContacts();
  return (data.contacts || []).find(c =>
    (c.phones || []).some(p => p.number === phone)
  ) || null;
}

async function getUserByWhatsappContactId(jid, getUsersFn) {
  const normalizedJidVal = normalizeJid(jid) || jid;
  const users = await getUsersFn();
  return users.find(user => {
    const currentJid = normalizeJid(user?.whatsapp_contact_id) || user?.whatsapp_contact_id;
    if (currentJid === normalizedJidVal) return true;
    const currentLid = normalizeJid(user?.whatsapp_lid) || user?.whatsapp_lid;
    return currentLid === normalizedJidVal;
  }) || null;
}

async function createOrPromoteDevotionalUser(params, { getUserByWhatsappContactIdFn, getUserByPhoneFn, updateUserFn, addUserFn }) {
  const { jid, name, phone, primaryGroupId = null, source = 'manual', evidence = null, markedBy = null } = params || {};
  const normalizedJidVal = normalizeJid(jid);
  if (!normalizedJidVal) {
    throw new Error('缺少有效的 WhatsApp JID');
  }

  const isLid = normalizedJidVal.endsWith('@lid');
  const normalizedPhone = normalizePhoneValue(phone || (!isLid ? phoneFromJid(normalizedJidVal) : null)) || null;
  const nowIso = new Date().toISOString();
  const existingByJid = await getUserByWhatsappContactIdFn(normalizedJidVal);
  const existingByPhone = !existingByJid && normalizedPhone ? await getUserByPhoneFn(normalizedPhone) : null;
  const targetUser = existingByJid || existingByPhone;

  // 推算手机号 JID（如果对方传来 LID，尝试从已有用户记录或 phone 推算）
  const phoneJid = normalizedPhone ? `${normalizedPhone}@s.whatsapp.net` : null;
  const lidJid = isLid ? normalizedJidVal : (targetUser?.whatsapp_lid || null);
  const contactJid = !isLid ? normalizedJidVal : (phoneJid || targetUser?.whatsapp_contact_id || null);

  if (targetUser) {
    const updates = {
      ...(lidJid ? { whatsapp_lid: lidJid } : {}),
      ...(contactJid ? { whatsapp_contact_id: contactJid } : {}),
      ...(normalizedPhone ? { whatsapp_phone: normalizedPhone } : {}),
      isDevotionalUser: true,
      devotionalSource: targetUser.devotionalSource || source,
      devotionalMarkedAt: targetUser.devotionalMarkedAt || nowIso,
      devotionalMarkedBy: targetUser.devotionalMarkedBy || markedBy,
      devotionalEvidence: targetUser.devotionalEvidence || evidence,
    };
    if (primaryGroupId && !targetUser.primaryGroupId) {
      updates.primaryGroupId = primaryGroupId;
    }
    return await updateUserFn(targetUser.id, updates);
  }

  return await addUserFn({
    name: String(name || normalizedJidVal.split('@')[0]).trim() || normalizedJidVal.split('@')[0],
    isRead: false,
    unreadDays: 1,
    frozen: false,
    createdAt: nowIso,
    ...(lidJid ? { whatsapp_lid: lidJid } : {}),
    ...(contactJid ? { whatsapp_contact_id: contactJid } : {}),
    ...(normalizedPhone ? { whatsapp_phone: normalizedPhone } : {}),
    ...(primaryGroupId ? { primaryGroupId } : {}),
    isDevotionalUser: true,
    devotionalSource: source,
    devotionalMarkedAt: nowIso,
    devotionalMarkedBy: markedBy,
    devotionalEvidence: evidence,
  });
}

async function markUserAsDevotional(userId, options, { getUserByIdFn, updateUserFn }) {
  const { source = 'manual', markedBy = null, evidence = null, whatsappContactId = null, whatsappPhone = null } = options || {};
  const existing = await getUserByIdFn(userId);
  if (!existing) return null;

  const nowIso = new Date().toISOString();
  const updates = {
    isDevotionalUser: true,
    devotionalSource: source,
    devotionalMarkedAt: existing.devotionalMarkedAt || nowIso,
    devotionalMarkedBy: markedBy,
    devotionalEvidence: evidence,
  };

  if (whatsappContactId) {
    const normalizedContactJid = normalizeJid(whatsappContactId) || whatsappContactId;
    const isLidJid = normalizedContactJid.endsWith('@lid');
    if (isLidJid) {
      updates.whatsapp_lid = normalizedContactJid;
    } else {
      updates.whatsapp_contact_id = normalizedContactJid;
    }
  }
  const normalizedPhone = normalizePhoneValue(whatsappPhone || (!((normalizeJid(whatsappContactId) || whatsappContactId || '').endsWith('@lid')) ? phoneFromJid(whatsappContactId) : null));
  if (normalizedPhone) {
    updates.whatsapp_phone = normalizedPhone;
    if (!updates.whatsapp_contact_id) {
      updates.whatsapp_contact_id = `${normalizedPhone}@s.whatsapp.net`;
    }
  }

  return await updateUserFn(userId, updates);
}

async function getContactTags() {
  const data = await readContacts();
  return data.tags || [];
}

async function updateContactTags(tags) {
  return updateContactsStore(async (data) => {
    data.tags = tags;
    return { data, value: tags };
  });
}

async function setContactsSyncTime() {
  await updateContactsStore(async (data) => {
    data.lastSyncAt = new Date().toISOString();
    return { data };
  });
}

export {
  upsertUserJid,
  listUserJids,
  readContacts,
  writeContacts,
  getContacts,
  getContactById,
  addContact,
  ensureContactFromWhatsAppSender,
  updateContact,
  deleteContact,
  findContactByJid,
  findContactByPhone,
  getUserByWhatsappContactId,
  createOrPromoteDevotionalUser,
  markUserAsDevotional,
  getContactTags,
  updateContactTags,
  setContactsSyncTime,
};
