# 📘 定时消息发送功能使用指南

## 🎯 功能概述

AWCA系统现已集成定时消息发送功能，可在每日早上4:01自动向配置的群组发送读经计划和圣徒日历内容。

## ⚙️ 配置说明

### 1. 群组配置 (`config/groups.json`)

编辑此文件配置目标群组：

```json
{
  "targetGroups": [
    {
      "id": "",                          // WhatsApp群组ID（必填）
      "name": "读经群1",                  // 群组名称
      "enabled": true,                   // 是否启用
      "priority": 1                      // 优先级
    }
  ],
  "sendInterval": 2000,                  // 群组间发送间隔（毫秒）
  "maxRetries": 3                        // 最大重试次数
}
```

**获取WhatsApp群组ID：**
1. 在WhatsApp Web中打开目标群组
2. 查看浏览器地址栏URL
3. 复制类似 `120363123456789012@g.us` 的群组ID
4. 填入配置文件的 `id` 字段

### 2. 调度配置 (`config/scheduling.json`)

```json
{
  "dailyMessage": {
    "enabled": true,                    // 是否启用定时发送
    "schedule": "1 4 * * *",            // Cron表达式：每天4:01
    "timezone": "Asia/Shanghai",         // 时区
    "retryAttempts": 3,                 // 重试次数
    "retryDelay": 300000                // 重试延迟（5分钟）
  }
}
```

**Cron表达式示例：**
- `1 4 * * *` = 每天4:01
- `0 6 * * *` = 每天6:00
- `30 8 * * 1-5` = 周一到周五8:30

## 🚀 快速开始

### 步骤1：配置群组ID

1. 打开 `config/groups.json`
2. 将第一个群组的 `id` 字段填入你的WhatsApp群组ID
3. 根据需要修改 `name`、`enabled` 等字段

### 步骤2：启动服务

```bash
npm start
```

看到以下日志表示启动成功：

```
✅ DailyMessageService 初始化完成
   - 调度时间: 1 4 * * *
   - 启用状态: true
🚀 定时消息发送服务已启动
```

### 步骤3：测试功能

不等待定时任务，立即测试：

```bash
node test-daily-message.js
```

## 📊 功能特性

### ✅ 已实现功能

- 定时任务调度（每天4:01自动执行）
- 多群组支持（可配置多个目标群组）
- 内容智能缓存（24小时缓存，减少网络请求）
- 自动重试机制（失败后指数退避重试）
- 原样内容发送（不做任何格式化转换）
- 服务隔离设计（不影响现有打卡功能）
- 优雅启动和关闭

### 📈 监控统计

系统会实时记录：
- 累计发送次数
- 成功/失败次数
- 发送成功率
- 最后发送时间

## 🔧 常见操作

### 添加多个群组

编辑 `config/groups.json`：

```json
{
  "targetGroups": [
    {
      "id": "群组1ID@g.us",
      "name": "读经群1",
      "enabled": true,
      "priority": 1
    },
    {
      "id": "群组2ID@g.us",
      "name": "读经群2",
      "enabled": true,
      "priority": 2
    },
    {
      "id": "群组3ID@g.us",
      "name": "读经群3",
      "enabled": true,
      "priority": 3
    }
  ]
}
```

### 临时禁用某个群组

将对应群组的 `enabled` 设置为 `false`：

```json
{
  "id": "群组ID@g.us",
  "name": "读经群1",
  "enabled": false,  // 禁用此群组
  "priority": 1
}
```

### 修改发送时间

编辑 `config/scheduling.json` 的 `schedule` 字段：

```json
"schedule": "0 6 * * *"  // 改为每天6:00
```

### 禁用定时发送

```json
"dailyMessage": {
  "enabled": false  // 关闭定时发送
}
```

## 📝 日志说明

### 正常发送日志

```
============================================================
🔔 执行定时消息发送任务
时间: 2024-12-18 04:01:00
============================================================
获取每日内容: 2024-12-18
成功获取 bible_reading 内容
成功获取 daily_word 内容

准备发送到 3 个群组...

发送到: 读经群1 (ID...)
✅ 读经群1 发送成功
发送到: 读经群2 (ID...)
✅ 读经群2 发送成功
发送到: 读经群3 (ID...)
✅ 读经群3 发送成功

📊 发送统计:
   总计: 3 个群组
   成功: 3 个
   失败: 0 个
📈 总体统计:
   成功率: 100.00%
```

### 错误处理日志

```
❌ 读经群1 发送失败: Connection timeout
⏳ 读经群1 将在 300 秒后重试 (1/3)
🔄 重试发送: 读经群1 (第1次)
✅ 读经群1 重试成功
```

## 🛡️ 故障排查

### 问题1：服务启动失败

**可能原因：**
- 配置文件格式错误
- 缺少必要的依赖

**解决方法：**
1. 检查 `config/groups.json` 和 `config/scheduling.json` 是否符合JSON格式
2. 运行 `npm install` 确保依赖完整

### 问题2：消息发送失败

**可能原因：**
- WhatsApp未连接
- 群组ID错误
- 网络问题

**解决方法：**
1. 确认WhatsApp服务已成功连接
2. 验证群组ID格式是否正确（应以 `@g.us` 结尾）
3. 检查网络连接
4. 查看系统日志获取详细错误信息

### 问题3：获取内容失败

**可能原因：**
- 网络无法访问GitHub Gist
- URL配置错误

**解决方法：**
1. 系统会自动使用缓存内容
2. 检查 `backend/data/cache/` 目录是否有缓存文件
3. 验证 `config/scheduling.json` 中的URL是否正确

## 📂 文件结构

```
awcaio/
├── config/
│   ├── groups.json              # 群组配置
│   └── scheduling.json          # 调度配置
├── backend/
│   ├── services/
│   │   ├── ContentFetcher.js    # 内容获取器
│   │   └── MessageScheduler.js  # 消息调度服务
│   └── data/
│       └── cache/               # 内容缓存目录
├── test-daily-message.js        # 测试脚本
└── server.js                    # 主服务（已集成）
```

## ✅ 验收检查清单

在正式使用前，请确认：

- [ ] 已配置正确的群组ID
- [ ] 已测试发送功能（运行test-daily-message.js）
- [ ] 服务启动时看到初始化成功日志
- [ ] 测试群组已收到消息
- [ ] 缓存目录已创建
- [ ] 定时任务时间符合预期

## 📞 技术支持

遇到问题时：
1. 查看服务器日志输出
2. 检查配置文件是否正确
3. 运行测试脚本验证功能
4. 查看缓存目录是否正常工作

---

**文档版本**: v1.0
**最后更新**: 2024-12-18
**适用系统**: AWCA 读经管理系统
