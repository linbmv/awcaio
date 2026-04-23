import { Router } from 'express';
import { requireAssistantAuth } from '../middleware/auth.js';
import { validateBodyCollect, validators as v } from '../middleware/validation.js';
import {
  executeReadingStateCommand,
  READING_STATE_ACTIONS,
} from '../domain/checkin/reading-state-command-service.js';

const ASSISTANT_ALLOWED_ACTIONS = new Set([
  READING_STATE_ACTIONS.MARK_READ,
  READING_STATE_ACTIONS.SET_UNREAD_DAYS,
]);

const ADMIN_ONLY_ACTIONS = new Set([
  READING_STATE_ACTIONS.FREEZE_USER,
  READING_STATE_ACTIONS.UNFREEZE_USER,
]);

function resolveOperator(req) {
  return {
    operatorId: req.admin?.sub || req.admin?.username || req.admin?.name || null,
    operatorRole: req.admin?.role || null,
  };
}

export function buildReadingStateRouter({ db }) {
  const router = Router();

  router.post('/commands', requireAssistantAuth, validateBodyCollect({
    userId: [v.required, v.string],
    action: [v.required, v.string],
    businessDate: [v.optional(v.string)],
  }), async (req, res) => {
    try {
      const { userId, action, payload = {}, businessDate } = req.body || {};
      const actorRole = req.admin?.role || 'assistant';

      if (ADMIN_ONLY_ACTIONS.has(action) && actorRole !== 'admin') {
        return res.status(403).json({ success: false, error: '只有管理员可以冻结或解冻用户' });
      }
      if (actorRole === 'assistant' && !ASSISTANT_ALLOWED_ACTIONS.has(action)) {
        return res.status(403).json({ success: false, error: '助理仅可执行已读/未读裁定' });
      }

      const result = await executeReadingStateCommand({
        db,
        userId,
        action,
        payload,
        source: String(req.body?.source || 'admin_card').trim() || 'admin_card',
        businessDate,
        operator: resolveOperator(req),
      });

      if (!result?.success) {
        const status = result?.reason === 'user_not_found' ? 404 : 400;
        return res.status(status).json({ success: false, error: result?.reason || 'command_failed' });
      }

      res.json(result);
    } catch (error) {
      res.status(500).json({ success: false, error: error?.message || 'reading_state_command_failed' });
    }
  });

  return router;
}

export default {
  buildReadingStateRouter,
};
