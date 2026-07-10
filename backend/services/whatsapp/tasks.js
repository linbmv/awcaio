import { ensureConnected, releaseConnection } from './connection-enhanced.js';
import { schedulerRegistry } from '../../scheduler/registry.js';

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
