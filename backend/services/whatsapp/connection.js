import cron from 'node-cron';

let serviceInstance = null;
let injectedDeps = null;

/**
 * 动态导入增强 WhatsApp 服务并保持单例
 */
export async function getService() {
  if (!serviceInstance) {
    const module = await import('../../api/whatsapp-enhanced.js');
    serviceInstance = module.default || module;
  }
  return serviceInstance;
}

/**
 * 依赖注入（db、reportParser、scheduler 等）
 */
export async function injectDependencies(deps = {}) {
  const service = await getService();
  injectedDeps = { ...(injectedDeps || {}), ...deps };

  if (deps.readingReportParser) {
    service.readingReportParser = deps.readingReportParser;
  }
  if (deps.messageScheduler) {
    deps.messageScheduler.setDependencies(service, deps.db);
  }
  if (deps.autoCheckinService) {
    deps.autoCheckinService.setDependencies(deps.db, service);
  }
}

/**
 * 确保连接（可传入强制重连 flag）
 */
export async function ensureConnected(force = false) {
  const service = await getService();
  if (!service.isConnected() || force) {
    await service.connect();
  }
  return service;
}

/**
 * 主动断开连接
 */
export async function disconnect() {
  if (serviceInstance?.isConnected()) {
    await serviceInstance.sock?.end();
  }
}

/**
 * 注册定时连接/断开任务
 */
export function scheduleConnectionWindows(windows = [], timezone = 'Asia/Shanghai') {
  windows.forEach(({ connectAt, disconnectAt }) => {
    if (connectAt) {
      cron.schedule(connectAt, async () => {
        try {
          console.log(`[WhatsApp] 定时连接任务: ${connectAt}`);
          await ensureConnected();
        } catch (err) {
          console.error('[WhatsApp] 连接任务失败:', err);
        }
      }, { timezone });
    }
    if (disconnectAt) {
      cron.schedule(disconnectAt, async () => {
        try {
          console.log(`[WhatsApp] 定时断开任务: ${disconnectAt}`);
          await disconnect();
        } catch (err) {
          console.error('[WhatsApp] 断开任务失败:', err);
        }
      }, { timezone });
    }
  });
}