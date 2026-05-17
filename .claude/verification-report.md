# 全项目审查报告（再次全面审核）

- 审核时间：2026-05-17
- 审核分支：`release/unified`（最近提交 `71d4c1a`）
- 审核范围：整改清单 5 Critical + 7 Major 闭环复审 + 全项目独立审查
- 审核方式：Claude Code 静态核验 + 本地测试基线 + Codex 双模型审查（SESSION_ID `019e3593-46bd-7553-98c9-863f51a090c8`）

---

## 一、审核摘要

本次审核以 [.claude/plan/remediation-plan.md](plan/remediation-plan.md) 为基线，核对整改清单全部 5 Critical + 7 Major 的代码落地情况，同时由 Codex 进行独立架构审查作为交叉验证。

- ✅ **整改清单声明的 5C + 7M 全部实地核验通过**，代码、注释、回路一致，符合冻结模块红线。
- ⚠️ **后端测试 332/333 通过**，1 个 flaky（[tests/backend/db/checkin-recompute.test.js](../tests/backend/db/checkin-recompute.test.js) 因 Windows EPERM 文件锁竞争失败；单跑 16/16 通过）。
- ✅ **前端测试 61/61、16 suites 全过**。
- 🆕 **Codex 独立审查发现 1 个新 Critical**：旧 `POST /send-statistics` 假成功路由仍可被前端调用（整改清单未覆盖）。
- 🆕 **Codex 揭示 5 个架构层 Major**：消息渲染 / 模板校验 / 统计口径 / 打卡状态归一 / 状态写入副作用 — 均为「已有统一核心但未完全收敛」问题，不阻塞投产但需后续治理。
- ⚠️ **.env.example 漏文档化** M9 的 `BAILEYS_HISTORY_FILTER`、M10 的 `WHATSAPP_DEFAULT_LEASE_TTL_MS`。

---

## 二、整改清单复核（5 Critical + 7 Major）

| # | 标题 | 关键证据 | 结论 |
|---|---|---|---|
| C1 | JWT access/refresh 类型区分 | [backend/auth/jwt.js:13-54](../backend/auth/jwt.js#L13-L54) 引入 `TOKEN_TYPES` + `verifyAccessToken/verifyRefreshToken` 双校验；[backend/middleware/auth.js:74-85](../backend/middleware/auth.js#L74-L85) 只接受 access | ✅ 通过 |
| C2 | CORS allowlist | [server.js:108-125](../server.js#L108-L125) `CORS_ALLOWED_ORIGINS` 解析 + 默认空允许同源；[.env.example:32-35](../.env.example#L32-L35) 文档化 | ✅ 通过 |
| C3 | 前端 ARIA + 焦点陷阱 | [frontend/src/composables/use-focus-trap.js](../frontend/src/composables/use-focus-trap.js) Tab/Shift+Tab 循环 + 前焦还原 | ✅ 通过 |
| C4 | 反馈层（toast + confirm） | [frontend/src/stores/feedback-store.js](../frontend/src/stores/feedback-store.js) Pinia store；扫描确认全前端无 `window.alert`/`window.confirm` 残留 | ✅ 通过 |
| C5 | axios 统一 | [frontend/src/services/http-client.js](../frontend/src/services/http-client.js) 拦截器自动注入 token；前端 `fetch` 仅保留在 SSE 流（合理） | ✅ 通过 |
| M6 | 打卡仓库写路径原子化 | [backend/repositories/_shared.js:79-89](../backend/repositories/_shared.js#L79-L89) `updateCheckinRecords` 包装 `updateJSON`；[checkin-repository.js](../backend/repositories/checkin-repository.js) 6 个写路径全部走该 API | ✅ 通过 |
| M7 | `updateJSON` 原子 API | [backend/data-store.js:153-195](../backend/data-store.js#L153-L195) 共享 `writeQueues` + 临时文件 + rename retry + mutator 抛错不写 | ✅ 通过 |
| M8 | 设备 token SHA-256 hash | [backend/routes/device-manager.js:14-25](../backend/routes/device-manager.js#L14-L25) `hashToken` + `timingSafeEqualHex`；所有写路径主动 `delete device.token` | ✅ 通过 |
| M9 | Baileys 历史消息窗口过滤 | [api/whatsapp-enhanced.js:511-535](../api/whatsapp-enhanced.js#L511-L535) yesterday windowStart 之前消息直接 continue；`BAILEYS_HISTORY_FILTER=off` 提供 escape hatch | ✅ 通过 |
| M10 | lease 默认 5min TTL | [backend/services/whatsapp/connection-enhanced.js:17-20,79-107](../backend/services/whatsapp/connection-enhanced.js#L17-L107) `DEFAULT_LEASE_TTL_MS=300000`；显式 `ttlMs` 与 `0` 仍优先 | ✅ 通过 |
| M11 | trigger-message 鉴权统一 | [api/trigger-message.js](../api/trigger-message.js) handler 已清空 `isAdmin`；[server.js:181-182](../server.js#L181-L182) 挂载层加 `requireAdminAuth` | ✅ 通过 |
| M12 | 调度器存储收口 | [backend/scheduler.js:156-197](../backend/scheduler.js#L156-L197) `saveConfig` → `writeJSON`，`incrementSentCount` → `updateJSON` 精准 mutator，杜绝整文件覆盖 | ✅ 通过 |

---

## 三、测试基线

```text
后端：Test Suites: 1 failed, 44 passed, 45 total
      Tests:       1 failed, 332 passed, 333 total
      Snapshots:   3 passed, 3 total
      Time:        24.964 s

前端：Test Files  16 passed (16)
      Tests       61 passed (61)
```

### 后端唯一失败用例分析

- **位置**：[tests/backend/db/checkin-recompute.test.js](../tests/backend/db/checkin-recompute.test.js) `锁定记录后按未锁定记录重新计算用户状态与 reading-status`
- **错误**：`EPERM: operation not permitted, rename '...tmp' -> 'local-data.json'`
- **栈**：`renameWithRetry (backend/data-store.js:41) → task → writeJSON → writeData → users-repository:26 → recomputeUserStateFromRecordChange`
- **复测**：单跑该用例 16/16 全通过（2.343s）
- **结论**：Windows + 杀毒/索引服务在 jest 并发下偶发持有句柄，5 次 25ms 退避不够。**非真实业务 bug，但暴露 retry 策略偏紧**。

---

## 四、Codex 独立审查（交叉验证）

按 CLAUDE.md 3.1 强制规范执行 `npm run review:codex:new`（首次因 Codex CLI sandbox 拒绝 PowerShell 失败，重试成功）：

```json
{
  "success": true,
  "SESSION_ID": "019e3593-46bd-7553-98c9-863f51a090c8",
  "agent_messages": "[非空，完整架构审查正文]"
}
```

### Critical（必须修复才能投产）

#### CX-1. 旧 `/send-statistics` 路由"伪成功"（整改清单未覆盖）🆕

**证据：**
- [backend/routes/statistics.js:196-207](../backend/routes/statistics.js#L196-L207)：handler 只做 `console.log('Sending statistics:', { length })` + `res.json({ success: true, message: '统计信息已发送' })`，**完全没有调用任何 WhatsApp 发送 API**
- [frontend/src/services/api.js:128-131](../frontend/src/services/api.js#L128-L131)：`sendStatistics(stats, channel='notification')` 仍指向 `/send-statistics`
- [frontend/src/stores/user-store.js:161-164](../frontend/src/stores/user-store.js#L161-L164)：`sendStatistics(stats)` 仍暴露给 UI

**影响：** 任何调用此接口的客户端/集成会得到"统计信息已发送"的假成功反馈，但实际什么都没发，违背 Debug-First 原则；与真正的发送出口 `/statistics-to-channel`（已统一）形成误导性双轨。

**建议修复：**
1. 立即删除 [backend/routes/statistics.js:196-207](../backend/routes/statistics.js#L196-L207) 整段路由（或改返回 410 Gone）。
2. 删除 [frontend/src/services/api.js:128-131](../frontend/src/services/api.js#L128-L131) `sendStatistics` 方法。
3. 删除 [frontend/src/stores/user-store.js:161-164](../frontend/src/stores/user-store.js#L161-L164) 包装函数。
4. 全仓 grep 确认无其他调用点。

### Major（投产前应修复，架构层）

| # | 问题 | 关键证据 |
|---|---|---|
| MX-1 | 消息渲染多出口规则不一致 | [backend/scheduler.js:263-309](../backend/scheduler.js#L263-L309) 严格校验 `{READING}/{SAINT}` + `includeDailyPlan`；但 [backend/services/whatsapp/messaging.js:46-58](../backend/services/whatsapp/messaging.js#L46-L58) 的 `sendReadingPackages` 仅替换读经 YEAR、圣徒原样、空内容静默跳过；[scheduler.js:442-448](../backend/scheduler.js#L442-L448) 又重复 YEAR 替换 |
| MX-2 | 前后端模板校验各自维护 | [frontend/src/composables/use-message-sender.js:27-50](../frontend/src/composables/use-message-sender.js#L27-L50) 维护允许占位符与 `includeDailyPlan` 校验；[api/scheduled-messages-routes.js:249-280](../api/scheduled-messages-routes.js#L249-L280) 只校验 `template/content` 必填，前端挡住的 API 可绕过 |
| MX-3 | 统计口径部分统一，群过滤/UI 计数仍分裂 | 核心统计在 [backend/domain/reporting/statistics-service.js:134-180](../backend/domain/reporting/statistics-service.js#L134-L180) 已统一；但群过滤在 [backend/routes/statistics.js:122-163](../backend/routes/statistics.js#L122-L163) 和 [api/whatsapp-enhanced.js:1043-1066](../api/whatsapp-enhanced.js#L1043-L1066) 各写一份；前端 [App.vue:359-368,402-407](../frontend/src/App.vue#L359-L407) 又本地计算 frozen/isRead/unreadDays |
| MX-4 | 打卡状态归一/比较规则重复实现 | 核心引擎 [backend/domain/checkin/checkin-state-engine.js:9-33](../backend/domain/checkin/checkin-state-engine.js#L9-L33)；但 `reading-state-event-model.js:17-31`、`recompute-service.js:165-181,267-270`、`checkin-consistency-service.js:13-26`、`reconciliation-service.js:4-7`、`checkin-diagnostics-issue-service.js:39-44` 各自重复 |
| MX-5 | 状态写入出口分裂（审计副作用不一致） | 命令路径 [reading-state-command-service.js:39-105](../backend/domain/reading-state/reading-state-command-service.js#L39-L105) 完整事件/状态/审计/reading-status/live sync；自动事件 [event-service.js:72-96](../backend/domain/checkin/event-service.js#L72-L96)；锁定更正 [api/whatsapp-api.js:2117-2192](../api/whatsapp-api.js#L2117-L2192) 直接拼 before/after；回算 [recompute-service.js:612-650](../backend/domain/checkin/recompute-service.js#L612-L650) 缺等量审计事件 |

### Minor（投产后可清理）

- **mx-1**. `resetDailyStatus` 在 [backend/repositories/users-repository.js:108-119](../backend/repositories/users-repository.js#L108-L119) 仍导出且绕过状态引擎；当前 cron 已切到 `applyDailyUnreadProgress`，未见生产调用 → 历史残留。
- **mx-2**. `backend/domain/reporting/statistics-orchestrator.js:32-40` 的 `generateAndSendStatistic` 未见生产引用，真实发送在 `messaging.sendStatistics` → 残留。
- **mx-3**. [backend/routes/content.js](../backend/routes/content.js) 同时承担：触发 cron（:199-205）/ 写用户读经状态（:399-418）/ 发送每日计划（:508-524）→ 路由模块跨域。

### Codex 统一方案建议

- **单一渲染出口**：建立 `renderMessageTemplate()` 集中处理 YEAR/DATE/WEEKDAY/CHAPTER/READING/SAINT + 缺失报错 + 未替换占位符检查；scheduler / sendReadingPackages / send-daily-plan / 即时发送统一调用。
- **单一统计出口**：保留 `statistics-service` 作纯计算，新增 `buildStatisticsForGroup(groupId)` 负责群成员解析、过滤、summary/text/mentions；废弃 `/send-statistics`。
- **单一状态写入出口**：收敛为 `ReadingStateWriteService.applyMutation()` 统一写状态/reading-status/事件/审计/live sync；命令、打卡、锁定、回算、reset、一致性修复全部只走此出口。

---

## 五、新增本地审查发现（配置/隐患）

### 配置文档化遗漏

- ⚠️ [.env.example](../.env.example) **未文档化** M9 引入的 `BAILEYS_HISTORY_FILTER`（值 `off` 关闭过滤的 escape hatch）。
- ⚠️ [.env.example](../.env.example) **未文档化** M10 引入的 `WHATSAPP_DEFAULT_LEASE_TTL_MS`（默认 300000，可调）。

**建议：** 投产前补齐 `.env.example` 文档，避免运维不知道 escape hatch 存在。

### Windows 文件系统弹性

- [backend/data-store.js:10-12](../backend/data-store.js#L10-L12) `RENAME_MAX_ATTEMPTS=5`、`RENAME_RETRY_DELAY_MS=25`（累计最长 ~375ms）。在 Windows + 杀毒/索引服务高并发场景下偶发 EPERM 失败。
- **建议**（Minor）：提升至 7 次 + 基础 50ms 指数退避（累计 ~1.5s），或仅在 `process.platform === 'win32'` 时启用更长退避。

---

## 六、综合评分与决策

### 评分维度

| 维度 | 评分 | 依据 |
|---|---|---|
| **代码质量** | 92 | M6-M12 实现规范、注释清晰、原子化扎实；统一鉴权中间件；命名/风格一致 |
| **测试覆盖** | 85 | 333 用例 + 25+ 新增；1 个 flaky 暴露 Windows 退避问题 |
| **规范遵循** | 88 | 全中文注释/文档；冻结模块红线 0 越权；`.env.example` 漏 M9/M10 扣 2 分 |
| **需求匹配** | 84 | 整改清单 5C+7M 全闭环 vs 原 5C+9M（M13/M14 留待后续 — 投产前可接受）；遗漏 `/send-statistics` 假成功 |
| **架构一致** | 78 | Codex 揭示 5 处"统一核心未完全收敛"裂缝（渲染/模板校验/统计口径/状态归一/写入副作用） |
| **风险评估** | 88 | 冻结模块红线遵守；feature flag escape hatch；commit 粒度 = 回滚粒度 |

### 综合：**85.8 / 100**

### 决策

按 CLAUDE.md 决策规则：**80-89 分 → 仔细审阅后决策**。

**结论：投产前必须修复 1 个新 Critical，其余 Major 可列入投产后第二轮迭代。**

#### 必修（阻塞投产）

1. **CX-1 `/send-statistics` 假成功路由**：删除路由 + 前端调用清理（预计 < 1 小时）。

#### 强烈建议（投产前补齐，1-2 小时）

2. 补齐 [.env.example](../.env.example) 中 `BAILEYS_HISTORY_FILTER` 与 `WHATSAPP_DEFAULT_LEASE_TTL_MS` 文档。
3. 提升 [data-store.js](../backend/data-store.js) rename 退避（Windows 弹性）。

#### 投产后第二轮（架构治理）

4. **MX-1 到 MX-5**：按 Codex 提出的"三个单一出口"方案分批收敛。建议作为 release/unified 之后的 `feature/three-singletons` 分支单独迭代，每个出口配回归测试。

#### 维持原计划

- **M13** 组件臃肿拆分、**M14** vue-i18n → 投产后 P2 不阻塞。

---

## 七、Codex 审查执行记录（CLAUDE.md 3.1 合规）

| 检查项 | 状态 |
|---|---|
| 执行 `npm run review:codex:new` | ✅ 已执行 |
| `success === true` | ✅ |
| `SESSION_ID` 非空 | ✅ `019e3593-46bd-7553-98c9-863f51a090c8` |
| `agent_messages` 非空 | ✅ 完整正文 |
| 首次失败重试 | ✅ 第一次因 Codex sandbox 拒绝 PowerShell（`-Command Get-ChildItem ...` 与 `python - <<'PY' ...` 被 `rejected: blocked by policy`），重试成功 |
| 结果回传规范 | ✅ 摘要/Critical/Major/Minor/可执行整改建议 已分级 |

---

**报告生成时间**：2026-05-17
**生成方**：Claude Code（独立静态核验）+ Codex（架构审查）+ 本地 jest/vitest（基线测试）
