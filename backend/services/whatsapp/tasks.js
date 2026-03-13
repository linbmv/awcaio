import { disconnect, ensureConnected, releaseConnection } from './connection-enhanced.js';
import { sendReadingPackages } from './messaging.js';
import { schedulerRegistry } from '../../scheduler/registry.js';

function getDateInTimezone(timezone = 'Asia/Shanghai') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

/**
 * 注册每日广播任务（读经/圣徒日历）
 * 注意：现在使用静态数据，不再需要 scraper 参数
 */
export function scheduleDailyBroadcast({ db, groups, timezone = 'Asia/Shanghai', sendAt = '1 4 * * *' }) {
  return schedulerRegistry.registerCron({
    id: 'whatsapp-daily-broadcast',
    name: 'WhatsApp 每日广播',
    cronTime: sendAt,
    timezone,
    handler: async () => {
      try {
        console.log('[WhatsApp] 开始每日广播任务');

        const today = getDateInTimezone(timezone);
        // 使用静态数据，db 会自动从本地文件或 Gist 获取
        const plan = await db.getBibleReadingPlan(today);
        const calendar = await db.getSaintCalendar(today, { forSend: true });

        await sendReadingPackages({
          groups,
          planContent: plan?.content || '',
          calendarContent: calendar?.content || ''
        });
        console.log('[WhatsApp] 每日广播任务完成');
      } catch (err) {
        console.error('[WhatsApp] 每日广播失败:', err);
      }
    }
  });
}

/**
 * 注册认证备份任务
 */
export function scheduleAuthBackup({ command = 'node scripts/backup-whatsapp-auth.js', timezone = 'Asia/Shanghai', cronTime = '0 2 * * *' }) {
  return schedulerRegistry.registerCron({
    id: 'whatsapp-auth-backup',
    name: 'WhatsApp 认证备份',
    cronTime,
    timezone,
    handler: async () => {
      console.log('[WhatsApp] 开始认证备份任务');
      const { exec } = await import('child_process');
      exec(command, (error, stdout, stderr) => {
        if (error) {
          console.error('[WhatsApp] 备份失败:', error);
        } else {
          console.log('[WhatsApp] 备份完成:', stdout);
        }
      });
    }
  });
}

/**
 * 在关键发送窗口前预热连接，避免 04:01/04:02 首次发送时还在建连。
 */
export function scheduleConnectionWarmup({
  timezone = 'Asia/Shanghai',
  cronTime = '59 3 * * *',
  ttlMs = 12 * 60 * 1000,
} = {}) {
  return schedulerRegistry.registerCron({
    id: 'whatsapp-connection-warmup',
    name: 'WhatsApp 发送前预热连接',
    cronTime,
    timezone,
    handler: async () => {
      const leaseReason = 'scheduled-warmup';
      try {
        console.log('[WhatsApp] 开始预热连接');
        await ensureConnected(false, {
          reason: leaseReason,
          ttlMs,
          metadata: { source: 'scheduler-warmup' },
        });
        console.log('[WhatsApp] 预热连接完成');
      } catch (err) {
        releaseConnection(leaseReason);
        console.error('[WhatsApp] 预热连接失败:', err);
        throw err;
      }
    }
  });
}

/**
 * 工具：断开任务（用于窗口结束）
 */
export function scheduleDisconnect(cronTime, timezone = 'Asia/Shanghai') {
  return schedulerRegistry.registerCron({
    id: `whatsapp-disconnect-${cronTime}`,
    name: 'WhatsApp 定时断开',
    cronTime,
    timezone,
    handler: async () => {
      try {
        console.log('[WhatsApp] 定时断开任务');
        await disconnect();
      } catch (err) {
        console.error('[WhatsApp] 定时断开失败:', err);
      }
    }
  });
}