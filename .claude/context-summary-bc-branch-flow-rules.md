## 项目上下文摘要（bc-branch-flow-rules）
生成时间：2026-03-12 15:25:00 +0800

### 1. 相似实现分析
- **实现1**: `.claude/00-核心保护说明.md:1-99`
  - 模式：先定义“最高优先级原则”，再给出禁止事项与执行前检查。
  - 可复用：规则文件采用“原则 + 禁止 + 引导”结构。
  - 需注意：必须把《读经计划》《圣徒日历》保护链路放在所有流程规则之上。

- **实现2**: `.claude/01-每日读经与圣徒日历保护清单.md:15-202`
  - 模式：提供可执行清单（入口文件、测试护栏、执行前检查、结论）。
  - 可复用：对分支策略同样需要“可执行判断表 + 操作流程 + 风险边界”。
  - 需注意：结论必须能映射到具体文件和测试，不做抽象空话。

- **实现3**: `.claude/context-summary-legacy-update-button-refresh.md:1-57`
  - 模式：任务型上下文文档包含“相似实现、可复用组件、验证策略、风险点”。
  - 可复用：本次也需要先给出 c/b/main 关系证据，再写固定规则。
  - 需注意：只收口必要改动，不引入额外抽象。

### 2. 当前分支关系证据
- 当前所在分支：`feature/multi-group-ops-foundation`（c）。
- c 与 b（`fix/legacy-update-refresh-bridge`）去重提交对比显示：
  - b 侧显式独有：`c2d50bf`、`abafc26`、`fda3044`
  - c 侧已有等效二维码修复：`8c2761d` + `79510cb`
- c 与 main（`origin/main`）对比显示 main 独有提交：`f036e69`（baileys 版本更新）。
- `package.json` 当前已是 `baileys: ^7.0.0-rc.9`，功能上不落后该点。

### 3. 可复用组件清单
- `frontend/src/App.vue`：旧首页更新按钮错误提示链路。
- `package.json`：依赖版本与脚本基线。
- `.claude/00-核心保护说明.md`：规则文档风格模板（原则型）。
- `.claude/01-每日读经与圣徒日历保护清单.md`：规则文档风格模板（清单型）。
- `.claude/operations-log.md`：编码前/后声明留痕位置。
- `.claude/verification-report.md`：本轮验证结论落盘位置。

### 4. 测试与验证策略
- 分支差异验证：`git log --left-right --cherry-pick ...`
- 文件差异验证：`git diff origin/main -- package.json`、`git diff fix/... -- frontend/src/App.vue`
- 功能验证：
  - `npm --prefix frontend run test`
  - `npm --prefix frontend run build`

### 5. 依赖与集成点
- 规则文档集成点：`.claude/02-bc-分流提交规则.md`
- 旧首页错误提示修复集成点：`frontend/src/App.vue` 的 `runUpdateWorkflow()` 异常分支。
- 保护链路约束来源：`00` / `01` 两份固定说明。

### 6. 技术选型理由
- 选择“c 作为未来主线，b 只回收通用修复”，可最小化双线维护成本。
- 用“每次提交 10 秒判断表”替代人工口头判断，减少误回收和漏回收。
- 对 b 的差异仅吸收对 c 仍缺失的通用细节（本次为旧首页错误 message 优先级），避免重复搬运已等效合入内容。

### 7. 关键风险点
- 若把多群组专属改动回收到 b，会污染单群稳定线。
- 若忽略《读经计划》《圣徒日历》保护边界，可能破坏最高优先级链路。
- 若只看提交哈希而不做文件级对比，会误判“未同步”并导致重复 cherry-pick。
