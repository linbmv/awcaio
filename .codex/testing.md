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
