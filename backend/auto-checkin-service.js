// 自动打卡服务 - 定时拉取群组消息并识别打卡
import cron from 'node-cron';

class AutoCheckinService {
  constructor(db, whatsappService) {
    this.db = db;
    this.whatsappService = whatsappService;
    this.scheduledTask = null;
    this.isRunning = false;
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

    // 解析时间 (格式: HH:mm)
    const [hour, minute] = config.scheduleTime.split(':');

    // 创建cron表达式: 分 时 * * *
    const cronExpression = `${minute} ${hour} * * *`;

    this.scheduledTask = cron.schedule(cronExpression, async () => {
      await this.runCheckinDetection();
    });

    console.log('✅ 自动打卡服务已启动');
  }

  // 停止自动打卡服务
  stop() {
    if (this.scheduledTask) {
      this.scheduledTask.stop();
      this.scheduledTask = null;
      console.log('⏹️  自动打卡服务已停止');
    }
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
      const today = new Date().toISOString().split('T')[0];

      // 获取所有用户
      const users = await this.db.getUsers();
      const userMap = new Map();

      // 建立WhatsApp ID到用户的映射
      users.forEach(user => {
        if (user.whatsapp_contact_id) {
          userMap.set(user.whatsapp_contact_id, user);
        }
      });

      let totalDetected = 0;

      // 遍历监控的群组
      for (const groupId of config.monitoredGroups) {
        console.log(`📱 检查群组: ${groupId}`);

        // 获取今天的消息
        const messages = await this.db.getWhatsAppMessages({
          chatId: groupId,
          fromDate: `${today}T00:00:00.000Z`,
          toDate: `${today}T23:59:59.999Z`
        });

        console.log(`  找到 ${messages.length} 条消息`);

        // 分析每条消息
        for (const message of messages) {
          const detected = await this.detectCheckin(message, config.keywords, userMap, today);
          if (detected) {
            totalDetected++;
          }
        }
      }

      // 更新最后运行时间
      config.lastRun = new Date().toISOString();
      await this.db.saveAutoCheckinConfig(config);

      console.log(`✅ 打卡检测完成，共识别 ${totalDetected} 条打卡记录`);
    } catch (error) {
      console.error('❌ 打卡检测失败:', error);
    } finally {
      this.isRunning = false;
    }
  }

  // 检测单条消息是否为打卡
  async detectCheckin(message, keywords, userMap, date) {
    try {
      // 检查消息内容是否包含关键词
      const content = message.message.toLowerCase();
      const hasKeyword = keywords.some(keyword => content.includes(keyword.toLowerCase()));

      if (!hasKeyword) {
        return false;
      }

      // 获取发送者的WhatsApp ID
      const whatsappId = message.from.id;
      const user = userMap.get(whatsappId);

      if (!user) {
        console.log(`  ⚠️  未找到关联用户: ${whatsappId}`);
        return false;
      }

      // 检查今天是否已经打卡
      const existingCheckins = await this.db.getCheckinRecords({
        userId: user.id,
        date: date
      });

      if (existingCheckins.length > 0) {
        console.log(`  ℹ️  用户 ${user.name} 今天已打卡，跳过`);
        return false;
      }

      // 保存打卡记录
      await this.db.saveCheckinRecord({
        userId: user.id,
        whatsappId: whatsappId,
        date: date,
        messageId: message.id,
        content: message.message,
        timestamp: message.timestamp,
        autoDetected: true
      });

      // 更新用户的读经状态
      await this.db.updateUserReadingStatus(user.id, date, {
        completed: true,
        timestamp: message.timestamp,
        source: 'whatsapp-auto'
      });

      console.log(`  ✅ 检测到打卡: ${user.name} (${whatsappId})`);
      return true;
    } catch (error) {
      console.error('  ❌ 检测打卡失败:', error);
      return false;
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

      if (!this.whatsappService.isConnected()) {
        console.log('⚠️  WhatsApp未连接，无法拉取消息');
        return { success: false, error: 'WhatsApp未连接' };
      }

      // 使用WhatsApp服务拉取消息
      const messages = await this.whatsappService.fetchMessages(groupId, limit);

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
        await new Promise(resolve => setTimeout(resolve, 1000));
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
