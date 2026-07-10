import fs from 'fs/promises';
import path from 'path';
import { schedulerRegistry } from './scheduler/registry.js';
import { sendAlert } from './observability/alerts/notifier.js';
import { updateJSON, writeJSON } from './data-store.js';
import { getDateInTimezone } from './daily-content-warmup.js';

// 单例实例
let instance = null;
const ENV_PLACEHOLDER_REGEX = /\$\{([A-Z0-9_]+)\}/g;
const UNRESOLVED_ENV_PLACEHOLDER_REGEX = /\$\{[A-Z0-9_]+\}/;
const TEMPLATE_PLACEHOLDER_REGEX = /\{[A-Za-z][A-Za-z0-9_]*\}|\$\{[A-Za-z][A-Za-z0-9_]*\}/g;
const DEFAULT_BROADCAST_GROUP_KEY = 'daily';
const DEFAULT_SHARED_GROUP_MESSAGE_IDS = new Set([
  'daily-reading-plan',
  'daily-saint-calendar',
]);

class MessageScheduler {
  constructor() {
    if (instance) {
      return instance;
    }

    this.jobs = new Map();
    this.config = { messages: [], broadcastGroups: {} };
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
      this.config.broadcastGroups = this.normalizeBroadcastGroups(this.config.broadcastGroups || {});
      this.config.messages = this.config.messages.map(message => this.normalizeMessage(message));

      console.log(`✅ 已加载 ${this.config.messages.length} 个定期消息配置`);
      return this.config;
    } catch (error) {
      console.error('❌ 加载定期消息配置失败:', error.message);
      this.config = { messages: [], broadcastGroups: {} };
      if (error?.code === 'ENOENT') {
        return this.config;
      }
      throw error;
    }
  }

  // 替换环境变量占位符
  replaceEnvVars(config) {
    const json = JSON.stringify(config);
    const replaced = json.replace(ENV_PLACEHOLDER_REGEX, (match, varName) => {
      return process.env[varName] || match;
    });
    return JSON.parse(replaced);
  }

  normalizeRecipients(recipients = []) {
    if (!Array.isArray(recipients)) {
      throw new Error('recipients 必须是数组');
    }

    const normalizedRecipients = recipients
      .map(recipient => typeof recipient === 'string' ? recipient.trim() : recipient)
      .filter(Boolean);

    const unresolvedRecipients = normalizedRecipients.filter(recipient => (
      typeof recipient !== 'string' || UNRESOLVED_ENV_PLACEHOLDER_REGEX.test(recipient)
    ));

    if (unresolvedRecipients.length > 0) {
      throw new Error(`接收者配置仍包含未解析占位符: ${unresolvedRecipients.join(', ')}`);
    }

    return [...new Set(normalizedRecipients)];
  }

  normalizeBroadcastGroups(broadcastGroups = {}) {
    if (!broadcastGroups || typeof broadcastGroups !== 'object' || Array.isArray(broadcastGroups)) {
      throw new Error('broadcastGroups 必须是对象');
    }

    return Object.fromEntries(
      Object.entries(broadcastGroups).map(([groupKey, recipients]) => [
        groupKey,
        this.normalizeRecipients(recipients || []),
      ])
    );
  }

  shouldUseDefaultBroadcastGroup(message = {}) {
    return DEFAULT_SHARED_GROUP_MESSAGE_IDS.has(message.id);
  }

  resolveMessageRecipients(message = {}) {
    const groupKey = typeof message.broadcastGroup === 'string' && message.broadcastGroup.trim()
      ? message.broadcastGroup.trim()
      : null;

    if (groupKey) {
      const sharedRecipients = this.config.broadcastGroups?.[groupKey];
      if (!sharedRecipients) {
        throw new Error(`共享广播群组不存在: ${groupKey}`);
      }
      return this.normalizeRecipients(sharedRecipients);
    }

    if (Array.isArray(message.recipients) && message.recipients.length > 0) {
      return this.normalizeRecipients(message.recipients);
    }

    if (this.shouldUseDefaultBroadcastGroup(message)) {
      const defaultRecipients = this.config.broadcastGroups?.[DEFAULT_BROADCAST_GROUP_KEY];
      if (!defaultRecipients) {
        throw new Error(`共享广播群组不存在: ${DEFAULT_BROADCAST_GROUP_KEY}`);
      }
      return this.normalizeRecipients(defaultRecipients);
    }

    return this.normalizeRecipients([]);
  }

  normalizeMessage(message = {}) {
    const normalizedRecipients = this.resolveMessageRecipients(message);
    const normalizedMessage = {
      ...message,
      recipients: normalizedRecipients,
    };

    if (!normalizedMessage.broadcastGroup && this.shouldUseDefaultBroadcastGroup(message)) {
      normalizedMessage.broadcastGroup = DEFAULT_BROADCAST_GROUP_KEY;
    }

    return normalizedMessage;
  }

  // 保存配置：通过 data-store.writeJSON 共享写入队列，避免与路由层并发覆盖
  async saveConfig(config) {
    try {
      if (!this.configPath) {
        throw new Error('配置文件路径未设置');
      }
      await writeJSON(this.configPath, config);
      return true;
    } catch (error) {
      console.error('❌ 保存定期消息配置失败:', error.message);
      return false;
    }
  }

  // 仅原子地递增指定任务的 sentCount，避免与路由层并发新增消息时互相覆盖
  async incrementSentCount(messageId) {
    if (!this.configPath) {
      throw new Error('配置文件路径未设置');
    }
    let nextCount = null;
    await updateJSON(this.configPath, (current) => {
      if (!current || !Array.isArray(current.messages)) return current;
      const idx = current.messages.findIndex(m => m.id === messageId);
      if (idx === -1) return current;
      const message = current.messages[idx];
      const variables = { ...(message.variables || {}) };
      variables.sentCount = (variables.sentCount || 0) + 1;
      nextCount = variables.sentCount;
      const next = { ...current };
      next.messages = current.messages.slice();
      next.messages[idx] = { ...message, variables };
      return next;
    }, { defaultValue: { messages: [], broadcastGroups: {} } });

    if (nextCount !== null) {
      const inMemoryMsg = this.config.messages.find(m => m.id === messageId);
      if (inMemoryMsg) {
        inMemoryMsg.variables = { ...(inMemoryMsg.variables || {}), sentCount: nextCount };
      }
    }
    return nextCount;
  }

  // 计算下一次发送日期
  calculateNextDate(startDate, weeksFromStart) {
    const start = new Date(startDate);
    const next = new Date(start);
    next.setDate(start.getDate() + weeksFromStart * 7);
    return next;
  }

  // 格式化日期为中文格式
  // 入参为 UTC 午夜锚定的日历日（见 replaceTemplateVariables），使用 UTC getter
  // 保证在任意部署时区下都取到正确的日历日，避免本地时区回退一天
  formatDateChinese(date) {
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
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

  containsTemplatePlaceholder(template = '', placeholder) {
    return typeof template === 'string' && template.includes(placeholder);
  }

  buildDateCandidates(date = '') {
    const candidates = new Set([date]);
    const dateMatch = String(date).match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (dateMatch) {
      const month = parseInt(dateMatch[2], 10);
      const day = parseInt(dateMatch[3], 10);
      candidates.add(`${month}-${day}`);
      candidates.add(`${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
    return candidates;
  }

  isDailyDataForDate(entry = null, date = '') {
    if (!entry || typeof entry !== 'object') {
      return false;
    }

    const entryDate = typeof entry.date === 'string' && entry.date.trim()
      ? entry.date.trim()
      : typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim()
        : '';

    if (!entryDate) {
      return false;
    }

    return this.buildDateCandidates(date).has(entryDate);
  }

  assertDailyTemplateVariablesEnabled(template = '', variables = {}, messageId = null) {
    const requiresReading = this.containsTemplatePlaceholder(template, '{READING}');
    const requiresSaint = this.containsTemplatePlaceholder(template, '{SAINT}');

    if ((requiresReading || requiresSaint) && variables.includeDailyPlan !== true) {
      const missingTargets = [
        requiresReading ? '{READING}' : null,
        requiresSaint ? '{SAINT}' : null,
      ].filter(Boolean).join('、');
      throw new Error(`任务「${messageId || 'unknown'}」模板包含 ${missingTargets}，但 variables.includeDailyPlan 未启用`);
    }

    if ((requiresReading || requiresSaint) && !this.dbModule) {
      throw new Error(`任务「${messageId || 'unknown'}」模板依赖每日内容，但数据源未初始化`);
    }

    if (requiresReading && typeof this.dbModule?.getBibleReadingPlan !== 'function') {
      throw new Error(`任务「${messageId || 'unknown'}」缺少读经计划数据读取能力`);
    }

    if (requiresSaint && typeof this.dbModule?.getSaintCalendar !== 'function') {
      throw new Error(`任务「${messageId || 'unknown'}」缺少圣徒日历数据读取能力`);
    }

    return { requiresReading, requiresSaint };
  }

  assertDailyContentAvailable(required, content, label, messageId = null) {
    if (!required) {
      return;
    }

    if (!String(content || '').trim()) {
      throw new Error(`任务「${messageId || 'unknown'}」模板需要 ${label}，但当天${label}数据为空`);
    }
  }

  assertNoTemplatePlaceholdersRemain(content = '', messageId = null) {
    const placeholders = [...new Set(String(content).match(TEMPLATE_PLACEHOLDER_REGEX) || [])];
    if (placeholders.length > 0) {
      throw new Error(`任务「${messageId || 'unknown'}」渲染后仍包含未替换占位符: ${placeholders.join(', ')}`);
    }
  }

  // 替换模板变量
  async replaceTemplateVariables(template, variables = {}, messageId = null) {
    const { requiresReading, requiresSaint } = this.assertDailyTemplateVariablesEnabled(template, variables, messageId);

    // 计算聚会日期（而不是今天的日期）
    // 通过 Intl.DateTimeFormat 取北京时间日历日，避免依赖运行环境时区
    //（容器 TZ=Asia/Shanghai 时手动 +8h 会造成双重偏移）
    const beijingToday = getDateInTimezone('Asia/Shanghai', 0); // YYYY-MM-DD
    // 用 UTC 午夜锚定该日历日，后续日期运算全部走 UTC 语义，与本地时区无关
    const beijingTodayAnchor = new Date(`${beijingToday}T00:00:00Z`);

    // 根据meetingDay计算下次聚会日期
    const meetingDayMap = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0 };
    const targetDay = meetingDayMap[variables.meetingDay] ?? 5; // 默认周五
    const currentDay = beijingTodayAnchor.getUTCDay();
    let daysUntilMeeting = targetDay - currentDay;
    if (daysUntilMeeting < 0) daysUntilMeeting += 7; // 只有已过才计算下周

    const meetingDate = new Date(beijingTodayAnchor);
    meetingDate.setUTCDate(meetingDate.getUTCDate() + daysUntilMeeting);

    // 使用聚会日期计算章节（而不是今天）
    let currentChapter = variables.startChapter || 1;
    if (variables.startDate) {
      const start = new Date(variables.startDate);
      const diffTime = meetingDate - start;
      const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
      const weeks = Math.max(0, Math.floor(diffDays / 7));
      currentChapter = (variables.startChapter || 1) + weeks;
    }

    // {YEAR} 取北京时间年份，与其余占位符时区语义保持一致
    const currentYear = beijingToday.slice(0, 4);
    let result = String(template || '');
    result = result.replace(/{DATE}/g, this.formatDateChinese(meetingDate));
    result = result.replace(/{WEEKDAY}/g, variables.meetingDay || '五');
    result = result.replace(/{CHAPTER}/g, currentChapter);
    result = result
      .replace(/\{YEAR\}/g, currentYear)
      .replace(/\{year\}/g, currentYear)
      .replace(/\{Year\}/g, currentYear)
      .replace(/\$\{YEAR\}/g, currentYear);

    if ((requiresReading || requiresSaint) && this.dbModule) {
      const today = beijingToday;
      let reading = requiresReading ? await this.dbModule.getBibleReadingPlan(today) : null;
      let calendar = requiresSaint ? await this.dbModule.getSaintCalendar(today, { forSend: true }) : null;

      const shouldRetryReading = requiresReading && !this.isDailyDataForDate(reading, today);
      const shouldRetrySaint = requiresSaint && !this.isDailyDataForDate(calendar, today);
      if (shouldRetryReading || shouldRetrySaint) {
        console.log(`⚠️ 数据库缺少 ${today} 的数据，正在按既有来源策略重新获取...`);
        try {
          if (shouldRetryReading) {
            reading = await this.dbModule.getBibleReadingPlan(today);
          }

          if (shouldRetrySaint) {
            calendar = await this.dbModule.getSaintCalendar(today, { forSend: true });
          }

          if ((!requiresReading || this.isDailyDataForDate(reading, today)) && (!requiresSaint || this.isDailyDataForDate(calendar, today))) {
            console.log(`✅ 已成功获取 ${today} 的数据`);
          } else {
            console.warn(`⚠️ 部分数据获取失败: reading=${!!reading}, calendar=${!!calendar}`);
          }
        } catch (error) {
          console.error('❌ 获取数据失败:', error.message);
        }
      }

      const readingContent = String(reading?.content || '')
        .replace(/\{YEAR\}/g, currentYear)
        .replace(/\{year\}/g, currentYear)
        .replace(/\{Year\}/g, currentYear)
        .replace(/\$\{YEAR\}/g, currentYear);
      const saintContent = String(calendar?.content || '');

      this.assertDailyContentAvailable(requiresReading, readingContent, '读经计划', messageId);
      this.assertDailyContentAvailable(requiresSaint, saintContent, '圣徒日历', messageId);

      if (requiresReading) {
        result = result.replace(/{READING}/g, readingContent);
      }
      if (requiresSaint) {
        result = result.replace(/{SAINT}/g, saintContent);
      }
    }

    this.assertNoTemplatePlaceholdersRemain(result, messageId);
    return result;
  }

  // 创建定时任务
  async createJob(message) {
    try {
      const { id, weekday, time, timezone } = message;

      if (!id || !time) {
        console.warn(`⚠️ 跳过无效任务配置: ${JSON.stringify(message)}`);
        return;
      }

      const normalizedRecipients = this.resolveMessageRecipients(message);
      const [hour, minute] = time.split(':').map(n => parseInt(n, 10));
      if (isNaN(hour) || isNaN(minute)) {
        console.warn(`⚠️ 跳过无效时间配置: ${time}`);
        return;
      }

      const cronExpression = `${minute} ${hour} * * ${weekday}`;

      schedulerRegistry.registerCron({
        id: `scheduled-msg-${id}`,
        name: message.name || id,
        cronTime: cronExpression,
        timezone: timezone || 'Asia/Shanghai',
        handler: () => this.executeJob({ ...message, recipients: normalizedRecipients }),
      });

      this.jobs.set(id, `scheduled-msg-${id}`);
    } catch (error) {
      console.error(`❌ 创建定时任务失败 (${message.id}):`, error.message);
    }
  }

  // 执行定时任务
  async executeJob(message) {
    console.log(`⏰ 执行定时任务: ${message.name || message.id}`);

    try {
      const { template, variables = {} } = message;
      const normalizedRecipients = this.resolveMessageRecipients(message);

      if (normalizedRecipients.length === 0) {
        console.warn('⚠️ 没有配置接收者，跳过发送');
        return;
      }

      const content = await this.replaceTemplateVariables(template, variables, message.id);

      if (!content.trim()) {
        console.warn('⚠️ 消息内容为空，跳过发送');
        return;
      }

      console.log(`📤 发送消息到 ${normalizedRecipients.length} 个群组`);

      const { sendText } = await import('../api/_lib/message-sender.js');

      for (const groupId of normalizedRecipients) {
        try {
          await sendText(groupId, content);
          console.log(`✅ 已发送到群组: ${groupId}`);
        } catch (error) {
          console.error(`❌ 发送失败 (${groupId}):`, error.message);
          await sendAlert({
            title: 'WhatsApp 定时消息发送失败',
            message: `任务「${message.name || message.id}」发送到群组 ${groupId} 失败: ${error.message}`,
            severity: 'error',
          });
        }
      }

      if (variables.startChapter !== undefined) {
        const updated = await this.incrementSentCount(message.id);
        if (updated !== null) {
          console.log(`📊 已更新发送次数: ${updated}`);
        }
      }
    } catch (error) {
      console.error(`❌ 执行定时任务失败 (${message.id}):`, error.message);
      await sendAlert({
        title: 'WhatsApp 定时任务执行失败',
        message: `任务「${message.name || message.id}」执行失败: ${error.message}`,
        severity: 'error',
      });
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
    for (const [, registryId] of this.jobs) {
      schedulerRegistry.stopTask(registryId);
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
