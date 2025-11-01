import { db } from './_lib/db.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { date, type } = req.query;

    if (!date) {
      return res.status(400).json({ error: '缺少日期参数' });
    }

    let result;
    if (type === 'reading') {
      result = await db.getBibleReadingPlan(date);
    } else if (type === 'calendar') {
      result = await db.getSaintCalendar(date);
    } else {
      // 返回完整的每日内容
      const readingPlan = await db.getBibleReadingPlan(date);
      const saintCalendar = await db.getSaintCalendar(date);
      result = { readingPlan, saintCalendar };
    }

    if (!result) {
      return res.status(404).json({ error: '未找到指定日期的内容' });
    }

    res.status(200).json(result);
  } catch (error) {
    console.error('获取每日计划失败:', error);
    res.status(500).json({ error: '服务器错误' });
  }
}