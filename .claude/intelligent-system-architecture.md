# 🤖 智能读经管理系统 - 完全自动化方案

## 🎯 系统目标

### 核心功能升级

**从当前系统**：
```
人工管理模式：
├─ 管理员手动标记用户状态 ❌
├─ 管理员手动发送统计 ❌
├─ 管理员手动发送读经计划 ❌
└─ 管理员手动发送箴言 ❌

问题：管理员工作量大，容易遗漏
```

**升级到智能系统**：
```
完全自动化模式：
├─ 🤖 自动监听 WhatsApp 群组消息
├─ 🧠 AI 识别用户读经打卡（"已读"/"完成"）
├─ 📊 自动更新用户状态
├─ ⏰ 定时发送读经进度统计
├─ 📖 定时发送每日读经计划
└─ ✨ 定时发送每日箴言

结果：零人工干预，管理员只需监控
```

---

## 🏗️ 系统架构设计

### 完整架构图

```
┌────────────────────────────────────────────────────────────┐
│                   Docker 容器                                │
├────────────────────────────────────────────────────────────┤
│                                                            │
│  ┌──────────────────────────────────────────────────────┐ │
│  │         前端 (Nginx + Vue 3)                          │ │
│  │  - 用户管理界面                                        │ │
│  │  - 实时状态监控                                        │ │
│  │  - 统计报表                                           │ │
│  └──────────────────┬───────────────────────────────────┘ │
│                     │ HTTP                                 │
│                     ▼                                      │
│  ┌──────────────────────────────────────────────────────┐ │
│  │         后端 API (Express.js)                         │ │
│  │  - RESTful API                                        │ │
│  │  - 用户 CRUD                                          │ │
│  │  - 统计生成                                           │ │
│  └──────────────────┬───────────────────────────────────┘ │
│                     │                                      │
│                     ▼                                      │
│  ┌──────────────────────────────────────────────────────┐ │
│  │    Baileys WhatsApp 服务 (核心)                       │ │
│  │  ┌────────────────────────────────────────────────┐  │ │
│  │  │ 1. 消息监听器                                   │  │ │
│  │  │    - 监听群组消息                               │  │ │
│  │  │    - 识别打卡关键词                             │  │ │
│  │  │    - 提取用户信息                               │  │ │
│  │  └────────────────────────────────────────────────┘  │ │
│  │  ┌────────────────────────────────────────────────┐  │ │
│  │  │ 2. AI 分析器                                    │  │ │
│  │  │    - 自然语言处理 (NLP)                         │  │ │
│  │  │    - 识别打卡模式                               │  │ │
│  │  │    - 用户匹配算法                               │  │ │
│  │  └────────────────────────────────────────────────┘  │ │
│  │  ┌────────────────────────────────────────────────┐  │ │
│  │  │ 3. 消息发送器                                   │  │ │
│  │  │    - 定时发送统计                               │  │ │
│  │  │    - 定时发送读经计划                           │  │ │
│  │  │    - 定时发送箴言                               │  │ │
│  │  └────────────────────────────────────────────────┘  │ │
│  └──────────────────┬───────────────────────────────────┘ │
│                     │                                      │
│                     ▼                                      │
│  ┌──────────────────────────────────────────────────────┐ │
│  │         定时任务调度器 (node-cron)                    │ │
│  │  - 凌晨 4:00 → 重置用户状态                          │ │
│  │  - 早上 7:00 → 发送读经计划                          │ │
│  │  - 早上 7:05 → 发送每日箴言                          │ │
│  │  - 晚上 9:00 → 发送统计提醒                          │ │
│  └──────────────────┬───────────────────────────────────┘ │
│                     │                                      │
│                     ▼                                      │
│  ┌──────────────────────────────────────────────────────┐ │
│  │         数据库 (SQLite / PostgreSQL)                  │ │
│  │  - 用户表 (users)                                     │ │
│  │  - 消息记录表 (messages)                             │ │
│  │  - 打卡记录表 (check_ins)                            │ │
│  │  - 统计历史表 (statistics_history)                   │ │
│  │  - 箴言库 (daily_verses)                             │ │
│  └──────────────────────────────────────────────────────┘ │
│                                                            │
└────────────────────────────────────────────────────────────┘
              │                              │
              │ WebSocket                    │ HTTP
              ▼                              ▼
      WhatsApp 服务器                  外部 API
      (消息收发)                      (箴言、天气等)
```

---

## 📊 性能需求分析

### 用户规模假设

假设：
- 用户数量：100 人
- 群组消息：平均 200 条/天
- 打卡消息：约 50-80 条/天
- 系统运行：24/7 不间断

### 资源需求计算

#### 1. CPU 需求

```
任务分析：
├─ Baileys WebSocket 连接：低 CPU（空闲时 <5%）
├─ 消息监听和处理：低 CPU（每条消息 <10ms）
├─ AI 文本分析：中等 CPU（每条 50-100ms）
├─ 定时任务：低 CPU（每天几次）
└─ 前端服务 (Nginx)：极低 CPU

计算：
- 峰值处理：10 条消息/分钟
- 单条处理时间：100ms
- CPU 使用率：(10 × 0.1s) / 60s = 1.7%

推荐配置：
✅ 最低：1 vCPU（单核）
✅ 推荐：2 vCPU（双核，冗余）
```

#### 2. 内存 (RAM) 需求

```
组件内存占用：
├─ Node.js 进程：~150MB
├─ Baileys 连接：~50MB
├─ 消息缓存：~20MB（最近 1000 条）
├─ 数据库 (SQLite)：~30MB
├─ Nginx：~10MB
├─ 系统开销：~200MB
└─ 缓冲区：~100MB

总计：~560MB

推荐配置：
✅ 最低：512MB RAM（刚好够用）
✅ 推荐：1GB RAM（舒适运行）
✅ 理想：2GB RAM（完全无忧）
```

#### 3. 存储空间需求

```
数据存储预估：

A. 数据库
├─ 用户数据：100 用户 × 1KB = 100KB
├─ 消息记录：200 条/天 × 365 天 × 2KB = 146MB/年
├─ 打卡记录：80 条/天 × 365 天 × 500B = 14.6MB/年
├─ 统计历史：365 条 × 5KB = 1.8MB/年
└─ 箴言库：365 条 × 2KB = 730KB

小计：~163MB/年

B. 系统文件
├─ Docker 镜像：~500MB
├─ Node.js 依赖：~200MB
├─ Baileys 认证文件：~5MB
├─ 日志文件：~100MB/年
└─ 系统文件：~100MB

小计：~905MB

总计：~1.1GB/年

推荐配置：
✅ 最低：5GB 存储（系统 + 数据）
✅ 推荐：10GB 存储（充足空间）
✅ 理想：20GB 存储（长期运行）
```

#### 4. 网络带宽需求

```
流量分析：
├─ WhatsApp 消息：200 条/天 × 1KB = 200KB/天
├─ 发送统计：6 次/天 × 2KB = 12KB/天
├─ 发送读经计划：1 次/天 × 1KB = 1KB/天
├─ 发送箴言：1 次/天 × 500B = 0.5KB/天
└─ WebSocket 心跳：1440 次/天 × 100B = 144KB/天

总计：~357.5KB/天 = 10.7MB/月

推荐配置：
✅ 最低：100MB/月 带宽
✅ 推荐：1GB/月 带宽（绰绰有余）
```

---

## 🐳 Docker 配置方案

### 方案A：单容器方案（推荐初学者）

**Docker Compose 配置**：

```yaml
# docker-compose.yml
version: '3.8'

services:
  bible-reading-app:
    build: .
    container_name: bible-reading-bot
    restart: unless-stopped
    ports:
      - "3000:3000"  # API 端口
      - "8080:80"    # 前端端口
    volumes:
      # 持久化数据
      - ./data:/app/data
      # Baileys 认证文件
      - ./whatsapp_auth:/app/whatsapp_auth
      # 日志文件
      - ./logs:/app/logs
    environment:
      - NODE_ENV=production
      - TZ=Asia/Shanghai
      - WHATSAPP_GROUP_ID=120363xxxxxxxxxx@g.us
      - API_SECRET=${API_SECRET}
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3000/health"]
      interval: 30s
      timeout: 10s
      retries: 3
    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "3"
```

**Dockerfile**：

```dockerfile
# Dockerfile
FROM node:18-alpine

# 设置工作目录
WORKDIR /app

# 安装依赖
COPY package*.json ./
RUN npm ci --only=production

# 复制源代码
COPY . .

# 构建前端
RUN npm run build-frontend

# 暴露端口
EXPOSE 3000 80

# 启动脚本
CMD ["node", "server.js"]
```

**资源需求**：
```
CPU: 1 vCPU
RAM: 1GB
存储: 10GB
```

### 方案B：多容器方案（推荐生产环境）

**Docker Compose 配置**：

```yaml
# docker-compose.yml
version: '3.8'

services:
  # 前端服务
  frontend:
    build:
      context: ./frontend
      dockerfile: Dockerfile
    container_name: bible-frontend
    restart: unless-stopped
    ports:
      - "8080:80"
    depends_on:
      - backend
    networks:
      - bible-net

  # 后端 API 服务
  backend:
    build:
      context: ./backend
      dockerfile: Dockerfile
    container_name: bible-backend
    restart: unless-stopped
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data
    environment:
      - NODE_ENV=production
      - DATABASE_URL=postgresql://user:pass@db:5432/bible_reading
    depends_on:
      - db
    networks:
      - bible-net

  # WhatsApp 服务
  whatsapp:
    build:
      context: ./whatsapp-service
      dockerfile: Dockerfile
    container_name: bible-whatsapp
    restart: unless-stopped
    ports:
      - "3001:3001"
    volumes:
      - ./whatsapp_auth:/app/auth
      - ./logs:/app/logs
    environment:
      - WHATSAPP_GROUP_ID=${WHATSAPP_GROUP_ID}
      - API_SECRET=${API_SECRET}
    networks:
      - bible-net

  # 数据库
  db:
    image: postgres:15-alpine
    container_name: bible-db
    restart: unless-stopped
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    environment:
      - POSTGRES_USER=bible_user
      - POSTGRES_PASSWORD=${DB_PASSWORD}
      - POSTGRES_DB=bible_reading
    networks:
      - bible-net

  # Redis 缓存（可选，用于性能优化）
  redis:
    image: redis:7-alpine
    container_name: bible-redis
    restart: unless-stopped
    ports:
      - "6379:6379"
    volumes:
      - redis-data:/data
    networks:
      - bible-net

networks:
  bible-net:
    driver: bridge

volumes:
  pgdata:
  redis-data:
```

**资源需求**：
```
CPU: 2 vCPU
RAM: 2GB
存储: 20GB
```

---

## 🧠 AI 消息识别模块

### 识别逻辑设计

```javascript
// whatsapp-service/message-analyzer.js
// AI 消息分析器

class MessageAnalyzer {
  constructor() {
    // 打卡关键词库
    this.checkInKeywords = [
      // 中文
      '已读', '完成', '读完', '打卡', '✓', '✅', '👍',
      '已完成', '读经完成', '已阅', '阅毕',

      // 英文
      'done', 'finished', 'completed', 'read',

      // 表情符号
      '✔', '☑', '🙏', '📖'
    ]

    // 用户名匹配模式
    this.namePatterns = [
      /^@?([^\s]+)/,           // @用户名
      /^([a-zA-Z\u4e00-\u9fa5]+):/,  // 用户名:
      /\[([^\]]+)\]/,          // [用户名]
    ]
  }

  /**
   * 分析消息是否为打卡消息
   * @param {Object} message - WhatsApp 消息对象
   * @returns {Object|null} 识别结果
   */
  analyzeMessage(message) {
    const text = message.message?.conversation ||
                 message.message?.extendedTextMessage?.text

    if (!text) return null

    // 1. 检查是否包含打卡关键词
    const isCheckIn = this.checkInKeywords.some(keyword =>
      text.toLowerCase().includes(keyword.toLowerCase())
    )

    if (!isCheckIn) return null

    // 2. 提取用户名
    const userName = this.extractUserName(message, text)

    if (!userName) return null

    // 3. 提取时间戳
    const timestamp = message.messageTimestamp * 1000

    return {
      type: 'check_in',
      userName,
      originalMessage: text,
      timestamp,
      messageId: message.key.id,
      phoneNumber: message.key.remoteJid
    }
  }

  /**
   * 提取用户名
   */
  extractUserName(message, text) {
    // 方法1：从消息发送者获取
    const pushName = message.pushName

    // 方法2：从消息文本中提取
    for (const pattern of this.namePatterns) {
      const match = text.match(pattern)
      if (match) {
        return match[1].trim()
      }
    }

    // 方法3：使用 pushName
    if (pushName) {
      return pushName
    }

    return null
  }

  /**
   * 匹配数据库中的用户
   */
  async matchUser(userName, db) {
    // 1. 精确匹配
    let user = await db.getUserByName(userName)
    if (user) return user

    // 2. 模糊匹配（相似度算法）
    const allUsers = await db.getUsers()
    const fuzzyMatch = this.fuzzyMatchName(userName, allUsers)

    if (fuzzyMatch && fuzzyMatch.similarity > 0.7) {
      return fuzzyMatch.user
    }

    // 3. 未匹配到用户
    return null
  }

  /**
   * 模糊匹配算法（Levenshtein 距离）
   */
  fuzzyMatchName(input, users) {
    let bestMatch = null
    let bestSimilarity = 0

    for (const user of users) {
      const similarity = this.calculateSimilarity(
        input.toLowerCase(),
        user.name.toLowerCase()
      )

      if (similarity > bestSimilarity) {
        bestSimilarity = similarity
        bestMatch = user
      }
    }

    return bestMatch ? { user: bestMatch, similarity: bestSimilarity } : null
  }

  /**
   * 计算字符串相似度
   */
  calculateSimilarity(str1, str2) {
    const distance = this.levenshteinDistance(str1, str2)
    const maxLength = Math.max(str1.length, str2.length)
    return 1 - (distance / maxLength)
  }

  /**
   * Levenshtein 距离算法
   */
  levenshteinDistance(str1, str2) {
    const matrix = []

    for (let i = 0; i <= str2.length; i++) {
      matrix[i] = [i]
    }

    for (let j = 0; j <= str1.length; j++) {
      matrix[0][j] = j
    }

    for (let i = 1; i <= str2.length; i++) {
      for (let j = 1; j <= str1.length; j++) {
        if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1]
        } else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          )
        }
      }
    }

    return matrix[str2.length][str1.length]
  }
}

module.exports = MessageAnalyzer
```

### 消息监听器实现

```javascript
// whatsapp-service/message-listener.js
// WhatsApp 消息监听器

const { makeWASocket, useMultiFileAuthState, Browsers } = require('baileys')
const MessageAnalyzer = require('./message-analyzer')
const Database = require('../database')

class WhatsAppListener {
  constructor() {
    this.sock = null
    this.isReady = false
    this.analyzer = new MessageAnalyzer()
    this.db = new Database()
  }

  async initialize() {
    console.log('🚀 初始化 WhatsApp 监听器...')

    const { state, saveCreds } = await useMultiFileAuthState('./auth')

    this.sock = makeWASocket({
      auth: state,
      printQRInTerminal: true,
      browser: Browsers.macOS('Desktop'),
      logger: require('pino')({ level: 'silent' })
    })

    // 监听连接状态
    this.sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update

      if (qr) {
        console.log('📱 请扫描 QR 码登录 WhatsApp')
      }

      if (connection === 'open') {
        console.log('✅ WhatsApp 已连接，开始监听消息')
        this.isReady = true
      }

      if (connection === 'close') {
        const shouldReconnect =
          lastDisconnect?.error?.output?.statusCode !== 401

        if (shouldReconnect) {
          console.log('🔄 连接断开，5秒后重连...')
          setTimeout(() => this.initialize(), 5000)
        }
      }
    })

    // 监听凭据更新
    this.sock.ev.on('creds.update', saveCreds)

    // 监听消息（核心功能）
    this.sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return

      for (const message of messages) {
        await this.handleMessage(message)
      }
    })
  }

  /**
   * 处理接收到的消息
   */
  async handleMessage(message) {
    try {
      // 1. 分析消息
      const result = this.analyzer.analyzeMessage(message)

      if (!result) {
        // 不是打卡消息，忽略
        return
      }

      console.log('📥 检测到打卡消息:', result)

      // 2. 匹配用户
      const user = await this.analyzer.matchUser(result.userName, this.db)

      if (!user) {
        console.log('⚠️  未找到匹配用户:', result.userName)
        // 可选：发送提示消息
        await this.sendUnknownUserNotice(result.userName)
        return
      }

      console.log('✅ 匹配到用户:', user.name)

      // 3. 更新用户状态
      await this.db.updateUser(user.id, {
        isRead: true,
        unreadDays: 0,
        lastCheckIn: new Date(result.timestamp),
        checkInMethod: 'whatsapp_auto'
      })

      // 4. 记录打卡历史
      await this.db.saveCheckInRecord({
        userId: user.id,
        userName: user.name,
        timestamp: result.timestamp,
        messageId: result.messageId,
        originalMessage: result.originalMessage,
        method: 'whatsapp_auto'
      })

      console.log('💾 用户状态已更新:', user.name, '→ 已读')

      // 5. 可选：发送确认消息
      // await this.sendCheckInConfirmation(user.name)

    } catch (error) {
      console.error('❌ 处理消息失败:', error)
    }
  }

  /**
   * 发送未知用户提示
   */
  async sendUnknownUserNotice(userName) {
    const message = `⚠️ 未识别的用户: ${userName}\n请联系管理员添加到系统中。`

    await this.sock.sendMessage(
      process.env.WHATSAPP_GROUP_ID,
      { text: message }
    )
  }

  /**
   * 发送打卡确认（可选）
   */
  async sendCheckInConfirmation(userName) {
    const message = `✅ ${userName} 的打卡已记录`

    await this.sock.sendMessage(
      process.env.WHATSAPP_GROUP_ID,
      { text: message }
    )
  }

  /**
   * 发送消息到群组
   */
  async sendToGroup(message) {
    if (!this.isReady) {
      throw new Error('WhatsApp 未连接')
    }

    await this.sock.sendMessage(
      process.env.WHATSAPP_GROUP_ID,
      { text: message }
    )
  }
}

module.exports = WhatsAppListener
```

---

## ⏰ 定时任务配置

```javascript
// scheduler.js
// 定时任务调度器

const cron = require('node-cron')
const Database = require('./database')
const WhatsAppListener = require('./whatsapp-service/message-listener')

class Scheduler {
  constructor() {
    this.db = new Database()
    this.whatsapp = null
  }

  setWhatsAppService(whatsapp) {
    this.whatsapp = whatsapp
  }

  start() {
    console.log('⏰ 启动定时任务调度器')

    // 任务1: 每天凌晨 4:01 重置用户状态
    cron.schedule('1 4 * * *', async () => {
      console.log('🔄 执行定时任务: 重置用户状态')
      await this.resetUserStatuses()
    }, {
      timezone: 'Asia/Shanghai'
    })

    // 任务2: 每天早上 7:00 发送读经计划
    cron.schedule('0 7 * * *', async () => {
      console.log('📖 执行定时任务: 发送读经计划')
      await this.sendReadingPlan()
    }, {
      timezone: 'Asia/Shanghai'
    })

    // 任务3: 每天早上 7:05 发送每日箴言
    cron.schedule('5 7 * * *', async () => {
      console.log('✨ 执行定时任务: 发送每日箴言')
      await this.sendDailyVerse()
    }, {
      timezone: 'Asia/Shanghai'
    })

    // 任务4: 每天晚上 9:00 发送统计提醒
    cron.schedule('0 21 * * *', async () => {
      console.log('📊 执行定时任务: 发送统计')
      await this.sendStatistics()
    }, {
      timezone: 'Asia/Shanghai'
    })

    console.log('✅ 定时任务已启动')
  }

  /**
   * 重置用户状态
   */
  async resetUserStatuses() {
    const users = await this.db.getUsers()
    const maxUnreadDays = 7

    for (const user of users) {
      if (user.frozen) continue

      if (user.isRead) {
        // 已读 → 未读（第1天）
        await this.db.updateUser(user.id, {
          isRead: false,
          unreadDays: 1
        })
      } else {
        // 未读天数 +1
        const newUnreadDays = user.unreadDays + 1

        if (newUnreadDays >= maxUnreadDays) {
          // 达到上限，自动冻结
          await this.db.updateUser(user.id, {
            unreadDays: maxUnreadDays,
            frozen: true
          })
        } else {
          await this.db.updateUser(user.id, {
            unreadDays: newUnreadDays
          })
        }
      }
    }

    console.log('✅ 用户状态重置完成')
  }

  /**
   * 发送读经计划
   */
  async sendReadingPlan() {
    try {
      // 从 Gist 或 API 获取读经计划
      const response = await fetch(
        'https://gist.githubusercontent.com/linbmv/8adb195011a6422d4ee40f773f32a8fa/raw/bible_reading_plan.txt'
      )
      const plan = await response.text()

      const message = `📖 *今日读经计划*\n\n${plan.trim()}\n\n请在群里回复"已读"或"完成"进行打卡 ✅`

      await this.whatsapp.sendToGroup(message)

      console.log('✅ 读经计划已发送')
    } catch (error) {
      console.error('❌ 发送读经计划失败:', error)
    }
  }

  /**
   * 发送每日箴言
   */
  async sendDailyVerse() {
    try {
      // 从数据库获取今日箴言
      const verse = await this.db.getTodayVerse()

      if (!verse) {
        console.log('⚠️  未找到今日箴言')
        return
      }

      const message = `✨ *每日箴言*\n\n${verse.content}\n\n— ${verse.reference}`

      await this.whatsapp.sendToGroup(message)

      console.log('✅ 每日箴言已发送')
    } catch (error) {
      console.error('❌ 发送箴言失败:', error)
    }
  }

  /**
   * 发送统计
   */
  async sendStatistics() {
    try {
      const users = await this.db.getUsers()

      // 生成统计
      const unreadGroups = {}

      users.forEach(user => {
        if (!user.isRead && !user.frozen && user.unreadDays > 0) {
          if (!unreadGroups[user.unreadDays]) {
            unreadGroups[user.unreadDays] = []
          }
          unreadGroups[user.unreadDays].push(user.name)
        }
      })

      if (Object.keys(unreadGroups).length === 0) {
        console.log('✅ 所有用户已读，无需发送统计')
        return
      }

      // 生成消息
      let message = '📊 *今日读经统计*\n\n'

      for (let days = 1; days <= 7; days++) {
        if (unreadGroups[days] && unreadGroups[days].length > 0) {
          const names = unreadGroups[days].map(n => `@${n}`).join(' ')
          message += `${names} ${days}日未读\n`
        }
      }

      message += '\n请尽快完成读经打卡 🙏'

      await this.whatsapp.sendToGroup(message)

      console.log('✅ 统计已发送')
    } catch (error) {
      console.error('❌ 发送统计失败:', error)
    }
  }
}

module.exports = Scheduler
```

---

## 📊 资源需求总结

### 推荐配置方案

| 配置项 | 最低配置 | 推荐配置 | 理想配置 |
|-------|---------|---------|---------|
| **CPU** | 1 vCPU | 2 vCPU | 2-4 vCPU |
| **内存** | 512MB | 1GB | 2GB |
| **存储** | 5GB | 10GB | 20GB |
| **带宽** | 100MB/月 | 1GB/月 | 不限 |
| **月费** | $0 (免费) | $5-6 | $10-12 |

### VPS 提供商推荐

#### 1. Oracle Cloud Always Free（推荐）
```
配置：
├─ CPU: 1 vCPU (AMD)
├─ RAM: 1GB
├─ 存储: 50GB
├─ 带宽: 10TB/月
└─ 费用: 完全免费 ✅

优势：永久免费，性能足够
申请：https://cloud.oracle.com/free
```

#### 2. Vultr
```
配置：
├─ CPU: 1 vCPU
├─ RAM: 1GB
├─ 存储: 25GB SSD
├─ 带宽: 1TB/月
└─ 费用: $5/月

优势：稳定可靠，支持好
链接：https://www.vultr.com/
```

#### 3. DigitalOcean
```
配置：
├─ CPU: 1 vCPU
├─ RAM: 1GB
├─ 存储: 25GB SSD
├─ 带宽: 1TB/月
└─ 费用: $6/月

优势：简单易用，文档齐全
链接：https://www.digitalocean.com/
```

---

## 🚀 部署步骤

### 快速部署（使用 Oracle Cloud 免费 VPS）

```bash
# 1. SSH 连接到 VPS
ssh ubuntu@your-vps-ip

# 2. 安装 Docker
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo usermod -aG docker $USER

# 3. 安装 Docker Compose
sudo curl -L "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
sudo chmod +x /usr/local/bin/docker-compose

# 4. 克隆项目
git clone https://github.com/你的用户名/bible-reading-system.git
cd bible-reading-system

# 5. 配置环境变量
cp .env.example .env
nano .env
# 填写必要的配置

# 6. 启动服务
docker-compose up -d

# 7. 查看日志（首次登录需扫描 QR 码）
docker-compose logs -f whatsapp

# 8. 扫描 QR 码登录 WhatsApp
# 使用手机 WhatsApp 扫描终端中显示的 QR 码

# 9. 检查服务状态
docker-compose ps

# 10. 访问管理界面
# http://your-vps-ip:8080
```

---

## 📈 性能监控

### 监控指标

```javascript
// monitoring.js
// 性能监控模块

const os = require('os')

class Monitor {
  static getSystemMetrics() {
    return {
      cpu: {
        usage: process.cpuUsage(),
        cores: os.cpus().length
      },
      memory: {
        total: os.totalmem(),
        free: os.freemem(),
        used: os.totalmem() - os.freemem(),
        percentage: ((os.totalmem() - os.freemem()) / os.totalmem() * 100).toFixed(2)
      },
      uptime: {
        system: os.uptime(),
        process: process.uptime()
      }
    }
  }

  static async getApplicationMetrics(db) {
    const users = await db.getUsers()
    const todayCheckIns = await db.getTodayCheckIns()

    return {
      users: {
        total: users.length,
        active: users.filter(u => !u.frozen).length,
        frozen: users.filter(u => u.frozen).length
      },
      checkIns: {
        today: todayCheckIns.length,
        rate: (todayCheckIns.length / users.length * 100).toFixed(2) + '%'
      },
      whatsapp: {
        connected: true,  // 从 WhatsApp 服务获取
        messagesProcessed: 0  // 从缓存获取
      }
    }
  }
}
```

---

## 🎯 总结

### 完全自动化系统优势

| 对比项 | 当前系统 | 自动化系统 |
|-------|---------|-----------|
| **管理员工作量** | 每天 30 分钟 | 每周 5 分钟（仅监控） |
| **打卡方式** | 手动标记 | 群里发"已读"自动识别 |
| **统计发送** | 手动点击 | 自动定时发送 |
| **读经计划** | 手动发送 | 自动定时发送 |
| **箴言发送** | 无 | 自动定时发送 |
| **准确性** | 依赖人工 | AI 自动识别 |
| **遗漏风险** | 高 | 零 |

### 资源需求总结

**最佳配置推荐**：
- ✅ **CPU**: 1-2 vCPU
- ✅ **内存**: 1GB RAM
- ✅ **存储**: 10GB
- ✅ **费用**: $0（Oracle Cloud Always Free）

**结论**：完全可以在免费 VPS 上运行！

---

需要我提供：
1. ✅ 完整的源代码实现？
2. ✅ Docker 一键部署脚本？
3. ✅ 详细的部署文档？
4. ✅ 数据库设计方案？

请告诉我您需要什么！
