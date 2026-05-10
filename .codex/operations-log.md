# Operations Log
- 2025-11-23 11:05 Codex: Attempted `sequential-thinking --task ...`; command missing in environment.
- 2025-11-23 11:07 Codex: Created `.codex/context-scan.json` after repository scan.
- 2025-11-23 11:10 Codex: Recorded key questions and deep-dive notes for template editor review.
- 2025-11-24 08:08 Codex: Attempted sequential-thinking; command missing in environment.
- 2025-11-24 08:09 Codex: Attempted code-index + shrimp-task-manager; both binaries unavailable.
- 2025-11-24 08:10 Codex: Created structured request + refreshed context scan/QA files for MessageSender review.
- 2025-11-24 08:15 Codex: Documented key questions (scheduleForm compile failure, CRUD wiring, placeholder normalization) and answered two deep dives.
- 2025-11-24 08:20 Codex: Updated sufficiency checklist (ready for planning and execution).
- 2025-11-24 09:00 Codex: Attempted sequential-thinking prior to re-review; binary still unavailable.
- 2026-04-23 Codex: Scoped change strictly to devotional auto-checkin/audit/unread-state/unfreeze module; updated backend ingest recompute path, overview pass repair flow, and ledger panel refresh path.
- 2026-04-23 Codex: Added targeted regression coverage for duplicate frozen-user compensation, overview state-mismatch/frozen repair, and frontend pass-row refresh behavior.
- 2026-04-23 Codex: Attempted ACE codebase retrieval for the realtime sync scope, but MCP transport closed; fell back to direct file inspection and targeted diffs.
- 2026-04-23 Codex: Added module-scoped realtime sync path: backend live-sync emitter + `/api/whatsapp/auto-checkin/stream` SSE route + frontend auto-checkin stream subscriber for user cards, report summary, and ledger panel.
- 2026-04-23 Codex: Verified realtime changes with module-only backend/frontend tests; frontend Vitest required sandbox escalation because Vite/esbuild spawn hit `EPERM` inside sandbox.
- 2026-04-23 Codex: User requested a written enhancement plan first; created `.codex/devotional-state-enhancement-plan.md` with phased implementation order, strict forbidden-module boundaries, and acceptance criteria before further coding.
- 2026-04-23 Codex: Attempted ACE codebase retrieval again for the devotional-state enhancement implementation, but MCP transport closed; continued with direct repository inspection per fallback policy.
- 2026-04-23 Codex: Continued the devotional-state enhancement plan without touching daily reading plan / saint calendar / message sending modules; added formal reading-state command events, strict user-state write blocking, overview final-state reconciliation, audit log, migration script, and daily devotional-state reconcile service.
- 2026-04-23 Codex: Continued the remaining devotional-state enhancements within the approved scope only: structured mismatch details, card semantic badges, per-user timeline modal + timeline API consumption, “accept current state” batch/row actions, root-cause grouping, quality/risk metadata, rule suggestion surfaces, single shared live-sync store, incremental single-user refresh, health-check endpoint/UI/cron, and stricter auto-checkin config reads.
- 2026-04-23 Codex: Split the report ledger panel into focused subcomponents (`ReportLedgerOverviewBar`, `ReportLedgerTable`, `ReportLedgerLinkModal`, `ReportLedgerRowDetail`, batch toolbar) to reduce module complexity without touching daily reading plan / saint calendar / message sending.
- 2026-04-23 Codex: Added e2e-style devotional sync coverage for realtime green-card update, frozen-user unfreeze recovery, and audit-pass sync; also extended backend overview coverage to verify admin-card final decisions no longer reappear as `state_mismatch`.
- 2026-04-23 Codex: During full `test:ci` validation, found a detector regression against historical tests: “全部已读” now follows high-risk pending-review policy. Fixed the supporting unread-days fallback logic and updated the detector regression test to assert the current locked-review behavior; full CI then passed.
- 2026-04-23 Codex: 按用户新要求简化读经打卡运营流：去掉用户卡片语义徽标/“状态更新”兜底文案，删除后台审查与台账修正入口，仅保留卡片终裁、未识别/未关联队列、关键词/归一规则修正。
- 2026-04-23 Codex: 为避免越权触碰禁改模块，未扩散到每日读经计划 / 圣徒日历 / 消息发送功能；仅对 `backend/routes/content.js` 做最小语法修复（原文件已有损坏 regex/string，阻塞测试导入）。
- 2026-04-23 Codex: 已将简化后的卡片终裁流与待处理队列改造跑通全量 `npm run test:ci`；同时把实时 e2e 断言从旧的语义徽标文案更新为“卡片干净 + 统计同步”的新行为。
- 2026-04-24 Codex: 用户要求把“状态时间线”从用户卡片右键菜单移走并迁到“报告汇总”区域；ACE 检索再次失败（transport closed），因此改为直接检查 `App.vue`、`ReportSummaryPanel.vue`、`ReportGroupDetailDrawer.vue` 与时间线 API。
- 2026-04-24 Codex: 已移除用户卡片右键菜单的“状态时间线”入口与主页面时间线弹窗；改为在“报告汇总”->群组详情抽屉中的提醒名单/打卡记录旁提供“时间线”按钮，并复用既有 `/api/reading-state/timeline/:userId` 接口。
- 2026-04-24 Codex: 按用户要求恢复并加固“新用户本人首报自动建卡”链路；在 `backend/checkin-detector.js` 增加自报别名识别（`我/本人/自己` 与“发送者显示名 = 报告名”场景），让未知用户在本人首报时自动升级为读经用户，而明确代报仍保持不自动建卡。
- 2026-04-24 Codex: 用户重新定义状态规则：自动统计只辅助实时更新卡片，发送报告后直到下次 04:05 仍允许新消息继续增量修正状态；因此收掉凌晨 04:15 自动对账与 04:05 附带的锁记录解锁/消息清理/读经计划触发副作用。
- 2026-04-24 Codex: 为新规则补充回归：新增 `tests/backend/server-cron.test.js`，明确 04:05 只做状态重置；并在 `tests/backend/db/checkin-recompute.test.js` 增加“管理员手动设为未读 4 天后，收到 2 日读经完成应变为未读 2 天”的增量修正断言。
- 2026-04-24 Codex: Investigated the devotional user-card regression reported by the user. Added explicit desktop dblclick handling in `frontend/src/components/UserCard.vue` and made admin-card command failures visible in `frontend/src/App.vue` instead of failing silently.
- 2026-04-24 Codex: Removed the false `unlinked_sender` restriction in `backend/checkin-detector.js` by falling back to the sender's already-bound JID user when parsed-name lookup misses. Added regression coverage for the `Muying Wei` -> `魏木英` fallback path.
- 2026-04-24 Codex: Removed the ineffective `userId must be string` restriction from devotional card state commands. `backend/routes/reading-state.js` now accepts both number/string user IDs and returns a business-readable error when the card payload is invalid.
- 2026-04-24 Codex: Normalized devotional card state commands to stringify `userId` in `frontend/src/stores/user-store.js` and in `backend/domain/checkin/reading-state-command-service.js`, so numeric IDs from older/newly created users no longer fail card actions.
- 2026-04-24 Codex: Relaxed the frontend devotional group restrictions. `frontend/src/stores/user-store.js` no longer truncates monitored groups to the first three entries, and invalid/removed active group filters now fall back to “all groups” instead of forcing the first tab.
- 2026-04-24 Codex: Optimized the user-card visibility UX in `frontend/src/App.vue` by adding an explicit “全部” tab plus a filter notice when a specific group hides other cards, so admins can recover hidden users with one click instead of assuming cards disappeared.
- 2026-04-24: 移除用户卡片区域的群组过滤提示条，保留“全部”标签与过滤逻辑，避免主界面额外提示干扰。
- 2026-04-24: 用户卡片桌面端改为仅单击触发状态修改；移动端继续双击/双击手势触发，避免 PC click/dblclick 双重触发。
- 2026-04-24: 新增 AGENTS.md 与 scripts/guard-frozen-modules.mjs，冻结每日读经计划、圣徒日历/属灵书籍、消息发送相关路径，并接入 test:ci。
- 2026-04-24: 统计/用户管理前端成功操作改为静默处理：报告汇总不再弹成功 alert，联系人管理不再显示成功提示条，仅保留失败反馈。
- 2026-04-24: 计划书补充“统计 / 用户管理整改补充计划”，明确联系人关联、删除用户、卡片交互、冻结模块保护的实施顺序。
- 2026-04-24: 联系人管理收口为单联系人单用户绑定：前后端统一按字符串 userId 比较，补齐“改绑 / 解绑”闭环，并在后端改为新绑定替换旧绑定。
- 2026-04-24: 删除用户前新增引用检查；若仍被联系人、打卡记录、状态事件或审计记录引用，则阻止删除并返回明确摘要。
- 2026-04-24: 清理 `frontend/src/App.vue` 的可见乱码文案，修复首页标题、未分组用户提示、统计按钮文案、删除/冻结上下文菜单文案，以及首页可见错误提示，不改业务逻辑。
- 2026-04-24: Relaxed devotional auto-checkin day-count review gating so multi-day catch-up and all-catch-up messages no longer become needsAdminReview.
- 2026-04-24: Updated checkin quality rules so high_volume_catch_up remains a risk tag but no longer forces manual review; only multi-person and ambiguous proxy still auto-block.
- 2026-04-24: Added detector regression coverage for three-day catch-up, four-day reading completion, and all-catch-up direct application.
- 2026-04-25 Codex: 修复“两日读经完成”误判问题：将纯 `X日/X天 + 读经完成` 前缀强制解析为发送者本人补读天数，不再把“两日/二日/2日/两天”等数字前缀当作代报用户名；同时保留 `李四两日读经完成` 等带真实姓名前缀的代报能力。
- 2026-04-25 Codex: 加固相对日期自报解析：`今天/今日/当天/昨天/昨日/前天` 可作为本人自报日期前缀，`今天的读经已完成` 不再残留“的”作为用户名，并在事件提取阶段按业务日偏移落库。
- 2026-04-25 Codex: 未触碰冻结模块；本轮改动仅限 `backend/checkin-detector.js`、`tests/backend/db/checkin-detector.test.js`，另追加 `.codex` 留痕。
- 2026-04-25 Codex: 追加“完全断绝此类问题”的覆盖面：`两日/二日/2日/两天读经完成` 都锁定本人自报；`李四两日读经完成` 保持真实姓名代报；`昨天的读经已完成` 按发送者本人且业务日回退一天。
- 2026-04-25 Codex: 收敛统计发送链路：前端首页“统计/发送报告”不再传 customStats/预览文本，只传 groupId；后端 `/statistics-to-channel` 拒绝非空 customStats；`backend/services/whatsapp/messaging.js` 的 `sendStatistics` 永远走增强 WhatsApp 服务的 `generateAndSendStatistic`，与报告汇总“补跑统计”保持同一发送链路。
- 2026-04-25 Codex: 新增统计发送回归：前端 API payload 不包含 customStats、StatisticsPanel 只暴露 displayText 不暴露机器 mention 文本、后端拒绝 `@数字` customStats、messaging helper 忽略 customStats 并调用后端统计生成。
- 2026-04-26 Codex: 落地“回归简单”的自动统计 P0：新增 3 天诊断日志、诊断导出接口、统计发送前记录-状态一致性修复；多人归一报告不再默认锁定；非法日期禁止入正式记录；批量日志显示保存/跳过原因；未触碰冻结模块。
- 2026-04-26 Codex: 继续收口管理员排查成本：在 `ReportSummaryPanel` 中新增“自动统计诊断”面板，直接消费 `/api/whatsapp/auto-checkin/diagnostics/logs` 与 `/api/whatsapp/auto-checkin/diagnostics/export`，让管理在后台就能按日期/用户/群组查看自动统计摘要、错位状态、用户记录与最近日志。
- 2026-04-26 Codex: 按用户要求不触碰“发送统计报告”流程；将自动统计诊断收敛为发送前审核发现异常时才打开的排错工具，默认不展开、不自动查询，并提供 JSON 导出用于分析判断。
- 2026-04-26 Codex: 修复前端生产运行时 `Cannot access ... before initialization`：`App.vue` 的 `watch` 会在初始化时读取 `ungroupedUsers`，现将 `ungroupedUsers` 提前声明；未改统计发送逻辑。

## 2026-04-26 发送统计非法日期阻断修复
- 用户授权：已明确“改代码”。
- 问题：发送统计前 `reconcileGroupReadingState` 扫描历史打卡记录时，`expandRecordCoverageDates` 对非法 `record.date` 调用 `Date.toISOString()`，触发 `RangeError: Invalid time value`，阻断管理员发送统计。
- 决策：管理员卡片页审核/操作为最终定论；历史脏记录只能诊断并跳过，不得阻断发送统计。
- 变更：
  - `backend/domain/checkin/recompute-service.js`：新增严格业务日期规范化；非法日期覆盖展开返回空数组，不再抛异常。
  - `backend/domain/checkin/state-reconciliation-service.js`：统计前校准记录非法日期诊断日志，audit 写入失败也不阻断主流程。
  - `tests/backend/db/checkin-recompute.test.js`：新增非法历史日期不阻断覆盖展开、有效已读统计、统计前校准的回归用例。
- 冻结模块：已运行 `npm run guard:frozen-modules`，通过。

## 2026-04-26 管理员卡片最终裁定规则收口
- 用户授权：已明确“改代码”。
- 原则：前端用户卡片区域是管理员最终裁定区；自动统计只辅助诊断，不得自动发送报告、自动清理记录、自动补偿消息或自动覆盖用户状态。
- 变更：
  - `api/whatsapp-enhanced.js`：WhatsApp 群消息中的 `@统计/@读经/@admin/@管理/@状态` 不再触发自动发送统计，只写入诊断日志；发送统计阶段跳过自动清理、批量补偿和状态修复。
  - `backend/domain/checkin/state-reconciliation-service.js`：统计前校准改为只读诊断，记录状态不一致与非法日期，不调用 `applyDerivedReadingState` / `updateUserReadingStatus`。
  - `tests/backend/db/checkin-recompute.test.js`：调整回归测试，确认发送统计前诊断不会覆盖管理员卡片最终状态。

## 2026-04-27 自动打卡三态一致性根治
- 用户授权：用户明确要求“根治这个问题”，并反复声明不得拦截统计发送、不得替管理阻止最终报告。
- 根因判断：正式打卡记录与 reading-status 已入账，但用户卡片仍可能停留在未读；统计报告按用户卡片最终状态输出时，就会暴露三份状态不同步。
- 决策：根治点前移到“打卡入账后”，不放到“发送统计时”。新入账后立即按当前卡片快照增量更新用户状态，并回读校验 checkin-record / reading-status / user card 三份状态。
- 变更摘要：新增自动打卡一致性服务与诊断 issue 构建服务；自动/人工打卡入账后执行三态一致性校验，系统原因导致“记录已入账但卡片未转绿”时自动修复并写入审计、诊断日志、实时同步事件；若打卡后已有管理员后续裁定，则不覆盖管理员最终结果。
- 诊断增强：诊断面板和导出 JSON 明确输出“记录已入账，但用户卡片未转绿”等问题类型，并包含用户名、打卡记录、当前状态、应有状态、管理员后续裁定、是否可能被 reset 覆盖等字段。
- 明确未做：没有加入统计发送拦截；没有修改发送统计报告流程；管理仍可按最终审核状态发送报告。

## 2026-04-29 自动打卡 04:05 业务日边界修复
- 授权：用户明确要求“彻底解决”。
- 根因更新：每日重置与打卡记录本身不是冲突路径；冲突来自业务日边界未统一。00:02/00:38 这类消息应按 04:05 分界归入上一业务日，否则会被当成当天记录，和 04:05 后的新业务日推进产生表面不一致。
- 关键变更：
  - `backend/domain/checkin/recompute-service.js`：新增 `resetMinute`，默认业务日边界为 04:05；日期解析与窗口计算统一使用时/分边界。
  - `backend/repositories/checkin-repository.js`：`getAutoCheckinConfig` 合并全局运行配置中的 `resetHour/resetMinute/timezone/maxUnreadDays`，避免自动打卡链路与每日重置边界不一致。
  - `backend/checkin-detector.js`、`backend/domain/checkin/event-service.js`、`backend/repositories/checkin-repository.js`：记录 `dateSource`，区分 timestamp/relative/explicit/manual 日期来源，便于后续诊断与数据修复。
  - 默认配置补充 `resetMinute: 5`。
- 冻结模块：未修改 AGENTS.md 中列出的冻结路径。

## 2026-04-30 04:05 cutover 计算去业务日化
- 授权：延续用户要求“不要因为业务日产生问题”的同一自动打卡根治任务。
- 根因更新：用户不需要感知“业务日”；系统内部只需要一个 04:05 cutover。此前实现依赖 `Intl.DateTimeFormat` 提取 Asia/Shanghai 时分，不同 Node/ICU 环境在午夜可能出现 `24:xx` 表达，导致 00:13 这类消息被误判为 cutover 之后。
- 变更：
  - `backend/domain/checkin/recompute-service.js`：移除 cutover 计算对 `Intl.DateTimeFormat` 的依赖，改用固定 UTC+8 毫秒偏移 + UTC getter 做纯时间戳算术，避免运行环境差异。
  - `tests/backend/db/checkin-detector.test.js`：新增 `2026-04-30T00:13:55+08:00 => 2026-04-29` 回归断言。
- 影响：未来 04:05 前的消息稳定归入上一 cutover 日；用户侧仍只看连续读经状态，不需要理解“业务日”。

## 2026-04-30 滚动欠读最终规则统一
- 授权：用户明确要求“统一成最终规则”，并确认管理只关心“有没有读、欠几天”。
- 决策：统计与卡片判断只以 `unreadDays / frozen` 为最终口径；`record` 与 `reading-status` 只作为证据/流水，不再因为“某天有记录”直接要求用户卡片变绿。
- 关键变更：
  - `backend/domain/checkin/state-reducer.js`：按用户确认保留冻结用户特殊规则：冻结用户只要有一条正式打卡记录，直接解冻并清零欠读。
  - `backend/domain/reporting/statistics-service.js`：统计提醒按卡片欠读天数分桶；移除 `effectiveReadUserIds` 对未读提醒的遮蔽。
  - `backend/domain/checkin/state-reconciliation-service.js`：发送统计前只返回记录证据与非法日期诊断，不再把“当天有记录但卡片未绿”当作 mismatch。
  - `backend/domain/checkin/recompute-service.js`：记录覆盖日期按 `dateSource=timestamp` + 04:05 cutover 计算；回算窗口从相关记录/裁定开始，避免旧 lookback 导致欠读天数被错误推到冻结。
  - `backend/domain/checkin/checkin-consistency-service.js`：打卡入账后的卡片修复原因改为通用“卡片状态不一致”；正常入账会记录 `apply_record_state` 审计事件，方便后续定位。
- 冻结模块：未修改 AGENTS.md 中列出的冻结路径。

## 2026-05-02 自动打卡状态引擎小范围重构

- 背景：`auto-checkin-diagnostics-2026-05-02.json` 显示林文英 `record/status` 已完成，但管理员卡片仍欠 1 天；后续批量补扫命中同一消息后走 `duplicate_message_event` 并直接跳过，未回填卡片状态。
- 决策：删除“计划任务/批量扫描旧消息”作为自动打卡业务路径；`duplicate_message_event` 只作为同一实时消息幂等保护，不再承担补偿修复。
- 决策：删除发送统计前的 `reconcileGroupReadingState` 诊断参与路径；发送统计只读取管理员卡片最终状态，不再做发送前一致性判断/修复。
- 实现：新增 `backend/domain/checkin/checkin-state-engine.js`，统一 04:05 推进欠读、群消息扣减欠读、冻结用户一条正式记录清零、管理员卡片绿色判定和提醒天数口径。
- 实现：`backend/auto-checkin-service.js` 停用 `processGroupIncrementalMessages`、`runCheckinDetection`、`fetchAllMonitoredGroups` 批量补扫入口，并删除旧消息拉取识别实现。
- 实现：`api/whatsapp-enhanced.js` 停用 `processBatchCheckins` 与重连补扫；`generateAndSendStatistic` 不再调用发送前 reconcile。
- 实现：`api/whatsapp-api.js` `/auto-checkin/refresh-group` 返回 410 disabled，避免手动触发批量补扫。
- 约束：未修改冻结保护清单内的消息发送模块；只在 `whatsapp-enhanced.js` 中删除发送统计前诊断，不改变实际发送入口。
- 工具说明：ACE codebase-retrieval 调用失败（Transport closed），已改用本地精确搜索和文件读取。
- 补充：`state-reconciliation-service.js` 仅保留为 `diagnostic_only` 人工诊断工具，日志不再使用 `statistics_before_send` / `statistics_reconcile` 命名，避免把诊断误认为发送统计前业务路径。

## 2026-05-02 修复自动添加读经用户无法编辑统计群组

- 背景：Grace 属于自动打卡创建/升级的读经用户，联系人管理页显示手机号和所属群组，但“关联用户”未推断出来，导致“统计群组”下拉被禁用。
- 根因：联系人列表只按 `whatsapp_contact_id` 精确反推 `linkedUserIds`，没有按 `whatsapp_lid`、`whatsapp_phone`、联系人手机号、联系人 JID 提取手机号进行身份匹配。
- 修复：`backend/routes/contacts.js` 增加统一身份索引，联系人列表和 linkable-users 均按 JID/LID/手机号推断关联读经用户。
- 修复：联系人改名同步用户名称时，也使用同一身份推断，避免自动用户没有静态 `linkedUserIds` 时漏同步。
- 修复：`backend/checkin-detector.js` 自动创建/升级读经用户后，如果按 JID 找不到联系人，会按群成员手机号/发送者手机号回退查找联系人并补写 `linkedUserIds`。
- 前端说明：`ContactsManagementPanel.vue` 原本根据 `contact.linkedUserIds` 启用“统计群组”；后端现在会返回推断后的 `linkedUserIds`，因此 Grace 这类自动用户刷新后下拉可编辑。

## 2026-05-11 自动打卡语义解析与诊断降噪
- 授权：用户明确要求“请直接修改”，允许代码写操作。
- 变更范围：
  - backend/checkin-detector.js：新增剩余未读提示解析、口语化“读了/已读/补了X日”解析、分号/逗号子句切分，并保留剩余欠读语义提示。
  - backend/domain/checkin/event-service.js：保存自动打卡事件的 remainingUnreadDays / semanticHints 证据。
  - backend/domain/checkin/checkin-diagnostics-issue-service.js：一致性问题改为仅输出真正异常：status 缺失、apply_record_state 缺失、status/apply 孤儿记录、状态链无法解释。
  - backend/domain/checkin/auto-checkin-audit-log-service.js：诊断传入统一 referenceTime 与 groupId，避免历史日期与当前时间不一致。
  - frontend/src/components/report/ReportAutoCheckinDiagnosticsPanel.vue：补充新异常类型中文标签。
  - tests/backend/db/checkin-detector.test.js、tests/backend/db/checkin-diagnostics-issue-service.test.js：覆盖新语义解析和诊断异常分类。
- 关键决策：跨日重置和欠读余额未清均视为“可解释状态”，不进入一致性问题日志；只有真正缺源或无法解释才输出。
- 数据验证：用 auto-checkin-diagnostics-2026-05-10.json 回放新 buildConsistencyIssues，输出 count=0，确认原 38 条误报会被过滤。

## 2026-05-11 GitHub Actions validate Node 20 警告处理
- 现象：GitHub Actions validate 输出 Node.js 20 actions deprecation 警告并以 exit code 1 结束。该警告本身不是业务测试失败日志，但 validate 使用的 actions/checkout@v4 与 actions/setup-node@v4 会触发 Node 20 action runtime 警告。
- 变更：.github/workflows/docker.yml 将 validate/build checkout 升级到 actions/checkout@v6，setup-node 升级到 actions/setup-node@v6，并将验证 Node 版本改为 24；同时显式启用 FORCE_JAVASCRIPT_ACTIONS_TO_NODE24 与 corepack prepare pnpm@10.20.0 --activate。
- 本地复现：validate 两个业务步骤本地通过；首次沙箱内 Jest/Vite 子进程 spawn EPERM，已提权复跑。
