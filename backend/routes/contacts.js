import { Router } from 'express';
import { requireAssistantAuth } from '../middleware/auth.js';
import { normalizeJid, normalizePhoneValue, phoneFromJid } from '../repositories/_shared.js';

function buildBindingAudit(users = []) {
  const items = users.map(user => {
    const whatsappJid = String(user?.whatsapp_contact_id || '').trim()
    const whatsappLid = String(user?.whatsapp_lid || '').trim()
    const phone = String(user?.whatsapp_phone || user?.phone || '').replace(/\D/g, '')
    const missing = []
    if (!whatsappJid) missing.push('whatsapp_contact_id')
    if (!whatsappLid) missing.push('whatsapp_lid')
    if (!phone) missing.push('whatsapp_phone')

    return {
      userId: user?.id,
      name: user?.name || user?.username || '未命名用户',
      whatsappContactId: whatsappJid || null,
      whatsappLid: whatsappLid || null,
      whatsappPhone: phone || null,
      hasJid: Boolean(whatsappJid),
      hasLid: Boolean(whatsappLid),
      hasPhone: Boolean(phone),
      missing,
      complete: missing.length === 0,
    }
  })

  const complete = items.filter(item => item.complete)
  const incomplete = items.filter(item => !item.complete)

  return {
    total: items.length,
    complete: complete.length,
    incomplete: incomplete.length,
    items,
    incompleteItems: incomplete,
  }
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

function resolvePrimaryContactJid(contact = {}) {
  return String(contact?.whatsappJids?.[0]?.jid || '').trim();
}

function uniqueNormalized(values = []) {
  return [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))];
}

function normalizeIdentityJid(value) {
  return normalizeJid(value) || String(value || '').trim();
}

function collectContactJids(contact = {}) {
  return uniqueNormalized((contact.whatsappJids || []).map(item => normalizeIdentityJid(item?.jid)));
}

function collectContactPhones(contact = {}) {
  const phones = (contact.phones || []).map(item => normalizePhoneValue(item?.number));
  const jidPhones = collectContactJids(contact).map(jid => normalizePhoneValue(phoneFromJid(jid)));
  return uniqueNormalized([...phones, ...jidPhones]);
}

function collectUserJids(user = {}) {
  const phone = normalizePhoneValue(user.whatsapp_phone || user.phone);
  return uniqueNormalized([
    normalizeIdentityJid(user.whatsapp_contact_id),
    normalizeIdentityJid(user.whatsapp_lid),
    phone ? `${phone}@s.whatsapp.net` : '',
  ]);
}

function collectUserPhones(user = {}) {
  return uniqueNormalized([
    normalizePhoneValue(user.whatsapp_phone || user.phone),
    normalizePhoneValue(phoneFromJid(user.whatsapp_contact_id)),
  ]);
}

function appendIndexValue(index, key, userId) {
  if (!key || !userId) return;
  const values = index.get(key) || [];
  values.push(normalizeEntityId(userId));
  index.set(key, values);
}

function buildUserIdentityIndexes(users = []) {
  const jidToUserIds = new Map();
  const phoneToUserIds = new Map();
  for (const user of users) {
    const userId = normalizeEntityId(user?.id);
    for (const jid of collectUserJids(user)) appendIndexValue(jidToUserIds, jid, userId);
    for (const phone of collectUserPhones(user)) appendIndexValue(phoneToUserIds, phone, userId);
  }
  return { jidToUserIds, phoneToUserIds };
}

function inferLinkedUserIds(contact = {}, indexes = {}) {
  const inferred = new Set(normalizeEntityIdList(contact.linkedUserIds || []));
  for (const jid of collectContactJids(contact)) {
    for (const userId of indexes.jidToUserIds?.get(jid) || []) inferred.add(userId);
  }
  for (const phone of collectContactPhones(contact)) {
    for (const userId of indexes.phoneToUserIds?.get(phone) || []) inferred.add(userId);
  }
  return [...inferred];
}

function buildLinkedContactNameByUserId(contacts = [], indexes = {}) {
  const linkedContactNameByUserId = {};
  for (const contact of contacts) {
    const name = contact.displayName || contact.pushName || '';
    for (const userId of inferLinkedUserIds(contact, indexes)) {
      linkedContactNameByUserId[userId] ||= name;
    }
  }
  return linkedContactNameByUserId;
}

function resolveLinkedJid(user = {}) {
  return collectUserJids(user)[0] || null;
}

/**
 * 联系人通讯录路由
 * 依赖注入：db（数据层）、getWhatsAppContacts（WhatsApp 联系人同步源）
 */
export function buildContactsRouter({ db, getWhatsAppContacts, getPushNameCache }) {
  const router = Router();

  // 列表查询（搜索 q、标签 tag、关联 linked、分页）+ 装配群组归属
  router.get('/', requireAssistantAuth, async (req, res) => {
    try {
      const { q, tag, linked, groupId, page = 1, pageSize = 50 } = req.query;
      const result = await db.getContacts({
        q, tag, linked, groupId,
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

      // 装配关联用户：根据用户 whatsapp_contact_id 反向推断联系人的关联用户
      const users = await db.getUsers();
      const identityIndexes = buildUserIdentityIndexes(users);
      for (const contact of result.contacts) {
        contact.linkedUserIds = inferLinkedUserIds(contact, identityIndexes);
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

  // 可关联用户列表 + 运营群组列表（供前端关联和群组指派）
  router.get('/linkable-users', requireAssistantAuth, async (req, res) => {
    try {
      const [users, contactsData, config, snapshots] = await Promise.all([
        db.getUsers(),
        db.readContacts(),
        db.getAutoCheckinConfig(),
        db.listGroupMemberSnapshots()
      ]);

      const identityIndexes = buildUserIdentityIndexes(users);
      const userLinkedContactName = buildLinkedContactNameByUserId(
        contactsData.contacts || [],
        identityIndexes
      );

      const linkable = users.map(u => ({
        id: normalizeEntityId(u.id),
        name: u.name || u.username,
        linkedJid: resolveLinkedJid(u),
        linkedContactName: userLinkedContactName[normalizeEntityId(u.id)] || null,
        primaryGroupId: u.primaryGroupId || null
      }));

      // 运营群组列表（优先沿用配置顺序；没有 snapshot 时回退 groupId）
      const monitoredGroupIds = [...new Set(
        (config?.monitoredGroups || []).map(g => String(g || '').trim()).filter(Boolean)
      )];
      const snapshotNameMap = new Map(
        (snapshots || [])
          .filter(snapshot => snapshot?.groupId)
          .map(snapshot => [
            String(snapshot.groupId || '').trim(),
            snapshot.groupName || snapshot.subject || snapshot.groupId
          ])
      );
      const monitoredGroups = monitoredGroupIds.map(groupId => ({
        groupId,
        groupName: snapshotNameMap.get(groupId) || groupId
      }));

      res.json({ users: linkable, monitoredGroups });
    } catch (error) {
      res.status(500).json({ error: '获取可关联用户失败', message: error.message });
    }
  });

  router.get('/binding-audit', requireAssistantAuth, async (_req, res) => {
    try {
      const users = await db.getUsers();
      res.json(buildBindingAudit(users));
    } catch (error) {
      res.status(500).json({ error: '获取绑定审计失败', message: error.message });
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

      // 加载 pushNameCache：从消息中采集的 JID→姓名映射，补充 getContacts 缺失的名字
      const pushNames = typeof getPushNameCache === 'function' ? await getPushNameCache() : new Map();

      for (const wa of waContacts) {
        const jid = wa.jid || wa.id;
        if (!jid) { skipped++; continue; }

        // 名字解析优先级：wa.name → wa.notify → wa.pushName/pushname → pushNameCache
        const resolvedName = (wa.name && !isNumericName(wa.name)) ? wa.name
          : (wa.notify && !isNumericName(wa.notify)) ? wa.notify
          : (wa.pushName && !isNumericName(wa.pushName)) ? wa.pushName
          : (wa.pushname && !isNumericName(wa.pushname)) ? wa.pushname
          : (pushNames.get(jid) || '');

        // 按 JID 查找，找不到则按手机号回退匹配（避免同一人因多 JID 创建重复联系人）
        let existing = await db.findContactByJid(jid);
        if (!existing) {
          const jidNumber = jid.split('@')[0];
          if (jidNumber) {
            existing = await db.findContactByPhone(jidNumber);
          }
        }

        if (existing) {
          const updates = {};
          if (resolvedName && resolvedName !== existing.pushName) {
            updates.pushName = resolvedName;
          }
          if (resolvedName && isNumericName(existing.displayName)) {
            updates.displayName = resolvedName;
          }
          // 回填缺失的 phones
          if ((!Array.isArray(existing.phones) || existing.phones.length === 0)) {
            const realPhone = wa.phone || null;
            const jidNumber = jid.split('@')[0];
            if (realPhone) {
              updates.phones = [{ number: realPhone, label: '手机', isPrimary: true }];
            } else if (jidNumber) {
              const isPhone = jid.includes('@s.whatsapp.net') || jid.includes('@c.us');
              updates.phones = [{ number: jidNumber, label: isPhone ? '手机' : 'WhatsApp ID', isPrimary: true }];
            }
          } else if (wa.phone) {
            // 已有 phones 但存储的是 LID 数字，用真实手机号替换
            const phones = [...existing.phones];
            const primary = phones[0];
            if (primary && primary.label === 'WhatsApp ID' && wa.phone !== primary.number) {
              phones[0] = { ...primary, number: wa.phone, label: '手机' };
              updates.phones = phones;
            }
          }
          // 合并新 JID 到已有联系人（避免重复）
          const existingJids = new Set((existing.whatsappJids || []).map(j => j.jid));
          if (!existingJids.has(jid)) {
            updates.whatsappJids = [
              ...(existing.whatsappJids || []),
              { jid, source: 'sync', addedAt: new Date().toISOString() }
            ];
          }
          if (Object.keys(updates).length) {
            await db.updateContact(existing.id, updates);
            updated++;
          } else {
            skipped++;
          }
        } else {
          const realPhone = wa.phone || null;
          const jidNumber = jid.split('@')[0];
          let phones = [];
          if (realPhone) {
            phones = [{ number: realPhone, label: '手机', isPrimary: true }];
          } else if (jidNumber) {
            const isPhone = jid.includes('@s.whatsapp.net') || jid.includes('@c.us');
            phones = [{ number: jidNumber, label: isPhone ? '手机' : 'WhatsApp ID', isPrimary: true }];
          }
          await db.addContact({
            displayName: resolvedName || realPhone || jidNumber,
            pushName: resolvedName,
            phones,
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

      // displayName 变更时同步到已关联用户的 name
      if (req.body.displayName) {
        // 静态关联 + JID 反向推断，确保所有关联用户都同步
        const users = await db.getUsers();
        const identityIndexes = buildUserIdentityIndexes(users);
        const allLinkedIds = inferLinkedUserIds(updated, identityIndexes);
        for (const uid of allLinkedIds) {
          await db.updateUser(uid, { name: req.body.displayName });
        }
      }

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
      const normalizedUserId = normalizeEntityId(req.body?.userId);
      if (!normalizedUserId) return res.status(400).json({ error: '缺少 userId 参数' });

      const contact = await db.getContactById(req.params.id);
      if (!contact) return res.status(404).json({ error: '联系人不存在' });

      const targetUser = typeof db.getUserById === 'function'
        ? await db.getUserById(normalizedUserId)
        : null;
      if (typeof db.getUserById === 'function' && !targetUser) {
        return res.status(404).json({ error: '目标用户不存在' });
      }

      const previousLinkedUserIds = normalizeEntityIdList(contact.linkedUserIds || []);
      if (previousLinkedUserIds.length === 1 && previousLinkedUserIds[0] === normalizedUserId) {
        return res.json({ success: true, message: '已关联', contact: { ...contact, linkedUserIds: previousLinkedUserIds } });
      }

      const updated = await db.updateContact(req.params.id, { linkedUserIds: [normalizedUserId] });

      // 双写：同步更新用户的 whatsapp_contact_id + 姓名
      const primaryJid = resolvePrimaryContactJid(contact);
      const contactName = contact.displayName || contact.pushName || '';
      const userUpdates = {};
      if (primaryJid) {
        userUpdates.whatsapp_contact_id = primaryJid;
      }
      if (contactName) {
        userUpdates.name = contactName;
      }
      if (Object.keys(userUpdates).length) {
        await db.updateUser(normalizedUserId, userUpdates);
      }

      if (typeof db.getUserById === 'function') {
        for (const linkedUserId of previousLinkedUserIds) {
          if (linkedUserId === normalizedUserId) continue;
          const linkedUser = await db.getUserById(linkedUserId);
          if (!linkedUser) continue;

          const clearUpdates = {};
          if (primaryJid && String(linkedUser.whatsapp_contact_id || '').trim() === primaryJid) {
            clearUpdates.whatsapp_contact_id = null;
            clearUpdates.whatsapp_phone = null;
          }

          if (Object.keys(clearUpdates).length > 0) {
            await db.updateUser(linkedUserId, clearUpdates);
          }
        }
      }

      res.json({
        success: true,
        contact: {
          ...updated,
          linkedUserIds: [normalizedUserId]
        },
        replacedUserIds: previousLinkedUserIds.filter(id => id !== normalizedUserId)
      });
    } catch (error) {
      res.status(500).json({ error: '关联失败', message: error.message });
    }
  });

  // 取消关联读经用户
  router.delete('/:id/link-user', requireAssistantAuth, async (req, res) => {
    try {
      const normalizedUserId = normalizeEntityId(req.body?.userId);
      if (!normalizedUserId) return res.status(400).json({ error: '缺少 userId 参数' });

      const contact = await db.getContactById(req.params.id);
      if (!contact) return res.status(404).json({ error: '联系人不存在' });

      const linkedUserIds = normalizeEntityIdList(contact.linkedUserIds || [])
        .filter(id => id !== normalizedUserId);
      const updated = await db.updateContact(req.params.id, { linkedUserIds });

      // 双写：清除用户的 whatsapp_contact_id
      await db.updateUser(normalizedUserId, { whatsapp_contact_id: null, whatsapp_phone: null });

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
