import express, { Router } from 'express';
import { requireAssistantAuth } from '../middleware/auth.js';
import { normalizeJid, normalizePhoneValue, phoneFromJid } from '../repositories/_shared.js';
import { readProfiles, writeProfiles } from '../repositories/contact-profiles-repository.js';
import { exportContactSpreadsheet, importContactSpreadsheet } from '../services/contacts/contact-spreadsheet.js';
import {
  ensureContactForWhatsappIdentity,
  linkReadingUserToContact,
  unlinkReadingUserFromContact,
} from '../services/contacts/reading-user-link-service.js';

const DEFAULT_CONTACT_PAGE = 1;
const DEFAULT_CONTACT_PAGE_SIZE = 50;
const MAX_CONTACT_PAGE_SIZE = 200;

// M1：通讯录 CRUD 不承担读经身份、状态或绑定关系变更。
const CONTACT_CREATE_FIELDS = new Set([
  'displayName', 'pushName', 'phones', 'whatsappJids', 'tags', 'note',
  'directoryVisibility', 'directoryGroupIds', 'directorySortName', 'directoryNote',
]);
const CONTACT_UPDATE_FIELDS = new Set([
  'pushName', 'phones', 'whatsappJids', 'tags', 'note',
  'directoryVisibility', 'directoryGroupIds', 'directorySortName', 'directoryNote',
]);
const CONTACT_IDENTITY_FIELDS = new Set(['whatsappId', 'displayName', 'phone']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateContactPayload(body, allowedFields, { requireDisplayName = false } = {}) {
  if (!isPlainObject(body) || Object.keys(body).length === 0) return '请求体必须是非空对象';
  const unknown = Object.keys(body).filter(key => !allowedFields.has(key));
  if (unknown.length) return `包含不允许的字段: ${unknown.join(', ')}`;
  if (requireDisplayName && (typeof body.displayName !== 'string' || !body.displayName.trim())) return '联系人名称不能为空';
  if (body.phones !== undefined && (!Array.isArray(body.phones) || body.phones.length > 20 || body.phones.some(item => !isPlainObject(item) || typeof item.number !== 'string' || item.number.length > 40))) return 'phones 必须是最多 20 项且号码不超过 40 个字符的对象数组';
  if (body.whatsappJids !== undefined && (!Array.isArray(body.whatsappJids) || body.whatsappJids.length > 20 || body.whatsappJids.some(item => !isPlainObject(item) || typeof item.jid !== 'string' || item.jid.length > 128))) return 'whatsappJids 必须是最多 20 项且 JID 不超过 128 个字符的对象数组';
  if (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.length > 50 || body.tags.some(item => typeof item !== 'string' || item.length > 60))) return 'tags 必须是最多 50 项且每项不超过 60 个字符的字符串数组';
  if (body.directoryGroupIds !== undefined && (!Array.isArray(body.directoryGroupIds) || body.directoryGroupIds.length > 50 || body.directoryGroupIds.some(item => typeof item !== 'string' || item.length > 60))) return 'directoryGroupIds 必须是最多 50 项且每项不超过 60 个字符的字符串数组';
  if (body.directoryVisibility !== undefined && !['hidden', 'public', 'full'].includes(body.directoryVisibility)) return 'directoryVisibility 无效';
  const fieldLengths = { displayName: 120, pushName: 120, note: 1000, directorySortName: 120, directoryNote: 500 };
  for (const [field, maxLength] of Object.entries(fieldLengths)) {
    if (body[field] !== undefined && (typeof body[field] !== 'string' || body[field].length > maxLength)) return `${field} 必须是字符串且不超过 ${maxLength} 个字符`;
  }
  return null;
}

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

function normalizePositiveInteger(value, fallback) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return fallback;
  return number;
}

function normalizeContactsPagination(query = {}) {
  return {
    page: normalizePositiveInteger(query.page, DEFAULT_CONTACT_PAGE),
    pageSize: Math.min(
      normalizePositiveInteger(query.pageSize, DEFAULT_CONTACT_PAGE_SIZE),
      MAX_CONTACT_PAGE_SIZE,
    ),
  };
}

function normalizeEntityIdList(values = []) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map(normalizeEntityId)
      .filter(Boolean)
  )];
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

// M1：不再从手机号/JID 反向推断联系人更新的读经用户副作用。
function _buildUserIdentityIndexes(users = []) {
  const jidToUserIds = new Map();
  const phoneToUserIds = new Map();
  for (const user of users) {
    const userId = normalizeEntityId(user?.id);
    for (const jid of collectUserJids(user)) appendIndexValue(jidToUserIds, jid, userId);
    for (const phone of collectUserPhones(user)) appendIndexValue(phoneToUserIds, phone, userId);
  }
  return { jidToUserIds, phoneToUserIds };
}

function _inferLinkedUserIds(contact = {}, indexes = {}) {
  const inferred = new Set(normalizeEntityIdList(contact.linkedUserIds || []));
  for (const jid of collectContactJids(contact)) {
    for (const userId of indexes.jidToUserIds?.get(jid) || []) inferred.add(userId);
  }
  for (const phone of collectContactPhones(contact)) {
    for (const userId of indexes.phoneToUserIds?.get(phone) || []) inferred.add(userId);
  }
  return [...inferred];
}

// 仅返回 DB 中显式持久化的关联用户。展示与下拉过滤必须用这个，避免解绑后通过 JID/手机号反推"复活"已解绑的 user。
function getPersistentLinkedUserIds(contact = {}) {
  return normalizeEntityIdList(contact.linkedUserIds || []);
}

function buildLinkedContactNameByUserId(contacts = []) {
  const linkedContactNameByUserId = {};
  for (const contact of contacts) {
    const name = contact.displayName || contact.pushName || '';
    for (const userId of getPersistentLinkedUserIds(contact)) {
      linkedContactNameByUserId[userId] ||= name;
    }
  }
  return linkedContactNameByUserId;
}

function resolveLinkedJid(user = {}) {
  return collectUserJids(user)[0] || null;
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

function buildGroupNameMap(snapshots = []) {
  return new Map(
    (snapshots || [])
      .filter(snapshot => snapshot?.groupId)
      .map(snapshot => {
        const groupId = String(snapshot.groupId || '').trim();
        return [groupId, snapshot.groupName || snapshot.subject || groupId];
      })
  );
}

function buildWhatsAppGroupOptions(snapshots = [], fallbackGroupIds = []) {
  const groupNameMap = buildGroupNameMap(snapshots);
  const options = [];
  const seen = new Set();

  const append = (groupId, groupName = '') => {
    const normalizedGroupId = String(groupId || '').trim();
    if (!normalizedGroupId || seen.has(normalizedGroupId)) return;
    seen.add(normalizedGroupId);
    options.push({
      groupId: normalizedGroupId,
      groupName: groupName || groupNameMap.get(normalizedGroupId) || normalizedGroupId,
    });
  };

  for (const snapshot of snapshots || []) {
    append(snapshot?.groupId, snapshot?.groupName || snapshot?.subject);
  }
  for (const groupId of fallbackGroupIds || []) append(groupId);
  return options;
}

function canReplaceDisplayName(contact = {}) {
  const name = String(contact.displayName || '').trim();
  return !name || /^\d+$/.test(name);
}

function mergeDirectoryGroups(target = {}, source = {}) {
  return [...new Set([...(target.directoryGroupIds || []), ...(source.directoryGroupIds || [])])];
}

function normalizeDuplicateName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[，,。.;；:：()（）\[\]{}]/g, ' ')
    .replace(/\s+/g, ' ');
}

function compactDuplicateName(value) {
  return normalizeDuplicateName(value).replace(/\s+/g, '');
}

function contactDisplayName(contact = {}) {
  return String(contact.displayName || contact.pushName || contact.name || contact.id || '').trim();
}

function hasLinkedReadingUser(contact = {}) {
  return Boolean(contact?.isReadingUser) || getPersistentLinkedUserIds(contact).length > 0;
}

function hasAmbiguousNameMatch(leftName, rightName) {
  const left = normalizeDuplicateName(leftName);
  const right = normalizeDuplicateName(rightName);
  const leftCompact = compactDuplicateName(leftName);
  const rightCompact = compactDuplicateName(rightName);
  if (!leftCompact || !rightCompact || leftCompact === rightCompact) return false;
  if (leftCompact.length < 3 || rightCompact.length < 3) return false;
  if (leftCompact.includes(rightCompact) || rightCompact.includes(leftCompact)) return true;

  const leftTokens = left.split(' ').filter(token => token.length >= 3);
  const rightTokens = right.split(' ').filter(token => token.length >= 3);
  return leftTokens.some(token => rightTokens.includes(token));
}

function hasAmbiguousIdentityMatch(source = {}, target = {}) {
  const sourcePhones = new Set(collectContactPhones(source));
  const targetPhones = new Set(collectContactPhones(target));
  if ([...sourcePhones].some(phone => targetPhones.has(phone))) return true;

  const sourceJids = new Set(collectContactJids(source));
  const targetJids = new Set(collectContactJids(target));
  return [...sourceJids].some(jid => targetJids.has(jid));
}

function buildAmbiguousDuplicateRows(contacts = []) {
  const sources = contacts.filter(contact => !hasLinkedReadingUser(contact));
  const targets = contacts.filter(contact => hasLinkedReadingUser(contact));

  return sources.map(source => {
    const sourceName = contactDisplayName(source);
    const targetContacts = targets
      .filter(target => target?.id && target.id !== source.id)
      .filter(target => hasAmbiguousNameMatch(sourceName, contactDisplayName(target))
        || hasAmbiguousIdentityMatch(source, target))
      .map(target => ({
        id: target.id,
        name: contactDisplayName(target),
        linkedUserIds: getPersistentLinkedUserIds(target),
        reason: hasAmbiguousIdentityMatch(source, target) ? '身份资料重复' : '姓名相近',
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    if (targetContacts.length === 0) return null;

    return {
      id: `ambiguous:${source.id}`,
      sourceId: source.id,
      sourceName,
      identityLabel: [
        collectContactPhones(source).length ? `手机号：${collectContactPhones(source).join(' / ')}` : '',
        collectContactJids(source).length ? `JID：${collectContactJids(source).join(' / ')}` : '',
      ].filter(Boolean).join(' · '),
      targetContacts,
      defaultTargetId: targetContacts[0]?.id || '',
      status: '待合并',
      statusTone: 'warn',
    };
  }).filter(Boolean);
}

async function mergeContactProfile(targetId, sourceId) {
  const store = await readProfiles();
  const target = store.profiles?.[targetId] || null;
  const source = store.profiles?.[sourceId] || null;
  if (!source) return;

  const next = { ...(target || {}), contactId: targetId };
  for (const [key, value] of Object.entries(source)) {
    if (key === 'contactId' || key === 'createdAt') continue;
    if (next[key] === '' || next[key] === null || next[key] === undefined) next[key] = value;
  }
  next.updatedAt = new Date().toISOString();
  store.profiles[targetId] = next;
  delete store.profiles[sourceId];
  store.relationships = (store.relationships || []).map(item => ({
    ...item,
    contactIdA: item.contactIdA === sourceId ? targetId : item.contactIdA,
    contactIdB: item.contactIdB === sourceId ? targetId : item.contactIdB,
    parentId: item.parentId === sourceId ? targetId : item.parentId,
    childId: item.childId === sourceId ? targetId : item.childId,
  }));
  await writeProfiles(store);
}

function buildContactGroups(contact = {}, snapshots = [], groupNameMap = new Map()) {
  return collectContactGroupIds(contact, snapshots)
    .map(groupId => ({ id: groupId, name: groupNameMap.get(groupId) || groupId }));
}

/**
 * 联系人通讯录路由
 * 依赖注入：db（数据层）、getWhatsAppContacts（WhatsApp 联系人同步源）
 */
export function buildContactsRouter({
  db,
  getWhatsAppContacts,
  getPushNameCache,
  onLinkUser = null,
  onUnlinkUser = null,
}) {
  const router = Router();
  const spreadsheetParser = express.raw({
    type: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/octet-stream',
    ],
    limit: '5mb',
  });

  // 列表查询（搜索 q、标签 tag、关联 linked、分页）+ 装配群组归属
  router.get('/', requireAssistantAuth, async (req, res) => {
    try {
      const { q, tag, linked, groupId } = req.query;
      const pagination = normalizeContactsPagination(req.query);
      const result = await db.getContacts({
        q, tag, linked, groupId,
        ...pagination,
      });

      // 装配联系人所在 WhatsApp 群；读经统计归属另由用户 primaryGroupId 指向其中一个 WhatsApp 群。
      const groupSnapshots = await db.listGroupMemberSnapshots();
      const groupNameMap = buildGroupNameMap(groupSnapshots);
      for (const contact of result.contacts) {
        contact.groups = buildContactGroups(contact, groupSnapshots, groupNameMap);
      }

      // 关联用户以 DB 持久值为准；不再用 JID/手机号反推，避免解绑后被同名/同手机号 user "复活"。
      // 若需要"通过身份发现潜在用户"，由专门的诊断/合并工具承担。
      for (const contact of result.contacts) {
        contact.linkedUserIds = getPersistentLinkedUserIds(contact);
      }

      res.json(result);
    } catch (error) {
      res.status(500).json({ error: '获取联系人列表失败', message: error.message });
    }
  });

  router.post('/import-users', requireAssistantAuth, async (_req, res) => {
    try {
      const users = typeof db.getUsers === 'function' ? await db.getUsers() : [];
      const result = await db.importContactsFromUsers(users);
      res.json({ success: true, ...result });
    } catch (error) {
      res.status(500).json({ error: '从读经用户初始化联系人失败', message: error.message });
    }
  });

  router.post('/spreadsheet/import', requireAssistantAuth, spreadsheetParser, async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: '请上传 XLSX 表格文件' });
      }
      const result = await importContactSpreadsheet(req.body, db);
      res.json({ success: true, ...result });
    } catch (error) {
      res.status(400).json({ error: '导入联系人表格失败', message: error.message });
    }
  });

  router.get('/spreadsheet/export', requireAssistantAuth, async (_req, res) => {
    try {
      const buffer = await exportContactSpreadsheet(db);
      const fileName = `contacts-${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(buffer);
    } catch (error) {
      res.status(500).json({ error: '导出联系人表格失败', message: error.message });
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

      const userLinkedContactName = buildLinkedContactNameByUserId(
        contactsData.contacts || []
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
      const whatsappGroups = buildWhatsAppGroupOptions(snapshots, monitoredGroupIds);
      const groupNameMap = new Map(whatsappGroups.map(group => [group.groupId, group.groupName]));
      const monitoredGroups = monitoredGroupIds.map(groupId => ({
        groupId,
        groupName: groupNameMap.get(groupId) || groupId
      }));

      res.json({ users: linkable, monitoredGroups, whatsappGroups });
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

  router.get('/ambiguous-duplicates', requireAssistantAuth, async (_req, res) => {
    try {
      const data = typeof db.readContacts === 'function'
        ? await db.readContacts()
        : { contacts: [] };
      const contacts = Array.isArray(data?.contacts) ? data.contacts : [];
      res.json({ items: buildAmbiguousDuplicateRows(contacts) });
    } catch (error) {
      res.status(500).json({ error: '获取疑似重复联系人失败', message: error.message });
    }
  });

  // 从 WhatsApp 同步联系人
  // mode=groups-only：仅同步出现在监控群组成员名单内的联系人，跳过其它来源（手机通讯录等）。
  router.post('/sync', requireAssistantAuth, async (req, res) => {
    try {
      const waContacts = await getWhatsAppContacts();
      if (!Array.isArray(waContacts)) {
        return res.status(503).json({ error: 'WhatsApp 联系人不可用' });
      }

      const mode = String(req.query?.mode || req.body?.mode || 'all').trim();
      const rawGroupIds = req.query?.groupIds ?? req.body?.groupIds;
      const requestedGroupIds = Array.isArray(rawGroupIds)
        ? rawGroupIds
        : String(rawGroupIds || '').split(',');
      const groupIdFilter = new Set(
        requestedGroupIds.map(v => String(v || '').trim()).filter(Boolean)
      );

      let workingContacts = waContacts;
      let groupFiltered = 0;
      let selectedGroups = [];

      if (mode === 'groups-only') {
        const snapshots = typeof db.listGroupMemberSnapshots === 'function'
          ? await db.listGroupMemberSnapshots()
          : [];
        const scopedSnapshots = groupIdFilter.size
          ? (snapshots || []).filter(s => groupIdFilter.has(String(s?.groupId || '').trim()))
          : (snapshots || []);
        if (groupIdFilter.size) {
          const matchedGroupIds = new Set(scopedSnapshots.map(s => String(s?.groupId || '').trim()));
          const missingGroupIds = [...groupIdFilter].filter(groupId => !matchedGroupIds.has(groupId));
          if (missingGroupIds.length) {
            return res.status(404).json({ error: '所选群组没有可用的成员快照', missingGroupIds });
          }
        }
        selectedGroups = scopedSnapshots.map(s => ({
          groupId: s.groupId,
          groupName: s.groupName || s.groupId,
          memberCount: Array.isArray(s.members) ? s.members.length : Number(s.memberCount) || 0,
        }));
        const memberJidSet = new Set();
        const memberPhoneSet = new Set();
        for (const snapshot of scopedSnapshots) {
          for (const member of snapshot?.members || []) {
            const jid = normalizeIdentityJid(member?.jid);
            if (jid) memberJidSet.add(jid);
            const phone = normalizePhoneValue(member?.phone || phoneFromJid(member?.jid));
            if (phone) memberPhoneSet.add(phone);
          }
        }
        workingContacts = waContacts.filter(wa => {
          const jid = normalizeIdentityJid(wa?.jid || wa?.id);
          if (jid && memberJidSet.has(jid)) return true;
          const phone = normalizePhoneValue(wa?.phone || phoneFromJid(jid));
          if (phone && memberPhoneSet.has(phone)) return true;
          return false;
        });
        groupFiltered = waContacts.length - workingContacts.length;
      }

      let created = 0;
      let updated = 0;
      let skipped = 0;

      const isNumericName = (s) => /^\d+$/.test(String(s || ''));

      // 加载 pushNameCache：从消息中采集的 JID→姓名映射，补充 getContacts 缺失的名字
      const pushNames = typeof getPushNameCache === 'function' ? await getPushNameCache() : new Map();

      for (const wa of workingContacts) {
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
          const isLid = String(jid).endsWith('@lid');
          // LID + 无姓名 + 无真实手机号 = WhatsApp 临时身份占位，不入主档
          // 避免群里发消息的匿名 LID 用户被命名为「<14-15位数字>」涌入联系人/名册
          if (isLid && !resolvedName && !wa.phone) { skipped++; continue; }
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
      res.json({
        success: true,
        mode,
        created,
        updated,
        skipped,
        total: workingContacts.length,
        sourceTotal: waContacts.length,
        groupFiltered,
        selectedGroups,
      });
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
      const validationError = validateContactPayload(req.body, CONTACT_CREATE_FIELDS, { requireDisplayName: true });
      if (validationError) return res.status(400).json({ error: validationError });
      const contact = await db.addContact(req.body);
      res.status(201).json(contact);
    } catch (error) {
      res.status(500).json({ error: '创建联系人失败', message: error.message });
    }
  });

  router.post('/ensure-whatsapp-identity', requireAssistantAuth, async (req, res) => {
    try {
      if (!isPlainObject(req.body) || Object.keys(req.body).some(key => !CONTACT_IDENTITY_FIELDS.has(key))) {
        return res.status(400).json({ error: '联系人身份请求包含不允许的字段' });
      }
      const rawWhatsappId = req.body?.whatsappId;
      const whatsappId = typeof rawWhatsappId === 'string' ? rawWhatsappId.trim() : '';
      if (!whatsappId || whatsappId.length > 128) return res.status(400).json({ error: 'whatsappId 必须是非空字符串且不超过 128 个字符' });
      if (req.body?.displayName !== undefined && req.body.displayName !== null && (typeof req.body.displayName !== 'string' || req.body.displayName.length > 120)) {
        return res.status(400).json({ error: 'displayName 必须是不超过 120 个字符的字符串' });
      }
      if (req.body?.phone !== undefined && req.body.phone !== null && (typeof req.body.phone !== 'string' || req.body.phone.length > 40)) {
        return res.status(400).json({ error: 'phone 必须是不超过 40 个字符的字符串' });
      }

      const result = await ensureContactForWhatsappIdentity({
        db,
        whatsappId,
        user: { name: req.body?.displayName ?? '' },
        phone: req.body?.phone || null,
        source: 'identity-link',
      });
      if (!result.success) {
        return res.status(result.status || 500).json({ error: result.error || '联系人创建失败' });
      }

      res.status(result.created ? 201 : 200).json({
        success: true,
        contact: result.contact,
        created: Boolean(result.created),
      });
    } catch (error) {
      res.status(500).json({ error: '确保 WhatsApp 联系人失败', message: error.message });
    }
  });

  // 更新联系人
  router.put('/:id', requireAssistantAuth, async (req, res) => {
    try {
      const validationError = validateContactPayload(req.body, CONTACT_UPDATE_FIELDS);
      if (validationError) return res.status(400).json({ error: validationError });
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
      const contact = await db.getContactById(req.params.id);
      if (!contact) return res.status(404).json({ error: '联系人不存在' });

      const linkedUserIds = getPersistentLinkedUserIds(contact);
      if (linkedUserIds.length > 0) {
        return res.status(409).json({
          error: '该联系人已关联读经用户，请先解绑后再删除',
          code: 'CONTACT_HAS_LINKED_USERS',
          linkedUserIds
        });
      }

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

      const result = await linkReadingUserToContact({
        db,
        contactId: req.params.id,
        userId: normalizedUserId,
        defaultGroupId: req.body?.defaultGroupId,
      });
      if (!result.success) {
        return res.status(result.status || 500).json({ error: result.error || '关联失败' });
      }

      const mappingSync = await onLinkUser?.(result);
      res.json({
        success: true,
        contact: result.contact,
        replacedUserIds: result.replacedUserIds || [],
        ...(mappingSync ? { mappingSync } : {}),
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

      const result = await unlinkReadingUserFromContact({
        db,
        contactId: req.params.id,
        userId: normalizedUserId,
      });
      if (!result.success) {
        return res.status(result.status || 500).json({ error: result.error || '取消关联失败' });
      }

      const mappingSync = await onUnlinkUser?.({ ...result, userId: normalizedUserId });
      res.json({
        success: true,
        contact: result.contact,
        ...(mappingSync ? { mappingSync } : {}),
      });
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

      // 合并字段：保留目标身份，补齐源联系人的电话、目录和详情资料。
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
        displayName: canReplaceDisplayName(target) ? (source.displayName || target.displayName) : target.displayName,
        pushName: target.pushName || source.pushName || '',
        whatsappJids: mergedJids,
        phones: mergedPhones,
        tags: mergedTags,
        linkedUserIds: mergedLinkedUserIds,
        note: mergedNote,
        archiveStatus: target.archiveStatus === 'archived' ? source.archiveStatus || 'active' : target.archiveStatus,
        directoryVisibility: target.directoryVisibility || source.directoryVisibility || 'full',
        directoryGroupIds: mergeDirectoryGroups(target, source),
        directorySortName: target.directorySortName || source.directorySortName || '',
        directoryNote: [target.directoryNote, source.directoryNote].filter(Boolean).join('\n'),
      });

      await mergeContactProfile(req.params.id, sourceId);
      await db.deleteContact(sourceId);

      res.json({ success: true, contact: updated, mergedFrom: sourceId });
    } catch (error) {
      res.status(500).json({ error: '合并失败', message: error.message });
    }
  });

  return router;
}
