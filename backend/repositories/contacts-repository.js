// 联系人仓库：联系人 CRUD、JID/电话查找、标签管理、灵修用户管理
import {
  fs, path,
  readJSON, writeJSON,
  normalizeJid,
  DATA_DIR,
  CONTACTS_FILE,
  normalizePhoneValue,
  phoneFromJid,
  isLidLocalNumber,
} from './_shared.js';
import { getRuntimeDb } from '../runtime-db.js';

const USER_JIDS_FILE = path.join(DATA_DIR, 'user-jids.json');
const UNGROUPED_GROUP_FILTER = '__ungrouped__';
const DEFAULT_CONTACT_PAGE = 1;
const DEFAULT_CONTACT_PAGE_SIZE = 50;
const MAX_CONTACT_PAGE_SIZE = 200;

const ARCHIVE_STATUSES = new Set(['active', 'archived']);
const DIRECTORY_VISIBILITIES = new Set(['hidden', 'public', 'full']);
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

function normalizeText(value, maxLength = 200) {
  const normalized = String(value ?? '').trim();
  if (normalized.length > maxLength) {
    throw new Error(`字段长度不能超过 ${maxLength} 个字符`);
  }
  return normalized;
}

function normalizeStringList(values = [], maxLength = 60) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map(value => normalizeText(value, maxLength))
      .filter(Boolean)
  )];
}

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

function normalizeChoice(value, allowed, fallback, fieldName) {
  const normalized = String(value || fallback).trim() || fallback;
  if (!allowed.has(normalized)) {
    throw new Error(`${fieldName} 不是有效值`);
  }
  return normalized;
}

function normalizeDirectoryFields(contact = {}) {
  return {
    archiveStatus: normalizeChoice(contact.archiveStatus, ARCHIVE_STATUSES, 'active', 'archiveStatus'),
    directoryVisibility: normalizeChoice(contact.directoryVisibility, DIRECTORY_VISIBILITIES, 'full', 'directoryVisibility'),
    directoryGroupIds: normalizeStringList(contact.directoryGroupIds || []),
    directorySortName: normalizeText(contact.directorySortName || '', 120),
    directoryNote: normalizeText(contact.directoryNote || '', 500),
  };
}

function normalizeReadingFields(contact = {}) {
  // 方案 X 引入：读经用户合并入 contact 后承载的字段，确保 SQLite 写入时不丢。
  return {
    isReadingUser: Boolean(contact.isReadingUser),
    legacyUserId: contact.legacyUserId == null ? null : String(contact.legacyUserId),
    primaryGroupId: contact.primaryGroupId == null ? null : String(contact.primaryGroupId),
    isRead: Boolean(contact.isRead),
    unreadDays: Number.isFinite(Number(contact.unreadDays)) ? Number(contact.unreadDays) : 0,
    maxUnreadDays: Number.isFinite(Number(contact.maxUnreadDays)) ? Number(contact.maxUnreadDays) : null,
    frozen: Boolean(contact.frozen),
    isDevotionalUser: Boolean(contact.isDevotionalUser),
    devotionalEvidence: contact.devotionalEvidence == null ? null : String(contact.devotionalEvidence),
    devotionalMarkedAt: contact.devotionalMarkedAt == null ? null : String(contact.devotionalMarkedAt),
    devotionalMarkedBy: contact.devotionalMarkedBy == null ? null : String(contact.devotionalMarkedBy),
    devotionalSource: contact.devotionalSource == null ? null : String(contact.devotionalSource),
    readingUserCreatedAt: contact.readingUserCreatedAt == null ? null : String(contact.readingUserCreatedAt),
    checkinProxyContactId: contact.checkinProxyContactId == null ? null : String(contact.checkinProxyContactId),
  };
}

function withContactDefaults(contact = {}) {
  return {
    ...contact,
    ...normalizeDirectoryFields(contact),
    ...normalizeReadingFields(contact),
  };
}

function normalizeContactUpdates(updates = {}) {
  const normalized = { ...updates };
  if (Object.prototype.hasOwnProperty.call(updates, 'archiveStatus')) {
    normalized.archiveStatus = normalizeChoice(updates.archiveStatus, ARCHIVE_STATUSES, 'active', 'archiveStatus');
  }
  if (Object.prototype.hasOwnProperty.call(updates, 'directoryVisibility')) {
    normalized.directoryVisibility = normalizeChoice(updates.directoryVisibility, DIRECTORY_VISIBILITIES, 'full', 'directoryVisibility');
  }
  if (Object.prototype.hasOwnProperty.call(updates, 'directoryGroupIds')) {
    normalized.directoryGroupIds = normalizeStringList(updates.directoryGroupIds || []);
  }
  if (Object.prototype.hasOwnProperty.call(updates, 'directorySortName')) {
    normalized.directorySortName = normalizeText(updates.directorySortName || '', 120);
  }
  if (Object.prototype.hasOwnProperty.call(updates, 'directoryNote')) {
    normalized.directoryNote = normalizeText(updates.directoryNote || '', 500);
  }
  return normalized;
}

async function openRuntimeDb() {
  try {
    return await getRuntimeDb();
  } catch {
    return null;
  }
}

function mapRuntimeContact(row = {}) {
  return withContactDefaults({
    id: row.id,
    displayName: row.display_name || '',
    pushName: row.push_name || '',
    phones: row.phones_json ? JSON.parse(row.phones_json) : [],
    whatsappJids: row.whatsapp_jids_json ? JSON.parse(row.whatsapp_jids_json) : [],
    tags: row.tags_json ? JSON.parse(row.tags_json) : [],
    note: row.note || '',
    linkedUserIds: row.linked_user_ids_json ? JSON.parse(row.linked_user_ids_json) : [],
    archiveStatus: row.archive_status || 'active',
    directoryVisibility: row.directory_visibility || 'full',
    directoryGroupIds: row.directory_group_ids_json ? JSON.parse(row.directory_group_ids_json) : [],
    directorySortName: row.directory_sort_name || '',
    directoryNote: row.directory_note || '',
    source: row.source || 'manual',
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    isReadingUser: Boolean(row.is_reading_user),
    legacyUserId: row.legacy_user_id || null,
    primaryGroupId: row.primary_group_id || null,
    isRead: Boolean(row.is_read),
    unreadDays: row.unread_days || 0,
    maxUnreadDays: row.max_unread_days == null ? null : Number(row.max_unread_days),
    frozen: Boolean(row.frozen),
    isDevotionalUser: Boolean(row.is_devotional_user),
    devotionalEvidence: row.devotional_evidence || null,
    devotionalMarkedAt: row.devotional_marked_at || null,
    devotionalMarkedBy: row.devotional_marked_by || null,
    devotionalSource: row.devotional_source || null,
    readingUserCreatedAt: row.reading_user_created_at || null,
    checkinProxyContactId: row.checkin_proxy_contact_id || null,
  });
}

async function readContactsFromRuntimeDb() {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return null;
  const rows = runtimeDb.prepare(`
    SELECT id, display_name, push_name, phones_json, whatsapp_jids_json, tags_json, note, linked_user_ids_json,
      archive_status, directory_visibility, directory_group_ids_json, directory_sort_name, directory_note,
      source, created_at, updated_at,
      is_reading_user, legacy_user_id, primary_group_id, is_read, unread_days, max_unread_days, frozen,
      is_devotional_user, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
      reading_user_created_at, checkin_proxy_contact_id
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

function collectExistingReadingState(runtimeDb) {
  const rows = runtimeDb.prepare(`
    SELECT id, legacy_user_id, is_reading_user, primary_group_id, is_read, unread_days, max_unread_days,
      frozen, is_devotional_user, devotional_evidence, devotional_marked_at, devotional_marked_by,
      devotional_source, reading_user_created_at, checkin_proxy_contact_id
    FROM contacts
    WHERE is_reading_user = 1
  `).all();
  const stateByKey = new Map();
  for (const row of rows) {
    stateByKey.set(String(row.id), row);
    if (row.legacy_user_id) stateByKey.set(String(row.legacy_user_id), row);
  }
  return stateByKey;
}

function preserveExistingReadingState(contact = {}, stateByKey = new Map()) {
  const preserved = stateByKey.get(String(contact.id))
    || (contact.legacyUserId ? stateByKey.get(String(contact.legacyUserId)) : null);
  if (!preserved) return contact;

  return {
    ...contact,
    isReadingUser: true,
    legacyUserId: preserved.legacy_user_id || contact.legacyUserId,
    primaryGroupId: preserved.primary_group_id,
    isRead: Boolean(preserved.is_read),
    unreadDays: Number(preserved.unread_days) || 0,
    maxUnreadDays: preserved.max_unread_days == null ? null : Number(preserved.max_unread_days),
    frozen: Boolean(preserved.frozen),
    isDevotionalUser: Boolean(preserved.is_devotional_user),
    devotionalEvidence: preserved.devotional_evidence,
    devotionalMarkedAt: preserved.devotional_marked_at,
    devotionalMarkedBy: preserved.devotional_marked_by,
    devotionalSource: preserved.devotional_source,
    readingUserCreatedAt: preserved.reading_user_created_at,
    checkinProxyContactId: preserved.checkin_proxy_contact_id,
  };
}

async function writeContactsToRuntimeDb(data = {}) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return false;

  return runSqliteTransaction(runtimeDb, () => {
    const existingReadingState = collectExistingReadingState(runtimeDb);
    runtimeDb.exec('DELETE FROM contacts');
    const insert = runtimeDb.prepare(`
      INSERT OR REPLACE INTO contacts(
        id, display_name, push_name, phones_json, whatsapp_jids_json, tags_json, note, linked_user_ids_json,
        archive_status, directory_visibility, directory_group_ids_json, directory_sort_name, directory_note,
        source, created_at, updated_at,
        is_reading_user, legacy_user_id, primary_group_id, is_read, unread_days, max_unread_days, frozen,
        is_devotional_user, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
        reading_user_created_at, checkin_proxy_contact_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const contact of (data.contacts || [])) {
      const normalized = withContactDefaults(preserveExistingReadingState(contact, existingReadingState));
      insert.run(
        normalized.id,
        normalized.displayName || '',
        normalized.pushName || '',
        JSON.stringify(normalized.phones || []),
        JSON.stringify(normalized.whatsappJids || []),
        JSON.stringify(normalized.tags || []),
        normalized.note || '',
        JSON.stringify(normalized.linkedUserIds || []),
        normalized.archiveStatus,
        normalized.directoryVisibility,
        JSON.stringify(normalized.directoryGroupIds || []),
        normalized.directorySortName || '',
        normalized.directoryNote || '',
        normalized.source || 'manual',
        normalized.createdAt || new Date().toISOString(),
        normalized.updatedAt || new Date().toISOString(),
        normalized.isReadingUser ? 1 : 0,
        normalized.legacyUserId || null,
        normalized.primaryGroupId || null,
        normalized.isRead ? 1 : 0,
        normalized.unreadDays || 0,
        normalized.maxUnreadDays,
        normalized.frozen ? 1 : 0,
        normalized.isDevotionalUser ? 1 : 0,
        normalized.devotionalEvidence,
        normalized.devotionalMarkedAt,
        normalized.devotionalMarkedBy,
        normalized.devotionalSource,
        normalized.readingUserCreatedAt,
        normalized.checkinProxyContactId,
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
  } catch {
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
      jids.push({ jid, displayName: payload.displayName || null, lastSeenAt: payload.lastSeenAt || now, lastMessageId: payload.lastMessageId || null, createdAt: now, updatedAt: now });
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
  return {
    ...data,
    contacts: (data.contacts || []).map(withContactDefaults),
  };
}

async function writeContactsUnlocked(data) {
  const normalized = {
    ...data,
    contacts: (data.contacts || []).map(withContactDefaults),
  };
  await writeContactsToRuntimeDb(normalized);
  await writeJSON(CONTACTS_FILE, normalized);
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

function buildGroupMemberIndex(snapshots = []) {
  const membersByGroupId = new Map();
  const allMembers = new Set();
  for (const snapshot of snapshots || []) {
    const groupId = String(snapshot?.groupId || '').trim();
    if (!groupId) continue;
    const members = new Set(
      (snapshot.members || [])
        .map(member => normalizeJid(member?.jid) || String(member?.jid || '').trim())
        .filter(Boolean)
    );
    membersByGroupId.set(groupId, members);
    for (const jid of members) allMembers.add(jid);
  }
  return { membersByGroupId, allMembers };
}

function contactJids(contact = {}) {
  return (contact.whatsappJids || [])
    .map(item => normalizeJid(item?.jid) || String(item?.jid || '').trim())
    .filter(Boolean);
}

function filterContactsByGroup(list = [], groupId = '', snapshots = []) {
  const { membersByGroupId, allMembers } = buildGroupMemberIndex(snapshots);
  if (groupId === UNGROUPED_GROUP_FILTER) {
    return list.filter(contact => !contactJids(contact).some(jid => allMembers.has(jid)));
  }
  const members = membersByGroupId.get(groupId) || new Set();
  return list.filter(contact => contactJids(contact).some(jid => members.has(jid)));
}

function normalizePositiveInteger(value, fallback) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return fallback;
  return number;
}

function normalizeContactsPagination(page, pageSize) {
  const normalizedPage = normalizePositiveInteger(page, DEFAULT_CONTACT_PAGE);
  const normalizedPageSize = Math.min(
    normalizePositiveInteger(pageSize, DEFAULT_CONTACT_PAGE_SIZE),
    MAX_CONTACT_PAGE_SIZE,
  );
  return { page: normalizedPage, pageSize: normalizedPageSize };
}

async function getContacts({ q, tag, linked, groupId, page = DEFAULT_CONTACT_PAGE, pageSize = DEFAULT_CONTACT_PAGE_SIZE } = {}, listGroupMemberSnapshotsFn) {
  const data = await readContacts();
  let list = data.contacts || [];
  const pagination = normalizeContactsPagination(page, pageSize);

  const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
  if (normalizedGroupId && listGroupMemberSnapshotsFn) {
    const snapshots = await listGroupMemberSnapshotsFn();
    list = filterContactsByGroup(list, normalizedGroupId, snapshots);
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
  } else if (linked === 'reading-user') {
    list = list.filter(c => c.isReadingUser);
  }

  const total = list.length;
  const start = (pagination.page - 1) * pagination.pageSize;
  const items = list.slice(start, start + pagination.pageSize);

  return { contacts: items, total, ...pagination };
}

async function getContactById(id) {
  const data = await readContacts();
  const contact = (data.contacts || []).find(c => c.id === id) || null;
  return contact ? withContactDefaults(contact) : null;
}

async function addContact(contactData) {
  return updateContactsStore(async (data) => {
    const now = new Date().toISOString();
    const newContact = withContactDefaults({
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
    });
    data.contacts.push(newContact);
    return { data, value: newContact };
  });
}

function uniqueBy(values = [], keyFn = item => item) {
  const seen = new Set();
  const result = [];
  for (const item of values) {
    const key = keyFn(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function contactNameFromUser(user = {}) {
  return String(user.name || user.username || user.displayName || '').trim();
}

function buildUserPhones(user = {}) {
  const lidJid = normalizeJid(user.whatsapp_lid) || user.whatsapp_lid;
  const candidate = isLidLocalNumber(user.whatsapp_phone || user.phone, lidJid)
    ? null
    : user.whatsapp_phone || user.phone;
  return uniqueBy([
    normalizePhoneValue(candidate),
    normalizePhoneValue(phoneFromJid(user.whatsapp_contact_id)),
  ]).map(number => ({ number, label: '手机', isPrimary: true }));
}

function buildUserWhatsappJids(user = {}, now = new Date().toISOString()) {
  return uniqueBy([
    normalizeJid(user.whatsapp_contact_id) || String(user.whatsapp_contact_id || '').trim(),
    normalizeJid(user.whatsapp_lid) || String(user.whatsapp_lid || '').trim(),
  ]).map(jid => ({ jid, source: 'user_import', addedAt: now }));
}

function contactMatchesUser(contact = {}, user = {}) {
  const userId = normalizeEntityId(user.id);
  if (userId && normalizeEntityIdList(contact.linkedUserIds || []).includes(userId)) return true;

  const contactJids = new Set((contact.whatsappJids || []).map(item => normalizeJid(item?.jid) || String(item?.jid || '').trim()).filter(Boolean));
  const userJids = buildUserWhatsappJids(user).map(item => item.jid);
  if (userJids.some(jid => contactJids.has(jid))) return true;

  const contactPhones = new Set((contact.phones || []).map(item => normalizePhoneValue(item?.number)).filter(Boolean));
  return buildUserPhones(user).some(phone => contactPhones.has(phone.number));
}

function mergeContactFromUser(contact = {}, user = {}, now = new Date().toISOString()) {
  const linkedUserIds = normalizeEntityIdList([...(contact.linkedUserIds || []), user.id]);
  const nextPhones = uniqueBy([...(contact.phones || []), ...buildUserPhones(user)], item => normalizePhoneValue(item?.number));
  const nextJids = uniqueBy([...(contact.whatsappJids || []), ...buildUserWhatsappJids(user, now)], item => normalizeJid(item?.jid) || String(item?.jid || '').trim());
  const userName = contactNameFromUser(user);
  return withContactDefaults({
    ...contact,
    displayName: contact.displayName || userName,
    pushName: contact.pushName || userName,
    phones: nextPhones,
    whatsappJids: nextJids,
    linkedUserIds,
    source: contact.source || 'user_import',
    updatedAt: now,
  });
}

function buildContactFromUser(user = {}, now = new Date().toISOString()) {
  const userId = normalizeEntityId(user.id);
  const name = contactNameFromUser(user) || userId || '未命名联系人';
  return withContactDefaults({
    id: `ct_user_${userId || Date.now()}`,
    displayName: name,
    pushName: name,
    phones: buildUserPhones(user),
    whatsappJids: buildUserWhatsappJids(user, now),
    tags: [],
    note: '',
    linkedUserIds: userId ? [userId] : [],
    source: 'user_import',
    createdAt: now,
    updatedAt: now,
  });
}

function buildSenderPhones(phone) {
  const normalizedPhone = normalizePhoneValue(phone);
  return normalizedPhone ? [{ number: normalizedPhone, label: '手机', isPrimary: true }] : [];
}

function buildSenderWhatsappJids(jid, now = new Date().toISOString()) {
  const normalizedJidVal = normalizeJid(jid) || String(jid || '').trim();
  return normalizedJidVal ? [{ jid: normalizedJidVal, source: 'checkin_pending', addedAt: now }] : [];
}

function findContactIndexBySender(contacts = [], { jid, phone } = {}) {
  const normalizedJidVal = normalizeJid(jid) || String(jid || '').trim();
  const normalizedPhone = normalizePhoneValue(phone);
  return contacts.findIndex(contact => {
    const jids = (contact.whatsappJids || [])
      .map(item => normalizeJid(item?.jid) || String(item?.jid || '').trim());
    const phones = (contact.phones || []).map(item => normalizePhoneValue(item?.number));
    return (normalizedJidVal && jids.includes(normalizedJidVal))
      || (normalizedPhone && phones.includes(normalizedPhone));
  });
}

function buildSenderContactId(jid, contacts = []) {
  const normalizedJidVal = normalizeJid(jid) || String(jid || '').trim();
  const key = normalizedJidVal.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  const baseId = `ct_wa_${key || Date.now()}`;
  if (!contacts.some(contact => contact.id === baseId)) return baseId;
  return `${baseId}_${Date.now()}`;
}

function mergeContactFromWhatsAppSender(contact = {}, payload = {}, now = new Date().toISOString()) {
  const displayName = String(payload.name || '').trim();
  const nextPhones = uniqueBy([...(contact.phones || []), ...buildSenderPhones(payload.phone)], item => normalizePhoneValue(item?.number));
  const nextJids = uniqueBy([...(contact.whatsappJids || []), ...buildSenderWhatsappJids(payload.jid, now)], item => normalizeJid(item?.jid) || String(item?.jid || '').trim());
  return withContactDefaults({
    ...contact,
    displayName: contact.displayName || displayName,
    pushName: contact.pushName || displayName,
    phones: nextPhones,
    whatsappJids: nextJids,
    source: contact.source || payload.source || 'checkin_pending',
    updatedAt: now,
  });
}

function buildContactFromWhatsAppSender(payload = {}, contacts = [], now = new Date().toISOString()) {
  const displayName = String(payload.name || '').trim() || String(payload.jid || '').split('@')[0] || '未命名联系人';
  return withContactDefaults({
    id: buildSenderContactId(payload.jid, contacts),
    displayName,
    pushName: displayName,
    phones: buildSenderPhones(payload.phone),
    whatsappJids: buildSenderWhatsappJids(payload.jid, now),
    tags: [],
    note: '',
    linkedUserIds: [],
    // 待激活/自动同步生成的联系人默认不进入公开名册，由管理员审核后再放开
    directoryVisibility: 'hidden',
    source: payload.source || 'checkin_pending',
    createdAt: now,
    updatedAt: now,
  });
}

async function ensureContactFromWhatsAppSender(payload = {}) {
  const normalizedJidVal = normalizeJid(payload.jid);
  if (!normalizedJidVal) {
    throw new Error('缺少有效的 WhatsApp JID');
  }

  const isLid = normalizedJidVal.endsWith('@lid');
  const rawPhoneInput = payload.phone || (!isLid ? phoneFromJid(normalizedJidVal) : null);
  const normalizedPhone = isLidLocalNumber(rawPhoneInput, normalizedJidVal)
    ? ''
    : normalizePhoneValue(rawPhoneInput);
  return updateContactsStore(async (data) => {
    const contacts = data.contacts.map(withContactDefaults);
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

async function importContactsFromUsers(users = []) {
  return updateContactsStore(async (data) => {
    const contacts = data.contacts.map(withContactDefaults);
    const now = new Date().toISOString();
    let created = 0;
    let updated = 0;
    let skipped = 0;
    for (const user of users || []) {
      const userId = normalizeEntityId(user?.id);
      if (!userId && !contactNameFromUser(user)) { skipped++; continue; }
      const index = contacts.findIndex(contact => contactMatchesUser(contact, user));
      if (index >= 0) {
        const before = JSON.stringify(contacts[index]);
        contacts[index] = mergeContactFromUser(contacts[index], user, now);
        if (JSON.stringify(contacts[index]) !== before) updated++;
        else skipped++;
        continue;
      }
      contacts.push(buildContactFromUser(user, now));
      created++;
    }
    return { data: { ...data, contacts }, value: { created, updated, skipped, total: Array.isArray(users) ? users.length : 0 } };
  });
}

async function updateContact(id, updates) {
  return updateContactsStore(async (data) => {
    const idx = data.contacts.findIndex(c => c.id === id);
    if (idx === -1) return { data, value: null };
    data.contacts[idx] = withContactDefaults({
      ...data.contacts[idx],
      ...normalizeContactUpdates(updates),
      updatedAt: new Date().toISOString()
    });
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
  const rawPhoneInput = phone || (!isLid ? phoneFromJid(normalizedJidVal) : null);
  const normalizedPhone = (isLidLocalNumber(rawPhoneInput, normalizedJidVal)
    ? null
    : normalizePhoneValue(rawPhoneInput)) || null;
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
  const {
    source = 'manual',
    markedBy = null,
    evidence = null,
    whatsappContactId = null,
    whatsappPhone = null,
    primaryGroupId = null,
  } = options || {};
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
  const contactJidForPhone = normalizeJid(whatsappContactId) || whatsappContactId || '';
  const rawPhoneInput = whatsappPhone || (!contactJidForPhone.endsWith('@lid') ? phoneFromJid(whatsappContactId) : null);
  const normalizedPhone = isLidLocalNumber(rawPhoneInput, contactJidForPhone)
    ? ''
    : normalizePhoneValue(rawPhoneInput);
  if (normalizedPhone) {
    updates.whatsapp_phone = normalizedPhone;
    if (!updates.whatsapp_contact_id) {
      updates.whatsapp_contact_id = `${normalizedPhone}@s.whatsapp.net`;
    }
  }
  if (primaryGroupId && !existing.primaryGroupId) {
    updates.primaryGroupId = primaryGroupId;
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
  importContactsFromUsers,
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
