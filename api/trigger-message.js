// 身份验证
function isAdmin(req) {
  const secret = process.env.ADMIN_SECRET || process.env.APP_PASSWORD;
  const authHeader = req.headers['authorization'];

  if (!authHeader) return false;

  const token = authHeader.replace('Bearer ', '');
  return token === secret;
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
    if (!global.messageScheduler) {
      return res.status(500).json({ error: '调度器未初始化' });
    }

    await global.messageScheduler.triggerJob(id);

    return res.json({ success: true, message: '消息已发送' });
  } catch (error) {
    console.error('触发消息失败:', error);
    return res.status(500).json({ error: error.message });
  }
};
