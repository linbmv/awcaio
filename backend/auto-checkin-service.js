// 自动打卡服务：只保留实时消息打卡，批量补扫路径已删除。
import { resolveOperationalDayWindow } from './domain/checkin/recompute-service.js';

const DEFAULT_WINDOW_OVERLAP_MS = parseInt(process.env.AUTO_CHECKIN_WINDOW_OVERLAP_MS ?? '1800000', 10); // 30 分钟
const BATCH_BACKFILL_REMOVED_REASON = 'batch_backfill_removed';

class AutoCheckinService {
  constructor(db, whatsappServiceProvider) {
    this.db = db;
    this.whatsappService = null;
    this.getWhatsAppService =
      typeof whatsappServiceProvider === 'function'
        ? whatsappServiceProvider
        : async () => whatsappServiceProvider;
    this.isRunning = false;
  }

  async resolveWhatsAppService() {
    const service = await this.getWhatsAppService?.();
    if (service) {
      this.whatsappService = service;
    }
    return this.whatsappService;
  }

  async resolveOperationalContext(referenceTime = Date.now()) {
    const config = typeof this.db.getConfig === 'function'
      ? await this.db.getConfig()
      : { resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai' };

    const window = resolveOperationalDayWindow(referenceTime, config || {});
    const windowStart = window?.windowStart;
    const overlap = Number.isFinite(DEFAULT_WINDOW_OVERLAP_MS) ? DEFAULT_WINDOW_OVERLAP_MS : 0;
    const windowStartWithOverlap = Number.isFinite(windowStart)
      ? Math.max(0, windowStart - Math.max(0, overlap))
      : windowStart;

    return {
      operationalConfig: config || { resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai' },
      ...window,
      windowStartWithOverlap,
    };
  }

  // 启动自动打卡服务
  async start() {
    const config = await this.db.getAutoCheckinConfig();

    if (!config.enabled) {
      console.log('⏸️  自动打卡服务未启用');
      return;
    }

    console.log('🚀 自动打卡服务已启用实时监听模式');
    console.log('📅 已停用计划批量补扫，避免旧消息重复影响用户卡片');
    console.log(`👥 监控群组: ${config.monitoredGroups.length} 个`);
  }

  // 停止自动打卡服务
  stop() {
    console.log('⏹️  自动打卡实时监听由 WhatsApp 消息事件驱动，无批量任务需要停止');
  }

  async processGroupIncrementalMessages(groupId, options = {}) {
    const {
      operationalContext = null,
      referenceTime = Date.now(),
    } = options || {};

    const context = operationalContext || await this.resolveOperationalContext(referenceTime);
    return {
      success: false,
      disabled: true,
      reason: BATCH_BACKFILL_REMOVED_REASON,
      error: '批量补扫已停用；自动打卡只处理实时群消息',
      fetched: 0,
      saved: 0,
      processed: 0,
      detected: 0,
      skipped: 0,
      businessDate: context.businessDate,
      groupId,
    };
  }

  // 执行打卡检测
  async runCheckinDetection() {
    console.log('ℹ️ 计划批量补扫已停用；自动打卡只处理实时群消息');
    return { success: false, disabled: true, reason: BATCH_BACKFILL_REMOVED_REASON };
  }

  // 手动触发打卡检测（用于测试）
  async manualRun() {
    console.log('🔧 手动触发打卡检测...');
    return this.runCheckinDetection();
  }

  // 批量拉取所有监控群组的消息
  async fetchAllMonitoredGroups() {
    return { success: false, disabled: true, reason: BATCH_BACKFILL_REMOVED_REASON };
  }
}

export default AutoCheckinService;
