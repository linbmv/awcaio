## 编码前检查 - daily-exception-ledger
时间：2026-03-30 00:00:00 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-daily-exception-ledger.md`
- 本轮任务目标：在“报告汇总”内新增“每日异常台账（默认异常模式 + 可切换全量审核）”，支持批量 pass 自动成功项、逐条处理异常项，并支持导出今日台账 JSON 给分析。
- 当前可复用组件：
  - `api/whatsapp-api.js` 的 `/auto-checkin/overview`：已有多群聚合 + pendingQueue 结构。
  - `backend/checkin-detector.js`：已有归一/解析/事件提取与 no_keyword 候选收集。
  - `backend/domain/checkin/event-service.js`：已有入库幂等、locked 跳过状态更新等关键语义。
  - `frontend/src/components/ReportSummaryPanel.vue`：现有运营台工作台布局（Header/OverviewGrid/PendingQueue/Drawer）与动作回调。
  - `frontend/src/composables/use-report-operations.js`：现有 overview/关联/补录/归一/关键词/忽略等 API 封装。
  - `frontend/src/stores/report-ops-store.js`：现有 pinnedGroupIds/queueItems 分桶状态。
- 将遵循命名约定：JS camelCase；Vue 组件 PascalCase；接口 kebab-case。
- 将遵循代码风格：ESM；Pinia store 分桶；前端 fetch + getAuthHeaders；简体中文提示。
- 确认不重复造轮子，证明：复用既有 overview 聚合与 checkin-detector 解析能力，不新增独立解析器。

## 编码后阶段记录 - daily-exception-ledger（后端接口收口中）
时间：2026-03-30 00:30:00 +0800

### 当前已完成
- `api/whatsapp-api.js:/auto-checkin/overview` 已补充 `mode=exceptions|all`、`businessDate`、`maxItems` 参数。
- overview 返回体已新增 `ledger` 与 `businessDate`，异常模式继续返回 `pendingQueue`。
- 台账条目已覆盖：
  - `no_keyword`
  - `unlinked_sender`
  - `missing_checkin`
  - `needs_review_locked`
  - `state_mismatch`
  - `candidate_pending`
  - `auto_success`
- 已修正 `unlinked_sender` 的遮蔽条件：仅当同 sender/date 下存在已关联且未锁定记录时才视为已处理。
- 已新增 `/auto-checkin/overview/pass` 批量通过接口，当前通过 `auto-checkin-config` 的 `passedLedgerIds` 进行业务日级别隐藏。

### 当前判断
- “看似标准但未生效”的第一类根因已被后端显式建模为 `needs_review_locked`：记录已入库但因锁定未更新用户状态。
- 第二类根因以 `state_mismatch` 建模：消息已识别且存在未锁定记录，但用户当日状态仍疑似未按覆盖天数回退。

### 待继续
- 为 overview / overview pass 增加集成测试覆盖。
- 前端补最小可用消费：模式切换、导出 JSON、批量 pass、通过并解锁。

### 验证阻塞说明
- 直接通过 `npm run test` / `npm run test:backend` 会被环境缺少 `cross-env` 阻塞。
- 改用 `node --experimental-vm-modules ./node_modules/jest/bin/jest.js ...` 后，仓内现有 Jest ESM mock 基线仍存在既有问题：
  - `tests/backend/api/checkin-routes.int.test.js` 在导入 `api/whatsapp-api.js` 时，报 `connection-enhanced.js` 的 `getQRCode` 导出装配异常；该失败在本轮台账逻辑之外。
  - 另有若干既有失败（statistics-preview / group-members / recompute / messaging）与本轮接口改动无直接关系。
- 当前可确认项：`api/whatsapp-api.js` 语法检查已通过；台账接口逻辑可继续推进，后续需要单独修复 Jest ESM mock 基线后再做完整自动验证。

### 本轮额外完成
- `tests/backend/api/checkin-routes.int.test.js` 已补充 overview / overview-pass 的测试草案，用于后续在修复 Jest mock 基线后启用。
- 前端新增 `frontend/src/components/report/ReportLedgerMiniPanel.vue` 成品组件，并已接入 `ReportSummaryPanel.vue`。
- 本地前端依赖已安装完成（`npm -C frontend install`），前端生产构建已通过：`npm -C frontend run build`。
- 定向后端测试再次确认仍被既有 Jest ESM mock 基线阻塞：`connection-enhanced.js` 的 `getQRCode` 导出装配异常，非本轮台账逻辑直接导致。

### 当前可复用本地验证步骤
1. 安装前端依赖：`npm -C "C:/Users/LinHome/Documents/Github/awcaio-wt-feature-multi-group-ops-foundation/frontend" install`
2. 前端构建验证：`npm -C "C:/Users/LinHome/Documents/Github/awcaio-wt-feature-multi-group-ops-foundation/frontend" run build`
3. 后端语法检查：`node -c "C:/Users/LinHome/Documents/Github/awcaio-wt-feature-multi-group-ops-foundation/api/whatsapp-api.js"`
4. 若要继续收口定向测试：
   `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.config.js --runInBand tests/backend/api/checkin-routes.int.test.js`
   目前会命中仓内既有 mock 基线问题，需要单独修复测试装配后再作为验收依据。

### 当前交付判断
- 前端台账组件已可参与构建，适合继续进入 Docker 构建与部署验证。
- 后端台账接口已收口，可支撑“异常模式默认 + 全量审核可切换 + 导出 JSON + 自动成功批量 pass”的工作流。
- 剩余风险集中在后端 Jest 定向测试基线，不影响当前前端构建与后端语法层可部署性判断。

## 编码前检查 - manual-refresh-whatsapp-update
时间：2026-03-11 12:00:00 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-manual-refresh-whatsapp-update.md`
- 本轮任务目标：让 report 工作台的“刷新数据”按钮在未连接 WhatsApp 时自动连接，并完成“拉消息 → 自动识别 → 刷新统计”的手动补跑闭环，同时在失败时给出明确错误信息。
- 当前可复用组件：
  - `backend/auto-checkin-service.js`：已有 `processGroupIncrementalMessages(groupId, options)` 闭环实现。
  - `backend/services/whatsapp/connection-enhanced.js`：已有 `ensureConnected(...)` / `releaseConnection(...)` 连接租约机制。
  - `api/whatsapp-api.js`：现有自动打卡管理路由、认证与响应风格。
  - `frontend/src/composables/use-report-operations.js`：现有 `refreshGroup(groupId)`、`loadGroupDetail(groupId)`、`loadOverview(...)` 前端刷新链路。
- 将遵循命名约定：继续使用 `refresh*` / `load*` / `manual*` 风格，不新增无必要抽象层。
- 将遵循代码风格：ESM、Vue 组合式 API、2 空格缩进、简体中文提示、最小化改动。
- 确认不重复造轮子，证明：已检查 `frontend/src/composables/use-report-operations.js`、`frontend/src/components/report/ReportGroupOverviewCard.vue`、`frontend/src/components/report/ReportGroupDetailDrawer.vue`、`api/whatsapp-api.js`、`backend/auto-checkin-service.js`、`backend/services/whatsapp/connection-enhanced.js`、`tests/backend/api/checkin-routes.int.test.js`，现有增量抓取、检测、连接租约与前端刷新链路已足够，本轮只收口为单次手动闭环。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Bash/Grep/Glob` 完成等效检索与留痕。

## 编码后声明 - manual-refresh-whatsapp-update
时间：2026-03-11 17:45:00 +0800

### 1. 复用了以下既有组件
- `backend/auto-checkin-service.js`：直接复用 `processGroupIncrementalMessages(groupId, options)`，没有在路由层重复拼装“拉消息 + 识别”流程。
- `backend/services/whatsapp/connection-enhanced.js`：继续复用连接状态与租约管理，只在新接口失败映射中读取 `getConnectionStatus()`。
- `frontend/src/composables/use-report-operations.js`：沿用现有 `refreshGroup(groupId)` 入口，改为单次调用后端闭环接口并在成功后回刷 detail/overview。
- `frontend/src/stores/report-ops-store.js`：继续使用 `setLoading` / `setError` / `clearError` 管理按群组的刷新状态与错误提示。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `refreshGroup`、`handleRefreshGroup`、`refresh-group` 这组既有命名，没有新增无必要抽象。
- 代码风格：保持 ESM、Vue 组合式 API、2 空格缩进、简体中文提示与最小化改动。
- 文件组织：后端改动集中在 `api/whatsapp-api.js`，前端改动集中在 composable / 页面容器 / 对应测试，未扩散到无关模块。

### 3. 对比了以下相似实现
- `api/whatsapp-api.js` 原 `/auto-checkin/fetch-messages`：旧接口要求 WhatsApp 先连接成功；本次新增 `/auto-checkin/refresh-group`，改为直接复用自动打卡服务闭环，并在未就绪时返回明确连接态错误。
- `frontend/src/composables/use-report-operations.js` 原实现：旧逻辑串联旧接口且错误信息不稳定；本次改为单请求闭环并统一回写 store 错误。
- `backend/routes/content.js` 的 `/audit-checkins`：当前已强制要求 `groupId`；因此同步修正了集成测试入参，保持与现有后端契约一致。

### 4. 未重复造轮子的证明
- 已检查 `backend/auto-checkin-service.js`、`backend/services/whatsapp/connection-enhanced.js`、`api/whatsapp-api.js`、`frontend/src/composables/use-report-operations.js`、`frontend/src/stores/report-ops-store.js`、`tests/backend/api/checkin-routes.int.test.js`。
- 确认仓内已具备增量抓取、自动识别、连接状态管理、前端分组刷新与测试基线；本次仅做统一收口与错误透传。

### 5. 本地验证结果
- 后端：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/checkin-routes.int.test.js` ✅ 通过（6/6）
- 前端：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run test -- use-report-operations.test.js` ✅ 通过（1/1）
- 构建：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run build` ✅ 通过

## 编码前检查 - legacy-update-button-refresh
时间：2026-03-11 23:08:00 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-legacy-update-button-refresh.md`
- 本轮任务目标：把旧首页 `App.vue` 的“更新”按钮从 `/api/audit-checkins` 旧链路切换到 `/api/whatsapp/auto-checkin/refresh-group` 闭环，避免线上继续因缺少 `groupId` 报 400。
- 当前可复用组件：
  - `frontend/src/App.vue`：现有旧首页按钮、全局统计文本与 `updateLoading` 状态。
  - `frontend/src/services/api.js`：现有 Axios API 封装，适合作为旧首页与新工作台的共同接口层。
  - `api/whatsapp-api.js`：已有 `/api/whatsapp/auto-checkin/refresh-group` 闭环接口。
  - `backend/auto-checkin-service.js`：已有 `processGroupIncrementalMessages(groupId, options)` 自动连接、拉消息、识别闭环。
- 将遵循命名约定：继续使用 `resolve*` / `refresh*` / `run*` 风格，不新增多余抽象层。
- 将遵循代码风格：Vue 组合式 API、ESM、2 空格缩进、简体中文提示、最小化改动。
- 确认不重复造轮子，证明：已检查 `frontend/src/App.vue`、`frontend/src/services/api.js`、`frontend/src/components/ReportSummaryPanel.vue`、`frontend/src/composables/use-report-operations.js`、`api/whatsapp-api.js`、`backend/routes/content.js`，确认旧首页只需复用现有闭环接口并补默认 `groupId` 推导。

## 编码后声明 - legacy-update-button-refresh
时间：2026-03-11 23:10:00 +0800

### 1. 复用了以下既有组件
- `api/whatsapp-api.js`：旧首页“更新”改为直接调用已存在的 `/api/whatsapp/auto-checkin/refresh-group`，不再重复拼装审核修复流程。
- `backend/auto-checkin-service.js`：继续复用 `processGroupIncrementalMessages(groupId, options)` 的自动连接、增量拉消息、自动识别闭环。
- `frontend/src/services/api.js`：新增 `getAutoCheckinConfig` / `refreshAutoCheckinGroup` 与 `resolvePreferredGroupId`，统一供旧首页和其它前端入口复用。
- `frontend/src/App.vue`：保留旧首页按钮与统计展示，仅替换其后端调用链。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `resolveUpdateGroupId`、`refreshAutoCheckinGroup`、`resolvePreferredGroupId` 这类现有语义直白的命名。
- 代码风格：保持 Vue 组合式 API、ESM、2 空格缩进与简体中文提示。
- 文件组织：旧首页逻辑改动集中在 `frontend/src/App.vue`，接口适配集中在 `frontend/src/services/api.js`，未改动无关模块。

### 3. 对比了以下相似实现
- `frontend/src/App.vue` 原 `runUpdateWorkflow()`：旧逻辑调用 `/api/audit-checkins` 且未传 `groupId`，与当前后端契约不兼容；本次切换为读取自动打卡配置后走 `refresh-group` 闭环。
- `frontend/src/composables/use-report-operations.js` 的 `refreshGroup(groupId)`：新运营台已使用正确闭环，本次让旧首页与其保持一致。
- `backend/routes/content.js` 的 `/audit-checkins`：当前明确要求 `groupId`，因此旧首页不再走该接口作为“更新”主流程。

### 4. 未重复造轮子的证明
- 已检查 `frontend/src/App.vue`、`frontend/src/services/api.js`、`frontend/src/composables/use-report-operations.js`、`api/whatsapp-api.js`、`backend/auto-checkin-service.js`。
- 确认仓内已具备默认群组配置、闭环刷新接口、统计文本刷新与测试基线，本次仅把旧入口切换到统一闭环。

### 5. 本地验证结果
- 定向后端：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/checkin-routes.int.test.js` ✅ 通过（6/6）
- 定向前端：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run test -- use-report-operations.test.js` ✅ 通过（1/1）
- 完整回归：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test` ✅ 通过（后端 15 套件 / 96 测试；前端 3 文件 / 12 测试）
- 构建：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run build` ✅ 通过

- 已查阅上下文摘要文件：`.claude/context-summary-shared-broadcast-groups.md`
- 本轮任务目标：在当前前端管理页补上 `daily` 共享广播群组成员增删入口，并让管理员可继续在同页编辑“每日读经计划 / 圣徒日历”的消息内容。
- 当前可复用组件：
  - `frontend/src/composables/use-message-sender.js`：已加载 `broadcastGroups`、`scheduledMessages` 与定时任务保存流程。
  - `frontend/src/components/MessageSenderPanel.vue`：现有任务列表、共享群组提示、标签式接收者展示与删除按钮样式。
  - `api/scheduled-messages-routes.js`：现有 `scope=broadcast-group-members&groupKey=daily&action=add/remove` 管理接口。
  - `frontend/src/composables/use-message-sender.test.js`：现有前端接收者解析测试基线。
- 将遵循命名约定：继续使用 `load*` / `add*` / `remove*` / `get*` 风格，不新增无必要抽象层。
- 将遵循代码风格：Vue 组合式 API、2 空格缩进、简体中文提示、最小化改动。
- 确认不重复造轮子，证明：已检查 `frontend/src/components/MessageSenderPanel.vue`、`frontend/src/components/ScheduledMessagesPanel.vue`、`frontend/src/composables/use-message-sender.js`、`frontend/src/composables/use-message-sender.test.js`、`api/scheduled-messages-routes.js`，现有状态加载、列表标签与后端接口已足够，本轮只补前端管理入口与对应验证。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本轮继续使用 `Read/Edit/Write/Bash/Grep/Glob` 完成等效检索与留痕。

## 编码前检查 - shared-broadcast-groups
时间：2026-03-10 15:06:00 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-shared-broadcast-groups.md`
- 本轮任务目标：在项目层面引入共享广播群组配置，让每日读经计划/圣徒日历不再各自重复维护 `recipients`，并支持管理员方便增删群组。
- 当前可复用组件：
  - `api/scheduled-messages-routes.js`：现有配置读写、消息 CRUD 与 reload 流程
  - `backend/scheduler.js`：现有环境变量占位符替换、接收者归一化与统一发送出口
  - `backend/routes/whatsapp-ops.js`：现有管理员路由组织模式
  - `tests/backend/scheduler/message-scheduler.test.js`：调度器 ESM mock 测试基线
- 将遵循命名约定：继续使用 `load*` / `save*` / `normalize*` / `resolve*` 风格，不新增无必要抽象层。
- 将遵循代码风格：ESM、2 空格缩进、简体中文日志/测试描述、最小化改动。
- 确认不重复造轮子，证明：已检查 `api/scheduled-messages-routes.js`、`backend/scheduler.js`、`data/scheduled-messages.json`、`backend/routes/whatsapp-ops.js`、`tests/backend/scheduler/message-scheduler.test.js`，现有 JSON 配置、调度 reload 与测试模式已足够，本轮只在现有结构上补共享群组收口。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本轮继续使用 `Read/Edit/Write/Bash/Task` 完成等效检索与留痕。

## 编码前检查 - strict-scheduled-template-validation
时间：2026-03-11 00:25:23 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-strict-scheduled-template-validation.md`
- 本轮任务目标：为“每日读经计划 / 圣徒日历”等定时模板补上严格变量校验，遇到 `{READING}` / `{SAINT}` 缺失、配置错误或残留未知占位符时直接拒发并告警。
- 当前可复用组件：
  - `backend/scheduler.js`：现有模板替换、统一发送与告警链路。
  - `backend/local-db.js`：现有每日读经/圣徒日历数据读取与日期匹配逻辑。
  - `tests/backend/scheduler/message-scheduler.test.js`：现有调度器 ESM mock 测试基线。
  - `backend/services/whatsapp/messaging.js`：发送前文本预处理模式参考。
- 将遵循命名约定：继续使用 `replace*` / `assert*` / `validate*` 风格，不新增无必要文件。
- 将遵循代码风格：ESM、2 空格缩进、简体中文错误与日志、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/scheduler.js`、`backend/local-db.js`、`backend/services/whatsapp/messaging.js`、`frontend/src/composables/use-message-sender.js`、`tests/backend/scheduler/message-scheduler.test.js`，现有链路已具备模板替换与告警能力，本轮只补严格校验与回归测试。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本轮继续使用 `Read/Edit/Write/Bash/Grep/Glob` 完成等效检索与留痕。

## 编码前检查 - group-member-roster-backend
时间：2026-03-13 00:16:23 CST

- 已查阅上下文摘要文件：`.claude/context-summary-group-member-roster-backend.md`
- 本轮任务目标：先实现“真实群成员快照持久化 + 同步/读取接口”，随后在同一后端链路上补手工标记读经用户能力。
- 当前可复用组件：
  - `backend/local-db.js`：已有 `users` / `contacts` / `user-jids` 三套本地仓储模式，可直接扩展独立群成员快照文件与用户标记 helper。
  - `backend/data-store.js`：已有 `readJSON()` / `writeJSON()` 原子写入与串行化能力，适合群成员快照。
  - `api/whatsapp-enhanced.js`：已有 `loadGroupChats()` / `getAllGroups()` / `saveContactsAndGroups()`，可复用实时 `participants` 数据源。
  - `api/whatsapp-api.js`：已有 `/groups`、`/link-contact` 管理员路由风格，可沿用同类参数校验与双写编排。
  - `api/_lib/user-mapping.js`：已有 `normalizeJid()` / `normalizePhoneForMapping()`，可复用到群成员与用户幂等查找。
- 将遵循命名约定：继续使用 `get*` / `save*` / `update*` / `find*` / `sync*` / `mark*` 风格，不新增无必要抽象层。
- 将遵循代码风格：ESM、2 空格缩进、简体中文响应/日志、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/local-db.js`、`backend/data-store.js`、`api/whatsapp-enhanced.js`、`api/whatsapp-api.js`、`api/_lib/user-mapping.js`、`tests/backend/db/local-db.test.js`、`tests/backend/api/checkin-routes.int.test.js`，当前仓内尚无群成员快照持久化与对应接口，但已有联系人双写、JID 规范化与本地 JSON 仓储模式可直接复用。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Grep/Bash` 完成等效检索与留痕。

## 编码后声明 - group-member-roster-backend
时间：2026-03-14 00:25:00 +0800

### 1. 复用了以下既有组件
- `backend/local-db.js`：复用现有 `users` / `contacts` 仓储模式，补上 `saveGroupMemberSnapshot`、`getGroupMemberSnapshot`、`createOrPromoteDevotionalUser`、`markUserAsDevotional` 的验证闭环。
- `api/whatsapp-enhanced.js`：继续沿用 `getGroupMembers()` / `syncGroupMembers()` 作为真实群成员来源，没有在路由层重复拼装群成员拉取逻辑。
- `api/_lib/user-mapping.js`：继续复用 `normalizeJid()` / `normalizePhoneForMapping()` 做 JID 与手机号归一化。
- `api/whatsapp-api.js`：沿用 `/link-contact` 的管理员路由编排风格，新增群成员读取、同步与手工标记读经用户接口。
- `tests/backend/api/checkin-routes.int.test.js`、`tests/backend/db/local-db.test.js`：沿用现有 Jest ESM + supertest / DATA_DIR 隔离测试模式补回归。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `get*` / `save*` / `sync*` / `mark*` 风格，新增接口与 helper 都保持直白命名。
- 代码风格：保持 ESM、2 空格缩进、简体中文响应/日志、最小化改动。
- 文件组织：仓储能力放在 `backend/local-db.js`，HTTP 编排放在 `api/whatsapp-api.js`，测试落在既有后端测试文件中，未新增无必要文件。

### 3. 对比了以下相似实现
- `/link-contact`：本次 `mark-devotional` 继续采用“用户写入 + 联系人双写 + 在线时刷新内存映射”的同类顺序。
- `loadGroupChats()` / `getGroupMembers()`：本次成员接口直接复用已有实时/缓存快照读取逻辑，不新造群成员来源。
- `contacts` 与 `user-jids` 轻量 JSON 仓储：群成员快照同样走独立 JSON 持久化与仓储测试，不侵入 `local-data.json` 主数据结构。

### 4. 未重复造轮子的证明
- 已检查 `backend/local-db.js`、`backend/data-store.js`、`api/whatsapp-enhanced.js`、`api/whatsapp-api.js`、`api/_lib/user-mapping.js`、`tests/backend/db/local-db.test.js`、`tests/backend/api/checkin-routes.int.test.js`。
- 确认仓内之前缺少“群成员快照接口 + 手工标记读经用户”闭环，但已有联系人双写、JID 规范化、群成员同步与测试基线可直接复用，本轮未新增重复抽象。

### 5. 本地验证结果
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/local-db.test.js` ✅ 通过（13/13）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/checkin-routes.int.test.js` ✅ 通过（17/17）
- 关键新增覆盖：
  - 群成员快照持久化与按 JID 去重
  - 新建读经用户 / 现有读经用户手工标记
  - `GET /api/whatsapp/groups/:groupId/members`
  - `POST /api/whatsapp/groups/:groupId/sync-members`
  - `POST /api/whatsapp/groups/:groupId/members/:jid/mark-devotional`

## 编码前检查 - self-report-auto-promotion
时间：2026-03-14 00:41:57 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-self-report-auto-promotion.md`
- 本轮任务目标：把“普通用户自报读经完成后自动升级为读经用户”插入统一自动打卡检测链路，并保证批量 / 实时 / 手动检测共用同一能力。
- 当前可复用组件：
  - `backend/checkin-detector.js`：已有 `resolveUser()` / `extractCheckinEvents()` / `detectAndSave()` 三层职责拆分，可在编排层插入自动升级。
  - `backend/local-db.js`：已有 `createOrPromoteDevotionalUser()`、`getGroupMemberSnapshot()`，可作为自动升级与群成员证据来源。
  - `api/_lib/user-mapping.js`：已有 `normalizeJid()`、`buildUserLookupMap()`，可用于 sender JID 归一化与当前批次 map 补写。
  - `backend/auto-checkin-service.js`：已有 `processGroupIncrementalMessages()` 批量编排，可在成功后刷新运行时映射。
  - `api/whatsapp-enhanced.js`：已有 `applyAutoCheckin()` 与 `linkReadingUser()`，可复用实时链路的运行时关联刷新。
- 将遵循命名约定：继续使用 `resolve*` / `build*` / `maybe*` / `createOrPromote*` 风格，不把副作用塞进 `resolveUser()`。
- 将遵循代码风格：ESM、2 空格缩进、简体中文日志/测试描述、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/checkin-detector.js`、`backend/auto-checkin-service.js`、`backend/local-db.js`、`api/whatsapp-enhanced.js`、`api/whatsapp-api.js`、`tests/backend/db/checkin-detector.test.js`、`tests/backend/whatsapp/auto-checkin-service.test.js`，现有仓内已具备统一检测入口、自动升格仓储 helper、JID 观测缓存与运行时映射刷新能力，本轮只做统一编排收口。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Grep/Bash` 完成等效检索与留痕。

## 编码后声明 - self-report-auto-promotion
时间：2026-03-14 00:41:57 +0800

### 1. 复用了以下既有组件
- `backend/checkin-detector.js`：继续沿用 `resolveUser()` / `extractCheckinEvents()` / `detectAndSave()` 三层结构，仅在编排层插入 self-report 自动升级。
- `backend/local-db.js`：直接复用 `createOrPromoteDevotionalUser()`、`getGroupMemberSnapshot()`，没有新造用户升格仓储。
- `api/_lib/user-mapping.js`：继续使用 `normalizeJid()` 与既有 JID/手机号映射规则，自动升级后把新用户补写回共享 `userMap`。
- `backend/auto-checkin-service.js`：沿用 `processGroupIncrementalMessages()` 的增量编排，只在 `detectAndSave()` 选项中补运行时映射刷新。
- `api/whatsapp-enhanced.js` / `api/whatsapp-api.js`：沿用现有 `linkReadingUser()` 运行时映射刷新能力，确保实时检测与手动检测共享同一自动升级副作用。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `record*` / `resolve*` / `build*` / `maybe*` 风格，未把副作用塞入 `resolveUser()`。
- 代码风格：保持 ESM、2 空格缩进、简体中文日志/测试描述、最小化改动。
- 文件组织：检测逻辑集中在 `backend/checkin-detector.js`，批量副作用在 `backend/auto-checkin-service.js`，路由/实时入口只透传统一选项，测试落在既有后端测试文件中。

### 3. 对比了以下相似实现
- `backend/checkin-detector.js` 原逻辑：self-report 未命中用户时只会生成 `user=null` 事件；本次改为仅在 `detectAndSave()` 中对 self-report 做自动升格，保持 `resolveUser()` 查找职责不变。
- `api/whatsapp-api.js` 的手工 `mark-devotional`：原本由管理员路由触发 `createOrPromoteDevotionalUser()`；本次复用同一 helper，把来源标识改为 `self-checkin-auto`。
- `backend/auto-checkin-service.js` 原逻辑：批量检测使用一次性 `userMap`；本次在检测器中原地补写 map，并在服务层成功后调用 `linkReadingUser()` 刷新 WhatsApp 内存映射。

### 4. 未重复造轮子的证明
- 已检查 `backend/checkin-detector.js`、`backend/local-db.js`、`backend/auto-checkin-service.js`、`api/whatsapp-enhanced.js`、`api/whatsapp-api.js`、`tests/backend/db/checkin-detector.test.js`、`tests/backend/whatsapp/auto-checkin-service.test.js`。
- 确认仓内已具备统一检测入口、JID 观测缓存、群成员快照与读经用户升格 helper；本轮仅做统一编排收口，没有新增重复模型或并行检测链。

### 5. 本地验证结果
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/checkin-detector.test.js` ✅ 通过（23/23）

## 编码前检查 - devotional-footnote-book-title
时间：2026-03-14 10:30:39 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-devotional-footnote-book-title.md`
- 本轮任务目标：把 fix 分支已完成的“圣徒脚标书名自动加《》”修复补回 `feature/multi-group-ops-foundation`，并清理重复测试块。
- 当前可复用组件：
  - `backend/local-db.js`：已有 `resolveDevotionalFootnoteTemplate()`、`resolveDevotionalHonorific()`、`renderDevotionalFootnote()`、`appendDevotionalFootnote()` 组成完整发送态脚标渲染链。
  - `tests/backend/db/local-db.test.js`：已有 `forSend=true` / 非 `forSend` 的圣徒日历仓储回归测试基线。
  - `tests/backend/whatsapp/tasks.test.js`：已有 `db.getSaintCalendar(..., { forSend: true })` 调用契约断言。
  - `tests/backend/scheduler/message-scheduler.test.js`：已有调度链路回归，证明发送层依赖仓储层渲染结果。
- 将遵循命名约定：继续使用 `normalize*` / `resolve*` / `render*` / `build*` 风格，不新增无意义抽象。
- 将遵循代码风格：ESM、2 空格缩进、简体中文测试描述、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/local-db.js`、`tests/backend/db/local-db.test.js`、`tests/backend/whatsapp/tasks.test.js`、`tests/backend/scheduler/message-scheduler.test.js`，仓内脚标渲染能力已存在，本轮仅把书名号规范化收口到模板渲染层并整理重复测试。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Grep/Bash` 完成等效检索与留痕。
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/auto-checkin-service.test.js` ✅ 通过（5/5）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/checkin-routes.int.test.js` ✅ 通过（17/17）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/local-db.test.js` ✅ 通过（13/13）
- 关键新增覆盖：
  - self-report 未命中旧用户时自动升级为读经用户；
  - proxy 代打卡不自动升级；
  - 自动升级后补写共享 `userMap`，后续消息同批次直接命中；
  - 批量自动打卡链路在自动升级后刷新 WhatsApp 内存映射。

## 编码后声明 - devotional-footnote-book-title
时间：2026-03-14 10:52:17 +0800

### 1. 复用了以下既有组件
- `backend/local-db.js`：继续沿用 `resolveDevotionalFootnoteTemplate()`、`resolveDevotionalHonorific()`、`appendDevotionalFootnote()`，仅在 `renderDevotionalFootnote()` 前增加书名号归一化 helper。
- `tests/backend/db/local-db.test.js`：继续使用现有 `DATA_DIR` 隔离模式与圣徒日历回归测试结构，没有新增独立测试文件。
- `tests/backend/whatsapp/tasks.test.js` / `tests/backend/scheduler/message-scheduler.test.js`：继续作为发送链路仍依赖 `forSend: true` 仓储输出的契约旁证。

### 2. 遵循了以下项目约定
- 命名约定：新增 helper 命名为 `normalizeDevotionalBookTitleForFootnote`，与现有 `resolve*` / `render*` / `build*` 风格一致。
- 代码风格：保持 ESM、2 空格缩进、简体中文测试描述、最小化改动。
- 文件组织：实现收口在 `backend/local-db.js`，回归收口在 `tests/backend/db/local-db.test.js`，未扩散到无关模块。

### 3. 对比了以下相似实现
- fix 分支 `a3719df`：本次在 `feature/multi-group-ops-foundation` 补回相同书名号修复，并保持测试断言一致。
- `backend/local-db.js` 原逻辑：此前 `{书名}` 直接使用原始字符串；本次改为先去除已有书名号再统一渲染为 `《书名》`。
- `tests/backend/db/local-db.test.js` 原逻辑：此前只验证脚标存在且测试块重复；本次改为同时验证 `倪柝声弟兄的《圣徒日历》`，并删除重复块。

### 4. 未重复造轮子的证明
- 已检查 `backend/local-db.js`、`tests/backend/db/local-db.test.js`、`tests/backend/whatsapp/tasks.test.js`、`tests/backend/scheduler/message-scheduler.test.js`。
- 确认仓内已有完整脚标渲染链与发送态契约，本轮仅补 `bookName` 规范化和测试去重，没有新增平行渲染逻辑。

### 5. 本地验证结果
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/local-db.test.js` ✅ 通过（13/13）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/scheduler/message-scheduler.test.js` ✅ 通过（11/11）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/tasks.test.js` ✅ 通过（3/3）
- `git worktree list --porcelain` ✅ 复核完成，仅保留主工作树，`.claude/worktrees/` 已清理。

## 编码前检查 - business-day-batch-state

时间：2026-03-09 16:35:00 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-business-day-batch-state.md`
- 本轮任务目标：实现统一业务日窗口与批量状态升级，优先修改 `backend/domain/checkin/recompute-service.js` 与 `backend/local-db.js`，随后补仓储与业务日测试。
- 当前可复用组件：
  - `backend/domain/checkin/recompute-service.js`：现有 `resolveOperationalDate(...)`、日期平移与范围辅助函数
  - `backend/local-db.js`：自动打卡配置、批量状态、消息与打卡记录仓储
  - `backend/data-store.js`：JSON 原子写入与串行化
  - `tests/backend/db/local-db.test.js` / `tests/backend/db/checkin-recompute.test.js`：现有测试基线
- 将遵循命名约定：继续使用具名导出与 `get*/save*/update*` 风格，不额外引入新抽象层。
- 将遵循代码风格：ESM、2 空格缩进、简体中文日志、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/domain/checkin/recompute-service.js`、`backend/checkin-detector.js`、`backend/local-db.js`、`backend/auto-checkin-service.js`、`api/whatsapp-enhanced.js`、`tests/backend/db/*.test.js`，已有业务日归属、JSON 仓储与测试基线，本轮只做统一收口。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Bash/Grep/Glob` 完成等效检索与留痕。


## 编码前检查 - checkin-p0-closure
时间：2026-03-08 00:04:20 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-checkin-p0-closure.md`
- 本轮任务目标：完成 P0 尾项收口，重点修复 `toggle-lock` 回算缺失、`/auto-checkin/update-records` 与 `/audit-checkins?autoFix=true` 旁路写入口。
- 当前可复用组件：
  - `backend/domain/checkin/event-service.js`：统一打卡摄取与幂等判重
  - `backend/domain/checkin/state-reducer.js`：用户聚合状态扣减规则
  - `backend/checkin-detector.js`：消息到事件的标准提取流程
  - `backend/local-db.js`：打卡记录、每日状态、锁位存储方法
- 将遵循命名约定：新增领域服务使用 `*-service.js`；路由层只做参数校验和服务编排。
- 将遵循代码风格：ESM、简体中文日志、最小化改动、保持现有响应结构兼容。
- 不重复造轮子证明：已检查 `backend/domain/checkin/`、`backend/routes/content.js`、`api/whatsapp-api.js`、`backend/local-db.js`、`server-cron.js`，现有代码仅具备正向摄取能力，缺少锁回算与旁路收口服务。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本次改用 `Read/Edit/Write/Bash/Task` 完成等效检索与实施，并在日志中留痕。

## 研究阶段记录
时间：2026-03-08 00:04:20 +0800

1. 已确认统一摄取入口位于 `backend/domain/checkin/event-service.js:8-120`。
2. 已确认锁切换入口位于 `api/whatsapp-api.js:896-950`，当前仅改锁字段，未触发回算。
3. 已确认旁路写入口位于：
   - `api/whatsapp-api.js:952-1007`
   - `backend/routes/content.js:77-97`
   - `backend/routes/content.js:143-162`
4. 已确认用户聚合规则位于 `backend/domain/checkin/state-reducer.js:15-37`，每日重置规则位于 `server-cron.js:15-35`。
5. 已确认测试基线位于：
   - `tests/backend/db/checkin-detector.test.js`
   - `tests/backend/db/local-db.test.js`
   - `tests/backend/api/statistics-to-channel.int.test.js`

## 审计后修复记录
时间：2026-03-08 11:19:26 +0800

1. 继续沿用 `.claude/context-summary-checkin-p0-closure.md` 的上下文与复用清单。
2. 本轮修复目标：
   - 修正 `toggle-lock` 的 `referenceTime` 语义，避免把当前用户态回算到历史日；
   - 统一 `checkin-detector` 与 `recompute-service` 的业务日口径；
   - 为 `recordId` 增加按 ID 查询能力，去除切锁时的全量扫描；
   - 补充历史切锁与 `resetHour` 边界测试。
3. 继续复用现有组件：
   - `backend/domain/checkin/recompute-service.js`：业务日解析与状态回放；
   - `backend/checkin-detector.js`：自动检测入口；
   - `backend/local-db.js`：本地 JSON 仓储；
   - `tests/backend/api/checkin-routes.int.test.js`、`tests/backend/db/checkin-detector.test.js`：现有测试组织方式。
4. 风险预判：若只修路由不补测试，将无法防止历史记录切锁和凌晨消息归属回归。

## 编码前检查 - daily-reading-year
时间：2026-03-09 01:16:53 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-daily-reading-year.md`
- 本轮任务目标：修复“每日读经计划”自动广播链路未替换 `{YEAR}` 的问题，确保定时发送内容显示当前年份。
- 当前可复用组件：
  - `backend/routes/content.js`：手动发送场景已有年份替换逻辑。
  - `backend/scheduler.js`：通用定时消息已有 `{YEAR}` / `{year}` / `{Year}` / `${YEAR}` 兼容替换规则。
  - `backend/services/whatsapp/messaging.js`：自动广播最终发送出口。
  - `tests/backend/whatsapp/messaging.test.js`：现有发送辅助测试基线。
- 将遵循命名约定：继续使用 ESM 具名导出，不新增无必要文件与抽象。
- 将遵循代码风格：2 空格缩进、简体中文说明、最小化改动、复用现有替换规则。
- 确认不重复造轮子，证明：已检查 `backend/routes/content.js`、`backend/scheduler.js`、`backend/services/whatsapp/tasks.js`、`backend/services/whatsapp/messaging.js`、`tests/backend/whatsapp/messaging.test.js`，已有年份替换模式存在，但真实自动广播链路缺失该步骤。

## 编码后声明 - daily-reading-year
时间：2026-03-09 01:48:28 +0800

### 1. 复用了以下既有组件
- `backend/scheduler.js`：复用其年份占位符兼容替换规则，保持 `${YEAR}`、`{YEAR}`、`{year}`、`{Year}` 一致语义。
- `backend/services/whatsapp/messaging.js`：在真实自动广播最终发送出口补齐替换，而不是新建旁路逻辑。
- `tests/backend/whatsapp/messaging.test.js`：沿用现有 `sendReadingPackages(...)` 测试结构补充回归断言。

### 2. 遵循了以下项目约定
- 命名约定：继续使用具名函数 `replaceYearPlaceholders(...)`，未引入额外类或多余抽象。
- 代码风格：保持 ESM、2 空格缩进、最小化改动，与 `backend/services/whatsapp/` 现有风格一致。
- 文件组织：修改集中在真实发送链路与对应测试文件，未扩散到无关模块。

### 3. 对比了以下相似实现
- `backend/routes/content.js:226-227`：手动发送只替换 `{YEAR}`；本次改为对自动广播复用更完整的兼容规则，因为数据源和历史配置可能存在多种占位符写法。
- `backend/scheduler.js:241-247`：通用定时消息已覆盖四种年份占位符；本次方案与其保持一致，只是落点改为自动广播最终发送出口。
- `backend/services/whatsapp/tasks.js:18-38`：原链路直接透传 `plan?.content`；本次不改调度注册和取数逻辑，只在最终发送前修复文本。

### 4. 未重复造轮子的证明
- 已检查 `backend/routes/content.js`、`backend/scheduler.js`、`backend/services/whatsapp/tasks.js`、`backend/services/whatsapp/messaging.js`、`tests/backend/whatsapp/messaging.test.js`，确认项目已有年份替换模式与发送测试基线。
- 本次差异化价值仅在于：把已有替换模式补到真实故障链路，避免 `{YEAR}` 被原样发出。

## 编码前检查 - remove-whatsapp-auto-init
时间：2026-03-09 20:32:03 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-business-day-batch-state.md`
- 本轮任务目标：移除 `server.js` 中 `WHATSAPP_BAILEYS_AUTO_INIT` 可选启动自动连接分支，确保服务启动阶段不再旁路按需连接策略。
- 当前可复用组件：
  - `backend/services/whatsapp/connection-enhanced.js`：已统一承载连接生命周期与按需建连
  - `server.js`：现有初始化顺序、调度注册与优雅关闭流程
  - `backend/routes/whatsapp-ops.js`：现有手动连接入口作为显式建连方式
- 将遵循命名约定：不新增新接口或抽象，仅删除旁路分支与无用导入。
- 将遵循代码风格：ESM、2 空格缩进、简体中文说明、最小化改动。
- 确认不重复造轮子，证明：已检查 `server.js`、`backend/services/whatsapp/connection-enhanced.js`、`backend/routes/whatsapp-ops.js`，现有按需连接与手动连接路径已足够，本轮只删除残留启动常连入口。

## 编码前检查 - statistics-route-cleanup
时间：2026-03-09 22:13:33 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-statistics-route-cleanup.md`
- 本轮任务目标：清理 `backend/routes/statistics.js` 中 `/statistics-to-channel` 的旧连接预检旁路，统一复用 `sendText()` 发送出口，同时保持现有统计文本生成语义不变。
- 当前可复用组件：
  - `api/_lib/message-sender.js`：统一 lease 管理、连接就绪判断与文本发送
  - `backend/services/whatsapp/messaging.js`：发送服务的统一封装模式
  - `tests/backend/api/statistics-to-channel.int.test.js`：现有接口测试基线
- 将遵循命名约定：路由层只做参数校验、统计文本组装与错误映射，不新增额外抽象层。
- 将遵循代码风格：ESM、2 空格缩进、简体中文响应、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/routes/statistics.js`、`api/_lib/message-sender.js`、`backend/services/whatsapp/messaging.js`、`tests/backend/api/statistics-to-channel.int.test.js`，现有统一发送出口已具备能力，本轮只删除重复预检与等待逻辑。

## 编码前检查 - send-daily-plan-cleanup
时间：2026-03-09 22:37:37 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-send-daily-plan-cleanup.md`
- 本轮任务目标：将 `backend/routes/content.js` 中 `/send-daily-plan` 从“路由层自己连接并逐群发送”收口到统一 `sendReadingPackages(...)` 发送服务。
- 当前可复用组件：
  - `backend/services/whatsapp/messaging.js`：统一每日广播发送、lease 管理与年份占位符替换
  - `backend/services/whatsapp/tasks.js`：定时广播已复用 `sendReadingPackages(...)`
  - `tests/backend/api/checkin-routes.int.test.js`：内容路由集成测试模板
- 将遵循命名约定：路由层只负责取数、组装参数和响应映射，不再直接碰连接实例。
- 将遵循代码风格：ESM、2 空格缩进、最小化改动、简体中文响应。
- 确认不重复造轮子，证明：已检查 `backend/routes/content.js`、`backend/services/whatsapp/messaging.js`、`backend/services/whatsapp/tasks.js`、`tests/backend/api/checkin-routes.int.test.js`，已有统一广播发送服务，本轮只删除路由层残留旁路。

## 编码后声明 - remove-whatsapp-auto-init
时间：2026-03-09 20:32:03 +0800

### 1. 复用了以下既有组件
- `backend/services/whatsapp/connection-enhanced.js`：继续保留 `scheduleConnectionWindows()`、`disconnect()`、`releaseConnection()` 等统一连接管理能力，仅移除 `ensureConnected()` 启动调用。
- `backend/routes/whatsapp-ops.js`：继续作为手动建连显式入口，无需新增替代路径。

### 2. 遵循了以下项目约定
- 命名约定：未新增命名对象，只删除已不再需要的 `ensureConnected` 导入与自动初始化分支。
- 代码风格：保持 `server.js` 现有 ESM 导入结构与最小化改动风格。
- 文件组织：仅修改启动编排文件 `server.js`，未扩散到无关模块。

### 3. 对比了以下相似实现
- `backend/routes/whatsapp-ops.js:24-49`：手动连接/登出已统一走连接增强层；本次删除启动自动建连后，系统仍保留明确运维入口。
- `server.js:233-253`：初始化阶段其他组件均通过显式 `runCritical(...)` 启动；本次删除的是与“按需连接”目标冲突的旁路分支，而非正常组件初始化。
- `backend/auto-checkin-service.js:207-258`：批量补偿已在执行时显式申请并释放 lease；因此无需在服务启动时预连。

### 4. 未重复造轮子的证明
- 已检查 `server.js`、`backend/services/whatsapp/connection-enhanced.js`、`backend/routes/whatsapp-ops.js`、`backend/auto-checkin-service.js`，确认项目已有按需连接与运维建连路径。
- 本次差异化价值仅在于：删除残留 `WHATSAPP_BAILEYS_AUTO_INIT` 启动常连旁路，避免再次偏离既定连接策略。

## 编码前检查 - scheduler-unification
时间：2026-03-10 10:07:59 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-scheduler-unification.md`
- 本轮任务目标：修复 `backend/scheduler.js` 的环境变量占位符解析与临时建连/断连旁路，统一复用 `sendText(...)` 发送机制，并补齐调度器回归测试。
- 当前可复用组件：
  - `api/_lib/message-sender.js`：统一 lease 申请/释放、连接就绪校验与文本发送
  - `backend/services/whatsapp/messaging.js`：统一广播发送与年份占位符替换参考实现
  - `backend/scheduler/registry.js`：现有 cron 注册中心
  - `tests/backend/whatsapp/send-text.test.js`：ESM mock 与发送链路测试基线
- 将遵循命名约定：继续使用 `MessageScheduler` 现有类结构与 `send*/schedule*` 命名，不新增额外抽象层。
- 将遵循代码风格：ESM、2 空格缩进、简体中文日志/测试描述、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/scheduler.js`、`api/instant-message.js`、`backend/services/whatsapp/messaging.js`、`server.js`、`tests/backend/whatsapp/*.test.js`，项目已有统一发送出口与 lease 机制，本轮仅删除调度器残留旁路并补缺失测试。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本轮继续使用 `Read/Edit/Write/Bash/Task` 完成等效检索与留痕。

## 编码前检查 - whatsapp-warmup-connection
时间：2026-03-10 14:15:35 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-scheduler-unification.md`
- 本轮任务目标：为每日 04:01 / 04:02 定时消息增加 03:59 WhatsApp 预热连接机制，并补充可回归测试与 VPS Docker 手工验证脚本。
- 当前可复用组件：
  - `backend/services/whatsapp/connection-enhanced.js`：现有 `ensureConnected(...)`、`releaseConnection(...)` 与租约 TTL 能力
  - `backend/services/whatsapp/tasks.js`：现有 WhatsApp 任务注册模式
  - `backend/scheduler/registry.js`：现有 cron 注册中心
  - `tests/backend/whatsapp/send-text.test.js` / `tests/backend/whatsapp/messaging.test.js`：现有 ESM mock 测试基线
- 将遵循命名约定：继续使用 `schedule*` 命名与 `whatsapp-*` 任务 id，不新增无必要抽象层。
- 将遵循代码风格：ESM、2 空格缩进、简体中文日志/测试描述、最小化改动。
- 确认不重复造轮子，证明：已检查 `server.js`、`backend/services/whatsapp/tasks.js`、`backend/services/whatsapp/connection-enhanced.js`、`backend/scheduler/registry.js`、`tests/backend/whatsapp/*.test.js`，现有 cron、租约与测试模式已足够，本轮只补发送前预热任务。

## 编码后声明 - whatsapp-warmup-connection
时间：2026-03-10 14:18:40 +0800

### 1. 复用了以下既有组件
- `backend/services/whatsapp/connection-enhanced.js`：复用 `ensureConnected(...)`、`releaseConnection(...)` 与现有租约 TTL 机制实现 03:59 预热连接。
- `backend/scheduler/registry.js`：继续作为 cron 注册中心，未新增第二套调度实现。
- `backend/services/whatsapp/tasks.js`：沿用既有 `schedule*` 任务组织方式，在同一文件补 `scheduleConnectionWarmup(...)`。
- `tests/backend/whatsapp/messaging.test.js` / `tests/backend/scheduler/message-scheduler.test.js`：继续沿用 ESM mock 测试组织方式。

### 2. 遵循了以下项目约定
- 命名约定：新增 `scheduleConnectionWarmup(...)` 与 `whatsapp-connection-warmup`，保持现有 `schedule*` / `whatsapp-*` 风格一致。
- 代码风格：保持 ESM、2 空格缩进、简体中文日志/测试描述，改动集中在 WhatsApp 任务与对应测试。
- 文件组织：实现落在 `backend/services/whatsapp/tasks.js`、启动注册落在 `server.js`、验证落在 `tests/backend/whatsapp/tasks.test.js`，未扩散到无关模块。

### 3. 对比了以下相似实现
- `backend/services/whatsapp/tasks.js:18-44`：每日广播任务已通过 cron 注册业务 handler；本次预热任务沿用同一注册模式，只把 handler 改为申请连接租约。
- `backend/routes/whatsapp-ops.js:24-31`：手动连接通过 `ensureConnected(..., { ttlMs })` 获得长租约；本次预热连接复用同样能力，但由 cron 在 03:59 自动触发。
- `api/_lib/message-sender.js:35-58`：统一发送出口在发送前申请租约；本次预热任务的目标是让 04:01/04:02 前连接已热好，而不是替代发送出口。

### 4. 未重复造轮子的证明
- 已检查 `server.js`、`backend/services/whatsapp/tasks.js`、`backend/services/whatsapp/connection-enhanced.js`、`backend/scheduler/registry.js`、`tests/backend/whatsapp/*.test.js`，确认项目已有 cron、租约与测试模式。
- 本次差异化价值仅在于：为关键发送窗口前自动保活连接，避免用户必须每天凌晨手动 `/connect`。

## 编码后声明 - scheduler-unification
时间：2026-03-10 10:38:42 +0800

### 1. 复用了以下既有组件
- `api/_lib/message-sender.js`：继续作为定时消息唯一文本发送出口，复用其 lease 管理与连接就绪校验。
- `backend/services/whatsapp/messaging.js`：沿用其“发送层负责连接租约”的职责边界，作为删除调度器预连/断连的参照实现。
- `backend/scheduler/registry.js`：继续承载 cron 注册，不新建调度抽象。
- `tests/backend/whatsapp/send-text.test.js`：沿用同样的 ESM mock 方式补调度器回归测试。

### 2. 遵循了以下项目约定
- 命名约定：继续保留 `MessageScheduler` 类与 `send*/schedule*` 风格，只新增 `normalizeRecipients(...)` 这类局部辅助方法。
- 代码风格：保持 ESM、2 空格缩进、简体中文日志/测试描述，改动集中在调度器与对应测试。
- 文件组织：实现落在 `backend/scheduler.js` / `backend/services/whatsapp/tasks.js`，验证落在 `tests/backend/scheduler/message-scheduler.test.js`，未扩散到无关模块。

### 3. 对比了以下相似实现
- `api/instant-message.js:29-51`：即时发送已直接复用 `sendText(...)`；本次把定时发送收口到同样模式，去掉调度器层连接旁路。
- `backend/services/whatsapp/messaging.js:30-62`：广播服务内部自己申请/释放 lease；本次删除 `scheduleDailyBroadcast(...)` 的额外 `ensureConnected()` 预连，与其职责保持一致。
- `tests/backend/whatsapp/send-text.test.js:29-76`：现有测试通过 mock 统一发送出口验证租约行为；本次调度器测试也沿用该结构，重点断言“不再直接建连/断连”。

### 4. 未重复造轮子的证明
- 已检查 `backend/scheduler.js`、`backend/services/whatsapp/tasks.js`、`api/instant-message.js`、`api/_lib/message-sender.js`、`backend/services/whatsapp/messaging.js`、`tests/backend/whatsapp/*.test.js`，确认项目已有统一发送与 lease 模型。
- 本次差异化价值仅在于：修复 `${WHATSAPP_GROUP_1}` 数字变量名占位符缺陷、让坏配置快速失败，并删除调度器层残留的连接生命周期旁路。

## 编码后声明 - frontend-daily-broadcast-group-manager
时间：2026-03-11 00:01:44 +0800

### 1. 复用了以下既有组件
- `frontend/src/composables/use-message-sender.js`：继续作为 `/scheduled-messages` 的统一前端状态层，复用 `loadScheduledMessages()` 刷新共享组和任务列表。
- `api/scheduled-messages-routes.js`：直接复用 `scope=broadcast-group-members&groupKey=daily&action=add/remove` 接口，不新增后端接口。
- `frontend/src/components/MessageSenderPanel.vue`：沿用现有 `recipients-tags`、`count-badge`、`shared-group-hint` 样式与交互模式扩展 daily 管理卡片。
- `frontend/src/composables/use-message-sender.test.js`：沿用 Vitest 辅助函数测试结构，补共享广播群组解析用例。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `resolve*` / `get*` / `add*` / `remove*` 风格，未引入额外状态管理层。
- 代码风格：保持 Vue 组合式 API、2 空格缩进、简体中文提示文案与最小化改动。
- 文件组织：接口调用落在 composable，页面交互落在 `MessageSenderPanel.vue`，测试集中在现有前端测试文件。

### 3. 对比了以下相似实现
- `frontend/src/components/MessageSenderPanel.vue:152-176`：原有定时任务编辑器已用标签展示接收群组；本次沿用同样标签模式展示 daily 成员并增加删除按钮。
- `frontend/src/components/MessageSenderPanel.vue:86-124`：原有“定时任务管理”区域已经是管理员维护入口；本次把共享群组管理直接放在该区块顶部，避免再开新页面。
- `frontend/src/composables/use-message-sender.js:321-438`：原有保存任务后通过 `loadScheduledMessages()` 回刷；本次共享组增删也复用同一回刷链路，保证计数一致。

### 4. 未重复造轮子的证明
- 已检查 `frontend/src/components/MessageSenderPanel.vue`、`frontend/src/components/ScheduledMessagesPanel.vue`、`frontend/src/composables/use-message-sender.js`、`frontend/src/composables/use-message-sender.test.js`、`api/scheduled-messages-routes.js`，确认项目已有任务列表 UI、共享组后端接口与前端测试基线。
- 本次差异化价值仅在于：把管理员原本只能“看见 shared group 数量、却不能维护成员”的缺口补齐到当前页面。

### 5. 本地验证结果
- 已执行：`npm --prefix frontend run test -- use-message-sender.test.js`
- 结果：1 个测试文件通过，5 个测试全部通过。
- 已执行：`npm --prefix frontend run build`
- 结果：Vite 前端生产构建通过。

## 编码后声明 - shared-broadcast-groups
时间：2026-03-10 15:18:00 +0800

### 1. 复用了以下既有组件
- `backend/scheduler.js`：继续复用其环境变量占位符替换、接收者归一化与统一 `sendText(...)` 发送链路，只增加共享广播群组解析逻辑。
- `api/scheduled-messages-routes.js`：沿用现有 JSON 配置读写与 `global.messageScheduler.reload()` 流程，在同一路由内补 `broadcastGroups` 管理能力。
- `data/scheduled-messages.json`：继续作为单一配置源，不新增数据库或第二份配置文件。
- `tests/backend/scheduler/message-scheduler.test.js`：沿用 ESM mock 组织方式补调度器回归；新增 `tests/backend/api/scheduled-messages-routes.test.js` 覆盖路由增删群组行为。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `normalize*` / `resolve*` / `load*` / `save*` 风格；共享群组字段命名为 `broadcastGroups` / `broadcastGroup`，与现有配置语义直接对应。
- 代码风格：保持 ESM、2 空格缩进、简体中文报错/测试描述、最小化改动。
- 文件组织：实现集中在 `backend/scheduler.js`、`api/scheduled-messages-routes.js`、`data/scheduled-messages.json` 和对应测试文件，未扩散到无关模块。

### 3. 对比了以下相似实现
- `api/scheduled-messages-routes.js:11-203`：原实现已支持模板与消息 CRUD；本次沿用相同模式扩展为共享广播群组管理，而不是新开独立路由文件。
- `backend/scheduler.js:32-90`：原实现只认消息自身 `recipients`；本次保留其归一化校验逻辑，但把每日任务的接收者收口到共享组解析，避免双份配置漂移。
- `backend/routes/whatsapp-ops.js:8-52`：管理路由保持轻量编排，不引入额外服务层；本次路由实现继续遵守同样模式。

### 4. 未重复造轮子的证明
- 已检查 `api/scheduled-messages-routes.js`、`backend/scheduler.js`、`data/scheduled-messages.json`、`backend/routes/whatsapp-ops.js`、`tests/backend/scheduler/message-scheduler.test.js`，确认项目已有配置读写、调度 reload、发送出口与测试基线。
- 本次差异化价值仅在于：把每日读经/圣徒日历的群组维护从“每条消息各自维护 recipients”收口为“共享广播群组单点维护”，让管理员只改一处即可增删群组。

### 5. 本地验证结果
- 已执行：`npm run test:backend -- tests/backend/scheduler/message-scheduler.test.js tests/backend/api/scheduled-messages-routes.test.js tests/backend/whatsapp/tasks.test.js`
- 结果：3 个测试套件全部通过，13 个测试全部通过。

## 编码前检查 - bc-branch-flow-rules
时间：2026-03-12 15:20:00 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-bc-branch-flow-rules.md`
- 本轮任务目标：
  1) 检查 c 分支是否仍落后于 main / b 的通用修复；
  2) 将 b / c 分流提交规则写成仓库固定说明文件。
- 当前可复用组件：
  - `.claude/00-核心保护说明.md`：规则说明的原则模板。
  - `.claude/01-每日读经与圣徒日历保护清单.md`：可执行清单模板。
  - `frontend/src/App.vue`：旧首页更新流程错误提示链路。
  - `package.json`：依赖版本基线（用于核对 main 独有提交是否已被功能覆盖）。
- 将遵循命名约定：文档命名延续 `.claude/NN-*.md` 规则；代码仅做最小必要修正。
- 将遵循代码风格：简体中文说明、最小化改动、证据可追溯。
- 确认不重复造轮子，证明：
  - 已检查 `git log --left-right --cherry-pick` 的分支差异；
  - 已核对 `origin/main` 与当前 `package.json`；
  - 已按文件级 diff 核对 `frontend/src/App.vue` 在 b 与 c 的残余差异。

## 编码后声明 - bc-branch-flow-rules
时间：2026-03-12 15:26:00 +0800

### 1. 复用了以下既有组件
- `.claude/00-核心保护说明.md` / `.claude/01-每日读经与圣徒日历保护清单.md`：复用其规则组织方式，产出固定分流策略文档。
- `frontend/src/App.vue`：仅补齐旧首页错误提示 message 优先级，不改业务流程。

### 2. 遵循了以下项目约定
- 命名约定：新增固定说明文件为 `.claude/02-bc-分流提交规则.md`，与 `00/01` 连续。
- 代码风格：仅一处最小代码修正（错误提示回退链路），保持现有语义。
- 文件组织：策略落在 `.claude/`，功能修正落在前端入口文件，不扩散到无关模块。

### 3. 对比了以下相似实现
- `fix/legacy-update-refresh-bridge:frontend/src/App.vue`：b 已优先透传 `error.response.data.message`；本次将 c 对齐该通用细节。
- `origin/main` 独有提交 `f036e69`：仅为 baileys 版本变更；当前 c 的 `package.json` 已为 `^7.0.0-rc.9`，功能上已覆盖。

### 4. 未重复造轮子的证明
- 未重复搬运 b 的二维码修复：c 已存在等效提交 `8c2761d` + `79510cb`。
- 仅吸收 c 仍缺失的一处通用细节（旧首页错误 message 优先级），其余不做重复 cherry-pick。

### 5. 本地验证结果
- 已执行：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run test`
- 结果：3 个测试文件通过，12 个测试全部通过。
- 已执行：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run build`
- 结果：前端构建通过。

## 编码前检查 - devotional-book-upload-import
时间：2026-03-12 17:30:00 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-devotional-book-upload-import.md`
- 本轮任务目标：在管理页新增“属灵书籍导入”入口，支持上传文本/JSON后自动生成圣徒日历结构并持久化到服务器，同时支持后续按书籍 `bookKey` 查询调用。
- 当前可复用组件：
  - `backend/routes/content.js`：现有 `/admin/content` 导入路由与鉴权模式。
  - `backend/local-db.js`：现有 `getSaintCalendar(...)` / `saveSaintCalendar(...)` 本地 JSON 持久化能力。
  - `backend/data-store.js`：统一 `writeJSON(...)` 原子写与串行写保护。
  - `frontend/src/views/AdminPage.vue`：当前管理页标签容器，可直接扩展导入标签页。
  - `frontend/src/services/api.js`：统一鉴权头与 API 调用封装。
  - `tests/backend/api/checkin-routes.int.test.js`、`tests/backend/db/local-db.test.js`、`frontend/src/services/api.test.js`：后端路由/仓储与前端服务层测试样式基线。
- 将遵循命名约定：继续使用 `get*` / `save*` / `list*` / `import*` 风格，新增接口维持 `/admin/*` 管理前缀。
- 将遵循代码风格：ESM、2 空格缩进、简体中文提示、最小必要改动。
- 确认不重复造轮子，证明：已检查 `backend/routes/content.js`、`backend/local-db.js`、`backend/data-store.js`、`frontend/src/views/AdminPage.vue`、`frontend/src/components/AdminPanel.vue`、`frontend/src/services/api.js`，当前缺少“上传文本/JSON并自动转日历”与“运行时书籍注册覆盖层”，需在既有能力上补齐而非新建独立服务。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本轮继续使用 `Read/Edit/Write/Bash/Grep/Glob` 完成等效检索与留痕。

## 研究阶段记录 - devotional-book-upload-import
时间：2026-03-12 17:31:00 +0800

1. 已确认后端集成入口在 `backend/routes/content.js` 的 `/daily-plan`、`/admin/content` 路由，可平滑扩展“书籍导入/列表”。
2. 已确认仓储侧核心能力位于 `backend/local-db.js`：
   - 读取链路：`getSaintCalendar(date)`（当前只读静态书籍配置 + 旧文件回退 + gist）。
   - 写入链路：`saveSaintCalendar(items)`（当前只写统一 `data/saint-calendar.json`）。
3. 已确认可靠写入能力在 `backend/data-store.js` 的 `writeJSON(...)`，可直接复用到运行时书籍配置和按书籍日历文件。
4. 已确认前端主入口为 `frontend/src/views/AdminPage.vue`，当前标签为 `report/message/contacts`，适合新增 `devotional` 标签页并挂载独立组件。
5. 已确认现有前端导入交互可参考 `frontend/src/components/AdminPanel.vue`（已有 `/admin/content` 导入文案与反馈模式），但需升级为“文件上传 + 元信息表单 + 导入结果反馈”。
6. 已确认测试基线：
   - 路由集成：`tests/backend/api/checkin-routes.int.test.js`
   - 仓储持久化：`tests/backend/db/local-db.test.js`
   - 前端服务层：`frontend/src/services/api.test.js`
7. 风险与边界：日期格式兼容（`YYYY-MM-DD`、`M-D`、`M月D日`）、重复日期去重、`bookKey` 白名单校验、运行时配置覆盖静态配置的优先级。

## 编码前检查 - multi-group-reminder-contact-rules
时间：2026-03-14 15:25:40 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-multi-group-reminder-contact-rules.md`
- 本轮任务目标：把用户已确认的“联系人主档维护、读经用户审核、文本 `@姓名` 与真实 mention 分流、后续 JID/手机号补齐升级”正式写成规则文档，并为后续多群组提醒实现提供统一口径。
- 当前可复用组件：
  - `api/_lib/user-mapping.js`：已有 `normalizeJid()` / `normalizePhoneForMapping()` / `buildUserLookupMap()`，可作为唯一标识规则依据。
  - `api/whatsapp-enhanced.js`：已有 `buildNamesAndMentionsForUsers()`，可作为“只对当前群成员做真实 mention”的现状依据。
  - `backend/local-db.js`：已有 `createOrPromoteDevotionalUser()` / `markUserAsDevotional()`，可作为读经用户审核与绑定升级的数据模型依据。
  - `backend/domain/reporting/statistics-service.js`：已有当前统计口径实现，可作为新规则文档中“后续必须改造的提醒输入集”对照基线。
  - `.claude/00-核心保护说明.md` / `.claude/02-bc-分流提交规则.md`：可复用其规则文档结构与编号写法。
- 将遵循命名约定：规则文档继续放 `.claude/`，命名采用 `03-多群组提醒与联系人维护规则.md`，上下文摘要沿用 `context-summary-*` 风格。
- 将遵循代码风格：简体中文、分节清晰、最小化改动、引用可追溯，不顺手改代码实现。
- 确认不重复造轮子，证明：已检查 `api/_lib/user-mapping.js`、`api/whatsapp-enhanced.js`、`backend/local-db.js`、`backend/domain/reporting/statistics-service.js`、`.claude/00-核心保护说明.md`、`.claude/02-bc-分流提交规则.md`，当前仓内缺少一份把联系人主档、读经用户审核、文本 `@姓名`、真实 mention 与后续身份升级统一收口的规则文档，因此本轮只补文档与留痕，不新增平行实现。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Bash/Glob` 完成等效检索与留痕。

## 编码后声明 - multi-group-reminder-contact-rules
时间：2026-03-14 15:25:40 +0800

### 1. 复用了以下既有组件
- `api/_lib/user-mapping.js`：复用了 JID / 手机号规范化与用户映射规则，明确 `whatsapp_contact_id` 是真实 mention 主标识，手机号只是辅助唯一键。
- `api/whatsapp-enhanced.js`：复用了 `buildNamesAndMentionsForUsers()` 的现状约束，明确真实 mention 必须受“当前群成员 roster”过滤。
- `backend/local-db.js`：复用了 `createOrPromoteDevotionalUser()`、`markUserAsDevotional()` 的现有模型，明确读经用户身份与 JID/手机号绑定应围绕仓储层统一维护。
- `backend/domain/reporting/statistics-service.js`：复用了当前统计基线，文档中明确后续自动提醒必须先过滤已审核读经用户，再决定真实 mention 或文本 `@姓名`。
- `.claude/00-核心保护说明.md` / `.claude/02-bc-分流提交规则.md`：复用了既有规则文档的编号、标题与说明风格。

### 2. 遵循了以下项目约定
- 命名约定：新增规则文档命名为 `.claude/03-多群组提醒与联系人维护规则.md`，与现有 `00/01/02` 规则文件保持连续。
- 代码风格：全程使用简体中文、分节标题、证据可追溯写法，未写入与当前任务无关的实现细节。
- 文件组织：研究材料放 `.claude/context-summary-multi-group-reminder-contact-rules.md`，正式规则落 `.claude/03-多群组提醒与联系人维护规则.md`，留痕追加到 `operations-log.md` 与 `verification-report.md`。

### 3. 对比了以下相似实现
- `api/whatsapp-enhanced.js:746-790`：当前实现已经只对当前群成员做真实 mention，但仍保留名字回退；本次规则文档把后续目标收紧为“明确 JID + 当前群成员存在”。
- `backend/local-db.js:2055-2118`：现有仓储已支持手工标记与自动升级；本次文档进一步明确这些能力应服务于管理员审核后的读经用户集合，而不是把普通群成员直接视为读经用户。
- `backend/domain/reporting/statistics-service.js:3-66`：当前统计仍按全量 `users` 聚合；本次文档明确未来提醒口径必须先过滤已审核读经用户，再分流为真实 mention 或文本 `@姓名`。

### 4. 未重复造轮子的证明
- 已检查 `api/_lib/user-mapping.js`、`api/whatsapp-enhanced.js`、`backend/local-db.js`、`backend/domain/reporting/statistics-service.js`、`.claude/00-核心保护说明.md`、`.claude/02-bc-分流提交规则.md`。
- 确认仓内此前已有 JID/手机号规则、群成员过滤、读经用户仓储模型与规则文档模板，但缺少一份把“联系人主档维护 + 读经用户审核 + 文本 `@姓名` + 真实 mention + 后续 JID/手机号升级”统一收口的正式规则，因此本轮新增的是缺失文档，而不是重复实现。

### 5. 本地验证结果
- 已执行：逐项对照 `api/_lib/user-mapping.js`、`api/whatsapp-enhanced.js`、`backend/local-db.js`、`backend/domain/reporting/statistics-service.js` 的现有实现，确认规则文档中的主标识、真实 mention 条件、读经用户边界与当前代码证据一致。
- 已执行：通读 `.claude/03-多群组提醒与联系人维护规则.md`，确认已覆盖用户明确确认的四项口径：
  1. 管理员维护联系人主档（姓名 / JID / 电话号码 / 群组）；
  2. 管理员审核读经用户（程序检测 + 手动标识）；
  3. 群外已审核读经用户允许文本 `@姓名`，但不做真实 mention；
  4. 后续检测到明确 JID / 电话号码后，支持方便维护、更新与升级绑定。
- 结果：本轮为规则文档与留痕任务，未改动运行时代码与测试文件，因此未执行自动化测试；已完成代码证据核对与文档一致性自检。

## 编码前检查 - devotional-reminder-mentions
时间：2026-03-14 15:40:31 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-devotional-reminder-mentions.md`
- 本轮任务目标：把统计提醒口径收口到“只提醒已审核读经用户”，并实现“明确 JID + 当前群成员 => 真实 mention；否则保留文本 `@姓名`”的发送分流。
- 当前可复用组件：
  - `backend/domain/reporting/statistics-service.js`：已有 `buildStatistics()` 的分桶与 summary / breakdown 输出结构。
  - `api/whatsapp-enhanced.js`：已有 `generateAndSendStatistic()`、`sendMessage()` 与 `buildNamesAndMentionsForUsers()`，可复用群成员过滤真实 mention 的思路。
  - `backend/routes/statistics.js`：已有 `/statistics-to-channel` 路由、RBAC 与错误映射。
  - `backend/services/whatsapp/messaging.js`：已有 `sendStatistics()` 统一统计发送入口。
  - `api/_lib/user-mapping.js`：已有 `normalizeJid()`，可复用到提醒用户 JID 归一化。
  - `tests/backend/api/statistics-to-channel.int.test.js`、`tests/backend/whatsapp/messaging.test.js`、`tests/backend/whatsapp/send-text.test.js`：现有统计路由 / 发送 helper / mention 处理测试基线。
- 将遵循命名约定：继续使用 `build*` / `render*` / `resolve*` / `is*` 风格，不新增多余 service 或抽象层。
- 将遵循代码风格：ESM、2 空格缩进、简体中文测试描述、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/domain/reporting/statistics-service.js`、`backend/routes/statistics.js`、`backend/services/whatsapp/messaging.js`、`api/whatsapp-enhanced.js`、`api/_lib/message-sender.js`、`api/_lib/user-mapping.js` 以及对应后端测试，确认当前仓内已有统计聚合、统一发送入口、群成员过滤 mention 思路与测试基线；本轮只把读经提醒规则收口进既有链路，不新造第二套提醒服务。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Grep/Glob/Bash` 完成等效检索与留痕。

## 编码后声明 - devotional-reminder-mentions
时间：2026-03-14 18:07:21 +0800

### 1. 复用了以下既有组件
- `backend/domain/reporting/statistics-service.js`：继续沿用既有 `buildStatistics()` summary / breakdown 结构，只把提醒输入集收口为读经用户并补 mention 分流字段。
- `backend/routes/statistics.js`：继续复用原 `/statistics-to-channel` RBAC、错误映射与指标上报，仅把默认发送出口切换到 `sendStatistics()`。
- `backend/services/whatsapp/messaging.js`：继续作为统计发送统一入口，没有在路由层重建第二条 WhatsApp 发送链。
- `api/whatsapp-enhanced.js`：继续复用 `generateAndSendStatistic()` 与 `sendMessage(..., mentionedJids)`，把真实 mention 控制收口到增强服务。
- `api/_lib/user-mapping.js`：继续复用 `normalizeJid()`，确保提醒名单与群成员 roster 使用同一 JID 规范化规则。
- `tests/backend/whatsapp/messaging.test.js` / `tests/backend/whatsapp/send-text.test.js`：继续作为“默认统计走 helper”与“`sendText()` 会解析 @mention”两类行为旁证。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `build*` / `render*` / `resolve*` / `is*` 风格；新增测试文件命名为 `statistics-service.test.js`，与现有 Jest 结构一致。
- 代码风格：保持 ESM、2 空格缩进、简体中文测试描述、最小化改动。
- 文件组织：统计领域逻辑收口在 `backend/domain/reporting/statistics-service.js`，发送入口收口在既有 `statistics.js` / `messaging.js` / `whatsapp-enhanced.js`，测试落在 `tests/backend/domain/reporting/` 与既有 API 测试文件。

### 3. 对比了以下相似实现
- `api/_lib/message-sender.js`：旧链路经 `sendText()` 发送时会再次解析文本 `@xxx`；本次把默认统计发送改走 `sendStatistics()` + `generateAndSendStatistic()`，避免把文本 `@姓名` 误升级为真实 mention。
- `backend/routes/statistics.js` 原逻辑：此前在路由层直接 `buildStatistics(await db.getUsers()).text` 后调用 `sendText()`；本次改为只透传 `groupId/customStats` 给统一 messaging helper。
- `api/whatsapp-enhanced.js` 原 `generateAndSendStatistic()`：此前发送的是活跃度统计文案；本次切换为基于读经用户与群成员 roster 的提醒文案与 mention 列表。

### 4. 未重复造轮子的证明
- 已检查 `backend/domain/reporting/statistics-service.js`、`backend/routes/statistics.js`、`backend/services/whatsapp/messaging.js`、`api/whatsapp-enhanced.js`、`api/_lib/message-sender.js`、`tests/backend/api/statistics-to-channel.int.test.js`、`tests/backend/whatsapp/messaging.test.js`、`tests/backend/whatsapp/send-text.test.js`。
- 确认仓内已有统计聚合、统一发送 helper、真实 mention 发送出口与测试基线；本轮仅把业务规则收口到现有链路，没有新增并行提醒服务。

### 5. 本地验证结果
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/domain/reporting/statistics-service.test.js` ✅ 通过（4/4）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/statistics-to-channel.int.test.js` ✅ 通过（5/5）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/messaging.test.js` ✅ 通过（7/7）
- `npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/send-text.test.js` ✅ 通过（5/5）
- 关键新增覆盖：
  - 只提醒已审核读经用户，兼容旧用户 `isDevotionalUser` 缺省语义；
  - 群内成员走真实 mention，群外或无 JID 用户保留文本 `@姓名` / 回退标识；
  - `/statistics-to-channel` 默认发送不再直接构建文本并调用 `sendText()`；
  - `sendText()` 仍保留 `@mention` 解析行为，作为本轮收口默认链路的行为证据。

## 编码前检查 - statistics-preview-workbench
时间：2026-03-14 20:49:09 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-statistics-preview-workbench.md`
- 本轮任务目标：把群组维度统计预览补齐到后端 `/statistics-preview` 与前端 report 抽屉，并确保预览口径与真实发送链路一致。
- 当前可复用组件：
  - `backend/domain/reporting/statistics-service.js`：已有 `buildStatistics(users, { groupMembers })`，可直接产出 `text / summary / breakdown / mentionableUsers / textOnlyUsers`。
  - `backend/routes/statistics.js`：已有 `/statistics` 与 `/statistics-to-channel` 路由结构，可平滑增加 preview 路由。
  - `server.js`：已有统计路由依赖注入入口，可注入 `initWhatsAppService`。
  - `frontend/src/stores/report-ops-store.js`：已有 `bumpRequestVersion()` / `setGroupDetail()`，可直接承载新增 `statisticsPreview` 详情字段。
  - `frontend/src/components/ReportSummaryPanel.vue`：已有 `ops.loadGroupDetail(groupId)` 抽屉加载入口，无需新增页面编排。
  - `tests/backend/api/statistics-to-channel.int.test.js`、`frontend/src/composables/use-report-operations.test.js`：已有后端路由与前端 composable 测试基线。
- 将遵循命名约定：继续使用 `build* / resolve* / get* / load*` 风格，不新增多余 store 或服务层。
- 将遵循代码风格：ESM、Vue `<script setup>`、2 空格缩进、简体中文提示、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/domain/reporting/statistics-service.js`、`backend/routes/statistics.js`、`server.js`、`frontend/src/stores/report-ops-store.js`、`frontend/src/components/ReportSummaryPanel.vue`、`frontend/src/services/api.js`，确认统计聚合、依赖注入、抽屉链路和状态管理均已存在，本轮只做口径对齐与展示补齐。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等工具，本轮继续使用 `Read/Edit/Write/Grep/Glob/Bash/TodoWrite` 完成等效检索、实现与留痕。

## 编码后声明 - statistics-preview-workbench
时间：2026-03-14 20:49:09 +0800

### 1. 复用了以下既有组件
- `backend/domain/reporting/statistics-service.js`：继续复用 `buildStatistics()` 作为预览唯一统计口径，没有在 preview 路由或前端重复组装 mention 分桶。
- `backend/routes/statistics.js`：复用既有统计路由与 RBAC 风格，仅新增 `/statistics-preview` 和成员来源解析函数。
- `server.js`：复用统计路由依赖注入入口，把 `initWhatsAppService` 传给 `buildStatisticsRouter()`，而不是在路由文件里硬编码服务实例。
- `frontend/src/stores/report-ops-store.js`：继续用 `detailByGroupId` 与 request version 机制保存 `statisticsPreview`，未新建第二套详情状态。
- `frontend/src/components/ReportSummaryPanel.vue`：继续复用现有 `ops.loadGroupDetail(groupId)` 入口，让打开抽屉、刷新详情和审核后回刷自动带上 preview。
- `frontend/src/services/api.js`：继续作为前端 API 封装层新增 `getStatisticsPreview(groupId)`。

### 2. 遵循了以下项目约定
- 命名约定：新增后端辅助函数命名为 `resolveGroupMembersForPreview()`；前端 composable 命名为 `loadStatisticsPreview()`；抽屉派生状态命名为 `statisticsPreview` / `previewBreakdown`，与现有 `load*` / `detail*` 风格一致。
- 代码风格：保持 ESM、Vue 组合式 API、2 空格缩进、简体中文展示文案，改动集中在统计路由、前端 API/composable、抽屉组件与对应测试。
- 文件组织：后端实现落在 `backend/routes/statistics.js` / `server.js`，前端实现落在 `frontend/src/services/api.js` / `frontend/src/composables/use-report-operations.js` / `frontend/src/components/report/ReportGroupDetailDrawer.vue`，验证集中在既有测试文件。

### 3. 对比了以下相似实现
- `backend/domain/reporting/statistics-service.js:123-162`：领域层已统一返回 `text / summary / breakdown / mentionableUsers / textOnlyUsers`；本次 preview 接口直接透传该结构，而不是在路由层重新定义响应模型。
- `frontend/src/stores/report-ops-store.js:66-87`：现有 request version 机制已解决切群覆盖问题；本次把 `statisticsPreview` 合并进同一个 detail 对象，沿用相同保护。
- `frontend/src/components/ReportSummaryPanel.vue:230-230,291-291`：抽屉打开与当前群刷新本来就依赖 `ops.loadGroupDetail(groupId)`；本次通过扩展该方法的并发请求，把 preview 自然接入既有工作台流程。

### 4. 未重复造轮子的证明
- 已检查 `backend/domain/reporting/statistics-service.js`、`backend/routes/statistics.js`、`server.js`、`frontend/src/stores/report-ops-store.js`、`frontend/src/components/ReportSummaryPanel.vue`、`frontend/src/services/api.js`、`frontend/src/composables/use-report-operations.js`、`tests/backend/api/statistics-to-channel.int.test.js`、`frontend/src/composables/use-report-operations.test.js`。
- 确认仓内已具备统计聚合、WhatsApp service 注入、抽屉详情链路与测试基线；本轮只补“群组维度预览 + 管理页展示 + 回归测试”，没有新增平行统计系统或新页面。

### 5. 本地验证结果
- `node --experimental-vm-modules "C:/Users/LinHome/Documents/Github/awcaio/node_modules/jest/bin/jest.js" --runInBand --config "C:/Users/LinHome/Documents/Github/awcaio/jest.config.js" tests/backend/api/statistics-to-channel.int.test.js` ✅ 通过（8/8）
- `node "C:/Users/LinHome/Documents/Github/awcaio/frontend/node_modules/vitest/vitest.mjs" run "C:/Users/LinHome/Documents/Github/awcaio/frontend/src/composables/use-report-operations.test.js"` ✅ 通过（3/3）
- `node "C:/Users/LinHome/Documents/Github/awcaio/frontend/node_modules/vite/bin/vite.js" build` ✅ 通过
- 额外修复：前端 Vitest 初次失败是 `vi.mock()` 工厂引用顶层变量导致 hoist 初始化错误；已改为 `vi.hoisted()` 固定 mock 实例后恢复通过。
- 验证命令备注：后端 Jest 必须按项目既有 ESM 方式带 `--experimental-vm-modules` 运行；此前直接省略该参数的失败属于命令使用错误，不是业务实现缺陷。

## 提交前补充修正 - statistics-preview-workbench
时间：2026-03-14 21:39:18 +0800

### 1. 本轮补充修正
- `frontend/src/composables/use-report-operations.js`
  - 将统计预览改为详情加载的弱依赖：`loadStatisticsPreview(groupId)` 失败时不再中断 `messages / records / autoRecords` 主详情加载，而是回写 `statisticsPreview: null` 与 `statisticsPreviewError`。
- `frontend/src/components/report/ReportGroupDetailDrawer.vue`
  - 新增 `statisticsPreviewError` 展示分支；当预览接口失败时，抽屉仍保留主详情，仅在预览区显示错误提示。
  - 删除未使用的 `users` prop。
- `frontend/src/components/ReportSummaryPanel.vue`
  - 删除传给抽屉的无用 `:users="users"`，清理 IDE hint。
- `frontend/src/composables/use-report-operations.test.js`
  - 将 preview 失败用例改为断言“主详情保留 + `statisticsPreviewError` 写入”，与最新降级策略保持一致。
- `server.js`
  - 删除未使用导入 `requireAuthBearer`。
  - 删除未使用 metrics 导入 `businessUserGauge`、`cronJobCounter`。
  - 将 SPA 回退路由未使用参数改为 `_req`。

### 2. 本轮补充验证
- `npm run test:backend -- tests/backend/api/statistics-to-channel.int.test.js` ✅ 通过（8/8）
- `npm --prefix frontend run test -- src/composables/use-report-operations.test.js` ✅ 通过（3/3）
- `npm --prefix frontend run build` ✅ 通过

### 3. 额外备注
- 后端 Jest 运行时出现 `jest-haste-map` 对 `.claude/worktrees/*` 的同名 `package.json` 冲突警告，但定向测试仍已正常通过；这属于当前仓内临时 worktree 噪音，不影响本轮功能结论。

## 复用收口补充修正 - statistics-preview-workbench
时间：2026-03-14 21:57:09 +0800

### 1. 本轮补充目标
- 消除 `backend/routes/statistics.js` 与 `api/whatsapp-enhanced.js` 中重复的“group members live/cache -> snapshot 回退逻辑”。
- 继续保持统计预览接口与真实发送链路使用同一成员来源顺序，避免后续再次漂移。

### 2. 额外比对的相似实现
- `backend/routes/statistics.js`
  - 原有 `resolveGroupMembersForPreview()` 已包含 `getWhatsAppService().getGroupMembers(..., { allowCache: true }) -> db.getGroupMemberSnapshot(groupId)` 顺序。
- `api/whatsapp-enhanced.js`
  - 原 `generateAndSendStatistic()` 内联调用 `this.getGroupMembers(...).catch(() => db.getGroupMemberSnapshot(...))`，与预览路由重复。
- `api/whatsapp-api.js`
  - `/groups/:groupId/members` 与 `/groups/:groupId/members/:jid/mark-devotional` 也沿用“在线优先，离线回退 snapshot”的同类口径，证明仓内已有统一成员来源约束。

### 3. 本轮补充修正
- 新增共享 helper：`backend/services/whatsapp/group-members.js`
  - 抽取 `resolvePreferredGroupMemberSnapshot({ groupId, db, service, getWhatsAppService })`，统一返回：
    - `snapshot`
    - `source`
    - `groupMembers`
- `backend/routes/statistics.js`
  - 删除本地 `resolveGroupMembersForPreview()`，改为直接复用共享 helper。
- `api/whatsapp-enhanced.js`
  - `generateAndSendStatistic()` 改为复用共享 helper，而不是继续手写 `getGroupMembers(...).catch(() => db.getGroupMemberSnapshot(...))`。
- 新增回归测试：`tests/backend/services/whatsapp/group-members.test.js`
  - 覆盖：
    - service 实例可用时优先 live-or-cache；
    - `getWhatsAppService()` 可用但成员读取失败时回退 db snapshot；
    - 两者都不可用时返回 empty。

### 4. 本轮补充验证
- `npm run test:backend -- tests/backend/services/whatsapp/group-members.test.js tests/backend/api/statistics-to-channel.int.test.js` ✅ 通过（11/11）

### 5. 结果
- 统计预览接口与真实发送链路现在共用同一个群成员来源解析 helper。
- 后续如果要调整 live/cache/snapshot 顺序，只需要改一处即可，避免前后端口径再次分叉。

## 编码前检查 - contact-sync-monitored-groups
时间：2026-03-15 19:57:51 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-contact-sync-monitored-groups.md`
- 本轮任务目标：修复联系人同步后仍显示纯数字姓名 / WhatsApp ID，以及主页与 report 工作台未严格按 `monitoredGroups` 收口的问题。
- 当前可复用组件：
  - `backend/routes/contacts.js`：已有 `/sync` 联系人落库编排与 `pushNameCache` 注入。
  - `api/whatsapp-enhanced.js`：已有 `pushNameCache`、`_buildParticipantNameMap()`、`getContacts()`、`saveContactsAndGroups()` 多源补名链路。
  - `frontend/src/stores/user-store.js`：已有 `fetchGroupTabs()`、`activeGroupId`、`groupColors` 状态。
  - `frontend/src/components/ReportSummaryPanel.vue`：已有 `ops.loadGroups()`、`store.setPinnedGroupIds()`、`ops.loadOverview()` 工作台刷新链路。
  - `frontend/src/stores/report-ops-store.js`：已有 pinned groups 的 `localStorage` 持久化。
- 将遵循命名约定：继续使用 `load*` / `fetch*` / `handle*` / `set*` 风格，不新增独立服务层。
- 将遵循代码风格：ESM、Vue 组合式 API、2 空格缩进、简体中文提示、最小化改动。
- 确认不重复造轮子，证明：已检查 `backend/routes/contacts.js`、`api/whatsapp-enhanced.js`、`frontend/src/stores/user-store.js`、`frontend/src/components/ReportSummaryPanel.vue`、`frontend/src/composables/use-report-operations.js`、`frontend/src/stores/report-ops-store.js`、`frontend/src/services/api.js`，确认现有链路已具备联系人同步、群组加载与前端状态管理能力，本轮只做字段兼容与白名单收口。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本轮继续使用 `Read/Edit/Write/Grep/Glob/Bash` 完成等效检索、验证与留痕。

## 编码后声明 - contact-sync-monitored-groups
时间：2026-03-15 19:57:51 +0800

### 1. 复用了以下既有组件
- `backend/routes/contacts.js`：继续沿用 `/sync` 的联系人更新 / 新建分支，仅补齐 `wa.pushName` / `wa.pushname` 兼容，不改动既有落库结构。
- `api/whatsapp-enhanced.js`：继续复用 `pushNameCache`、`_buildParticipantNameMap()`、store/internalContacts/groupChats 三层联系人来源，只补齐各分支对 `pushname` 的读取。
- `frontend/src/stores/user-store.js`：沿用既有 `fetchGroupTabs()`、`activeGroupId` 状态，增加按 `getAutoCheckinConfig()` 的二次过滤，而不是新开第二套 tabs store。
- `frontend/src/components/ReportSummaryPanel.vue`：沿用既有 `ops.loadGroups()`、`store.setPinnedGroupIds()`、`ops.loadOverview()` 链路，仅补 `allGroups` 与 `applyMonitoredGroups()` 收口逻辑。

### 2. 遵循了以下项目约定
- 命名约定：继续使用 `normalizeGroupIds`、`applyMonitoredGroups`、`fetchGroupTabs`、`handlePinnedChange` 这类直白命名。
- 代码风格：保持 ESM、Vue 组合式 API、2 空格缩进、简体中文提示与最小范围修改。
- 文件组织：后端联系人修复收口在 `api/whatsapp-enhanced.js` / `backend/routes/contacts.js`，前端群组收口集中在 `frontend/src/stores/user-store.js` / `frontend/src/components/ReportSummaryPanel.vue`，未扩散到无关模块。

### 3. 对比了以下相似实现
- `api/whatsapp-enhanced.js:265-320`：联系人事件侧原本只在 `contacts.set` 的一个分支兼容 `pushname`；本次对 `contacts.update` 以及 internalContacts 导出链路同步补齐，避免线上仍走漏网分支。
- `api/whatsapp-enhanced.js:2042-2147`：`getContacts()` 已有多源姓名回填模式；本次保持该模式不变，只把 `contact.pushname` 纳入原始姓名优先级。
- `frontend/src/stores/user-store.js:33-77`：主页 tabs 仍以 `/group-tabs` 为主来源；本次只是额外叠加 `monitoredGroups` 白名单过滤，不改动外层消费接口。
- `frontend/src/components/ReportSummaryPanel.vue:174-247`：report 工作台原来由 `/whatsapp/contacts` + `localStorage` 驱动；本次新增 `allGroups` 回退和 `monitoredGroups` 收口，避免展示漂移。

### 4. 未重复造轮子的证明
- 已检查 `backend/routes/contacts.js`、`api/whatsapp-enhanced.js`、`frontend/src/stores/user-store.js`、`frontend/src/components/ReportSummaryPanel.vue`、`frontend/src/composables/use-report-operations.js`、`frontend/src/stores/report-ops-store.js`、`frontend/src/services/api.js`。
- 确认仓内已具备联系人同步、群组加载、配置读取与 pinned groups 状态；本轮没有新建第二套联系人或群组模型，只补齐既有链路缺失字段与状态收口。

### 5. 本地验证结果
- 已执行：`npm test`
- 结果：后端 17 个测试套件 / 136 个测试全部通过；前端 3 个测试文件 / 20 个测试全部通过。
- 已执行：`npm run build`
- 结果：前端 Vite 生产构建通过。
- 补充审查：本地人工审查发现并修正两处遗漏：
  - `api/whatsapp-enhanced.js` 的 `contacts.update` 和 `internalContacts` 导出分支此前仍漏掉 `pushname`；
  - `frontend/src/components/ReportSummaryPanel.vue` 的 `applyMonitoredGroups()` 在空 `monitoredGroups` 时需要回退 `allGroups`，避免状态残留。
- Codex 审查脚本：两次执行 `npm run review:codex:new` 均未在预期时间内返回有效 JSON 结果，未满足 `success / SESSION_ID / agent_messages` 校验，按项目规则已停止等待并改用本地人工审查兜底。

## 编码前检查 - contact-link-visibility-refresh
时间：2026-03-15 21:14:48 +0800

- 已查阅上下文摘要文件：`.claude/context-summary-contact-link-visibility-refresh.md`
- 本轮任务目标：补强联系人管理页的“关联可见性 + 改名后主页实时刷新 + 统计群组刷新闭环”，并把主页/report 的群组展示严格收口到 `monitoredGroups`。
- 当前可复用组件：
  - `frontend/src/components/ContactsManagementPanel.vue`：现有联系人编辑、关联和统计群组设置入口。
  - `frontend/src/stores/user-store.js`：主页用户、群组标签、群组颜色的统一刷新入口。
  - `frontend/src/components/ReportSummaryPanel.vue`：运营台群组白名单收口与 pinned groups 更新链路。
  - `backend/routes/statistics.js`：`/group-tabs` 聚合接口，可直接作为后端白名单收口点。
  - `tests/backend/api/statistics-to-channel.int.test.js`、`frontend/src/composables/use-report-operations.test.js`、`frontend/src/services/api.test.js`：现有后端/前端测试基线。
- 将遵循命名约定：继续使用 `load*` / `fetch*` / `refresh*` / `resolve*` / `set*` 风格，不新增额外服务层。
- 将遵循代码风格：ESM、Vue 组合式 API、2 空格缩进、简体中文提示、最小必要改动。
- 确认不重复造轮子，证明：已检查 `frontend/src/components/ContactsManagementPanel.vue`、`frontend/src/stores/user-store.js`、`frontend/src/components/ReportSummaryPanel.vue`、`backend/routes/statistics.js`、`tests/backend/api/statistics-to-channel.int.test.js`、`frontend/src/composables/use-report-operations.test.js`，确认现有联系人与群组状态链路已足够，本轮只做刷新闭环、展示增强与严格白名单收口。
- 工具说明：仓内未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code` 等指令级工具，本轮继续使用 `Read/Edit/Write/Grep/Glob/Bash/TodoWrite` 完成等效检索、验证与留痕。

## 编码后声明 - contact-link-visibility-refresh
时间：2026-03-15 21:14:48 +0800

### 1. 复用了以下既有组件
- `frontend/src/components/ContactsManagementPanel.vue`：继续沿用现有联系人分页、编辑、关联与反馈提示结构，仅补 `refreshUserMappings()` 与更清晰的关联展示，不新开页面。
- `frontend/src/stores/user-store.js`：继续复用 `fetchUsers()` / `fetchGroupTabs()` 作为主页用户卡与群组标签的唯一刷新入口。
- `frontend/src/components/ReportSummaryPanel.vue`：继续复用 `applyMonitoredGroups()` 与 `store.setPinnedGroupIds()`，但将空 `monitoredGroups` 行为收紧为清空而非回退全量群组。
- `backend/routes/statistics.js`：继续以 `/group-tabs` 为主页群组标签唯一后端来源，仅补严格的 `monitoredGroups` 白名单收口与 `groupColors` 过滤。

### 2. 遵循了以下项目约定
- 命名约定：新增/调整方法继续使用 `refreshUserMappings`、`resolveLinkedUsers`、`resolveGroupName`、`setPrimaryGroup`、`fetchGroupTabs` 等直白命名。
- 代码风格：保持 Vue 组合式 API、ESM、2 空格缩进与简体中文提示，未引入额外抽象层。
- 文件组织：联系人展示与刷新闭环集中在 `ContactsManagementPanel.vue`，主页群组状态集中在 `user-store.js`，运营台收口集中在 `ReportSummaryPanel.vue`，后端白名单边界集中在 `statistics.js`，验证集中在既有测试文件与新增 store 测试。

### 3. 对比了以下相似实现
- `frontend/src/components/ContactsManagementPanel.vue` 原逻辑：保存联系人、关联用户、设置统计群组后只刷新当前列表或局部状态；本次统一改为回刷 `loadContacts()`、`loadLinkableUsers()` 与 `userStore.fetchUsers()`，保证主页用户卡和群组映射同步更新。
- `frontend/src/stores/user-store.js` 原逻辑：虽然已按 `monitoredGroups` 二次过滤，但缺少对应单测；本次新增 `user-store.test.js` 固化“空配置清空状态”和“白名单过滤映射/颜色”的预期。
- `frontend/src/components/ReportSummaryPanel.vue` 旧修复：此前一度把空 `monitoredGroups` 回退为 `allGroups`；本次按用户最新口径收紧为清空展示，避免继续出现第 4 个群组。
- `backend/routes/statistics.js` 原逻辑：空 `monitoredGroups` 时会回退全量快照；本次改为返回空列表，并用集成测试锁定该契约。

### 4. 未重复造轮子的证明
- 已检查 `frontend/src/components/ContactsManagementPanel.vue`、`frontend/src/stores/user-store.js`、`frontend/src/components/ReportSummaryPanel.vue`、`backend/routes/statistics.js`、`tests/backend/api/statistics-to-channel.int.test.js`、`frontend/src/composables/use-report-operations.test.js`、`frontend/src/services/api.test.js`。
- 确认仓内已有联系人编辑、主页群组状态、运营台 pinned groups 与统计路由测试基线；本轮没有新建平行联系人模型或第二套群组状态系统，只是在既有链路上补齐可见性、刷新闭环与回归测试。

### 5. 本地验证结果
- 已执行：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/statistics-to-channel.int.test.js`
- 结果：1 个测试套件通过，14 个测试全部通过；新增 `/api/group-tabs` 两条回归用例通过。
- 已执行：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run test`
- 结果：4 个测试文件通过，22 个测试全部通过；新增 `frontend/src/stores/user-store.test.js` 2 条用例通过。
- 已执行：`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run build`
- 结果：前端 Vite 生产构建通过，`ContactsManagementPanel.vue` 与 `ReportSummaryPanel.vue` 最新模板/脚本/样式可正常编译。

## 编码前检查 - admin-page-redesign
时间：2026-04-05 00:03:03

- 已查阅上下文摘要文件：`.claude/context-summary-admin-page-redesign.md`
- 本轮任务目标：重做 `/lh` 管理页壳层与导航，在不改动四个业务面板逻辑的前提下，补齐桌面侧边导航、移动底部导航、`section` query 深链、`localStorage` 分区记忆和可访问性焦点管理。
- 当前可复用组件：
  - `frontend/src/views/AdminPage.vue`：现有认证壳层 + `KeepAlive` 动态组件切换。
  - `frontend/src/components/ReportSummaryPanel.vue`：`onActivated` 软刷新依赖 `KeepAlive`。
  - `frontend/src/components/MessageSenderPanel.vue`：内部大量 `position: fixed` 弹层，可作为布局不裁切约束证据。
  - `frontend/src/stores/auth-store.js`：`restoreSession()` / `login()` / `isAuthenticated` 登录态入口。
  - `frontend/src/components/ReportSummaryPanel.test.js`：Vitest + `mount()` + `localStorage` mock 测试风格基线。
- 将遵循命名约定：继续使用 `report/message/contacts/devotional` 作为 section key；JS 保持 camelCase；Vue 页面继续使用 `<script setup>`。
- 将遵循代码风格：Vue 组合式 API、2 空格缩进、`scoped` 样式、简体中文界面文案、最小改动范围。
- 确认不重复造轮子，证明：已检查 `frontend/src/views/AdminPage.vue`、`frontend/src/App.vue`、`frontend/src/router/index.js`、`frontend/src/components/ReportSummaryPanel.vue`、`frontend/src/components/MessageSenderPanel.vue`、`frontend/src/components/ReportSummaryPanel.test.js`，确认现有仓内已具备认证壳层、动态面板、`KeepAlive` 生命周期、固定弹层模式与 Vitest 测试基线，本轮只做前端壳层收口与对应页面测试。
- 工具说明：当前环境未提供 `sequential-thinking`、`desktop-commander`、`context7`、`github.search_code`、`mcp__ace-tool__search_context`，本轮已使用 `Glob` / `Grep` / `Read` 完成等效检索，并在上下文摘要中留痕。

## 编码后声明 - admin-page-redesign
时间：2026-04-05 01:28:20

### 1. 复用了以下既有组件
- `frontend/src/views/AdminPage.vue`：沿用现有“认证壳层 + 动态组件 + KeepAlive”的组织方式，仅重做导航与布局。
- `frontend/src/components/ReportSummaryPanel.vue`：保持 `<KeepAlive><component :is>`，不触碰 `onActivated` 软刷新语义。
- `frontend/src/components/MessageSenderPanel.vue`：不改其内部 `position: fixed` 弹层逻辑；父层避免 `overflow/transform` 裁切。
- `frontend/src/stores/auth-store.js`：继续使用 `restoreSession()` / `login()` / `isAuthenticated`。

### 2. 遵循了以下项目约定
- 命名约定：section key 使用 `report/message/contacts/devotional`；JS camelCase；Vue `<script setup>`。
- 代码风格：2 空格缩进、`scoped` 样式、简体中文界面文案、最小改动范围。
- 文件组织：壳层落在 `frontend/src/views/AdminPage.vue`，测试落在 `frontend/src/views/AdminPage.test.js`。

### 3. 对比了以下相似实现
- 旧 `AdminPage.vue`：原为顶部 tablist；本次改为桌面侧边栏 + 移动底部导航，但仍保留 KeepAlive 动态组件切换。
- `frontend/src/App.vue`：仍按 route name `admin` 走 standalone 布局；本次未引入嵌套路由，避免破坏现有判断。
- `frontend/src/components/ReportSummaryPanel.test.js`：测试风格沿用 Vitest + mount + 全量 stub + localStorage mock。

### 4. 未重复造轮子的证明
- 已检查并复用现有认证壳层、动态面板与 KeepAlive 语义；未新建第二套路由/布局系统。

### 5. 本地验证结果
- 前端单测（定向）：`npm --prefix frontend test -- src/views/AdminPage.test.js` ✅ 通过（1 文件 / 6 用例）
- 前端构建：`npm --prefix frontend run build` ✅ 通过

### 6. 多模型审计摘要
- Codex：修复前指出 2 个中等问题（未认证 skip-link、移动端键盘导航缺失）；已修复后复审评分 91/100，结论 PASS。
- Gemini：评分 92/100，结论 PASS；补充建议关注二级文案对比度与可见焦点样式（可选优化，不阻断）。

### 7. 可重复手工验证清单
1. `/lh` 默认进入报告。
2. `/lh?section=contacts` 可直达联系人管理。
3. 切到 message 后刷新页面仍停留在 message。
4. 浏览器前进/后退：分区随 URL 变化。
5. 报表抽屉/弹窗、消息发送的弹窗不被外层布局裁切。
6. 移动端底部切换栏不遮挡主要内容（已预留 padding-bottom）。

## 验证报告 - admin-page-redesign
时间：2026-04-05 01:28:20

- 需求匹配：已实现桌面侧边导航 + 移动底部导航 + 深链 + 记忆 + 焦点管理，且不触碰四个业务面板逻辑。
- 回归风险：保持 KeepAlive 动态组件切换，副作用主要局限在管理页壳层。
- 已知可选改进：可按需提升 `#64748b` 次级文字对比度与焦点可见性（非阻断）。

综合结论：通过（可交付）。

记住：若未来需要进一步增强回归保护，建议补一条 KeepAlive 实例不卸载的测试用例。

## 编码与验证记录 - devotional-p1-remediation
时间：2026-07-28 16:24:00 +0800

- 目标：完成属灵书籍删除归档、预览同源、脚标精确剥离 3 项 P1 整改。
- 复用的现有模式：`runDevotionalMutation` + `applyAtomicWritesWithRollback` 串行原子变更；`getSaintCalendar(..., { forSend: true })` 真实发送渲染；组件内 request sequence 过期响应防护；Jest/Supertest 与 Vitest 既有测试结构。
- 实施：删除前复制现存内容文件到唯一回收目录，仅返回相对归档路径；新增管理员草稿预览端点并移除前端复刻渲染器；保存最多 20 个历史脚标模板，只对已知渲染结果做末段精确剥离。
- 定向验证：后端 2 套件/150 用例通过；前端组件 30 用例通过。
- 全量验证：`npm run test:ci` 通过；后端 74 套件/972 用例/3 快照，前端 28 文件/229 用例，构建成功。
- 工具说明：当前环境未提供 `fast-context`、`sequential-thinking`、`shrimp-task-manager`、`desktop-commander`、`context7` 与 `github.search_code`；使用精确 `rg`、分段阅读、仓库历史与现有测试完成等价本地检索，本任务未引入新库，无需外部 API 文档。
