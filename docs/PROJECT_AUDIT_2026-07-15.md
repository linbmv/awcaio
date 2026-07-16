# AWCAIO 全项目审核报告

- 审核日期：2026-07-15
- 审核对象：提交 f135d48 及当前未提交工作区
- 审核范围：前端、API、后端领域层、数据层、WhatsApp、调度、内容、备份、可观测性、测试、CI、容器和文档
- 审核方式：只读代码审查、调用链检索、依赖盘点、完整测试、构建、Lint、覆盖率与安全公告检查
- 初始审计写操作：仅新增本报告；后续已按本报告实施 A1、A3，未修改任何冻结模块

## 1. 结论

当前项目已经具备较完整的核心业务、较好的自动化回归基础和可用的单机部署方案，但当前工作区不建议直接部署。

综合评分：68 / 100

| 维度 | 评分 | 结论 |
| --- | ---: | --- |
| 功能完整性 | 74 | 读经、统计、WhatsApp、调度、内容、联系人等主能力齐全，但名册前后端脱节、会话刷新缺失、离线补偿不足 |
| 稳定性 | 70 | 423 个后端测试和 78 个前端测试通过；当前未提交迁移存在部署阻塞问题 |
| 安全性 | 62 | RBAC 与敏感路由保护较完整；API Token 明文、容器 root、浏览器 Token 策略和安全响应头仍需整改 |
| 数据可靠性 | 63 | SQLite 事务、WAL、备份和幂等机制较强；迁移失败语义、双存储一致性和当前对账路径有高风险 |
| 代码质量 | 61 | 分层方向正确，但存在超大文件、死代码、重复实现、未使用依赖和仅保留兼容的历史链路 |
| 测试与工程化 | 72 | 测试数量充足、CI 门禁较全面；覆盖率门禁未实际执行，真实覆盖率明显低于配置 |
| 运维可观测性 | 69 | 有 readiness、trace、Prometheus、轮转日志、Bark 告警；调度器存在“假成功”，指标维度也不够准确 |

上线判断：

1. 当前已提交基线的常规功能测试表现良好。
2. 当前未提交的读经状态迁移必须先修复并做迁移演练。
3. 定时消息“失败仍记成功”会直接影响生产运营，属于冻结消息链路中的高优先级整改项。
4. 在 P0 项完成前，不建议合并当前工作区或发布新镜像。

### 1.1 整改执行记录（2026-07-15）

本节记录初始审计后的实际落地结果；后文问题描述保留为整改前证据快照。

| 计划项 | 状态 | 当前结论 |
| --- | --- | --- |
| A1 读经状态迁移与对账 | 已完成 | 严格迁移、事务原子性、派生投影恢复、启动顺序和测试隔离均已落实 |
| A2 调度结果语义 | 已完成 | F1-F7 已落实并通过专项验证，F8 全量 CI 与冻结授权验证通过，详见第 13 节 |
| A3 API Token 安全迁移 | 已完成 | 磁盘 hash、旧明文默认吊销、scope 授权、原子更新、节流和泄露围栏已落实 |
| B1-B5 安全与数据可靠性 | 已完成 | 会话、安全头、非 root、SQLite 历史事实源、异地加密备份与恢复演练均已落实 |
| C1-C3 测试门禁 | 已完成 | 前后端覆盖率门禁、CI smoke、安全公告与 Docker 非 root 发布门禁均已落实 |
| D1-D5 架构与清理 | 已完成 | WhatsApp 双入口拆分、联系人/前端收敛、死代码与依赖清理、directory 取消决策均已落地 |

#### A1 已实施内容

- `runtime-db` 改为单飞候选连接：建表、迁移和完整性校验全部成功后才发布全局连接；失败会关闭候选连接，同进程可修复后重试。
- `busy_timeout` 在 WAL/schema 操作前生效，schema 升级置于 `BEGIN IMMEDIATE`，消除首次多进程启动的 `columnExists -> ALTER` 竞态窗口。
- 迁移源统一读取 `DATA_DIR`；仅 `ENOENT` 表示无历史源，损坏 JSON、错误结构、重复 ID、缺必填字段、非法时间戳和其他 I/O 错误均失败关闭。
- 新增 `json->sqlite:messages:v3-verified` 与 `json->sqlite:reading-state:v3-verified`。即使已有 v1/v2 marker，仍会重新校验和修复旧版时间戳/冲突问题。
- 消息、读经事件、审计和 marker 在同一事务提交；marker 前逐 ID 读回验证并执行 `PRAGMA quick_check`。
- SQLite 与 JSON 的同日 final 冲突会合并比较，最新事件保留 `final=1`，其他历史事件保留但降为 `final=0`，不再用 `INSERT OR IGNORE` 静默丢事件。
- 用户卡片、读经事件和审计改为同一 SQLite 事务；事件或审计任一步失败时三者整体回滚。
- 新事件携带版本化的精确 `readingStatuses` 投影；多日打卡逐日记录，daily reset 使用空投影且不会臆造状态文件。
- 对账只消费显式投影，按用户/日期选择最新事件，使用现有扁平 `reading-status_<user>_<date>.json` 契约、原子写和写后读回；旧事件信息不足时只计为 `unreconstructable`，不猜测覆盖。
- 对账扫描所有已提交显式投影；某个多日事件后来在主业务日被降为 non-final 时，其未被后续事件覆盖的其他日期仍可恢复。
- 启动顺序固定为 runtime DB -> reading-status 对账 -> reading-status 清理 -> 后续组件；失败会阻止 readiness。
- Jest 每个测试文件/worker 使用 `/tmp` 下独立 `AWCAIO_RUNTIME_DB`，并在结束时关闭、清理；真实 `data/runtime.db` 的 SHA-256、大小和 mtime 在完整回归前后完全一致。

#### A3 已实施内容

- 新 Token 仅保存 SHA-256 `tokenHash`；明文只在创建响应返回一次，并设置 `Cache-Control: no-store` / `Pragma: no-cache`。
- 摘要使用 `crypto.timingSafeEqual` 比较；Token 默认 90 天，可通过 `API_TOKEN_TTL_DAYS` 配置但最长 365 天。
- 启动时严格初始化 version 2 store；历史明文字段会被删除并标记 `legacy_plaintext_token_revoked`，旧 Token 默认失效。损坏 JSON/结构会阻止 readiness，不再被当作空库覆盖。
- 创建、删除、格式迁移和 `lastUsed` 更新统一使用串行原子 `updateJSON`；`lastUsed` 五分钟节流，无变化时不执行临时文件替换。
- API Token 的 GET/HEAD 必须有 `read`，其他方法必须有 `write`；role 校验继续生效，scope 不能把 assistant 提升为 admin。JWT 与设备 Token 行为不变。
- Token 文件遵循 `DATA_DIR`、强制权限 `0600`；`.gitignore`、`.dockerignore` 和污染扫描均阻止任意目录下的 `api-tokens.json` 进入提交/镜像。
- 当前仓库未生成真实 `api-tokens.json`，也未检出形如 `awc_` 加 64 位十六进制的真实凭据。

部署兼容提醒：如生产已有旧明文 API Token，升级后会被主动吊销。部署前必须确认管理员密码可用，升级后由管理员重新创建 Token，并按调用方实际用途授予 `read`、`write` 或两者。

#### 整改后验证证据

| 检查 | 结果 |
| --- | --- |
| A1 迁移/对账/事务专项 | PASS，3 suites / 33 tests |
| A3 Token/scope 专项 | PASS，2 suites / 31 tests |
| 后端完整回归 | PASS，58 suites / 496 tests / 3 snapshots |
| 前端完整回归 | PASS，18 files / 78 tests |
| ESLint | PASS，0 error；后端 36 warning、前端 1 warning（均为既有清理项） |
| 生产构建 | PASS，Vite 197 modules |
| runtime SQLite / import smoke | PASS |
| frozen guard / diff check / changed pollution scan | PASS |
| npm audit --omit=dev | PASS，0 vulnerabilities |

当前上线判断：P0-1 至 P0-4 均已完成代码和回归验证；冻结模块最终 diff 已逐文件绑定授权哈希，完整 `test:ci`、安全公告、污染扫描和真实数据哈希核验通过。代码层部署阻塞已关闭，发布前仍需按部署手册执行生产凭据、备份和 WhatsApp 实际发送检查。

## 2. 审核范围、规模与限制

### 2.1 规模

- 源码与测试合计约 52,378 行。
- 后端测试：53 个套件、423 项测试、3 个快照。
- 前端测试：18 个文件、78 项测试。
- 最大文件：
  - api/whatsapp-api.js：2,399 行
  - api/whatsapp-enhanced.js：2,356 行
  - backend/checkin-detector.js：1,044 行
  - backend/repositories/contacts-repository.js：943 行
  - backend/routes/contacts.js：863 行
  - frontend/src/App.vue：856 行

### 2.2 当前工作区

审核开始时已有 8 个 tracked 文件被修改，另有 backend/domain/checkin/reading-status-reconciliation.js 等未跟踪内容。它们属于审核前已有工作，本报告没有覆盖或回滚。

### 2.3 限制

- fast-context MCP 因缺少 Windsurf 凭据无法使用，已改用仓库清单、精确文本搜索和调用关系审查。
- 没有连接真实 WhatsApp 账号，也没有实际向群组发送消息。
- 没有对生产数据执行恢复、迁移或写入演练。
- 前端 pnpm audit 因 npm registry 的旧审计端点返回 HTTP 410，未获得有效安全报告。
- 冻结模块的首轮检查严格只读；2026-07-15 用户随后明确授权全部冻结模块的逐项整改，授权范围、审计基线和后续实施记录见第 13 节。

## 3. 验证结果

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| 后端完整测试 | PASS | 53 suites / 423 tests / 3 snapshots |
| 前端完整测试 | PASS | 18 files / 78 tests |
| 生产构建 | PASS | Vite 197 modules；主 JS 191.08 kB，管理页 JS 146.87 kB |
| ESLint | PASS with warnings | 0 error，后端 36 warning，前端 1 warning |
| import smoke | PASS | API、backend、server.js 动态导入通过 |
| runtime SQLite | PASS with warning | 当前 Node 22 可用但仍显示 experimental；项目目标是 Node 24 |
| frozen guard | PASS | 未发现本次冻结路径违规 |
| git diff check | PASS | 无空白错误 |
| npm audit | PASS | 根项目 603 个依赖节点，无已知公告 |
| pnpm frontend audit | INCONCLUSIVE | registry 审计端点返回 410 |
| 全目录污染扫描 | FAIL | 检出本机 runtime DB、日志等；这些多数已被忽略，data/contacts.json 仍为 tracked 空基线文件 |
| 后端覆盖率 | FAIL | statements 59.03%、branches 45.98%、functions 68.08%、lines 60.66%，低于配置阈值 |

说明：首次后端测试在受限沙箱因 Supertest 无权监听本地端口而失败；在允许本地监听的环境重跑后全部通过，不属于业务失败。

## 4. 阻塞项与高风险发现

### P0-1 当前读经状态迁移会生成系统不读取的派生文件（已按 A1 修复）

证据：

- 新增 backend/domain/checkin/reading-status-reconciliation.js 将文件写到 data/reading-status/用户ID/日期.json。
- backend/repositories/reading-plan-repository.js 实际仍读写 data/reading-status_用户ID_日期.json。
- .gitignore、backup-protection 和 cleanupOldReadingStatus 也只识别扁平文件名。
- 对账文件当前没有直接测试；测试环境还显式跳过启动对账。
- 新文件注释声称 updateUserReadingStatus 已停止写入，但实际实现仍会写旧 JSON。

影响：

- 迁移后的派生数据无法被现有读取链路看到。
- 新目录不会被既有清理与备份规则覆盖。
- 对账可能被标记完成，但业务仍读取旧文件，造成状态证据不一致。

整改：

1. 明确最终设计：推荐 SQLite 为事实源，扁平 reading-status 文件仅作为短期兼容派生视图。
2. 如需继续保留文件，必须复用 reading-plan-repository 的路径生成函数，禁止另建路径协议。
3. 只有所有目标文件写入成功并经读回校验后才记录 reconciliation migration。
4. 为“旧 JSON → SQLite → 派生视图 → 现有 API 读回”增加端到端迁移测试。
5. 对旧文件、错误 JSON、无权限目录、中途失败和重复启动做测试。

部署结论：修复前禁止合并当前迁移工作区。

### P0-2 SQLite 迁移把读取失败当作空数据并永久标记完成（已按 A1 修复）

证据：

- backend/runtime-db.js 的消息迁移捕获所有读取/解析异常后仍写入 json->sqlite:messages:v1 标记。
- 当前未提交的读经事件迁移 readJsonArray 同样把任何异常返回为空数组，随后提交迁移完成标记。
- getRuntimeDb 在全部建表和迁移完成前已经把 DatabaseSync 实例写入模块全局变量；后续初始化异常时，下一次调用可能拿到半初始化实例。
- 当前文件包含原始 NUL 字节作为复合键分隔符，导致 rg 将其识别为二进制文件。

影响：

- 权限错误、短暂 I/O 错误或损坏 JSON 可能被解释成“没有历史数据”，且之后不再重试。
- 启动失败后，同进程内可能继续使用部分初始化数据库。
- 原始 NUL 字节影响代码搜索、审查和部分工具链。

整改：

1. 仅将 ENOENT 解释为“无迁移源”；JSON 解析错误和权限错误必须抛出并阻止 readiness。
2. 所有导入数据、校验和迁移标记置于同一个事务。
3. 先用局部 candidateDb 完成建表、迁移和校验，成功后再赋值给模块全局 db。
4. 失败时关闭 candidateDb 并清空全局引用。
5. 将原始 NUL 改为显式转义或结构化双字段 Map key。
6. 增加故障注入测试和迁移前后行数、校验和审计摘要。

### P0-3 定时消息失败会被 API、注册表和指标记录为成功

证据：

- backend/scheduler.js 的 executeJob 捕获模板、内容和发送错误后只告警，不向调用者抛出或返回失败结果。
- 没有接收者、空内容也只是提前 return。
- triggerJob await executeJob 后无法区分成功与失败。
- api/scheduled-messages-routes.js 和 api/trigger-message.js 因此仍返回 success: true。
- scheduler registry 只要 handler 没抛错就更新 lastSuccessAt 和 success counter。
- 部分接收者或全部接收者失败后，sentCount 仍可能递增。

影响：

- 运维页面显示“已触发/已发送”，实际可能一条都未发送。
- Prometheus 和最后成功时间形成假绿。
- 周任务章节计数可能在发送失败后前进。

用户已于 2026-07-15 明确授权消息发送及其余冻结模块；本项进入第 13 节定义的逐批实施和验证流程。

建议定义统一结果：

- success：所有目标成功。
- partial：部分成功，返回每个目标结果，任务指标记 partial。
- failed：无目标、渲染失败或全部失败，抛出带 code 的错误。
- sentCount 只在定义明确的成功条件下递增。
- 自动 cron 捕获错误用于告警，但必须让 registry 收到失败。
- 增加无接收者、内容缺失、全部失败、部分失败、告警失败和重试幂等测试。

### P0-4 长期 API Token 明文存储，权限字段不参与授权（已按 A3 修复）

证据：

- backend/routes/api-token.js 把完整 awc_ Token 写入 data/api-tokens.json。
- 验证使用普通字符串比较。
- permissions 被保存和返回，但 middleware 只依据 role，不检查 permissions。
- Token 有效期一年，每次使用还会重写整个 JSON 以更新 lastUsed。
- data/api-tokens.json 当前既不在 .gitignore，也不在 .dockerignore 和污染扫描保护清单中；文件目前尚不存在，但一旦在构建前生成，可能进入 Git 或镜像上下文。
- 覆盖率报告显示该文件为 0%。

影响：

- 数据目录、备份或主机只读泄露即可直接获得长期凭据。
- “read-only”权限只是界面数据，没有实际最小权限效果。
- 高频 API Token 调用产生额外磁盘写和竞争。

整改：

1. 与设备 Token 一致，只保存 SHA-256/HMAC hash，明文仅创建时返回一次。
2. 使用 timingSafeEqual。
3. 将 scope/permissions 接入路由授权，或在实现前删除误导字段。
4. lastUsed 做节流更新或迁入 SQLite。
5. 立即把 data/api-tokens.json 加入 Git、Docker 和污染扫描保护；确认历史中未曾提交。
6. 提供旧 Token 轮换迁移，默认吊销现有明文 Token。
7. 补生成、验证、过期、撤销、角色、scope、并发和不泄露测试。

## 5. 主要问题

### P1-1 认证会话生命周期不完整

- 后端签发 access token 和 refresh token，但没有 refresh API。
- 前端把两个 Token 都存入 localStorage；access token 过期后直接清空会话。
- 页面没有明确的退出按钮；共享设备无法方便地清理凭据。
- 服务没有统一 CSP、frame-ancestors、nosniff、referrer-policy 等安全响应头。
- 登录比较为普通字符串比较；内存限流在多进程/多副本下不共享。
- server.js 未配置 trust proxy，反向代理后的 req.ip 策略需明确。

方案：

- 实现 refresh token rotation、服务端撤销版本和 POST /auth/logout；或不实现 refresh，停止签发和存储 refresh token。
- 增加显式退出入口。
- 优先将短期凭据放内存，refresh token 使用 HttpOnly、Secure、SameSite Cookie。
- 加安全响应头中间件并针对 SSE/静态资源验证 CSP。
- 明确反向代理拓扑后设置受控 trust proxy。

### P1-2 容器宣称非 root，实际仍以 root 运行

- Dockerfile 创建 nextjs 用户但没有 USER 指令。
- docker-compose-optimized.yml 显式 user: 0:0。
- entrypoint 对 data、whatsapp_auth、logs 使用递归 chmod 755，没有最小权限。
- 生产容器虽然 drop capabilities，但仍与文档中的“非 root”目标不一致。

方案：

- 镜像构建阶段设置 USER 1001:1001。
- 用一次性 init/chown 或部署前目录权限初始化处理 bind mount，不让业务进程保留 root。
- whatsapp_auth 建议 0700，数据与日志按实际协作需求使用 0750/0640。
- 增加容器 smoke：断言 id -u 非 0、目录可写、敏感目录不可被其他用户读。

### P1-3 消息历史 API 绕过 SQLite 事实源

- message-repository 明确以 runtime DB 为主、JSON 为兼容镜像。
- /api/whatsapp/message-history 却直接读取 data/whatsapp-messages.json，失败才回退内存。
- JSON 兼容写失败不会影响 SQLite 主写，因此该 API 可能返回过时或不完整数据。
- limit 未设置合理上限，且读取时先把完整 JSON 载入内存。

方案：

- 路由统一调用 db.getWhatsAppMessages，增加 chatId、游标、时间范围和最大 page size。
- JSON 镜像只用于迁移/回滚，不再作为在线查询源。
- 补“SQLite 成功、JSON 写失败时 API 仍返回新消息”的回归测试。

### P1-4 联系人与消息仍存在跨存储非原子双写

- contacts 写入先更新 SQLite，再更新 JSON；第二步失败时两份数据分叉。
- user JID、消息也保留 SQLite + JSON 兼容写。
- 进程内写队列只保证单实例，不能保护多副本。
- 当前 Compose 是单实例，因此短期可控，但数据边界不清晰。

方案：

- 为每类数据明确一个事实源；在线读取只读事实源。
- JSON 改为异步导出/快照，而不是同步双写。
- 导出失败应产生 backlog/metric，可重试但不改变主事务结果。
- 若未来多实例，禁止用进程内 Map 作为跨实例锁。

### P1-5 测试覆盖率门禁只存在于配置，不存在于 CI

- jest.config.js 配置 80/75/80/80 阈值。
- package.json 和 GitHub Actions 运行 Jest 时没有 --coverage。
- 实测：59.03 / 45.98 / 68.08 / 60.66，开启 coverage 后退出 1。
- API Token、debug scheduler、scheduler registry 为 0%；whatsapp-enhanced 约 16%。
- 前端没有 coverage provider 和阈值。

方案：

1. 新增 test:backend:coverage，并在 CI 单独运行。
2. 不要立即把全局阈值硬抬到 80；先以当前真实值为不回退基线。
3. 对新增/修改文件设置更高 diff coverage。
4. 优先补 API Token、调度结果、迁移失败、registry 状态、WhatsApp 发送异常和关键前端认证流程。
5. 前端安装固定版本 coverage provider，设置核心 store/service/composable 阈值。

### P1-6 自动打卡仅实时处理，停机或断线期间存在漏处理窗口

- AutoCheckinService 明确停用批量补扫。
- 这样避免旧消息重复污染，但服务停机或 WhatsApp 断线期间的有效报告不会自动补偿。
- 项目存在手动 fetch/detect API，但没有清晰的游标式恢复 SLA。

方案：

- 建立每群 lastProcessedMessageId/时间游标。
- 仅回放游标之后、最近两个业务日内的消息。
- 复用现有 messageId + userId 幂等键。
- 将“重连缺口数量、补偿成功/失败”暴露为指标和管理界面操作。
- 若业务明确接受不补偿，应在运行手册写明人工恢复步骤和最大可接受停机时间。

### P1-7 备份具备本地一致性能力，但恢复闭环不足

优点：

- SQLite 使用 WAL、busy_timeout。
- 备份使用 VACUUM INTO，避免分开复制 db/wal/shm。
- 有分层快照、预写快照和保留清理。

问题：

- startScheduler 对首次 performBackup 为 fire-and-forget，初始化不会因首份备份失败而失败。
- performBackup 失败时返回 success: false 而不是抛出，调用层容易忽略。
- 备份仍在同一 data 挂载内，无法抵御磁盘/主机损坏。
- 没有自动化的“恢复到临时目录并启动读回”演练。
- 备份未说明加密、异地复制与恢复点目标。

方案：

- readiness 只要求备份服务可启动，另设 operational health 报告最近成功备份时间。
- 每日执行临时目录恢复校验，至少运行 SQLite integrity_check 和核心计数校验。
- 加密后复制到独立主机/对象存储，定义 RPO/RTO 和密钥轮换。

## 6. 逐模块评价

| 模块 | 稳定性 | 功能与质量评价 | 主要建议 |
| --- | --- | --- | --- |
| server/config/readiness | 较好 | 初始化有 readiness gate、关键失败退出和 graceful shutdown；入口承担过多装配与 cron | 拆出 app factory/bootstrap；候选 DB 成功后再 ready；增加 operational health |
| JWT/RBAC/设备 | 较好 | 角色守卫、算法固定、设备 Token hash 做得好；refresh/logout 缺失 | 完成会话生命周期，增加安全响应头和代理策略 |
| API Token | 差 | 明文、scope 无效、无测试 | hash、scope 授权、SQLite/节流 lastUsed、完整测试 |
| 用户管理 | 较好 | SQLite 事务与每日幂等日志较强；配置仍硬编码 04:05/7 天 | 统一 config 来源；验证 MAX_UNREAD_DAYS/TIMEZONE 是否实际生效 |
| 联系人/档案/关系 | 中等 | 功能丰富，导入导出和事务测试较多；文件和路由过大，双存储复杂 | 分成 identity/profile/import/directory 服务；SQLite 单一事实源 |
| 名册 directory | 后端可用、产品未完成 | 后端支持 public/full 与编辑，README 仍宣传角色；前端 /directory 却重定向首页并主动注销目录角色 | 明确“恢复名册”或“删除停用能力”二选一，避免长期暴露无 UI 的 API |
| 读经状态引擎 | 较好但当前变更高风险 | 状态机、审计、并发和幂等测试强；当前 SQLite 迁移/对账路径阻塞部署 | 先完成迁移演练和派生视图契约，再合并 |
| 自动打卡检测 | 较好 | 语义解析、LID/JID、消息编辑、人工审核与幂等覆盖较多；单文件超 1,000 行 | 拆 parser/resolver/persistence；增加断线缺口回放 |
| 统计 | 较好 | mentionJid 会进入 mentions 数组，LID/JID 均支持，相关回归通过 | 保持 mention 回归；修复或删除无效 StatisticsOrchestrator |
| StatisticsOrchestrator | 差/未完成 | buildStatistics 返回 text/mentionableUsers，但该类读取 stats.message/mentionedJids；方法实际始终提前返回，且没有调用方 | 删除未使用抽象，或按统一统计 DTO 接入并补测试 |
| WhatsApp 增强服务 | 中等 | 重连、心跳、租约、历史过滤和编辑事件较完整；2,356 行且大量兼容状态 | 拆 connection/event/history/identity/send；补高风险分支覆盖 |
| MessageBus/BaileysAdapter | 中等 | 解耦方向正确；adapter.sendMessage 只 getService，不 ensureConnected | 统一所有发送都走可连接、可释放租约的出口 |
| 定时消息/即时发送 | 高风险 | 模板、防未解析占位符、共享群组和并发写测试良好；失败语义是假成功 | 结果契约、partial/failure 指标、sentCount 条件更新 |
| 每日内容/属灵书籍 | 高风险 | 发送前空内容保护存在，但增量导入会截断权威源，书籍列表契约断裂，损坏 JSON 被吞掉，导入体积超过默认 parser 上限 | 按第 13 节修复权威源事务、契约、输入边界、北京时间与前端换日恢复 |
| 数据层/SQLite | 中等 | WAL、事务和索引较好；启动迁移混在 runtime-db，失败语义危险 | 版本化 migration runner、迁移前快照、校验和、失败关闭候选 DB |
| JSON data-store | 较好（单实例） | 原子 rename、重试、串行队列和备份保护完善 | 明确仅单实例；缩小兼容 JSON 的在线职责 |
| 备份 | 中上 | 本地一致快照能力较强 | 异地、加密、恢复演练、最近成功指标 |
| 可观测性 | 中等 | trace、Winston、Prometheus、Bark 齐全 | 调度失败透传；HTTP path label 使用 baseUrl + route pattern，避免冲突/高基数 |
| DebugScheduler | 低价值 | 动态设置 process.env.DEBUG 对已初始化库通常无效；无前端入口，覆盖率 0 | 删除或改为 logger.setLogLevel，并加明确开关和测试 |
| 前端主应用 | 中等 | Pinia、SSE 实时同步和群组过滤完整；App.vue 856 行并手写 DOM 菜单 | 拆状态操作菜单组件；增加退出、错误恢复和可访问性测试 |
| 前端管理页/报告 | 较好 | 懒加载管理页、分区、焦点管理和报告组件测试较好 | 继续拆分 ReportGroupDetailDrawer 等大组件；显示后端任务真实结果 |
| 前端消息/书籍 | 中等 | 功能完整但均属冻结模块；MessageSenderPanel 847 行 | 仅授权后拆分；统一 API 错误 DTO、移除生产 console |
| CI/脚本 | 中等 | Node 24、权限测试、冻结守卫、污染扫描、前后端测试和构建齐全 | 加 coverage、import smoke、依赖审计、容器非 root smoke、迁移/恢复演练 |
| 文档/仓库卫生 | 中等 | README 与结构说明较清晰；名册、Node 本地基线和冻结范围有漂移 | 删除 tracked .bak；同步 README；为审核报告建立索引 |

## 7. 冗余、垃圾、未调用和不明代码清单

### 可确认清理候选

- 根项目未使用直接依赖：axios、dayjs、multer。
- 前端未使用直接依赖：libphonenumber-js。
- tracked 备份文件：.env.example.bak、docker-compose-optimized.yml.bak。
- backend/domain/checkin/state-reconciliation-service.js 仅被测试引用，生产入口不可达。
- StatisticsOrchestrator.generateAndSendStatistic 没有生产调用者，且 DTO 字段错误。
- DebugScheduler 无产品入口，覆盖率 0，动态 DEBUG 机制效果可疑。
- backend/services/whatsapp/connection-enhanced.js 存在连续重复 return。
- ESLint 检出 37 条 warning，包括未使用 import/参数和无效 eslint-disable。
- 前后端各维护一份 template-placeholders，注释要求人工同步，仍有漂移风险。

### 需先确认再清理

- api/notification.js 同时保留 Express 与 Vercel 风格语义，当前自托管模式仍挂载；需确认 Bark/Webhook 是否在用。
- JSON 兼容镜像不能直接删除，必须先完成 SQLite 单一事实源和恢复方案。
- directory 后端能力可能是暂停而非废弃，清理前需产品决定。
- 自动打卡批量补扫入口已停用；应先决定是否用安全游标回放替代。

### Baileys 补丁风险

- 当前依赖是 7.0.0-rc13，脚本注释仍引用 rc.9。
- patch 函数没有验证 find 是否真正命中；即使 replace 没发生，也可能打印“已应用”。
- 这是安装阶段的假成功风险。

方案：对每个补丁计算预期前后 hash/特征，未命中就让安装失败；长期应升级到包含上游修复的正式版本并删除本地补丁。

## 8. 功能缺失与优化建议

1. 会话刷新、退出、撤销：当前 15 分钟 access token 过期后只能重新登录。
2. 名册产品入口：后端和角色存在，但前端明确停用，与 README 不一致。
3. 自动打卡缺口恢复：需要安全、有限、幂等的重连回放。
4. 调度执行历史：需要持久化每次任务的开始、目标、成功/失败、耗时、错误和幂等键。
5. 运营健康页：显示 WhatsApp 状态、最后成功发送、最后成功备份、每日重置、内容预热、队列积压和迁移版本。
6. 数据迁移工具：增加 dry-run、备份、校验、commit、rollback 五阶段。
7. 联系人与名册管理 UI：若决定保留，应覆盖档案、关系、照片、导入导出、审计和恢复。
8. 审计导出与保留策略：事件无限增长、审计全局 5,000 条裁剪，需要明确合规保留期。
9. API 契约：统一 error/code/traceId/details，避免各路由自行返回不同形状。
10. 可访问性：把 App.vue 动态 createElement 菜单改成 Vue dialog 组件，支持焦点圈和 Escape。

## 9. 详细整改计划

### 阶段 A：部署阻塞修复（预计 2 至 4 天）

A1. 修复读经状态迁移与对账（已完成）

- 文件：backend/runtime-db.js、backend/domain/checkin/reading-status-reconciliation.js、backend/repositories/reading-plan-repository.js、backend/backup-protection.js。
- 动作：统一路径；严格区分 ENOENT/损坏/权限错误；迁移事务；读回校验；候选 DB；移除原始 NUL。
- 测试：新增 migration-reading-state.int.test.js 和 reconciliation.int.test.js。
- 验收：从包含历史 JSON 的临时 data 目录启动两次，第二次幂等；API 时间线、状态文件和 SQLite 一致。
- 回滚：迁移前 VACUUM INTO 快照，失败不写 migration marker。

A2. 修复调度结果语义（已完成）

- 文件：backend/scheduler.js、backend/scheduler/registry.js、api/scheduled-messages-routes.js、api/trigger-message.js。
- 授权：用户已在当前对话明确授权全部冻结模块的审核、修改、调试与验证。
- 受保护路径至少包括：`api/scheduled-messages-routes.js`、`api/trigger-message.js`、`api/_lib/message-sender.js`、`frontend/src/components/MessageSenderPanel.vue` 和相关 composable；最终 diff 必须逐文件绑定冻结授权哈希。
- 动作：结构化结果、失败抛出、partial 指标、sentCount 条件更新、运行记录。
- 验收：所有失败场景 API 不再返回 success，registry.lastSuccessAt 不更新。

A3. API Token 安全迁移（已完成）

- 文件：backend/routes/api-token.js、backend/middleware/auth.js、相关测试。
- 动作：hash、scope、轮换、节流 lastUsed。
- 验收：磁盘和列表响应均不出现完整 Token。

### 阶段 B：安全与数据可靠性（预计 4 至 7 天）

B1. 完成认证生命周期和退出 UI。（已完成）

B2. 添加统一安全响应头；确认反向代理和 CORS 环境变量只保留一套。（已完成）

B3. 容器切换非 root，并增加权限 smoke。（已完成实现；实际镜像 smoke 为发布前 CI 硬门禁）

B4. message-history 改读 SQLite，逐步停止在线 JSON 双读。（已完成）

B5. 建立异地加密备份和自动恢复演练。（已完成）

### 阶段 C：测试门禁（已完成）

C1. CI 启用后端覆盖率，初始不回退阈值：（已完成）

- statements 59%
- branches 45%
- functions 68%
- lines 60%

随后每个迭代提高 3 至 5 个百分点，关键修改文件要求不低于 80%。

C2. 前端增加 coverage provider；优先覆盖 auth-store、http-client、MessageSender 工作流和登录过期。（已完成）

C3. GitHub Actions 增加：（已完成）

- npm run smoke:imports
- npm audit
- Docker 非 root/health smoke
- 迁移 dry-run
- 备份恢复 smoke
- Baileys patch 特征校验

### 阶段 D：架构与清理（已完成）

D1. 拆分 api/whatsapp-api.js：（已完成）

- connection-routes
- group-routes
- message-history-routes
- auto-checkin-config-routes
- auto-checkin-review-routes
- diagnostics-routes

D2. 拆分 api/whatsapp-enhanced.js：（已完成）

- connection controller
- message event mapper
- identity mapping
- history cache
- checkin event publisher
- statistics sender

D3. 拆分联系人和前端大组件；每个模块通过 service DTO 交互。（已完成）

D4. 删除已确认死代码、未使用依赖、tracked .bak 和无效 eslint-disable；将 warning 上限设为 0。（已完成）

D5. 对 directory 做产品决策：（已完成，选择取消独立产品能力）

- 若恢复：补页面、路由守卫、端到端测试和文档。
- 若取消：删除角色、环境变量、后端路由、备份快照和文档，减少攻击面。

## 10. 建议的验证矩阵

每个普通改动：

    npm run lint
    npm run test:backend
    npm run test:frontend
    npm run build
    npm run smoke:imports
    npm run guard:frozen-modules
    git diff --check

迁移改动额外执行：

    npm run test:backend -- migration
    npm run test:backend -- reconciliation
    node scripts/check-runtime-sqlite.mjs

发布前额外执行：

    npm run test:backend -- --coverage --runInBand
    npm audit
    docker build
    容器非 root 与 /api/ready smoke
    临时目录备份恢复和 SQLite integrity_check

消息链路改动还必须保留：

- 真正可 mention 的用户进入 mentionedJids。
- 只有文本标签的用户不能伪装成真实 mention。
- LID 和传统 JID 均可作为 mention 目标。
- 发送失败、部分成功和超时不会返回假成功。

## 11. 推荐执行顺序

1. 暂停部署当前工作区。
2. 修 P0-1/P0-2 迁移与对账，并做临时数据演练。
3. 按已取得的冻结模块授权修 P0-3 调度假成功，并逐批跑专项测试。
4. 修 P0-4 API Token。
5. 启用真实覆盖率门禁并补高风险测试。
6. 完成非 root、会话生命周期和 SQLite 单一事实源。
7. 决定 directory 与离线补偿的产品方向。
8. 最后执行大文件拆分与清理，避免在高风险修复期间扩大变更面。

## 12. 最终评价

AWCAIO 不是“不可用的项目”。相反，它已经具备明确业务价值、较多针对真实事故场景的回归测试、较好的读经状态幂等设计、正确的 WhatsApp mention 传递，以及比一般小型自托管项目更完整的备份和可观测性基础。

它当前的主要问题是演进速度快于架构收敛速度：旧 JSON 与新 SQLite、旧 API 与新 service、暂停的 directory、多个发送出口和多个兼容层同时存在。结果是测试数量看起来很高，但关键迁移、Token、调度状态和超大 WhatsApp 模块仍存在盲区。

按本报告顺序完成 P0 与 P1 后，项目可达到“可持续单机生产”的水平；完成单一事实源、覆盖率门禁、非 root、恢复演练和模块拆分后，才适合把稳定性目标提升到高可靠运营级别。

## 13. 冻结模块专项审核与实施记录

### 13.1 授权、边界与审核顺序

- 用户于 2026-07-15 在当前对话明确要求先全面审核全部冻结文件和模块，再配合本报告逐一修改、逐步调试、逐步验证；这构成当前轮次的明确修改授权。
- 在本节专项审核和实施计划落盘前，没有修改冻结业务源码；审核只使用源码调用链、现有测试、临时目录复现和 Git 历史。
- `fast-context` MCP 因当前环境没有 Windsurf Key 无法使用，已如实回退到 `rg`、逐行源码、运行时 mock 和临时数据目录交叉验证。
- `AGENTS.md` 列出 15 条受保护路径；冻结守卫额外保护 3 个统计路径。本节一并审核，避免“文档冻结范围”和“CI 实际冻结范围”产生盲区。
- 后续每一批都遵循：先记录问题与验收条件，再做最小修改，再跑专项测试；专项通过后才进入下一批。最终还需完整回归和逐文件 `git diff --binary HEAD -- <path>` SHA-256 授权绑定。

### 13.2 逐冻结文件结论

| 冻结文件 | 职责与调用位置 | 结论 | 主要问题 / 处理方向 |
| --- | --- | --- | --- |
| `frontend/src/components/DailyBiblePlan.vue` | 首页每日读经计划展示 | P1 | 换日请求前就推进 `currentDate`，失败后不再重试且继续显示旧计划；年份使用浏览器本地时区；无组件测试 |
| `frontend/src/components/DevotionalBookImportPanel.vue` | 管理端属灵书籍导入、列表和按日预览 | P0/P1 | 后端返回对象 Map，组件只接受数组，列表永远为空；按书查询方法漏导出导致预览 500；大文件会被默认 100 KB parser 拒绝；无 rejected/冲突详情和组件测试 |
| `frontend/src/components/MessageSenderPanel.vue` | 普通、即时、定时发送的合并管理页 | P0/P1/P2 | 失败也清空表单；按钮无进行中保护；即时输入错误宣称支持环境变量；页面打开会反向写联系人；存在未使用变量/函数及内联样式 |
| `frontend/src/components/MessageSenderPanel.scoped.css` | 上述合并面板样式 | P2 | 状态选择器重复且冲突；存在 `.variables-config`、`.weekly`、`.phone-manager-modal` 等孤儿样式；模态框样式又以内联方式重复 |
| `frontend/src/components/ScheduledMessagesPanel.vue` | 历史独立调度面板 | 陈旧清单 | 文件已在提交 `25bf487` 删除，功能已并入 `MessageSenderPanel.vue`；`AGENTS.md` 和冻结守卫仍列出不存在路径 |
| `frontend/src/composables/use-message-sender.js` | 三个发送 composable 的组合入口及前端校验 | P1/P2 | 接收者优先级与后端相反；空白模板仍判定有效；与 `use-schedule-management` 形成循环导入；传递未使用的 `baseURL` |
| `frontend/src/composables/use-schedule-management.js` | 调度 CRUD、触发、共享群组和即时发送 | P0/P1 | 忽略 207/结构化结果并统一提示成功；无触发中状态；保存校验依赖组件入口；错误被吞后调用者无法决定是否保留草稿 |
| `frontend/src/composables/use-send-workflow.js` | 普通批量发送 | P0 | 发请求前清空表单；使用未等待 IIFE；只有 console 进度；localStorage 损坏会中断；浏览器擅自把 LID 改成未经服务端核验的手机号 JID |
| `frontend/src/composables/use-template-management.js` | 模板 CRUD、本地缓存与即时渲染 | P1/P2 | `loadTemplatesLocal()` 不返回 Promise；缓存损坏可能未处理；先改本地再请求导致失败时分叉；`{BOOK}` 与定时权威清单漂移；401/403 处理不一致 |
| `backend/repositories/reading-plan-repository.js` | 读经计划、属灵书籍、圣徒权威源和 reading-status 文件 | P0/P1 | 增量导入会截断权威源；非启用书也能改发送源；overwrite 语义分叉；文件名冲突；读改写竞态；损坏 JSON 被吞；userId 路径逃逸与写失败假成功 |
| `backend/daily-content-warmup.js` | 当日/次日内容预热和告警 | P1 | 内容缺失只返回 `success:false`；调用方忽略结果，registry 记成功；缺少“缺内容必须失败”的可选严格契约和 cron 集成测试 |
| `api/instant-message.js` | 管理端多目标即时发送 | P0/P1 | 全部普通失败可返回 `207 + success:true`；混合成功与 503 反而返回 503；输入无 trim/去重/数量/长度/JID 边界；未解析环境变量可进入底层 |
| `api/trigger-message.js` | 历史单任务触发入口 | P0/P2 | 缺 ID、未知任务、调度器缺失状态码错误；执行失败仍称“消息已发送”；与调度路由重复 |
| `api/scheduled-messages-routes.js` | 调度配置、共享群组、模板和手动触发 API | P0/P1 | 触发假成功；POST/PUT 校验不完整；可保存空目标/空白模板/非法时间；读改写并发丢更新；保存后 reload 失败会把坏配置留在磁盘 |
| `api/_lib/message-sender.js` | 统一连接、文本 mention 解析与发送 | P1 | 全局用户名映射可把非目标群成员的文本 `@姓名` 升级为真实 mention；同名/标点/重复未处理；固定 lease reason 会让并发请求互相释放；无必要的全局 eslint disable |
| `backend/routes/statistics.js` | 统计预览/发送及部分运维入口 | P1/P2 | 统计批量结果本身结构化且 mention 链正确；但调度 start/stop 入口仍受调度器吞错影响，单文件混入 debug、调度、指标等多个职责 |
| `backend/domain/reporting/statistics-service.js` | 统计口径和可 mention 用户解析 | 当前合规 | 仅真实群成员身份进入 `mentionJid`；LID/JID 都保留实际身份；纯文本用户只进 textOnly。必须保留现有回归 |
| `backend/domain/reporting/statistics-orchestrator.js` | 试验性消息总线统计编排 | P2/死代码 | 无生产调用者；读取不存在的 `stats.message` / `stats.mentionedJids`，因此 `generateAndSendStatistic()` 实际总是提前返回 |

### 13.3 已证实的故障与复现结果

#### F-P0-1 调度结果假成功

运行时复现而非仅靠静态推断：

- 无接收者、空内容、未知模板三种 `executeJob()` 均 resolve 为 `undefined`。
- 无接收者任务经 `schedulerRegistry` 执行后，`lastSuccessAt` 被写入、`lastError` 仍为 `null`，指标计为 success。
- 单目标全部失败和两目标部分失败也 resolve 为 `undefined`。
- 带 `startChapter` 的全部失败任务把 `sentCount` 从 0 增至 1；随后部分失败又增至 2。
- 两条触发 API 对无目标任务均返回 HTTP 200；历史入口还返回“消息已发送”。

根因位于 `backend/scheduler.js:419-462,503-512` 与 `backend/scheduler/registry.js:41-58`：执行层吞错且无结果 DTO，registry 只能把“没有抛异常”误认为成功。

#### F-P0-2 普通/即时发送错误语义

- `api/instant-message.js:68-74` 把“全部普通 500 失败”映射成 `207 + success:true`；前端又把所有 2xx 当成功。
- `MessageSenderPanel.vue:753-757` 不管校验失败、partial 还是网络失败都会清空即时消息。
- `use-send-workflow.js:34-75` 在发送前清空普通消息，然后启动不可等待的后台 IIFE；调用者没有完成、失败或重试失败项的能力。
- Axios 65 秒总超时、底层单次 60 秒且最多三次、发送队列等待和即时串行多目标互相冲突。底层超时无法取消真实 socket 发送，当前又没有幂等键，存在“客户端认为失败、消息稍后送达、人工重试造成重复”的窗口。

#### F-P0-3 属灵书籍导入破坏权威源

在隔离临时目录连续执行导入，得到：

```json
{
  "incrementAuthorityDates": ["2026-07-16"],
  "inactiveAuthorityBookKeys": ["other"],
  "overwriteFalseBook": "second",
  "overwriteFalseAuthority": "replacement"
}
```

这证明：

- 第二次只导入一天会把整个 `saint-calendar.json` 缩成该批次。
- 导入非当前 `DEVOTIONAL_BOOK` 也会改写实际发送权威源。
- `overwrite=false` 时书籍文件保留旧内容，authority 却使用新内容，两个事实源相互矛盾。
- 返回的 added/updated/total 来自被截断的 authority，不是实际书籍文件合并结果。

根因位于 `reading-plan-repository.js:492-570`：书籍文件先 merge，但 authority 只用 `normalizedItems` 整体重写。

#### F-P0-4 书籍前后端契约和请求体上限

- `listDevotionalBooks()` 返回 `{ [bookKey]: bookInfo }`，`DevotionalBookImportPanel.vue:215-216` 却只接收数组；现有 API stub 返回数组，掩盖了真实契约断裂。
- `getDevotionalCalendarByBook()` 定义在 `reading-plan-repository.js:652-657`，但文件末尾导出列表遗漏该函数；`local-db.js` 因而把真实方法绑定成 `undefined`，`/daily-plan?type=calendar&bookKey=...` 和管理端快速预览会在生产实现中报 500。现有路由测试用 mock 方法，再次掩盖了真实装配错误。
- `static-data/kuangye-calendar.json` 为 556,071 bytes，`static-data/reading-plans.json` 为 150,880 bytes；`server.js` 使用 Express JSON 默认约 100 KB 限制，管理端导入真实完整文件会收到 413。

#### F-P1-1 内容与状态文件失败语义

- 书籍配置、读经计划和按书日历的多个读取函数把损坏 JSON/权限错误降级为空或静态源，可能覆盖损坏证据并形成假绿。
- `saveDevotionalBook`、`deleteDevotionalBook`、authority upsert 仍是分离 read + write，两个管理请求可互相覆盖。
- 并发保存两个书籍配置的隔离复现最终只剩后一项，证明 `writeJSON` 的单次原子 rename 不能替代整个读改写的互斥。
- 导入路由总会把未填写的元数据以 `undefined` 传入；对象展开会覆盖已有 author/suffix/file/note，随后规范化为默认 name/file，属于静默元数据丢失。
- 文件名允许 `reading-plans.json`、`saint-calendar.json`、`devotional-books.json`，也允许不同书籍共用同一文件，可能覆盖关键数据。
- `saveSaintCalendar([])` 可直接清空发送权威源；当前没有空输入保护或显式“清空”操作确认。
- `updateUserReadingStatus()` 未限制 userId；带 `/../` 的输入可逃逸 `DATA_DIR`。写失败返回 null 而非抛错；读取把损坏/权限错误一律当不存在。

#### F-P1-2 北京时间、换日与预热

- `/daily-plan` 默认日期和 `/send-daily-plan` 都使用 UTC 日期，上海 00:00–07:59 手动调用会取前一天。
- `DailyBiblePlan.vue` 换日时先更新 `currentDate` 再请求；失败后每分钟检查认为已经更新，不再重试，同时仍展示旧内容。
- `currentYear` 使用浏览器本地年份，计划日期使用北京时间，跨年边界可能显示错误年份。
- `warmupDailyContent()` 内容缺失返回 `success:false`；`server.js` 两个 cron handler 不检查返回值且捕获异常不重抛，registry 会记录假成功。

#### F-P1-3 mention 与身份边界

统计主链当前满足冻结准则：

- `mentionJid` 最终进入 WhatsApp `mentions` / `mentionedJids` 数组。
- 群成员实际是 `@lid` 就使用 LID，实际是 `@s.whatsapp.net` 就使用传统 JID。
- 无真实群成员身份的文本 `@姓名` 只进入 textOnly，不进入 mention 数组。

需要修复的是通用手动发送：`api/_lib/message-sender.js` 优先查全局用户名 Map，不验证该身份是否属于目标群；它可能把普通文本升级成错误的真实 mention，也可能在群内实际为 LID 时选择 phone JID。整改不得改变统计主链已验证的正确行为。

### 13.4 功能缺失、冗余与不明代码

- 调度没有持久化 execution/per-recipient delivery 记录，也没有 partial 只重试失败目标的机制；跨进程、重启和多副本仍无幂等保证。
- 调度配置 API 没有单一权威 schema；scheduler、API 和前端各做一部分校验，且目标优先级相反。
- 前端声明支持 `{MEETING_DAY}`，实现不支持；本地普通模板支持 `{BOOK}`，定时清单不支持；`{READING}/{SAINT}` 又没有正常的 `includeDailyPlan` 编辑控件。
- `sentCount` 与 `{CHAPTER}` 无实际关联：有 startDate 时章节按日期推进，无 startDate 时永远停在 startChapter。计数名称和业务语义不明。
- `deleteDevotionalBook()` 没有生产调用者，删除配置后还会留下日历文件/authority 孤儿。
- 日历导入静默丢弃非法项并以最后一项覆盖重复日期，API/UI 不报告 rejected/duplicate 数量。
- `ScheduledMessagesPanel.vue` 是不存在的陈旧冻结条目；`StatisticsOrchestrator.generateAndSendStatistic()` 是生产不可达且 DTO 已失配的死路径。
- 消息面板保留未使用 import/变量/函数；CSS 有重复和孤儿选择器；三个子 composable 保留不使用的 `_baseURL` 兼容参数。

### 13.5 分批实施顺序与验收条件

| 批次 | 最小修改范围 | 验收条件 | 状态 |
| --- | --- | --- | --- |
| F1 调度真实结果 | scheduler、registry、两个触发 API、调度前端反馈 | 2/2=success；1/2=partial；0/2=failed；无目标/空内容/模板错不再假成功；仅全成功更新 lastSuccessAt/运行计数；重复触发为 busy/409 | 已完成专项验证 |
| F2 调度配置一致性 | 权威校验器、原子配置更新、前后端目标解析 | POST/PUT 同一校验；非法时间/空模板/空目标/未知占位符不落盘；并发更新不丢数据；共享组与直接目标二选一 | 已完成专项验证 |
| F3 普通与即时发送 | instant API、通用 sender、两个前端 workflow | 全成功/partial/failed DTO 精确；失败保留草稿；LID 原样交后端；输入上限/JID 校验；按钮防重复；未解析环境变量拒绝 | 已完成专项验证 |
| F4 mention 与连接租约 | 通用 mention 解析及 connection lease 相邻层 | 仅目标群真实、唯一成员进入 mentions；LID/JID 保真；文本-only/同名歧义不升级；并发发送只释放自身 lease | 已完成专项验证 |
| F5 属灵书籍权威源 | repository、内容 API、导入 UI | 增量 merge 不截断；仅启用书同步 authority；overwrite 一致；保留名/文件归属校验；原子读改写；契约统一；真实大文件可导入 | 已完成专项验证 |
| F6 每日内容与状态 | DailyBiblePlan、warmup、content routes、reading-status | 北京日期统一；换日失败持续重试且不展示旧日计划；缺内容让 cron 失败；路径不能逃逸；损坏 JSON 不伪装不存在 | 已完成专项验证 |
| F7 质量收敛 | 模板契约、死代码、孤儿 CSS、陈旧冻结清单 | 清单与现行文件一致；前后端占位符无漂移；无确认死代码/孤儿样式；新增直接组件/composable 测试 | 已完成专项验证 |
| F8 全量验证与授权 | 全项目 | 专项、后端、前端、build、lint、smoke、SQLite、污染、安全公告、frozen guard 全过；真实 runtime DB hash 不变；报告回填结果 | 已完成 |

### 13.6 专项测试矩阵

| 领域 | 必测输入 / 场景 | 必须得到的结果 |
| --- | --- | --- |
| 调度执行 | 2/2、1/2、0/2；无目标；空内容；模板/每日数据错误；告警失败 | 精确 success/partial/failed；告警失败不覆盖原始结果 |
| 调度状态 | cron/manual 重叠、连续点击、未知任务、调度器缺失 | 第二次 busy/409；404/503 一致；partial/failed 不写 lastSuccessAt |
| 调度配置 | 空白模板、非法 weekday/time、未知占位符、空共享组、双目标来源、重复 ID、并发 PUT | 400/422 且不写盘；有效并发更新不丢字段/计数 |
| 普通/即时发送 | 全成功、partial、全 503、全普通失败、无 message key、队列满、缓存损坏 | 精确 DTO；无假成功；失败保留正文和失败目标；无未处理 rejection |
| 发送输入 | 空白/非字符串/超长正文、重复/超量/非法目标、`${...}`、`@lid` | 发送前拒绝非法输入；合法 LID/JID 原样进入权威映射 |
| mention | 群成员 LID、传统 JID、非成员文本、同名、重复、标点 | 实际成员身份进入数组；文本-only/歧义不进入数组；统计既有测试保持通过 |
| 书籍导入 | 首次、增量、overwrite true/false、非启用书、保留文件名、文件冲突、并发导入、损坏源 | 书籍与 authority 一致、原子、无截断；冲突和损坏失败关闭 |
| 内容读取 | runtime 缺失、runtime 损坏、静态缺失、authority 空/缺日、北京时间跨日/跨年 | 仅 ENOENT 可回退；损坏显式失败；权威源按启用书可重建 |
| reading-status | 合法 ID、`../`、绝对路径、损坏 JSON、权限错误、写失败 | 目录 containment；仅 ENOENT 返回 null；其他错误上抛且 API 不报成功 |
| 前端每日计划 | 初始成功、初始失败、换日成功、换日失败后重试、跨年 | 不展示错日数据；失败可恢复；年份来自计划/北京时间 |

### 13.7 冻结授权记录要求

最终修改冻结文件后，`.codex/frozen-module-authorizations.json` 必须为每个实际变更路径记录：

- `path`
- `authorizedBy: "user"`
- `authorizedAt`
- 未过期的 `expiresAt`
- 与本轮“全面审核后逐一修复、逐步测试”一致的 `reason`
- 最终稳定 diff 的 `diffSha256`

哈希必须在所有冻结文件补丁和格式化都完成后，按守卫同一算法生成；任何后续改动都会使授权失效，必须重新计算。历史过期授权不得被当作本轮授权证据。

### 13.8 F1 调度真实结果实施记录

已完成：

- `MessageScheduler.executeJob()` 统一返回 `success / partial / failed / busy` DTO，汇总字段固定为 `total / succeeded / failed`，并保留逐目标结果。
- 无接收者、空内容、模板/每日数据渲染错误和全部投递失败不再 resolve 为假成功。
- 同一 messageId 增加进程内 in-flight 防重；已注册任务的手动触发统一走 registry，第二次触发返回 `JOB_BUSY`。
- 告警通道改为 best-effort 隔离；告警自身失败不会覆盖原始投递结果。
- `sentCount` 仅所有目标确认成功后递增；消息已全部发送但计数持久化失败返回 `partial + PERSISTENCE_FAILED`，避免误导为“零投递失败”后整批重发。
- Registry 只有真实 success 才更新 `lastSuccessAt`；partial/failed 更新 `lastFailureAt`，busy 单独计数；重新注册同 ID 任务保留历史。
- `/api/scheduled-messages?action=trigger` 与 `/api/trigger-message` 共用同一严格映射：200/207/400/404/409/422/502/503/500；无效内部 DTO 失败关闭为 `INVALID_SCHEDULER_RESULT`。
- 前端按任务 ID 禁止重复点击，展示“触发中”，保存并展示本页最近执行；启用状态与最近结果分离；partial 和持久化失败均不会显示成功 toast。

专项验证：

| 检查 | 结果 |
| --- | --- |
| Scheduler、Registry、并发写、Cron、两触发 API、鉴权 | PASS，6 suites / 79 tests |
| 前端 schedule/message composable | PASS，2 files / 12 tests |
| 生产前端构建 | PASS，Vite 197 modules |
| ESLint | PASS，0 error；后端 35 warning、前端 1 warning（均为后续清理项） |
| `git diff --check` | PASS |

验证环境说明：Supertest 在受限沙箱内因 `listen EPERM` 无法绑定临时本地端口；在获准的本地监听环境以相同命令重跑后 6 个套件全部通过。该失败属于测试环境权限，不是业务失败。

### 13.9 F2 调度配置一致性实施记录

已完成：

- 新增后端单一调度定义校验器：校验 enabled、ID 唯一/安全、name、weekday、真实 24 小时时间、IANA timezone、模板长度/空白/未知占位符、variables、每日内容开关、严格 JID/LID/环境变量接收者和目标二选一。
- `MessageScheduler.loadConfig()` 在环境变量替换后、运行时目标展开前执行权威校验；坏配置失败关闭。任一 cron 注册失败会撤销本轮半注册任务并向启动方抛错。
- 配置 API 的 PUT/POST/DELETE 全部改为 `updateJSON` 原子读改写，并增加路由级 mutation/reload 串行化；与 `incrementSentCount` 共用同一文件队列。
- 每次 mutation 先严格验证磁盘原始结构，再验证 candidate；损坏 JSON shape 不会被归一化为空结构后覆盖。DELETE 同样经过完整配置校验。
- reload 失败时仅在磁盘仍精确等于本次 committed 版本时回滚；若期间已有 sentCount 等并发更新则跳过回滚，避免覆盖新状态；回滚后尽力恢复旧 scheduler。
- POST 创建返回 201；PUT 禁止改 ID 和已下线 content；空模板、99:99、越界 weekday、空目标/空共享组、未知变量、重复 ID 均返回稳定 422 且不写盘、不 reload。
- 前后端统一为 broadcastGroup 优先且持久化时删除 recipients；前端共享组为空时不再回退陈旧直接目标。
- 前端接收者/模板/草稿校验移入独立 util，拆除 `use-message-sender` 与 `use-schedule-management` 循环导入；composable 本身会阻止坏请求，不再依赖单一组件调用入口。
- UI 删除未实现的 `{MEETING_DAY}` 宣称，列出真实支持变量，并增加 `includeDailyPlan` 控件。

专项验证：

| 检查 | 结果 |
| --- | --- |
| Validator、Scheduler、Registry、并发写、配置/触发 API、鉴权 | PASS，6 suites / 121 tests |
| 前端完整回归 | PASS，19 files / 91 tests |
| 真实 `data/scheduled-messages.json` 解析与目标展开 | PASS，3 messages；daily=3；每项 3 targets |
| 真实调度配置文件 SHA-256 | 读取前后保持 `5fa6d3d9f09f9d3d71a19a09407574783ef7d6d04844b48940a37d24f3f7b97b` |
| 生产构建 | PASS，Vite 198 modules |
| ESLint | PASS，0 error；后端 35 warning、前端 1 warning |
| `git diff --check` | PASS |

### 13.10 F3 普通与即时发送实施记录

已完成：

- `/api/instant-message/send-instant-message` 改为稳定的逐目标结果契约：全部成功为 `200 + success`，部分成功为 `207 + partial`，全部普通投递失败为 `502 + failed`，全部未连接为 `503 + failed`；任何全失败场景均不再返回 `success:true`，一个成功加一个未连接仍准确返回 207。
- API 在开始任何投递前完整校验正文与全部接收者：正文必须为非空字符串且不超过 60,000 字符；拒绝未渲染 `{...}` / `${...}`；接收者 trim、稳定去重、最多 20 个，并限制为受支持的 WhatsApp JID/LID。合法 `@lid` 不经浏览器或 API 转换，原样进入 `sendText`。
- 普通发送移除 fire-and-forget IIFE 和浏览器 `localStorage` 的 LID→手机号 JID 改写，统一等待批量 instant API 的真实结果。只有全部成功才清空正文、选择和模板；partial 只保留经过完整结果证明的失败目标；全失败和校验失败保留完整草稿。
- 新增前端发送结果权威归一化：`status`、`success`、汇总计数和逐目标结果必须相互一致；残缺或矛盾 DTO 以 `INVALID_SEND_RESULT` 失败关闭，防止错误“成功”清空草稿。失败结果不足以精确证明所有失败目标时保留原目标全集，不猜测性缩小重试集合。
- 普通与即时发送均在首次 await 前设置 loading guard，阻止连续点击；相关正文、接收者和模板控件在请求中禁用。处理响应时还会比对请求快照，若状态已被程序或其他路径修改，旧响应不会覆盖新草稿或把旧群组写入另一接收者标签。
- 无 HTTP 响应的超时/网络中断不再宣称“确定失败”，而标记 `DELIVERY_STATUS_UNKNOWN`，明确提示服务端可能已完成投递并要求先核对接收端、避免立即重试。普通发送、即时发送和手动触发请求超时统一延长到 300 秒。
- 前端与后端共同限制一次最多 20 个目标并校验正文上限/JID；即时发送 UI 删除了“可输入环境变量”的错误提示，显示真实 JID/LID 约束和超限提示。

专项验证：

| 检查 | 结果 |
| --- | --- |
| Instant API 全成功/partial/全失败/全未连接/混合未连接、输入边界与管理员鉴权 | PASS，2 suites / 20 tests |
| 前端结果归一化、普通/即时 workflow、loading、防草稿竞态、未知投递与输入上限 | PASS，4 files / 40 tests |
| 前端完整回归 | PASS，21 files / 110 tests |
| 生产构建 | PASS，Vite 199 modules |
| 相关 JS ESLint / Vue 编译 | PASS，0 error；全项仍只有既有 `auth-store.js` 1 warning |
| `git diff --check` | PASS |

验证环境说明：Supertest 在受限沙箱内仍因 `listen EPERM` 无法绑定临时端口；获准在本地监听环境重跑后 2 个套件全部通过。当前服务器全局 JSON parser 仍约为 100 KB，极端 60,000 个多字节字符可能在进入本路由前收到 413；该全局请求体额度与真实 556 KB 书籍导入一并纳入 F5，不在 F3 中贸然扩大所有 API 的攻击面。传输中断后的服务端级幂等/状态查询仍需底层投递能力支持；F3 已先采用“结果未知且不鼓励重试”的安全语义，F4 将继续收敛底层超时和投递确认。

### 13.11 F4 mention、连接租约与投递可靠性实施记录

已完成：

- 通用 `sendText` 不再读取全局 `usernameToJidMap` 把任意文本 `@姓名` 升级为真实 mention。只有目标为 `@g.us`、且姓名在该目标群 `participants` 的 `name / notify / pushName / pushname / displayName` 中唯一对应一个实际成员时，才把该 participant 的原始 ID 放入 `mentionedJids`。
- 群外用户、缓存中没有的用户、同名歧义、非群聊目标和普通文本均保留原文且不进入 mention 数组；重复 mention 去重；中英文标点、相邻文本、包含空格的显示名均有回归。participant 实际为 `@lid` 就保留 LID，实际为传统 JID 就保留该 JID。
- 新增 `ensureConnectedWithLease()`，每次返回冻结的 `{ service, leaseId, release() }` 独占 handle。`sendText`、四个 messaging 入口、Baileys adapter 的 send/fetch/group-members、manual connect 和 startup connect 均精确释放自己的 handle；旧 `ensureConnected()` 保持兼容，旧 reason 释放也改为一次只释放一个 lease，不再清空同 reason 并发调用。
- Baileys adapter 的长期 connect handle 支持并发复用、disconnect 配对释放，并会在外部 logout 后识别陈旧连接并重新申请；短操作即使失败也在 finally 释放。warmup 成功 lease 按 TTL 有意保留，失败不再二次按 reason 误伤其他 warmup。
- 管理端重复 `/connect` 通过路由内串行队列原子续换一条 manual handle：新 lease 成功后才释放旧 lease，续租失败保留旧连接；`/logout` 只释放该路由自身 lease 后再全局断开。startup 建连完成即释放临时 lease。
- `disconnect()` 逐个释放 active lease，连同 TTL timer 一起清理，不再只 `Map.clear()` 留下后台 timer。
- 底层发送只在存在非空 `result.key.id` 时确认成功；缺 key/id 返回 `DELIVERY_NOT_CONFIRMED`。LID/JID 目标只做同域规范化，不再依据可能过期的映射跨域替换；mentions 数组原样进入 Baileys options。
- 本地超时、底层超时或异步连接拒绝均返回 `DELIVERY_STATUS_UNKNOWN`，并绝不自动重试；只有 `sock.sendMessage` 同步抛错、或错误显式证明 `not_sent / safeToRetry` 时才允许在剩余截止时间内重连重试。Promise race 的 loser 被显式消费，定时器在所有路径清理。
- 发送队列参数在入队前校验；坏 `MAX_SEND_QUEUE_SIZE` 安全回退 500。`timeoutMs` 现在是包含排队、直发、重连和退避的端到端 deadline；尚未开始的过期任务会被物理移出队列并返回 `SEND_QUEUE_DEADLINE_EXCEEDED + not_sent + retryable:true`，以后绝不会晚发送。队列用单次 settle 和 try/finally 防止竞态、未处理 rejection 或 processing flag 永久卡死。
- Instant API 完整保留 unknown、unconfirmed、queue-full/deadline 的逐目标语义；unknown 聚合提供 `unknownCount` 和顶层 `retryable:false`，混合确认失败与 unknown 不再降级成普通失败。前端分别展示确认失败/未知数量，排除已确认成功目标；同一正文与目标若上次含 unknown，下一次发送必须通过明确二次确认，避免一键重复投递。
- 统计生产主链保持不变：`mentionJid` 继续进入最终 `mentions / mentionedJids`；LID/JID 保真；`mentionJid:null` 的 text-only 用户不进入真实 mention。未把生产发送切到 DTO 已失配的 `StatisticsOrchestrator` 备用链。

专项验证：

| 检查 | 结果 |
| --- | --- |
| Connection/lease、adapter、messaging、sendText mention、底层 direct/queue、统计 domain/发送 | PASS，13 suites / 87 tests / 3 snapshots |
| Instant、manual connect/logout、鉴权、WhatsApp overview、statistics-to-channel API | PASS，5 suites / 72 tests |
| 前端 unknown/confirmed-failure 归一化、失败目标、二次确认与两个 workflow | PASS，4 files / 46 tests |
| 前端完整回归 | PASS，21 files / 116 tests |
| 生产构建 | PASS，Vite 199 modules |
| Import smoke | PASS，包含 API、backend 与 `server.js` |
| ESLint | PASS，0 error；后端 31 warning、前端 1 warning，继续纳入 F7 |
| `git diff --check` | PASS |

验证环境说明：包含 Supertest 的 5 个 API 套件在获准的本地监听环境运行；无监听需求的 13 个核心套件在受限环境直接通过。HTTP 层对 unknown 使用显式 `deliveryUnknown:true / retryable:false` 和前端二次确认；跨进程的服务端幂等键与投递状态查询仍需要持久化 operation ID，属于后续架构能力，而不是本轮可以用自动重试模拟的“成功保证”。

### 13.12 F5 属灵书籍主数据与发送权威源实施记录

已完成：

- 明确 `<book>-calendar.json` 为书籍主数据，`saint-calendar.json` 仅为当前 `DEVOTIONAL_BOOK` 的发送派生投影。首次 runtime 增量导入以 static 全量为基线；`overwrite=false` 时主书与投影共同保留旧值，`overwrite=true` 时共同更新，不再把全年内容截断成本批数据。
- 非启用书导入只读写自己的主书文件和配置，完全不读取或改写 authority；返回稳定的 `authoritySynced:false / authorityTotal:null`。只有启用书返回 `authoritySynced:true`，且 `authorityTotal===total`。旧 `saveSaintCalendar` 入口也改为通过启用书主数据与派生投影的同一事务，不再形成第二事实源；空数组明确拒绝。
- 所有 devotional mutation 进入同一进程内队列；多文件写入前抓取快照，后续写失败时逆序尽力回滚。既有书籍的增量导入禁止隐式更换数据文件，返回 `migration_required` 冲突，避免从新空文件静默截断旧内容。
- authority meta 记录并校验 `bookVersion / bookTotal / bookConfigFingerprint / bookDigest / authorityDigest`。书籍版本、总量、配置、主书 SHA-256 或投影 SHA-256 任一不一致都会从当前主书全量重建；同 key、同 file、同 version/total 但正文被手改也不再永久发送陈旧内容。active 配置缺失或非法环境变量失败关闭，不会清洗后误启用另一书。
- 保留合法 `M-D` 年度循环 ID；单日覆盖、真实全年重导、跨年份 exact runtime overlay 都会继承 recurring 身份，跨年查询仍命中且完整投影维持 365 条。same date、same recurring、recurring/exact 同月日冲突使用 Map/Set 近线性归并，最后有效项胜出并准确计入 duplicates；既有源中的重复、ID/日期冲突、错误 total_count、坏 JSON/shape 均失败关闭，不再静默修复后覆盖证据。
- `bookKey` 统一为 1–64 个安全字符；文件名统一为 1–128 个小写、无点的 `*-calendar.json`，并拒绝路径、保留名和跨书归属冲突，确保与 backup-protection 的关键内容识别一致。`defaultYear` 只接受数字整数 1900–2999；显式 `overwrite` 必须为 boolean。repository、API、浏览器 helper 和导入组件使用同一边界。
- `listDevotionalBooks()` 返回含 `key` 的稳定排序数组；补回并导出 `getDevotionalCalendarByBook()`。列表的 null/undefined、缺 file、重复 key/file、保留/大小写/带点文件均以结构化 500 失败关闭；repository 的 5xx 路径和内部消息不会回传客户端。
- 三个管理员导入入口共用 handler。服务器只为这三条 POST 在 readiness 之后安装“先管理员认证、再 2 MB JSON parser”；普通 API 继续使用约 100 KB 默认限制。预认证结果安全复用，避免 API Token 验证和 last-used 原子更新重复执行；未认证超大请求在解析前返回 401，已认证超限返回结构化 413。
- 导入成功 DTO 严格校验 canonical bookKey/file、safe integer 计数、`parsed`、`added/updated/total` 和 authority 联合契约；坏 DTO 即使 HTTP 200 也失败关闭。路由与 repository 的 rejected/duplicates 分层统计后准确合并，不再静默显示 0。
- `DevotionalBookImportPanel` 兼容数组与旧 Map 响应，但对坏 shape、重复 key/file 和不安全文件失败关闭；增加 2 MB 文件/约 1.9 MB 文本预检、JSON 语法检查、loading/重复提交保护、FileReader/列表/详情/预览请求序号和草稿快照保护。非启用书明确显示“未改动发送权威源”，200 错书或矛盾 DTO 不再显示伪成功。

专项验证：

| 检查 | 结果 |
| --- | --- |
| Repository、完整既有 local-db、真实 local-db wiring | PASS，3 suites / 59 tests |
| 内容导入 API、server parser/readiness wiring、既有 checkin routes | PASS，3 suites / 84 tests |
| 真实 `static-data/kuangye-calendar.json` 请求 | PASS，556,071 bytes；管理员入口 200；普通入口 413；未认证超 2 MB 为 401；已认证超限为结构化 413 |
| 前端完整回归 | PASS，22 files / 127 tests |
| 生产构建 | PASS，Vite 199 modules |
| Import smoke / `git diff --check` | PASS |
| ESLint | PASS，0 error；后端 25 warning、前端 1 warning，继续纳入 F7 |
| 真实 `data/runtime.db` SHA-256 | 保持 `51c13d983af4c22086598fbf305c70abdb725736d0b22f0ee3a5a185a5dd9deb` |
| 真实 `data/scheduled-messages.json` SHA-256 | 保持 `5fa6d3d9f09f9d3d71a19a09407574783ef7d6d04844b48940a37d24f3f7b97b` |
| `data/` / `static-data/` 工作树污染 | 无 |

验证环境说明：Supertest 套件在获准的本地监听环境运行。当前事务队列和回滚面向单进程；若多个进程/副本共享同一 `DATA_DIR`，或进程在多次 rename 之间被硬终止，仍需要跨进程文件锁和 journal/manifest 才能提供崩溃级原子提交。SHA-256 freshness 能在后续读取时发现并修复主书/投影内容失配，但不能替代跨文件事务日志。当前只有 `kuangye` 具备完整 static 主书内容；其他已配置书籍必须先成功导入内容再启用，缺内容时现会安全失败而不是沿用旧 authority。最终冻结授权哈希仍待 F6/F7 全部补丁稳定后在 F8 统一计算。

### 13.13 F6 每日内容、reading-status 与恢复边界实施记录

已完成：

- `DailyBiblePlan` 统一使用 `Asia/Shanghai` 业务日。只有请求成功且响应 `date/id` 能证明属于请求日、`chapters` 为非空字符串数组时才推进 `loadedDate`；换日请求期间不展示旧计划，失败后每分钟持续重试。请求序号阻止乱序覆盖，卸载会使在途响应失效。响应提交前还会再次核对当前上海业务日：旧日请求恰好跨过午夜返回时立即丢弃旧内容并请求新日，不再等待下一次分钟轮询。展示年份、月日和星期全部来自已确认请求快照。
- `DevotionalBookImportPanel` 的默认导入年份和预览日期同样改为上海业务日，覆盖上海跨年而浏览器本地日期仍在上一年的边界。
- 每日内容日期工具增加严格真实 `YYYY-MM-DD` 校验、安全日期加减和可注入 `now`。`warmupDailyContent` 的成功、缺失和仓储异常与 Bark/日志旁路彻底隔离；通知或 logger 自身失败不能覆盖 readiness 或原始错误。
- 新增 `DailyContentNotReadyError` 与 required warmup handler。00:01 预热和 03:50 preflight 在读经/圣徒内容缺失时会向 scheduler registry 抛错，不能再记为成功；startup warmup 明确保留 best-effort，并记录缺失内容以等待后续重试。
- `/daily-plan` 默认使用上海日期，并严格校验 date/type/bookKey；组合查询两项都缺失返回 404。`/admin/week-plan` 使用 UTC 日历运算跨年生成七天；legacy `/admin/content` 同样拒绝假日期和非法显式 bookKey，未命中不再返回 200 空对象。
- `/send-daily-plan` 在读取内容前校验并去重有效群组；无有效群或当天读经/圣徒任一缺失均返回结构化 503 且不连接发送。`{YEAR}` 使用已确认上海业务日渲染，不受服务器 UTC 日期影响。发送服务抛错时不返回伪成功。
- reading-status repository 与事实写链共享 userId/date 契约：兼容纯数字、`ct_user_*`、`u1/u-1/reader-*` 等既有安全 ASCII ID，拒绝空值、控制字符、空白、点号、路径分隔符、绝对/越界和超长标识；事实 `businessDate` 只接受 1900–2999 的真实 `YYYY-MM-DD`。repository 继续兼容既有严格 ISO timestamp 调用，但只将其显式日期前缀作为文件键。
- reading-status 文件路径使用 `resolve + relative` containment；写入只接受可序列化普通 JSON 对象；读取用 `lstat + O_NOFOLLOW + inode`，只有 ENOENT 返回 null，symlink、非普通文件、损坏 JSON/shape 和 I/O 错误显式上抛。清理只删除保留窗口前的严格普通文件，不跟随链接、不删除未来日期，并返回完整统计。
- `/user-reading-status` 将 repository 输入错误稳定映射为结构化 400，将损坏源、symlink 和 I/O 故障净化为 500，内部路径/消息不回传。POST 在用户查询和事件写入前先执行 repository 预检，非法目标或坏源不会产生副作用。
- 单条与 batch 管理命令在调用 execute 前完整规范化全部 userId/businessDate；batch 后续坏项不会让前面的合法命令先提交。write service 在读取配置、用户或进入 `applyReadingStateMutation/modifyUser/append` 前再次防御性校验，非法输入的事实写入计数为零。
- 状态变更事件在同一 SQLite 事务内保存 `readingStatusProjectionVersion=1` 和完整逐日投影。事实提交后的 reading-status I/O 故障现在返回 `success:true + derivedSync.pending_reconciliation`，明确表示事实已生效、派生视图待对账，避免整体 500 诱导重复命令；直接 repository 写失败仍正常上抛。
- 启动对账把 `projectionVersion=1` 但 `readingStatuses` 非数组视为损坏，不再混同 legacy。相同 timestamp 使用 SQLite `rowid` 提交顺序决胜，不再比较随机事件 ID；读取既有派生文件同样使用 `lstat + O_NOFOLLOW + inode`，即使链接内容恰好匹配也会阻断 readiness。默认只重建最近两个业务日，旧投影仍会被解析校验，但不再“写入后立即清理”。
- 备份/prewrite/恢复统一增加普通文件 descriptor 边界：源文件 `lstat + O_NOFOLLOW + inode`，`runtime.db` 通过已验证 fd 路径交给 SQLite；备份目录在 fd 打开前后均做真实路径 containment。恢复源 symlink/非普通文件整体失败；目标使用同目录 O_EXCL 临时普通文件、`fsync` 和原子 rename，目标若为 symlink 只替换链接本身，不覆写外部目标；失败会清理临时文件。

专项验证：

| 检查 | 结果 |
| --- | --- |
| Repository、对账、write service、warmup、server wiring、backup 与 data-store | PASS，9 suites / 132 tests |
| 完整 local-db、真实 wiring、SQLite 事务、checkin recompute、daily reset | PASS，5 suites / 47 tests |
| Content/checkin API 与 reading-state API | PASS，2 suites / 68 tests |
| DailyBiblePlan + DevotionalBookImportPanel | PASS，2 files / 26 tests |
| 前端完整回归 | PASS，23 files / 143 tests |
| 生产前端构建 | PASS，Vite 199 modules；当前验证机 Node 22 对生产声明的 Node >=24 给出 engine warning，生产 Docker/CI 均使用 Node 24 |
| ESLint | PASS，0 error；后端 25 warning、前端 1 warning，继续纳入 F7 |
| Import smoke / Node syntax / runtime SQLite / `git diff --check` | PASS |
| `scan:pollution:changed -- HEAD` | PASS；全工作区扫描只报告既有 live `data/` 与 `logs/` 路径，不是本轮新增污染 |
| 真实 runtime 事件只读对账 | PASS，190 events；均为无显式投影的 legacy 事件；0 写入、临时目录无残留 |
| 真实 `data/runtime.db` SHA-256 | 保持 `51c13d983af4c22086598fbf305c70abdb725736d0b22f0ee3a5a185a5dd9deb` |
| 真实 `data/scheduled-messages.json` SHA-256 | 保持 `5fa6d3d9f09f9d3d71a19a09407574783ef7d6d04844b48940a37d24f3f7b97b` |
| `data/` / `static-data/` 工作树污染 | 无 |

真实 symlink 回归均使用隔离临时目录：prewrite/定时备份不会读取或复制 DATA_DIR 外内容；restore 源链接会失败关闭；restore 目标链接会被普通文件原子替换且外部目标保持原字节；rename 失败无临时文件残留。Supertest 两组 API 套件在获准的本地监听环境运行。

F6 残余架构风险：`/send-daily-plan` 当前已失败关闭，但若多群/双消息串行发送中途失败，前面目标可能已成功而 HTTP 只能返回整体失败；要实现精确 partial 重试仍需逐群逐包 delivery DTO、operation id 和服务端幂等。reading-status pending 目前依靠启动对账恢复，尚无常驻 outbox worker；备份恢复保证单文件原子替换，但多个文件的整批 restore 仍不是事务。SQLite `rowid` 比随机 ID 更符合当前提交顺序，但若未来必须跨 VACUUM/导出永久保留同毫秒严格顺序，应增加显式单调 commit sequence 列。最终冻结授权哈希仍待 F7 补丁稳定后在 F8 统一计算。

### 13.14 F7 代码质量、契约边界与冻结终审实施记录

已完成：

- 模板库与调度模板拆成明确的两套权威占位符集合：`{BOOK}` 只允许模板库结合完整七天 `weeklySchedule` 在浏览器本地渲染，scheduler 与即时 API 继续拒绝未渲染 `{BOOK}`；`{READING}/{SAINT}` 只属于调度每日内容契约。前后端镜像集合、路由持久化和直接测试共同防止再次漂移。
- 模板 load/save/delete 改为可等待、失败关闭的结构化结果；服务器响应为权威，401/403 才显式降级为 local-only，其他错误不改列表/缓存。草稿快照避免旧响应关闭新草稿；保存、A/B 删除及 save/delete 共用 mutation 互斥，整表 PUT 不再用并发旧快照复活已删模板。
- 本地模板日期、年份、星期和 weeklySchedule 统一使用 `Asia/Shanghai` 业务日；调度新建表单的 `startDate` 同样使用上海日期，覆盖 UTC 仍为旧日/旧年的跨午夜边界。
- 调度变量对存在的 `startDate/startChapter/sentCount/meetingDay` 执行严格契约：真实 ISO 日期、正安全整数、非负安全整数及中文星期一至日；配置 API 对坏值返回 422 且不落盘、不 reload，运行时防御校验确保不会发送“第 NaN 章”。
- scheduler 不再对整份 JSON 字符串执行 `${ENV}` 替换；只解析 recipients 与 broadcastGroups 中占满整个字段的环境变量。模板库和消息模板中的 `${YEAR}` 保持业务占位符，并修复先替换 `{YEAR}` 导致 `$2026` 的子串顺序错误；环境值含引号/换行不会破坏 JSON，非法目标按校验失败关闭。
- scheduler 的直接 in-flight busy DTO 统一为“本次未执行”的 `0/0/0`，能通过两条触发 API 的严格归一化并返回 409，不再被误净化为 `INVALID_SCHEDULER_RESULT/500`。
- 普通与即时发送的未知投递指纹改为共享、有界 FIFO 集合，保留最近 100 条；A 未知、B 未知后再发 A 仍需确认。矛盾/残缺 DTO 默认视为可能已投递并启用二次确认，只有每个失败目标都明确 `not_sent + retryable` 才允许安全直接重试。
- 定时任务 save 增加同步防双击，任务 trigger/toggle/edit/delete 按 ID 互斥；同一任务在执行期间不能被改写或删除，不同任务仍可并行。所有失败和确认取消都在 finally 解锁；UI 使用单一 composable 状态禁用按钮并展示“保存中/触发中”。
- Bible reading plan repository 对输入数组、条目、真实日期、identity、批内重复、现存 source shape/meta/version/重复和 JSON 损坏全部严格校验；existing-wins、recurring/exact 独立、并发同键只新增一次。四类客户端输入错误映射为结构化 400，源损坏仍净化为 500。
- `DailyBiblePlan` 继续优先使用严格 chapters；对仓储合法、真实数据中已存在的 content-only 条目安全降级展示最终 `content`，不再把合法日期判成永久失败。无 identity、无 chapters 且无 content 的响应仍失败关闭。
- 属灵书籍导入只在上传名本身满足安全 `*-calendar.json` 时自动填充存储文件；`.txt/.md/普通 .json` 仅作为来源内容，交由 bookKey 默认文件规则处理，不再产生必然失败的文件名。
- 统计成员索引由 local-part 单值改为候选集合：exact LID/JID 仍优先且原样；非 exact phone/local 只有唯一实际群成员时才升级 mention，歧义降级 textOnly。`mentionJid -> mentionedJids -> mentions` 主链和 LID/JID 保真均保留。
- 统计预览和真实发送进一步共用同一群归属 context：显式 `primaryGroupId` 最高优先；无显式归属的 exact 成员按 `monitoredGroups` 配置顺序唯一归属，跨群 local/phone 别名歧义不猜测。真实 `generateAndSendStatistic()` 会同时读取监控群顺序和全群成员快照，重叠用户不会在第二群重复提醒；群内歧义仍只生成 textOnly。
- 调度逐目标发送保留 `DELIVERY_STATUS_UNKNOWN / DELIVERY_NOT_CONFIRMED`、`deliveryStatus`、`deliveryUnknown` 和 `retryable:false`；部分未知经两条 API 返回 207，全部未确认返回 502。前端对服务端 unknown 及触发请求无响应均显示“执行/投递结果未知”，同一任务下一次触发必须经过重复消息风险确认。
- 删除无生产调用且 DTO 已失配的 `StatisticsOrchestrator` 及 server wiring；移除不存在的 `ScheduledMessagesPanel.vue` 和已删除 orchestrator 的冻结守卫陈旧条目。真实统计发送仍走 `EnhancedWhatsAppService.generateAndSendStatistic()`。
- `MessageSenderPanel` 删除未使用 script 符号、内联样式、重复/孤儿 CSS；三个发送 composable 删除无意义 baseURL 参数。随后删除已不参与发送、却仍宣称可提升发送可靠性的本地手机号管理 modal、localStorage 链和专属 CSS；联系人选择继续提交真实 JID/LID，显示只取 WhatsApp 返回的 waid/JID。
- 后端 ESLint 剩余 6 条 warning 来自未命中语料仓储的废弃注入参数；参数与 local-db 陈旧传参已删除，公共方法行为不变。其余无用 import、变量、catch 参数和 eslint-disable 同步清理，后端与前端 lint 均达到 0 error / 0 warning。
- 删除确认未使用的根依赖 `axios/dayjs/multer`、前端依赖 `libphonenumber-js`，离线重算并冻结校验两个锁文件；删除 tracked `.env.example.bak` 与含陈旧部署值/真实格式群组 JID 的 `docker-compose-optimized.yml.bak`。`.ccg` 本地任务文件加入 Git/Docker ignore，不进入提交或镜像。

专项验证：

| 检查 | 结果 |
| --- | --- |
| 调度 definition/scheduler/registry、统计真实发送相邻链与 unknown 边界 | PASS，5 suites / 93 tests / 3 snapshots；Supertest 路由 63/63 |
| Bible repository 与 local-db wiring | PASS，repository 56/56；local-db/wiring 24/24 |
| Bible 导入 HTTP 400/500、模板 scope、WhatsApp overview | PASS，合并 3 suites / 115 tests |
| Statistics 归属、预览、真实发送与最终 WhatsApp mention 数组 | PASS，3 suites / 31 tests / 3 snapshots；其中 API 17/17 |
| 未命中语料/local-db 与 lint 参数清理 | PASS，3 suites / 31 tests |
| 模板、发送结果、普通/即时 workflow、调度 UI、三个冻结组件 | PASS，全部前端 25 files / 197 tests |
| ESLint | PASS，后端 0 error / 0 warning；前端 0 error / 0 warning |
| 生产前端构建 | PASS，Vite 200 modules；验证机 Node 22 仅产生项目 Node >=24 engine warning |
| 依赖锁文件 | PASS，npm dry-run 离线一致；pnpm frozen lock 离线一致；根 audit 0 vulnerabilities |
| 真实调度配置只读加载 | PASS，以 3 个隔离假 JID 解析 3 messages / 1 broadcast group / 2 local templates |
| `git diff --check` / Node syntax | PASS |
| 真实 `data/runtime.db` SHA-256 | 保持 `51c13d983af4c22086598fbf305c70abdb725736d0b22f0ee3a5a185a5dd9deb` |
| 真实 `data/scheduled-messages.json` SHA-256 | 保持 `5fa6d3d9f09f9d3d71a19a09407574783ef7d6d04844b48940a37d24f3f7b97b` |

F7 保留的架构边界：未知投递防重复记录目前只在当前浏览器页内存中保留最近 100 条，刷新页面、跨设备和服务端重启后不能代替持久化 operation id；定时执行与即时发送仍需服务端幂等账本才能提供跨进程 exactly-once 语义。模板与调度配置 API 使用整表替换，当前前端互斥和后端原子队列覆盖单页/单进程并发，但多管理员并发编辑仍应通过版本号/ETag CAS 解决。调度执行历史尚未持久化，最近结果仍只保留当前页面。

### 13.15 F8 全量验证与冻结授权实施记录

已完成：

- 16 个发生变更的冻结文件按 `git diff --binary HEAD -- <path>` 的 SHA-256 逐文件绑定本轮用户授权，授权记录写入 `.codex/frozen-module-authorizations.json`；`npm run guard:frozen-modules` 通过。
- 修正连接租约回归测试的并行隔离边界：断开后验证计时器数量恢复到申请租约前基线，继续精确证明本轮两个 lease TTL 均被清理，同时不再把同一 Jest worker 的非租约计时器误报为泄漏。业务实现未因此修改。
- 完整 `npm run test:ci` 在允许本地临时监听的验证环境执行通过；沙箱内直接执行 Supertest 会因 `listen EPERM` 失败，不属于代码回归。

| 检查 | 结果 |
| --- | --- |
| `npm run test:ci` | PASS |
| 权限专项 | PASS，3 suites / 59 tests |
| 后端完整回归 | PASS，68 suites / 922 tests / 3 snapshots |
| 前端完整回归 | PASS，25 files / 201 tests |
| ESLint | PASS，后端与前端均 0 error / 0 warning |
| 生产前端构建 | PASS，Vite 200 modules；验证机 Node 22 仅产生项目 Node >=24 engine warning |
| runtime SQLite / dynamic import smoke | PASS |
| frozen guard / staged pollution / changed pollution / `git diff --check` | PASS |
| `npm audit --omit=dev` | PASS，0 vulnerabilities |
| 真实 `data/runtime.db` SHA-256 | 保持 `51c13d983af4c22086598fbf305c70abdb725736d0b22f0ee3a5a185a5dd9deb` |
| 真实 `data/scheduled-messages.json` SHA-256 | 保持 `5fa6d3d9f09f9d3d71a19a09407574783ef7d6d04844b48940a37d24f3f7b97b` |
| `data/` / `static-data/` 工作树污染 | 无 |

F8 结论：F1-F8 全部完成，当前冻结专项执行计划无未完成批次。此后转入的第 9 节阶段 B-D 现亦已完成，见 13.16 至 13.23。

### 13.16 B1 认证生命周期与退出 UI 实施记录

已完成：

- 采用第 5 节建议的“不实现 refresh，停止签发和存储 refresh token”分支。普通密码登录与受信设备登录均只返回 `accessToken`；登录成功响应增加 `Cache-Control: no-store` 与 `Pragma: no-cache`。
- 前端登录不再保存服务端或遗留代码提供的 refresh token，并主动清理 `appRefreshToken/adminRefreshToken`。README、部署环境示例和部署手册不再宣传未使用的 refresh token 配置。
- HTTP 客户端对 401 统一清理当前与遗留 access/refresh/role 存储，并发送会话过期事件；Pinia auth store 同步清空内存登录态，页面立即回到登录界面，不再保留“本地有角色但凭据已失效”的半登录状态。
- 主页和管理页均增加显式退出按钮，共享设备可立即清理本地凭据。退出为本地短期凭据销毁；服务端不提供无法实际撤销 stateless JWT 的伪 logout API。
- `signAccessToken()` 成为生产登录的单 access-token 签发入口；原 `signTokens()` 仅保留给现有内部测试辅助和兼容调用，不再用于登录响应。

专项与完整验证：

| 检查 | 结果 |
| --- | --- |
| auth-login 专项 | PASS，1 suite / 13 tests |
| 前端 auth store / HTTP 401 / Admin 退出专项 | PASS，3 files / 14 tests |
| `npm run test:ci` | PASS |
| 权限专项 | PASS，3 suites / 59 tests |
| 后端完整回归 | PASS，68 suites / 922 tests / 3 snapshots |
| 前端完整回归 | PASS，27 files / 208 tests |
| ESLint / smoke / runtime SQLite / pollution / frozen guard | PASS |
| 生产前端构建 | PASS，Vite 200 modules；验证机 Node 22 仅产生项目 Node >=24 engine warning |

B1 结论：短期 access token 的登录、恢复、过期失效和显式退出已形成闭环。若未来业务要求无感长会话，应另行设计 HttpOnly/Secure/SameSite refresh cookie、持久化 token family、rotation 重放检测和服务端撤销，而不是重新把 refresh token 放回 localStorage。

### 13.17 B2 HTTP 安全头、CORS 与反向代理策略实施记录

已完成：

- 新增共享 `backend/middleware/http-security.js`，主服务统一返回 CSP、`frame-ancestors 'none'`、`object-src 'none'`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、最小 Permissions Policy 和 cross-domain policy 禁用头。
- CSP 保留现有 Vue 页面所需的同源脚本、同源连接、data/blob 图片与内联样式兼容；不启用会破坏纯 HTTP 私有部署的强制升级指令。
- CORS 只读取 `CORS_ALLOWED_ORIGINS`：默认同源，跨域必须配置精确的 HTTP(S) Origin；拒绝 `*`、带路径 URL、非 HTTP(S) scheme 和重复值。主 Express 服务与独立 notification handler 复用同一解析策略，旧 `ALLOWED_ORIGINS/CORS_ORIGIN` 不再生效。
- 新增 `TRUST_PROXY_HOPS`，默认 `0`。只接受 0 至 10 的整数跳数，拒绝布尔 `true` 和宽泛信任配置；部署手册明确一层受信 Nginx/Caddy 使用 `1`，避免客户端伪造转发 IP 影响登录限流。
- `.env.example` 与部署手册同步新增 canonical CORS 和代理跳数配置说明。

专项与完整验证：

| 检查 | 结果 |
| --- | --- |
| HTTP security / server wiring / notification CORS 专项 | PASS，3 suites / 12 tests |
| `npm run test:ci` | PASS |
| 权限专项 | PASS，3 suites / 60 tests |
| 后端完整回归 | PASS，69 suites / 928 tests / 3 snapshots |
| 前端完整回归 | PASS，27 files / 208 tests |
| ESLint / smoke / runtime SQLite / pollution / frozen guard | PASS |
| 生产前端构建 | PASS，Vite 200 modules；验证机 Node 22 仅产生项目 Node >=24 engine warning |

B2 结论：浏览器安全头、跨域来源和代理 IP 信任均已有单一权威配置与失败关闭校验。HSTS 未由应用无条件设置，应由确认启用 HTTPS 的最外层反向代理统一配置，避免私有 HTTP 部署被错误锁定。

### 13.18 B3 非 root 容器与权限 smoke 实施记录

已完成：

- Docker 运行时镜像在所有构建与权限准备步骤后声明 `USER nextjs:nodejs`，固定 UID/GID `1001:1001`；正式业务容器同时显式设置 `user: "1001:1001"`、`cap_drop: ALL` 和 `no-new-privileges`。
- Compose 新增一次性 `permissions-init`：仅该容器以 root 运行并只保留 `CHOWN/DAC_OVERRIDE/FOWNER`，将 `data/whatsapp_auth/logs/static-data` 交给应用用户；成功退出后才允许 app 启动。
- `docker-entrypoint.sh` 设置 `umask 027`，不再递归 chmod/chown，只验证四个挂载目录可写；`whatsapp_auth` 收敛为目录 0700/文件 0600，其余持久化目录为 0750/0640，API Token 文件保持 0600。
- 新增 `npm run smoke:docker-nonroot`：实际构建镜像、执行 init、断言业务进程 UID/GID 1001、全部 capabilities 丢弃后的四目录写入和敏感目录权限。GitHub Actions 的 `build-and-push` 必须等待 `docker-smoke` 成功。
- 部署手册补充普通 Docker、rootless Docker/user namespace remap 的目录初始化和非 root 验证命令。

验证：shell 语法、Compose/Workflow YAML 解析和 Docker 契约测试 PASS，`1 suite / 4 tests`；完整项目 CI PASS。当前验证主机没有 Docker/Podman/Buildah，无法本地执行真实镜像 smoke；该执行证据由新增的发布前 `docker-smoke` job 强制产生，失败时镜像不得发布。

### 13.19 B4 message-history SQLite 单一读取实施记录

已完成：

- `/api/whatsapp/message-history` 删除对 `data/whatsapp-messages.json` 的直接读取及内存 `messageHistory` 回退，统一调用 local-db 的 SQLite 仓储方法。
- 新增专用历史查询：SQLite 内执行可选 `chat_id` 过滤、精确 `COUNT(*)`、`ORDER BY ts DESC, id DESC` 和 1 至 500 条 limit，不再为了返回最新 N 条把整个 JSON 文件载入内存。
- API 对非法 limit 返回结构化 400；SQLite 初始化/读取异常失败关闭为 500，不再用陈旧 JSON 或进程内缓存伪装成功。
- 在线 JSON 兼容写暂时保留用于回滚与迁移观察，但所有生产历史读取已以 runtime SQLite 为唯一事实源。

专项验证：message repository 与敏感历史 API `2 suites / 10 tests` PASS，覆盖 JSON 与 SQLite 内容冲突时只返回 SQLite、精确总数、倒序 limit、认证和响应契约。

### 13.20 B5 异地加密备份与自动恢复演练实施记录

已完成：

- 新增逐文件流式 AES-256-GCM 异地备份格式。目标目录只保存编号密文对象和加密 manifest，不暴露原始内容；每个对象使用独立随机 96-bit IV 和 128-bit authentication tag。
- `BACKUP_ENCRYPTION_KEY` 只接受精确 32 字节密钥（64 位十六进制或标准 Base64）；异地目录必须位于 DATA_DIR 之外，支持独立磁盘、NFS 和受控 rclone mount。
- 本地一致快照完成后，先在异地目标内生成隐藏临时 bundle，全部对象和 manifest 成功后原子 rename 发布；按 `BACKUP_OFFSITE_KEEP` 清理旧 bundle。
- 发布后立即在操作系统临时目录执行隔离恢复演练：解密 manifest 和全部对象，逐文件核对大小与 SHA-256，JSON 文件必须可解析，`runtime.db` 必须通过 SQLite `PRAGMA quick_check`。临时恢复目录无论成功失败都会删除，不接触生产 DATA_DIR。
- 密文、IV、tag 或 manifest 被篡改时 GCM 鉴权失败关闭；symlink/非普通文件、非法 manifest 文件名、重复文件和错误对象元数据均拒绝。
- `performBackup()` 在 `BACKUP_OFFSITE_ENABLED=true` 时把加密发布与恢复演练纳入同一成功条件；启动备份和每日调度不再静默接受 `success:false`。新增 `npm run backup:offsite-drill` 供部署后手动验收。
- `.env.example` 和部署手册补充异地挂载、密钥生成、保留数量、手动演练和密钥异地保管要求。

验证：offsite 加密/篡改/目录边界/密钥与 backup-manager 调度集成 `2 suites / 21 tests` PASS；完整 `npm run test:ci`、lint、构建、冻结守卫、SQLite/import smoke 和污染扫描 PASS。

B5 结论：阶段 B 的 B1-B5 已全部完成。异地目标和密钥属于生产部署外部状态，代码默认关闭；生产启用后必须执行 `backup:offsite-drill` 并监控每日备份失败日志。

### 13.21 C1-C3 覆盖率与 CI 门禁实施记录

已完成：

- 后端 `test:backend:coverage` 正式进入本地 `test:ci` 与 GitHub Actions，初始全局阈值按审计实测基线设置为 statements 59%、branches 45%、functions 68%、lines 60%，防止覆盖率回退而不伪装已达到 80%。
- 前端固定 `@vitest/coverage-v8` 版本并新增 `test:coverage`；核心覆盖范围包含 `auth-store`、`http-client`、消息发送入口、普通发送 workflow 和调度 workflow，阈值为 80/70/80/80。
- GitHub Actions 新增动态 import、迁移 dry-run、备份恢复、Baileys 补丁特征、生产依赖安全公告和真实 Docker 非 root/目录权限 smoke；镜像构建发布必须等待 `docker-smoke` 成功。
- 本地 `test:ci` 同步纳入 SQLite、import、迁移、恢复、Baileys、污染、零告警 lint、权限、前后端 coverage 与生产构建，避免 CI 与开发验收口径漂移。

最终验证：

| 检查 | 结果 |
| --- | --- |
| 后端覆盖率门禁 | PASS，71 suites / 931 tests / 3 snapshots；69.31% statements / 55.35% branches / 76.61% functions / 71.27% lines |
| 前端覆盖率门禁 | PASS，28 files / 216 tests；90.49% statements / 71.89% branches / 88.67% functions / 90.49% lines |
| 权限专项 | PASS，3 suites / 55 tests |
| CI smoke 与生产构建 | PASS，runtime SQLite、import、迁移双启动幂等、备份恢复、Baileys 特征和 Vite 202 modules |
| 生产依赖安全公告 / 变更污染扫描 | PASS，`npm audit --omit=dev` 为 0 vulnerabilities；`scan:pollution:changed -- HEAD` 无命中 |

### 13.22 D1-D5 架构拆分、清理与 directory 决策实施记录

已完成：

- `api/whatsapp-api.js` 收敛为 276 行装配壳，路由按 connection、group、message-history、auto-checkin config/review、diagnostics 和 statistics session 拆分到独立模块。
- `api/whatsapp-enhanced.js` 收敛为 562 行兼容/装配壳，连接、投递、历史缓存、身份映射、消息事件、自动打卡发布和统计发送拆为七个控制器模块；既有导出和调用入口保持兼容。
- 联系人表格导入导出与读经用户关联逻辑进入 `backend/services/contacts/`；前端主应用的手写 DOM 用户菜单改为可聚焦、可 Escape 关闭的 Vue dialog，管理页和报告大组件的样式/视图职责拆到 scoped CSS 与既有报告子组件。
- 删除无生产调用者且 DTO 错误的 `StatisticsOrchestrator`、仅测试引用的旧状态诊断 reconciliation 模块、动态修改已初始化库 `DEBUG` 的 DebugScheduler 及其两个无前端入口的调试 API/陈旧文档。
- 删除根项目未使用的 axios/dayjs/multer、前端未使用的 libphonenumber-js、两个 tracked `.bak` 和无效 eslint disable；统一 ESLint 启动器增加 `--max-warnings=0`，后端与前端均为 0 error / 0 warning。
- directory 选择“取消独立产品能力”：删除 directory 登录角色/口令、`/api/directory` 路由、专属编辑快照命名和陈旧测试/文档宣传；联系人内部字段继续服务 WhatsApp 身份、导入导出与历史兼容，不再构成独立公开名册 API。

验证：

| 检查 | 结果 |
| --- | --- |
| 动态 import smoke | PASS，包含 `server.js` 与拆分后的双 WhatsApp 入口 |
| ESLint 零 warning 门禁 | PASS，后端与前端均 0 error / 0 warning |
| directory 残余产品面搜索 | PASS，仅保留 README 取消说明和“旧环境变量无效”回归测试；无角色、路由或守卫实现 |
| 死代码/陈旧文档搜索 | PASS，无 DebugScheduler、StatisticsOrchestrator、旧 state-reconciliation-service 引用 |
| 完整 `npm run test:ci` | PASS |

D 阶段结论：D1-D5 全部完成。大型兼容壳仍可在未来按业务变化继续细拆，但本报告列出的模块边界、死代码、依赖、零告警和 directory 决策均已有实现与回归证据，不再存在计划内未完成项。

### 13.23 最终收尾结论

阶段 A、B、C、D 与冻结专项 F1-F8 均已完成；第 9 节详细整改计划无未完成编号项。当前代码层发布门禁已闭合。生产发布仍必须提供外部环境证据：有效生产凭据、真实 Docker smoke、异地备份密钥与挂载、`backup:offsite-drill`、WhatsApp 真实账号连接和受控测试发送；这些属于部署执行，不是仓库内可替代的代码任务。
