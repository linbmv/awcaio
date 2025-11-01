# ⚠️ WhatsApp 群组发送方案 - 现实检查

## 重要声明

我需要更正之前的建议。经过深入研究，我发现 **WhatsApp Business Cloud API 对群组消息有严格限制**。

---

## 🚫 WhatsApp Business Cloud API 的群组限制

### 官方限制（2024年最新政策）

```
WhatsApp Business Cloud API 群组消息限制：

❌ 不能主动发送消息到群组
❌ 不能直接向群组发起对话
✅ 只能回复群组中用户的消息（被动回复）
✅ 只能在 24 小时窗口内回复
```

### 为什么有这些限制？

Meta 的解释：
- 防止垃圾消息
- 保护用户隐私
- 避免商业滥用

**结论**：WhatsApp Business Cloud API **不适合**主动推送统计到群组的场景！

---

## ✅ 实际可行的 WhatsApp 群组推送方案

### 方案对比

| 方案 | 主动发送群组 | Vercel 兼容 | 免费 | 稳定性 | 推荐度 |
|-----|-------------|------------|------|--------|--------|
| Baileys (当前) | ✅ 是 | ❌ 差 | ✅ 是 | 🟡 中 | ⭐⭐⭐ |
| WhatsApp Business API | ❌ 否 | ✅ 好 | ✅ 是 | 🟢 高 | ❌ 不可行 |
| Baileys + VPS | ✅ 是 | ✅ 好 | 🟡 部分 | 🟢 高 | ⭐⭐⭐⭐⭐ |
| WhatsApp Business APP | ✅ 是 | ❌ 差 | ✅ 是 | 🟢 高 | ⭐⭐⭐⭐ |

---

## 🎯 推荐方案：Baileys + VPS（最佳方案）

### 为什么这是最佳选择？

**您的需求分析**：
- ✅ 必须发送到 WhatsApp 群组
- ✅ 每天 1 次，最多 6 次
- ✅ 低频使用

**方案优势**：
- ✅ 完全支持群组消息
- ✅ 保持长连接，稳定可靠
- ✅ 一次配置，长期使用
- ✅ VPS 成本低（$5/月 或 免费）

---

## 🏗️ 完整实现架构

```
┌─────────────────────────────────────────────────┐
│                系统架构                           │
├─────────────────────────────────────────────────┤
│                                                 │
│  Vercel (前端 + API)                             │
│    ├─ 用户管理                                   │
│    ├─ 数据存储 (Gist)                           │
│    └─ 统计生成                                   │
│         │                                        │
│         │ HTTP POST                              │
│         ▼                                        │
│  VPS (WhatsApp 发送器)                           │
│    ├─ Baileys 长连接                             │
│    ├─ Express API 接收请求                       │
│    └─ 发送到 WhatsApp 群组                       │
│                                                 │
└─────────────────────────────────────────────────┘
```

### 数据流

```
用户点击"发送统计"
    ↓
Vercel API: 生成统计文本
    ↓
HTTP POST → VPS:3000/send-to-group
    ↓
VPS: Baileys 发送到 WhatsApp 群组
    ↓
返回发送结果
    ↓
前端显示成功提示
```

---

## 📋 实现代码

### 1. VPS 端：WhatsApp 发送器

```javascript
// vps-server/index.js
// 运行在 VPS 上的 WhatsApp 发送服务

const express = require('express')
const { useMultiFileAuthState, makeWASocket, Browsers, DisconnectReason } = require('baileys')
const pino = require('pino')

const app = express()
app.use(express.json())

// WhatsApp 连接管理
class WhatsAppConnection {
  constructor() {
    this.sock = null
    this.isReady = false
  }

  async initialize() {
    console.log('初始化 WhatsApp 连接...')

    const { state, saveCreds } = await useMultiFileAuthState('./auth_info')

    this.sock = makeWASocket({
      auth: state,
      printQRInTerminal: true,  // 首次登录时显示 QR 码
      logger: pino({ level: 'silent' }),  // 关闭详细日志
      browser: Browsers.macOS('Desktop'),
      markOnlineOnConnect: false,  // 不显示在线状态
    })

    // 连接事件监听
    this.sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update

      if (qr) {
        console.log('请扫描 QR 码登录 WhatsApp')
      }

      if (connection === 'close') {
        const shouldReconnect =
          lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut

        console.log('连接关闭，是否重连:', shouldReconnect)

        if (shouldReconnect) {
          setTimeout(() => this.initialize(), 5000)
        } else {
          console.log('已登出，需要重新扫描 QR 码')
        }
      } else if (connection === 'open') {
        console.log('✅ WhatsApp 连接成功')
        this.isReady = true
      }
    })

    // 凭据更新
    this.sock.ev.on('creds.update', saveCreds)
  }

  async sendToGroup(groupId, message) {
    if (!this.isReady) {
      throw new Error('WhatsApp 未连接')
    }

    try {
      // 确保 groupId 格式正确
      const formattedGroupId = groupId.endsWith('@g.us')
        ? groupId
        : `${groupId}@g.us`

      await this.sock.sendMessage(formattedGroupId, {
        text: message
      })

      console.log('✅ 消息已发送到群组:', formattedGroupId)
      return { success: true }
    } catch (error) {
      console.error('❌ 发送失败:', error)
      throw error
    }
  }

  isConnected() {
    return this.isReady
  }
}

// 创建全局实例
const whatsapp = new WhatsAppConnection()

// API 路由
app.post('/send-to-group', async (req, res) => {
  try {
    const { groupId, message, secret } = req.body

    // 简单的安全验证
    if (secret !== process.env.API_SECRET) {
      return res.status(401).json({ error: '未授权' })
    }

    if (!groupId || !message) {
      return res.status(400).json({ error: '缺少 groupId 或 message' })
    }

    if (!whatsapp.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp 未连接' })
    }

    await whatsapp.sendToGroup(groupId, message)

    res.json({
      success: true,
      message: '消息已发送',
      timestamp: new Date().toISOString()
    })
  } catch (error) {
    res.status(500).json({
      error: '发送失败',
      details: error.message
    })
  }
})

// 健康检查
app.get('/health', (req, res) => {
  res.json({
    status: whatsapp.isConnected() ? 'connected' : 'disconnected',
    timestamp: new Date().toISOString()
  })
})

// 启动服务
const PORT = process.env.PORT || 3000

app.listen(PORT, async () => {
  console.log(`🚀 服务器运行在端口 ${PORT}`)

  // 初始化 WhatsApp 连接
  await whatsapp.initialize()
})
```

### 2. VPS 端：配置文件

```javascript
// vps-server/package.json
{
  "name": "whatsapp-sender",
  "version": "1.0.0",
  "main": "index.js",
  "scripts": {
    "start": "node index.js",
    "dev": "nodemon index.js"
  },
  "dependencies": {
    "baileys": "^6.7.20",
    "express": "^4.18.2",
    "pino": "^8.19.0"
  },
  "devDependencies": {
    "nodemon": "^3.0.1"
  }
}
```

```bash
# vps-server/.env
API_SECRET=你的安全密钥（随机生成）
PORT=3000
```

### 3. Vercel 端：调用 VPS 发送器

```javascript
// api/send-statistics.js
// Vercel Serverless Function

const { db } = require('./_lib/db')
const { generateStatisticsText } = require('./_lib/utils')

// VPS 配置
const VPS_URL = process.env.VPS_WHATSAPP_URL  // 如: http://your-vps-ip:3000
const VPS_SECRET = process.env.VPS_API_SECRET
const WHATSAPP_GROUP_ID = process.env.WHATSAPP_GROUP_ID

async function sendToVPS(message) {
  const response = await fetch(`${VPS_URL}/send-to-group`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      groupId: WHATSAPP_GROUP_ID,
      message: message,
      secret: VPS_SECRET
    })
  })

  if (!response.ok) {
    const error = await response.json()
    throw new Error(error.error || '发送失败')
  }

  return await response.json()
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') {
    return res.status(200).end()
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: '仅支持 POST 请求' })
  }

  try {
    // 1. 获取用户数据
    const users = await db.getUsers()

    // 2. 生成统计
    const statsText = generateStatisticsText(users)

    // 3. 检查是否有未读用户
    const unreadUsers = users.filter(u => !u.isRead && !u.frozen)

    if (unreadUsers.length === 0) {
      return res.json({
        success: true,
        message: '所有用户已读，无需发送统计',
        sent: false
      })
    }

    // 4. 发送到 VPS（VPS 转发到 WhatsApp 群组）
    const result = await sendToVPS(statsText)

    // 5. 记录发送历史
    await db.savePushHistory({
      timestamp: new Date().toISOString(),
      statistics: statsText,
      channel: 'WhatsApp群组',
      unreadCount: unreadUsers.length
    })

    return res.json({
      success: true,
      message: '统计已发送到 WhatsApp 群组',
      sent: true,
      details: {
        unreadCount: unreadUsers.length,
        timestamp: result.timestamp
      }
    })

  } catch (error) {
    console.error('发送统计失败:', error)
    return res.status(500).json({
      error: '发送失败',
      details: error.message
    })
  }
}
```

### 4. Vercel 环境变量

```env
# .env 或 Vercel 环境变量

# VPS 配置
VPS_WHATSAPP_URL=http://your-vps-ip:3000
VPS_API_SECRET=你的安全密钥（与VPS相同）
WHATSAPP_GROUP_ID=120363xxxxxxxxxx@g.us

# 原有配置
APP_PASSWORD=你的密码
GIST_ID=你的GistID
GIST_TOKEN=你的GistToken
```

---

## 🖥️ VPS 部署方案

### 方案A：免费 VPS（Oracle Cloud Always Free）

**优势**：
- ✅ 完全免费
- ✅ 无时间限制
- ✅ 性能足够（1核1GB）

**步骤**：
1. 注册 Oracle Cloud（需信用卡验证，不扣费）
2. 创建 Always Free VM（Ubuntu 22.04）
3. 开放端口 3000
4. 部署代码

**配置命令**：
```bash
# SSH 连接到 VPS
ssh ubuntu@your-vps-ip

# 安装 Node.js
curl -fsSL https://deb.nodesource.com/setup_18.x | sudo -E bash -
sudo apt-get install -y nodejs

# 克隆代码
git clone https://github.com/你的用户名/whatsapp-sender.git
cd whatsapp-sender

# 安装依赖
npm install

# 创建 .env 文件
nano .env
# 输入：
# API_SECRET=你的随机密钥
# PORT=3000

# 使用 PM2 保持运行
npm install -g pm2
pm2 start index.js --name whatsapp-sender
pm2 startup
pm2 save

# 首次登录：扫描 QR 码
pm2 logs whatsapp-sender
# 用手机 WhatsApp 扫描终端中的 QR 码

# 测试连接
curl http://localhost:3000/health
```

### 方案B：付费 VPS（推荐新手）

**Vultr / DigitalOcean / Linode**：
- 价格：$5-6/月
- 优势：简单易用，支持好

**Cloudflare Tunnel（高级）**：
```bash
# 使用 Cloudflare Tunnel 代替公网 IP
# 优势：
# - 无需公网 IP
# - 免费
# - 更安全（不暴露 VPS 端口）

cloudflared tunnel create whatsapp-sender
cloudflared tunnel route dns whatsapp-sender whatsapp.yourdomain.com
cloudflared tunnel run whatsapp-sender
```

---

## 🔒 安全加固

### 1. API 密钥验证

```javascript
// 使用强随机密钥
const crypto = require('crypto')
const API_SECRET = crypto.randomBytes(32).toString('hex')

// 保存到 .env
// API_SECRET=生成的随机密钥
```

### 2. IP 白名单（可选）

```javascript
// vps-server/index.js 添加中间件

const ALLOWED_IPS = [
  '76.76.21.21',  // Vercel IP 范围（示例）
  // 添加 Vercel 的出站 IP
]

app.use((req, res, next) => {
  const clientIp = req.ip || req.connection.remoteAddress

  if (!ALLOWED_IPS.includes(clientIp)) {
    return res.status(403).json({ error: '禁止访问' })
  }

  next()
})
```

### 3. HTTPS（生产环境推荐）

```bash
# 使用 Let's Encrypt 免费证书
sudo apt-get install certbot
sudo certbot certonly --standalone -d your-domain.com

# 修改 VPS 代码使用 HTTPS
const https = require('https')
const fs = require('fs')

const options = {
  key: fs.readFileSync('/etc/letsencrypt/live/your-domain.com/privkey.pem'),
  cert: fs.readFileSync('/etc/letsencrypt/live/your-domain.com/fullchain.pem')
}

https.createServer(options, app).listen(3000)
```

---

## 📊 方案对比总结

### 完整对比

| 特性 | Baileys (Vercel) | Baileys (VPS) | WhatsApp Business API |
|-----|-----------------|---------------|----------------------|
| 群组消息 | ✅ 支持 | ✅ 支持 | ❌ 限制 |
| 稳定性 | 🟡 中 | 🟢 高 | 🟢 高 |
| 部署难度 | 🔴 困难 | 🟡 中等 | 🟢 简单 |
| 运行成本 | 免费 | $0-6/月 | 免费 |
| 维护成本 | 高 | 低 | 零 |
| **推荐度** | ⭐⭐ | ⭐⭐⭐⭐⭐ | ❌ |

---

## 🎯 最终推荐

**对于您的需求（必须发送到 WhatsApp 群组）**：

### 推荐方案：Baileys + 免费 VPS

**理由**：
1. ✅ 完全满足需求（群组消息）
2. ✅ 免费（Oracle Cloud Always Free）
3. ✅ 稳定可靠（长连接）
4. ✅ 一次配置，长期使用
5. ✅ 低频使用场景完美匹配

**成本分析**：
- VPS：$0（Oracle Always Free）
- 时间成本：初次部署 30 分钟

---

## 🚀 立即开始部署

需要我帮您：

1. ✅ 提供完整的 VPS 部署脚本？
2. ✅ 创建一键部署脚本？
3. ✅ 编写详细的部署文档？
4. ✅ 生成测试代码？

请告诉我您需要什么！我建议先从**Oracle Cloud 免费 VPS 申请**开始。
