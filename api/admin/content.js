import { db } from '../_lib/db.js';

export default async function handler(req, res) {
  // 验证管理员权限 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
  const authHeader = req.headers['authorization'];
  const adminSecret = process.env.ADMIN_SECRET;
  const appPassword = process.env.APP_PASSWORD;

  if (authHeader !== `Bearer ${adminSecret}` && authHeader !== `Bearer ${appPassword}`) {
    return res.status(401).json({ error: '未授权的访问' });
  }

  try {
    if (req.method === 'POST') {
      // 批量导入读经计划
      if (req.body.type === 'bible-reading-plans') {
        const result = await db.saveBibleReadingPlans(req.body.data);
        return res.status(200).json(result);
      }

      // 批量导入圣徒日历
      if (req.body.type === 'saint-calendar') {
        const result = await db.saveSaintCalendar(req.body.data);
        return res.status(200).json(result);
      }
    }

    if (req.method === 'GET') {
      // 获取特定日期的读经计划
      if (req.query.type === 'bible-reading-plan' && req.query.date) {
        const plan = await db.getBibleReadingPlan(req.query.date);
        return res.status(200).json(plan || {});
      }

      // 获取特定日期的圣徒日历
      if (req.query.type === 'saint-calendar' && req.query.date) {
        const calendar = await db.getSaintCalendar(req.query.date);
        return res.status(200).json(calendar || {});
      }
    }

    res.status(400).json({ error: '无效的请求' });
  } catch (error) {
    console.error('管理员内容管理错误:', error);
    res.status(500).json({ error: '服务器错误' });
  }
}