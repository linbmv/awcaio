import { getService, ensureConnected, disconnect, injectDependencies, scheduleConnectionWindows } from './connection.js';
import * as messaging from './messaging.js';
import * as tasks from './tasks.js';

const defaultConfig = {
  timezone: process.env.TIMEZONE || 'Asia/Shanghai',
  connectionWindows: [
    { connectAt: '50 3 * * *', disconnectAt: '10 4 * * *' },
    { connectAt: '50 9 * * *', disconnectAt: '20 10 * * *' },
    { connectAt: '20 22 * * *', disconnectAt: '10 23 * * *' },
  ],
};

let initialized = false;

/**
 * 初始化函数：注入依赖 + 注册连接窗口 + 可选任务
 */
export async function initialize({ db, scraper, messageScheduler, readingReportParser, autoCheckinService, groups = [], config = {} } = {}) {
  if (initialized) {
    console.log('[WhatsApp] 服务已初始化，跳过重复初始化');
    return;
  }

  console.log('[WhatsApp] 开始初始化服务...');

  // 注入依赖
  await injectDependencies({ db, messageScheduler, readingReportParser, autoCheckinService });

  // 合并配置
  const mergedConfig = { ...defaultConfig, ...config };

  // 注册连接窗口
  scheduleConnectionWindows(mergedConfig.connectionWindows, mergedConfig.timezone);
  console.log('[WhatsApp] 连接窗口已配置:', mergedConfig.connectionWindows);

  // 注册每日广播任务
  if (groups.length && db && scraper) {
    tasks.scheduleDailyBroadcast({ db, scraper, groups, timezone: mergedConfig.timezone });
    console.log('[WhatsApp] 每日广播任务已配置');
  }

  // 注册认证备份任务
  tasks.scheduleAuthBackup({ timezone: mergedConfig.timezone });
  console.log('[WhatsApp] 认证备份任务已配置');

  initialized = true;
  console.log('[WhatsApp] 服务初始化完成');
}

export default {
  initialize,
  ensureConnected,
  disconnect,
  getService,
  messaging,
  tasks,
};