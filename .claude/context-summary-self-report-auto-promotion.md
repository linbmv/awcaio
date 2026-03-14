## 项目上下文摘要（self-report-auto-promotion）
生成时间：2026-03-14 00:41:57 +0800

### 1. 相似实现分析
- **实现1**: [backend/checkin-detector.js:272-485](backend/checkin-detector.js#L272-L485)
  - 模式：`resolveUser()` 只负责“查找”，`extractCheckinEvents()` 负责逐行拆事件，`detectAndSave()` 负责统一编排摄取。
  - 可复用：`resolveUser()`、`extractCheckinEvents()`、`detectAndSave()`、`normalizeJid()`。
  - 需注意：当前 `userMap` 是调用方传入的静态快照；若运行中新增用户，需要显式刷新或原地补写映射。

- **实现2**: [backend/local-db.js:2041-2114](backend/local-db.js#L2041-L2114)
  - 模式：仓储层提供幂等“升格/标记” helper，由上层路由或服务复用。
  - 可复用：`getUserByWhatsappContactId()`、`createOrPromoteDevotionalUser()`、`markUserAsDevotional()`。
  - 需注意：`createOrPromoteDevotionalUser()` 已会按 JID/手机号复用现有用户并写入 `isDevotionalUser` 与证据字段，适合作为自动升级唯一入口。

- **实现3**: [backend/auto-checkin-service.js:174-239](backend/auto-checkin-service.js#L174-L239)
  - 模式：批量自动打卡先构建一次 `userMap`，再顺序调用 `checkinDetector.detectAndSave()`。
  - 可复用：`processGroupIncrementalMessages()` 的增量消息编排。
  - 需注意：若第一条消息自动建了新用户，后续消息仍共用旧 `userMap`，所以检测器侧必须补写映射，或服务侧在成功后刷新内存关联。

- **实现4**: [api/whatsapp-enhanced.js:589-656](api/whatsapp-enhanced.js#L589-L656)
  - 模式：实时消息入口按消息即时构建 `messageObj`、读取配置、构建 `userMap`，然后复用 `detectAndSave()`。
  - 可复用：实时自动打卡入口与成功后的补充手机号逻辑。
  - 需注意：实时链路不会预先刷新整批 `userMap`，但成功后应尽量刷新 WhatsApp 内存映射，避免 mention/关联滞后。

- **实现5**: [api/whatsapp-api.js:1086-1144](api/whatsapp-api.js#L1086-L1144)
  - 模式：管理员手动检测从存量消息逐条调用 `detectAndSave()`，同样复用统一检测器。
  - 可复用：历史消息重放仍走统一检测器，因此自动升级逻辑放在 `detectAndSave()` 可同时覆盖实时、批量、手动三条链路。
  - 需注意：该路由同样传入共享 `userMap`，需要依赖检测器侧原地补写映射。

### 2. 项目约定
- **命名约定**: 后端 helper 优先使用 `resolve*` / `build*` / `collect*` / `maybe*`；仓储继续使用 `get*` / `create*` / `mark*` / `list*`。
- **文件组织**: 自动打卡检测编排留在 `backend/checkin-detector.js`；批量链路调整留在 `backend/auto-checkin-service.js`；仓储能力留在 `backend/local-db.js`；测试优先落在既有 `tests/backend/db/checkin-detector.test.js` 与 `tests/backend/whatsapp/auto-checkin-service.test.js`。
- **代码风格**: ESM、2 空格缩进、简体中文日志/测试描述、最小化改动、优先复用已有 helper。

### 3. 可复用组件清单
- [backend/checkin-detector.js](backend/checkin-detector.js): `resolveUser()`、`extractCheckinEvents()`、`detectAndSave()`。
- [backend/local-db.js](backend/local-db.js): `createOrPromoteDevotionalUser()`、`getGroupMemberSnapshot()`。
- [api/_lib/user-mapping.js](api/_lib/user-mapping.js): `normalizeJid()`、`buildUserLookupMap()`。
- [backend/auto-checkin-service.js](backend/auto-checkin-service.js): `processGroupIncrementalMessages()`。
- [api/whatsapp-enhanced.js](api/whatsapp-enhanced.js): `applyAutoCheckin()`、`linkReadingUser()`。

### 4. 测试策略
- **测试框架**: Jest ESM。
- **测试模式**:
  - `tests/backend/db/checkin-detector.test.js`：直接验证检测器规则、事件提取与自动升级行为。
  - `tests/backend/whatsapp/auto-checkin-service.test.js`：通过 mock `detectAndSave()` 验证批量链路的聚合与副作用。
- **覆盖要求**:
  - self-report 未命中旧用户时自动升级为读经用户；
  - proxy/代打卡不触发自动升级；
  - 同一批次共享 `userMap` 能复用新建用户；
  - 批量链路在自动升级后刷新 WhatsApp 内存映射。

### 5. 依赖和集成点
- **内部依赖**:
  - `detectAndSave()` -> `ingestWhatsAppCheckinEvent()` 完成入库与状态聚合。
  - `detectAndSave()` -> `db.createOrPromoteDevotionalUser()` 完成自动升级。
  - `processGroupIncrementalMessages()` / `applyAutoCheckin()` -> `detectAndSave()` 共享同一检测器。
- **数据来源**:
  - sender JID：消息 `from.id`。
  - 群成员快照：`db.getGroupMemberSnapshot(groupId)`。
  - JID 观测：`db.listUserJids()` / `db.upsertUserJid()`。
- **运行时映射**:
  - `userMap` 是当前批次内的查找缓存；
  - `enhancedWhatsAppService.linkReadingUser()` 负责刷新运行时映射管理器。

### 6. 技术选型理由
- **为什么把自动升级放进 `detectAndSave()`**: 这是实时、批量、手动检测三条链路的统一编排点，最少改动即可全链路生效。
- **为什么不改 `resolveUser()`**: `resolveUser()` 只负责查找；把建人逻辑塞进去会把“查找”和“副作用”耦合，且会污染 proxy 模糊匹配语义。
- **为什么要补写 `userMap`**: `processGroupIncrementalMessages()` 与 `/auto-checkin/detect` 都会复用静态 `userMap`；若不补写，后续消息仍会把同一发送者当成陌生人。

### 7. 关键风险点
- **误升级风险**: 只能在 `mode === 'self'`、有 `senderJid`、来自监控群时触发；proxy 模式绝不能自动建人。
- **映射滞后**: 仅写数据库不足以覆盖当前批次与运行时 mention，需同步补写 `userMap`，并在批量/实时链路尽量调用 `linkReadingUser()`。
- **仓储暴露不足**: 当前 `upsertUserJid()` / `listUserJids()` 是具名导出，`db` 对象未直接暴露；若要在统一链路中复用，需要补到 `db` 方法面上。
- **验证重点**: 除成功路径外，必须验证 proxy 不升级、共享 map 连续命中，以及批量链路副作用不回归。
