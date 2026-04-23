import { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';
import { validateBodyCollect, validators as v } from '../middleware/validation.js';
import {
  acceptCurrentUserStateAsFinal,
  executeReadingStateCommand,
  READING_STATE_ACTIONS,
} from '../domain/checkin/reading-state-command-service.js';
import {
  buildReadingStateTimeline,
  decorateUserReadingStateMeta,
} from '../domain/checkin/reading-state-presentation-service.js';
import { inspectCriticalDevotionalFiles } from '../domain/checkin/data-health-service.js';

const ASSISTANT_ALLOWED_ACTIONS = new Set([
  READING_STATE_ACTIONS.MARK_READ,
  READING_STATE_ACTIONS.SET_UNREAD_DAYS,
]);

const ADMIN_ONLY_ACTIONS = new Set([
  READING_STATE_ACTIONS.FREEZE_USER,
  READING_STATE_ACTIONS.UNFREEZE_USER,
  READING_STATE_ACTIONS.LEGACY_SNAPSHOT,
]);

function resolveOperator(req) {
  return {
    operatorId: req.admin?.sub || req.admin?.username || req.admin?.name || null,
    operatorRole: req.admin?.role || null,
  };
}

export function buildReadingStateRouter({ db }) {
  const router = Router();

  router.get('/timeline/:userId', requireAssistantAuth, async (req, res) => {
    try {
      const user = await db.getUserById?.(req.params.userId);
      if (!user) {
        return res.status(404).json({ success: false, error: 'user_not_found' });
      }

      const [records, events, auditEntries] = await Promise.all([
        typeof db.getCheckinRecords === 'function' ? db.getCheckinRecords({ userId: user.id }) : [],
        typeof db.listReadingStateEvents === 'function' ? db.listReadingStateEvents({ userId: user.id, final: true }) : [],
        typeof db.listReadingStateAuditEntries === 'function' ? db.listReadingStateAuditEntries({ userId: user.id }) : [],
      ]);

      const latestStateEvent = events.at(-1) || null;
      const latestAuditEntry = auditEntries[0] || null;
      res.json({
        success: true,
        user: {
          ...user,
          readingStateMeta: decorateUserReadingStateMeta({
            user,
            latestStateEvent,
            latestAuditEntry,
          }),
        },
        timeline: buildReadingStateTimeline({ records, stateEvents: events, auditEntries }),
      });
    } catch (error) {
      res.status(500).json({ success: false, error: error?.message || 'timeline_failed' });
    }
  });

  router.get('/health', requireAssistantAuth, async (_req, res) => {
    try {
      res.json(await inspectCriticalDevotionalFiles());
    } catch (error) {
      res.status(500).json({ success: false, error: error?.message || 'health_check_failed' });
    }
  });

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

  router.post('/commands/accept-current', requireAdminAuth, validateBodyCollect({
    userId: [v.required, v.string],
    businessDate: [v.optional(v.string)],
  }), async (req, res) => {
    try {
      const result = await acceptCurrentUserStateAsFinal({
        db,
        userId: req.body?.userId,
        businessDate: req.body?.businessDate,
        source: String(req.body?.source || 'admin_accept_current_state').trim() || 'admin_accept_current_state',
        operator: resolveOperator(req),
      });

      if (!result?.success) {
        const status = result?.reason === 'user_not_found' ? 404 : 400;
        return res.status(status).json({ success: false, error: result?.reason || 'accept_current_failed' });
      }

      return res.json(result);
    } catch (error) {
      return res.status(500).json({ success: false, error: error?.message || 'accept_current_failed' });
    }
  });

  router.post('/commands/batch', requireAdminAuth, validateBodyCollect({
    commands: [v.required, v.array],
  }), async (req, res) => {
    try {
      const commands = Array.isArray(req.body?.commands) ? req.body.commands : [];
      const results = [];
      for (const command of commands) {
        const result = command?.acceptCurrent === true
          ? await acceptCurrentUserStateAsFinal({
            db,
            userId: command?.userId,
            businessDate: command?.businessDate || null,
            source: String(command?.source || 'batch_accept_current_state').trim() || 'batch_accept_current_state',
            operator: resolveOperator(req),
          })
          : await executeReadingStateCommand({
            db,
            userId: command?.userId,
            action: command?.action,
            payload: command?.payload || {},
            source: String(command?.source || 'batch_command').trim() || 'batch_command',
            businessDate: command?.businessDate || null,
            operator: resolveOperator(req),
          });
        results.push({
          userId: command?.userId || null,
          action: command?.action || null,
          success: Boolean(result?.success),
          reason: result?.reason || null,
          updates: result?.updates || null,
        });
      }

      res.json({
        success: results.every(item => item.success),
        results,
      });
    } catch (error) {
      res.status(500).json({ success: false, error: error?.message || 'batch_command_failed' });
    }
  });

  return router;
}

export default {
  buildReadingStateRouter,
};
