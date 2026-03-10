## 项目上下文摘要（共享广播群组管理）
生成时间：2026-03-10 15:05:00 +0800

### 1. 相似实现分析
- **实现1**: api/scheduled-messages-routes.js:11-203
  - 模式：通过 `loadConfig()` / `saveConfig()` 直接读写 `data/scheduled-messages.json`，路由层完成轻量校验并在保存后触发 `global.messageScheduler.reload()`。
  - 可复用：`loadConfig()`、`saveConfig()`、触发调度器 reload 的流程。
  - 需注意：当前只支持 `messages` / `templates`，尚无共享群组字段；创建消息时强制要求 `recipients` 为数组。

- **实现2**: backend/scheduler.js:32-354
  - 模式：`loadConfig()` 时统一替换环境变量占位符，并对每条消息执行 `normalizeRecipients(...)`；`createJob()` / `triggerJob()` / `executeJob()` 全部依赖消息自身的 `recipients`。
  - 可复用：`replaceEnvVars(...)`、`normalizeRecipients(...)`、统一发送出口 `sendText(...)`。
  - 需注意：如果继续只依赖消息内嵌 `recipients`，生产环境很容易出现多条任务配置漂移。

- **实现3**: backend/routes/whatsapp-ops.js:8-52
  - 模式：管理路由使用 `requireAdminAuth`，局部更新后直接返回 JSON 结果，不引入额外服务层。
  - 可复用：管理员路由结构、最小化响应格式。
  - 需注意：保持现有 Express Router 风格，避免为单一需求新增复杂抽象。

### 2. 项目约定
- **命名约定**: 路由辅助函数使用 `load*` / `save*` / `normalize*` / `resolve*`，调度器辅助函数使用实例方法。
- **文件组织**: 调度配置集中在 `data/scheduled-messages.json`，接口集中在 `api/scheduled-messages-routes.js`，调度执行集中在 `backend/scheduler.js`。
- **导入顺序**: 先第三方，再本地模块；保持 ESM 风格。
- **代码风格**: 2 空格缩进，简体中文日志/报错，最小化改动，尽量复用现有 JSON 配置模型。

### 3. 可复用组件清单
- `api/scheduled-messages-routes.js`: 配置读写、消息 CRUD、触发 reload。
- `backend/scheduler.js`: 环境变量占位符替换、接收者归一化、消息执行。
- `backend/data-store.js`: 路由底层 JSON 持久化能力（经 `readJSON` / `writeJSON` 暴露）。
- `tests/backend/scheduler/message-scheduler.test.js`: 调度器 ESM mock 测试基线。

### 4. 测试策略
- **测试框架**: Jest（ESM）
- **测试模式**: 以单元测试为主，mock `schedulerRegistry` / `sendText` / `readJSON` / `writeJSON` / auth middleware。
- **参考文件**: tests/backend/scheduler/message-scheduler.test.js、tests/backend/whatsapp/tasks.test.js、tests/backend/whatsapp/messaging.test.js
- **覆盖要求**: 正常解析共享群组、回退到消息自身 recipients、路由更新共享群组后触发 reload、增删群组校验

### 5. 依赖和集成点
- **外部依赖**: Express、Jest
- **内部依赖**: `global.messageScheduler`、`readJSON/writeJSON`、`sendText(...)`
- **集成方式**: 路由更新 JSON 配置 → 调度器 reload → 调度器解析共享群组并执行发送
- **配置来源**: `data/scheduled-messages.json`

### 6. 技术选型理由
- **为什么用这个方案**: 直接在现有配置文件中增加共享群组配置（如 `broadcastGroups.daily`），并让每日任务通过引用共享群组 key 解析接收者，可以最小改动解决配置漂移。
- **优势**: 不需要新增数据库或新文件；每日读经/圣徒日历共享同一群组源；管理员可以通过单一路由增删群组。
- **劣势和风险**: 需要兼容旧配置；路由和调度器都要补充兼容逻辑；必须保证未配置共享组时错误可见。

### 7. 关键风险点
- **并发问题**: 多管理员同时更新配置仍走单文件写入，需保持最小写入面。
- **边界条件**: 共享群组为空、重复群组、仍包含未解析占位符、消息未指定共享组 key。
- **性能瓶颈**: JSON 配置文件很小，读取/重载成本可接受。
- **安全考虑**: 仅沿用现有管理员鉴权，不扩展额外权限模型。
