// api/scheduled-messages-routes.js
// 定时消息路由 - 使用标准Express路由结构和统一验证
import express from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../backend/middleware/auth.js';
import { readJSON, writeJSON } from '../backend/data-store.js';
import logger from '../backend/observability/logger/enhanced.js';
import { isInConnectionWindow, nextWindowInfo } from '../backend/services/whatsapp/connection-windows.js';
import { registry } from '../backend/service-registry.js';

const router = express.Router();
const DEFAULT_BROADCAST_GROUP_KEY = 'daily';
const DEFAULT_SHARED_GROUP_MESSAGE_IDS = new Set([
  'daily-reading-plan',
  'daily-saint-calendar',
]);

async function loadConfig() {
  const config = await readJSON('data/scheduled-messages.json', {
    defaultValue: { messages: [], templates: [], broadcastGroups: {} }
  });

  return {
    messages: Array.isArray(config.messages) ? config.messages : [],
    templates: Array.isArray(config.templates) ? config.templates : [],
    broadcastGroups: config.broadcastGroups && typeof config.broadcastGroups === 'object' && !Array.isArray(config.broadcastGroups)
      ? config.broadcastGroups
      : {},
  };
}

async function saveConfig(config) {
  await writeJSON('data/scheduled-messages.json', config);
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
    throw new Error(`${fieldName} 必须是数组`);
  }

  const normalizedRecipients = [...new Set(
    recipients
      .map(recipient => typeof recipient === 'string' ? recipient.trim() : recipient)
      .filter(Boolean)
  )];

  const invalidRecipient = normalizedRecipients.find(recipient => typeof recipient !== 'string');
  if (invalidRecipient) {
    throw new Error(`${fieldName} 只能包含字符串`);
  }

  return normalizedRecipients;
}

function shouldUseDefaultBroadcastGroup(message = {}) {
  return DEFAULT_SHARED_GROUP_MESSAGE_IDS.has(message.id);
}

function normalizeMessageForSave(message = {}) {
  const normalizedMessage = { ...message };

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
    delete normalizedMessage.recipients;
  }

  return normalizedMessage;
}

function validateBroadcastGroupExists(config, groupKey) {
  if (!config.broadcastGroups[groupKey]) {
    throw new Error(`共享广播群组不存在: ${groupKey}`);
  }
}

async function reloadSchedulerIfNeeded() {
  if (registry.get('messageScheduler')) {
    await registry.get('messageScheduler').reload();
  }
}

// 注意:前端和数据使用 template 字段,但保持向后兼容 content

// GET - 获取所有定时消息和模板（需要助手权限）
router.get('/', requireAssistantAuth, async (req, res) => {
  try {
    const config = await loadConfig();
    res.json({
      ...config,
      connectionWindow: buildConnectionWindowPayload(),
    });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// PUT - 更新模板 / 消息 / 共享广播群组（需要管理员权限）
router.put('/', requireAdminAuth, async (req, res) => {
  try {
    const config = await loadConfig();

    if (req.query?.scope === 'templates') {
      const { templates } = req.body || {};
      if (!Array.isArray(templates)) {
        return res.status(400).json({ error: 'templates 必须是数组' });
      }
      config.templates = templates;
      await saveConfig(config);
      return res.json({ success: true, templates: config.templates });
    }

    if (req.query?.scope === 'broadcast-groups') {
      const { broadcastGroups } = req.body || {};
      if (!broadcastGroups || typeof broadcastGroups !== 'object' || Array.isArray(broadcastGroups)) {
        return res.status(400).json({ error: 'broadcastGroups 必须是对象' });
      }

      config.broadcastGroups = Object.fromEntries(
        Object.entries(broadcastGroups).map(([groupKey, recipients]) => [
          groupKey,
          normalizeRecipientsInput(recipients, `broadcastGroups.${groupKey}`),
        ])
      );

      await saveConfig(config);
      await reloadSchedulerIfNeeded();
      return res.json({
        success: true,
        broadcastGroups: config.broadcastGroups,
        connectionWindow: buildConnectionWindowPayload(),
      });
    }

    if (req.query?.scope === 'broadcast-group-members') {
      const groupKey = typeof req.query.groupKey === 'string' ? req.query.groupKey.trim() : '';
      if (!groupKey) {
        return res.status(400).json({ error: '缺少群组键名 groupKey' });
      }

      const action = req.query.action;
      validateBroadcastGroupExists(config, groupKey);

      if (action === 'add') {
        const { recipient } = req.body || {};
        if (!recipient || typeof recipient !== 'string') {
          return res.status(400).json({ error: 'recipient 必填且必须是字符串' });
        }
        config.broadcastGroups[groupKey] = normalizeRecipientsInput([
          ...config.broadcastGroups[groupKey],
          recipient,
        ], `broadcastGroups.${groupKey}`);
      } else if (action === 'remove') {
        const { recipient } = req.body || {};
        if (!recipient || typeof recipient !== 'string') {
          return res.status(400).json({ error: 'recipient 必填且必须是字符串' });
        }
        config.broadcastGroups[groupKey] = config.broadcastGroups[groupKey]
          .filter(item => item !== recipient.trim());
      } else {
        return res.status(400).json({ error: 'action 仅支持 add 或 remove' });
      }

      await saveConfig(config);
      await reloadSchedulerIfNeeded();
      return res.json({
        success: true,
        groupKey,
        recipients: config.broadcastGroups[groupKey],
        connectionWindow: buildConnectionWindowPayload(),
      });
    }

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ error: '缺少消息ID' });
    }

    const index = config.messages.findIndex(m => m.id === id);

    if (index === -1) {
      return res.status(404).json({ error: '消息不存在' });
    }

    const updates = { ...req.body };

    if (updates.content && !updates.template) {
      updates.template = updates.content;
      delete updates.content;
    }

    const mergedMessage = normalizeMessageForSave({ ...config.messages[index], ...updates });
    if (mergedMessage.broadcastGroup) {
      validateBroadcastGroupExists(config, mergedMessage.broadcastGroup);
    }
    config.messages[index] = mergedMessage;
    await saveConfig(config);
    await reloadSchedulerIfNeeded();

    res.json({
      success: true,
      message: config.messages[index],
      connectionWindow: buildConnectionWindowPayload(),
    });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// POST - 创建新消息或触发任务（需要管理员权限）
router.post('/', requireAdminAuth, async (req, res) => {
  try {
    if (req.query?.action === 'trigger') {
      const { id } = req.query;
      if (!id) {
        return res.status(400).json({ error: '缺少任务ID' });
      }

      if (registry.get('messageScheduler')) {
        try {
          await registry.get('messageScheduler').triggerJob(id);
          return res.json({ success: true, message: '任务已触发' });
        } catch (error) {
          return res.status(500).json({ error: error.message });
        }
      }
      return res.status(503).json({ error: '调度器未初始化' });
    }

    const { name, weekday, time, recipients, template, content } = req.body;

    if (!name || typeof name !== 'string') {
      return res.status(400).json({ error: '输入校验失败', details: ['name 必填且必须是字符串'] });
    }
    if (weekday === undefined || (typeof weekday !== 'number' && weekday !== '*')) {
      return res.status(400).json({ error: '输入校验失败', details: ['weekday 必填且必须是数字或 *'] });
    }
    if (!time || !/^\d{2}:\d{2}$/.test(time)) {
      return res.status(400).json({ error: '输入校验失败', details: ['time 必填且必须是 HH:MM 格式'] });
    }

    const messageContent = template || content;
    if (!messageContent || typeof messageContent !== 'string') {
      return res.status(400).json({ error: '输入校验失败', details: ['template 或 content 必填且必须是字符串'] });
    }

    const config = await loadConfig();
    const newMessage = { ...req.body };
    newMessage.id = newMessage.id || `msg-${Date.now()}`;

    if (content && !template) {
      newMessage.template = content;
      delete newMessage.content;
    }

    const usesSharedGroup = typeof newMessage.broadcastGroup === 'string' && newMessage.broadcastGroup.trim();
    if (!usesSharedGroup && !Array.isArray(recipients)) {
      return res.status(400).json({ error: '输入校验失败', details: ['recipients 必填且必须是数组，或提供 broadcastGroup'] });
    }

    const normalizedMessage = normalizeMessageForSave(newMessage);
    if (normalizedMessage.broadcastGroup) {
      validateBroadcastGroupExists(config, normalizedMessage.broadcastGroup);
    }

    config.messages.push(normalizedMessage);
    await saveConfig(config);
    await reloadSchedulerIfNeeded();

    return res.json({
      success: true,
      message: normalizedMessage,
      connectionWindow: buildConnectionWindowPayload(),
    });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// DELETE - 删除消息或共享广播群组（需要管理员权限）
router.delete('/', requireAdminAuth, async (req, res) => {
  try {
    const config = await loadConfig();

    if (req.query?.scope === 'broadcast-groups') {
      const groupKey = typeof req.query.groupKey === 'string' ? req.query.groupKey.trim() : '';
      if (!groupKey) {
        return res.status(400).json({ error: '缺少群组键名 groupKey' });
      }
      validateBroadcastGroupExists(config, groupKey);

      const inUse = config.messages.some(message => message.broadcastGroup === groupKey);
      if (inUse) {
        return res.status(400).json({ error: `共享广播群组仍被消息引用: ${groupKey}` });
      }

      delete config.broadcastGroups[groupKey];
      await saveConfig(config);
      await reloadSchedulerIfNeeded();
      return res.json({ success: true, broadcastGroups: config.broadcastGroups });
    }

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ error: '缺少消息ID' });
    }

    const index = config.messages.findIndex(m => m.id === id);

    if (index === -1) {
      return res.status(404).json({ error: '消息不存在' });
    }

    config.messages.splice(index, 1);
    await saveConfig(config);
    await reloadSchedulerIfNeeded();

    res.json({ success: true });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

export default router;
