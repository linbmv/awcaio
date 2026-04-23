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
