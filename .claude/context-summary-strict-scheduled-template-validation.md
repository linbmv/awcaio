## 项目上下文摘要（定时消息严格变量校验）
生成时间：2026-03-11 00:25:23 +0800

### 1. 相似实现分析
- **实现1**: backend/scheduler.js:199-274
  - 模式：调度发送前统一替换模板变量，并在每日内容场景下从本地数据源取数。
  - 可复用：`replaceTemplateVariables(...)`、`executeJob(...)`、`sendAlert(...)`。
  - 需注意：当前 `{READING}` / `{SAINT}` 缺失时会被替换为空字符串，缺少严格拒发校验。

- **实现2**: backend/services/whatsapp/messaging.js:4-10,30-48
  - 模式：发送前对文本做预处理，然后统一走 WhatsApp 发送服务。
  - 可复用：`replaceYearPlaceholders(...)` 的预处理思路，可参考为模板发送增加显式校验步骤。
  - 需注意：该文件处理的是广播文本发送，不负责调度模板变量缺失校验。

- **实现3**: frontend/src/composables/use-message-sender.js:86-90 与 frontend/src/components/MessageSenderPanel.vue:785
  - 模式：前端保存前只做占位符格式规范化（小写转大写），不做真实性校验。
  - 可复用：前端已确保 `{reading}` → `{READING}`，后端无需处理大小写混乱。
  - 需注意：正确性验收必须落在后端发送链路，不能依赖前端表单。

### 2. 项目约定
- **命名约定**: 继续使用 `replace*` / `validate*` / `assert*` / `resolve*` 风格。
- **文件组织**: 变量校验落在 `backend/scheduler.js`，回归测试落在 `tests/backend/scheduler/message-scheduler.test.js`。
- **导入顺序**: 保持 ESM 现有结构，不新增无必要文件。
- **代码风格**: 2 空格缩进、简体中文错误信息、最小化改动。

### 3. 可复用组件清单
- `backend/scheduler.js`：定时模板替换、统一发送出口、失败告警。
- `backend/local-db.js`：`getBibleReadingPlan(...)`、`getSaintCalendar(...)` 的数据来源与日期校验。
- `tests/backend/scheduler/message-scheduler.test.js`：ESM mock 与调度器测试基线。
- `backend/services/whatsapp/messaging.js`：发送前文本预处理的既有模式参考。

### 4. 测试策略
- **测试框架**: Jest
- **测试模式**: 调度器单测，mock `sendText`、`sendAlert`、`dbModule`。
- **参考文件**: tests/backend/scheduler/message-scheduler.test.js
- **覆盖要求**:
  - `{READING}` 缺失时拒绝发送并告警
  - `{SAINT}` 缺失时拒绝发送并告警
  - 包含占位符但 `includeDailyPlan` 未开启时拒绝执行
  - 正常有值时仍可成功发送

### 5. 依赖和集成点
- **外部依赖**: Jest ESM mock
- **内部依赖**: `sendAlert(...)`、`dbModule.getBibleReadingPlan(...)`、`dbModule.getSaintCalendar(...)`
- **集成方式**: `triggerJob/cron` → `executeJob(...)` → `replaceTemplateVariables(...)` → 严格变量校验 → `sendText(...)`
- **配置来源**: `data/scheduled-messages.json` 中每日任务的 `template` 与 `variables.includeDailyPlan`

### 6. 技术选型理由
- **为什么用这个方案**: 严格校验必须发生在“最终发送前”，因为只有后端此时同时掌握模板、变量配置和当天真实数据。
- **优势**: 无论管理员如何改模板，只要缺失关键数据就直接拒发并告警，不再静默发送半残内容。
- **劣势和风险**: 对错误模板会从“静默部分发送”改为“明确失败”，但这正是本轮目标。

### 7. 关键风险点
- **并发问题**: 无新增共享状态，仅在单次发送内校验，无额外并发风险。
- **边界条件**: 模板同时包含文字和 `{READING}` / `{SAINT}`；`includeDailyPlan` 被误删；`dbModule` 未初始化。
- **性能瓶颈**: 仅增加轻量字符串匹配与条件判断，可忽略。
- **安全考虑**: 不引入新输入面，仅强化后端拒发逻辑。
