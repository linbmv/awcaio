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

export function buildMuseOnboardingAdminRouter({ db, onLinkUser = async () => {} }) {
  const router = Router();
  router.get('/', requireAdminAuth, async (req, res) => {
    const status = req.query.status;
    const list = await readRequests();
    return res.json({ success: true, requests: list.filter(item => !status || item.status === status) });
  });
  router.post('/:id/approve', requireAdminAuth, async (req, res) => {
    let claimed;
    await updateRequests(list => {
      const item = list.find(row => row.id === req.params.id);
      if (!item || item.status !== 'pending') return JSON_NO_CHANGE;
      item.status = 'approving'; claimed = { ...item }; return list;
    });
    if (!claimed) return res.status(409).json({ success: false, code: 'REQUEST_NOT_PENDING' });
    try {
      const users = await db.getUsers();
      if (users.some(user => user.name.trim().toLocaleLowerCase('zh-CN') === claimed.name.trim().toLocaleLowerCase('zh-CN'))) {
        await updateRequests(list => { const item = list.find(row => row.id === claimed.id); if (item?.status === 'approving') item.status = 'pending'; return list; });
        return res.status(409).json({ success: false, code: 'DUPLICATE_USER' });
      }
      const user = await db.addUser({ name: claimed.name, primaryGroupId: claimed.groupId, ...NEW_DEVOTIONAL_USER_DEFAULT_STATE, createdAt: new Date().toISOString() });
      if (claimed.whatsappJid || claimed.whatsappLid || claimed.phone) {
        const digits = String(claimed.phone || '').replace(/\D/g, '');
        const whatsappId = claimed.whatsappJid || claimed.whatsappLid || (digits ? `${digits}@s.whatsapp.net` : '');
        const ensured = await ensureContactForWhatsappIdentity({ db, whatsappId, user, phone: claimed.phone, source: 'muse_onboarding' });
        if (ensured?.success && ensured.contact?.id) {
          const linked = await linkReadingUserToContact({ db, contactId: ensured.contact.id, userId: user.id, defaultGroupId: claimed.groupId });
          await onLinkUser({ user: linked?.user || user });
        }
      }
      await updateRequests(list => { const item = list.find(row => row.id === claimed.id); if (!item || item.status !== 'approving') return JSON_NO_CHANGE; item.status = 'approved'; item.reviewedAt = new Date().toISOString(); item.reviewedBy = req.admin?.name || req.admin?.id; item.createdUserId = user.id; return list; });
      return res.json({ success: true, requestId: claimed.id, user: { id: user.id, name: user.name, primaryGroupId: user.primaryGroupId } });
    } catch {
      await updateRequests(list => { const item = list.find(row => row.id === claimed.id); if (item?.status === 'approving') item.status = 'pending'; return list; }).catch(() => {});
      return res.status(500).json({ success: false, code: 'APPROVAL_FAILED' });
    }
  });
  router.post('/:id/reject', requireAdminAuth, async (req, res) => {
    let rejected = false;
    await updateRequests(list => { const item = list.find(row => row.id === req.params.id); if (!item || item.status !== 'pending') return JSON_NO_CHANGE; item.status = 'rejected'; item.reviewedAt = new Date().toISOString(); item.reviewedBy = req.admin?.name || req.admin?.id; item.rejectReason = String(req.body?.reason || '').slice(0, 200); rejected = true; return list; });
    return rejected ? res.json({ success: true }) : res.status(409).json({ success: false, code: 'REQUEST_NOT_PENDING' });
  });
  return router;
}
