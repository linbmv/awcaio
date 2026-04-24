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
