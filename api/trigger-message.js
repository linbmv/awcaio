import logger from '../backend/observability/logger/enhanced.js';
import { registry } from '../backend/service-registry.js';

export default async (req, res) => {
  const { method } = req;
  const { id } = req.query;

  if (method !== 'POST') {
    return res.status(405).json({ error: '方法不允许' });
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
