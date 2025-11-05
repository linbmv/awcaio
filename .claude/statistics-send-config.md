# 统计发送配置指南

## A. 主页"统计"按钮群组关联发送机制

### 1. 发送流程

当点击主页的"统计"按钮时，系统会执行以下操作：

1. **生成统计信息**：从数据库获取当前用户状态，生成读经统计报告
2. **复制到剪贴板**：自动将统计信息复制到系统剪贴板
3. **发送到指定渠道**：根据环境变量配置，将统计信息发送到指定的通知渠道

### 2. 环境变量配置

#### 2.1 前端环境变量（`.env`文件）

在项目根目录的`.env`文件中添加：

```env
# 通知渠道配置（前端）
# 可选值：whatsapp_baileys, bark, webhook, all
VITE_NOTIFICATION_CHANNEL=whatsapp_baileys
```

#### 2.2 后端环境变量（`.env`文件）

根据选择的渠道，配置相应的后端环境变量：

**WhatsApp 群组发送配置：**

```env
# 启用WhatsApp Baileys服务
WHATSAPP_BAILEYS_ENABLED=true

# 群组发送配置（格式：群组ID@g.us）
# 从WhatsApp管理面板获取群组ID
WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID=1212121212221212@g.us

# 通知渠道
NOTIFICATION_CHANNEL=whatsapp_baileys
```

**Bark推送配置：**

```env
# Bark推送URL（iOS设备通知）
# 格式：https://api.day.app/{your_device_key}
BARK_URL=https://api.day.app/your_device_key_here

# 通知渠道
NOTIFICATION_CHANNEL=bark
```

**Webhook配置：**

```env
# Webhook地址（推送到其他系统）
WEBHOOK_URL=https://your-webhook-endpoint.com/api/webhook

# 通知渠道
NOTIFICATION_CHANNEL=webhook
```

**多渠道发送：**

```env
# 发送到所有配置的渠道
NOTIFICATION_CHANNEL=all
```

### 3. 群组ID获取方法

#### 方法一：从WhatsApp管理面板

1. 打开管理面板 → WhatsApp选项卡
2. 群组管理区域会显示所有群组信息
3. 群组ID格式：`1212121212221212@g.us`
4. 复制需要的群组ID到环境变量中

#### 方法二：从群组邀请链接

1. 获取WhatsApp群组邀请链接
2. 链接格式：`https://chat.whatsapp.com/{groupId}`
3. 提取groupId，格式化为：`{groupId}@g.us`

### 4. 支持的渠道说明

| 渠道名称 | 用途 | 配置要求 |
|---------|------|----------|
| `whatsapp_baileys` | 发送到WhatsApp群组或个人 | 需要WhatsApp Baileys已连接 |
| `bark` | iOS设备推送通知 | 需要Bark应用和设备密钥 |
| `webhook` | 推送到自定义Webhook | 需要可访问的Webhook地址 |
| `all` | 发送到所有已配置的渠道 | 自动检测所有可用渠道 |

### 5. 使用步骤

1. **配置环境变量**：
   ```bash
   # 编辑.env文件
   nano .env
   ```

2. **重启服务**：
   ```bash
   # 停止服务
   taskkill /IM node.exe /F

   # 启动后端（端口3001）
   PORT=3001 node server.js

   # 启动前端（端口3000）
   cd frontend && PORT=3000 pnpm run dev
   ```

3. **使用统计功能**：
   - 点击主页"统计"按钮
   - 系统自动复制统计信息到剪贴板
   - 同时发送到配置的渠道（如WhatsApp群组）

### 6. 注意事项

1. **WhatsApp Baileys**：
   - 必须先在WhatsApp管理面板完成扫码登录
   - 群组ID必须包含`@g.us`后缀
   - 确保Bot已加入目标群组

2. **安全提醒**：
   - 不要在公开代码库中提交包含真实密钥的.env文件
   - 使用环境变量而非硬编码配置

3. **故障排除**：
   - 检查后端日志确认发送状态
   - 确认环境变量配置正确
   - 验证网络连接和API密钥有效性

### 7. 示例配置

完整的`.env`文件示例：

```env
# WhatsApp Baileys配置
WHATSAPP_BAILEYS_ENABLED=true
WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID=1212121212221212@g.us

# 通知渠道
NOTIFICATION_CHANNEL=whatsapp_baileys

# 管理员密码
APP_PASSWORD=admin123

# 时区设置
TIMEZONE=Asia/Shanghai
```

## 8. 高级功能

### 8.1 自定义统计模板

可以通过修改`backend/utils.js`中的`generateStatisticsText`函数来自定义统计报告的格式和内容。

### 8.2 定时自动发送

可以在server.js中添加定时任务，自动定期发送统计信息：

```javascript
// 每天早上8点自动发送统计
cron.schedule('0 8 * * *', async () => {
  const stats = generateStatisticsText(await db.getUsers());
  await notificationService.send('whatsapp_baileys', stats);
}, {
  timezone: 'Asia/Shanghai'
});
```

### 8.3 多群组支持

如果需要发送到多个群组，可以：

1. 在notification.js中扩展sendWhatsAppBaileys方法
2. 支持群组ID数组配置
3. 循环发送到所有群组
