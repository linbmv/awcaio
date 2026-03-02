// api/scheduled-messages-routes.js
// 定时消息路由 - 使用标准Express路由结构和统一验证
import express from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../backend/middleware/auth.js';
import { readJSON, writeJSON } from '../backend/data-store.js';
import logger from '../backend/observability/logger/enhanced.js';
import { isInConnectionWindow, nextWindowInfo } from '../backend/services/whatsapp/connection-windows.js';

const router = express.Router();

async function loadConfig() {
  return await readJSON('data/scheduled-messages.json', {
    defaultValue: { messages: [], templates: [] }
  });
}

async function saveConfig(config) {
  await writeJSON('data/scheduled-messages.json', config);
}

// 注意:前端和数据使用 template 字段,但保持向后兼容 content

// GET - 获取所有定时消息和模板（需要助手权限）
router.get('/', requireAssistantAuth, async (req, res) => {
  try {
    const config = await loadConfig();
    const inWindow = isInConnectionWindow();
    res.json({
      ...config,
      connectionWindow: {
        active: inWindow,
        ...(inWindow ? {} : { next: nextWindowInfo() }),
      },
    });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// PUT - 更新模板（需要管理员权限，scope=templates）
router.put('/', requireAdminAuth, async (req, res) => {
  try {
    // 模板更新
    if (req.query?.scope === 'templates') {
      const config = await loadConfig();
      const { templates } = req.body || {};
      if (!Array.isArray(templates)) {
        return res.status(400).json({ error: 'templates 必须是数组' });
      }
      config.templates = templates;
      await saveConfig(config);
      return res.json({ success: true, templates: config.templates });
    }

    // 消息更新
    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ error: '缺少消息ID' });
    }

    const config = await loadConfig();
    const index = config.messages.findIndex(m => m.id === id);

    if (index === -1) {
      return res.status(404).json({ error: '消息不存在' });
    }

    const updates = { ...req.body };

    // 归一化为 template 字段(scheduler 使用此字段)
    if (updates.content && !updates.template) {
      updates.template = updates.content;
      delete updates.content;
    }

    config.messages[index] = { ...config.messages[index], ...updates };
    await saveConfig(config);

    if (global.messageScheduler) {
      await global.messageScheduler.reload();
    }

    const inWindow = isInConnectionWindow();
    res.json({
      success: true,
      message: config.messages[index],
      connectionWindow: {
        active: inWindow,
        ...(inWindow ? {} : { next: nextWindowInfo() }),
      },
    });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// POST - 创建新消息或触发任务（需要管理员权限）
router.post('/', requireAdminAuth, async (req, res) => {
  try {
    // 触发任务
    if (req.query?.action === 'trigger') {
      const { id } = req.query;
      if (!id) {
        return res.status(400).json({ error: '缺少任务ID' });
      }

      if (global.messageScheduler) {
        try {
          await global.messageScheduler.triggerJob(id);
          return res.json({ success: true, message: '任务已触发' });
        } catch (error) {
          return res.status(500).json({ error: error.message });
        }
      } else {
        return res.status(503).json({ error: '调度器未初始化' });
      }
    }

    // 创建新消息 - 手动验证(支持 template 和 content 字段)
    const { name, weekday, time, recipients, template, content } = req.body;

    if (!name || typeof name !== 'string') {
      return res.status(400).json({ error: '输入校验失败', details: ['name 必填且必须是字符串'] });
    }
    if (weekday === undefined || typeof weekday !== 'number') {
      return res.status(400).json({ error: '输入校验失败', details: ['weekday 必填且必须是数字'] });
    }
    if (!time || !/^\d{2}:\d{2}$/.test(time)) {
      return res.status(400).json({ error: '输入校验失败', details: ['time 必填且必须是 HH:MM 格式'] });
    }
    if (!Array.isArray(recipients)) {
      return res.status(400).json({ error: '输入校验失败', details: ['recipients 必填且必须是数组'] });
    }
    // 接受 template 或 content,优先使用 template
    const messageContent = template || content;
    if (!messageContent || typeof messageContent !== 'string') {
      return res.status(400).json({ error: '输入校验失败', details: ['template 或 content 必填且必须是字符串'] });
    }

    const config = await loadConfig();
    const newMessage = { ...req.body };
    newMessage.id = newMessage.id || `msg-${Date.now()}`;

    // 归一化为 template 字段(scheduler 使用此字段)
    if (content && !template) {
      newMessage.template = content;
      delete newMessage.content;
    }

    config.messages.push(newMessage);
    await saveConfig(config);

    if (global.messageScheduler) {
      await global.messageScheduler.reload();
    }

    const inWindow = isInConnectionWindow();
    return res.json({
      success: true,
      message: newMessage,
      connectionWindow: {
        active: inWindow,
        ...(inWindow ? {} : { next: nextWindowInfo() }),
      },
    });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// DELETE - 删除消息（需要管理员权限）
router.delete('/', requireAdminAuth, async (req, res) => {
  try {
    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ error: '缺少消息ID' });
    }

    const config = await loadConfig();
    const index = config.messages.findIndex(m => m.id === id);

    if (index === -1) {
      return res.status(404).json({ error: '消息不存在' });
    }

    config.messages.splice(index, 1);
    await saveConfig(config);

    if (global.messageScheduler) {
      await global.messageScheduler.reload();
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

export default router;
