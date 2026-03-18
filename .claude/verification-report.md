## 📋 代码审查报告（/ccg:review）
生成时间：2026-03-18

### 审查范围
- 变更文件（git 统计）：26 个文件，+9603 / -11441（包含 `data/*.json` 等运行数据变更）
- 多模型结果：
  - Codex（后端）SESSION_ID：`019d00af-daff-7c00-865d-d5366c07e70f`
  - Gemini（前端）SESSION_ID：`328a103b-e888-4c6e-a73b-1a19fe25f0c2`

### 本地验证（已执行）
- 后端：`npm run test:backend` → 18 suites / 141 tests 全部通过
- 前端：`npm run test:frontend` → 4 files / 23 tests 全部通过
- 前端构建：`npm run build-frontend` → 构建成功

---

## Critical（必须修复后才能合并/部署）

### 1) 新增源代码文件必须纳入 git，避免干净环境 `ERR_MODULE_NOT_FOUND`
- 说明：该问题来自“新增文件未被纳入版本控制”。
- 当前状态：✅ 已将关键新增源代码文件加入暂存区（staged），不再是阻断项。

---

## Major（本轮已按要求修复并通过验证）

### 2) `updateBatchProcessState` 并发“读-改-写覆盖”风险（已修复）
- 原因：并发调用会互相覆盖 groups 游标。
- 修复：对 batch-process-state 的更新增加串行队列，保证读-改-写原子性。
- 证据：
  - 实现修复位置：[backend/repositories/checkin-repository.js:593-654](backend/repositories/checkin-repository.js#L593-L654)
  - 调用点不变：[backend/auto-checkin-service.js:404-410](backend/auto-checkin-service.js#L404-L410)

### 3) `backend/local-db.js` interval 未捕获异步异常、且可能阻止一次性进程退出（已修复）
- 修复：
  - 启动清理与 interval 回调均包裹 `.catch(...)`
  - 对 interval 调用 `unref?.()`，避免阻塞一次性脚本进程退出
- 证据：[backend/local-db.js:125-137](backend/local-db.js#L125-L137)

### 4) gracefulShutdown 未停止 debugScheduler（已修复）
- 修复：在 `gracefulShutdown` 增加 `registry.get('debugScheduler')?.stop?.()`
- 证据：[server.js:73-83](server.js#L73-L83)

---

## Minor（不阻断合并）

### 5) `registry.get()` 重复取值，建议局部缓存一次（Codex）
- 证据：
  - [api/scheduled-messages-routes.js:95-97](api/scheduled-messages-routes.js#L95-L97)
  - [api/reading-report-config.js:61-63](api/reading-report-config.js#L61-L63)
  - [api/trigger-message.js:30-35](api/trigger-message.js#L30-L35)

### 6) `/api/trigger-message` 对 `id` 缺失的错误返回可更可控（Codex）
- 证据：未校验 `id` 直接 trigger：[api/trigger-message.js:18-36](api/trigger-message.js#L18-L36)

### 7) 前端“未分组”虚拟标签计数样式与其他标签不一致（Gemini）
- 证据：[frontend/src/App.vue:35-40](frontend/src/App.vue#L35-L40)

---

## Suggestion（可选优化）

### 8) registry 增加 `delete/clear`，测试避免 `set(undefined)`（Codex）（已落实）
- 已实现：
  - 新增 `registry.delete(name)` / `registry.clear()`：[backend/service-registry.js:6-25](backend/service-registry.js#L6-L25)
  - 测试清理由 `set(undefined)` 改为 `delete()`：[tests/backend/api/scheduled-messages-routes.test.js:75-77](tests/backend/api/scheduled-messages-routes.test.js#L75-L77)
- 验证：`npm run test:backend` 全量通过

### 9) 前端发送 workflow 仍依赖 localStorage 做 `@lid` 映射（Gemini）
- 证据：[frontend/src/composables/use-send-workflow.js:44-55](frontend/src/composables/use-send-workflow.js#L44-L55)

---

## 总体评价
- 代码质量：良好（拆分方向正确，关键并发/生命周期问题已修复）
- 是否可合并：**是（你要求的 3 个 Major 已修复且测试/构建验证通过）**
  - 备注：提交前建议再看一次 `git diff --staged`，确保关键新增源代码都在提交集中。