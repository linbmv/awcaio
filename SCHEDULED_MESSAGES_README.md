# 定期消息和读经报告功能使用说明

## 功能概述

本系统新增了两个主要功能：

1. **定期消息发送**：支持自定义定时发送消息到 WhatsApp 群组
2. **读经报告自动识别**：自动识别群组中的读经报告并更新用户状态

## 一、定期消息发送

### 1.1 配置文件

配置文件位于：`data/scheduled-messages.json`

```json
{
  "messages": [
    {
      "id": "weekly-meeting",
      "enabled": false,
      "name": "每周查经聚会通知",
      "weekday": 1,
      "time": "10:00",
      "timezone": "Asia/Shanghai",
      "recipients": [
        "${WHATSAPP_GROUP_1}",
        "${WHATSAPP_GROUP_2}"
      ],
      "template": "亲爱的弟兄姐妹们，\n\n{DATE}周{WEEKDAY}晚上...",
      "variables": {
        "startDate": "2025-01-13",
        "startChapter": 24,
        "meetingDay": "五"
      }
    }
  ],
  "templates": [...]
}
```

### 1.2 配置说明

**消息配置字段：**
- `id`: 唯一标识符
- `enabled`: 是否启用（true/false）
- `name`: 消息名称
- `weekday`: 星期几（0=周日, 1=周一, ..., 6=周六）
- `time`: 发送时间（HH:MM 格式）
- `timezone`: 时区（默认 Asia/Shanghai）
- `recipients`: 接收群组列表（支持环境变量 `${WHATSAPP_GROUP_1}`）
- `template`: 消息模板
- `variables`: 模板变量

**支持的模板变量：**
- `{DATE}`: 自动计算的日期（如：11月14日）
- `{WEEKDAY}`: 星期几（中文）
- `{CHAPTER}`: 自动递增的章节号
- `{YEAR}`: 当前年份
- `{READING}`: 读经计划内容（需设置 `includeDailyPlan: true`）
- `{SAINT}`: 圣徒日历内容（需设置 `includeDailyPlan: true`）

### 1.3 API 接口

所有 API 需要身份验证，在请求头中添加：
```
Authorization: Bearer YOUR_ADMIN_SECRET
```

**获取所有消息配置：**
```bash
GET /api/scheduled-messages
```

**创建新消息：**
```bash
POST /api/scheduled-messages
Content-Type: application/json

{
  "enabled": true,
  "name": "测试消息",
  "weekday": 1,
  "time": "10:00",
  "recipients": ["群组ID"],
  "template": "测试内容",
  "variables": {}
}
```

**更新消息：**
```bash
PUT /api/scheduled-messages?id=MESSAGE_ID
Content-Type: application/json

{
  "enabled": false
}
```

**删除消息：**
```bash
DELETE /api/scheduled-messages?id=MESSAGE_ID
```

**手动触发消息：**
```bash
POST /api/trigger-message?id=MESSAGE_ID
```

### 1.4 使用示例

**示例1：每周一上午10点发送查经通知**

```json
{
  "id": "weekly-study",
  "enabled": true,
  "name": "每周查经通知",
  "weekday": 1,
  "time": "10:00",
  "recipients": ["${WHATSAPP_GROUP_1}"],
  "template": "亲爱的弟兄姐妹们，\n\n{DATE}周{WEEKDAY}晚上，我们将在泛亚会所分组交通分享，《出埃及记》第{CHAPTER}章，请大家及早准备预读，默想神的话。",
  "variables": {
    "startDate": "2025-01-13",
    "startChapter": 24,
    "meetingDay": "五"
  }
}
```

**日期和章节自动计算逻辑：**
- 系统会根据 `startDate` 计算当前是第几周
- 章节号 = `startChapter` + 周数
- 日期会自动计算下一次聚会的日期

## 二、读经报告自动识别

### 2.1 配置文件

配置文件位于：`data/reading-report-config.json`

```json
{
  "enabled": true,
  "monitoredGroups": [
    "${WHATSAPP_GROUP_1}",
    "${WHATSAPP_GROUP_2}"
  ],
  "keywords": [
    "读经完成",
    "日读经完成"
  ]
}
```

### 2.2 支持的报告格式

系统会自动识别以下格式的读经报告：

1. **自己报告当天**：`读经完成`
2. **自己报告多天**：`2日读经完成` 或 `二日读经完成`
3. **代他人报告**：`李四读经完成`
4. **代他人报告多天**：`王五3日读经完成`
5. **指定日期**：`11-12 读经完成` 或 `2025-11-12 读经完成`

### 2.3 工作原理

1. 系统监听配置的群组消息
2. 检测到包含关键词的消息时，解析消息内容
3. 提取用户名、天数、日期等信息
4. 根据 JID 或用户名匹配数据库中的用户
5. 更新用户的读经状态
6. 使用幂等性机制避免重复处理

### 2.4 API 接口

**获取配置：**
```bash
GET /api/reading-report-config
Authorization: Bearer YOUR_ADMIN_SECRET
```

**更新配置：**
```bash
PUT /api/reading-report-config
Authorization: Bearer YOUR_ADMIN_SECRET
Content-Type: application/json

{
  "enabled": true,
  "monitoredGroups": ["群组ID1", "群组ID2"],
  "keywords": ["读经完成", "打卡"]
}
```

### 2.5 注意事项

1. **用户关联**：确保用户在系统中已关联 WhatsApp 联系人
2. **群组配置**：只有配置的群组才会被监听
3. **关键词匹配**：关键词不区分大小写
4. **幂等性**：同一条消息不会被重复处理
5. **代报功能**：根据用户名匹配，需要用户名在系统中唯一

## 三、环境变量

在 `.env` 文件中配置：

```env
# 管理员密钥（用于 API 身份验证）
ADMIN_SECRET=your_secret_key
# 或使用现有的
APP_PASSWORD=your_password

# WhatsApp 群组 ID
WHATSAPP_GROUP_1=120363xxxxx@g.us
WHATSAPP_GROUP_2=120363xxxxx@g.us
WHATSAPP_GROUP_3=120363xxxxx@g.us
```

## 四、故障排查

### 4.1 定期消息未发送

1. 检查消息配置中 `enabled` 是否为 `true`
2. 检查 `recipients` 是否正确配置
3. 检查 WhatsApp 是否已连接
4. 查看服务器日志中的错误信息

### 4.2 读经报告未识别

1. 检查配置中 `enabled` 是否为 `true`
2. 检查群组是否在 `monitoredGroups` 列表中
3. 检查消息格式是否符合支持的格式
4. 检查用户是否已关联 WhatsApp 联系人
5. 查看服务器日志中的处理信息

### 4.3 API 返回 401 错误

检查请求头中的 `Authorization` 是否正确：
```
Authorization: Bearer YOUR_ADMIN_SECRET
```

## 五、最佳实践

1. **测试先行**：先在测试群组中测试，确认无误后再应用到正式群组
2. **备份配置**：修改配置前先备份原配置文件
3. **监控日志**：定期查看服务器日志，及时发现问题
4. **合理设置时间**：避免在 WhatsApp 连接窗口外发送消息
5. **用户关联**：确保所有需要自动识别的用户都已关联 WhatsApp

## 六、技术细节

### 6.1 调度器

- 使用 `node-cron` 实现定时任务
- 支持单例模式，避免重复初始化
- 支持动态重新加载配置
- 支持环境变量占位符

### 6.2 读经报告解析器

- 正则表达式预编译和缓存
- 幂等性机制（基于 JID + 日期 + 用户名）
- 支持多种日期格式
- 支持中文数字转换

### 6.3 安全性

- 所有管理 API 需要 Bearer token 验证
- 使用环境变量存储敏感信息
- 配置文件不包含明文密钥

## 七、更新日志

### v1.0.0 (2025-01-XX)

- ✅ 实现定期消息发送功能
- ✅ 实现读经报告自动识别功能
- ✅ 添加 API 身份验证
- ✅ 支持环境变量占位符
- ✅ 添加幂等性机制
- ✅ 支持消息模板管理
