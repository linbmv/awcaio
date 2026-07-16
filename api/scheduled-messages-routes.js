// api/scheduled-messages-routes.js
// 定时消息路由 - 使用标准Express路由结构和统一验证
import express from 'express';
import { randomUUID } from 'node:crypto';
import { requireAdminAuth, requireAssistantAuth } from '../backend/middleware/auth.js';
import { JSON_NO_CHANGE, readJSON, updateJSON } from '../backend/data-store.js';
import {
  ScheduleDefinitionError,
  validateScheduledMessagesConfig,
} from '../backend/domain/scheduling/scheduled-message-definition.js';
import logger from '../backend/observability/logger/enhanced.js';
import { isInConnectionWindow, nextWindowInfo } from '../backend/services/whatsapp/connection-windows.js';
import { registry } from '../backend/service-registry.js';
import {
  buildTriggerFailureResult,
  normalizeTriggerResult,
  sendTriggerResponse,
  triggerErrorToResult,
} from './_lib/scheduler-trigger-response.js';

const router = express.Router();
const CONFIG_PATH = 'data/scheduled-messages.json';
const DEFAULT_CONFIG = Object.freeze({
  messages: [],
  templates: [],
  broadcastGroups: {},
});
const DEFAULT_BROADCAST_GROUP_KEY = 'daily';
const DEFAULT_SHARED_GROUP_MESSAGE_IDS = new Set([
  'daily-reading-plan',
  'daily-saint-calendar',
]);
let configMutationQueue = Promise.resolve();

class ScheduledMessagesRouteError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'ScheduledMessagesRouteError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

class SchedulerReloadError extends Error {
  constructor(cause, rollbackStatus) {
    super('调度器重新加载失败');
    this.name = 'SchedulerReloadError';
    this.code = 'SCHEDULER_RELOAD_FAILED';
    this.cause = cause;
    this.rollbackStatus = rollbackStatus;
  }
}

function cloneJSON(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeConfig(config) {
  const source = config && typeof config === 'object' && !Array.isArray(config)
    ? config
    : {};

  return {
    ...source,
    messages: Array.isArray(source.messages) ? source.messages : [],
    templates: Array.isArray(source.templates) ? source.templates : [],
    broadcastGroups: source.broadcastGroups
      && typeof source.broadcastGroups === 'object'
      && !Array.isArray(source.broadcastGroups)
      ? source.broadcastGroups
      : {},
  };
}

function configsMatch(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function enqueueConfigMutation(operation) {
  const queued = configMutationQueue.catch(() => {}).then(operation);
  configMutationQueue = queued;
  return queued.finally(() => {
    if (configMutationQueue === queued) {
      configMutationQueue = Promise.resolve();
    }
  });
}

async function loadConfig() {
  const rawConfig = await readJSON(CONFIG_PATH, {
    defaultValue: DEFAULT_CONFIG,
  });
  const config = rawConfig === null ? DEFAULT_CONFIG : rawConfig;
  validateConfigForPersistence(config);
  return normalizeConfig(config);
}

function buildConnectionWindowPayload() {
  const inWindow = isInConnectionWindow();
  return {
    active: inWindow,
    ...(inWindow ? {} : { next: nextWindowInfo() }),
  };
}

function normalizeRecipientsInput(recipients, fieldName = 'recipients') {
  if (!Array.isArray(recipients)) {
    throw new ScheduledMessagesRouteError(
      400,
      'INVALID_RECIPIENTS',
      `${fieldName} 必须是数组`,
    );
  }

  const normalizedRecipients = [...new Set(
    recipients
      .map(recipient => typeof recipient === 'string' ? recipient.trim() : recipient)
      .filter(Boolean)
  )];

  const invalidRecipient = normalizedRecipients.find(recipient => typeof recipient !== 'string');
  if (invalidRecipient !== undefined) {
    throw new ScheduledMessagesRouteError(
      400,
      'INVALID_RECIPIENTS',
      `${fieldName} 只能包含字符串`,
    );
  }

  return normalizedRecipients;
}

function shouldUseDefaultBroadcastGroup(message = {}) {
  return DEFAULT_SHARED_GROUP_MESSAGE_IDS.has(message.id);
}

function normalizeMessageForSave(message = {}) {
  const normalizedMessage = { ...message };

  if (!Object.prototype.hasOwnProperty.call(normalizedMessage, 'timezone')) {
    normalizedMessage.timezone = 'Asia/Shanghai';
  }
  if (!Object.prototype.hasOwnProperty.call(normalizedMessage, 'variables')) {
    normalizedMessage.variables = {};
  }

  if (typeof normalizedMessage.broadcastGroup === 'string') {
    normalizedMessage.broadcastGroup = normalizedMessage.broadcastGroup.trim();
    if (!normalizedMessage.broadcastGroup) {
      delete normalizedMessage.broadcastGroup;
    }
  }

  if (Array.isArray(normalizedMessage.recipients)) {
    normalizedMessage.recipients = normalizeRecipientsInput(normalizedMessage.recipients);
  }

  if (!normalizedMessage.broadcastGroup && shouldUseDefaultBroadcastGroup(normalizedMessage)) {
    normalizedMessage.broadcastGroup = DEFAULT_BROADCAST_GROUP_KEY;
  }

  // 共享群组是唯一接收者权威；禁止同时持久化一份容易过期的 recipients 副本。
  if (normalizedMessage.broadcastGroup) {
    delete normalizedMessage.recipients;
  }

  return normalizedMessage;
}

function validateBroadcastGroupExists(config, groupKey) {
  if (!config.broadcastGroups[groupKey]) {
    throw new ScheduledMessagesRouteError(
      404,
      'BROADCAST_GROUP_NOT_FOUND',
      `共享广播群组不存在: ${groupKey}`,
    );
  }
}

async function reloadSchedulerIfNeeded() {
  const scheduler = registry.get('messageScheduler');
  if (scheduler && typeof scheduler.reload === 'function') {
    await scheduler.reload();
  }
}

async function mutateConfigAndReload(mutator) {
  return enqueueConfigMutation(async () => {
    let previousConfig = cloneJSON(DEFAULT_CONFIG);
    let committedConfig = null;

    const persistedConfig = await updateJSON(CONFIG_PATH, async (rawConfig) => {
      const currentConfig = rawConfig === null ? DEFAULT_CONFIG : rawConfig;
      // 先验证原始持久化形态，禁止把损坏配置静默归一化为空结构后覆盖证据。
      validateConfigForPersistence(currentConfig);
      previousConfig = cloneJSON(currentConfig);
      const workingConfig = normalizeConfig(cloneJSON(currentConfig));
      const candidateConfig = await mutator(workingConfig);
      // 所有 CRUD（包括 DELETE）统一在真正写入前经过同一权威校验。
      validateConfigForPersistence(candidateConfig);
      const normalizedCandidate = normalizeConfig(candidateConfig);
      committedConfig = cloneJSON(normalizedCandidate);
      return normalizedCandidate;
    }, { defaultValue: DEFAULT_CONFIG });

    try {
      await reloadSchedulerIfNeeded();
      return normalizeConfig(persistedConfig);
    } catch (reloadError) {
      let rollbackStatus = 'skipped';
      let rollbackError = null;

      try {
        await updateJSON(CONFIG_PATH, (currentConfig) => {
          if (!configsMatch(currentConfig, committedConfig)) {
            return JSON_NO_CHANGE;
          }
          rollbackStatus = 'restored';
          return previousConfig;
        }, { defaultValue: DEFAULT_CONFIG });
      } catch (error) {
        rollbackStatus = 'failed';
        rollbackError = error;
      }

      // reload() 可能已停止旧任务；回滚后尽力恢复旧配置对应的内存任务。
      try {
        await reloadSchedulerIfNeeded();
      } catch (recoveryError) {
        logger.error('定时消息配置回滚后恢复调度器失败:', {
          error: recoveryError?.message || String(recoveryError),
        });
      }

      logger.error('定时消息配置已写入但调度器重载失败:', {
        error: reloadError?.message || String(reloadError),
        rollbackStatus,
        rollbackError: rollbackError?.message,
      });
      throw new SchedulerReloadError(reloadError, rollbackStatus);
    }
  });
}

function validateConfigForPersistence(config) {
  return validateScheduledMessagesConfig(config, { allowEnvPlaceholders: true });
}

function sendRouteError(res, error) {
  if (error instanceof ScheduleDefinitionError || error?.code === 'SCHEDULE_VALIDATION_FAILED') {
    return res.status(422).json({
      success: false,
      error: '输入校验失败',
      code: 'SCHEDULE_VALIDATION_FAILED',
      details: Array.isArray(error.details) ? error.details : [],
    });
  }

  if (error instanceof ScheduledMessagesRouteError) {
    return res.status(error.status).json({
      success: false,
      error: error.message,
      code: error.code,
      ...(error.details === undefined ? {} : { details: error.details }),
    });
  }

  if (error instanceof SchedulerReloadError) {
    return res.status(500).json({
      success: false,
      error: '调度器重新加载失败',
      code: error.code,
      rollback: error.rollbackStatus,
    });
  }

  logger.error('定时消息配置 API 错误:', {
    error: error?.message || String(error),
  });
  return res.status(500).json({
    success: false,
    error: '定时消息配置操作失败',
    code: 'CONFIG_OPERATION_FAILED',
  });
}

// 定时消息 template 字段为唯一权威；W2-T9 后下线了 content 兼容字段

// GET - 获取所有定时消息和模板（需要助手权限）
router.get('/', requireAssistantAuth, async (req, res) => {
  try {
    const config = await loadConfig();
    res.json({
      ...config,
      connectionWindow: buildConnectionWindowPayload(),
    });
  } catch (error) {
    sendRouteError(res, error);
  }
});

// PUT - 更新模板 / 消息 / 共享广播群组（需要管理员权限）
router.put('/', requireAdminAuth, async (req, res) => {
  try {
    if (req.query?.scope === 'templates') {
      const { templates } = req.body || {};
      if (!Array.isArray(templates)) {
        throw new ScheduledMessagesRouteError(
          400,
          'INVALID_TEMPLATES',
          'templates 必须是数组',
        );
      }

      const config = await mutateConfigAndReload((currentConfig) => {
        const candidateConfig = { ...currentConfig, templates: cloneJSON(templates) };
        return validateConfigForPersistence(candidateConfig);
      });
      return res.json({ success: true, templates: config.templates });
    }

    if (req.query?.scope === 'broadcast-groups') {
      const { broadcastGroups } = req.body || {};
      if (!broadcastGroups || typeof broadcastGroups !== 'object' || Array.isArray(broadcastGroups)) {
        throw new ScheduledMessagesRouteError(
          400,
          'INVALID_BROADCAST_GROUPS',
          'broadcastGroups 必须是对象',
        );
      }

      const normalizedBroadcastGroups = Object.fromEntries(
        Object.entries(broadcastGroups).map(([groupKey, recipients]) => [
          groupKey.trim(),
          normalizeRecipientsInput(recipients, `broadcastGroups.${groupKey}`),
        ])
      );

      const config = await mutateConfigAndReload((currentConfig) => {
        const candidateConfig = {
          ...currentConfig,
          broadcastGroups: normalizedBroadcastGroups,
        };
        return validateConfigForPersistence(candidateConfig);
      });
      return res.json({
        success: true,
        broadcastGroups: config.broadcastGroups,
        connectionWindow: buildConnectionWindowPayload(),
      });
    }

    if (req.query?.scope === 'broadcast-group-members') {
      const groupKey = typeof req.query.groupKey === 'string' ? req.query.groupKey.trim() : '';
      if (!groupKey) {
        throw new ScheduledMessagesRouteError(
          400,
          'MISSING_BROADCAST_GROUP_KEY',
          '缺少群组键名 groupKey',
        );
      }

      const action = req.query.action;
      if (action !== 'add' && action !== 'remove') {
        throw new ScheduledMessagesRouteError(
          400,
          'INVALID_BROADCAST_GROUP_ACTION',
          'action 仅支持 add 或 remove',
        );
      }

      const { recipient } = req.body || {};
      if (typeof recipient !== 'string' || !recipient.trim()) {
        throw new ScheduledMessagesRouteError(
          400,
          'INVALID_RECIPIENT',
          'recipient 必填且必须是非空字符串',
        );
      }

      const normalizedRecipient = recipient.trim();
      const config = await mutateConfigAndReload((currentConfig) => {
        validateBroadcastGroupExists(currentConfig, groupKey);
        const currentRecipients = currentConfig.broadcastGroups[groupKey];
        const nextRecipients = action === 'add'
          ? normalizeRecipientsInput(
            [...currentRecipients, normalizedRecipient],
            `broadcastGroups.${groupKey}`,
          )
          : currentRecipients.filter(item => item !== normalizedRecipient);
        const candidateConfig = {
          ...currentConfig,
          broadcastGroups: {
            ...currentConfig.broadcastGroups,
            [groupKey]: nextRecipients,
          },
        };
        return validateConfigForPersistence(candidateConfig);
      });
      return res.json({
        success: true,
        groupKey,
        recipients: config.broadcastGroups[groupKey],
        connectionWindow: buildConnectionWindowPayload(),
      });
    }

    const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!id) {
      throw new ScheduledMessagesRouteError(400, 'MISSING_MESSAGE_ID', '缺少消息ID');
    }

    const updates = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? { ...req.body }
      : {};

    if ('content' in updates) {
      throw new ScheduledMessagesRouteError(
        400,
        'CONTENT_FIELD_NOT_SUPPORTED',
        'content 字段已下线，请改用 template',
      );
    }
    if ('id' in updates) {
      throw new ScheduledMessagesRouteError(
        400,
        'MESSAGE_ID_IMMUTABLE',
        'id 字段不可修改',
      );
    }

    let savedMessage = null;
    const config = await mutateConfigAndReload((currentConfig) => {
      const index = currentConfig.messages.findIndex(message => message.id === id);
      if (index === -1) {
        throw new ScheduledMessagesRouteError(404, 'MESSAGE_NOT_FOUND', '消息不存在');
      }

      savedMessage = normalizeMessageForSave({
        ...currentConfig.messages[index],
        ...updates,
        id,
      });
      const messages = currentConfig.messages.slice();
      messages[index] = savedMessage;
      const candidateConfig = { ...currentConfig, messages };
      return validateConfigForPersistence(candidateConfig);
    });

    res.json({
      success: true,
      message: config.messages.find(message => message.id === savedMessage.id),
      connectionWindow: buildConnectionWindowPayload(),
    });
  } catch (error) {
    sendRouteError(res, error);
  }
});

// POST - 创建新消息或触发任务（需要管理员权限）
router.post('/', requireAdminAuth, async (req, res) => {
  try {
    if (req.query?.action === 'trigger') {
      const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      if (!id) {
        return sendTriggerResponse(
          res,
          buildTriggerFailureResult(null, 'MISSING_JOB_ID', '缺少任务ID'),
        );
      }

      const scheduler = registry.get('messageScheduler');
      if (!scheduler || typeof scheduler.triggerJob !== 'function') {
        return sendTriggerResponse(
          res,
          buildTriggerFailureResult(id, 'SCHEDULER_UNAVAILABLE', '调度器未初始化'),
        );
      }

      try {
        const result = normalizeTriggerResult(await scheduler.triggerJob(id), id);
        return sendTriggerResponse(res, result);
      } catch (error) {
        logger.error('触发定时任务失败:', {
          jobId: id,
          error: error?.message || String(error),
        });
        return sendTriggerResponse(res, triggerErrorToResult(error, id));
      }
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {};
    if ('content' in body) {
      throw new ScheduledMessagesRouteError(
        400,
        'CONTENT_FIELD_NOT_SUPPORTED',
        'content 字段已下线，请改用 template',
      );
    }

    const newMessage = normalizeMessageForSave({
      ...body,
      id: typeof body.id === 'string' && body.id.trim()
        ? body.id.trim()
        : `msg-${randomUUID()}`,
      ...(
        Object.prototype.hasOwnProperty.call(body, 'enabled')
          ? {}
          : { enabled: false }
      ),
    });

    const config = await mutateConfigAndReload((currentConfig) => {
      const candidateConfig = {
        ...currentConfig,
        messages: [...currentConfig.messages, newMessage],
      };
      return validateConfigForPersistence(candidateConfig);
    });
    const savedMessage = config.messages.find(message => message.id === newMessage.id);

    return res.status(201).json({
      success: true,
      message: savedMessage,
      connectionWindow: buildConnectionWindowPayload(),
    });
  } catch (error) {
    sendRouteError(res, error);
  }
});

// DELETE - 删除消息或共享广播群组（需要管理员权限）
router.delete('/', requireAdminAuth, async (req, res) => {
  try {
    if (req.query?.scope === 'broadcast-groups') {
      const groupKey = typeof req.query.groupKey === 'string' ? req.query.groupKey.trim() : '';
      if (!groupKey) {
        throw new ScheduledMessagesRouteError(
          400,
          'MISSING_BROADCAST_GROUP_KEY',
          '缺少群组键名 groupKey',
        );
      }

      const config = await mutateConfigAndReload((currentConfig) => {
        validateBroadcastGroupExists(currentConfig, groupKey);
        const inUse = currentConfig.messages.some(
          message => message.broadcastGroup === groupKey,
        );
        if (inUse) {
          throw new ScheduledMessagesRouteError(
            400,
            'BROADCAST_GROUP_IN_USE',
            `共享广播群组仍被消息引用: ${groupKey}`,
          );
        }

        const broadcastGroups = { ...currentConfig.broadcastGroups };
        delete broadcastGroups[groupKey];
        return { ...currentConfig, broadcastGroups };
      });
      return res.json({ success: true, broadcastGroups: config.broadcastGroups });
    }

    const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!id) {
      throw new ScheduledMessagesRouteError(400, 'MISSING_MESSAGE_ID', '缺少消息ID');
    }

    await mutateConfigAndReload((currentConfig) => {
      const index = currentConfig.messages.findIndex(message => message.id === id);
      if (index === -1) {
        throw new ScheduledMessagesRouteError(404, 'MESSAGE_NOT_FOUND', '消息不存在');
      }
      return {
        ...currentConfig,
        messages: currentConfig.messages.filter((_, messageIndex) => messageIndex !== index),
      };
    });

    res.json({ success: true });
  } catch (error) {
    sendRouteError(res, error);
  }
});

export default router;
