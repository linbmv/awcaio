# 📅 定时消息发送机制设计

## 🎯 功能概述

基于现有AWCA系统，新增定时消息发送功能，每日自动向三个群组发送读经计划和圣徒日历内容，保持系统轻量化和稳定性。

## 📊 消息发送流程图

```
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   定时触发器     │───▶│   内容获取器     │───▶│   原样内容发送   │
│                │    │                │    │                │
│ • Cron调度     │    │ • 读经计划获取   │    │ • 直接发送      │
│ • 时间检查     │    │ • 圣徒日历获取   │    │ • 无格式化      │
│ • 任务队列     │    │ • 缓存管理      │    │ • 原文传递      │
└─────────────────┘    └─────────────────┘    └─────────────────┘
         │                       │                       │
         ▼                       ▼                       ▼
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   群组发送器     │◀───│   重试机制      │◀───│   发送状态监控   │
│                │    │                │    │                │
│ • 批量发送     │    │ • 失败重试      │    │ • 成功率统计    │
│ • 发送间隔     │    │ • 指数退避      │    │ • 错误日志      │
│ • 状态记录     │    │ • 最大重试次数   │    │ • 性能监控      │
└─────────────────┘    └─────────────────┘    └─────────────────┘
```

## 🔧 核心组件设计

### 1. 内容获取器 (ContentFetcher)

#### 职责
- 从指定URL获取每日读经计划和圣徒日历
- 原样返回内容，不做任何格式化
- 实现智能缓存机制

#### 实现要点
```javascript
class ContentFetcher {
  constructor(config) {
    this.config = config
    this.cache = new Map()
  }

  async getDailyContent(date = new Date()) {
    const cacheKey = this.formatDate(date)

    // 检查缓存
    if (this.cache.has(cacheKey)) {
      return this.cache.get(cacheKey)
    }

    try {
      const [bibleReading, dailyWord] = await Promise.all([
        this.fetchBibleReading(date),
        this.fetchDailyWord(date)
      ])

      const content = {
        date: cacheKey,
        bibleReading,
        dailyWord,
        timestamp: Date.now()
      }

      // 缓存内容
      this.cache.set(cacheKey, content)
      return content
    } catch (error) {
      // 使用缓存内容作为降级方案
      return this.getFallbackContent(date)
    }
  }

  async fetchBibleReading(date) {
    const response = await fetch(this.config.bibleReadingUrl)
    const text = await response.text()
    return this.parseBibleReading(text, date)
  }

  async fetchDailyWord(date) {
    const response = await fetch(this.config.dailyWordUrl)
    const text = await response.text()
    return this.parseDailyWord(text, date)
  }
}
```

### 2. 消息格式化器 (MessageFormatter)

#### 职责
- 将获取的内容格式化为WhatsApp消息
- 支持多种消息模板
- 处理特殊字符和长度限制

#### 消息模板
```javascript
const MESSAGE_TEMPLATES = {
  daily: `📖 每日读经计划 - {date}

🔖 今日经文：{bibleReading}

✨ 圣徒日历：{dailyWord}

愿神的话语成为我们脚前的灯，路上的光！🕯️`,

  simple: `📖 {date} 读经计划
{bibleReading}

✨ {dailyWord}`,

  compact: `📖 {bibleReading} | ✨ {dailyWord}`
}
```

### 3. 定时调度器 (TaskScheduler)

#### 职责
- 管理定时任务的创建和执行
- 处理时区和夏令时问题
- 提供任务状态查询接口

#### 调度配置
```javascript
const SCHEDULE_CONFIG = {
  // 每天早上4:01发送
  dailyMessage: {
    cron: '1 4 * * *',
    timezone: 'Asia/Shanghai',
    enabled: true
  },

  // 可选：周日额外发送
  weeklyReminder: {
    cron: '0 8 * * 0',
    timezone: 'Asia/Shanghai',
    enabled: false
  }
}
```

### 4. 群组管理器 (GroupManager)

#### 职责
- 管理目标群组列表
- 处理群组状态变化
- 支持群组的启用/禁用

#### 群组配置
```javascript
const GROUP_CONFIG = {
  groups: [
    {
      id: "120363123456789012@g.us",
      name: "读经群1",
      enabled: true,
      priority: 1
    },
    {
      id: "120363987654321098@g.us",
      name: "读经群2",
      enabled: true,
      priority: 2
    },
    {
      id: "120363456789012345@g.us",
      name: "读经群3",
      enabled: true,
      priority: 3
    }
  ],
  sendInterval: 2000, // 群组间发送间隔(毫秒)
  maxRetries: 3
}
```

## 🔄 发送策略设计

### 批量发送机制
```javascript
class MessageSender {
  async sendToAllGroups(content) {
    const results = []
    const enabledGroups = this.getEnabledGroups()

    for (const group of enabledGroups) {
      try {
        // 群组间添加发送间隔
        if (results.length > 0) {
          await this.delay(this.config.sendInterval)
        }

        const result = await this.sendToGroup(group, content)
        results.push({ group: group.id, success: true, result })

      } catch (error) {
        results.push({
          group: group.id,
          success: false,
          error: error.message
        })

        // 记录失败，稍后重试
        await this.scheduleRetry(group, content, error)
      }
    }

    return results
  }
}
```

### 重试机制
```javascript
class RetryManager {
  constructor() {
    this.retryQueue = []
    this.maxRetries = 3
    this.baseDelay = 5 * 60 * 1000 // 5分钟基础延迟
  }

  async scheduleRetry(group, content, error, attempt = 1) {
    if (attempt > this.maxRetries) {
      this.logFinalFailure(group, content, error)
      return
    }

    const delay = this.calculateDelay(attempt)

    setTimeout(async () => {
      try {
        await this.sendToGroup(group, content)
        this.logRetrySuccess(group, attempt)
      } catch (retryError) {
        await this.scheduleRetry(group, content, retryError, attempt + 1)
      }
    }, delay)
  }

  calculateDelay(attempt) {
    // 指数退避：5分钟 -> 15分钟 -> 45分钟
    return this.baseDelay * Math.pow(3, attempt - 1)
  }
}
```

## 📊 监控和日志

### 发送状态监控
```javascript
class SendingMonitor {
  constructor() {
    this.stats = {
      totalSent: 0,
      successCount: 0,
      failureCount: 0,
      lastSendTime: null,
      dailyStats: new Map()
    }
  }

  recordSendResult(group, success, error = null) {
    const today = this.formatDate(new Date())

    if (!this.stats.dailyStats.has(today)) {
      this.stats.dailyStats.set(today, {
        sent: 0,
        success: 0,
        failure: 0,
        groups: new Set()
      })
    }

    const dailyStat = this.stats.dailyStats.get(today)
    dailyStat.sent++
    dailyStat.groups.add(group.id)

    if (success) {
      this.stats.successCount++
      dailyStat.success++
    } else {
      this.stats.failureCount++
      dailyStat.failure++
      this.logError(group, error)
    }

    this.stats.totalSent++
    this.stats.lastSendTime = new Date()
  }

  getSuccessRate() {
    if (this.stats.totalSent === 0) return 0
    return (this.stats.successCount / this.stats.totalSent * 100).toFixed(2)
  }
}
```

### 日志记录
```javascript
class MessageLogger {
  constructor(logPath) {
    this.logPath = logPath
  }

  async logSendEvent(type, data) {
    const logEntry = {
      timestamp: new Date().toISOString(),
      type, // 'send', 'retry', 'failure', 'success'
      data,
      pid: process.pid
    }

    await this.appendToLog(JSON.stringify(logEntry) + '\n')
  }

  async logDailySummary(stats) {
    const summary = {
      date: this.formatDate(new Date()),
      totalGroups: stats.groups.size,
      successRate: this.calculateSuccessRate(stats),
      failures: stats.failure,
      timestamp: new Date().toISOString()
    }

    await this.logSendEvent('daily_summary', summary)
  }
}
```

## ⚙️ 配置管理

### 动态配置支持
```javascript
class ConfigManager {
  constructor(configPath) {
    this.configPath = configPath
    this.config = this.loadConfig()
    this.watchers = []
  }

  loadConfig() {
    try {
      return JSON.parse(fs.readFileSync(this.configPath, 'utf8'))
    } catch (error) {
      return this.getDefaultConfig()
    }
  }

  updateConfig(updates) {
    this.config = { ...this.config, ...updates }
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2))
    this.notifyWatchers()
  }

  watchConfig(callback) {
    this.watchers.push(callback)

    // 监听文件变化
    fs.watchFile(this.configPath, () => {
      this.config = this.loadConfig()
      this.notifyWatchers()
    })
  }
}
```

## 🛡️ 错误处理和降级

### 网络异常处理
```javascript
class NetworkErrorHandler {
  async handleFetchError(error, fallbackContent) {
    if (error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED') {
      // 网络不可达，使用缓存内容
      return fallbackContent || this.getEmergencyContent()
    }

    if (error.code === 'ETIMEDOUT') {
      // 超时，重试一次
      return await this.retryWithTimeout()
    }

    throw error
  }

  getEmergencyContent() {
    return {
      bibleReading: "请查看圣经阅读计划",
      dailyWord: "愿神的恩典与平安与你同在",
      isEmergency: true
    }
  }
}
```

### 服务降级策略
```javascript
class ServiceDegrader {
  constructor() {
    this.degradationLevel = 0 // 0: 正常, 1: 部分降级, 2: 完全降级
  }

  async executeWithDegradation(operation) {
    switch (this.degradationLevel) {
      case 0:
        return await operation.full()
      case 1:
        return await operation.partial()
      case 2:
        return await operation.minimal()
      default:
        throw new Error('服务不可用')
    }
  }

  adjustDegradationLevel(errorRate) {
    if (errorRate > 0.5) {
      this.degradationLevel = 2
    } else if (errorRate > 0.2) {
      this.degradationLevel = 1
    } else {
      this.degradationLevel = 0
    }
  }
}
```

## 🚀 集成接口

### 与现有系统集成
```javascript
class MessageSchedulingService {
  constructor(whatsappService, database) {
    this.whatsapp = whatsappService
    this.db = database
    this.contentFetcher = new ContentFetcher(config.content)
    this.scheduler = new TaskScheduler()
    this.monitor = new SendingMonitor()
  }

  async initialize() {
    // 启动定时任务
    this.scheduler.schedule('daily-message', config.schedule.cron, () => {
      this.sendDailyMessage()
    })

    // 注册优雅关闭
    process.on('SIGTERM', () => this.shutdown())
    process.on('SIGINT', () => this.shutdown())
  }

  async sendDailyMessage() {
    try {
      const content = await this.contentFetcher.getDailyContent()
      const message = this.formatMessage(content)
      const results = await this.sendToAllGroups(message)

      this.monitor.recordDailyResults(results)
      await this.logResults(results)

    } catch (error) {
      console.error('每日消息发送失败:', error)
      await this.handleSendingError(error)
    }
  }

  async shutdown() {
    console.log('正在关闭消息发送服务...')
    this.scheduler.stop()
    await this.monitor.saveFinalStats()
    console.log('消息发送服务已关闭')
  }
}
```

## 📋 测试策略

### 单元测试
- ContentFetcher 内容获取和解析
- MessageFormatter 消息格式化
- RetryManager 重试逻辑
- ConfigManager 配置管理

### 集成测试
- 端到端消息发送流程
- 错误处理和降级机制
- 定时任务执行验证

### 性能测试
- 并发发送性能
- 内存使用监控
- 长期运行稳定性

---

**设计版本**: v1.0
**设计时间**: 2024-12-09
**适用系统**: AWCA 读经管理系统 - 消息发送模块