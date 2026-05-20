import { Router } from 'express';
import { AUTH_ROLES, requireDirectoryAuth, requireAssistantAuth } from '../middleware/auth.js';
import {
  addRelationship,
  deleteRelationship,
  getContactPhoto,
  getContactProfileBundle,
  upsertProfile,
  restoreProfilesFromSnapshot,
} from '../repositories/contact-profiles-repository.js';
import { listDirectoryEditSnapshots } from '../backup-manager.js';

function canEditDirectory(role) {
  return [AUTH_ROLES.ADMIN, AUTH_ROLES.ASSISTANT, AUTH_ROLES.DIRECTORY_FULL].includes(role);
}

function canViewFullDirectory(role) {
  return canEditDirectory(role);
}

function directoryAccess(role) {
  return canEditDirectory(role) ? 'editor' : 'public';
}

function isNumericName(value) {
  return /^\d+$/.test(String(value || '').trim());
}

function bestDirectoryName(contact = {}) {
  if (contact.displayName && !isNumericName(contact.displayName)) return contact.displayName;
  if (contact.pushName && !isNumericName(contact.pushName)) return contact.pushName;
  return contact.displayName || contact.pushName || contact.id || '';
}

function normalizePage(value, fallback) {
  const next = Number(value);
  return Number.isInteger(next) && next > 0 ? next : fallback;
}

function normalizeDirectoryGroupId(value) {
  return String(value || '').trim();
}

function normalizeDisplayValue(value) {
  return String(value || '').trim();
}

function uniqueDisplayValues(values = []) {
  return [...new Set(values.map(normalizeDisplayValue).filter(Boolean))];
}

function phoneNumber(item = {}) {
  return normalizeDisplayValue(item?.number);
}

function phoneLabel(item = {}) {
  return normalizeDisplayValue(item?.label).toLowerCase();
}

function isHomePhoneLabel(label = '') {
  return /住宅|家庭|家用|home|house|residential/.test(label);
}

function isInternalIdentityPhone(item = {}) {
  return /whatsapp\s*id|jid|lid|群|group/.test(phoneLabel(item));
}

function firstPhoneByLabel(contact = {}, pattern) {
  return (contact.phones || [])
    .filter(item => pattern.test(phoneLabel(item)))
    .map(phoneNumber)
    .find(Boolean) || '';
}

function displayValueFromJid(jid = '') {
  const raw = normalizeDisplayValue(jid);
  if (!raw.includes('@')) return raw;
  const [local, domain] = raw.split('@');
  if (!['s.whatsapp.net', 'c.us'].includes(domain)) return '';
  return normalizeDisplayValue(local.split(':')[0]).replace(/\D/g, '');
}

function resolveMobilePhoneDisplay(contact = {}) {
  const phones = (contact.phones || [])
    .filter(item => !isHomePhoneLabel(phoneLabel(item)) && !isInternalIdentityPhone(item));
  const labelled = phones.find(item => /whatsapp|wa|手机|mobile|cell/.test(phoneLabel(item)));
  const primary = phones.find(item => item?.isPrimary);
  return phoneNumber(labelled || primary || phones[0]);
}

function resolveWhatsappDisplay(contact = {}) {
  const phone = resolveMobilePhoneDisplay(contact);
  if (phone) return phone;
  return uniqueDisplayValues((contact.whatsappJids || []).map(item => displayValueFromJid(item?.jid)))[0] || '';
}

function resolveHomePhoneDisplay(contact = {}) {
  return firstPhoneByLabel(contact, /住宅|家庭|家用|home|house|residential/);
}

function buildPhoneEntry(number, label, isPrimary) {
  const value = normalizeDisplayValue(number);
  return value ? { number: value, label, isPrimary } : null;
}

function phoneMatchesMobileLabel(item = {}) {
  return /whatsapp|wa|手机|mobile|cell/.test(phoneLabel(item));
}

function buildDirectoryPhones(contact = {}, body = {}) {
  const existing = Array.isArray(contact.phones) ? contact.phones : [];
  const internal = existing.filter(isInternalIdentityPhone);
  const publicPhones = existing.filter(item => !isInternalIdentityPhone(item));
  const currentMobile = publicPhones.find(phoneMatchesMobileLabel)
    || publicPhones.find(item => item?.isPrimary && !isHomePhoneLabel(phoneLabel(item)))
    || publicPhones.find(item => !isHomePhoneLabel(phoneLabel(item)));
  const currentHome = publicPhones.find(item => isHomePhoneLabel(phoneLabel(item)));
  const mobileValue = 'whatsapp' in body ? body.whatsapp : currentMobile?.number;
  const homeValue = 'homePhone' in body ? body.homePhone : currentHome?.number;
  const extra = publicPhones.filter(item => item !== currentMobile && item !== currentHome);
  return [
    ...internal,
    buildPhoneEntry(mobileValue, currentMobile?.label || '手机', true),
    buildPhoneEntry(homeValue, currentHome?.label || '住宅', false),
    ...extra,
  ].filter(Boolean);
}

function normalizeGroupText(value) {
  if (Array.isArray(value)) return value;
  return String(value || '').split(/[，,;；\n]/);
}

function buildDirectoryContactUpdates(contact = {}, body = {}) {
  const updates = {};
  if ('whatsapp' in body || 'homePhone' in body) {
    updates.phones = buildDirectoryPhones(contact, body);
  }
  if ('directoryGroupIds' in body) {
    updates.directoryGroupIds = [...new Set(
      normalizeGroupText(body.directoryGroupIds)
        .map(item => normalizeDisplayValue(item))
        .filter(Boolean)
    )];
  }
  return updates;
}

function contactMethodProjection(contact = {}, profile = {}) {
  return {
    whatsapp: resolveWhatsappDisplay(contact),
    homePhone: resolveHomePhoneDisplay(contact),
    homeAddress: normalizeDisplayValue(profile.homeAddress),
  };
}

function isDirectoryVisible(contact = {}, role) {
  if (contact.archiveStatus === 'archived') return false;
  const visibility = contact.directoryVisibility || 'full';
  if (visibility === 'hidden') return false;
  if (visibility === 'public') return true;
  if (visibility === 'full') return canViewFullDirectory(role);
  return canViewFullDirectory(role);
}

function matchesDirectoryFilters(contact = {}, profile = {}, query = {}) {
  const q = String(query.q || '').trim().toLowerCase();
  const groupId = normalizeDirectoryGroupId(query.groupId);

  if (groupId && !(contact.directoryGroupIds || []).includes(groupId)) return false;
  if (!q) return true;

  return [
    bestDirectoryName(contact),
    contact.directorySortName,
    profile.faithCategory,
    profile.churchStatus,
    profile.churchMinistry,
  ].some(value => String(value || '').toLowerCase().includes(q));
}

function publicProfileProjection(contact = {}, profile = {}) {
  const photoUpdatedAt = profile.photo?.updatedAt || null;
  return {
    id: contact.id,
    displayName: bestDirectoryName(contact),
    directoryGroupIds: contact.directoryGroupIds || [],
    faithCategory: profile.faithCategory || 'unknown',
    churchStatus: profile.churchStatus || 'unknown',
    photo: {
      hasPhoto: Boolean(profile.photo?.fileName),
      updatedAt: photoUpdatedAt,
      url: profile.photo?.fileName ? `/api/directory/contacts/${encodeURIComponent(contact.id)}/photo${photoUpdatedAt ? `?v=${encodeURIComponent(photoUpdatedAt)}` : ''}` : null,
    },
  };
}

function fullProfileProjection(contact = {}, profile = {}, relationships = []) {
  return {
    ...publicProfileProjection(contact, profile),
    ...contactMethodProjection(contact, profile),
    englishName: profile.englishName || '',
    gender: profile.gender || 'unknown',
    homeAddress: profile.homeAddress || '',
    email: profile.email || '',
    birthDate: profile.birthDate || '',
    baptized: profile.baptized ?? null,
    baptizedLocation: profile.baptizedLocation || '',
    baptizedDate: profile.baptizedDate || '',
    decided: profile.decided ?? null,
    decidedLocation: profile.decidedLocation || '',
    decidedDate: profile.decidedDate || '',
    churchMinistry: profile.churchMinistry || '',
    attendanceStartDate: profile.attendanceStartDate || '',
    relationships: relationships.map(item => ({
      id: item.id,
      relationshipId: item.relationshipId,
      type: item.type,
      relatedContactId: item.relatedContactId,
      relatedContactName: item.relatedContactName,
      label: item.label,
      direction: item.direction,
      derived: Boolean(item.derived),
    })),
  };
}

function profileProjectionForRole(role, contact = {}, profile = {}, relationships = []) {
  if (canViewFullDirectory(role)) {
    return fullProfileProjection(contact, profile, relationships);
  }
  return publicProfileProjection(contact, profile);
}

function sortDirectoryContacts(items = []) {
  return [...items].sort((a, b) => {
    const aKey = a.contact.directorySortName || bestDirectoryName(a.contact);
    const bKey = b.contact.directorySortName || bestDirectoryName(b.contact);
    return aKey.localeCompare(bKey, 'zh-CN');
  });
}

async function readDirectoryItems(db, req) {
  const contactsData = await db.readContacts();
  const contacts = Array.isArray(contactsData?.contacts) ? contactsData.contacts : [];
  const items = [];

  for (const contact of contacts) {
    if (!isDirectoryVisible(contact, req.admin?.role)) continue;
    const bundle = await getContactProfileBundle(contact.id, contacts);
    if (!matchesDirectoryFilters(contact, bundle.profile, req.query)) continue;
    items.push({ contact, profile: bundle.profile, relationships: bundle.relationships });
  }

  return sortDirectoryContacts(items);
}

async function listDirectoryContacts(db) {
  const data = await db.readContacts();
  return Array.isArray(data?.contacts) ? data.contacts : [];
}

function requireDirectoryEditor(req, res) {
  if (canEditDirectory(req.admin?.role)) return true;
  res.status(403).json({ error: '无权限编辑联系人' });
  return false;
}

export function buildDirectoryRouter({ db }) {
  const router = Router();

  router.get('/contacts', requireDirectoryAuth, async (req, res) => {
    try {
      const page = normalizePage(req.query.page, 1);
      const pageSize = Math.min(normalizePage(req.query.pageSize, 48), 100);
      const items = await readDirectoryItems(db, req);
      const start = (page - 1) * pageSize;
      const role = req.admin?.role;
      res.json({
        contacts: items.slice(start, start + pageSize).map(item => (
          profileProjectionForRole(role, item.contact, item.profile, item.relationships)
        )),
        total: items.length,
        page,
        pageSize,
        access: directoryAccess(role),
      });
    } catch (error) {
      res.status(500).json({ error: '获取联系人名册失败', message: error.message });
    }
  });

  router.get('/contacts/:id', requireDirectoryAuth, async (req, res) => {
    try {
      const contact = await db.getContactById(req.params.id);
      if (!contact || !isDirectoryVisible(contact, req.admin?.role)) {
        return res.status(404).json({ error: '联系人不存在' });
      }
      const contactsData = await db.readContacts();
      const contacts = Array.isArray(contactsData?.contacts) ? contactsData.contacts : [];
      const bundle = await getContactProfileBundle(req.params.id, contacts);
      const role = req.admin?.role;
      res.json({
        contact: profileProjectionForRole(role, contact, bundle.profile, bundle.relationships),
        access: directoryAccess(role),
      });
    } catch (error) {
      res.status(500).json({ error: '获取联系人详情失败', message: error.message });
    }
  });

  router.put('/contacts/:id', requireDirectoryAuth, async (req, res) => {
    try {
      if (!requireDirectoryEditor(req, res)) return;
      const contact = await db.getContactById(req.params.id);
      if (!contact || !isDirectoryVisible(contact, req.admin?.role)) {
        return res.status(404).json({ error: '联系人不存在' });
      }
      const body = req.body || {};
      const contactUpdates = buildDirectoryContactUpdates(contact, body);
      if (Object.keys(contactUpdates).length > 0) {
        await db.updateContact(req.params.id, contactUpdates);
      }
      await upsertProfile(req.params.id, body.profile || {}, {
        editMeta: { role: req.admin?.role, contactId: req.params.id, action: 'put-contact' }
      });
      const contactsData = await db.readContacts();
      const contacts = Array.isArray(contactsData?.contacts) ? contactsData.contacts : [];
      const updated = contacts.find(item => item.id === req.params.id) || await db.getContactById(req.params.id);
      const bundle = await getContactProfileBundle(req.params.id, contacts);
      res.json({ contact: fullProfileProjection(updated, bundle.profile, bundle.relationships), access: directoryAccess(req.admin?.role) });
    } catch (error) {
      const status = Number(error?.statusCode || error?.status || 500);
      res.status(status).json({ error: status >= 500 ? '保存联系人失败' : error.message, message: error.message });
    }
  });

  router.post('/contacts/:id/relationships', requireDirectoryAuth, async (req, res) => {
    try {
      if (!requireDirectoryEditor(req, res)) return;
      const contact = await db.getContactById(req.params.id);
      if (!contact || !isDirectoryVisible(contact, req.admin?.role)) {
        return res.status(404).json({ error: '联系人不存在' });
      }
      const contacts = await listDirectoryContacts(db);
      const visibleContacts = contacts.filter(item => isDirectoryVisible(item, req.admin?.role));
      const relationship = await addRelationship(req.params.id, req.body || {}, visibleContacts, {
        editMeta: { role: req.admin?.role, contactId: req.params.id, action: 'add-relationship' }
      });
      const bundle = await getContactProfileBundle(req.params.id, visibleContacts);
      res.status(201).json({ relationship, relationships: bundle.relationships });
    } catch (error) {
      const status = Number(error?.statusCode || error?.status || 500);
      res.status(status).json({ error: status >= 500 ? '新增联系人关系失败' : error.message, message: error.message });
    }
  });

  router.delete('/contacts/:id/relationships/:relationshipId', requireDirectoryAuth, async (req, res) => {
    try {
      if (!requireDirectoryEditor(req, res)) return;
      const contact = await db.getContactById(req.params.id);
      if (!contact || !isDirectoryVisible(contact, req.admin?.role)) {
        return res.status(404).json({ error: '联系人不存在' });
      }
      const result = await deleteRelationship(req.params.id, req.params.relationshipId, {
        editMeta: { role: req.admin?.role, contactId: req.params.id, action: 'delete-relationship' }
      });
      if (!result) return res.status(404).json({ error: '联系人关系不存在' });
      res.json(result);
    } catch (error) {
      const status = Number(error?.statusCode || error?.status || 500);
      res.status(status).json({ error: status >= 500 ? '删除联系人关系失败' : error.message, message: error.message });
    }
  });

  router.get('/contacts/:id/photo', requireDirectoryAuth, async (req, res) => {
    try {
      const contact = await db.getContactById(req.params.id);
      if (!contact || !isDirectoryVisible(contact, req.admin?.role)) {
        return res.status(404).json({ error: '联系人不存在' });
      }
      const photo = await getContactPhoto(req.params.id);
      if (!photo) return res.status(404).json({ error: '联系人照片不存在' });
      res.setHeader('Content-Type', photo.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(photo.buffer);
    } catch (error) {
      res.status(500).json({ error: '获取联系人照片失败', message: error.message });
    }
  });

  router.get('/groups', requireDirectoryAuth, async (req, res) => {
    try {
      const items = await readDirectoryItems(db, req);
      const groupIds = [...new Set(items.flatMap(item => item.contact.directoryGroupIds || []))];
      res.json({ groups: groupIds.map(id => ({ id, name: id })) });
    } catch (error) {
      res.status(500).json({ error: '获取名册分组失败', message: error.message });
    }
  });

  router.get('/edit-snapshots', requireAssistantAuth, async (req, res) => {
    try {
      const result = await listDirectoryEditSnapshots({
        page: req.query.page,
        pageSize: req.query.pageSize,
        search: req.query.search,
      });
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: '获取编辑快照失败', message: error.message });
    }
  });

  router.post('/edit-snapshots/restore', requireAssistantAuth, async (req, res) => {
    try {
      const fileName = String(req.body?.fileName || '').trim();
      if (!fileName) {
        return res.status(400).json({ error: '缺少 fileName' });
      }
      const { readDirectoryEditSnapshot } = await import('../backup-manager.js');
      const snapshotData = await readDirectoryEditSnapshot(fileName);
      const summary = await restoreProfilesFromSnapshot(snapshotData, {
        role: req.admin?.role,
        contactId: 'pre-restore',
        action: `pre-restore__${fileName.replace(/\.json$/, '')}`,
      });
      res.json({ success: true, fileName, ...summary });
    } catch (error) {
      const status = Number(error?.statusCode || error?.status || 500);
      res.status(status).json({ error: status >= 500 ? '回溯失败' : error.message, message: error.message });
    }
  });

  return router;
}
