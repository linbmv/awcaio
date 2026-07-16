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
import {
  normalizeOptionalReadingStateBusinessDate,
  normalizeReadingStateUserId,
  ReadingStateInputError,
} from '../domain/checkin/reading-state-input.js';

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeCommandRequest(command, field = 'command') {
  if (!isPlainObject(command)) {
    throw new ValidationError(`${field} 必须是对象`, field);
  }

  const userId = normalizeReadingStateUserId(command.userId, { field: `${field}.userId` });
  v.required(command.action, `${field}.action`);
  v.string(command.action, `${field}.action`);
  if (!command.action.trim()) {
    throw new ValidationError(`${field}.action 必填`, `${field}.action`);
  }
  if (command.payload !== undefined && !isPlainObject(command.payload)) {
    throw new ValidationError(`${field}.payload 必须是对象`, `${field}.payload`);
  }

  return {
    ...command,
    userId,
    payload: command.payload || {},
    businessDate: normalizeOptionalReadingStateBusinessDate(
      command.businessDate,
      { field: `${field}.businessDate` },
    ),
  };
}

function sendInputValidationError(error, res, next) {
  if (error instanceof ValidationError || error instanceof ReadingStateInputError) {
    return res.status(400).json({
      success: false,
      error: error.message,
      details: [error.message],
    });
  }
  return next(error);
}

function validateReadingStateCommandRequest(req, res, next) {
  try {
    req.readingStateCommand = normalizeCommandRequest(req.body || {}, 'command');
    return next();
  } catch (error) {
    return sendInputValidationError(error, res, next);
  }
}

function validateReadingStateBatchRequest(req, res, next) {
  try {
    // 整批命令先完成规范化；任何一条失败时不得执行前面的合法命令。
    req.readingStateCommands = req.body.commands.map((command, index) => (
      normalizeCommandRequest(command, `commands[${index}]`)
    ));
    return next();
  } catch (error) {
    return sendInputValidationError(error, res, next);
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
      const userId = normalizeReadingStateUserId(req.params.userId);
      const user = await db.getUserById?.(userId);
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
      if (error instanceof ReadingStateInputError) {
        return res.status(400).json({ success: false, error: error.message });
      }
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
      const { userId, action, payload, businessDate } = req.readingStateCommand;
      const result = await executeReadingStateCommand({
        db,
        userId,
        action,
        payload,
        source: String(req.readingStateCommand.source || 'admin_card').trim() || 'admin_card',
        businessDate,
        operator: resolveOperator(req),
      });

      if (!result?.success) {
        const status = result?.reason === 'user_not_found' ? 404 : 400;
        return res.status(status).json({ success: false, error: result?.reason || 'command_failed' });
      }

      return res.json(result);
    } catch (error) {
      if (error instanceof ReadingStateInputError) {
        return res.status(400).json({ success: false, error: error.message });
      }
      return res.status(500).json({ success: false, error: error?.message || 'reading_state_command_failed' });
    }
  });

  router.post('/commands/batch', requireAdminAuth, validateBodyCollect({
    commands: [v.required, v.array],
  }), validateReadingStateBatchRequest, async (req, res) => {
    try {
      const results = [];
      for (const command of req.readingStateCommands) {
        const result = await executeReadingStateCommand({
          db,
          userId: command.userId,
          action: command?.action,
          payload: command.payload,
          source: String(command?.source || 'batch_command').trim() || 'batch_command',
          businessDate: command.businessDate,
          operator: resolveOperator(req),
        });
        results.push({
          userId: command.userId,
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
      if (error instanceof ReadingStateInputError) {
        return res.status(400).json({ success: false, error: error.message });
      }
      res.status(500).json({ success: false, error: error?.message || 'batch_command_failed' });
    }
  });

  return router;
}

export default {
  buildReadingStateRouter,
};

