import crypto from 'node:crypto';
import {
  fs,
  path,
  DATA_DIR,
  readJSON,
  writeJSON,
} from './_shared.js';
import { getRuntimeDb } from '../runtime-db.js';
import { snapshotContactProfilesForEdit } from '../backup-manager.js';

const CONTACT_PROFILES_FILE = path.join(DATA_DIR, 'contact-profiles.json');
const CONTACT_PHOTOS_DIR = path.join(DATA_DIR, 'contact-photos');
const SCHEMA_VERSION = 1;
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const CONTACT_PROFILES_MIGRATION_ID = 'json->sqlite:contact-profiles:v1';

const GENDERS = new Set(['male', 'female', 'unknown']);
const FAITH_CATEGORIES = new Set(['gospel_friend', 'believer', 'visitor', 'unknown']);
const LEGACY_FAITH_CATEGORY_MAP = new Map([
  ['brother', 'believer'],
  ['sister', 'believer'],
]);
const CHURCH_STATUSES = new Set(['in_church', 'left', 'deceased', 'unknown']);
const PHOTO_MIME_EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function createEmptyStore() {
  return { schemaVersion: SCHEMA_VERSION, profiles: {}, relationships: [] };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function openRuntimeDb() {
  try {
    const runtimeDb = await getRuntimeDb();
    if (!runtimeDb) return null;
    await migrateProfilesJsonToRuntimeDbIfNeeded(runtimeDb);
    return runtimeDb;
  } catch {
    return null;
  }
}

function normalizeText(value, maxLength) {
  const normalized = String(value ?? '').trim();
  if (normalized.length > maxLength) {
    const error = new Error(`字段长度不能超过 ${maxLength} 个字符`);
    error.statusCode = 400;
    throw error;
  }
  return normalized;
}

function normalizeEnum(value, allowed, fieldName) {
  const normalized = String(value || 'unknown').trim() || 'unknown';
  if (!allowed.has(normalized)) {
    const error = new Error(`${fieldName} 不是有效值`);
    error.statusCode = 400;
    throw error;
  }
  return normalized;
}

function normalizeBaptized(value) {
  if (value === true || value === false || value === null || value === undefined) {
    return value ?? null;
  }
  const error = new Error('baptized 必须是 true、false 或 null');
  error.statusCode = 400;
  throw error;
}

function normalizeFaithCategory(value) {
  const raw = String(value || 'unknown').trim() || 'unknown';
  const mapped = LEGACY_FAITH_CATEGORY_MAP.get(raw) || raw;
  if (!FAITH_CATEGORIES.has(mapped)) {
    const error = new Error('faithCategory 不是有效值');
    error.statusCode = 400;
    throw error;
  }
  return mapped;
}

function normalizeDateField(value, fieldName) {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) {
    const error = new Error(`${fieldName} 必须为 YYYY-MM-DD 格式`);
    error.statusCode = 400;
    throw error;
  }
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`);
  if (
    Number.isNaN(date.getTime())
    || date.getUTCFullYear() !== Number(match[1])
    || date.getUTCMonth() + 1 !== Number(match[2])
    || date.getUTCDate() !== Number(match[3])
  ) {
    const error = new Error(`${fieldName} 无效`);
    error.statusCode = 400;
    throw error;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function normalizeEmail(value) {
  const email = normalizeText(value, 254);
  if (!email) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const error = new Error('email 格式不正确');
    error.statusCode = 400;
    throw error;
  }
  return email;
}

function buildDefaultProfile(contactId, now = new Date().toISOString()) {
  return {
    contactId,
    englishName: '',
    gender: 'unknown',
    homeAddress: '',
    email: '',
    baptized: null,
    baptizedLocation: '',
    baptizedDate: '',
    decided: null,
    decidedLocation: '',
    decidedDate: '',
    faithCategory: 'unknown',
    churchMinistry: '',
    churchStatus: 'unknown',
    birthDate: '',
    attendanceStartDate: '',
    photo: {
      fileName: null,
      mimeType: null,
      size: 0,
      updatedAt: null,
    },
    createdAt: now,
    updatedAt: now,
  };
}

function mapRuntimeProfile(row = {}) {
  const rawFaith = row.faith_category || 'unknown';
  return {
    contactId: row.contact_id,
    englishName: row.english_name || '',
    gender: row.gender || 'unknown',
    homeAddress: row.home_address || '',
    email: row.email || '',
    baptized: row.baptized === null || row.baptized === undefined ? null : Boolean(row.baptized),
    baptizedLocation: row.baptized_location || '',
    baptizedDate: row.baptized_date || '',
    decided: row.decided === null || row.decided === undefined ? null : Boolean(row.decided),
    decidedLocation: row.decided_location || '',
    decidedDate: row.decided_date || '',
    faithCategory: LEGACY_FAITH_CATEGORY_MAP.get(rawFaith) || rawFaith,
    churchMinistry: row.church_ministry || '',
    churchStatus: row.church_status || 'unknown',
    birthDate: row.birth_date || '',
    attendanceStartDate: row.attendance_start_date || '',
    photo: {
      fileName: row.photo_file_name || null,
      mimeType: row.photo_mime_type || null,
      size: Number(row.photo_size || 0),
      updatedAt: row.photo_updated_at || null,
    },
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function mapRuntimeRelationship(row = {}) {
  return {
    id: row.id,
    type: row.type,
    ...(row.type === 'spouse' ? {
      contactIdA: row.contact_id_a,
      contactIdB: row.contact_id_b,
    } : {}),
    ...(row.type === 'parent_child' ? {
      parentId: row.parent_id,
      childId: row.child_id,
    } : {}),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function profileToRuntimeParams(profile = {}) {
  const normalized = {
    ...buildDefaultProfile(profile.contactId),
    ...profile,
    photo: { ...buildDefaultProfile(profile.contactId).photo, ...(profile.photo || {}) },
  };
  return [
    normalized.contactId,
    normalized.gender,
    normalized.homeAddress,
    normalized.email,
    normalized.baptized === null || normalized.baptized === undefined ? null : (normalized.baptized ? 1 : 0),
    normalized.faithCategory,
    normalized.churchMinistry,
    normalized.churchStatus,
    normalized.photo.fileName,
    normalized.photo.mimeType,
    Number(normalized.photo.size || 0),
    normalized.photo.updatedAt,
    normalized.createdAt,
    normalized.updatedAt,
    normalized.baptizedLocation || '',
    normalized.attendanceStartDate || '',
    normalized.birthDate || '',
    normalized.englishName || '',
    normalized.decided === null || normalized.decided === undefined ? null : (normalized.decided ? 1 : 0),
    normalized.decidedLocation || '',
    normalized.baptizedDate || '',
    normalized.decidedDate || '',
  ];
}

function relationshipToRuntimeParams(relationship = {}) {
  return [
    relationship.id,
    relationship.type,
    relationship.type === 'spouse' ? relationship.contactIdA : null,
    relationship.type === 'spouse' ? relationship.contactIdB : null,
    relationship.type === 'parent_child' ? relationship.parentId : null,
    relationship.type === 'parent_child' ? relationship.childId : null,
    relationship.createdAt || null,
    relationship.updatedAt || null,
  ];
}

function normalizeProfileStore(raw = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    profiles: isPlainObject(raw?.profiles) ? raw.profiles : {},
    relationships: Array.isArray(raw?.relationships) ? raw.relationships : [],
  };
}

function readProfilesFromRuntimeDb(runtimeDb) {
  const profileRows = runtimeDb.prepare(`
    SELECT contact_id, gender, home_address, email, baptized, faith_category, church_ministry,
      church_status, photo_file_name, photo_mime_type, photo_size, photo_updated_at, created_at, updated_at,
      baptized_location, attendance_start_date, birth_date, english_name, decided, decided_location,
      baptized_date, decided_date
    FROM contact_profiles
    ORDER BY COALESCE(updated_at, created_at, '') DESC
  `).all();
  const relationshipRows = runtimeDb.prepare(`
    SELECT id, type, contact_id_a, contact_id_b, parent_id, child_id, created_at, updated_at
    FROM contact_relationships
    ORDER BY COALESCE(updated_at, created_at, '') DESC
  `).all();
  return {
    schemaVersion: SCHEMA_VERSION,
    profiles: Object.fromEntries(profileRows.map(row => [row.contact_id, mapRuntimeProfile(row)])),
    relationships: relationshipRows.map(mapRuntimeRelationship),
  };
}

function writeProfilesToRuntimeDb(runtimeDb, data = {}) {
  const store = normalizeProfileStore(data);
  const insertProfile = runtimeDb.prepare(`
    INSERT OR REPLACE INTO contact_profiles(
      contact_id, gender, home_address, email, baptized, faith_category, church_ministry, church_status,
      photo_file_name, photo_mime_type, photo_size, photo_updated_at, created_at, updated_at,
      baptized_location, attendance_start_date, birth_date, english_name, decided, decided_location,
      baptized_date, decided_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRelationship = runtimeDb.prepare(`
    INSERT OR REPLACE INTO contact_relationships(
      id, type, contact_id_a, contact_id_b, parent_id, child_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  runtimeDb.exec('BEGIN IMMEDIATE');
  try {
    runtimeDb.exec('DELETE FROM contact_profiles');
    runtimeDb.exec('DELETE FROM contact_relationships');
    for (const profile of Object.values(store.profiles)) {
      insertProfile.run(...profileToRuntimeParams(profile));
    }
    for (const relationship of store.relationships) {
      insertRelationship.run(...relationshipToRuntimeParams(relationship));
    }
    runtimeDb.exec('COMMIT');
  } catch (error) {
    runtimeDb.exec('ROLLBACK');
    throw error;
  }
}

async function migrateProfilesJsonToRuntimeDbIfNeeded(runtimeDb) {
  const applied = runtimeDb.prepare('SELECT 1 as ok FROM __migrations WHERE id = ?').get(CONTACT_PROFILES_MIGRATION_ID);
  if (applied?.ok) return;

  try {
    const raw = await readJSON(CONTACT_PROFILES_FILE, { useCache: false, defaultValue: null });
    if (raw) {
      writeProfilesToRuntimeDb(runtimeDb, normalizeProfileStore(raw));
    }
  } catch {
    // 忽略旧 JSON 迁移失败，保持 SQLite 空表可用
  }

  runtimeDb.prepare('INSERT OR REPLACE INTO __migrations(id, applied_at) VALUES (?, ?)')
    .run(CONTACT_PROFILES_MIGRATION_ID, new Date().toISOString());
}

function normalizeProfilePayload(payload = {}) {
  if (!isPlainObject(payload)) {
    const error = new Error('联系人详情必须是对象');
    error.statusCode = 400;
    throw error;
  }

  const normalized = {};
  if ('englishName' in payload) normalized.englishName = normalizeText(payload.englishName, 100);
  if ('gender' in payload) normalized.gender = normalizeEnum(payload.gender, GENDERS, 'gender');
  if ('homeAddress' in payload) normalized.homeAddress = normalizeText(payload.homeAddress, 500);
  if ('email' in payload) normalized.email = normalizeEmail(payload.email);
  if ('baptized' in payload) normalized.baptized = normalizeBaptized(payload.baptized);
  if ('baptizedLocation' in payload) normalized.baptizedLocation = normalizeText(payload.baptizedLocation, 200);
  if ('baptizedDate' in payload) normalized.baptizedDate = normalizeDateField(payload.baptizedDate, 'baptizedDate');
  if ('decided' in payload) normalized.decided = normalizeBaptized(payload.decided);
  if ('decidedLocation' in payload) normalized.decidedLocation = normalizeText(payload.decidedLocation, 200);
  if ('decidedDate' in payload) normalized.decidedDate = normalizeDateField(payload.decidedDate, 'decidedDate');
  if ('faithCategory' in payload) normalized.faithCategory = normalizeFaithCategory(payload.faithCategory);
  if ('churchMinistry' in payload) normalized.churchMinistry = normalizeText(payload.churchMinistry, 200);
  if ('churchStatus' in payload) normalized.churchStatus = normalizeEnum(payload.churchStatus, CHURCH_STATUSES, 'churchStatus');
  if ('birthDate' in payload) normalized.birthDate = normalizeDateField(payload.birthDate, 'birthDate');
  if ('attendanceStartDate' in payload) normalized.attendanceStartDate = normalizeDateField(payload.attendanceStartDate, 'attendanceStartDate');
  return normalized;
}

async function readProfiles() {
  const runtimeDb = await openRuntimeDb();
  if (runtimeDb) return readProfilesFromRuntimeDb(runtimeDb);

  const data = await readJSON(CONTACT_PROFILES_FILE, { defaultValue: createEmptyStore() });
  return normalizeProfileStore(data);
}

async function writeProfiles(data) {
  const runtimeDb = await openRuntimeDb();
  if (runtimeDb) {
    writeProfilesToRuntimeDb(runtimeDb, data);
    return;
  }

  await writeJSON(CONTACT_PROFILES_FILE, normalizeProfileStore(data));
}

async function getProfile(contactId) {
  const id = String(contactId || '').trim();
  const data = await readProfiles();
  return data.profiles[id] || buildDefaultProfile(id);
}

async function upsertProfile(contactId, payload = {}, options = {}) {
  const id = String(contactId || '').trim();
  if (!id) {
    const error = new Error('缺少联系人 ID');
    error.statusCode = 400;
    throw error;
  }

  const data = await readProfiles();
  await maybeSnapshot(data, options.editMeta);
  const now = new Date().toISOString();
  const existing = data.profiles[id] || buildDefaultProfile(id, now);
  const normalized = normalizeProfilePayload(payload);
  const next = {
    ...existing,
    ...normalized,
    contactId: id,
    createdAt: existing.createdAt || now,
    updatedAt: now,
  };
  data.profiles[id] = next;
  await writeProfiles(data);
  return next;
}

function buildProfilesWithUpdates(store, updates = {}, now = new Date().toISOString()) {
  const data = normalizeProfileStore({
    ...store,
    profiles: { ...(store?.profiles || {}) },
    relationships: [...(store?.relationships || [])],
  });

  for (const [rawId, payload] of Object.entries(updates || {})) {
    const id = String(rawId || '').trim();
    if (!id) {
      const error = new Error('缺少联系人 ID');
      error.statusCode = 400;
      throw error;
    }
    const existing = data.profiles[id] || buildDefaultProfile(id, now);
    data.profiles[id] = {
      ...existing,
      ...normalizeProfilePayload(payload),
      contactId: id,
      createdAt: existing.createdAt || now,
      updatedAt: now,
    };
  }

  return data;
}

async function upsertProfilesBulk(updates = {}) {
  const data = await readProfiles();
  const next = buildProfilesWithUpdates(data, updates);
  await writeProfiles(next);
  return next;
}

function relationshipTouchesContact(relationship, contactId) {
  if (relationship.type === 'spouse') {
    return relationship.contactIdA === contactId || relationship.contactIdB === contactId;
  }
  if (relationship.type === 'parent_child') {
    return relationship.parentId === contactId || relationship.childId === contactId;
  }
  return false;
}

function findContact(contacts = [], contactId) {
  return contacts.find(contact => String(contact?.id || '') === String(contactId || '')) || null;
}

function relationLabel(fromGender, toGender, direction) {
  if (direction === 'spouse') return '配偶';
  if (direction === 'parent_to_child') {
    if (toGender === 'male') return '儿子';
    if (toGender === 'female') return '女儿';
    return '子女';
  }
  if (direction === 'child_to_parent') {
    if (toGender === 'male') return '父亲';
    if (toGender === 'female') return '母亲';
    return '父母';
  }
  return fromGender ? '亲属' : '亲属';
}

function contactName(contact = {}) {
  return contact.displayName || contact.pushName || contact.id || '';
}

function buildRelationView({ relationship, contactId, relatedId, relatedContact, relatedProfile, direction, derived = false, source = null }) {
  return {
    id: derived ? `derived:${relationship.id}:${contactId}:${relatedId}:${source}` : relationship.id,
    relationshipId: relationship.id,
    type: relationship.type,
    contactId,
    relatedContactId: relatedId,
    relatedContactName: contactName(relatedContact),
    label: relationLabel(null, relatedProfile?.gender || 'unknown', direction),
    direction,
    derived,
    source,
  };
}

function directRelationViews(contactId, contacts, profiles, relationships) {
  const views = [];
  for (const relationship of relationships) {
    if (!relationshipTouchesContact(relationship, contactId)) continue;

    if (relationship.type === 'spouse') {
      const relatedId = relationship.contactIdA === contactId ? relationship.contactIdB : relationship.contactIdA;
      const relatedContact = findContact(contacts, relatedId);
      if (!relatedContact) continue;
      views.push(buildRelationView({
        relationship,
        contactId,
        relatedId,
        relatedContact,
        relatedProfile: profiles[relatedId],
        direction: 'spouse',
      }));
      continue;
    }

    if (relationship.type === 'parent_child') {
      const isParent = relationship.parentId === contactId;
      const relatedId = isParent ? relationship.childId : relationship.parentId;
      const relatedContact = findContact(contacts, relatedId);
      if (!relatedContact) continue;
      views.push(buildRelationView({
        relationship,
        contactId,
        relatedId,
        relatedContact,
        relatedProfile: profiles[relatedId],
        direction: isParent ? 'parent_to_child' : 'child_to_parent',
      }));
    }
  }
  return views;
}

function derivedRelationViews(contactId, contacts, profiles, relationships) {
  const views = [];
  const spouses = relationships
    .filter(relationship => relationship.type === 'spouse')
    .map(relationship => ({
      relationship,
      a: relationship.contactIdA,
      b: relationship.contactIdB,
    }));

  const parentChild = relationships.filter(relationship => relationship.type === 'parent_child');

  for (const spouse of spouses) {
    const spouseOfContact = spouse.a === contactId ? spouse.b : spouse.b === contactId ? spouse.a : null;
    if (spouseOfContact) {
      for (const relationship of parentChild.filter(item => item.parentId === spouseOfContact)) {
        const relatedContact = findContact(contacts, relationship.childId);
        if (!relatedContact) continue;
        views.push(buildRelationView({
          relationship,
          contactId,
          relatedId: relationship.childId,
          relatedContact,
          relatedProfile: profiles[relationship.childId],
          direction: 'parent_to_child',
          derived: true,
          source: 'spouse_of_parent',
        }));
      }
    }

    for (const relationship of parentChild.filter(item => item.childId === contactId)) {
      const spouseParentId = relationship.parentId === spouse.a ? spouse.b : relationship.parentId === spouse.b ? spouse.a : null;
      if (!spouseParentId) continue;
      const relatedContact = findContact(contacts, spouseParentId);
      if (!relatedContact) continue;
      views.push(buildRelationView({
        relationship,
        contactId,
        relatedId: spouseParentId,
        relatedContact,
        relatedProfile: profiles[spouseParentId],
        direction: 'child_to_parent',
        derived: true,
        source: 'spouse_of_parent',
      }));
    }
  }

  const seen = new Set();
  return views.filter(view => {
    const key = `${view.contactId}:${view.relatedContactId}:${view.direction}:${view.source}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function getContactProfileBundle(contactId, contacts = []) {
  const id = String(contactId || '').trim();
  const data = await readProfiles();
  const profile = data.profiles[id] || buildDefaultProfile(id);
  const directRelationships = directRelationViews(id, contacts, data.profiles, data.relationships);
  const derivedRelationships = derivedRelationViews(id, contacts, data.profiles, data.relationships)
    .filter(derived => !directRelationships.some(direct => direct.relatedContactId === derived.relatedContactId && direct.direction === derived.direction));
  return { profile, relationships: [...directRelationships, ...derivedRelationships] };
}

function normalizeRelationshipPayload(contactId, payload = {}) {
  const relatedContactId = String(payload.relatedContactId || '').trim();
  const type = String(payload.type || '').trim();
  if (!relatedContactId) {
    const error = new Error('缺少 relatedContactId');
    error.statusCode = 400;
    throw error;
  }
  if (relatedContactId === contactId) {
    const error = new Error('不能关联联系人自身');
    error.statusCode = 400;
    throw error;
  }
  if (!['spouse', 'parent', 'child'].includes(type)) {
    const error = new Error('关系类型不是有效值');
    error.statusCode = 400;
    throw error;
  }
  if (type === 'spouse') {
    return { type: 'spouse', contactIdA: contactId, contactIdB: relatedContactId };
  }
  if (type === 'parent') {
    return { type: 'parent_child', parentId: contactId, childId: relatedContactId };
  }
  return { type: 'parent_child', parentId: relatedContactId, childId: contactId };
}

function hasDuplicateRelationship(relationships, next) {
  return relationships.some(relationship => {
    if (relationship.type !== next.type) return false;
    if (next.type === 'spouse') {
      return new Set([relationship.contactIdA, relationship.contactIdB]).size === 2
        && relationship.contactIdA === next.contactIdA && relationship.contactIdB === next.contactIdB
        || relationship.contactIdA === next.contactIdB && relationship.contactIdB === next.contactIdA;
    }
    return relationship.parentId === next.parentId && relationship.childId === next.childId;
  });
}

function hasExistingSpouse(relationships, next) {
  if (next.type !== 'spouse') return false;
  return relationships.some(relationship => relationship.type === 'spouse'
    && [relationship.contactIdA, relationship.contactIdB].some(id => id === next.contactIdA || id === next.contactIdB));
}

function wouldCreateParentCycle(relationships, next) {
  if (next.type !== 'parent_child') return false;
  const childrenByParent = new Map();
  for (const relationship of [...relationships, next]) {
    if (relationship.type !== 'parent_child') continue;
    const children = childrenByParent.get(relationship.parentId) || [];
    children.push(relationship.childId);
    childrenByParent.set(relationship.parentId, children);
  }

  const visit = (nodeId, targetId, seen = new Set()) => {
    if (nodeId === targetId) return true;
    if (seen.has(nodeId)) return false;
    seen.add(nodeId);
    return (childrenByParent.get(nodeId) || []).some(childId => visit(childId, targetId, seen));
  };

  return visit(next.childId, next.parentId);
}

async function addRelationship(contactId, payload = {}, contacts = [], options = {}) {
  const id = String(contactId || '').trim();
  const next = normalizeRelationshipPayload(id, payload);
  const relatedId = next.type === 'spouse'
    ? (next.contactIdA === id ? next.contactIdB : next.contactIdA)
    : (next.parentId === id ? next.childId : next.parentId);
  if (!findContact(contacts, id) || !findContact(contacts, relatedId)) {
    const error = new Error('联系人不存在');
    error.statusCode = 404;
    throw error;
  }

  const data = await readProfiles();
  if (hasDuplicateRelationship(data.relationships, next)) {
    const error = new Error('关系已存在');
    error.statusCode = 409;
    throw error;
  }
  if (hasExistingSpouse(data.relationships, next)) {
    const error = new Error('联系人已存在配偶关系');
    error.statusCode = 409;
    throw error;
  }
  if (wouldCreateParentCycle(data.relationships, next)) {
    const error = new Error('父母子女关系不能形成循环');
    error.statusCode = 400;
    throw error;
  }

  await maybeSnapshot(data, options.editMeta);
  const now = new Date().toISOString();
  const relationship = { id: `rel_${crypto.randomUUID()}`, ...next, createdAt: now, updatedAt: now };
  data.relationships.push(relationship);
  await writeProfiles(data);
  return relationship;
}

async function deleteRelationship(contactId, relationshipId, options = {}) {
  const data = await readProfiles();
  const before = data.relationships.length;
  const next = data.relationships.filter(relationship => !(relationship.id === relationshipId && relationshipTouchesContact(relationship, contactId)));
  if (next.length === before) return null;
  await maybeSnapshot(data, options.editMeta);
  data.relationships = next;
  await writeProfiles(data);
  return { success: true };
}

async function maybeSnapshot(data, editMeta) {
  if (!editMeta) return;
  await snapshotContactProfilesForEdit({
    role: editMeta.role,
    contactId: editMeta.contactId,
    action: editMeta.action,
    data,
  });
}

async function restoreProfilesFromSnapshot(snapshotData, editMeta) {
  const before = await readProfiles();
  await snapshotContactProfilesForEdit({
    role: editMeta?.role,
    contactId: editMeta?.contactId || 'pre-restore',
    action: editMeta?.action || 'pre-restore',
    data: before,
  });
  const normalized = normalizeProfileStore(snapshotData);
  await writeProfiles(normalized);
  return {
    profileCount: Object.keys(normalized.profiles).length,
    relationshipCount: normalized.relationships.length,
  };
}

function photoExtension(mimeType) {
  return PHOTO_MIME_EXTENSIONS.get(String(mimeType || '').toLowerCase()) || null;
}

function assertPhotoBuffer(buffer, mimeType) {
  const ext = photoExtension(mimeType);
  if (!ext) {
    const error = new Error('仅支持 JPG、PNG 或 WebP 图片');
    error.statusCode = 400;
    throw error;
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const error = new Error('照片内容不能为空');
    error.statusCode = 400;
    throw error;
  }
  if (buffer.length > MAX_PHOTO_BYTES) {
    const error = new Error('照片不能超过 2MB');
    error.statusCode = 400;
    throw error;
  }

  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp = buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
  if ((ext === 'jpg' && !isJpeg) || (ext === 'png' && !isPng) || (ext === 'webp' && !isWebp)) {
    const error = new Error('照片内容与格式不匹配');
    error.statusCode = 400;
    throw error;
  }
  return ext;
}

async function saveContactPhoto(contactId, buffer, mimeType) {
  const id = String(contactId || '').trim();
  const ext = assertPhotoBuffer(buffer, mimeType);
  await fs.mkdir(CONTACT_PHOTOS_DIR, { recursive: true });

  for (const previousExt of PHOTO_MIME_EXTENSIONS.values()) {
    await fs.rm(path.join(CONTACT_PHOTOS_DIR, `${id}.${previousExt}`), { force: true });
  }

  const fileName = `${id}.${ext}`;
  await fs.writeFile(path.join(CONTACT_PHOTOS_DIR, fileName), buffer);
  const now = new Date().toISOString();
  const profile = await upsertProfile(id, {
    photo: undefined,
  });
  const data = await readProfiles();
  data.profiles[id] = {
    ...profile,
    photo: {
      fileName,
      mimeType,
      size: buffer.length,
      updatedAt: now,
    },
    updatedAt: now,
  };
  await writeProfiles(data);
  return data.profiles[id].photo;
}

async function getContactPhoto(contactId) {
  const profile = await getProfile(contactId);
  if (!profile.photo?.fileName) return null;
  const filePath = path.join(CONTACT_PHOTOS_DIR, profile.photo.fileName);
  try {
    const buffer = await fs.readFile(filePath);
    return { buffer, mimeType: profile.photo.mimeType || 'application/octet-stream' };
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function deleteContactPhoto(contactId) {
  const id = String(contactId || '').trim();
  const profile = await getProfile(id);
  if (profile.photo?.fileName) {
    await fs.rm(path.join(CONTACT_PHOTOS_DIR, profile.photo.fileName), { force: true });
  }
  const data = await readProfiles();
  const existing = data.profiles[id] || buildDefaultProfile(id);
  data.profiles[id] = {
    ...existing,
    photo: { fileName: null, mimeType: null, size: 0, updatedAt: null },
    updatedAt: new Date().toISOString(),
  };
  await writeProfiles(data);
  return data.profiles[id].photo;
}

export {
  CONTACT_PROFILES_FILE,
  CONTACT_PHOTOS_DIR,
  MAX_PHOTO_BYTES,
  readProfiles,
  writeProfiles,
  getProfile,
  upsertProfile,
  upsertProfilesBulk,
  buildProfilesWithUpdates,
  getContactProfileBundle,
  addRelationship,
  deleteRelationship,
  saveContactPhoto,
  getContactPhoto,
  deleteContactPhoto,
  restoreProfilesFromSnapshot,
};
