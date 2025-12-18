# 📱 用户交互方式与打卡逻辑整理文档

## 📋 目录
1. [用户交互方式](#用户交互方式)
2. [打卡逻辑流程](#打卡逻辑流程)
3. [状态管理机制](#状态管理机制)
4. [WhatsApp 自动打卡](#whatsapp-自动打卡)
5. [优化建议](#优化建议)

---

## 1. 用户交互方式

### 1.1 前端界面交互

#### PC端交互
- **单击用户卡片**: 切换读经状态
  - 已读 → 未读（弹出天数选择框）
  - 未读 → 已读（直接标记为已读）
- **右键用户卡片**: 显示操作菜单
  - 删除用户
  - 冻结/解冻用户

#### 移动端交互
- **双击用户卡片**: 切换读经状态（300ms内连续点击）
  - 已读 → 未读（弹出天数选择框）
  - 未读 → 已读（直接标记为已读）
  - 冻结用户 → 解冻
- **长按用户卡片**: 显示操作菜单（500ms长按）
  - 删除用户
  - 冻结/解冻用户
- **滑动检测**: 垂直滑动超过10px取消所有操作

#### 交互逻辑代码分析
```javascript
// UserCard.vue 核心交互逻辑
const handleDoubleClick = (e) => {
  const now = Date.now()
  const DOUBLE_TAP_DELAY = 300

  if (lastTap.value && (now - lastTap.value) < DOUBLE_TAP_DELAY) {
    // 双击确认，触发状态切换
    emit('state-change', props.user)
    lastTap.value = 0
  } else {
    lastTap.value = now
  }
}

// 长按检测
const handleTouchStart = (e) => {
  longPressTimer.value = setTimeout(() => {
    if (!hasMoved.value) {
      emit('context-menu', e, props.user)
    }
  }, 500)
}
```

### 1.2 状态切换逻辑

#### 状态切换规则
```javascript
// App.vue 状态切换处理
async function handleUserStateChange(user) {
  if (!isAuthenticated.value || user.frozen) return

  if (user.isRead) {
    // 已读 → 未读：弹出天数选择框
    currentUser.value = user
    currentUnreadDays.value = user.unreadDays || 1
    showUnreadDaysModal.value = true
  } else {
    // 未读 → 已读：直接标记为已读
    await userStore.markUserAsReadToday(user.id)
  }
}
```

#### 用户状态定义
- **isRead**: 是否已读（boolean）
- **unreadDays**: 未读天数（1-7天）
- **frozen**: 是否冻结（boolean）

---

## 2. 打卡逻辑流程

### 2.1 WhatsApp 消息解析

#### 支持的消息格式
```
基础格式：
- "读经完成"           → 自己今日打卡
- "今日读经完成"       → 自己今日打卡
- "补读完成"           → 自己今日打卡

代打卡格式：
- "张三读经完成"       → 为张三今日打卡
- "张三今日读经完成"   → 为张三今日打卡
- "张三2日读经完成"    → 为张三打卡2天
- "张三二天读经完成"   → 为张三打卡2天（支持中文数字）

带日期格式：
- "2024-12-09 张三读经完成"  → 为张三指定日期打卡
- "12-09 读经完成"          → 自己指定日期打卡
```

#### 消息解析引擎
```javascript
// checkin-detector.js 核心解析逻辑
function parseMessage(message, config = {}) {
  const result = {
    userName: null,    // 提取的用户名（代打卡）
    days: 1,          // 打卡天数
    date: null,       // 指定日期
    isProxy: false    // 是否代打卡
  }

  // 1. 检查关键词
  if (!hasKeyword(message, config)) return null

  // 2. 提取日期
  const dateMatch = text.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2})/)

  // 3. 提取用户名和天数
  const match = text.match(/^(.+?)(读经完成|补读完成)/)

  // 4. 解析天数（支持中文数字）
  const daysMatch = prefix.match(/([0-9零一二三四五六七八九十两〇○]+)\s*(日|天)/)

  return result
}
```

### 2.2 用户识别机制

#### 用户匹配策略
```javascript
async function resolveUser(senderJid, extractedName, userMap, db) {
  let found = null
  let mode = 'self'  // 'self' | 'proxy'

  if (extractedName) {
    // 代打卡模式：按姓名查找
    mode = 'proxy'

    // 1. 精确匹配
    for (const user of userMap.values()) {
      const candidates = [user.name, user.username, user.nickname]
      if (candidates.some(n => n.trim() === extractedName.trim())) {
        found = user
        break
      }
    }

    // 2. 模糊匹配（连续子串，至少2个字）
    if (!found && extractedName.length >= 2) {
      // 检查是否为用户名的连续子串
      if (user.name.includes(extractedName) || extractedName.includes(user.name)) {
        found = user
      }
    }
  } else {
    // 自己打卡模式：按WhatsApp JID查找
    found = userMap.get(normalizeJid(senderJid))
  }

  return { user: found, mode }
}
```

### 2.3 打卡记录保存

#### 数据库记录结构
```javascript
// 打卡记录表结构
const checkinRecord = {
  userId: user?.id || null,           // 用户ID
  userName: user?.name || senderName, // 用户名
  whatsappId: senderJid,             // WhatsApp JID
  chatId: messageObj.chatId,         // 群组ID
  date: event.date,                  // 打卡日期 (YYYY-MM-DD)
  messageId: messageObj.id,          // 消息ID
  content: event.line,               // 原始消息内容
  days: event.days,                  // 打卡天数
  timestamp: event.timestamp,        // 时间戳
  autoDetected: true,                // 是否自动检测
  source: 'whatsapp-auto'            // 来源标识
}
```

#### 用户状态更新逻辑
```javascript
// 打卡后状态更新
if (event.user) {
  const user = await db.getUserById(event.user.id)

  if (user.frozen) {
    // 冻结用户打卡后解除冻结
    await db.updateUser(event.user.id, {
      frozen: false,
      unreadDays: 0,
      isRead: true
    })
  } else {
    // 正常用户减少未读天数
    const newUnreadDays = Math.max(0, user.unreadDays - event.days)
    await db.updateUser(event.user.id, {
      unreadDays: newUnreadDays,
      isRead: newUnreadDays === 0
    })
  }
}
```

---

## 3. 状态管理机制

### 3.1 用户状态流转

```mermaid
graph TD
    A[新用户] --> B[未读状态]
    B --> C{打卡?}
    C -->|是| D[已读状态]
    C -->|否| E{天数+1}
    E --> F{>=7天?}
    F -->|是| G[冻结状态]
    F -->|否| B
    D --> H[每日重置]
    H --> B
    G --> I{打卡?}
    I -->|是| J[解冻+已读]
    I -->|否| G
    J --> H
```

### 3.2 每日定时任务

#### 定时任务逻辑（每天04:05执行）
```javascript
async function runCronJob() {
  const users = await dbModule.getUsers()
  const maxUnreadDays = config.maxUnreadDays || 7

  for (const user of users) {
    if (!user.frozen) {
      if (!user.isRead) {
        // 未读用户：天数+1
        user.unreadDays++
        if (user.unreadDays >= maxUnreadDays) {
          // 达到最大天数：冻结
          user.frozen = true
          user.unreadDays = maxUnreadDays
        }
      } else {
        // 已读用户：重置为未读
        user.isRead = false
        user.unreadDays = 1
      }

      await dbModule.updateUser(user.id, {
        isRead: user.isRead,
        unreadDays: user.unreadDays,
        frozen: user.frozen
      })
    }
  }
}
```

### 3.3 自动打卡服务

#### 服务配置
```javascript
// 自动打卡配置
const autoCheckinConfig = {
  enabled: true,                    // 是否启用
  scheduleTime: "22:00",           // 执行时间
  monitoredGroups: [               // 监控的群组
    "120363123456789012@g.us",
    "120363987654321098@g.us"
  ],
  keywords: [                      // 自定义关键词
    "读经完成", "补读完成"
  ],
  lastRun: "2024-12-09T14:00:00.000Z"
}
```

#### 自动检测流程
```javascript
// AutoCheckinService.js 执行流程
async function runCheckinDetection() {
  // 1. 拉取群组消息
  for (const groupId of config.monitoredGroups) {
    await this.fetchAndSaveMessages(groupId, 50)
  }

  // 2. 建立用户映射
  const userMap = new Map()
  users.forEach(user => {
    if (user.whatsapp_contact_id) {
      userMap.set(user.whatsapp_contact_id, user)
    }
  })

  // 3. 检测今日消息
  const todayMessages = await this.db.getWhatsAppMessages({
    chatId: groupId,
    fromTimestamp: todayStart,
    toTimestamp: todayEnd
  })

  // 4. 逐条消息检测
  for (const message of todayMessages) {
    const result = await checkinDetector.detectAndSave(
      message, config, this.db, userMap
    )
  }
}
```

---

## 4. WhatsApp 自动打卡

### 4.1 消息拉取机制

#### 消息获取流程
```javascript
// 拉取群组消息
async function fetchAndSaveMessages(groupId, limit = 100) {
  // 1. 检查WhatsApp连接状态
  if (!this.whatsappService.isConnected()) {
    return { success: false, error: 'WhatsApp未连接' }
  }

  // 2. 拉取消息
  const messages = await this.whatsappService.fetchMessages(groupId, limit)

  // 3. 保存到数据库
  const result = await this.db.saveWhatsAppMessages(messages)

  // 4. 保存用户JID记录
  for (const msg of messages) {
    await this.db.upsertUserJid(msg.from.id, {
      displayName: msg.from.name,
      lastSeenAt: msg.timestamp,
      lastMessageId: msg.id
    })
  }

  return result
}
```

### 4.2 实时消息处理

#### WhatsApp 消息监听
```javascript
// whatsapp-enhanced.js 实时消息处理
sock.ev.on('messages.upsert', async (m) => {
  for (const message of m.messages) {
    // 1. 消息格式化
    const formattedMessage = {
      id: message.key.id,
      chatId: message.key.remoteJid,
      from: {
        id: message.key.participant || message.key.remoteJid,
        name: message.pushName
      },
      message: message.message?.conversation ||
               message.message?.extendedTextMessage?.text,
      timestamp: message.messageTimestamp * 1000
    }

    // 2. 保存消息
    await db.saveWhatsAppMessage(formattedMessage)

    // 3. 实时打卡检测
    if (readingReportParser) {
      await readingReportParser.processMessage(formattedMessage)
    }
  }
})
```

### 4.3 打卡检测配置

#### 关键词配置
```javascript
const defaultKeywords = [
  '读经完成',
  '日读经完成',
  '天读经完成',
  '补读完成',
  '天补读完成',
  '日补读完成'
]

// 支持自定义关键词扩展
const userKeywords = config?.keywords || []
const allKeywords = [...new Set([...defaultKeywords, ...userKeywords])]
```

#### 中文数字支持
```javascript
const CN_NUM_MAP = {
  '零': 0, '〇': 0, '○': 0,
  '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10
}

// 支持格式：
// "二天读经完成" → 2天
// "十一日读经完成" → 11天
// "三十天读经完成" → 30天
```

---

## 5. 优化建议

### 5.1 交互体验优化

#### 移动端交互改进
```javascript
// 建议优化方案
const INTERACTION_CONFIG = {
  doubleTapDelay: 400,      // 增加到400ms，提高识别率
  longPressDelay: 400,      // 减少到400ms，提高响应速度
  moveThreshold: 15,        // 增加移动阈值，减少误触

  // 新增：单击+确认模式（可选）
  singleTapMode: false,     // 单击弹出确认框
  confirmTimeout: 3000      // 确认框自动关闭时间
}
```

#### 视觉反馈增强
```javascript
// 添加操作反馈
function showOperationFeedback(type, message) {
  // Toast 提示
  const toast = document.createElement('div')
  toast.className = `toast toast-${type}`
  toast.textContent = message

  // 动画效果
  toast.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    padding: 12px 20px;
    border-radius: 6px;
    color: white;
    font-size: 14px;
    z-index: 9999;
    transform: translateX(100%);
    transition: transform 0.3s ease;
  `

  document.body.appendChild(toast)

  // 显示动画
  setTimeout(() => {
    toast.style.transform = 'translateX(0)'
  }, 100)

  // 自动移除
  setTimeout(() => {
    toast.style.transform = 'translateX(100%)'
    setTimeout(() => toast.remove(), 300)
  }, 3000)
}
```

### 5.2 打卡逻辑优化

#### 智能用户匹配
```javascript
// 增强用户匹配算法
function enhancedUserMatching(extractedName, users) {
  const candidates = []

  for (const user of users) {
    const score = calculateMatchScore(extractedName, user)
    if (score > 0.6) {  // 相似度阈值
      candidates.push({ user, score })
    }
  }

  // 按相似度排序，返回最佳匹配
  return candidates.sort((a, b) => b.score - a.score)[0]?.user
}

function calculateMatchScore(input, user) {
  const names = [user.name, user.nickname, user.username].filter(Boolean)
  let maxScore = 0

  for (const name of names) {
    // 编辑距离算法
    const score = 1 - (levenshteinDistance(input, name) / Math.max(input.length, name.length))
    maxScore = Math.max(maxScore, score)
  }

  return maxScore
}
```

#### 批量打卡支持
```javascript
// 支持批量打卡消息
// "张三、李四、王五读经完成" → 为3人分别打卡
function parseBatchMessage(message) {
  const separators = ['、', '，', ',', ' ']
  let names = [message]

  for (const sep of separators) {
    if (message.includes(sep)) {
      names = message.split(sep).map(n => n.trim())
      break
    }
  }

  return names.filter(name => name.length > 0)
}
```

### 5.3 性能优化

#### 消息处理优化
```javascript
// 消息去重和缓存
const messageCache = new Map()
const CACHE_TTL = 5 * 60 * 1000  // 5分钟

function shouldProcessMessage(messageId, timestamp) {
  const cached = messageCache.get(messageId)
  if (cached && (Date.now() - cached.timestamp) < CACHE_TTL) {
    return false  // 已处理过的消息
  }

  messageCache.set(messageId, { timestamp: Date.now() })
  return true
}

// 定期清理缓存
setInterval(() => {
  const now = Date.now()
  for (const [id, data] of messageCache.entries()) {
    if (now - data.timestamp > CACHE_TTL) {
      messageCache.delete(id)
    }
  }
}, 60000)  // 每分钟清理一次
```

#### 数据库查询优化
```javascript
// 批量查询优化
async function batchUpdateUsers(updates) {
  const transaction = await db.beginTransaction()

  try {
    for (const update of updates) {
      await db.updateUser(update.id, update.data, { transaction })
    }
    await transaction.commit()
  } catch (error) {
    await transaction.rollback()
    throw error
  }
}
```

---

## 📊 总结

### 当前系统特点
✅ **优势**：
- 支持PC和移动端双重交互方式
- WhatsApp自动打卡功能完善
- 消息解析支持多种格式
- 用户状态管理逻辑清晰

⚠️ **待优化**：
- 移动端双击识别可能不够灵敏
- 用户匹配算法可以更智能
- 缺少操作反馈提示
- 批量操作支持有限

### 建议优化优先级
1. **高优先级**：添加操作反馈提示系统
2. **中优先级**：优化移动端交互体验
3. **低优先级**：增强用户匹配算法
4. **可选**：添加批量打卡支持

---

**文档版本**: v1.0
**生成时间**: 2024-12-09
**适用系统**: AWCA 读经管理系统