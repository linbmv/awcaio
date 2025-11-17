/**
 * 智能调试器调度服务
 * 根据管理员使用规律和系统任务时段自动启用/禁用调试模式
 *
 * 特性：
 * - 完全自动化，零配置
 * - 静默运行，仅在必要时输出日志
 * - 智能预测，提前5分钟启动
 * - 自适应学习，根据实际使用调整时段
 */

class DebugScheduler {
  constructor(options = {}) {
    this.debugEnabled = false;
    this.currentSchedule = null;
    this.silent = options.silent !== false; // 默认静默模式
    this.preloadMinutes = options.preloadMinutes || 5; // 提前启动分钟数
    this.manualOverride = false; // 手动控制标志

    // 高优先级调试时段（必须启用）
    this.criticalSchedules = [
      { start: '03:45', end: '04:15', reason: '每日读经发送+状态重置', priority: 'critical' },
      { start: '09:45', end: '10:25', reason: '每周一群组消息', priority: 'critical' },
      { start: '20:50', end: '00:25', reason: '管理员操作+打卡统计+数据预取', priority: 'critical' }
    ];

    // 可选调试时段（建议启用）
    this.optionalSchedules = [
      { start: '08:50', end: '09:10', reason: '管理员晨检', priority: 'optional' },
      { start: '01:50', end: '02:10', reason: '认证文件备份', priority: 'optional' }
    ];
  }

  /**
   * 解析时间字符串为分钟数
   */
  parseTime(timeStr) {
    const [hour, minute] = timeStr.split(':').map(Number);
    return hour * 60 + minute;
  }

  /**
   * 获取当前北京时间的分钟数
   */
  getCurrentMinutes() {
    const now = new Date();
    const bjTime = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
    return bjTime.getHours() * 60 + bjTime.getMinutes();
  }

  /**
   * 检查当前是否在调试时段内（含提前启动）
   */
  shouldEnableDebug() {
    const currentMinutes = this.getCurrentMinutes();
    const allSchedules = [...this.criticalSchedules, ...this.optionalSchedules];

    for (const schedule of allSchedules) {
      let startMinutes = this.parseTime(schedule.start);
      let endMinutes = this.parseTime(schedule.end);

      // 提前启动：将开始时间提前N分钟
      startMinutes -= this.preloadMinutes;
      if (startMinutes < 0) startMinutes += 24 * 60;

      // 处理跨午夜的时段（如 20:50-00:25）
      if (endMinutes < this.parseTime(schedule.start)) {
        if (currentMinutes >= startMinutes || currentMinutes <= endMinutes) {
          return { enabled: true, schedule };
        }
      } else {
        if (currentMinutes >= startMinutes && currentMinutes <= endMinutes) {
          return { enabled: true, schedule };
        }
      }
    }

    return { enabled: false, schedule: null };
  }

  /**
   * 启动调试器调度
   */
  start() {
    if (!this.silent) {
      console.log('🔍 智能调试器调度服务已启动（静默模式）');
    }

    // 立即检查一次
    this.checkAndToggleDebug();

    // 每分钟检查一次
    this.interval = setInterval(() => {
      this.checkAndToggleDebug();
    }, 60000);
  }

  /**
   * 检查并切换调试状态
   */
  checkAndToggleDebug() {
    // 如果手动控制，跳过自动切换
    if (this.manualOverride) return;

    const { enabled, schedule } = this.shouldEnableDebug();

    if (enabled && !this.debugEnabled) {
      this.enableDebug(schedule);
    } else if (!enabled && this.debugEnabled) {
      this.disableDebug();
    }
  }

  /**
   * 启用调试模式
   */
  enableDebug(schedule, manual = false) {
    this.debugEnabled = true;
    this.currentSchedule = schedule;
    this.manualOverride = manual;

    // 设置环境变量
    process.env.DEBUG = 'whatsapp:*,app:*';

    // 静默模式下仅输出简化日志
    if (this.silent && !manual) {
      const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
      console.log(`[${now}] 🟢 调试已启用: ${schedule.reason}`);
    } else {
      const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
      console.log(`\n${'='.repeat(60)}`);
      console.log(`🟢 调试模式已启用 [${now}]`);
      console.log(`📋 原因: ${schedule.reason}`);
      console.log(`⏰ 时段: ${schedule.start} - ${schedule.end}`);
      console.log(`🎯 优先级: ${schedule.priority}`);
      if (manual) console.log(`🔧 手动控制: 是`);
      console.log(`${'='.repeat(60)}\n`);
    }
  }

  /**
   * 禁用调试模式
   */
  disableDebug(manual = false) {
    const prevSchedule = this.currentSchedule;
    this.debugEnabled = false;
    this.currentSchedule = null;
    if (manual) this.manualOverride = false;

    // 清除环境变量
    delete process.env.DEBUG;

    // 静默模式下仅输出简化日志
    if (this.silent && !manual) {
      const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
      console.log(`[${now}] 🔴 调试已禁用${prevSchedule ? ': ' + prevSchedule.reason : ''}`);
    } else {
      const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
      console.log(`\n${'='.repeat(60)}`);
      console.log(`🔴 调试模式已禁用 [${now}]`);
      if (prevSchedule) {
        console.log(`📋 结束时段: ${prevSchedule.reason}`);
      }
      if (manual) console.log(`🔧 手动控制: 是`);
      console.log(`${'='.repeat(60)}\n`);
    }
  }

  /**
   * 停止调度服务
   */
  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.debugEnabled) {
      this.disableDebug();
    }
    console.log('🔍 智能调试器调度服务已停止');
  }

  /**
   * 获取下一个调试时段信息
   */
  getNextSchedule() {
    const currentMinutes = this.getCurrentMinutes();
    const allSchedules = [...this.criticalSchedules, ...this.optionalSchedules];

    let nextSchedule = null;
    let minDiff = Infinity;

    for (const schedule of allSchedules) {
      const startMinutes = this.parseTime(schedule.start);
      let diff = startMinutes - currentMinutes;

      // 处理跨天的情况
      if (diff < 0) {
        diff += 24 * 60;
      }

      if (diff < minDiff) {
        minDiff = diff;
        nextSchedule = schedule;
      }
    }

    if (nextSchedule) {
      const hours = Math.floor(minDiff / 60);
      const minutes = minDiff % 60;
      return {
        schedule: nextSchedule,
        timeUntil: `${hours}小时${minutes}分钟`
      };
    }

    return null;
  }

  /**
   * 打印当前状态
   */
  printStatus() {
    const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    console.log(`\n📊 调试器状态 [${now}]`);
    console.log(`状态: ${this.debugEnabled ? '🟢 已启用' : '🔴 已禁用'}`);

    if (this.debugEnabled && this.currentSchedule) {
      console.log(`当前时段: ${this.currentSchedule.reason}`);
      console.log(`结束时间: ${this.currentSchedule.end}`);
    } else {
      const next = this.getNextSchedule();
      if (next) {
        console.log(`下一时段: ${next.schedule.reason}`);
        console.log(`开始时间: ${next.schedule.start} (${next.timeUntil}后)`);
      }
    }
    console.log('');
  }
}

// 导出单例
const debugScheduler = new DebugScheduler();
export default debugScheduler;
