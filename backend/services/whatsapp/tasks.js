import cron from 'node-cron';
import { ensureConnected, disconnect } from './connection.js';
import { sendReadingPackages } from './messaging.js';

/**
 * 注册每日广播任务（读经/圣徒日历）
 * 注意：现在使用静态数据，不再需要 scraper 参数
 */
export function scheduleDailyBroadcast({ db, groups, timezone = 'Asia/Shanghai', sendAt = '1 4 * * *' }) {
  cron.schedule(sendAt, async () => {
    try {
      console.log('[WhatsApp] 开始每日广播任务');
      await ensureConnected();

      const today = new Date().toISOString().split('T')[0];
      // 使用静态数据，db 会自动从本地文件或 Gist 获取
      const plan = await db.getBibleReadingPlan(today);
      const calendar = await db.getSaintCalendar(today);

      await sendReadingPackages({
        groups,
        planContent: plan?.content || '',
        calendarContent: calendar?.content || ''
      });
      console.log('[WhatsApp] 每日广播任务完成');
    } catch (err) {
      console.error('[WhatsApp] 每日广播失败:', err);
    }
  }, { timezone });
}

/**
 * 注册认证备份任务
 */
export function scheduleAuthBackup({ command = 'node scripts/backup-whatsapp-auth.js', timezone = 'Asia/Shanghai', cronTime = '0 2 * * *' }) {
  cron.schedule(cronTime, async () => {
    console.log('[WhatsApp] 开始认证备份任务');
    const { exec } = await import('child_process');
    exec(command, (error, stdout, stderr) => {
      if (error) {
        console.error('[WhatsApp] 备份失败:', error);
      } else {
        console.log('[WhatsApp] 备份完成:', stdout);
      }
    });
  }, { timezone });
}

/**
 * 工具：断开任务（用于窗口结束）
 */
export function scheduleDisconnect(cronTime, timezone = 'Asia/Shanghai') {
  cron.schedule(cronTime, async () => {
    try {
      console.log('[WhatsApp] 定时断开任务');
      await disconnect();
    } catch (err) {
      console.error('[WhatsApp] 定时断开失败:', err);
    }
  }, { timezone });
}