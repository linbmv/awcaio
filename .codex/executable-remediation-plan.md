# 可执行合并版修复方案

- 项目：`awcaio`
- 日期：2026-05-14
- 版本：v1 merged
- 合并来源：
  - `.codex/review-report.md`
  - `.codex/remediation-plan.md`
  - `.claude/review-remediation-plan.md`
- 目的：把“上线阻塞项”和“双模型审查工程债”合并为可逐项授权、逐项验证、逐项回填的执行计划。
- 当前状态：计划整理完成；尚未修改业务代码。

---

## 0. 执行总原则

1. **先修阻塞，再修工程债**：认证、PII、权限、运行环境优先于重构和体验优化。
2. **逐项授权**：每一项开始前都向用户说明范围、风险、拟改文件和验证命令，得到确认后再改代码。
3. **冻结优先**：涉及每日读经计划、圣徒日历/属灵书籍、消息发送链路，必须单独确认。
4. **联系人 CRUD 特别处理**：AGENTS 当前未把联系人列入默认冻结路径，但 `.claude` 方案将其视为冻结；本计划中凡触及联系人存储/CRUD 的项均标为“需确认”。
5. **不静默兜底**：运行时能力不一致、写入失败、认证失败都必须明确暴露，不能伪成功。
6. **小步可验证**：每项完成后至少运行针对性测试；P0 完成后运行完整验证矩阵。
7. **结果回填**：每项状态记录为 `pending / approved / done / skipped / blocked`，并写入 `.codex/operations-log.md` 与 `.codex/testing.md`。

---

## 1. 推荐执行顺序总览

| 阶段 | 编号 | 事项 | 优先级 | 是否需用户确认 |
|---|---:|---|---|---|
| P0 | R1 | 高风险 API 认证加固 | Critical | 是，触及消息发送 |
| P0 | R2 | PII / 运行时数据入库与 Docker context 隔离 | Critical | 是，涉及数据文件策略 |
| P0 | R3 | 目录 public/full 最小权限字段投影 | Critical | 是，涉及联系人目录可见性 |
| P0 | R4 | P0 权限测试与 CI 安全门禁 | Critical | 是 |
| P1 | R5 | Node / SQLite / Docker 运行基线统一 | Major | 是 |
| P1 | R6 | 联系人写入事务化与 JSON RMW 加锁 | Major | 是，触及联系人 CRUD |
| P1 | R7 | 导入、分页、ZIP/XLSX 边界加固 | Major | 是，触及联系人导入 |
| P1 | R8 | 备份/恢复一致性 | Major | 是 |
| P1 | R9 | 消息仓库双写语义与 runtime DB 索引 | Major | 是 |
| P1 | R10 | 助理/目录密码强度与会话策略 | Major | 是 |
| P2 | R11 | WhatsApp 连接并发半就绪修复 | Major | 是 |
| P2 | R12 | Baileys `fromMe` 字段修复 | Major | 是 |
| P2 | R13 | 动态 import smoke 与死分支清理 | Major | 是 |
| P2 | R14 | 请求级 traceId | Medium | 是 |
| P2 | R15 | 服务启动 readiness / listen 顺序 | Medium | 是 |
| P2 | R16 | data-store 写队列与 Windows rename 原子性 | Medium | 是 |
| P2 | R17 | 检测异常上下文补齐 | Medium | 是，可能触及打卡链路 |
| P2 | R18 | 前端 UTF-8 / 文本复制体验 | Low | 是 |
| P3 | R19 | 业务日边界复核 | Major | 是，触及打卡/统计语义 |
| P3 | R20 | 自动打卡多存储原子化 | Major | 是，触及自动统计/打卡 |
| P3 | R21 | 自动提升用户死代码处理 | Medium | 是，触及打卡用户流转 |
| P3 | R22 | 调度器“假成功”修复 | Major | 是，触及调度/发送链路 |
| P3 | R23 | 发送超时重复发送风险 | Major | 是，触及消息发送冻结域 |
| P3 | R24 | BaileysAdapter 签名与统计字段不匹配 | Major | 是，触及统计/发送链路 |
| P4 | R25 | 超长文件拆分 | Medium | 是，建议另开重构批次 |
| P4 | R26 | 前端 fetch/axios 与 store/service 分层 | Low | 是 |
| P4 | R27 | 文档与运行手册更新 | Low | 是 |

---

## 2. P0：上线阻塞项

### R1. 高风险 API 认证加固

- 状态：done（2026-05-14，已完成最小路由级认证加固与回归测试）
- 来源：`.codex` P0-1 + 审查报告 C1
- 为什么要做：当前存在匿名发送消息、触发通知、读取 QR、读取消息历史的风险，属于上线阻塞。
- 拟改范围：
  - `api/instant-message.js`
  - `api/notification.js`
  - `api/whatsapp-api.js`
  - `server.js`
  - 相关后端 API 测试
- 主要动作：
  1. 发送类接口加 `requireAdminAuth`。
  2. QR、debug、连接控制加 `requireAdminAuth`。
  3. 消息读取、历史、增量接口至少加 `requireAssistantAuth`；若含私聊内容，建议仅 admin。
  4. `notification` 如需 webhook 模式，应使用独立签名 token，不能匿名开放。
  5. 补 401/403/200 权限测试。
- 冻结说明：触及“消息发送”相关接口，需用户明确授权。
- 验证命令：

```powershell
npm run test:backend
npm run guard:frozen-modules
```

- 给用户的解释：这是第一优先级，因为不修会导致未登录访问者可能发消息或读取 WhatsApp 敏感数据。

---

### R2. PII / 运行时数据入库与 Docker context 隔离

- 状态：done（2026-05-14，已完成忽略规则、Docker context 隔离和 pre-commit 敏感路径拦截；未删除真实数据）
- 来源：`.codex` P0-2 + 审查报告 C2
- 为什么要做：真实联系人、DB、备份、日志、Excel 不能进入 git、镜像或 CI artifact。
- 拟改范围：
  - `.gitignore`
  - `.dockerignore`
  - 数据文件提交策略
  - 可选 CI 扫描脚本
- 主要动作：
  1. 明确 `data/contacts.json` 是否为真实数据；真实数据不得提交。
  2. 忽略 `data/runtime.db*`、`data/backups/`、`*.xlsx`、`logs/`、诊断导出。
  3. Docker context 排除运行时数据。
  4. 如需示例数据，新增脱敏 sample。
- 冻结说明：涉及联系人数据策略，需用户确认哪些数据可留、哪些必须移除。
- 验证命令：

```powershell
git status --short
git check-ignore -v data/contacts.json data/runtime.db data/runtime.db-wal
```

- 给用户的解释：这是为了防止真实联系人资料被提交到仓库或打进 Docker 镜像。

---

### R3. 目录 public/full 最小权限字段投影

- 状态：done（代码与回归已通过；暂未单独提交，原因见“遗留风险/提交边界”）
- 来源：`.codex` P0-3 + 审查报告 M3
- 为什么要做：`directory_public` 当前可能拿到完整资料；后端必须完成字段裁剪，不能依赖前端隐藏。
- 拟改范围：
  - `backend/routes/directory.js`
  - `backend/middleware/auth.js`（如需补角色工具）
  - `frontend/src/views/DirectoryPage.vue`（仅展示适配）
  - 后端目录权限测试
- 主要动作：
  1. 明确角色矩阵。
  2. public role 使用 `publicProfileProjection`。
  3. full/admin/assistant 使用 `fullProfileProjection`。
  4. `directoryVisibility` 参与可见性判断。
  5. 测试 public 不返回 email、homeAddress、birthDate、relationships。
- 冻结说明：涉及联系人目录展示；按 `.claude` 口径需确认。
- 验证命令：

```powershell
npm run test:backend
npm --prefix frontend run build
```

- 给用户的解释：这是为了让公开目录只看到公开信息，防止隐私字段越权暴露。

- 完成记录：
  - 授权时间：2026-05-14，用户确认继续。
  - 修改文件：
    - `backend/routes/directory.js`
    - `tests/backend/api/contacts.int.test.js`
  - 验证命令：
    - `npm run test:backend -- tests/backend/api/contacts.int.test.js`
    - `npm run guard:frozen-modules`
    - `npm run lint:backend -- backend/routes/directory.js tests/backend/api/contacts.int.test.js`
    - `git diff --check -- backend/routes/directory.js tests/backend/api/contacts.int.test.js`
  - 验证结果：全部通过；lint 为 0 errors，仍有项目既有 warnings；diff check 仅有既有 LF→CRLF 提示。
  - 回滚方式：撤销上述两个文件中 R3 相关字段投影与测试断言变更。
  - 遗留风险/提交边界：`backend/routes/directory.js` 当前仍是未跟踪的新目录功能文件；若现在提交 R3，会把目录功能基线一起纳入提交。建议待目录功能基线统一整理后再提交 R3，或由用户明确授权创建“目录功能基线 + R3”合并提交。

---

### R4. P0 权限测试与 CI 安全门禁

  - 状态：done
- 来源：`.codex` P2-1/P2-2
- 为什么要做：防止未来新增路由再次绕过认证，防止 PII 文件进入 PR。
- 拟改范围：
  - `.github/workflows/*.yml`
  - `package.json` scripts（如需）
  - 测试文件
- 主要动作：
  1. CI 必跑 `guard:frozen-modules`、lint、完整后端测试、前端测试/构建。
  2. 加敏感文件扫描：`data/*.db*`、`data/contacts.json`、`*.xlsx`、`data/backups/**`。
  3. 加权限回归测试清单。
- 冻结说明：一般不触及业务冻结路径。
- 验证命令：

```powershell
npm run guard:frozen-modules
npm run lint
npm run test:backend
npm --prefix frontend run test
npm --prefix frontend run build
git diff --check -- .
```

- 给用户的解释：这是把人工审查发现的问题固化成自动检查，避免后续回归。

- 完成记录：
  - 授权时间：2026-05-14，用户确认继续。
  - 修改文件：
    - `.github/workflows/docker.yml`
    - `package.json`
    - `package-lock.json`
    - `scripts/precommit-pollution-scan.js`
    - `scripts/run-eslint.cjs`
    - `tests/backend/scripts/pollution-scan.test.js`
    - `frontend/src/views/AdminPage.test.js`
  - 主要结果：
    - GitHub Actions `validate` 增加 PR 触发，并固定执行冻结模块守卫、敏感文件变更扫描、lint、权限回归、全量后端测试、前端测试、前端构建。
    - 敏感文件扫描新增 `--changed` 模式，CI 可只扫描 PR/push 变更文件，避免运行时 PII/DB/Excel/备份路径进入提交。
    - 新增 `test:permissions` 权限回归脚本，显式覆盖 R1 敏感接口认证、登录角色、目录权限。
    - `run-eslint.cjs` 支持 npm 干净安装后的 `node_modules/eslint`，同时保留本地 pnpm fallback。
    - 修复 `AdminPage.test.js` 认证 mock 缺少 `role` 导致前端全量测试失败的问题。
  - 验证命令：
    - `npm run test:backend -- tests/backend/scripts/pollution-scan.test.js`
    - `npm run scan:pollution:changed -- HEAD HEAD`
    - `node scripts/precommit-pollution-scan.js .github/workflows/docker.yml package.json scripts/precommit-pollution-scan.js scripts/run-eslint.cjs tests/backend/scripts/pollution-scan.test.js`
    - `npm run lint`
    - `npm run test:permissions`
    - `npm --prefix frontend run test`
    - `npm run test:backend`
    - `npm run test:ci`
    - `git diff --check -- .`
  - 验证结果：全部通过；lint 为 0 errors，仍有项目既有 warnings；测试输出中仍有既有预期 warning/error 日志。
  - 回滚方式：撤销上述文件中 R4 相关 CI、脚本、测试 mock 变更。
  - 遗留风险：`data/contacts.json` 仍是历史已跟踪文件；R4 的变更扫描会阻断后续 PR/push 中新增或变更敏感路径，但不等同于清理历史。是否从版本库移除该已跟踪文件需单独确认。

---

## 3. P1：数据一致性与运行可靠性

### R5. Node / SQLite / Docker 运行基线统一

- 状态：done
- 来源：`.codex` P1-1
- 为什么要做：Docker Node 20 与 `node:sqlite` 支持不确定，可能本地能跑、容器失败。
- 拟改范围：
  - `Dockerfile`
  - `backend/runtime-db.js`
  - Docker smoke test
- 主要动作：
  1. 选择升级 Node 或改用稳定 SQLite 依赖。
  2. 启动阶段显式检查 SQLite 可用性。
  3. 不允许静默回退导致数据来源不一致。
- 验证命令：

```powershell
node -e "import('node:sqlite').then(()=>console.log('sqlite ok'))"
docker build -t awcaio:sqlite-check .
```

- 给用户的解释：这是为了保证部署环境和本地开发环境行为一致。

- 完成记录：
  - 授权时间：2026-05-14，用户确认继续。
  - 修改文件：
    - `Dockerfile`
    - `.github/workflows/docker.yml`
    - `backend/runtime-db.js`
    - `package.json`
    - `scripts/check-runtime-sqlite.mjs`
  - 主要结果：
    - Docker 前端构建阶段与运行时阶段统一升级到 `node:24-alpine`，与 CI Node 24 对齐。
    - 新增 `check:runtime-sqlite` 预检脚本，实际导入 `node:sqlite`、创建内存库、建表、写入并读取探针数据。
    - Docker build 安装生产依赖后立即运行 SQLite 预检；若基础镜像不支持 `node:sqlite`，镜像构建直接失败。
    - GitHub Actions validate 增加 runtime SQLite 预检。
    - `getRuntimeDb()` 不再在 `node:sqlite` 缺失或 DB 打不开时返回 `null`；改为抛出 `RUNTIME_DB_UNAVAILABLE`，由启动关键初始化暴露失败。
  - 验证命令：
    - `node -e "import('node:sqlite').then(()=>console.log('sqlite ok'))"`
    - `npm run check:runtime-sqlite`
    - `npm run lint:backend -- backend/runtime-db.js scripts/check-runtime-sqlite.mjs`
    - `npm run test:backend`
    - `npm run test:ci`
    - `git diff --check -- Dockerfile .github/workflows/docker.yml backend/runtime-db.js package.json scripts/check-runtime-sqlite.mjs`
  - 验证结果：全部通过；`npm run test:ci` 已包含 runtime SQLite 预检。
  - Docker 构建验证：本机 `docker` 命令不可用（`docker` 不在 PATH），因此无法在本机执行 `docker build -t awcaio:sqlite-check .`；已通过 Dockerfile build-time 预检和 CI validate 预检补足门禁。
  - 回滚方式：恢复 Dockerfile Node 版本、移除 `check:runtime-sqlite` 与 `runtime-db` 抛错改动。
  - 遗留风险：本机 Node 为 v23.11.0，`node:sqlite` 可用但仍输出 ExperimentalWarning；生产 Docker/CI 已统一到 Node 24。

---

### R6. 联系人写入事务化与 JSON RMW 加锁

- 状态：done
- 来源：`.codex` P1-2 + `.claude` B1/C-frozen-1
- 为什么要做：当前 SQLite 全量替换缺少事务，JSON read-modify-write 也可能并发覆盖。
- 拟改范围：
  - `backend/repositories/contacts-repository.js`
  - `backend/repositories/group-repository.js`（如触及群成员快照）
  - `backend/data-store.js`
  - 相关测试
- 主要动作：
  1. `DELETE + INSERT` 放入事务。
  2. JSON RMW 加文件锁或队列。
  3. 失败时回滚，保留旧数据。
- 冻结说明：触及联系人 CRUD，必须单独确认。
- 验证命令：

```powershell
npm run test:backend
```

- 给用户的解释：这是为了避免导入或同步失败时把联系人表清空或写成半状态。

- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项不触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/repositories/contacts-repository.js`
    - `backend/repositories/group-repository.js`
  - 主要结果：
    - 联系人、用户 JID、群成员快照的 `DELETE + INSERT` 全量替换写入均进入 SQLite `BEGIN IMMEDIATE` 事务。
    - 联系人 JSON read-modify-write 操作串行化：新增、更新、删除、WhatsApp sender 合并、读经用户导入、标签更新、同步时间更新均通过同一联系人写锁。
    - `user-jids.json` upsert 串行化，避免并发观测同一旧快照后互相覆盖。
    - 群成员快照保存串行化，避免并发 `readGroupMembershipStore()` + `writeGroupMembershipStore()` 覆盖。
  - 验证命令：
    - `npm run lint:backend -- backend/repositories/contacts-repository.js backend/repositories/group-repository.js`
    - `npm run test:backend -- tests/backend/api/contacts.int.test.js tests/backend/db/local-db.test.js tests/backend/services/whatsapp/group-members.test.js`
    - `npm run test:backend`
    - `npm run guard:frozen-modules`
    - `git diff --check -- backend/repositories/contacts-repository.js backend/repositories/group-repository.js`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 warnings；全量后端为 29 suites / 274 tests / 3 snapshots。
  - 提交边界：已隔离暂存并本地提交为 `4419dbb Make contact writes transactional`；工作区仍保留未提交的目录/联系人功能基线改动。
  - 回滚方式：撤销上述两个仓库文件中写锁与 SQLite 事务包装变更。

---

### R7. 导入、分页、ZIP/XLSX 边界加固

- 状态：done
- 来源：`.codex` P1-3
- 为什么要做：导入失败可能产生半更新；ZIP/XLSX 解析缺少资源边界；分页可被异常参数放大。
- 拟改范围：
  - `backend/services/contacts/contact-spreadsheet.js`
  - `backend/utils/simple-zip.js`
  - `backend/repositories/contacts-repository.js`
  - API 测试
- 主要动作：
  1. 导入先 staging，再一次性提交。
  2. ZIP 限制 entry 数、总解压大小、单 entry 大小、压缩比。
  3. page/pageSize 限制到安全范围。
- 冻结说明：触及联系人导入，但不在 AGENTS 冻结路径清单内；按用户要求继续执行，未触碰每日读经计划、圣徒日历/属灵书籍、消息发送受保护路径。
- 验证命令：

```powershell
npm run test:backend
```

- 给用户的解释：这是为了防止坏 Excel/压缩包造成数据半更新或资源耗尽。

- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/services/contacts/contact-spreadsheet.js`
    - `backend/utils/simple-zip.js`
    - `backend/utils/simple-xlsx.js`
    - `backend/repositories/contact-profiles-repository.js`
    - `backend/repositories/contacts-repository.js`
    - `backend/routes/contacts.js`
    - `tests/backend/api/contacts.int.test.js`
  - 主要结果：
    - XLSX ZIP 读取增加 entry 数、压缩后大小、单 entry 解压大小、总解压大小、压缩比、CRC、ZIP64 拒绝与边界越界校验。
    - 联系人表格导入限制单次最大 5000 行，并在解析/校验完成后再提交。
    - 联系人详情 profile 先构建完整下一版本并一次性写入；联系人主表写入失败时回滚 profile，避免半导入。
    - `/api/contacts` 与仓库层同时限制 `page/pageSize`：非法页码回落到 1，`pageSize` 最大 200。
  - 验证命令：
    - `node --check backend/utils/simple-zip.js backend/utils/simple-xlsx.js backend/services/contacts/contact-spreadsheet.js backend/repositories/contact-profiles-repository.js backend/routes/contacts.js backend/repositories/contacts-repository.js`
    - `npm run test:backend -- tests/backend/api/contacts.int.test.js`
    - `npm run test:backend -- tests/backend/db/local-db.test.js tests/backend/repositories/contact-profiles-repository.test.js`
    - `npm run lint:backend -- backend/utils/simple-zip.js backend/utils/simple-xlsx.js backend/services/contacts/contact-spreadsheet.js backend/repositories/contact-profiles-repository.js backend/repositories/contacts-repository.js backend/routes/contacts.js tests/backend/api/contacts.int.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --check -- backend/utils/simple-zip.js backend/utils/simple-xlsx.js backend/services/contacts/contact-spreadsheet.js backend/repositories/contact-profiles-repository.js backend/repositories/contacts-repository.js backend/routes/contacts.js tests/backend/api/contacts.int.test.js`
  - 提交边界：本项依赖当前未跟踪的联系人导入/目录功能基线文件，暂未单独提交，避免把较大基线混入 R7 修复提交。

---

### R8. 备份/恢复一致性

  - 状态：done
- 来源：`.claude` A1
- 为什么要做：SQLite WAL 模式下直接复制文件可能漏数据；恢复过程也需要维护模式。
- 拟改范围：
  - `backend/backup-manager.js`
  - 备份/恢复测试或脚本
- 主要动作：
  1. 使用 SQLite Backup API，或备份前 `wal_checkpoint(TRUNCATE)`。
  2. 恢复前进入维护模式，避免写入中恢复。
  3. 补齐备份文件清单。
- 验证命令：

```powershell
npm run test:backend
```

  - 给用户的解释：这是为了确保备份不是“看似成功但缺最新数据”。

  - 完成记录：
    - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
    - 修改文件：
      - `backend/backup-manager.js`
      - `tests/backend/backup-manager.test.js`
    - 主要结果：
      - 备份 `runtime.db` 前执行 `PRAGMA wal_checkpoint(TRUNCATE)`，避免 WAL 模式下主库副本缺最新提交。
      - 备份清单补齐 `runtime.db`、`runtime.db-wal`、`runtime.db-shm`、`contact-profiles.json`。
      - 恢复 runtime DB 前关闭运行时 DB 连接；备份中缺少 WAL/SHM 时清理目标端旧 WAL/SHM，避免旧 WAL 污染恢复结果。
      - 恢复只接受白名单文件，忽略备份目录中的非预期文件。
      - 测试通过 `ABREAD_DATA_DIR` 隔离真实数据目录。
    - 验证命令：
      - `npm run test:backend -- tests/backend/backup-manager.test.js`
      - `npm run lint:backend -- backend/backup-manager.js tests/backend/backup-manager.test.js`
      - `npm run guard:frozen-modules`
      - `git diff --check -- backend/backup-manager.js tests/backend/backup-manager.test.js`
    - 提交：`77f8b77 Harden runtime backup restore consistency`

  ---

### R9. 消息仓库双写语义与 runtime DB 索引

- 状态：done
- 来源：`.claude` A7/A8
- 为什么要做：消息 JSON 与 runtime DB 双写语义不清，清理查询缺少索引会影响性能。
- 拟改范围：
  - `backend/repositories/message-repository.js`
  - `backend/runtime-db.js`
- 主要动作：
  1. 确认 runtime DB 是否为主存储。
  2. JSON 明确为导出/兼容/best-effort，而非并列事实源。
  3. 增加消息时间索引，例如 `idx_whatsapp_messages_ts`。
- 验证命令：

```powershell
npm run test:backend
```

- 给用户的解释：这是为了让消息读写来源明确，并避免历史消息清理变慢。

- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/repositories/message-repository.js`
    - `backend/runtime-db.js`
    - `tests/backend/repositories/message-repository.test.js`
  - 主要结果：
    - WhatsApp 消息以 runtime DB 为主存储；读取不再回读 JSON 兼容副本，runtime DB 失败会显式抛错。
    - JSON `whatsapp-messages.json` 仅作为兼容副本 best-effort 写入/清理；失败会警告，但不覆盖 runtime DB 主写入结果。
    - 批量消息写入 runtime DB 使用 `BEGIN IMMEDIATE` 事务。
    - runtime DB 新增 `idx_whatsapp_messages_ts`，优化按时间清理/查询。
    - `resolveDbPath()` 运行时读取 `AWCAIO_RUNTIME_DB`，便于测试隔离和部署覆盖。
  - 验证命令：
    - `npm run test:backend -- tests/backend/repositories/message-repository.test.js`
    - `npm run test:backend -- tests/backend/repositories/message-repository.test.js tests/backend/db/local-db.test.js tests/backend/api/whatsapp-overview-simplified.int.test.js`
    - `npm run lint:backend -- backend/repositories/message-repository.js backend/runtime-db.js tests/backend/repositories/message-repository.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --cached --check -- backend/repositories/message-repository.js backend/runtime-db.js tests/backend/repositories/message-repository.test.js`
  - 提交：`d71d369 Clarify message runtime storage semantics`

---

### R10. 助理/目录密码强度与会话策略

- 状态：done
- 来源：`.codex` 审查报告 M4
- 为什么要做：admin 密码有强度检查，但 assistant/directory 入口缺少同等校验。
- 拟改范围：
  - `backend/routes/auth-login.js`
  - `backend/middleware/auth.js`（如需）
  - 认证测试
- 主要动作：
  1. 所有可登录角色统一密码强度策略。
  2. 启动或登录时弱密码 fail fast。
  3. 评估目录角色 token TTL。
- 验证命令：

```powershell
npm run test:backend
```

- 给用户的解释：这是为了避免目录或助理入口用弱密码绕过后台保护。

- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/routes/auth-login.js`
    - `backend/auth/jwt.js`
    - `tests/backend/api/auth-login.test.js`
  - 主要结果：
    - `ASSISTANT_PASSWORDS`、`DIRECTORY_FULL_PASSWORDS`、`DIRECTORY_PUBLIC_PASSWORDS` 与管理员口令统一走强度校验。
    - 登录模块加载时执行 `validateConfiguredLoginPasswords()`，弱口令配置会启动失败；运行中解析密码也会再次校验。
    - 目录角色支持独立 `DIRECTORY_JWT_ACCESS_TTL` / `DIRECTORY_JWT_REFRESH_TTL`，默认仍继承全局 JWT TTL。
    - `signTokens()` 支持按调用传入 access/refresh TTL。
  - 验证命令：
    - `npm run test:backend -- tests/backend/api/auth-login.test.js`
    - `npm run test:permissions`
    - `npm run lint:backend -- backend/auth/jwt.js backend/routes/auth-login.js tests/backend/api/auth-login.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --check -- backend/auth/jwt.js backend/routes/auth-login.js tests/backend/api/auth-login.test.js`
  - 提交：`1bd0547 Harden role login password policy`

---

## 4. P2：稳定性与可观测性

### R11. WhatsApp 连接并发半就绪修复

- 状态：done
- 来源：`.claude` A4
- 为什么要做：并发连接可能拿到半就绪 service，导致后续发送/读取不稳定。
- 拟改范围：`backend/services/whatsapp/connection-enhanced.js`
- 主要动作：保存并复用 `connectPromise`，并发调用等待同一 Promise。
- 给用户的解释：这是为了避免多个请求同时触发连接时进入不一致状态。
- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/services/whatsapp/connection-enhanced.js`
    - `tests/backend/whatsapp/connection-enhanced.test.js`
  - 主要结果：
    - `connectWithRetry()` 保存并复用 `connectPromise`；并发 `ensureConnected()` 不再在连接未完成时直接返回半就绪 service。
    - 动态导入 WhatsApp service 改为相对 specifier，便于测试 mock，运行路径保持不变。
    - 删除不再需要的 `reconnecting` 布尔哨兵，避免“返回 service 但未真正连上”的语义。
  - 验证命令：
    - `npm run test:backend -- tests/backend/whatsapp/connection-enhanced.test.js`
    - `npm run test:backend -- tests/backend/whatsapp/connection-enhanced.test.js tests/backend/whatsapp/send-text.test.js tests/backend/whatsapp/messaging.test.js`
    - `npm run lint:backend -- backend/services/whatsapp/connection-enhanced.js tests/backend/whatsapp/connection-enhanced.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --check -- backend/services/whatsapp/connection-enhanced.js tests/backend/whatsapp/connection-enhanced.test.js`
  - 提交：`7cadeb5 Serialize WhatsApp connection attempts`

### R12. Baileys `fromMe` 字段修复

- 状态：done
- 来源：`.claude` A5
- 拟改范围：`api/whatsapp-enhanced.js`
- 主要动作：使用 `message.key?.fromMe`，补 Baileys 原始结构测试。
- 给用户的解释：这是为了正确识别是否自己发送的消息，避免消息方向判断错误。
- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径，且未修改发送函数。
  - 修改文件：
    - `api/whatsapp-enhanced.js`
    - `tests/backend/whatsapp/from-me.test.js`
  - 主要结果：
    - 收消息路径使用 Baileys 原始结构 `message.key.fromMe` 过滤自己发送的消息，不再读取不存在的顶层 `message.fromMe`。
    - 对缺失 `key/remoteJid/participant` 的消息增加显式跳过，避免异常进入自动打卡链路。
    - 编辑消息路径对缺失 `update.key` 做安全处理。
  - 验证命令：
    - `npm run test:backend -- tests/backend/whatsapp/from-me.test.js`（沙箱内 spawn EPERM，提权后通过）
    - `npm run test:backend -- tests/backend/whatsapp/from-me.test.js tests/backend/whatsapp/connection-enhanced.test.js tests/backend/whatsapp/send-text.test.js tests/backend/whatsapp/messaging.test.js`
    - `npm run lint:backend -- api/whatsapp-enhanced.js tests/backend/whatsapp/from-me.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --check -- api/whatsapp-enhanced.js tests/backend/whatsapp/from-me.test.js`
  - 提交：`4f3bef8 Fix Baileys fromMe message filtering`

### R13. 动态 import smoke 与死分支清理

- 状态：done
- 来源：`.claude` A9
- 拟改范围：`api/whatsapp-enhanced.js`、`api/health.js`、CI smoke test
- 主要动作：删除不存在模块的动态 import，或补齐模块；CI 增加 import smoke。
- 给用户的解释：这是为了防止生产运行到冷门分支时才发现模块不存在。
- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `api/health.js`
    - `backend/db.js`
    - `scripts/import-smoke.mjs`
    - `package.json`
  - 主要结果：
    - `api/health.js` 改为静态导入 `node:fs`，移除健康检查热路径中的动态 import。
    - 新增 `backend/db.js` 兼容重导出，确保既有动态导入 `../backend/db.js` 的冷门分支不会因模块缺失崩溃。
    - 新增 `scripts/import-smoke.mjs`，扫描 `api/`、`backend/`、`server.js` 中字面量动态 import 目标是否存在。
    - `test:ci` 纳入 `npm run smoke:imports`，把动态 import 缺失问题固化为 CI 门禁。
  - 验证命令：
    - `npm run smoke:imports`
    - `node --check api/health.js backend/db.js scripts/import-smoke.mjs`
    - `npm run lint:backend -- api/health.js backend/db.js scripts/import-smoke.mjs`
    - `npm run guard:frozen-modules`
    - `git diff --check -- api/health.js backend/db.js scripts/import-smoke.mjs package.json`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 warnings；diff check 仅有 LF→CRLF 提示。
  - 提交：`474a920 Add dynamic import smoke guard`

### R14. 请求级 traceId

- 状态：done
- 来源：`.claude` A10
- 拟改范围：`server.js`、`backend/observability/logger/enhanced.js`
- 主要动作：用 `AsyncLocalStorage` 保存请求上下文。
- 给用户的解释：这是为了跨异步调用追踪同一个请求，方便排障。
- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `server.js`
    - `backend/middleware/request-trace.js`
    - `backend/observability/logger/enhanced.js`
    - `backend/observability/logger/index.js`
    - `tests/backend/middleware/request-trace.test.js`
  - 主要结果：
    - 新增请求 trace 中间件，统一解析 `X-Trace-Id` / `X-Request-Id`，无效或缺失时生成安全 UUID。
    - `server.js` 改为挂载 `requestTraceMiddleware`，继续向响应写回 `X-Trace-Id`。
    - logger 从进程级 `global.__traceId` 改为 `AsyncLocalStorage`，避免并发请求之间串 trace。
    - 新增并发请求隔离、异步上下文保持、无效 header 拒绝和 logger format 注入回归测试。
  - 验证命令：
    - `node --check backend/observability/logger/enhanced.js backend/observability/logger/index.js backend/middleware/request-trace.js server.js tests/backend/middleware/request-trace.test.js`
    - `npm run test:backend -- tests/backend/middleware/request-trace.test.js`
    - `npm run lint:backend -- backend/observability/logger/enhanced.js backend/observability/logger/index.js backend/middleware/request-trace.js server.js tests/backend/middleware/request-trace.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --check -- server.js backend/observability/logger/enhanced.js backend/observability/logger/index.js backend/middleware/request-trace.js tests/backend/middleware/request-trace.test.js`
    - `node scripts/precommit-pollution-scan.js --staged`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 33 warnings；diff check 仅有 LF→CRLF 提示。
  - 提交：`d3b5b70 Add request trace context`

### R15. 服务启动 readiness / listen 顺序

- 状态：done
- 来源：`.claude` A11
- 拟改范围：`server.js`
- 主要动作：初始化完成后再 listen，或 readiness gate 在未就绪时返回 503。
- 给用户的解释：这是为了避免服务端口已开放但内部依赖还没准备好。
- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `server.js`
    - `backend/middleware/readiness.js`
    - `tests/backend/middleware/readiness.test.js`
  - 主要结果：
    - 新增 `/api/ready` readiness endpoint。
    - 新增 API readiness gate：服务初始化完成前，除 `/api/ready` 外的 API 请求返回 503，不再暴露半就绪 API。
    - `initializeComponents()` 成功后标记 ready；失败时标记 failed 并保持原有 fail-fast 退出逻辑。
    - `NODE_ENV=test` 下显式标记 ready，避免既有后端集成测试被启动 gate 误拦截。
  - 验证命令：
    - `node --check backend/middleware/readiness.js tests/backend/middleware/readiness.test.js server.js`
    - `npm run test:backend -- tests/backend/middleware/readiness.test.js tests/backend/middleware/request-trace.test.js`
    - `npm run test:backend -- tests/backend/api/r1-sensitive-routes-auth.int.test.js`
    - `npm run lint:backend -- backend/middleware/readiness.js tests/backend/middleware/readiness.test.js server.js`
    - `npm run guard:frozen-modules`
    - `git diff --check -- server.js backend/middleware/readiness.js tests/backend/middleware/readiness.test.js`
    - `node scripts/precommit-pollution-scan.js --staged`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 33 warnings；diff check 仅有 LF→CRLF 提示。
  - 提交：`a04c4f1 Add startup readiness gate`

### R16. data-store 写队列与 Windows rename 原子性

- 状态：done
- 来源：`.claude` A12/A13
- 拟改范围：`backend/data-store.js`
- 主要动作：修 writeQueues promise 清理；Windows 下用同目录临时文件 + retry rename，避免先删目标。
- 给用户的解释：这是为了降低本地 Windows 和生产文件写入时的数据损坏窗口。
- 完成记录：
  - 授权时间：2026-05-14，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/data-store.js`
    - `tests/backend/data-store.test.js`
    - `tests/backend/data-store-rename.test.js`
  - 主要结果：
    - 修复 `writeQueues` 保存/清理逻辑：队列保存真实 `next` promise，完成后正确删除。
    - 队列前序写入失败后，后续同文件写入仍会继续执行，不再被 rejected promise 永久毒化。
    - 原子写临时文件改为同目录隐藏临时文件，并加入 `randomUUID()` 避免临时文件名碰撞。
    - Windows `EPERM/EACCES/EBUSY` rename 错误改为退避重试；重试失败只清理 temp，不再先删除目标文件。
  - 验证命令：
    - `node --check backend/data-store.js tests/backend/data-store.test.js tests/backend/data-store-rename.test.js`
    - `npm run test:backend -- tests/backend/data-store.test.js tests/backend/data-store-rename.test.js`
    - `npm run test:backend -- tests/backend/db/local-db.test.js`
    - `npm run lint:backend -- backend/data-store.js tests/backend/data-store.test.js tests/backend/data-store-rename.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --check -- backend/data-store.js tests/backend/data-store.test.js tests/backend/data-store-rename.test.js`
    - `node scripts/precommit-pollution-scan.js --staged`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 33 warnings；diff check 仅有 LF→CRLF 提示；污染扫描首次沙箱内 `spawnSync git EPERM`，提权后通过。
  - 提交：`4947993 Harden JSON data store writes`

### R17. 检测异常上下文补齐

- 状态：done
- 来源：`.claude` A15
- 拟改范围：`backend/checkin-detector.js`
- 主要动作：异常日志带 traceId、messageId、groupJid、senderJid、stack。
- 冻结说明：触及打卡检测链路，但不在 AGENTS 冻结路径清单内；按用户“继续直到触碰冻结模块”执行。
- 给用户的解释：这是为了出现打卡识别异常时能定位是哪条消息导致。
- 完成记录：
  - 授权时间：2026-05-15，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/checkin-detector.js`
    - `tests/backend/checkin-detector-error-context.test.js`
  - 主要结果：
    - `detectAndSave()` 捕获异常时写入结构化错误上下文。
    - 日志上下文包含 `traceId`、`messageId`、`groupJid`、`senderJid`、`senderName`、`error`、`stack`。
    - 支持通过 `options.logger` 注入测试 logger；未注入时使用 `console.error` 暴露异常，不静默吞错。
  - 验证命令：
    - `node --check backend/checkin-detector.js tests/backend/checkin-detector-error-context.test.js`
    - `npm run test:backend -- tests/backend/checkin-detector-error-context.test.js tests/backend/db/checkin-detector.test.js`
    - `npm run lint:backend -- backend/checkin-detector.js tests/backend/checkin-detector-error-context.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --cached --check`
    - `node scripts/precommit-pollution-scan.js --staged`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 33 warnings；冻结模块检查/污染扫描首次沙箱内 `spawnSync git EPERM`，提权后通过。
  - 提交：`822a74e Add checkin detector error context`

### R18. 前端 UTF-8 与文本复制体验

- 状态：done
- 来源：`.claude` A3/A16
- 拟改范围：前端源文件与 `frontend/src/styles/main.css`
- 主要动作：统一 UTF-8 无 BOM；缩小 `user-select: none` 范围。
- 给用户的解释：这是低风险体验与可维护性修复，放在阻塞项之后。
- 完成记录：
  - 授权时间：2026-05-15，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `frontend/src/styles/main.css`
  - 主要结果：
    - 缩小全局 `user-select: none` 范围，只保留按钮、模态按钮、角标、折叠头等明确控件。
    - 对读经内容、统计文本、提示、消息、用户姓名、输入框显式允许文本选择/复制。
    - 移除移动端 `.user-card` 级别 `user-select: none`，避免用户姓名无法复制。
    - 确认修改文件为 UTF-8 且无 BOM。
  - 验证命令：
    - `python` UTF-8 no BOM 检查
    - `npm run lint:frontend`
    - `npm --prefix frontend run test -- src/components/UserCard.test.js`
    - `npm --prefix frontend run build`
    - `npm run guard:frozen-modules`
    - `git diff --check -- frontend/src/styles/main.css`
    - `node scripts/precommit-pollution-scan.js --staged`
  - 验证结果：全部通过；frontend lint 为 0 errors，保留既有 2 warnings；Vite build 通过但保留 CJS API deprecation warning；冻结模块检查/暂存首次沙箱内遇到 EPERM，提权后通过。
  - 提交：`d68735c Improve frontend text selection`

---

## 5. P3：冻结/业务语义敏感项

以下项不建议与 P0/P1 混在一起做。每项都需要单独授权，并先验证现状是否仍存在。

### R19. 业务日边界复核

- 状态：done（验证通过，无代码变更）
- 来源：`.claude` A2；但 `.codex/operations-log.md` 显示 2026-04-29 已做过 04:05 边界修复。
- 建议：先写/跑回归验证，只有测试失败才改代码。
- 给用户的解释：避免重复修同一类打卡日期逻辑，防止引入新口径冲突。
- 完成记录：
  - 授权时间：2026-05-15，用户要求继续直到触碰冻结模块再确认；本项仅做验证，未触碰 AGENTS 冻结路径。
  - 修改文件：无。
  - 验证命令：
    - `npm run test:backend -- tests/backend/db/checkin-recompute.test.js tests/backend/db/checkin-detector.test.js tests/backend/server-cron.test.js`
  - 验证结果：通过，3 suites / 73 tests；输出包含既有预期 console.warn/console.log。
  - 结论：04:05 业务日边界、打卡检测日期归属、每日 cron 只重置用户状态的回归均已覆盖并通过；无需重复改代码。
  - 提交：无代码变更，无提交。

### R20. 自动打卡多存储原子化

- 状态：done
- 来源：`.claude` A6
- 涉及：`event-service`、`checkin-consistency-service`、`reading-state-command-service`
- 建议：独立设计事务性 command handler 或串行锁。
- 给用户的解释：这是读经状态一致性的深层修复，风险较大，必须单独评审。
- 完成记录：
  - 授权时间：2026-05-15，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/domain/checkin/event-service.js`
    - `tests/backend/checkin-event-service-atomicity.test.js`
  - 主要结果：
    - 自动/手动打卡在 `saveCheckinRecord()` 成功后，如后续用户状态/一致性写入失败，会显式返回失败，不再伪成功。
    - 新增已保存打卡记录的补偿删除：当后置状态写入失败且 `deleteCheckinRecord()` 可用时，会删除刚保存的记录。
    - 返回结果包含 `rollback` 与 `partial`，用于区分补偿成功和仍存在半写入。
    - 将“保存记录后应用用户状态”的公共流程抽成 `applySavedCheckinToUserState()`，减少重复逻辑。
  - 验证命令：
    - `node --check backend/domain/checkin/event-service.js tests/backend/checkin-event-service-atomicity.test.js`
    - `npm run test:backend -- tests/backend/checkin-event-service-atomicity.test.js tests/backend/db/checkin-recompute.test.js tests/backend/db/checkin-detector.test.js`
    - `npm run lint:backend -- backend/domain/checkin/event-service.js tests/backend/checkin-event-service-atomicity.test.js`
    - `npm run guard:frozen-modules`
    - `git show :backend/domain/checkin/event-service.js | node --check --input-type=module`
    - `git diff --cached --check`
    - `node scripts/precommit-pollution-scan.js --staged`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 33 warnings；冻结模块检查首次沙箱内遇到 EPERM，提权后通过。
  - 提交：`66d7a26 Rollback failed checkin state updates`

### R21. 自动提升用户死代码处理

- 状态：done
- 来源：`.claude` A14
- 说明：此前操作日志显示已改为“新联系人先 pending，管理员确认后入账”。
- 建议：先确认死代码是否仍不可达；优先删除死代码，不恢复自动提升。
- 给用户的解释：避免旧逻辑悄悄绕过管理员确认。
- 完成记录：
  - 授权时间：2026-05-15，用户要求继续直到触碰冻结模块再确认；本项未触碰 AGENTS 冻结路径。
  - 修改文件：
    - `backend/checkin-detector.js`
    - `backend/local-db.js`
    - `backend/repositories/contacts-repository.js`
    - `tests/backend/db/checkin-detector.test.js`
  - 主要结果：
    - 自动打卡不再调用 `createOrPromoteDevotionalUser()` 直接创建/提升读经用户。
    - 陌生本人首报、同名自报、非 active 既有用户，统一写入 locked/pending activation 记录，等待管理员确认。
    - 仅创建/更新联系人候选 `ensureContactFromWhatsAppSender()`，不补写正式 userMap，不绕过管理员确认。
    - 删除 `autoPromotedUser` / `onAutoPromote` 的实际调用路径；返回字段保留 `autoPromoted: false` / `autoPromotedUser: null` 兼容前端/测试。
  - 验证命令：
    - `node --check backend/checkin-detector.js`
    - `npm run test:backend -- tests/backend/db/checkin-detector.test.js`
    - `npm run test:backend -- tests/backend/db/checkin-detector.test.js tests/backend/db/local-db.test.js`
    - `npm run lint:backend -- backend/checkin-detector.js backend/local-db.js backend/repositories/contacts-repository.js tests/backend/db/checkin-detector.test.js`
    - `npm run guard:frozen-modules`
    - `git diff --cached --check`
    - `node scripts/precommit-pollution-scan.js --staged`
  - 验证结果：全部通过；lint 为 0 errors，保留项目既有 33 warnings；部分 git/Jest 子进程在沙箱内遇到 EPERM，提权后通过。
  - 提交：`05d98fc Queue unknown checkin users for activation`

### R22. 调度器“假成功”修复

- 状态：blocked（2026-05-15，冻结模块边界，暂不执行）
- 来源：`.claude` B3
- 涉及：`backend/services/whatsapp/tasks.js`、`backend/scheduler.js`
- 冻结说明：调度器承载读经/圣徒发送链路，需单独授权。
- 给用户的解释：只修错误暴露，不改触发时机；防止任务失败却显示成功。
- 暂停原因：
  - 用户明确说明当前“每日读经计划 / 圣徒日历、定时消息、每日统计”均正常；
  - 用户当前核心诉求是保证三项继续正常；
  - 本项会改变调度/发送失败语义，可能暴露或改变现有任务成功判定；
  - 因此本轮不执行代码修改，仅保留为未来专项。

### R23. 发送超时重复发送风险

- 状态：blocked（冻结消息发送域，暂不执行）
- 来源：`.claude` C-frozen-2
- 涉及：`api/whatsapp-enhanced.js` 发送函数
- 冻结说明：直接触及消息发送冻结域。
- 给用户的解释：目标是避免超时重试导致同一消息重复发出，但必须非常谨慎。

### R24. BaileysAdapter 签名与统计字段不匹配

- 状态：blocked（冻结统计/发送链路，暂不执行）
- 来源：`.claude` C-frozen-3/C-frozen-4
- 涉及：`backend/messaging/adapters/baileys-adapter.js`、统计服务/编排器
- 冻结说明：触及统计和发送链路。
- 给用户的解释：先验证线上现状；若确实字段不匹配，再做最小修复。

---

## 6. P4：重构与文档

### R25. 超长文件拆分

- 状态：done（2026-05-16，本轮低风险联系人/名册前端拆分已完成；冻结域超长文件不纳入本批次）
- 来源：`.codex` P3 + `.claude` B5/C-frozen-6
- 涉及：`api/whatsapp-api.js`、`api/whatsapp-enhanced.js`、`backend/checkin-detector.js`、`server.js`、`ContactsManagementPanel.vue` 等。
- 建议：不作为当前安全整改前置；在 P0/P1 关闭后按职责分批拆。
- 给用户的解释：重构有价值，但不应压过安全阻塞项。
- 本轮完成：
  - `ContactsManagementPanel.vue` 从 1659 行降到 300 行内。
  - 抽出 `frontend/src/services/contacts-api.js`。
  - 抽出 `frontend/src/utils/contact-display.js` 与单测。
  - 抽出 `ContactSyncMenu.vue`、`ContactBindingAuditCard.vue`、`ContactToastStack.vue`。
  - 继续抽出 `ContactToolbar.vue`、`ContactPager.vue`、`ContactCard.vue`、`ContactUserSelect.vue`。
  - `ContactDetailPanel.vue`、`ContactRelationshipEditor.vue`、`DirectoryPage.vue` 均拆到 300 行内。
  - 未触碰冻结模块。
- 完成边界：
  - 本批次只关闭联系人管理、联系人详情、家庭关系编辑、名册页这条非冻结前端维护性链路。
  - `MessageSenderPanel.vue`、`ScheduledMessagesPanel.vue`、`DevotionalBookImportPanel.vue`、`use-schedule-management.js` 等剩余超长文件属于消息发送 / 圣徒日历或属灵书籍冻结域，按用户要求不继续触碰。
  - 其它非冻结超长后端文件保留为后续独立重构项，不混入 R25/R26 前端批次。

### R26. 前端 fetch/axios 与 store/service 分层

- 状态：done（2026-05-16，联系人与名册前端 API/service 分层已完成）
- 来源：`.claude` B2/B6
- 涉及：联系人管理 UI、Pinia store、API service。
- 建议：作为前端维护性 PR，避免和权限/数据修复混做。
- 给用户的解释：这是代码组织优化，不影响上线安全阻塞。
- 本轮完成：
  - 抽出 `frontend/src/services/http-client.js`。
  - `frontend/src/services/api.js` 继续保留兼容导出，避免冻结模块改 import。
  - 联系人管理 UI 改为调用 `contactsApi.*`。
  - 名册页改为调用 `directory-api.js`，页面状态迁入 `use-directory-page.js`。
  - 定向前端测试、前端 lint、前端 build、联系人后端 API 测试、冻结模块守卫均通过。
  - 完整 `npm run test:ci` 通过：冻结模块守卫、runtime sqlite、dynamic import smoke、污染扫描、lint、权限测试、后端全量测试、前端全量测试与 build 均通过。

### R27. 文档与运行手册更新

- 状态：done（2026-05-15，文档现状对齐，不修改运行逻辑）
- 来源：`.codex` 审查报告 L1
- 涉及：README、PROJECT_STRUCTURE、部署说明、角色权限表。
- 建议：P0/P1 落地后更新，避免文档描述未完成状态。
- 给用户的解释：这是为了让后续维护者知道真实数据流、权限和部署要求。
- 完成记录：
  - 修改文件：
    - `.env.example`
    - `README.md`
    - `PROJECT_STRUCTURE.md`
    - `DEPLOY_GUIDE.md`
    - `SCHEDULED_MESSAGES_README.md`
    - `FINAL_SCHEDULE.md`
  - 主要结果：
    - 移除/降级历史 Vercel Edge Config / Gist 推荐描述，明确当前以 Docker/私有服务器部署为主。
    - 对齐 Node 24、`node:sqlite`、JWT/角色口令、`ADMIN_SECRET`、`ASSISTANT_PASSWORDS` 等当前运行要求。
    - 把 `.env.example` 中真实群组 ID 替换为占位符，并补齐强口令和 JWT 配置说明。
    - 更新项目结构、运行时数据边界、备份/恢复、验收清单与定时任务现状。
    - 明确每日读经计划 / 圣徒日历、定时消息、每日统计为生产关键路径；文档更新不改变任何发送行为。
  - 验证命令：
    - `node` 文档文件 UTF-8 读取检查
    - `npm run guard:frozen-modules`
    - `node scripts/precommit-pollution-scan.js --staged`
    - `git diff --check -- .env.example README.md PROJECT_STRUCTURE.md DEPLOY_GUIDE.md SCHEDULED_MESSAGES_README.md FINAL_SCHEDULE.md`
  - 提交：`6bfcf15 Update deployment and operations docs`
  - 回滚方式：恢复上述文档文件。

---

## 7. 第一轮建议授权项

建议第一轮只授权 R1，完成后再进入 R2/R3：

> 请确认是否授权执行 R1：高风险 API 认证加固。
> 拟改范围：`api/instant-message.js`、`api/notification.js`、`api/whatsapp-api.js`、`server.js` 及后端权限测试。
> 风险：会让此前匿名调用这些接口的脚本/页面变为需要登录或 token。
> 验证：`npm run test:backend`、`npm run guard:frozen-modules`。

---

## 8. 每项完成后的回填模板

```markdown
- 状态：done / skipped / blocked
- 授权时间：YYYY-MM-DD HH:mm
- 修改文件：
- 验证命令：
- 验证结果：
- 回滚方式：
- 遗留风险：
```
