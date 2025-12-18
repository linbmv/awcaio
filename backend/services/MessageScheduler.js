import cron from 'node-cron';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import ContentFetcher from './ContentFetcher.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class DailyMessageService {
  constructor() {
    this.schedulingConfig = null;
    this.groupsConfig = null;
    this.contentFetcher = null;
    this.whatsappService = null;
    this.cronJob = null;
    this.isRunning = false;
    this.stats = {
      totalSent: 0,
      successCount: 0,
      failureCount: 0,
      lastSendTime: null
    };
  }

  async initialize(whatsappService) {
    try {
      this.whatsappService = whatsappService;

      await this.loadConfigs();

      this.contentFetcher = new ContentFetcher(this.schedulingConfig.contentSources);
      await this.contentFetcher.initialize();

      console.log('✅ DailyMessageService 初始化完成');
      console.log(`   - 调度时间: ${this.schedulingConfig.dailyMessage.schedule}`);
      console.log(`   - 启用状态: ${this.schedulingConfig.dailyMessage.enabled}`);

      return this;

    } catch (error) {
      console.error('❌ DailyMessageService 初始化失败:', error);
      throw error;
    }
  }

  async loadConfigs() {
    try {
      const configDir = path.join(__dirname, '../../config');

      const [schedulingData, groupsData] = await Promise.all([
        fs.readFile(path.join(configDir, 'scheduling.json'), 'utf-8'),
        fs.readFile(path.join(configDir, 'groups.json'), 'utf-8')
      ]);

      this.schedulingConfig = JSON.parse(schedulingData);
      this.groupsConfig = JSON.parse(groupsData);

      console.log('配置文件加载成功');

    } catch (error) {
      console.error('加载配置文件失败:', error.message);
      throw error;
    }
  }

  start() {
    if (!this.schedulingConfig.dailyMessage.enabled) {
      console.log('⏸️  定时消息发送已禁用');
      return;
    }

    if (this.cronJob) {
      console.log('⚠️  定时任务已经在运行中');
      return;
    }

    try {
      this.cronJob = cron.schedule(
        this.schedulingConfig.dailyMessage.schedule,
        () => this.executeDailyTask(),
        {
          timezone: this.schedulingConfig.dailyMessage.timezone
        }
      );

      this.isRunning = true;
      console.log('🚀 定时消息发送服务已启动');
      console.log(`   - Cron表达式: ${this.schedulingConfig.dailyMessage.schedule}`);
      console.log(`   - 时区: ${this.schedulingConfig.dailyMessage.timezone}`);

    } catch (error) {
      console.error('启动定时任务失败:', error);
      throw error;
    }
  }

  stop() {
    if (this.cronJob) {
      this.cronJob.stop();
      this.cronJob = null;
      this.isRunning = false;
      console.log('🛑 定时消息发送服务已停止');
    }
  }

  async executeDailyTask() {
    console.log('\n' + '='.repeat(60));
    console.log('🔔 执行定时消息发送任务');
    console.log('时间:', new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }));
    console.log('='.repeat(60));

    try {
      const content = await this.contentFetcher.getDailyContent();

      const message = this.formatMessage(content);

      const results = await this.sendToAllGroups(message);

      this.stats.lastSendTime = new Date();
      this.logResults(results);

      console.log('✅ 定时任务执行完成\n');

    } catch (error) {
      console.error('❌ 定时任务执行失败:', error);
      this.stats.failureCount++;
    }
  }

  formatMessage(content) {
    if (content.isEmergency) {
      return `⚠️ 网络异常\n\n${content.bibleReading}\n\n${content.dailyWord}`;
    }

    return `${content.bibleReading}\n\n${content.dailyWord}`;
  }

  async sendToAllGroups(message) {
    const results = [];
    const enabledGroups = this.groupsConfig.targetGroups.filter(g => g.enabled && g.id);

    if (enabledGroups.length === 0) {
      console.log('⚠️  没有启用的群组');
      return results;
    }

    console.log(`准备发送到 ${enabledGroups.length} 个群组...\n`);

    for (const group of enabledGroups) {
      try {
        if (results.length > 0) {
          await this.delay(this.groupsConfig.sendInterval);
        }

        console.log(`发送到: ${group.name} (${group.id})`);

        await this.whatsappService.sendMessage(group.id, message);

        results.push({
          group: group.name,
          groupId: group.id,
          success: true,
          timestamp: new Date()
        });

        this.stats.totalSent++;
        this.stats.successCount++;

        console.log(`✅ ${group.name} 发送成功`);

      } catch (error) {
        console.error(`❌ ${group.name} 发送失败:`, error.message);

        results.push({
          group: group.name,
          groupId: group.id,
          success: false,
          error: error.message,
          timestamp: new Date()
        });

        this.stats.totalSent++;
        this.stats.failureCount++;

        await this.scheduleRetry(group, message, error, 1);
      }
    }

    return results;
  }

  async scheduleRetry(group, message, error, attempt) {
    const maxRetries = this.schedulingConfig.dailyMessage.retryAttempts;

    if (attempt > maxRetries) {
      console.error(`❌ ${group.name} 重试次数已达上限 (${maxRetries}次)`);
      return;
    }

    const delay = this.calculateRetryDelay(attempt);
    console.log(`⏳ ${group.name} 将在 ${Math.floor(delay / 1000)} 秒后重试 (${attempt}/${maxRetries})`);

    setTimeout(async () => {
      try {
        console.log(`🔄 重试发送: ${group.name} (第${attempt}次)`);
        await this.whatsappService.sendMessage(group.id, message);
        console.log(`✅ ${group.name} 重试成功`);
        this.stats.successCount++;

      } catch (retryError) {
        console.error(`❌ ${group.name} 重试失败:`, retryError.message);
        await this.scheduleRetry(group, message, retryError, attempt + 1);
      }
    }, delay);
  }

  calculateRetryDelay(attempt) {
    const baseDelay = this.schedulingConfig.dailyMessage.retryDelay;
    return baseDelay * Math.pow(3, attempt - 1);
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  logResults(results) {
    console.log('\n' + '-'.repeat(60));
    console.log('📊 发送统计:');
    console.log(`   总计: ${results.length} 个群组`);
    console.log(`   成功: ${results.filter(r => r.success).length} 个`);
    console.log(`   失败: ${results.filter(r => !r.success).length} 个`);
    console.log('-'.repeat(60));

    results.forEach(result => {
      const status = result.success ? '✅' : '❌';
      const time = result.timestamp.toLocaleTimeString('zh-CN');
      console.log(`   ${status} ${result.group} - ${time}`);
      if (!result.success) {
        console.log(`      错误: ${result.error}`);
      }
    });

    console.log('-'.repeat(60));
    console.log('📈 总体统计:');
    console.log(`   累计发送: ${this.stats.totalSent} 次`);
    console.log(`   成功: ${this.stats.successCount} 次`);
    console.log(`   失败: ${this.stats.failureCount} 次`);
    console.log(`   成功率: ${this.getSuccessRate()}%`);
    console.log('-'.repeat(60) + '\n');
  }

  getSuccessRate() {
    if (this.stats.totalSent === 0) return 0;
    return ((this.stats.successCount / this.stats.totalSent) * 100).toFixed(2);
  }

  getStats() {
    return {
      ...this.stats,
      successRate: this.getSuccessRate(),
      isRunning: this.isRunning
    };
  }

  async testSendNow() {
    console.log('🧪 测试模式：立即发送消息');
    await this.executeDailyTask();
  }
}

export default DailyMessageService;
