## 项目上下文摘要（contact-sync-monitored-groups）
生成时间：2026-03-15 19:57:51 +0800

### 1. 相似实现分析
- **实现1**: [backend/routes/contacts.js](backend/routes/contacts.js)
  - 模式：联系人同步入口统一在 `/api/contacts/sync` 做数据归一化，再交给 `db.findContactByJid` / `db.updateContact` / `db.addContact` 落库。
  - 可复用：`getPushNameCache()` 注入、`isNumericName()` 判定、已有 `phones` 回填逻辑。
  - 需注意：姓名优先级必须与 WhatsApp service 返回字段保持一致，否则联系人列表与消息侧会出现不同名源。

- **实现2**: [api/whatsapp-enhanced.js](api/whatsapp-enhanced.js)
  - 模式：联系人姓名存在多来源聚合：`contacts.set / contacts.update` 事件采集、`pushNameCache` 持久化、`_buildParticipantNameMap()` 群成员回填、`getContacts()` / `saveContactsAndGroups()` 导出。
  - 可复用：`_isNumericName()`、`pushNameCache`、`_buildParticipantNameMap()`、store/internalContacts/groupChats 三层回退。
  - 需注意：`pushName` 与 `pushname` 字段大小写并不稳定，任何单点遗漏都会导致线上联系人继续回退为纯数字。

- **实现3**: [frontend/src/stores/user-store.js](frontend/src/stores/user-store.js)
  - 模式：主页群组 tabs 通过 `fetchUsers()` 后联动 `fetchGroupTabs()` 更新，状态集中在 Pinia store。
  - 可复用：`groupTabs` / `userGroupMap` / `groupColors` / `activeGroupId` 状态桶。
  - 需注意：后端 `/group-tabs` 与配置 `/whatsapp/auto-checkin/config` 不是同一来源时，前端必须做白名单二次过滤，避免 UI 泄漏未监控群组。

- **实现4**: [frontend/src/components/ReportSummaryPanel.vue](frontend/src/components/ReportSummaryPanel.vue)
  - 模式：report 工作台使用 `ops.loadGroups()` 拉取全部群组，再由 `store.pinnedGroupIds` 控制三张卡片。
  - 可复用：`normalizeGroupIds()`、`store.setPinnedGroupIds()`、`ops.loadOverview()` 刷新链路。
  - 需注意：`reportPinnedGroupIds` 来自 `localStorage`，如果不与 `monitoredGroups` 对齐，会出现运营台选 3 个但页面仍展示 4 个的漂移。

### 2. 项目约定
- **命名约定**: 后端使用 `build*Router`、`get*`、`load*`、`save*`；前端 store 使用 `fetch*` / `set*`，组件侧使用 `handle*`。
- **文件组织**: 后端路由在 `backend/routes/`，WhatsApp 运行时逻辑在 `api/whatsapp-enhanced.js`，前端状态在 `frontend/src/stores/`，report 域容器在 `frontend/src/components/ReportSummaryPanel.vue`。
- **代码风格**: ESM、Vue 组合式 API、2 空格缩进、中文提示、最小改动优先。

### 3. 可复用组件清单
- `backend/routes/contacts.js`：联系人同步与落库编排。
- `api/whatsapp-enhanced.js`：姓名聚合、联系人导出、pushName 缓存持久化。
- `frontend/src/stores/user-store.js`：主页群组标签状态与过滤。
- `frontend/src/stores/report-ops-store.js`：report pinned groups 与详情状态。
- `frontend/src/composables/use-report-operations.js`：群组加载与总览刷新链路。

### 4. 测试策略
- **测试框架**: 后端 Jest，前端 Vitest。
- **参考文件**:
  - `tests/backend/api/statistics-to-channel.int.test.js`
  - `frontend/src/composables/use-report-operations.test.js`
  - `frontend/src/services/api.test.js`
- **本轮验证方式**: 以全量 `npm test` 和前端 `npm run build` 作为回归验证，重点观察是否破坏既有 report / API 行为。

### 5. 依赖和集成点
- **后端配置源**: `/api/whatsapp/auto-checkin/config` 提供 `monitoredGroups`。
- **主页群组源**: `/api/group-tabs` 提供分组结果，但需要与配置交叉过滤。
- **report 群组源**: `/api/whatsapp/contacts` 提供所有 WhatsApp 群组，必须在前端再次按 `monitoredGroups` 收口。
- **姓名数据源**: WhatsApp contacts 对象字段 `name` / `notify` / `pushName` / `pushname` + `pushNameCache`。

### 6. 技术选型理由
- **为什么这样修**: 当前问题是多入口数据源不一致，不需要引入新模型；应在既有聚合点补齐字段兼容和白名单收口。
- **优势**: 改动小、与现有链路兼容、能直接覆盖线上最可能根因。
- **风险**: 主要是遗漏某个姓名字段来源，或前端过滤只在一个页面生效而另一个入口仍泄漏旧状态。

### 7. 关键风险点
- **状态残留**: `ReportSummaryPanel.vue` 若 `monitoredGroups` 为空时不回退 `allGroups`，可能残留旧过滤结果。
- **字段兼容**: `api/whatsapp-enhanced.js` 任一 store/internalContacts/contacts.update 分支遗漏 `pushname`，联系人仍会掉回数字名。
- **验证覆盖不足**: 现有自动化测试未直接覆盖本轮 bug 场景，只能依赖全量回归与后续线上部署验证。
