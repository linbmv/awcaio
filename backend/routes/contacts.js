import { Router } from 'express';
import { requireAssistantAuth } from '../middleware/auth.js';

/**
 * 联系人通讯录路由
 * 依赖注入：db（数据层）、getWhatsAppContacts（WhatsApp 联系人同步源）
 */
export function buildContactsRouter({ db, getWhatsAppContacts }) {
  const router = Router();

  // 列表查询（搜索 q、标签 tag、关联 linked、分页）+ 装配群组归属
  router.get('/', requireAssistantAuth, async (req, res) => {
    try {
      const { q, tag, linked, page = 1, pageSize = 50 } = req.query;
      const result = await db.getContacts({
        q, tag, linked,
        page: Number(page),
        pageSize: Number(pageSize)
      });

      // 装配群组归属：为每个联系人匹配所属群组
      const groupSnapshots = await db.listGroupMemberSnapshots();
      for (const contact of result.contacts) {
        const jids = new Set((contact.whatsappJids || []).map(j => j.jid));
        contact.groups = groupSnapshots
          .filter(g => (g.members || []).some(m => jids.has(m.jid)))
          .map(g => ({ id: g.groupId, name: g.groupName }));
      }

      res.json(result);
    } catch (error) {
      res.status(500).json({ error: '获取联系人列表失败', message: error.message });
    }
  });

  // 获取全局标签列表
  router.get('/tags', requireAssistantAuth, async (req, res) => {
    try {
      const tags = await db.getContactTags();
      res.json({ tags });
    } catch (error) {
      res.status(500).json({ error: '获取标签失败', message: error.message });
    }
  });

  // 可关联用户列表（供前端关联下拉选择）
  router.get('/linkable-users', requireAssistantAuth, async (req, res) => {
    try {
      const users = await db.getUsers();
      const linkable = users
        .map(u => ({
          id: u.id,
          name: u.name || u.username,
          linkedJid: u.whatsapp_contact_id || null
        }));
      res.json({ users: linkable });
    } catch (error) {
      res.status(500).json({ error: '获取可关联用户失败', message: error.message });
    }
  });

  // 从 WhatsApp 同步联系人
  router.post('/sync', requireAssistantAuth, async (req, res) => {
    try {
      const waContacts = await getWhatsAppContacts();
      if (!Array.isArray(waContacts)) {
        return res.status(503).json({ error: 'WhatsApp 联系人不可用' });
      }

      let created = 0;
      let updated = 0;
      let skipped = 0;

      const isNumericName = (s) => /^\d+$/.test(String(s || ''));

      for (const wa of waContacts) {
        const jid = wa.jid || wa.id;
        if (!jid) { skipped++; continue; }

        const resolvedName = (wa.name && !isNumericName(wa.name)) ? wa.name : (wa.notify || '');

        const existing = await db.findContactByJid(jid);
        if (existing) {
          // 更新：pushName 变化 或 displayName 仍是数字但新名称已可用
          const updates = {};
          if (resolvedName && resolvedName !== existing.pushName) {
            updates.pushName = resolvedName;
          }
          if (resolvedName && isNumericName(existing.displayName)) {
            updates.displayName = resolvedName;
          }
          if (Object.keys(updates).length) {
            await db.updateContact(existing.id, updates);
            updated++;
          } else {
            skipped++;
          }
        } else {
          // 新建联系人
          const phone = jid.includes('@s.whatsapp.net') ? jid.split('@')[0] : null;
          await db.addContact({
            displayName: resolvedName || jid.split('@')[0],
            pushName: resolvedName,
            phones: phone ? [{ number: phone, label: '手机', isPrimary: true }] : [],
            whatsappJids: [{ jid, source: 'sync', addedAt: new Date().toISOString() }],
            tags: [],
            note: '',
            linkedUserIds: [],
            source: 'whatsapp_sync',
          });
          created++;
        }
      }

      await db.setContactsSyncTime();
      res.json({ success: true, created, updated, skipped, total: waContacts.length });
    } catch (error) {
      res.status(500).json({ error: '同步失败', message: error.message });
    }
  });

  // 单个联系人详情
  router.get('/:id', requireAssistantAuth, async (req, res) => {
    try {
      const contact = await db.getContactById(req.params.id);
      if (!contact) return res.status(404).json({ error: '联系人不存在' });
      res.json(contact);
    } catch (error) {
      res.status(500).json({ error: '获取联系人失败', message: error.message });
    }
  });

  // 创建联系人
  router.post('/', requireAssistantAuth, async (req, res) => {
    try {
      const { displayName } = req.body;
      if (!displayName || !displayName.trim()) {
        return res.status(400).json({ error: '联系人名称不能为空' });
      }
      const contact = await db.addContact(req.body);
      res.status(201).json(contact);
    } catch (error) {
      res.status(500).json({ error: '创建联系人失败', message: error.message });
    }
  });

  // 更新联系人
  router.put('/:id', requireAssistantAuth, async (req, res) => {
    try {
      const updated = await db.updateContact(req.params.id, req.body);
      if (!updated) return res.status(404).json({ error: '联系人不存在' });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ error: '更新联系人失败', message: error.message });
    }
  });

  // 删除联系人
  router.delete('/:id', requireAssistantAuth, async (req, res) => {
    try {
      const result = await db.deleteContact(req.params.id);
      if (!result) return res.status(404).json({ error: '联系人不存在' });
      res.json({ success: true, message: '联系人已删除' });
    } catch (error) {
      res.status(500).json({ error: '删除联系人失败', message: error.message });
    }
  });

  // 关联读经用户
  router.post('/:id/link-user', requireAssistantAuth, async (req, res) => {
    try {
      const { userId } = req.body;
      if (!userId) return res.status(400).json({ error: '缺少 userId 参数' });

      const contact = await db.getContactById(req.params.id);
      if (!contact) return res.status(404).json({ error: '联系人不存在' });

      const linkedUserIds = contact.linkedUserIds || [];
      if (linkedUserIds.includes(userId)) {
        return res.json({ success: true, message: '已关联', contact });
      }

      linkedUserIds.push(userId);
      const updated = await db.updateContact(req.params.id, { linkedUserIds });

      // 双写：同步更新用户的 whatsapp_contact_id（取联系人的首个 JID）
      const primaryJid = (contact.whatsappJids || [])[0]?.jid;
      if (primaryJid) {
        await db.updateUser(userId, { whatsapp_contact_id: primaryJid });
      }

      res.json({ success: true, contact: updated });
    } catch (error) {
      res.status(500).json({ error: '关联失败', message: error.message });
    }
  });

  // 取消关联读经用户
  router.delete('/:id/link-user', requireAssistantAuth, async (req, res) => {
    try {
      const { userId } = req.body;
      if (!userId) return res.status(400).json({ error: '缺少 userId 参数' });

      const contact = await db.getContactById(req.params.id);
      if (!contact) return res.status(404).json({ error: '联系人不存在' });

      const linkedUserIds = (contact.linkedUserIds || []).filter(id => id !== userId);
      const updated = await db.updateContact(req.params.id, { linkedUserIds });

      // 双写：清除用户的 whatsapp_contact_id
      await db.updateUser(userId, { whatsapp_contact_id: null, whatsapp_phone: null });

      res.json({ success: true, contact: updated });
    } catch (error) {
      res.status(500).json({ error: '取消关联失败', message: error.message });
    }
  });

  // 合并联系人
  router.post('/:id/merge', requireAssistantAuth, async (req, res) => {
    try {
      const { sourceId } = req.body;
      if (!sourceId) return res.status(400).json({ error: '缺少 sourceId 参数' });
      if (sourceId === req.params.id) return res.status(400).json({ error: '不能与自身合并' });

      const target = await db.getContactById(req.params.id);
      const source = await db.getContactById(sourceId);
      if (!target) return res.status(404).json({ error: '目标联系人不存在' });
      if (!source) return res.status(404).json({ error: '源联系人不存在' });

      // 合并字段：phones、whatsappJids、tags、linkedUserIds 取并集，note 拼接
      const existingJids = new Set((target.whatsappJids || []).map(j => j.jid));
      const mergedJids = [
        ...(target.whatsappJids || []),
        ...(source.whatsappJids || []).filter(j => !existingJids.has(j.jid))
      ];

      const existingPhones = new Set((target.phones || []).map(p => p.number));
      const mergedPhones = [
        ...(target.phones || []),
        ...(source.phones || []).filter(p => !existingPhones.has(p.number))
      ];

      const mergedTags = [...new Set([...(target.tags || []), ...(source.tags || [])])];
      const mergedLinkedUserIds = [...new Set([...(target.linkedUserIds || []), ...(source.linkedUserIds || [])])];

      const mergedNote = [target.note, source.note].filter(Boolean).join('\n');

      const updated = await db.updateContact(req.params.id, {
        whatsappJids: mergedJids,
        phones: mergedPhones,
        tags: mergedTags,
        linkedUserIds: mergedLinkedUserIds,
        note: mergedNote,
      });

      // 删除源联系人
      await db.deleteContact(sourceId);

      res.json({ success: true, contact: updated, mergedFrom: sourceId });
    } catch (error) {
      res.status(500).json({ error: '合并失败', message: error.message });
    }
  });

  return router;
}
