## 项目上下文摘要（前端 daily 共享广播群组管理）
生成时间：2026-03-10 23:45:01 +0800

### 1. 相似实现分析
- **实现1**: frontend/src/components/MessageSenderPanel.vue:86-124
  - 模式：在“定时任务管理”区域通过 `section-header + controls + list` 组织管理 UI。
  - 可复用：同一块区域里的刷新按钮、任务列表卡片、状态提示。
  - 需注意：这里已经展示共享群组提示，新增入口应靠近该区域，避免管理员来回切换。

- **实现2**: frontend/src/components/MessageSenderPanel.vue:152-176
  - 模式：通过 `count-badge`、`recipients-tags`、删除按钮展示接收者标签列表。
  - 可复用：标签列表视觉样式、删除按钮交互、共享群组提示文案风格。
  - 需注意：当前编辑器对 `broadcastGroup` 任务只展示成员，不能直接维护成员，本轮正好补齐这个缺口。

- **实现3**: frontend/src/composables/use-message-sender.js:321-438
  - 模式：由 composable 统一拉取 `/scheduled-messages`，保存后再刷新 `scheduledMessages` 与 `broadcastGroups`。
  - 可复用：`loadScheduledMessages()`、`buildSchedulePayload()`、统一 `getAuthHeaders()` 请求头。
  - 需注意：共享群组成员变更后也必须复用同一刷新链路，否则前端计数会再次不一致。

### 2. 项目约定
- **命名约定**: 继续使用 `load*` / `save*` / `add*` / `remove*` / `get*` 风格。
- **文件组织**: 页面交互留在 `MessageSenderPanel.vue`，接口调用与共享状态留在 `use-message-sender.js`。
- **导入顺序**: 先 Vue，再本地 composable / service。
- **代码风格**: 2 空格缩进，组合式 API，简体中文提示文案，最小化改动。

### 3. 可复用组件清单
- `frontend/src/composables/use-message-sender.js`：定时任务加载与共享组状态。
- `frontend/src/components/MessageSenderPanel.vue`：任务区块、标签列表、按钮样式。
- `api/scheduled-messages-routes.js`：`broadcast-group-members` 增删接口。
- `frontend/src/composables/use-message-sender.test.js`：前端辅助函数测试基线。

### 4. 测试策略
- **测试框架**: Vitest
- **测试模式**: 以 composable/helper 单测为主，随后跑前端 build 兜底。
- **参考文件**: frontend/src/composables/use-message-sender.test.js
- **覆盖要求**: 共享组成员展示正确、成员增删后刷新列表、缺省 daily 组返回空数组时 UI 仍可安全渲染。

### 5. 依赖和集成点
- **外部依赖**: Vue 3、Vite、Vitest
- **内部依赖**: `getAuthHeaders()`、`/api/scheduled-messages`、`broadcastGroups.daily`
- **集成方式**: 面板操作 → composable 调接口增删成员 → `loadScheduledMessages()` 回刷 → 任务计数与编辑器展示同步更新
- **配置来源**: `data/scheduled-messages.json` 由后端路由读写

### 6. 技术选型理由
- **为什么用这个方案**: 共享组成员管理属于定时任务上下文的一部分，直接放在当前管理页最接近管理员操作路径；同时复用现有后端接口，避免重复接口与状态源。
- **优势**: 无需新增页面；改完成员后列表计数立即同步；每日读经/圣徒日历继续共享同一群组源。
- **劣势和风险**: 需要小心避免让共享组任务和直接 `recipients` 任务的交互混淆；必须保证新增成员时去重与空值校验。

### 7. 关键风险点
- **并发问题**: 多管理员同时编辑共享组仍然以最后一次保存为准，需要每次操作后立即刷新。
- **边界条件**: `daily` 不存在、重复添加同一群组、输入空字符串、群组列表未加载完成。
- **性能瓶颈**: 每次增删后重新拉一次 `/scheduled-messages`，但配置量很小，可接受。
- **安全考虑**: 仅复用现有管理员鉴权与前端认证头，不扩展额外权限逻辑。
