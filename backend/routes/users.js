import { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';
import { validateBodyCollect, validators as v } from '../middleware/validation.js';
import { decorateUserReadingStateMeta } from '../domain/checkin/reading-state-presentation-service.js';
import { NEW_DEVOTIONAL_USER_DEFAULT_STATE } from '../domain/checkin/reading-state-defaults.js';

const ADMIN_ALLOWED_USER_FIELDS = new Set([
  'name',
  'primaryGroupId',
  'whatsapp_contact_id',
  'whatsapp_lid',
  'whatsapp_phone',
  'checkinProxyContactId',
  'maxUnreadDays',
]);
const ASSISTANT_ALLOWED_USER_FIELDS = ['primaryGroupId'];
const READING_STATE_FIELDS = ['isRead', 'unreadDays', 'frozen'];

function normalizeUserId(userId) {
  return String(userId ?? '').trim();
}

function normalizeUserName(name) {
  return String(name ?? '').trim();
}

function normalizeUserNameKey(name) {
  return normalizeUserName(name).toLocaleLowerCase('zh-CN');
}

function buildLatestStateEventMap(events = []) {
  const map = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    const key = normalizeUserId(event?.userId);
    if (!key) continue;
    map.set(key, event);
  }
  return map;
}

function buildLatestAuditEntryMap(entries = []) {
  const map = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const key = normalizeUserId(entry?.userId);
    if (!key || map.has(key)) continue;
    map.set(key, entry);
  }
  return map;
}

function decorateUserWithReadingStateMeta(user, latestStateEventMap, latestAuditEntryMap) {
  const userId = normalizeUserId(user?.id);
  return {
    ...user,
    readingStateMeta: decorateUserReadingStateMeta({
      user,
      latestStateEvent: latestStateEventMap.get(userId) || null,
      latestAuditEntry: latestAuditEntryMap.get(userId) || null,
    }),
  };
}

async function enrichUserWithReadingStateMeta(db, user) {
  const [events, audits] = await Promise.all([
    typeof db.listReadingStateEvents === 'function'
      ? db.listReadingStateEvents({ userId: user.id, final: true })
      : [],
    typeof db.listReadingStateAuditEntries === 'function'
      ? db.listReadingStateAuditEntries({ userId: user.id })
      : [],
  ]);

  return decorateUserWithReadingStateMeta(
    user,
    buildLatestStateEventMap(events),
    buildLatestAuditEntryMap(audits),
  );
}

async function enrichUsersWithReadingStateMeta(db, users = []) {
  const [events, audits] = await Promise.all([
    typeof db.listReadingStateEvents === 'function'
      ? db.listReadingStateEvents({ final: true })
      : [],
    typeof db.listReadingStateAuditEntries === 'function'
      ? db.listReadingStateAuditEntries()
      : [],
  ]);

  const latestStateEventMap = buildLatestStateEventMap(events);
  const latestAuditEntryMap = buildLatestAuditEntryMap(audits);

  return users.map(user => decorateUserWithReadingStateMeta(user, latestStateEventMap, latestAuditEntryMap));
}

function buildDeletionReferenceSummary({
  contacts = [],
  checkinRecords = [],
  stateEvents = [],
  auditEntries = [],
} = {}) {
  const references = {
    contacts: Array.isArray(contacts) ? contacts : [],
    checkinRecords: Array.isArray(checkinRecords) ? checkinRecords : [],
    stateEvents: Array.isArray(stateEvents) ? stateEvents : [],
    auditEntries: Array.isArray(auditEntries) ? auditEntries : [],
  };

  const counts = {
    contacts: references.contacts.length,
    checkinRecords: references.checkinRecords.length,
    stateEvents: references.stateEvents.length,
    auditEntries: references.auditEntries.length,
  };

  const labels = [];
  if (counts.contacts > 0) labels.push(`身份绑定 ${counts.contacts} 项`);
  if (counts.checkinRecords > 0) labels.push(`打卡记录 ${counts.checkinRecords} 条`);
  if (counts.stateEvents > 0) labels.push(`状态事件 ${counts.stateEvents} 条`);
  if (counts.auditEntries > 0) labels.push(`状态审计 ${counts.auditEntries} 条`);

  return {
    references,
    counts,
    hasReferences: labels.length > 0,
    message: labels.length > 0
      ? `用户仍有关联数据，无法删除：${labels.join('、')}`
      : '',
  };
}

async function inspectUserDeletionReferences(db, userId) {
  const [contactsData, checkinRecords, stateEvents, auditEntries] = await Promise.all([
    typeof db.readContacts === 'function' ? db.readContacts() : { contacts: [] },
    typeof db.getCheckinRecords === 'function' ? db.getCheckinRecords({ userId }) : [],
    typeof db.listReadingStateEvents === 'function' ? db.listReadingStateEvents({ userId }) : [],
    typeof db.listReadingStateAuditEntries === 'function' ? db.listReadingStateAuditEntries({ userId }) : [],
  ]);

  const contacts = (contactsData?.contacts || []).filter(contact =>
    Array.isArray(contact?.linkedUserIds)
      && contact.linkedUserIds.some(linkedUserId => normalizeUserId(linkedUserId) === normalizeUserId(userId)),
  );

  return buildDeletionReferenceSummary({
    contacts,
    checkinRecords,
    stateEvents,
    auditEntries,
  });
}

export function buildUsersRouter({ db, validateUser }) {
  const router = Router();

  router.get('/', requireAssistantAuth, async (_req, res) => {
    try {
      const users = await db.getUsers();
      res.json(await enrichUsersWithReadingStateMeta(db, users));
    } catch {
      res.status(500).json({ error: '获取用户列表失败' });
    }
  });

  router.get('/:id', requireAssistantAuth, async (req, res) => {
    try {
      const user = await db.getUserById(req.params.id);
      if (!user) return res.status(404).json({ error: '用户不存在' });
      res.json(await enrichUserWithReadingStateMeta(db, user));
    } catch {
      res.status(500).json({ error: '获取用户失败' });
    }
  });

  router.post('/', requireAdminAuth, validateBodyCollect({ names: [v.required, v.array] }), async (req, res) => {
    try {
      const requestedNames = Array.isArray(req.body?.names)
        ? req.body.names.map(normalizeUserName).filter(Boolean)
        : [];
      if (requestedNames.length === 0) {
        return res.status(400).json({ error: '用户名列表不能为空' });
      }

      const existingUsers = await db.getUsers();
      const existingNameKeys = new Set(existingUsers.map(user => normalizeUserNameKey(user?.name)).filter(Boolean));
      const pendingNameKeys = new Set();
      const skippedNames = [];
      const seenSkippedKeys = new Set();
      const createdUsers = [];

      for (const name of requestedNames) {
        if (!validateUser({ name })) {
          return res.status(400).json({ error: `用户名“${name}”无效` });
        }

        const nameKey = normalizeUserNameKey(name);
        if (existingNameKeys.has(nameKey) || pendingNameKeys.has(nameKey)) {
          if (!seenSkippedKeys.has(nameKey)) {
            skippedNames.push(name);
            seenSkippedKeys.add(nameKey);
          }
          continue;
        }

        pendingNameKeys.add(nameKey);
        const user = await db.addUser({
          name,
          ...NEW_DEVOTIONAL_USER_DEFAULT_STATE,
          createdAt: new Date().toISOString(),
        });
        createdUsers.push(user);
      }

      if (createdUsers.length === 0) {
        return res.status(409).json({
          error: '提交的用户均已存在，无需新增',
          skippedNames,
        });
      }

      res.status(201).json({ createdUsers, skippedNames });
    } catch {
      res.status(500).json({ error: '添加用户失败' });
    }
  });

  router.put('/:id', requireAssistantAuth, async (req, res) => {
    try {
      const requestBody = req.body || {};
      const actorRole = req.admin?.role || 'admin';
      let updates = requestBody;

      if (actorRole === 'assistant') {
        const disallowedFields = Object.keys(requestBody).filter(
          key => !ASSISTANT_ALLOWED_USER_FIELDS.includes(key),
        );
        if (disallowedFields.length) {
          return res.status(403).json({ error: '助理仅能修改读经状态无关字段', disallowedFields });
        }
        const filteredUpdates = {};
        for (const field of ASSISTANT_ALLOWED_USER_FIELDS) {
          if (Object.prototype.hasOwnProperty.call(requestBody, field)) {
            filteredUpdates[field] = requestBody[field];
          }
        }
        if (Object.keys(filteredUpdates).length === 0) {
          return res.status(400).json({ error: '请提供允许修改的字段（primaryGroupId）' });
        }
        updates = filteredUpdates;
      }

      if (READING_STATE_FIELDS.some(field => Object.prototype.hasOwnProperty.call(updates, field))) {
        return res.status(400).json({ error: '读经状态字段只能通过正式状态裁定接口修改' });
      }
      if (Object.prototype.hasOwnProperty.call(updates, 'isDevotionalUser')) {
        return res.status(400).json({ error: '读经用户身份不能通过用户更新接口修改' });
      }
      const disallowedAdminFields = Object.keys(updates).filter(field => !ADMIN_ALLOWED_USER_FIELDS.has(field));
      if (disallowedAdminFields.length > 0) {
        return res.status(400).json({ error: '包含不支持的用户字段', disallowedFields: disallowedAdminFields });
      }

      if (Object.prototype.hasOwnProperty.call(updates, 'checkinProxyContactId')) {
        const rawProxyId = updates.checkinProxyContactId;
        if (rawProxyId === null || rawProxyId === '') {
          updates = { ...updates, checkinProxyContactId: null };
        } else if (typeof rawProxyId !== 'string') {
          return res.status(400).json({ error: 'checkinProxyContactId 必须是字符串或 null' });
        } else {
          const proxyId = rawProxyId.trim();
          if (!proxyId) {
            updates = { ...updates, checkinProxyContactId: null };
          } else if (proxyId.length > 128) {
            return res.status(400).json({ error: 'checkinProxyContactId 长度不能超过 128 个字符' });
          } else {
            if (typeof db.getContactById === 'function') {
              const proxyContact = await db.getContactById(proxyId);
              if (!proxyContact) return res.status(400).json({ error: '指定的代打卡联系人不存在' });
            }
            updates = { ...updates, checkinProxyContactId: proxyId };
          }
        }
      }

      const updatedUser = await db.updateUser(req.params.id, updates);
      if (!updatedUser) return res.status(404).json({ error: '用户不存在' });
      res.json(await enrichUserWithReadingStateMeta(db, updatedUser));
    } catch {
      res.status(500).json({ error: '更新用户失败' });
    }
  });

  router.delete('/:id', requireAdminAuth, async (req, res) => {
    try {
      const user = await db.getUserById(req.params.id);
      if (!user) return res.status(404).json({ error: '用户不存在' });

      const deletionCheck = await inspectUserDeletionReferences(db, req.params.id);
      if (deletionCheck.hasReferences) {
        return res.status(409).json({
          error: deletionCheck.message,
          references: deletionCheck.counts,
        });
      }

      const result = await db.deleteUser(req.params.id);
      if (!result) return res.status(404).json({ error: '用户不存在' });
      res.json({ message: '删除成功' });
    } catch {
      res.status(500).json({ error: '删除失败' });
    }
  });

  return router;
}

export default {
  buildUsersRouter,
};
