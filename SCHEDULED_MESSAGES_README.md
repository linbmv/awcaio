# 定时消息与读经报告功能说明

本文说明当前定时消息、共享广播群组和读经报告自动识别的配置方式。

---

## 1. 定时消息配置

配置文件：

```text
data/scheduled-messages.json
```

建议结构：

```json
{
  "broadcastGroups": {
    "daily": ["${WHATSAPP_GROUP_1}", "${WHATSAPP_GROUP_2}"]
  },
  "messages": [
    {
      "id": "weekly-meeting",
      "enabled": true,
      "name": "每周查经聚会通知",
      "weekday": 1,
      "time": "10:00",
      "timezone": "Asia/Shanghai",
      "broadcastGroup": "daily",
      "template": "亲爱的弟兄姐妹们，\\n\\n{DATE}周{WEEKDAY}晚上...",
      "variables": {
        "startDate": "2025-01-13",
        "startChapter": 24,
        "meetingDay": "五"
      }
    }
  ],
  "templates": []
}
```

字段说明：

| 字段 | 说明 |
|---|---|
| `id` | 唯一 ID |
| `enabled` | 是否启用 |
| `name` | 展示名称 |
| `weekday` | 星期几，`0` 为周日，`1` 为周一；`*` 表示每天 |
| `time` | 发送时间，格式 `HH:MM` |
| `timezone` | 时区，默认 `Asia/Shanghai` |
| `recipients` | 直接配置收件群组/联系人 JID |
| `broadcastGroup` | 引用 `broadcastGroups` 中的共享群组 |
| `template` | 消息模板 |
| `variables` | 模板变量 |

建议优先使用 `broadcastGroup`，避免同一批群组在多个消息中重复维护。

---

## 2. 模板变量

常用变量：

- `{DATE}`：日期，例如 `11月14日`
- `{WEEKDAY}`：中文星期
- `{YEAR}`：当前年份
- `{CHAPTER}`：按 `startDate` / `startChapter` 递增的章节
- `{READING}`：每日读经计划内容
- `{SAINT}`：圣徒日历/属灵书籍内容

如果模板依赖每日内容，请先确认每日读经计划和圣徒日历当前正常。

---

## 3. API 使用方式

先登录获取 JWT：

```http
POST /api/auth/login
Content-Type: application/json

{ "password": "your-password" }
```

后续请求使用：

```http
Authorization: Bearer <accessToken>
```

权限：

- 读取配置：需要助理或管理员权限。
- 创建、更新、删除、触发任务：需要管理员权限。

### 获取配置

```http
GET /api/scheduled-messages
Authorization: Bearer <accessToken>
```

### 创建消息

```http
POST /api/scheduled-messages
Authorization: Bearer <accessToken>
Content-Type: application/json

{
  "enabled": true,
  "name": "测试消息",
  "weekday": 1,
  "time": "10:00",
  "recipients": ["${WHATSAPP_GROUP_1}"],
  "template": "测试内容"
}
```

### 更新消息

```http
PUT /api/scheduled-messages?id=MESSAGE_ID
Authorization: Bearer <accessToken>
Content-Type: application/json

{ "enabled": false }
```

### 触发消息

推荐使用：

```http
POST /api/scheduled-messages?action=trigger&id=MESSAGE_ID
Authorization: Bearer <accessToken>
```

历史兼容接口 `/api/trigger-message?id=MESSAGE_ID` 仍存在，但它使用
`ADMIN_SECRET` / `APP_PASSWORD` Bearer 校验。新调用优先使用上面的
`/api/scheduled-messages?action=trigger`。

---

## 4. 读经报告自动识别

配置文件：

```text
data/reading-report-config.json
```

示例：

```json
{
  "enabled": true,
  "monitoredGroups": ["${WHATSAPP_GROUP_1}", "${WHATSAPP_GROUP_2}"],
  "keywords": ["读经完成", "日读经完成"]
}
```

支持格式示例：

- `读经完成`
- `2日读经完成`
- `王五读经完成`
- `王五3日读经完成`
- `2025-11-12 读经完成`

处理原则：

1. 只监听配置的群组。
2. 按 JID 或用户名匹配系统用户。
3. 同一条消息使用幂等机制避免重复处理。
4. 陌生或未激活用户进入待确认流程，不直接绕过管理员确认。

---

## 5. 故障排查

### 定时消息未发送

1. 检查任务是否 `enabled: true`。
2. 检查 `time`、`weekday`、`timezone`。
3. 检查 `recipients` 或 `broadcastGroup`。
4. 检查 `${WHATSAPP_GROUP_1}` 等环境变量。
5. 检查 WhatsApp 连接状态和后端日志。

### 每日读经计划 / 圣徒日历未出现在模板中

1. 确认前端页面能正常显示每日内容。
2. 检查每日内容预热任务日志。
3. 检查 `DEVOTIONAL_BOOK` 是否符合 `.env.example` 中的可选值。

### 自动打卡未识别

1. 检查 `reading-report-config.json` 是否启用。
2. 检查群组是否在 `monitoredGroups` 中。
3. 检查关键词和消息格式。
4. 检查联系人/用户是否已正确关联。

---

## 6. 修改安全要求

定时消息、每日读经计划、圣徒日历和每日统计均属于生产关键路径。

修改前必须确认：

- 不改变正常发送时间；
- 不改变正常收件人；
- 不改变正常模板内容；
- 不引入自动重试导致重复发送；
- 修改后能回归验证当前三项核心功能正常。
