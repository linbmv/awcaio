## 项目上下文摘要（contact-link-visibility-refresh）
生成时间：2026-03-15 21:14:48 +0800

### 1. 相似实现分析
- **实现1**: `frontend/src/components/ContactsManagementPanel.vue`
  - 模式：联系人列表页统一承载“同步、编辑、关联、取消关联、统计群组设置”五类动作。
  - 可复用：`loadContacts()`、`loadLinkableUsers()`、`bestName()`、`resolveLinkedUserPrimaryGroupId()`。
  - 需注意：任何联系人编辑后的刷新都不能只更新当前表格，还要同步主页 `userStore`，否则用户卡名称与群组标签会滞后。

- **实现2**: `frontend/src/stores/user-store.js`
  - 模式：主页用户、群组 tabs、用户→群组映射、群组颜色都集中在 Pinia store，并由 `fetchUsers()` 末尾联动 `fetchGroupTabs()`。
  - 可复用：`fetchUsers()`、`fetchGroupTabs()`、`setActiveGroup()`。
  - 需注意：`/group-tabs` 与 `/whatsapp/auto-checkin/config` 不是同一来源，前端必须再次按 `monitoredGroups` 做白名单过滤。

- **实现3**: `frontend/src/components/ReportSummaryPanel.vue`
  - 模式：report 工作台先加载全量群组，再通过 `applyMonitoredGroups()` 与 `store.setPinnedGroupIds()` 收口为运营台视图。
  - 可复用：`normalizeGroupIds()`、`applyMonitoredGroups()`。
  - 需注意：当 `monitoredGroups` 为空时必须清空展示和 pinned groups，而不能回退 `allGroups`，否则会继续泄漏第 4 个群组。

- **实现4**: `backend/routes/statistics.js`
  - 模式：`/group-tabs` 负责给主页提供群组标签、用户群组映射与群组颜色。
  - 可复用：`buildStatisticsRouter(...)`、`monitoredGroups` 过滤、`primaryGroupId` 优先逻辑。
  - 需注意：后端如果在空配置下回退全量快照，前端再严格也只能被动兜底，因此后端必须同步收口。

### 2. 项目约定
- **命名约定**: 前端组件内使用 `load*` / `refresh*` / `resolve*` / `set*`；Pinia store 使用 `fetch*` / `set*`。
- **文件组织**: 联系人页面逻辑在 `frontend/src/components/ContactsManagementPanel.vue`，主页群组状态在 `frontend/src/stores/user-store.js`，report 收口逻辑在 `frontend/src/components/ReportSummaryPanel.vue`，后端标签接口在 `backend/routes/statistics.js`。
- **代码风格**: Vue 组合式 API、ESM、2 空格缩进、简体中文文案、最小必要改动。

### 3. 可复用组件清单
- `frontend/src/stores/user-store.js`：主页用户与群组状态统一刷新入口。
- `frontend/src/components/ContactsManagementPanel.vue`：联系人表格的编辑、关联、分页和反馈提示。
- `frontend/src/components/ReportSummaryPanel.vue`：运营台群组白名单收口逻辑。
- `tests/backend/api/statistics-to-channel.int.test.js`：统计路由集成测试基线。
- `frontend/src/composables/use-report-operations.test.js`：Vitest + Pinia mock 测试模式参考。

### 4. 测试策略
- **后端**: 在 `tests/backend/api/statistics-to-channel.int.test.js` 中补 `/api/group-tabs` 回归，覆盖“白名单过滤”和“空 monitoredGroups 不泄漏全量群组”。
- **前端**: 新增 `frontend/src/stores/user-store.test.js`，覆盖 `fetchGroupTabs()` 在空配置和白名单配置下的收口行为。
- **构建验证**: 运行 `npm --prefix frontend run build`，确认 `ContactsManagementPanel.vue` 与 `ReportSummaryPanel.vue` 的模板/脚本/样式可以通过编译。

### 5. 依赖和集成点
- **配置源**: `/api/whatsapp/auto-checkin/config` 提供 `monitoredGroups` 与 `groupColors`。
- **群组标签源**: `/api/group-tabs` 提供已聚合的 `groups`、`userGroupMap`、`groupColors`。
- **联系人刷新链路**: 联系人页面动作成功后需同时刷新 `loadContacts()`、`loadLinkableUsers()`、`userStore.fetchUsers()`。
- **主页展示链路**: `frontend/src/App.vue` 用户卡直接消费 `userStore.users` 与 `userStore.groupColors`。

### 6. 技术选型理由
- **为什么这样修**: 当前问题来自多个已有入口的状态不同步，不需要新建数据模型，只需要在既有刷新链路与群组白名单边界上收口。
- **优势**: 改动集中、风险可控，能同时解决“关联关系看不清”“改名后主页不刷新”“第 4 个群组残留”三个实际问题。
- **风险**: 联系人页面缺少组件级测试框架，本轮主要依赖 store 单测 + 路由集测 + 前端 build 兜底。

### 7. 关键风险点
- **状态竞态**: 联系人页保存后若只刷新当前列表不刷新 `userStore`，主页卡片与群组 tabs 会继续显示旧数据。
- **空配置泄漏**: 只要后端或 report 工作台任一侧继续在空 `monitoredGroups` 时回退全量群组，就会再次出现多余群组。
- **测试边界**: 当前没有 `@vue/test-utils`，因此联系人组件的 DOM 级交互只能通过构建与间接状态测试覆盖。
