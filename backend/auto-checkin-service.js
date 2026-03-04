// 自动打卡服务 - 定时拉取群组消息并识别打卡
import { setTimeout as sleep } from 'timers/promises';
import checkinDetector from './checkin-detector.js';
import { buildUserLookupMap } from '../api/_lib/user-mapping.js';
import { schedulerRegistry } from './scheduler/registry.js';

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

  // 启动自动打卡服务
  async start() {
    const config = await this.db.getAutoCheckinConfig();

    if (!config.enabled) {
      console.log('⏸️  自动打卡服务未启用');
      return;
    }

    console.log('🚀 启动自动打卡服务...');
    console.log(`📅 计划时间: ${config.scheduleTime}`);
    console.log(`👥 监控群组: ${config.monitoredGroups.length} 个`);

    const [hour, minute] = config.scheduleTime.split(':');
    const cronExpression = `${minute} ${hour} * * *`;

    schedulerRegistry.registerCron({
      id: 'auto-checkin',
      name: '自动打卡检测',
      cronTime: cronExpression,
      timezone: 'Asia/Shanghai',
      handler: () => this.runCheckinDetection(),
    });

    console.log('✅ 自动打卡服务已启动');
  }

  // 停止自动打卡服务
  stop() {
    schedulerRegistry.stopTask('auto-checkin');
    console.log('⏹️  自动打卡服务已停止');
  }

  // 执行打卡检测
  async runCheckinDetection() {
    if (this.isRunning) {
      console.log('⚠️  打卡检测正在运行中，跳过本次执行');
      return;
    }

    this.isRunning = true;
    console.log('🔍 开始执行打卡检测...');

    try {
      const config = await this.db.getAutoCheckinConfig();
      const now = new Date();
      const today = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Shanghai'
      }).format(now);

      // 步骤1：先拉取所有监控群组的最新消息
      const whatsappService = await this.resolveWhatsAppService();
      if (whatsappService?.isConnected()) {
        console.log('📥 拉取最新消息...');
        for (const groupId of config.monitoredGroups) {
          try {
            await this.fetchAndSaveMessages(groupId, 200);
            // 每个群组之间延迟500ms，避免频率限制
            await sleep(500);
          } catch (error) {
            console.warn(`⚠️  拉取群组 ${groupId} 消息失败:`, error.message);
          }
        }
      } else {
        console.log('⚠️  WhatsApp未连接，跳过消息拉取，使用本地缓存消息');
      }

      // 步骤2：获取所有用户并建立统一映射（集中复用 user-mapping）
      const users = await this.db.getUsers();
      const userMap = buildUserLookupMap(users);

      let totalDetected = 0;
      let totalSkipped = 0;

      // 步骤3：遍历监控的群组，检测打卡
      for (const groupId of config.monitoredGroups) {
        console.log(`📱 检查群组: ${groupId}`);

        // 获取今天（Asia/Shanghai）的消息（使用时间戳范围）
        const [year, month, day] = today.split('-').map(Number);
        const utcStart = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - (8 * 60 * 60 * 1000);
        const utcEnd = Date.UTC(year, month - 1, day, 23, 59, 59, 999) - (8 * 60 * 60 * 1000);
        const todayStart = utcStart;
        const todayEnd = utcEnd;

        const messages = await this.db.getWhatsAppMessages({
          chatId: groupId,
          fromTimestamp: todayStart,
          toTimestamp: todayEnd
        });

        console.log(`  找到 ${messages.length} 条消息`);

        // 使用统一检测引擎分析每条消息
        for (const message of messages) {
          const result = await checkinDetector.detectAndSave(message, config, this.db, userMap);

          if (result.success) {
            totalDetected += result.saved || 0;
            totalSkipped += result.skipped || 0;
            const daysText = Number.isFinite(Number(result.days)) ? `${result.days} 天` : '未标注天数';
            console.log(`  ✅ 检测到打卡: ${result.userName} (${result.mode === 'proxy' ? '代打卡' : '自己打卡'}), 保存 ${result.saved} 条, 覆盖 ${daysText}`);
          } else if (result.reason === 'user_not_found') {
            console.log(`  ⚠️  未找到用户: ${result.extractedName || result.senderJid}`);
          }
        }
      }

      // 更新最后运行时间
      config.lastRun = new Date().toISOString();
      await this.db.saveAutoCheckinConfig(config);

      console.log(`✅ 打卡检测完成，共识别 ${totalDetected} 条打卡记录，跳过 ${totalSkipped} 条已存在记录`);
    } catch (error) {
      console.error('❌ 打卡检测失败:', error);
    } finally {
      this.isRunning = false;
    }
  }

  // 手动触发打卡检测（用于测试）
  async manualRun() {
    console.log('🔧 手动触发打卡检测...');
    await this.runCheckinDetection();
  }

  // 拉取并保存群组消息
  async fetchAndSaveMessages(groupId, limit = 100) {
    try {
      console.log(`📥 拉取群组消息: ${groupId}`);

      const whatsappService = await this.resolveWhatsAppService();
      if (!whatsappService?.isConnected()) {
        console.log('⚠️  WhatsApp未连接，无法拉取消息');
        return { success: false, error: 'WhatsApp未连接' };
      }

      // 使用WhatsApp服务拉取消息
      const messages = await whatsappService.fetchMessages(groupId, limit);

      if (!messages || messages.length === 0) {
        console.log('  没有新消息');
        return { success: true, saved: 0 };
      }

      // 保存到数据库
      const result = await this.db.saveWhatsAppMessages(messages);

      // 保存用户 JID 记录
      try {
        for (const msg of messages) {
          if (msg.from && msg.from.id) {
            await this.db.upsertUserJid(msg.from.id, {
              displayName: msg.from.name || msg.from.pushName || null,
              lastSeenAt: msg.timestamp || Date.now(),
              lastMessageId: msg.id || null
            });
          }
        }
      } catch (jidError) {
        console.warn('⚠️  保存用户JID失败:', jidError.message);
      }

      console.log(`  ✅ 保存了 ${result.saved} 条新消息`);
      return result;
    } catch (error) {
      console.error('❌ 拉取消息失败:', error);
      return { success: false, error: error.message };
    }
  }

  // 批量拉取所有监控群组的消息
  async fetchAllMonitoredGroups() {
    try {
      const config = await this.db.getAutoCheckinConfig();

      if (config.monitoredGroups.length === 0) {
        console.log('⚠️  没有配置监控群组');
        return { success: false, error: '没有配置监控群组' };
      }

      console.log(`📥 开始拉取 ${config.monitoredGroups.length} 个群组的消息...`);

      const results = [];

      for (const groupId of config.monitoredGroups) {
        const result = await this.fetchAndSaveMessages(groupId);
        results.push({ groupId, ...result });

        // 每个群组之间延迟1秒
        await sleep(1000);
      }

      const totalSaved = results.reduce((sum, r) => sum + (r.saved || 0), 0);

      console.log(`✅ 批量拉取完成，共保存 ${totalSaved} 条新消息`);

      return { success: true, results, totalSaved };
    } catch (error) {
      console.error('❌ 批量拉取失败:', error);
      return { success: false, error: error.message };
    }
  }
}

export default AutoCheckinService;
