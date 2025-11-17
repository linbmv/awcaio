import fs from 'fs/promises';
import path from 'path';

const configPath = path.join(process.cwd(), 'data', 'scheduled-messages.json');

// 身份验证 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
function isAdmin(req) {
  const adminSecret = process.env.ADMIN_SECRET;
  const appPassword = process.env.APP_PASSWORD;
  const authHeader = req.headers['authorization'];

  if (!authHeader) return false;

  const token = authHeader.replace('Bearer ', '');
  return token === adminSecret || token === appPassword;
}

// 读取配置
async function loadConfig() {
  try {
    const content = await fs.readFile(configPath, 'utf8');
    return JSON.parse(content);
  } catch (error) {
    return { messages: [], templates: [] };
  }
}

// 保存配置
async function saveConfig(config) {
  await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
}

export default async (req, res) => {
  const { method } = req;

  // 身份验证（GET请求不需要验证，方便前端读取）
  if (method !== 'GET' && !isAdmin(req)) {
    return res.status(401).json({ error: '未授权的访问' });
  }

  try {
    // 仅更新模板（不影响messages）
    if (method === 'PUT' && req.query?.scope === 'templates') {
      const config = await loadConfig();
      const { templates } = req.body || {};
      if (!Array.isArray(templates)) {
        return res.status(400).json({ error: 'templates 必须是数组' });
      }
      config.templates = templates;
      await saveConfig(config);
      return res.json({ success: true, templates: config.templates });
    }

    // GET - 获取所有定期消息和模板
    if (method === 'GET') {
      const config = await loadConfig();
      return res.json(config);
    }

    // POST - 创建新消息或触发任务
    if (method === 'POST') {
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

      // 创建新消息
      const config = await loadConfig();
      const newMessage = req.body;

      // 生成 ID
      newMessage.id = newMessage.id || `msg-${Date.now()}`;

      config.messages.push(newMessage);
      await saveConfig(config);

      // 重新加载调度器
      if (global.messageScheduler) {
        await global.messageScheduler.reload();
      }

      return res.json({ success: true, message: newMessage });
    }

    // PUT - 更新消息
    if (method === 'PUT') {
      const { id } = req.query;
      const config = await loadConfig();
      const index = config.messages.findIndex(m => m.id === id);

      if (index === -1) {
        return res.status(404).json({ error: '消息不存在' });
      }

      config.messages[index] = { ...config.messages[index], ...req.body };
      await saveConfig(config);

      // 重新加载调度器
      if (global.messageScheduler) {
        await global.messageScheduler.reload();
      }

      return res.json({ success: true, message: config.messages[index] });
    }

    // DELETE - 删除消息
    if (method === 'DELETE') {
      const { id } = req.query;
      const config = await loadConfig();
      const index = config.messages.findIndex(m => m.id === id);

      if (index === -1) {
        return res.status(404).json({ error: '消息不存在' });
      }

      config.messages.splice(index, 1);
      await saveConfig(config);

      // 重新加载调度器
      if (global.messageScheduler) {
        await global.messageScheduler.reload();
      }

      return res.json({ success: true });
    }

    return res.status(405).json({ error: '方法不允许' });
  } catch (error) {
    console.error('API 错误:', error);
    return res.status(500).json({ error: error.message });
  }
};
