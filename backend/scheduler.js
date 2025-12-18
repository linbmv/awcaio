import cron from 'node-cron';
import fs from 'fs/promises';
import path from 'path';

// 单例实例
let instance = null;

class MessageScheduler {
  constructor() {
    if (instance) {
      return instance;
    }

    this.jobs = new Map();
    this.config = { messages: [] };
    this.configPath = null;
    this.whatsappService = null;
    this.dbModule = null;

    instance = this;
  }

  // 设置依赖
  setDependencies(whatsappService, dbModule) {
    this.whatsappService = whatsappService;
    this.dbModule = dbModule;
  }

  // 加载配置
  async loadConfig(configPath) {
    try {
      this.configPath = configPath || path.join(process.cwd(), 'data', 'scheduled-messages.json');
      const content = await fs.readFile(this.configPath, 'utf8');
      const parsed = JSON.parse(content);

      // 校验配置
      if (!Array.isArray(parsed.messages)) {
        throw new Error('配置文件格式错误：messages 必须是数组');
      }

      // 替换环境变量占位符
      this.config = this.replaceEnvVars(parsed);

      console.log(`✅ 已加载 ${this.config.messages.length} 个定期消息配置`);
      return this.config;
    } catch (error) {
      console.error('❌ 加载定期消息配置失败:', error.message);
      this.config = { messages: [] };
      return this.config;
    }
  }

  // 替换环境变量占位符
  replaceEnvVars(config) {
    const json = JSON.stringify(config);
    const replaced = json.replace(/\$\{([A-Z_]+)\}/g, (match, varName) => {
      return process.env[varName] || match;
    });
    return JSON.parse(replaced);
  }

  // 保存配置
  async saveConfig(config) {
    try {
      if (!this.configPath) {
        throw new Error('配置文件路径未设置');
      }
      await fs.writeFile(this.configPath, JSON.stringify(config, null, 2), 'utf8');
      return true;
    } catch (error) {
      console.error('❌ 保存定期消息配置失败:', error.message);
      return false;
    }
  }

  // 计算下一次发送日期
  calculateNextDate(startDate, weeksFromStart) {
    const start = new Date(startDate);
    const next = new Date(start);
    next.setDate(start.getDate() + weeksFromStart * 7);
    return next;
  }

  // 格式化日期为中文格式
  formatDateChinese(date) {
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return `${month}月${day}日`;
  }

  // 获取星期几的中文
  getWeekdayChinese(weekday) {
    const days = ['日', '一', '二', '三', '四', '五', '六'];
    return days[weekday];
  }

  // 计算当前是第几周
  calculateWeeksFromStart(startDate) {
    const start = new Date(startDate);
    const now = new Date();
    const diffTime = now - start;
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    return Math.floor(diffDays / 7);
  }

  // 替换模板变量
  async replaceTemplateVariables(template, variables = {}, messageId = null) {
    // 计算聚会日期（而不是今天的日期）
    const now = new Date();
    const beijingTime = new Date(now.getTime() + 8 * 60 * 60 * 1000);

    // 根据meetingDay计算下次聚会日期
    const meetingDayMap = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0 };
    const targetDay = meetingDayMap[variables.meetingDay] ?? 5; // 默认周五
    const currentDay = beijingTime.getDay();
    let daysUntilMeeting = targetDay - currentDay;
    if (daysUntilMeeting < 0) daysUntilMeeting += 7; // 只有已过才计算下周

    const meetingDate = new Date(beijingTime);
    meetingDate.setDate(meetingDate.getDate() + daysUntilMeeting);

    // 使用聚会日期计算章节（而不是今天）
    let currentChapter = variables.startChapter || 1;
    if (variables.startDate) {
      const start = new Date(variables.startDate);
      const diffTime = meetingDate - start;
      const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
      const weeks = Math.max(0, Math.floor(diffDays / 7));
      currentChapter = (variables.startChapter || 1) + weeks;
    }

    let result = template;
    result = result.replace(/{DATE}/g, this.formatDateChinese(meetingDate));
    result = result.replace(/{WEEKDAY}/g, variables.meetingDay || '五');
    result = result.replace(/{CHAPTER}/g, currentChapter);
    result = result.replace(/{YEAR}/g, new Date().getFullYear());

    // 支持读经计划和圣徒日历
    if (variables.includeDailyPlan && this.dbModule) {
      // 使用北京时间（UTC+8）
      const now = new Date();
      const beijingTime = new Date(now.getTime() + 8 * 60 * 60 * 1000);
      const today = beijingTime.toISOString().split('T')[0];

      // 检查数据库是否有当天数据
      let reading = await this.dbModule.getBibleReadingPlan(today);
      let calendar = await this.dbModule.getSaintCalendar(today);

      // 如果数据不存在或日期不匹配，触发数据获取
      if (!reading || !calendar || reading.date !== today || calendar.date !== today) {
        console.log(`⚠️ 数据库缺少 ${today} 的数据，正在获取最新数据...`);
        try {
          let fetched = false;

          // 直接调用 scraper，避免 localhost:3001 HTTP 自调用依赖
          const scraperModule = await import('./scraper.js');
          const scraper = scraperModule.default || scraperModule;

          if (!reading || reading.date !== today) {
            if (typeof scraper.getBibleReadingPlanFromWebsite === 'function') {
              const latestReading = await scraper.getBibleReadingPlanFromWebsite(today);
              if (latestReading && typeof this.dbModule.saveBibleReadingPlans === 'function') {
                await this.dbModule.saveBibleReadingPlans([latestReading]);
                fetched = true;
              }
            }
          }

          if (!calendar || calendar.date !== today) {
            if (typeof scraper.getSaintCalendarFromWebsite === 'function') {
              const latestCalendar = await scraper.getSaintCalendarFromWebsite(today);
              if (latestCalendar && typeof this.dbModule.saveSaintCalendar === 'function') {
                await this.dbModule.saveSaintCalendar([latestCalendar]);
                fetched = true;
              }
            }
          }

          if (fetched) {
            console.log(`✅ 已成功获取并存储 ${today} 的数据`);
            // 重新查询数据库
            reading = await this.dbModule.getBibleReadingPlan(today);
            calendar = await this.dbModule.getSaintCalendar(today);
          } else {
            console.error(`❌ 获取数据失败: scraper 函数不可用`);
          }
        } catch (error) {
          console.error(`❌ 触发数据获取失败:`, error.message);
        }
      }

      result = result.replace(/{READING}/g, reading?.content?.replace('{YEAR}', new Date().getFullYear()) || '');
      result = result.replace(/{SAINT}/g, calendar?.content || '');
    }

    return result;
  }

  // 创建定时任务
  async createJob(message) {
    try {
      const { id, weekday, time, timezone } = message;

      // 校验必要字段
      if (!id || !time) {
        console.warn(`⚠️ 跳过无效任务配置: ${JSON.stringify(message)}`);
        return;
      }

      // 解析时间
      const [hour, minute] = time.split(':').map(n => parseInt(n, 10));
      if (isNaN(hour) || isNaN(minute)) {
        console.warn(`⚠️ 跳过无效时间配置: ${time}`);
        return;
      }

      // 创建 cron 表达式
      const cronExpression = `${minute} ${hour} * * ${weekday}`;

      // 验证 cron 表达式
      if (!cron.validate(cronExpression)) {
        console.warn(`⚠️ 无效的 cron 表达式: ${cronExpression}`);
        return;
      }

      console.log(`📅 创建定时任务: ${message.name || id}`);
      console.log(`   Cron: ${cronExpression} (时区: ${timezone || 'Asia/Shanghai'})`);

      const job = cron.schedule(cronExpression, async () => {
        await this.executeJob(message);
      }, {
        timezone: timezone || 'Asia/Shanghai'
      });

      this.jobs.set(id, job);
    } catch (error) {
      console.error(`❌ 创建定时任务失败 (${message.id}):`, error.message);
    }
  }

  // 执行定时任务
  async executeJob(message) {
    console.log(`⏰ 执行定时任务: ${message.name || message.id}`);

    try {
      if (!this.whatsappService || !this.whatsappService.isConnected()) {
        console.log('⚠️ WhatsApp 未连接，跳过发送');
        return;
      }

      const { template, variables, recipients } = message;

      // 校验接收者
      if (!Array.isArray(recipients) || recipients.length === 0) {
        console.warn('⚠️ 没有配置接收者，跳过发送');
        return;
      }

      // 渲染消息
      const content = await this.replaceTemplateVariables(template, variables);

      if (!content.trim()) {
        console.warn('⚠️ 消息内容为空，跳过发送');
        return;
      }

      console.log(`📤 发送消息到 ${recipients.length} 个群组`);

      // 使用统一发送工具
      const { sendText } = await import('../api/_lib/message-sender.js');

      // 发送消息
      for (const groupId of recipients) {
        if (groupId) {
          try {
            await sendText(groupId, content);
            console.log(`✅ 已发送到群组: ${groupId}`);
          } catch (error) {
            console.error(`❌ 发送失败 (${groupId}):`, error.message);
          }
        }
      }

      // 发送成功后更新 sentCount
      if (variables.startChapter !== undefined) {
        variables.sentCount = (variables.sentCount || 0) + 1;
        await this.saveConfig(this.config);
        console.log(`📊 已更新发送次数: ${variables.sentCount}`);
      }
    } catch (error) {
      console.error(`❌ 执行定时任务失败 (${message.id}):`, error.message);
    }
  }

  // 启动所有定时任务
  async start() {
    console.log('🚀 启动定期消息调度器...');

    if (this.config.messages.length === 0) {
      console.log('⚠️ 没有配置定期消息');
      return;
    }

    // 先停止所有现有任务，防止重复
    this.stop();

    for (const message of this.config.messages) {
      if (message.enabled) {
        await this.createJob(message);
      }
    }

    console.log(`✅ 已启动 ${this.jobs.size} 个定时任务`);
  }

  // 停止所有定时任务
  stop() {
    console.log('🛑 停止所有定时任务...');

    for (const [id, job] of this.jobs) {
      try {
        job.stop();
      } catch (error) {
        console.error(`❌ 停止任务失败 (${id}):`, error.message);
      }
    }

    this.jobs.clear();
  }

  // 重新加载配置
  async reload() {
    console.log('🔄 重新加载定期消息配置...');
    this.stop();
    await this.loadConfig(this.configPath);
    await this.start();
  }

  // 手动触发任务
  async triggerJob(messageId) {
    const message = this.config.messages.find(m => m.id === messageId);

    if (!message) {
      throw new Error(`找不到消息配置: ${messageId}`);
    }

    await this.executeJob(message);
  }

  // 获取单例
  static getInstance() {
    if (!instance) {
      instance = new MessageScheduler();
    }
    return instance;
  }
}

export default MessageScheduler;
