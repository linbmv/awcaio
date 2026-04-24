import { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';
import { validateBodyCollect, validators as v } from '../middleware/validation.js';
import { ValidationError } from '../observability/errors/error-types.js';
import { executeReadingStateCommand } from '../domain/checkin/reading-state-command-service.js';
import {
  buildReadingStateTimeline,
  decorateUserReadingStateMeta,
} from '../domain/checkin/reading-state-presentation-service.js';
import { inspectCriticalDevotionalFiles } from '../domain/checkin/data-health-service.js';

function validateReadingStateUserId(value, name) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return;
  }
  if (typeof value === 'string' && value.trim()) {
    return;
  }
  throw new ValidationError('\u7528\u6237\u7f16\u53f7\u65e0\u6548\uff0c\u8bf7\u5237\u65b0\u9875\u9762\u540e\u91cd\u8bd5', name);
}

function normalizeReadingStateUserId(value) {
  return String(value ?? '').trim();
}

function validateReadingStateCommandRequest(req, res, next) {
  try {
    const body = req.body || {};
    v.required(body.userId, 'userId');
    validateReadingStateUserId(body.userId, 'userId');
    v.required(body.action, 'action');
    v.string(body.action, 'action');
    v.optional(v.string)(body.businessDate, 'businessDate');
    return next();
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(400).json({
        success: false,
        error: error.message,
        details: [error.message],
      });
    }
    return next(error);
  }
}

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

  router.post('/commands', requireAdminAuth, validateReadingStateCommandRequest, async (req, res) => {
    try {
      const { userId, action, payload = {}, businessDate } = req.body || {};
      const result = await executeReadingStateCommand({
        db,
        userId: normalizeReadingStateUserId(userId),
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

      return res.json(result);
    } catch (error) {
      return res.status(500).json({ success: false, error: error?.message || 'reading_state_command_failed' });
    }
  });

  router.post('/commands/batch', requireAdminAuth, validateBodyCollect({
    commands: [v.required, v.array],
  }), async (req, res) => {
    try {
      const commands = Array.isArray(req.body?.commands) ? req.body.commands : [];
      const results = [];
      for (const command of commands) {
        const result = await executeReadingStateCommand({
          db,
          userId: normalizeReadingStateUserId(command?.userId),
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


