## 项目上下文摘要（manual-refresh-whatsapp-update）
生成时间：2026-03-11

### 1. 相似实现分析
- **实现1**: `frontend/src/composables/use-report-operations.js`
  - 模式：前端 `refreshGroup(groupId)` 负责串联刷新动作，最后回刷详情与总览。
  - 可复用：`loadGroupDetail(groupId)`、`loadOverview(store.pinnedGroupIds)`。
  - 需注意：当前只调用旧的 `/fetch-messages` 与 `/detect`，且没有校验响应是否成功，错误信息不够明确。

- **实现2**: `backend/auto-checkin-service.js`
  - 模式：`processGroupIncrementalMessages(groupId, options)` 已完整实现“拉消息 → 增量识别 → 返回统计”的闭环。
  - 可复用：`fetchAndSaveMessages(...)`、`processGroupIncrementalMessages(...)`、`resolveOperationalContext(...)`。
  - 需注意：这是当前最接近目标需求的既有链路，应优先复用，而不是在路由层重复写抓取与识别逻辑。

- **实现3**: `backend/services/whatsapp/connection-enhanced.js`
  - 模式：`ensureConnected(force, options)` + `releaseConnection(reasonOrLeaseId)` 管理按需连接与空闲断开。
  - 可复用：连接租约、连接状态读取、失败后错误透传。
  - 需注意：`ensureConnected(...)` 可能只把状态推进到 `qr_ready`，因此手动补跑接口需要对“仍未真正连接成功”的情况返回清晰提示。

- **实现4**: `api/whatsapp-api.js`
  - 模式：现有 `/auto-checkin/fetch-messages` 与 `/auto-checkin/detect` 是拆开的手动接口。
  - 可复用：参数校验、认证模式、统一 JSON 响应风格。
  - 需注意：`/fetch-messages` 当前要求 WhatsApp 先连好，不满足“点击更新时自动连接”的新需求。

### 2. 项目约定
- **命名约定**: 前端异步动作沿用 `load*` / `refresh*` / `rerun*`；后端路由保持 `success` / `error` / `message` 响应风格。
- **文件组织**: 前端跨组件异步动作集中在 `frontend/src/composables/use-report-operations.js`；WhatsApp 手动/配置类接口集中在 `api/whatsapp-api.js`。
- **导入顺序**: 先第三方，再本地模块；同层职责集中。
- **代码风格**: ESM、2 空格缩进、简体中文文案、最小化改动。

### 3. 可复用组件清单
- `backend/auto-checkin-service.js`: `processGroupIncrementalMessages(groupId, options)`
- `backend/services/whatsapp/connection-enhanced.js`: `ensureConnected(...)`、`releaseConnection(...)`
- `frontend/src/composables/use-report-operations.js`: `loadGroupDetail(...)`、`loadOverview(...)`
- `frontend/src/stores/report-ops-store.js`: `setLoading(...)`、`setError(...)`、`clearError(...)`

### 4. 测试策略
- **测试框架**: 后端 Jest + Supertest，前端 Vitest。
- **测试模式**: 路由集成测试 + 前端 composable 单测。
- **参考文件**: `tests/backend/api/checkin-routes.int.test.js`
- **覆盖要求**:
  - 未连接时点击更新会自动发起连接
  - 自动连接成功后会拉取消息并触发检测
  - 后端返回明确成功/失败信息
  - 前端在失败时抛出明确错误信息，并在成功后回刷详情/总览

### 5. 依赖和集成点
- **外部依赖**: 无新增第三方依赖。
- **内部依赖**:
  - `api/whatsapp-api.js` 调用 `connection-enhanced.js` 与 `auto-checkin-service.js`
  - `use-report-operations.js` 调用新的手动补跑接口
  - `ReportSummaryPanel.vue` / 详情抽屉继续消费 composable 与 store 状态
- **集成方式**: 前端单次请求触发后端闭环接口；后端复用现有自动打卡服务。
- **配置来源**: `db.getAutoCheckinConfig()` 与现有 JWT 认证头。

### 6. 技术选型理由
- **为什么用这个方案**: 直接复用 `processGroupIncrementalMessages(...)` 能保证业务日窗口、增量游标、检测逻辑与定时任务一致，风险最低。
- **优势**: 不重复造轮子；点击“刷新数据”即可完成真实闭环；能自然复用现有连接租约机制。
- **劣势和风险**: 若当前 WhatsApp 会话已失效，接口只能推进到扫码状态，前端需要把该失败原因明确告知用户。

### 7. 关键风险点
- **并发问题**: 同一群组连续点击刷新可能造成多次重复请求，需要沿用现有 `loadingState.refresh` 防重入。
- **边界条件**: `ensureConnected(...)` 返回时可能仍是 `qr_ready`；需要把它当作未就绪处理。
- **性能瓶颈**: 不应在前端串联多个旧接口再全量扫描；应一次请求完成增量抓取与识别。
- **安全考虑**: 继续沿用现有管理员鉴权，不新增旁路匿名接口。
