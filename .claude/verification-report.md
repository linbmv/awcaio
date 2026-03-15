# 验证报告：self-report-auto-promotion

时间：2026-03-14 00:41:57 +0800

## 1. 变更目标
1. 把“普通用户自报读经完成后自动升级为读经用户”插入统一自动打卡检测链路。
2. 严格限制自动升级只对 `self-report` 生效，`proxy` / 代打卡不自动建人。
3. 自动升级成功后同步刷新当前批次共享 `userMap` 与 WhatsApp 运行时映射，避免后续消息和运行中关联滞后。

## 2. 本次改动范围
- 检测编排：`backend/checkin-detector.js`
- 仓储暴露：`backend/local-db.js`
- 批量自动打卡：`backend/auto-checkin-service.js`
- 实时 WhatsApp 入口：`api/whatsapp-enhanced.js`
- 手动检测入口：`api/whatsapp-api.js`
- 检测器测试：`tests/backend/db/checkin-detector.test.js`
- 批量链路测试：`tests/backend/whatsapp/auto-checkin-service.test.js`

## 3. 关键实现确认
1. `backend/checkin-detector.js`
   - `detectAndSave()` 在进入 `ingestWhatsAppCheckinEvent()` 前增加发送者 JID 观测记录与 self-report 自动升级编排。
   - 新增 `maybeAutoPromoteSelfCheckin()`，仅在 `event.mode === 'self'`、未命中旧用户、存在有效 sender JID 时触发。
   - 自动升级后会把新用户补写回共享 `userMap`，保证同一批次后续消息直接命中。
2. `backend/local-db.js`
   - 继续复用既有 `createOrPromoteDevotionalUser()` 作为唯一升格入口，不新增第二套建人逻辑。
   - 把 `upsertUserJid()` / `listUserJids()` 暴露到 `db` 对象上，便于统一检测链路复用发送者观测缓存。
3. `backend/auto-checkin-service.js` / `api/whatsapp-enhanced.js` / `api/whatsapp-api.js`
   - 三条入口统一通过 `detectAndSave(..., options)` 透传 `onAutoPromote`。
   - 自动升级成功后统一调用 `linkReadingUser(...)`，刷新 WhatsApp 运行时映射。
4. 自动升级证据
   - 优先复用群成员快照与发送者 JID 观测作为证据来源。
   - 升级来源固定写为 `self-checkin-auto`，标记者固定写为 `auto-checkin`。

## 4. 本地验证执行结果

### 4.1 检测器定向测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/checkin-detector.test.js`

结果：通过。
- 1 个测试套件通过，23 个测试全部通过。
- 新增覆盖点：
  - self-report 未命中旧用户时自动升级为读经用户；
  - proxy 代打卡不自动升级陌生用户；
  - 自动升级后补写共享 `userMap`，同一发送者后续消息同批次直接命中。

### 4.2 批量自动打卡链路测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/auto-checkin-service.test.js`

结果：通过。
- 1 个测试套件通过，5 个测试全部通过。
- 新增覆盖点：
  - `processGroupIncrementalMessages()` 在自动升级成功后会调用 `linkReadingUser(...)` 刷新 WhatsApp 内存映射。

### 4.3 路由回归测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/checkin-routes.int.test.js`

结果：通过。
- 1 个测试套件通过，17 个测试全部通过。
- 说明：自动升级改动未破坏既有群成员读取、同步与手工标记读经用户链路。

### 4.4 仓储回归测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/local-db.test.js`

结果：通过。
- 1 个测试套件通过，13 个测试全部通过。
- 说明：新增 `db.upsertUserJid()` / `db.listUserJids()` 暴露后，既有仓储行为未回归。

## 5. 风险与备注
- 本轮只完成“self-report 自动升级”闭环，尚未进入：
  - 历史消息自动标记；
  - 统计报告只 @ 未报告读经用户；
  - 前端“群成员管理”工作台。
- 当前自动升级严格依赖 self-report 语义；proxy / 模糊代报路径仍只记记录，不自动创建读经用户。
- 现有检测测试中仍会输出既有模糊匹配 `console.warn`，但不影响本轮测试通过与自动升级结论。

## 6. 结论
本轮目标已完成：普通用户在监控群内自报“读经完成”后，会在统一自动打卡检测链路中自动升级为读经用户；proxy 代打卡不会误升级；当前批次共享 `userMap` 与 WhatsApp 运行时映射都会同步刷新。相关定向测试与回归测试均已本地通过，可以继续进入下一阶段的“历史自动标记 / 统计提醒口径改造 / 前端群成员管理”工作。

---

# 验证附录：multi-group-reminder-contact-rules

时间：2026-03-14 15:25:40 +0800

## 1. 本次交付物
- 新增上下文摘要：`.claude/context-summary-multi-group-reminder-contact-rules.md`
- 新增规则文档：`.claude/03-多群组提醒与联系人维护规则.md`
- 追加操作留痕：`.claude/operations-log.md`

## 2. 需求匹配核对
本附录核对的目标是把用户已明确确认的业务规则正式沉淀为可执行文档，重点覆盖：
1. 管理员维护联系人主档（姓名、JID、电话号码、群组）；
2. 管理员审核读经用户（程序检测、手动标识）；
3. 群外已审核读经用户允许以文本 `@姓名` 出现在报告中，但不做真实 mention；
4. 后续若检测到明确 JID / 电话号码，需支持方便维护、更新与升级绑定。

核对结果：以上四项均已写入 `.claude/03-多群组提醒与联系人维护规则.md`，且已拆解为对象定义、唯一标识规则、管理员职责、提醒名单分流、群外用户规则与后续升级规则。

## 3. 代码证据核对
- `api/_lib/user-mapping.js`
  - 已核对 `normalizeJid()`、`normalizePhoneForMapping()`、`buildUserLookupMap()`；文档中“JID 为真实 mention 主标识、手机号为辅助唯一键”的规则与现有实现一致。
- `api/whatsapp-enhanced.js`
  - 已核对 `buildNamesAndMentionsForUsers()`；文档中“真实 mention 必须依赖当前群成员 roster”的规则与现有实现方向一致。
- `backend/local-db.js`
  - 已核对 `createOrPromoteDevotionalUser()`、`markUserAsDevotional()`；文档中“读经用户身份与 JID / 手机号绑定统一维护”的规则与现有仓储结构一致。
- `backend/domain/reporting/statistics-service.js`
  - 已核对当前仍按全量 `users` 聚合的统计实现；文档已明确把“先过滤已审核读经用户，再决定真实 mention 或文本 `@姓名`”列为后续强制要求。

## 4. 本地验证方式与结果
### 4.1 文档一致性自检
- 已通读 `.claude/03-多群组提醒与联系人维护规则.md`。
- 已确认文档覆盖：
  - 联系人主档维护责任；
  - 读经用户审核边界；
  - 普通用户忽略规则；
  - 文本 `@姓名` 与真实 mention 分流；
  - 后续 JID / 电话号码补齐升级规则。

结果：通过。

### 4.2 运行时代码一致性核对
- 已将规则文档逐条对照 `api/_lib/user-mapping.js`、`api/whatsapp-enhanced.js`、`backend/local-db.js`、`backend/domain/reporting/statistics-service.js` 的现有实现。

结果：通过。
- 说明：文档已准确反映当前已存在的数据模型与 mention 约束，并明确指出当前统计口径尚未完全收口到“只提醒已审核读经用户”。

### 4.3 自动化测试
- 本轮未改动运行时代码、接口或测试文件。
- 因此本轮不执行自动化测试，避免制造与实际变更范围不匹配的噪音验证。

结果：可接受。
- 原因：本次交付物仅为规则文档与留痕，验证重点应放在“需求覆盖是否完整、规则是否与现有代码证据一致”。

## 5. 风险与后续事项
- 当前规则文档已经明确：真实 mention 只应基于“明确 JID + 当前群成员 roster”。
- 但现有 `api/whatsapp-enhanced.js` 仍保留名字回退逻辑；后续实现自动提醒时，应按该文档继续收紧，避免误 @ 风险。
- 当前 `backend/domain/reporting/statistics-service.js` 仍未显式过滤 `isDevotionalUser`；后续实现自动提醒前，必须先完成提醒输入集改造。
- 当前文档已给出产品口径，但前端“群成员管理工作台”和后端“自动提醒 / 自动 @ 未读人员”实现尚未开始。

## 6. 结论
本轮文档目标已完成：多群组提醒与联系人维护的业务规则已被正式写成可追溯文档，并已与当前 JID/手机号映射、群成员 roster 过滤、读经用户仓储模型和统计基线完成一致性核对。可以基于该文档继续进入下一阶段的“自动提醒 / 自动 @ 未读人员 / 群成员管理工作台”实现。

---

# 验证附录：devotional-reminder-mentions

时间：2026-03-14 18:07:21 +0800

## 1. 变更目标
1. 把统计提醒口径从“全量 users 未读统计”收口为“只提醒已审核读经用户”。
2. 按“明确 JID + 当前群成员 roster 存在 => 真实 mention；否则只保留文本 `@姓名`”输出提醒名单。
3. 让 `/api/statistics-to-channel` 的默认发送链路避开 `sendText()` 的二次 @mention 解析，统一走 messaging helper 与增强服务。

## 2. 本次改动范围
- 统计领域层：`backend/domain/reporting/statistics-service.js`
- 统计发送路由：`backend/routes/statistics.js`
- WhatsApp 发送主链路：`api/whatsapp-enhanced.js`
- 新增单元测试：`tests/backend/domain/reporting/statistics-service.test.js`
- 更新集成测试：`tests/backend/api/statistics-to-channel.int.test.js`

## 3. 关键实现确认
1. `backend/domain/reporting/statistics-service.js`
   - 新增 `isDevotionalUser()`、`buildReminderRecipients()`、`buildGroupMemberJidSet()` 与 `renderStatisticsText()`，统一收口提醒输入集与文本渲染。
   - `buildStatistics()` 现在会返回 `reminderUsers`、`mentionableUsers`、`textOnlyUsers`，并保留既有 `summary` / `breakdown` 结构供 API 与发送链路复用。
2. `backend/routes/statistics.js`
   - `/statistics-to-channel` 默认改为调用 `sendStatistics({ groupId, customStats })`，不再在路由层自行 `buildStatistics(...).text` 后走 `sendText()`。
3. `api/whatsapp-enhanced.js`
   - `generateAndSendStatistic()` 改为基于 `db.getUsers()` + 当前群成员快照调用 `buildStatistics()`，并使用 `sendMessage(..., mentionedJids)` 精确控制真实 mention 列表。
4. 行为保护
   - `tests/backend/whatsapp/send-text.test.js` 继续证明 `sendText()` 会解析文本 `@mention`，因此本轮默认发送链路收口是必要且有效的。

## 4. 本地验证执行结果

### 4.1 统计服务单元测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/domain/reporting/statistics-service.test.js`

结果：通过。
- 1 个测试套件通过，4 个测试全部通过。
- 新增覆盖点：
  - 仅统计已审核读经用户，兼容旧用户 `isDevotionalUser` 缺省语义；
  - 群内成员输出真实 mention，群外成员保留文本 `@姓名`；
  - 无姓名时回退到 JID 本地部分或手机号；
  - 无提醒对象时返回空提醒文案。

### 4.2 统计发送路由集成测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/statistics-to-channel.int.test.js`

结果：通过。
- 1 个测试套件通过，5 个测试全部通过。
- 确认点：
  - assistant/admin token 均按既有 RBAC 工作；
  - 缺少 `groupId` 仍返回 400；
  - 默认发送链路改为委托 `sendStatistics()`，不再直接构建统计文本；
  - `WHATSAPP_NOT_READY_FOR_SEND` 仍映射为 503。

### 4.3 messaging helper 回归测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/messaging.test.js`

结果：通过。
- 1 个测试套件通过，7 个测试全部通过。
- 说明：`sendStatistics()` 仍保持“有 `customStats` 时走 `sendText()`，否则回退 `generateAndSendStatistic()`”的既有契约。

### 4.4 sendText mention 行为旁证
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/send-text.test.js`

结果：通过。
- 1 个测试套件通过，5 个测试全部通过。
- 说明：文本 `@xxx` 仍会被 `sendText()` 解析为真实 mention，这正是本轮默认统计发送链路必须避开该入口的直接证据。

## 5. 风险与备注
- 当前 `/api/statistics` GET 仍只基于 `db.getUsers()` 调用 `buildStatistics(users)`，未传当前群成员上下文，因此其 `mentionableUsers` / `textOnlyUsers` 预览语义仍以“无群成员 roster”处理；本轮重点是默认发送链路正确性。
- `api/whatsapp-enhanced.js` 中旧的活跃度统计辅助函数仍然保留，但默认统计发送主路径已切换为读经提醒口径；后续可在确认无调用方后再做清理。

## 6. 结论
本轮目标已完成：统计提醒现在只针对已审核读经用户生成，真实 mention 严格受“明确 JID + 当前群成员 roster”约束，群外或身份不完整用户只保留文本 `@姓名`。对应单元测试、路由集成测试与发送链路回归测试均已本地通过，可以继续推进下一阶段的前端预览与多群组运营工作台实现。

# 验证附录：statistics-preview-workbench

时间：2026-03-14 20:49:09 +0800

## 1. 变更目标
1. 新增群组维度统计预览接口 `/api/statistics-preview`，要求显式传入 `groupId`。
2. 让 preview 与真实发送链路共用同一群成员来源顺序：优先 live/cache，失败后回退本地 snapshot。
3. 让 report 工作台在加载群组详情时同时拉取统计预览，并在群组详情抽屉中展示最终发送前预览。
4. 为新增后端接口和前端详情整合补齐自动化测试与本地验证。

## 2. 本次改动范围
- 后端路由：`backend/routes/statistics.js`
- 路由注入入口：`server.js`
- 前端 API：`frontend/src/services/api.js`
- 前端 composable：`frontend/src/composables/use-report-operations.js`
- 前端抽屉展示：`frontend/src/components/report/ReportGroupDetailDrawer.vue`
- 后端测试：`tests/backend/api/statistics-to-channel.int.test.js`
- 前端测试：`frontend/src/composables/use-report-operations.test.js`

## 3. 关键实现确认
1. `backend/routes/statistics.js`
   - 预览接口现改为复用 `resolvePreferredGroupMemberSnapshot({ groupId, db, getWhatsAppService })`，按 `getGroupMembers(groupId, { allowCache: true }) -> db.getGroupMemberSnapshot(groupId)` 顺序解析群成员。
   - `GET /statistics-preview`，响应中透传 `text / summary / breakdown / reminderUsers / mentionableUsers / textOnlyUsers / generatedAt`，并补充 `source / snapshot` 元信息。
2. `server.js`
   - `buildStatisticsRouter(...)` 已注入 `getWhatsAppService: initWhatsAppService`，使 preview 与真实发送链路共享同一 WhatsApp service 获取方式。
3. `frontend/src/services/api.js`
   - 新增 `getStatisticsPreview(groupId)`，集中处理 `groupId` 归一化与 `/statistics-preview` 调用。
4. `frontend/src/composables/use-report-operations.js`
   - 新增 `loadStatisticsPreview(groupId)`。
   - `loadGroupDetail(groupId)` 现通过 `Promise.all(...)` 并发加载消息、人工记录、自动记录和统计预览，并把 `statisticsPreview` 合并进 detail 状态。
5. `frontend/src/components/report/ReportGroupDetailDrawer.vue`
   - 在概览区展示“待提醒”计数。
   - 新增“读经提醒预览”区块，展示成员来源、生成时间、快照时间、summary 卡片、最终发送文案、提醒分桶、真实 mention 名单与文本 `@姓名` 名单。
6. `frontend/src/composables/use-report-operations.test.js`
   - 修复 Vitest mock 初始化方式，使用 `vi.hoisted()` 固定 `apiServiceMock`，避免 `vi.mock()` hoist 导致的 `Cannot access 'apiServiceMock' before initialization`。
   - 新增 `loadGroupDetail` 成功合并 preview 与 preview 失败写 store 错误两类测试。
7. `tests/backend/api/statistics-to-channel.int.test.js`
   - 扩展 `createApp()` 支持 `getWhatsAppService / dbOverrides / buildStatisticsImpl`。
   - 新增 `/api/statistics-preview` 集成测试，覆盖缺少 `groupId`、live/cache 优先、snapshot 回退三类场景。

## 4. 本地验证执行结果

### 4.1 后端统计预览集成测试
命令：
`node --experimental-vm-modules "C:/Users/LinHome/Documents/Github/awcaio/node_modules/jest/bin/jest.js" --runInBand --config "C:/Users/LinHome/Documents/Github/awcaio/jest.config.js" tests/backend/api/statistics-to-channel.int.test.js`

结果：通过。
- 1 个测试套件通过，8 个测试全部通过。
- 确认点：
  - `/api/statistics-preview` 缺少 `groupId` 时返回 400；
  - WhatsApp service 可用时优先使用 live/cache 成员；
  - live service 失败时回退 `db.getGroupMemberSnapshot(groupId)`；
  - `/api/statistics-to-channel` 原有 5 个发送测试仍全部通过，证明本轮扩展未破坏已有发送契约。

### 4.2 前端 report composable 测试
命令：
`node "C:/Users/LinHome/Documents/Github/awcaio/frontend/node_modules/vitest/vitest.mjs" run "C:/Users/LinHome/Documents/Github/awcaio/frontend/src/composables/use-report-operations.test.js"`

结果：通过。
- 1 个测试文件通过，3 个测试全部通过。
- 新增确认点：
  - `loadGroupDetail()` 成功时会把 `statisticsPreview` 合并进 `detailByGroupId[groupId]`；
  - preview 返回业务错误时不会拖垮主详情，而是写入 `statisticsPreviewError` 并保留主详情；
  - 既有 `refreshGroup()` 错误透传行为仍保持不变。

### 4.3 前端生产构建
命令：
`node "C:/Users/LinHome/Documents/Github/awcaio/frontend/node_modules/vite/bin/vite.js" build`

结果：通过。
- Vite 生产构建成功，说明 `ReportGroupDetailDrawer.vue` 的模板、脚本与样式改动可以正常编译。

### 4.4 验证过程中的故障与修正
- 初次直接运行 Jest 失败，错误为 `Cannot use import statement outside a module`；原因是命令未带项目既有 ESM 运行参数 `--experimental-vm-modules`。改为按项目脚本等价方式执行后通过。
- 初次运行 Vitest 失败，错误为 `Cannot access 'apiServiceMock' before initialization`；原因是 `vi.mock()` 工厂被 hoist 后提前访问顶层 mock 对象。已改为 `vi.hoisted()` 创建 `apiServiceMock` 后恢复通过。

## 5. 风险与备注
- 当前 `GET /api/statistics` 仍是“全局统计”语义，不带群成员上下文；群组发送前预览应继续使用 `GET /api/statistics-preview?groupId=...`。
- 本轮没有新增组件级 UI 自动化测试；已用 composable 单测 + Vite build 覆盖数据整合与模板编译。
- 统计预览展示依赖当前群成员 live/cache 或 snapshot；若两者都不可用，前端会显示“未获取到成员名单”，此时真实 mention 人数会自然为 0。

## 6. 结论
本轮目标通过。后端已具备群组维度统计预览接口，前端 report 管理页已在群组详情抽屉中展示与真实发送链路一致的提醒预览；新增后端集成测试、前端 composable 测试和前端构建验证均已本地通过。当前实现可作为多群组运营工作台中“发送前预览”能力的基线继续推进。

## 7. 提交前补充复核
时间：2026-03-14 21:39:18 +0800

### 7.1 本轮补充修正
- `frontend/src/composables/use-report-operations.js`
  - 统计预览降级为详情弱依赖；preview 失败时仍保留消息、记录和自动记录主数据，仅额外写入 `statisticsPreviewError`。
- `frontend/src/components/report/ReportGroupDetailDrawer.vue`
  - 预览区增加失败提示分支；抽屉在 preview 失败时不再整体退回空态。
  - 删除未使用 `users` prop。
- `frontend/src/components/ReportSummaryPanel.vue`
  - 删除无用 `:users="users"` 传参。
- `frontend/src/composables/use-report-operations.test.js`
  - 将 preview 失败测试调整为校验“主详情保留 + 预览错误单独记录”。
- `server.js`
  - 删除未使用的 `requireAuthBearer`、`businessUserGauge`、`cronJobCounter`，并把 SPA 回退路由未使用参数改为 `_req`。

### 7.2 补充验证结果
- `npm run test:backend -- tests/backend/api/statistics-to-channel.int.test.js` ✅ 通过（8/8）
- `npm --prefix frontend run test -- src/composables/use-report-operations.test.js` ✅ 通过（3/3）
- `npm --prefix frontend run build` ✅ 通过

### 7.3 复核结论
- 本轮最新修正已验证通过。
- 当前阻断项不在本批改动本身，而在工作区仍混有其它历史未提交改动与 `.claude/worktrees/` 临时目录噪音；若提交前不先划清范围，容易把无关文件一起带入提交。
- 因此：代码本身已基本达到可提交状态，但**建议先整理提交范围**，仅纳入本批统计预览与对应留痕/测试文件，再执行提交。

## 8. 复用收口补充验证
时间：2026-03-14 22:27:06 +0800

### 8.1 补充目标
- 消除 `backend/routes/statistics.js` 与 `api/whatsapp-enhanced.js` 之间重复的群成员 live/cache -> snapshot 回退逻辑。
- 让统计预览与真实发送链路继续共用单一成员来源 helper，避免后续口径漂移。

### 8.2 关键实现确认
1. `backend/services/whatsapp/group-members.js`
   - 新增 `resolvePreferredGroupMemberSnapshot({ groupId, db, service, getWhatsAppService })`，统一封装：
     - service 实例优先读取 `getGroupMembers(groupId, { allowCache: true })`；
     - 失败后回退 `db.getGroupMemberSnapshot(groupId)`；
     - 统一返回 `snapshot / source / groupMembers`。
2. `backend/routes/statistics.js`
   - 删除本地 preview 专用回退实现，改为直接复用共享 helper。
3. `api/whatsapp-enhanced.js`
   - `generateAndSendStatistic()` 改为复用共享 helper，不再内联 `getGroupMembers(...).catch(() => db.getGroupMemberSnapshot(...))`。
4. `tests/backend/services/whatsapp/group-members.test.js`
   - 新增共享 helper 单测，覆盖 live-or-cache 优先、snapshot 回退、empty 三类结果。

### 8.3 补充验证结果
命令：
`npm run test:backend -- tests/backend/services/whatsapp/group-members.test.js tests/backend/api/statistics-to-channel.int.test.js`

结果：通过。
- 2 个测试套件通过，11 个测试全部通过。
- 确认点：
  - 共享 helper 在 service 可用时优先返回 live-or-cache 成员；
  - service 群成员读取失败时会回退本地 snapshot；
  - `/api/statistics-preview` 继续保持原有 live/cache 优先与响应结构；
  - 真实发送链路 `generateAndSendStatistic()` 改造后未破坏既有统计发送接口契约。

### 8.4 补充复核结论
- 统计预览接口与真实发送链路现在已经共用同一个群成员来源解析 helper。
- 后续如果需要调整成员来源顺序，只需修改一处即可；当前这部分重复逻辑已完成收口。

## 9. 验证附录：contact-sync-monitored-groups

时间：2026-03-15 19:57:51 +0800

### 9.1 变更目标
1. 修复联系人同步后仍显示纯数字姓名 / WhatsApp ID 的线上高概率根因，统一兼容 `pushName` 与 `pushname` 字段。
2. 让主页群组标签与 report 工作台都严格按 `monitoredGroups` 收口，避免运营台只配置 3 个群组但前端仍显示第 4 个。
3. 保持既有联系人落库、群组选择与总览刷新链路不变，只做最小修复。

### 9.2 本次改动范围
- `api/whatsapp-enhanced.js`
- `backend/routes/contacts.js`
- `frontend/src/stores/user-store.js`
- `frontend/src/components/ReportSummaryPanel.vue`
- 过程留痕：`.claude/context-summary-contact-sync-monitored-groups.md`、`.claude/operations-log.md`

### 9.3 关键实现确认
1. `api/whatsapp-enhanced.js`
   - `contacts.set`、`contacts.update`、`saveContactsAndGroups()`、`getContacts()` 与 `internalContacts` 导出分支统一兼容 `pushname`。
   - 联系人姓名回填仍保持“原始 contact 字段优先，缺失时回退 `pushNameCache` / 参与者映射”的原有策略。
2. `backend/routes/contacts.js`
   - `/sync` 的姓名优先级扩展为 `wa.name -> wa.notify -> wa.pushName/pushname -> pushNameCache`。
   - 原有已有联系人更新、手机号回填、新建联系人逻辑不变。
3. `frontend/src/stores/user-store.js`
   - `fetchGroupTabs()` 现在并发读取 `/group-tabs` 与 `/whatsapp/auto-checkin/config`。
   - `groupTabs`、`userGroupMap`、`groupColors` 会在前端再次按 `monitoredGroups` 白名单过滤，并在当前标签失效时清空 `activeGroupId`。
4. `frontend/src/components/ReportSummaryPanel.vue`
   - 新增 `allGroups` 与 `applyMonitoredGroups()`，使 report 工作台展示群组、`pinnedGroupIds` 与 `monitoredGroups` 保持一致。
   - 当 `monitoredGroups` 为空时会回退展示 `allGroups`，避免保留旧过滤结果。

### 9.4 本地验证执行结果

#### 9.4.1 全量测试
命令：
`npm test`

结果：通过。
- 后端：17 个测试套件 / 136 个测试全部通过。
- 前端：3 个测试文件 / 20 个测试全部通过。

#### 9.4.2 前端生产构建
命令：
`npm run build`

结果：通过。
- Vite 生产构建成功，未出现模板编译错误。

#### 9.4.3 人工代码审查
结果：通过。
- 发现并立即修正两处遗漏：
  - `api/whatsapp-enhanced.js` 的 `contacts.update` 与 `internalContacts` 导出分支最初仍漏掉 `pushname`；
  - `frontend/src/components/ReportSummaryPanel.vue` 的 `applyMonitoredGroups()` 需要在空配置时回退 `allGroups`，否则会残留旧过滤状态。

#### 9.4.4 Codex 审查脚本兜底记录
命令：
`npm run review:codex:new`

结果：未通过，已兜底。
- 两次执行均未在预期时间内返回可解析 JSON。
- 未拿到满足项目规则要求的 `success === true`、`SESSION_ID`、`agent_messages`。
- 因此本轮不宣称“Codex 审查通过”，仅保留为失败记录，并改用本地人工审查兜底。

### 9.5 风险与备注
- 当前自动化测试未直接复现“线上 WhatsApp 返回 `pushname` 而非 `pushName`”的真实数据形态；本轮测试主要证明修复未破坏既有链路。
- 主页与 report 工作台前端已经做了 `monitoredGroups` 二次收口，但若线上后端配置文件未更新，仍需重新部署后才能看到最终效果。
- 工作区仍有较多历史未跟踪文件与 `.claude/worktrees/` 噪音；提交时必须严格限定文件范围，避免无关内容混入。

### 9.6 结论
本轮最小修复已完成并通过本地回归：联系人姓名补齐链路已统一兼容 `pushName/pushname`，主页与 report 工作台都已按 `monitoredGroups` 做前端白名单收口。代码处于可提交状态，但线上问题是否彻底消失仍需在 VPS Docker 环境重新构建部署后验证。

# 验证附录：contact-link-visibility-refresh

时间：2026-03-15 21:14:48 +0800

## 1. 变更目标
1. 让联系人管理页能清楚展示“联系人 ↔ 读经用户”的对应关系，管理员不再只能看到模糊 badge。
2. 修复联系人改名、关联/取消关联、统计群组调整后主页用户卡与群组映射不实时刷新的问题。
3. 将主页与 report 工作台的群组展示严格收口到 `monitoredGroups`，空配置时不再泄漏第 4 个群组。
4. 为上述收口补齐后端路由回归和前端 store 单测，并通过前端构建确认组件可编译。

## 2. 本次改动范围
- `frontend/src/components/ContactsManagementPanel.vue`
- `frontend/src/stores/user-store.js`
- `frontend/src/components/ReportSummaryPanel.vue`
- `backend/routes/statistics.js`
- `tests/backend/api/statistics-to-channel.int.test.js`
- `frontend/src/stores/user-store.test.js`
- 过程留痕：`.claude/context-summary-contact-link-visibility-refresh.md`、`.claude/operations-log.md`

## 3. 关键实现确认
1. `frontend/src/components/ContactsManagementPanel.vue`
   - “关联用户”列改为展示关联用户姓名、用户 ID、JID、统计群组，增强人工核对能力。
   - 新增 `refreshUserMappings()`，在保存联系人、关联/取消关联、设置统计群组后统一回刷 `loadContacts()`、`loadLinkableUsers()` 与 `userStore.fetchUsers()`。
   - `loadContacts()` 支持 `preserveFeedback`，刷新时不会把成功提示立刻擦掉。
2. `frontend/src/stores/user-store.js`
   - `fetchGroupTabs()` 在前端再次按 `monitoredGroups` 过滤 `groupTabs`、`userGroupMap`、`groupColors`。
   - 当 `monitoredGroups` 为空时，清空 tabs、映射、颜色与 `activeGroupId`，避免旧状态残留。
3. `frontend/src/components/ReportSummaryPanel.vue`
   - `applyMonitoredGroups()` 改为：空 `monitoredGroups` 时直接清空 `groups` 与 pinned groups，不再回退 `allGroups`。
4. `backend/routes/statistics.js`
   - `/group-tabs` 仅返回 `monitoredGroups` 白名单内的群组；空配置时返回空数组。
   - `groupColors` 同步按白名单过滤，`primaryGroupId` 仍保留为优先归属规则。
5. 测试覆盖
   - 后端集成测试新增 `/api/group-tabs` 两条回归：白名单过滤、空配置不泄漏全量群组。
   - 前端新增 `frontend/src/stores/user-store.test.js`，覆盖空配置清空状态与白名单过滤映射/颜色。

## 4. 本地验证执行结果

### 4.1 后端统计路由定向测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/statistics-to-channel.int.test.js`

结果：通过。
- 1 个测试套件通过，14 个测试全部通过。
- 新增确认点：
  - `/api/group-tabs` 只返回 `monitoredGroups` 白名单内的群组、映射和颜色；
  - `monitoredGroups` 为空时返回空结果，而不是泄漏全量群组。

### 4.2 前端 Vitest 回归
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run test`

结果：通过。
- 4 个测试文件通过，22 个测试全部通过。
- 新增确认点：
  - `frontend/src/stores/user-store.test.js` 新增 2 条用例全部通过；
  - `fetchGroupTabs()` 在空配置下会清空旧 tabs / 映射 / 颜色 / activeGroup；
  - `fetchGroupTabs()` 在白名单配置下会过滤掉多余群组及其颜色映射。

### 4.3 前端生产构建
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio/frontend" run build`

结果：通过。
- Vite 生产构建成功，说明 `ContactsManagementPanel.vue` 与 `ReportSummaryPanel.vue` 的最新模板、脚本和样式能够正常编译。

## 5. 风险与备注
- 当前仍缺少联系人组件级 DOM 测试，因为仓内未配置 `@vue/test-utils`；本轮主要通过 store 单测、后端集测与前端 build 兜底。
- 本轮验证的是本地代码行为；若 VPS Docker 仍运行旧镜像或旧配置文件，线上仍需重新构建部署后再确认“第 4 个群组”是否彻底消失。
- 联系人改名后的主页刷新已接入 `userStore.fetchUsers()`，但线上最终是否实时体现仍依赖浏览器端拿到最新前端构建产物。

## 6. 结论
本轮最小修复已完成并通过本地验证：联系人管理页现在能清晰展示关联关系，联系人改名/关联/统计群组调整后会同步刷新主页用户卡与群组映射，主页与 report 工作台的群组展示也已严格收口到 `monitoredGroups`。当前代码已具备本地可交付状态，下一步应在 VPS Docker 环境重新构建部署并验证线上表现。
