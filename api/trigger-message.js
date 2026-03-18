import logger from '../backend/observability/logger/enhanced.js';
import { registry } from '../backend/service-registry.js';

// 身份验证 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
function isAdmin(req) {
  const adminSecret = process.env.ADMIN_SECRET;
  const appPassword = process.env.APP_PASSWORD;
  const authHeader = req.headers['authorization'];

  if (!authHeader) return false;

  const token = authHeader.replace('Bearer ', '');
  return token === adminSecret || token === appPassword;
}

export default async (req, res) => {
  const { method } = req;
  const { id } = req.query;

  if (method !== 'POST') {
    return res.status(405).json({ error: '方法不允许' });
  }

  // 身份验证
  if (!isAdmin(req)) {
    return res.status(401).json({ error: '未授权的访问' });
  }

  try {
    if (!registry.get('messageScheduler')) {
      return res.status(500).json({ error: '调度器未初始化' });
    }

    await registry.get('messageScheduler').triggerJob(id);

    return res.json({ success: true, message: '消息已发送' });
  } catch (error) {
    logger.error('触发消息失败:', { error: error.message });
    return res.status(500).json({ error: error.message });
  }
};
