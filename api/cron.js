// api/cron.js - 定时任务
import { db } from './_lib/db.js';
import { generateStatisticsText } from './_lib/utils.js';

export default async function handler(req, res) {
  // Vercel Cron 通常使用 GET 请求
  console.log(`Cron handler called with method: ${req.method}, URL: ${req.url}`);

  // 验证是否来自 Vercel Cron
  const authHeader = req.headers['authorization'];
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`;

  if (!process.env.CRON_SECRET) {
    console.error('CRON_SECRET 环境变量未设置');
    return res.status(500).json({ error: '服务器配置错误：CRON_SECRET 未设置' });
  }

  if (!authHeader) {
    console.error('缺少 Authorization 头');
    return res.status(401).json({ error: '缺少 Authorization 头' });
  }

  if (authHeader !== expectedAuth) {
    console.error('定时任务验证失败，接收到的认证头:', authHeader, '期望:', expectedAuth);
    return res.status(401).json({ error: '未授权的访问' });
  }

  try {
    console.log('开始执行定时任务 at', new Date().toISOString());

    // 第一步：检查并抓取当日数据
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0]; // YYYY-MM-DD

    let readingPlan = await db.getBibleReadingPlan(todayStr);
    if (!readingPlan) {
      console.log('今日数据不存在，启动抓取...');

      // 调用每日抓取脚本
      try {
        const { dailyScrape } = await import('../scripts/daily-scraper.cjs');
        const scrapeSuccess = await dailyScrape();

        if (scrapeSuccess) {
          // 重新获取数据
          readingPlan = await db.getBibleReadingPlan(todayStr);
          console.log('✅ 抓取完成，已更新今日数据');
        } else {
          console.log('⚠️ 抓取失败，使用备用数据');
        }
      } catch (scrapeError) {
        console.error('❌ 抓取过程出错:', scrapeError.message);
      }
    } else {
      console.log('✅ 今日数据已存在，跳过抓取');
    }

    const saintCalendar = await db.getSaintCalendar(todayStr);

    // 获取所有用户和配置
    const users = await db.getUsers();
    console.log(`获取到 ${users.length} 个用户`);

    const config = await db.getConfig();
    const maxUnreadDays = config.maxUnreadDays || 7;
    console.log(`最大未读天数配置: ${maxUnreadDays}`);

    // 发送到指定的三个WhatsApp群组
    if (readingPlan && saintCalendar) {
      const whatsappGroups = [
        process.env.WHATSAPP_GROUP_1,
        process.env.WHATSAPP_GROUP_2,
        process.env.WHATSAPP_GROUP_3
      ];

      for (const group of whatsappGroups) {
        if (group) {
          try {
            // 发送读经计划
            await sendWhatsAppMessage(group, readingPlan.content);
            console.log(`读经计划已发送到群组: ${group}`);

            // 发送圣徒日历
            await sendWhatsAppMessage(group, saintCalendar.content);
            console.log(`圣徒日历已发送到群组: ${group}`);
          } catch (sendError) {
            console.error(`发送到群组 ${group} 失败:`, sendError);
          }
        }
      }
    }

    // 重置用户读经状态
    let processedUsers = 0;
    for (const user of users) {
      if (!user.frozen) {
        if (!user.isRead) {
          user.unreadDays++;
          if (user.unreadDays >= maxUnreadDays) {
            user.frozen = true;
            user.unreadDays = maxUnreadDays;
            console.log(`用户 ${user.name} 已被冻结，未读天数: ${user.unreadDays}`);
          } else {
            console.log(`用户 ${user.name} 未读天数增加到: ${user.unreadDays}`);
          }
        } else {
          user.isRead = false;
          user.unreadDays = 1;
          console.log(`用户 ${user.name} 状态重置为未读`);
        }

        // 重置用户当日读经状态
        await db.updateUserReadingStatus(user.id, todayStr, {
          is_read: false,
          read_time: null
        });

        await db.updateUser(user.id, {
          isRead: user.isRead,
          unreadDays: user.unreadDays,
          frozen: user.frozen
        });
        processedUsers++;
      } else {
        console.log(`用户 ${user.name} 已被冻结，跳过处理`);
      }
    }

    await db.updateLastResetTime();
    console.log(`定时任务完成。处理了 ${processedUsers} 个用户，总共 ${users.length} 个用户。`);

    res.json({
      message: 'Cron job executed successfully',
      processedUsers: processedUsers,
      totalUsers: users.length,
      readingPlan: !!readingPlan,
      saintCalendar: !!saintCalendar,
      result: users.length
    });
  } catch (error) {
    console.error('Cron job failed:', error);
    res.status(500).json({ error: 'Cron job failed', details: error.message });
  }
}

// 发送WhatsApp消息的辅助函数
async function sendWhatsAppMessage(to, message) {
  try {
    // 在Serverless环境中，使用require来加载CommonJS模块
    const whatsappSenderModule = require('./whatsapp-sender.js');

    // 模拟API请求和响应对象来调用模块
    const req = {
      method: 'POST',
      body: { to, message }
    };

    let responseSent = false;
    let responseData = null;
    let responseStatus = 200;

    const res = {
      setHeader: () => {},
      status: (status) => {
        responseStatus = status;
        return {
          json: (data) => {
            responseData = data;
            responseSent = true;
          }
        };
      }
    };

    // 调用whatsapp-sender模块
    await whatsappSenderModule(req, res);

    if (responseSent) {
      if (responseStatus >= 200 && responseStatus < 300) {
        return responseData;
      } else {
        throw new Error(responseData?.error || `HTTP Error: ${responseStatus}`);
      }
    } else {
      throw new Error('No response received from WhatsApp sender');
    }
  } catch (error) {
    console.error('发送WhatsApp消息失败:', error);
    throw error;
  }
}
