import { db } from './_lib/db.js';

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      // 获取用户阅读状态
      const { date } = req.query;
      const userId = req.headers['user-id']; // 从请求头获取用户ID

      if (!userId || !date) {
        return res.status(400).json({ error: '缺少用户ID或日期参数' });
      }

      const status = await db.getUserReadingStatus(userId, date);
      res.status(200).json(status || { is_read: false });
    }

    if (req.method === 'POST') {
      // 更新用户阅读状态
      const { date } = req.body;
      const userId = req.headers['user-id']; // 从请求头获取用户ID

      if (!userId || !date) {
        return res.status(400).json({ error: '缺少用户ID或日期参数' });
      }

      const status = await db.updateUserReadingStatus(userId, date, {
        is_read: true,
        read_time: new Date().toISOString()
      });

      res.status(200).json(status);
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error('用户读经状态管理错误:', error);
    res.status(500).json({ error: '服务器错误' });
  }
}