import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { requireAdminAuth } from '../middleware/auth.js';
import { JSON_NO_CHANGE, updateJSON } from '../data-store.js';
import { NEW_DEVOTIONAL_USER_DEFAULT_STATE } from '../domain/checkin/reading-state-defaults.js';
import { ensureContactForWhatsappIdentity, linkReadingUserToContact } from '../services/contacts/reading-user-link-service.js';

const filePath = () => path.resolve(process.env.DATA_DIR || 'data', 'muse-onboarding-requests.json');
async function updateRequests(mutator) {
  return updateJSON(filePath(), current => mutator(Array.isArray(current) ? current : []), { defaultValue: [], mode: 0o600, useCache: false });
}
async function readRequests() {
  try { return JSON.parse(await fs.readFile(filePath(), 'utf8')); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
}

export async function approveOnboardingRequest({ db, id, reviewer, onLinkUser = async () => {} }) {
  let claimed;
  await updateRequests(list => {
    const item = list.find(row => row.id === id);
    if (!item || item.status !== 'pending') return JSON_NO_CHANGE;
    item.status = 'approving';
    claimed = { ...item };
    return list;
  });
  if (!claimed) return { statusCode: 409, body: { success: false, code: 'REQUEST_NOT_PENDING' } };

  let createdUser = null;
  try {
    const users = await db.getUsers();
    if (users.some(user => user.name.trim().toLocaleLowerCase('zh-CN') === claimed.name.trim().toLocaleLowerCase('zh-CN'))) {
      await updateRequests(list => { const item = list.find(row => row.id === claimed.id); if (item?.status === 'approving') item.status = 'pending'; return list; });
      return { statusCode: 409, body: { success: false, code: 'DUPLICATE_USER' } };
    }
    const digits = String(claimed.phone || '').replace(/\D/g, '');
    const whatsappId = claimed.whatsappJid || claimed.whatsappLid || (digits ? `${digits}@s.whatsapp.net` : '');
    if (whatsappId) {
      const existingContact = await db.findContactByJid(whatsappId);
      if (existingContact && Array.isArray(existingContact.linkedUserIds) && existingContact.linkedUserIds.length > 0) {
        await updateRequests(list => { const item = list.find(row => row.id === claimed.id); if (item?.status === 'approving') item.status = 'pending'; return list; });
        return { statusCode: 409, body: { success: false, code: 'CONTACT_ALREADY_LINKED' } };
      }
    }
    createdUser = await db.addUser({ name: claimed.name, primaryGroupId: claimed.groupId, ...NEW_DEVOTIONAL_USER_DEFAULT_STATE, createdAt: new Date().toISOString() });
    if (whatsappId) {
      const ensured = await ensureContactForWhatsappIdentity({ db, whatsappId, user: createdUser, phone: claimed.phone, source: 'muse_onboarding' });
      if (!ensured?.success || !ensured.contact?.id) throw new Error('CONTACT_ENSURE_FAILED');
      const linked = await linkReadingUserToContact({ db, contactId: ensured.contact.id, userId: createdUser.id, defaultGroupId: claimed.groupId });
      if (!linked?.success) throw new Error('CONTACT_LINK_FAILED');
      await onLinkUser({ user: linked.user || createdUser });
    }
    await updateRequests(list => {
      const item = list.find(row => row.id === claimed.id);
      if (!item || item.status !== 'approving') return JSON_NO_CHANGE;
      item.status = 'approved'; item.reviewedAt = new Date().toISOString();
      item.reviewedBy = reviewer; item.createdUserId = createdUser.id;
      return list;
    });
    return { statusCode: 200, body: { success: true, requestId: claimed.id, user: { id: createdUser.id, name: createdUser.name, primaryGroupId: createdUser.primaryGroupId } } };
  } catch {
    if (createdUser) {
      await updateRequests(list => {
        const item = list.find(row => row.id === claimed.id);
        if (!item || item.status !== 'approving') return JSON_NO_CHANGE;
        item.status = 'approved_link_failed'; item.reviewedAt = new Date().toISOString();
        item.reviewedBy = reviewer; item.createdUserId = createdUser.id;
        return list;
      }).catch(() => {});
      return { statusCode: 500, body: { success: false, code: 'LINK_FAILED_USER_CREATED', createdUserId: createdUser.id } };
    }
    await updateRequests(list => { const item = list.find(row => row.id === claimed.id); if (item?.status === 'approving') item.status = 'pending'; return list; }).catch(() => {});
    return { statusCode: 500, body: { success: false, code: 'APPROVAL_FAILED' } };
  }
}

export async function rejectOnboardingRequest({ id, reviewer, reason = '' }) {
  let rejected = false;
  await updateRequests(list => {
    const item = list.find(row => row.id === id);
    if (!item || item.status !== 'pending') return JSON_NO_CHANGE;
    item.status = 'rejected'; item.reviewedAt = new Date().toISOString();
    item.reviewedBy = reviewer; item.rejectReason = String(reason || '').slice(0, 200);
    rejected = true; return list;
  });
  return rejected
    ? { statusCode: 200, body: { success: true } }
    : { statusCode: 409, body: { success: false, code: 'REQUEST_NOT_PENDING' } };
}

export function buildMuseOnboardingAdminRouter({ db, onLinkUser = async () => {} }) {
  const router = Router();
  router.get('/', requireAdminAuth, async (req, res) => {
    const status = req.query.status;
    const list = await readRequests();
    return res.json({ success: true, requests: list.filter(item => !status || item.status === status) });
  });
  router.post('/:id/approve', requireAdminAuth, async (req, res) => {
    const result = await approveOnboardingRequest({
      db,
      id: req.params.id,
      reviewer: req.admin?.name || req.admin?.id,
      onLinkUser,
    });
    return res.status(result.statusCode).json(result.body);
  });
  router.post('/:id/reject', requireAdminAuth, async (req, res) => {
    const result = await rejectOnboardingRequest({
      id: req.params.id,
      reviewer: req.admin?.name || req.admin?.id,
      reason: req.body?.reason,
    });
    return res.status(result.statusCode).json(result.body);
  });
  return router;
}
