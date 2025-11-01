# 读经管理系统部署和使用指南

## 概述

本系统是一个完整的读经管理系统，包含以下核心功能：
- 用户读经状态跟踪
- 每日读经计划自动发送
- 每日圣徒日历（箴言）自动发送
- WhatsApp群组消息发送
- 用户管理（添加/删除/冻结）

## 环境配置

### 1. 环境变量配置

复制 `.env.example` 到 `.env` 并根据需要修改配置：

```env
# 应用密码（默认为 admin123）
APP_PASSWORD=admin123

# 时区设置（默认为 Asia/Shanghai）
TIMEZONE=Asia/Shanghai

# 最大未读天数（默认为 7）
MAX_UNREAD_DAYS=7

# Vercel Cron 任务密钥（用于保护定时任务）
CRON_SECRET=your_cron_secret_here

# WhatsApp Baileys (可选，用于直接发送消息，需要首次登录)
WHATSAPP_BAILEYS_ENABLED=true
WHATSAPP_BAILEYS_RECIPIENT_PHONE=recipient_phone_number
WHATSAPP_BAILEYS_AUTO_INIT=true

# Bark (可选, iOS推送)
BARK_URL=your_bark_url

# 通用 Webhook (可选)
WEBHOOK_URL=your_webhook_url

# WhatsApp群组ID（用于发送每日读经计划和圣徒日历）
WHATSAPP_GROUP_1=your_group_1_id@s.whatsapp.net
WHATSAPP_GROUP_2=your_group_2_id@s.whatsapp.net
WHATSAPP_GROUP_3=your_group_3_id@s.whatsapp.net

# 管理员密钥（用于内容管理API）
ADMIN_SECRET=your_admin_secret_here
```

### 2. WhatsApp配置

1. 确保设置了正确的WhatsApp群组ID（WHATSAPP_GROUP_1, WHATSAPP_GROUP_2, WHATSAPP_GROUP_3）
2. 群组ID格式应为：`群组ID@g.us`
3. 首次使用时需要扫描QR码登录

## 首次部署步骤

### 1. 安装依赖

```bash
npm install
```

### 2. 首次登录WhatsApp

1. 启动应用后，控制台会显示QR码
2. 使用手机WhatsApp扫描终端中显示的QR码
3. 登录成功后，凭据将保存在 `./whatsapp_auth` 目录中

### 3. 导入读经计划数据

使用提供的数据导入脚本：

```bash
# 生成示例数据并导入
node scripts/import-reading-plans.js generate

# 或从文件导入
node scripts/import-reading-plans.js import your-reading-plans.json
```

## 功能说明

### 1. 自动发送功能

系统将在每天北京时间凌晨4:01自动执行以下操作：
- 重置所有用户的读经状态
- 向三个指定的WhatsApp群组发送每日读经计划
- 向三个指定的WhatsApp群组发送每日圣徒日历（箴言）

### 2. 用户管理

- **添加用户**：点击右上角的"+"按钮
- **更新状态**：点击用户卡片切换读经状态
- **管理用户**：长按或右键点击用户卡片进行删除/冻结操作

### 3. 统计功能

- 点击"统计"按钮生成当前统计信息
- 统计信息会自动复制到剪贴板
- 可选择发送到指定的通知渠道

### 4. 每日内容查看

- 前端页面顶部显示当日的读经计划和圣徒日历
- 用户可以点击"标记为已读"按钮记录自己的阅读状态

## 数据管理

### 1. 数据格式模板

系统提供了数据格式模板：
- `templates/reading-plans-template.json` - 读经计划数据模板
- `templates/saint-calendar-template.json` - 圣徒日历数据模板

### 2. 管理员API

管理员可以通过API管理内容：
- GET `/api/admin/content?type=bible-reading-plan&date=2025-01-01` - 获取特定日期的读经计划
- GET `/api/admin/content?type=saint-calendar&date=2025-01-01` - 获取特定日期的圣徒日历
- POST `/api/admin/content` - 批量导入内容

## 部署说明

### Vercel部署

1. 确保在Vercel项目设置中配置了正确的环境变量
2. 定时任务会在每天北京时间凌晨4:01执行
3. 首次部署后需要在本地完成WhatsApp登录流程，然后将`whatsapp_auth`目录上传

### Docker部署

系统也支持Docker部署，参考`docker/`目录中的Dockerfile。

## 故障排除

### 1. WhatsApp连接问题

- 检查`whatsapp_auth`目录是否存在且有读写权限
- 确认网络连接正常
- 如果连接断开，系统会自动尝试重连

### 2. 定时任务不执行

- 检查`CRON_SECRET`环境变量是否正确配置
- 确认Vercel定时任务已启用

### 3. 消息发送失败

- 确认WhatsApp群组ID格式正确
- 检查群组权限设置
- 确认WhatsApp账号未被限制

## 安全考虑

- 管理员API需要使用`ADMIN_SECRET`进行认证
- 定时任务API需要使用`CRON_SECRET`进行认证
- 敏感的认证凭据文件需要适当保护
- 不要将认证文件提交到版本控制系统

## 维护说明

- 定期检查系统日志
- 监控WhatsApp连接状态
- 定期备份数据（系统会自动备份到Gist）
- 根据需要更新读经计划和圣徒日历数据

此系统提供了一个完整的自动化读经管理解决方案，支持每日内容自动发送和用户状态跟踪。