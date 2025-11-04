import { db } from './_lib/db.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { date: queryDate, type } = req.query;

    let date;
    if (queryDate) {
      date = queryDate;
    } else {
      const today = new Date();
      date = today.toISOString().split('T')[0];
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