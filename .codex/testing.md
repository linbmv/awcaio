# testing
- Date: 2025-11-25 14:56:54
- Task: Code review of scheduler/template changes
- Tests: Not executed (review-only request)
- Notes: Focused on static analysis per user request.

- Date: 2026-04-23
- Task: 读经自动打卡/审核/未读状态/用户解冻模块闭环修复
- Tests:
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/db/checkin-recompute.test.js tests/backend/api/checkin-routes.int.test.js
  - PASS: npm --prefix frontend run test -- src/components/report/ReportLedgerMiniPanel.test.js
- Notes: 仅执行目标模块相关后端集成/回算测试与前端组件测试；未触碰其它功能模块。

- Date: 2026-04-23
- Task: 读经自动打卡模块后端处理 -> 前端实时同步
- Tests:
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/db/checkin-recompute.test.js tests/backend/api/checkin-routes.int.test.js tests/backend/db/checkin-live-sync.test.js
  - FAIL (sandbox): npm --prefix frontend run test -- src/components/report/ReportLedgerMiniPanel.test.js src/services/checkin-live-sync.test.js
    - Error: `spawn EPERM` while Vite loaded config / esbuild child process inside sandbox
  - PASS (escalated): npm --prefix frontend run test -- src/components/report/ReportLedgerMiniPanel.test.js src/services/checkin-live-sync.test.js
  - PASS: npm run build (workdir=`frontend`)
- Notes: 新增后端实时事件桥接测试与前端 SSE 客户端解析测试；验证范围仅限读经自动打卡/审核/未读状态/用户解冻相关链路。

- Date: 2026-04-23
- Task: 读经状态正式裁定事件 / 卡片状态最终入账 / 最终状态对账增强
- Tests:
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/db/checkin-recompute.test.js tests/backend/api/checkin-routes.int.test.js tests/backend/api/reading-state-routes.int.test.js
  - PASS (escalated): npm --prefix frontend run test -- src/stores/user-store.test.js src/components/report/ReportLedgerMiniPanel.test.js src/services/checkin-live-sync.test.js src/components/UserCard.test.js
  - PASS: npm run build (workdir=`frontend`)
- Notes: 仅覆盖读经自动打卡 / 审核 / 未读状态 / 冻结解冻 / 卡片状态正式入账 / 实时同步增强链路；未修改每日读经计划、圣徒日历、消息发送模块。

- Date: 2026-04-23
- Task: 读经状态增强二阶段（异常明细 / 时间线 / 规则建议 / 健康检查 / 单一 live store / 增量刷新 / E2E）
- Tests:
  - PASS: npm run lint
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/api/checkin-routes.int.test.js tests/backend/db/checkin-recompute.test.js tests/backend/api/reading-state-routes.int.test.js
  - PASS (escalated): npm --prefix frontend run test -- src/components/UserCard.test.js src/components/ReadingStateTimelineModal.test.js src/components/ReportSummaryPanel.test.js src/components/report/ReportLedgerMiniPanel.test.js src/stores/checkin-live-store.test.js src/e2e/devotional-live-sync.e2e.test.js src/services/checkin-live-sync.test.js src/stores/user-store.test.js
  - PASS: npm run test:e2e
  - PASS: npm run build (workdir=`frontend`)
- Notes:
  - `npm run lint` 当前通过但仍保留仓库历史 warning，未越权清理到读经模块之外。
  - 前端 Vitest 因 Vite/esbuild `spawn EPERM` 需提权后执行。
  - 本轮新增/验证范围仍严格限制在读经自动打卡 / 审核台账 / 未读状态 / 冻结解冻 / 卡片状态最终入账 / 实时同步相关链路。

- Date: 2026-04-23
- Task: 全量 CI 回归验证（含 detector 回归修正）
- Tests:
  - FAIL (first run): npm run test:ci
    - Root cause: `tests/backend/db/checkin-detector.test.js` 仍断言旧的“全部已读必定自动解冻”行为；当前高风险补读策略已改为锁定待审。
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/db/checkin-detector.test.js tests/backend/db/checkin-recompute.test.js tests/backend/api/checkin-routes.int.test.js tests/backend/api/reading-state-routes.int.test.js
  - PASS: npm run test:e2e
  - PASS (escalated): npm run test:ci
- Notes:
  - 已将 `deriveOutstandingUnreadDaysFromHistory(...)` 调整为“无历史时优先回退当前快照 unreadDays”。
  - 已把 detector 测试更新为当前策略：高风险“全部已读”补读写入锁定记录，待审核后再生效。

- Date: 2026-04-23
- Task: 打卡流程简化（卡片终裁 + 去后台审查流）
- Tests:
  - PASS (escalated): npm --prefix frontend run test -- src/components/UserCard.test.js src/components/ReportSummaryPanel.test.js src/composables/use-report-operations.test.js src/stores/user-store.test.js src/services/checkin-live-sync.test.js src/stores/checkin-live-store.test.js
  - PASS: npm run lint:frontend
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/api/reading-state-routes.int.test.js tests/backend/api/whatsapp-overview-simplified.int.test.js tests/backend/db/checkin-live-sync.test.js
  - PASS: node scripts/run-eslint.cjs "api/whatsapp-api.js" "backend/domain/checkin/reading-state-command-service.js" "backend/domain/checkin/reading-state-presentation-service.js" "backend/routes/reading-state.js" "tests/backend/api/reading-state-routes.int.test.js" "tests/backend/api/whatsapp-overview-simplified.int.test.js" "tests/backend/db/checkin-live-sync.test.js"
  - PASS: npm run build (workdir=`frontend`)
- Notes:
  - `npm run test:ci` 仍会被仓库内既有的 `backend/routes/content.js` 历史损坏内容拦截；本轮只做了最小语法修复以便导入，不继续扩散到禁改模块。
  - 前端 Vitest 仍需提权执行，因为 Vite/esbuild 在沙箱内会触发 `spawn EPERM`。

- Date: 2026-04-23
- Task: 打卡流程简化后全量 CI 回归
- Tests:
  - PASS (escalated): npm run test:ci
- Notes:
  - 全量结果：23 个后端 suite / 183 个后端测试通过；12 个前端文件 / 49 个前端测试通过；前端 build 通过。
  - `lint` 仍存在仓库历史 warning，但没有 error，不阻断 CI。

- Date: 2026-04-24
- Task: “状态时间线”入口迁移到报告汇总
- Tests:
  - PASS (escalated): npm --prefix frontend run test -- src/components/ReportSummaryPanel.test.js src/components/report/ReportGroupDetailDrawer.test.js src/components/UserCard.test.js
  - PASS: npm run build (workdir=`frontend`)
- Notes:
  - 前端 Vitest 仍需提权执行，因为 Vite/esbuild 在沙箱内会触发 `spawn EPERM`。

- Date: 2026-04-24
- Task: 恢复并加固“新用户本人首报自动建卡，管理员后绑定”
- Tests:
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/db/checkin-detector.test.js
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/whatsapp/auto-checkin-service.test.js
- Notes:
  - 新增回归覆盖：`我读经完成` 首报自动建卡、`林小芳读经完成`（发送者显示名同名）自动建卡，同时保留“代报不自动建卡”的旧断言。

- Date: 2026-04-24
- Task: 读经状态规则收紧为“仅 04:05 重置 + 新消息实时增量修正”，移除凌晨自动改判副作用
- Tests:
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/server-cron.test.js tests/backend/db/checkin-recompute.test.js
  - PASS (escalated): npm run test:ci
- Notes:
  - 新增 `tests/backend/server-cron.test.js`，验证 04:05 只重置用户状态，不再调用 `getBibleReadingPlan / cleanupOldMessages / clearCheckinRecordLocks`。
  - 新增“管理员手动设为未读后，新消息仍按完成天数继续增量修正”的回归断言，匹配“4 日未读 + 2 日读经完成 => 2 日未读”的业务规则。
- Date: 2026-04-24
- Task: 用户卡片双击状态修改回归 + 已绑定发送者误判未关联修复
- Tests:
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/db/checkin-detector.test.js
  - PASS (escalated earlier for sandbox `spawn EPERM`): npm --prefix frontend run test -- src/components/UserCard.test.js
  - PASS: npm run build (workdir=`frontend`)
  - PASS: npm run test:ci
- Notes:
  - 前端增加 desktop `dblclick` 显式事件，并将管理员卡片状态命令失败改为可见 `alert`，避免“点了没反应”的静默失败。
  - 后端 `resolveUser(...)` 在 proxy/name 分支未命中时，现会优先回退到发送者已绑定的 JID 用户，避免已绑定联系人仍落入 `unlinked_sender`。
- Date: 2026-04-24
- Task: 去掉卡片状态命令的 userId 类型限制，并返回可读业务错误
- Tests:
  - PASS: $env:NODE_ENV='test'; node --experimental-vm-modules .\node_modules\jest\bin\jest.js --config jest.config.js --runInBand tests/backend/api/reading-state-routes.int.test.js
  - PASS (escalated): npm --prefix frontend run test -- src/stores/user-store.test.js
  - PASS (escalated): npm run test:ci
- Notes:
  - `backend/routes/reading-state.js` 现在接受 `number|string` 的 `userId`，并在非法卡片命令时返回 `用户编号无效，请刷新页面后重试`，不再只有笼统的“输入校验失败”。
  - `frontend/src/stores/user-store.js` 与 `backend/domain/checkin/reading-state-command-service.js` 会统一把 `userId` 规范成字符串，兼容历史数字 ID 用户卡片操作。
- Date: 2026-04-24
- Task: 放宽监控群数量限制并优化卡片过滤可见性
- Tests:
  - PASS: npm --prefix frontend run test -- src/stores/user-store.test.js
  - PASS (escalated): npm run test:ci
- Notes:
  - `frontend/src/stores/user-store.js` 已移除 monitored groups 的 `slice(0, 3)` 限制，并把失效的群组筛选重置为“全部”，避免默认只显示第一组。
  - `frontend/src/App.vue` 新增“全部”标签和筛选提示条；当管理员切到某个群导致其他用户卡片被隐藏时，界面会明确提示并提供一键回到全部视图。
- 2026-04-24：移除用户卡片区域群组过滤提示条后，执行 `npm run test:ci` 做回归验证。
- 2026-04-24：卡片交互与冻结模块保护调整后，执行 `npm --prefix frontend run test -- src/components/UserCard.test.js`、`npm run guard:frozen-modules`、`npm run test:ci` 验证。
- 2026-04-24：统计/用户管理成功反馈静默化后，继续执行 `npm run test:ci` 做回归验证。
- 2026-04-24：联系人关联与删除用户整改后，执行 `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.config.js --runInBand tests/backend/api/contacts.int.test.js tests/backend/api/users.int.test.js` 验证后端行为。
- 2026-04-24：再次执行 `npm run test:ci`，结果为 backend 25 suites / 194 tests 通过，frontend 13 files / 53 tests 通过，build 通过。
- 2026-04-24: 
ode --experimental-vm-modules .\\node_modules\\jest\\bin\\jest.js --config jest.config.js --runInBand tests/backend/db/checkin-detector.test.js tests/backend/whatsapp/auto-checkin-service.test.js tests/backend/api/checkin-routes.int.test.js -> PASS
- 2026-04-24: 
pm run test:ci -> PASS (guard:frozen-modules, lint with warnings only, backend 25 suites / 200 tests, frontend 13 files / 54 tests, build PASS)
- 2026-04-24: `npm run test:ci` after App.vue visible-text cleanup -> PASS (guard:frozen-modules, lint warnings only, backend 25 suites / 200 tests, frontend 13 files / 54 tests, build PASS)
- Date: 2026-04-25
- Task: “两日读经完成”必须按用户本人两日打卡自动统计
- Tests:
  - PASS: npm run test:backend -- tests/backend/db/checkin-detector.test.js (47 tests)
  - PASS: npm run guard:frozen-modules
  - PASS: npm run lint:backend (0 errors, 41 existing warnings)
  - PASS: npm run test:backend (25 suites / 207 tests / 3 snapshots)
- Notes:
  - 回归覆盖 `两日/二日/2日/两天读经完成`：parseMessage 输出 userName=null、isProxy=false，并按天数自动统计给发送者本人。
  - 回归覆盖 `李四两日读经完成`：保留真实姓名代报，避免修复误伤代报场景。
  - 回归覆盖 `昨天的读经已完成`：不把“的”当用户名，事件业务日回退到 2026-04-24。
  - 回归覆盖未知发送者本人首报自动升级：`两日读经完成` 会保存 days=2/source=whatsapp-auto。

- Date: 2026-04-25
- Task: 前端“统计/发送报告”和后端“补跑统计”统一为同一后端统计发送链路
- Tests:
  - PASS (escalated after sandbox spawn EPERM): npm run test:backend -- tests/backend/api/statistics-to-channel.int.test.js tests/backend/whatsapp/messaging.test.js (2 suites / 24 tests)
  - PASS (escalated after sandbox spawn EPERM): npm --prefix frontend run test -- src/services/api.test.js src/components/StatisticsPanel.test.js (2 files / 11 tests)
  - PASS: npm run guard:frozen-modules
  - PASS: npm run lint:backend (0 errors, 41 existing warnings)
  - PASS: npm run lint:frontend (0 errors, 2 existing warnings)
  - PASS (escalated after sandbox spawn EPERM): npm --prefix frontend run build
  - PASS: npm run test:backend (25 suites / 207 tests / 3 snapshots)
  - PASS (escalated): npm --prefix frontend run test (14 files / 56 tests)
  - PASS (escalated): npm run test:ci
- Notes:
  - 回归锁定：`/statistics-to-channel` 不再接受非空 customStats，避免前端把 `@数字` 机器 mention 文本直发到 WhatsApp。
  - 回归锁定：首页统计按钮只传 groupId；报告汇总“补跑统计”和首页“统计/发送报告”都走后端 generateAndSendStatistic。

## 2026-04-26 自动统计简化与诊断验证
- PASS (escalated): `npm run test:backend -- tests/backend/db/checkin-detector.test.js tests/backend/db/checkin-recompute.test.js tests/backend/whatsapp/auto-checkin-service.test.js`
- PASS (escalated): `npm run test:backend -- tests/backend/api/checkin-routes.int.test.js`
- PASS: `npm run guard:frozen-modules`
- PASS: `npm run lint:backend`（0 errors，既有 warnings）
- PASS (escalated): `npm run test:backend -- tests/backend/db/checkin-detector.test.js tests/backend/db/checkin-recompute.test.js tests/backend/whatsapp/auto-checkin-service.test.js tests/backend/api/checkin-routes.int.test.js`（4 suites / 84 tests）
- PASS: `npm run lint:frontend`（0 errors，2 existing warnings）
- PASS (escalated): `npm --prefix frontend run test -- src/components/ReportSummaryPanel.test.js src/components/report/ReportAutoCheckinDiagnosticsPanel.test.js`（2 files / 5 tests）
- PASS (escalated): `npm --prefix frontend run build`
- Notes:
  - 首次在沙箱内执行 Jest 命中 `spawn EPERM`，原因是当前环境禁止测试进程再派生子进程，不代表业务代码失败。
  - 提权后同一组后端测试全部通过，说明本轮“自动统计简化 + 诊断接口 + 状态对账修复”改动可运行。
  - 新增后台“自动统计诊断”面板，前端直接查询 `/api/whatsapp/auto-checkin/diagnostics/*`，无需再进容器手工跑排查脚本。

## 2026-04-26 诊断入口收敛为发送前审核排错工具
- PASS: `npm run guard:frozen-modules`
- PASS: `npm run lint:frontend`（0 errors，2 existing warnings）
- PASS: `npm --prefix frontend run test -- src/components/ReportSummaryPanel.test.js src/components/report/ReportAutoCheckinDiagnosticsPanel.test.js`（2 files / 5 tests）
- PASS: `npm --prefix frontend run build`
- Notes:
  - 未修改“发送统计报告”按钮和发送流程。
  - 自动统计诊断面板默认不展开、不自动查询；管理发现状态不正常时手动打开查询原因，并可导出 JSON 数据。

## 2026-04-26 前端初始化顺序修复
- PASS: `npm run guard:frozen-modules`
- PASS: `npm run lint:frontend`（0 errors，2 existing warnings）
- PASS (escalated after sandbox spawn EPERM): `npm --prefix frontend run test -- src/components/ReportSummaryPanel.test.js src/components/report/ReportAutoCheckinDiagnosticsPanel.test.js src/components/UserCard.test.js`（3 files / 8 tests）
- PASS: `npm --prefix frontend run build`
- Notes:
  - 修复 `App.vue` 中 `watch` 在 `ungroupedUsers` 声明前读取导致的生产构建运行时 `Cannot access ... before initialization`。
  - 未修改“发送统计报告”按钮和发送流程。

## 2026-04-26 发送统计非法日期阻断修复验证
- `npm run test:backend -- tests/backend/db/checkin-recompute.test.js --runInBand`
  - 第一次：失败，原因是新增测试断言用数字 `user.id` 查询字符串 Set。
  - 修复后：通过，11 tests passed。
  - 备注：命令在 sandbox 内首次因 Jest worker `spawn EPERM` 被阻止，已按授权在 sandbox 外重跑。
- `npm run guard:frozen-modules`：通过。
- `npm run lint:backend`：通过，存在仓库既有 warning；本次变更无 lint error。
- 追加验证：`node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.config.js --runInBand tests/backend/db/checkin-recompute.test.js`：通过，11 tests passed。

## 2026-04-26 管理员卡片最终裁定规则验证
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.config.js --runInBand tests/backend/db/checkin-recompute.test.js`：通过，11 tests passed。
- `npm run lint:backend`：通过，无 error；存在 40 个仓库既有 warning。
- `npm run guard:frozen-modules`：通过。

## 2026-04-27 自动打卡三态一致性根治验证
- PASS: `npm run test:backend -- tests/backend/db/checkin-recompute.test.js`（14 tests）
- PASS: `npm run test:backend -- tests/backend/db/checkin-detector.test.js`（47 tests）
- PASS (escalated after sandbox spawn EPERM): `npm run test:backend`（25 suites / 213 tests）
- PASS (escalated after sandbox spawn EPERM): `npm --prefix frontend run test -- src/components/report/ReportAutoCheckinDiagnosticsPanel.test.js`（1 test）
- PASS: `npm run guard:frozen-modules`
- Notes:
  - 新增回归覆盖：重置后 `unreadDays=1` 用户收到“一日读经完成”后立即转绿；记录与 reading-status 已读但卡片未转绿时自动修复并留痕；管理员在打卡后裁定未读时一致性校验不覆盖最终结果。
  - sandbox 内全量后端/前端组件测试首次出现 `spawn EPERM`，已按授权在 sandbox 外重跑并通过。
  - 未触碰冻结模块；冻结模块 guard 通过。

## 2026-04-29 自动打卡 04:05 业务日边界修复验证
- `npm run test:backend -- tests/backend/db/checkin-detector.test.js tests/backend/db/local-db.test.js tests/backend/server-cron.test.js`：通过，3 suites / 67 tests。
- `npm run guard:frozen-modules`：通过。
- `npm run lint:backend`：通过，无 error；存在 41 个仓库既有 warning。
- 备注：定向 Jest 首次在 sandbox 内因 worker `spawn EPERM` 失败，已按授权在非沙箱重跑并通过。

## 2026-04-30 04:05 cutover 去环境差异验证
- `npm run test:backend -- tests/backend/db/checkin-detector.test.js tests/backend/db/local-db.test.js tests/backend/server-cron.test.js`：通过，3 suites / 67 tests。
- `npm run guard:frozen-modules`：通过。
- `npm run lint:backend`：通过，无 error；存在 41 个仓库既有 warning。
- 新增断言：`2026-04-30T00:13:55+08:00` 必须归入 `2026-04-29`。

## 2026-04-30 滚动欠读最终规则验证
- 首次定向 Jest 在 sandbox 内出现 `spawn EPERM`，按授权在非沙箱重跑。
- 首次非沙箱定向 Jest 并行 worker 出现 Node OOM；随后重新运行并通过。
- PASS: `npm run test:backend -- tests/backend/db/checkin-recompute.test.js tests/backend/db/checkin-detector.test.js tests/backend/domain/reporting/statistics-service.test.js`（3 suites / 70 tests）。
- PASS: `npm run lint:backend`（0 errors，37 个仓库既有 warnings）。
- PASS: `npm run guard:frozen-modules`。
- PASS: `npm run test:backend`（25 suites / 218 tests / 3 snapshots）。
- 新增/调整断言：
  - timestamp 来源记录在 04:05 前按上一 cutover 日展开覆盖日期。
  - 冻结用户保持特殊规则：一条正式记录直接解冻并清零欠读。
  - 统计只看卡片欠读天数，`effectiveReadUserIds` 不再遮蔽未读提醒。
  - 发送统计前诊断不再把“当天有记录但卡片未绿”作为 mismatch。

## 2026-05-02 自动打卡状态引擎小范围重构验证

- `npm run test:backend -- tests/backend/whatsapp/auto-checkin-service.test.js tests/backend/domain/checkin-state-engine.test.js tests/backend/api/checkin-routes.int.test.js tests/backend/db/checkin-recompute.test.js tests/backend/db/checkin-detector.test.js tests/backend/domain/reporting/statistics-service.test.js tests/backend/server-cron.test.js`
  - 首次沙箱内失败：`Error: spawn EPERM`（Jest worker 受限）。
  - 沙箱外复跑通过：7 suites / 103 tests / 3 snapshots。
- `npm run test:backend`
  - 通过：26 suites / 221 tests / 3 snapshots。
- `npm run lint:backend`
  - 通过：0 errors / 37 existing warnings。
- `npm run guard:frozen-modules`
  - 通过。

## 2026-05-02 最终复跑（状态诊断文案调整后）

- `npm run test:backend -- tests/backend/db/checkin-recompute.test.js tests/backend/domain/checkin-state-engine.test.js tests/backend/whatsapp/auto-checkin-service.test.js tests/backend/api/checkin-routes.int.test.js`
  - 通过：4 suites / 47 tests。
- `npm run test:backend`
  - 通过：26 suites / 221 tests / 3 snapshots。
- `npm run lint:backend`
  - 通过：0 errors / 37 existing warnings。
- `npm run guard:frozen-modules`
  - 通过。

## 2026-05-02 自动用户统计群组编辑修复验证

- `npm run test:backend -- tests/backend/api/contacts.int.test.js tests/backend/db/checkin-detector.test.js`
  - 首次沙箱内失败：`Error: spawn EPERM`（Jest worker 受限）。
  - 沙箱外复跑通过：2 suites / 56 tests。
- `npm run test:backend`
  - 通过：26 suites / 223 tests / 3 snapshots。
- `npm run lint:backend`
  - 通过：0 errors / 37 existing warnings。
- `npm run guard:frozen-modules`
  - 通过。

## 2026-05-11 自动打卡语义解析与诊断降噪验证
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.config.js --runInBand tests/backend/db/checkin-detector.test.js tests/backend/db/checkin-diagnostics-issue-service.test.js`：通过，2 个 suite / 59 个测试。
- `npm run lint:backend`：通过，保留既有 37 个 warning，无 error。
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.config.js --runInBand`：通过，27 个 suite / 233 个测试 / 3 个 snapshots。
- `npm run guard:frozen-modules`：通过；首次沙箱内 git spawn EPERM，已按流程提权重跑通过。
- `npm --prefix frontend run test -- src/components/report/ReportAutoCheckinDiagnosticsPanel.test.js`：通过，1 个测试；首次沙箱内 esbuild spawn EPERM，已按流程提权重跑通过。
- JSON 回放：`auto-checkin-diagnostics-2026-05-10.json` 用新诊断逻辑重算 `consistencyIssues` 为 0。
- 补充验证（新增“已读三日”覆盖后）：targeted 后端测试通过，2 个 suite / 60 个测试；全量后端测试通过，27 个 suite / 234 个测试 / 3 个 snapshots。

## 2026-05-11 GitHub Actions validate 工作流验证

## 2026-05-13 Auto-checkin evidence export bundle verification
- PASS: `npm --prefix frontend run test -- src/components/report/ReportAutoCheckinDiagnosticsPanel.test.js`
  - Result: 1 test file passed, 2 tests passed.
  - Coverage: diagnostics panel still lazy-loads diagnostics/logs; export button now downloads a fresh evidence bundle containing diagnostics, audit logs, two-day messages, two-day checkin records, users, contacts, and auto-checkin config.
- PASS: `git diff --check -- frontend\\src\\services\\api.js frontend\\src\\components\\report\\ReportAutoCheckinDiagnosticsPanel.vue frontend\\src\\components\\report\\ReportAutoCheckinDiagnosticsPanel.test.js`
  - Result: no whitespace errors.

- `npm run test:backend -- tests/backend/whatsapp/messaging.test.js`：通过，1 suite / 7 tests。
- `pnpm --dir frontend run build`：通过。
- 说明：本地首次沙箱内 Jest/Vite 因子进程 `spawn EPERM` 失败，按流程提权复跑通过；GitHub Actions Linux runner 不应受该沙箱限制。
