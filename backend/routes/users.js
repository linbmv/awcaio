import { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';
import { validateBodyCollect, validators as v } from '../middleware/validation.js';
import { decorateUserReadingStateMeta } from '../domain/checkin/reading-state-presentation-service.js';

const ASSISTANT_ALLOWED_USER_FIELDS = ['primaryGroupId'];

async function enrichUserWithReadingStateMeta(db, user) {
  const [events, audits] = await Promise.all([
    typeof db.listReadingStateEvents === 'function'
      ? db.listReadingStateEvents({ userId: user.id, final: true })
      : [],
    typeof db.listReadingStateAuditEntries === 'function'
      ? db.listReadingStateAuditEntries({ userId: user.id })
      : [],
  ]);

  return {
    ...user,
    readingStateMeta: decorateUserReadingStateMeta({
      user,
      latestStateEvent: events.at(-1) || null,
      latestAuditEntry: audits[0] || null,
    }),
  };
}

export function buildUsersRouter({ db, validateUser }) {
  const router = Router();

  router.get('/', requireAssistantAuth, async (_req, res) => {
    try {
      const users = await db.getUsers();
      const enrichedUsers = [];
      for (const user of users) {
        enrichedUsers.push(await enrichUserWithReadingStateMeta(db, user));
      }
      res.json(enrichedUsers);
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
      const { names } = req.body;
      if (names.length === 0) return res.status(400).json({ error: '用户名列表不能为空' });

      const createdUsers = [];
      for (const name of names) {
        if (!validateUser({ name })) return res.status(400).json({ error: `用户名"${name}"无效` });
        const user = await db.addUser({
          name,
          isRead: false,
          unreadDays: 1,
          frozen: false,
          createdAt: new Date().toISOString(),
        });
        createdUsers.push(user);
      }
      res.status(201).json(createdUsers);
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

      if (['isRead', 'unreadDays', 'frozen'].some(field => Object.prototype.hasOwnProperty.call(updates, field))) {
        return res.status(400).json({ error: '读经状态字段只能通过正式状态裁定接口修改' });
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
      const result = await db.deleteUser(req.params.id);
      if (!result) return res.status(404).json({ error: '用户不存在' });
      res.json({ message: '用户删除成功' });
    } catch {
      res.status(500).json({ error: '删除用户失败' });
    }
  });

  return router;
}

export default {
  buildUsersRouter,
};
