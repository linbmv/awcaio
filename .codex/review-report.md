# 项目完整审查报告

- 项目：`awcaio`
- 审查日期：2026-05-14
- 审查对象：当前工作区、`.claude/review-diff.patch` 及仓库关键模块
- 审查方式：只读审查为主；本次仅落盘报告与整改方案，未修改业务代码
- 结论：退回 / 暂不建议合并或部署
- 综合评分：62 / 100

---

## 1. 执行摘要

当前项目已有较完整的后端测试基础，且本次验证中 `guard:frozen-modules`、
`lint`、`git diff --check`、`test:backend` 均能通过。但当前变更规模较大，
工作区存在大量未跟踪数据/构建/运行时文件，并发现多处高风险问题：

1. 多个可发送消息或读取 WhatsApp 敏感状态/消息历史的 API 未挂认证。
2. 联系人/目录相关数据包含明显 PII，当前 git 与 Docker 上下文隔离不足。
3. Docker 使用 Node 20，但运行时代码依赖 `node:sqlite`，存在生产运行不一致风险。
4. 联系人持久化在 JSON 与 SQLite 之间一致性不足，部分写入缺少事务保护。
5. 新增目录角色与公开/完整可见性语义不清，`directory_public` 可能读取完整资料。
6. CI 覆盖不足，无法阻止上述认证、隐私、冻结域和一致性问题回归。

因此，本轮建议先暂停合并，优先完成 P0/P1 整改后再进入功能验收。

---

## 2. 审查范围与证据来源

### 2.1 已审查对象

- `.claude/review-diff.patch`
- 路由入口与认证：`server.js`、`backend/middleware/auth.js`、
  `backend/routes/auth-login.js`
- 消息发送与 WhatsApp API：`api/instant-message.js`、
  `api/notification.js`、`api/whatsapp-api.js`、`api/whatsapp-enhanced.js`
- 联系人/目录：`backend/routes/contacts.js`、`backend/routes/directory.js`、
  `backend/repositories/contacts-repository.js`、
  `backend/repositories/contact-profiles-repository.js`、
  `backend/services/contacts/contact-spreadsheet.js`
- 运行时 DB 与部署：`backend/runtime-db.js`、`Dockerfile`、`.dockerignore`
- 前端目录页面与联系人管理：`frontend/src/views/DirectoryPage.vue`、
  `frontend/src/components/ContactsManagementPanel.vue`、`frontend/src/router/index.js`
- CI 与工程配置：`.github/workflows/docker.yml`、`package.json`、`.gitignore`
- 数据文件：`data/contacts.json`、`data/saint-calendar.json` 及当前未跟踪文件概况

### 2.2 已执行验证命令

| 命令 | 结果 | 备注 |
| --- | --- | --- |
| `git status --short` | 发现脏工作区 | 28 个 tracked 文件修改，约 951 个 untracked 项 |
| `npm run guard:frozen-modules` | PASS | 路径级冻结模块检查通过 |
| `npm run lint` | PASS | 0 error，约 36 warning |
| `git diff --check -- .` | PASS | 无空白错误；存在 LF→CRLF 警告 |
| `npm run test:backend` | PASS | 28 suites / 267 tests / 3 snapshots |
| `.claude/review-diff.patch` | `git apply --check` 失败 | 工作区已包含补丁变更；补丁缺少 untracked 新文件 |

说明：以上为本轮审查期间的验证结果。若之后工作区继续变化，应重新运行。

---

## 3. 工作区与补丁状态

### 3.1 补丁概况

`.claude/review-diff.patch` 约 463KB，约 14,729 行，影响 28 个 tracked
文件，统计约 `12,570 insertions / 649 deletions`。补丁无法直接应用，原因是
当前工作区已经包含相同/相近变更。

### 3.2 未跟踪文件风险

当前未跟踪项约 951 个，其中包含大量 `data/` 下的数据、`backend/` 新增源文件、
`frontend/` 新增组件、测试文件、日志/备份/Excel/诊断产物等。补丁文件只记录 tracked
文件，不能完整表达本次功能，因此单独审查 patch 不能覆盖真实变更面。

重点未跟踪源文件包括：

- `backend/routes/directory.js`
- `backend/routes/contact-profiles.js`
- `backend/repositories/contact-profiles-repository.js`
- `backend/services/contacts/contact-spreadsheet.js`
- `backend/utils/simple-xlsx.js`
- `backend/utils/simple-zip.js`
- `frontend/src/views/DirectoryPage.vue`
- `frontend/src/composables/use-contact-profiles.js`
- `frontend/src/components/contacts/*.vue`
- `tests/backend/repositories/contact-profiles-repository.test.js`

结论：合并前必须先明确哪些未跟踪文件属于功能变更，哪些属于运行时/隐私/临时产物，
并清理或加入忽略规则。

---

## 4. 关键发现

### C1. 未认证 API 可发送消息或读取敏感 WhatsApp 数据

- 严重级别：Critical
- 影响范围：消息发送、通知、二维码、消息历史、群消息、统计测试发送
- 状态：阻塞合并 / 阻塞部署

证据：

- `server.js:121-125` 挂载 `/api/whatsapp` 与 `/api/notification`，其中部分子路由无统一认证包装。
- `server.js:164-165` 挂载 `/api/instant-message`，未看到挂载级认证。
- `api/instant-message.js:8` 的 `POST /send-instant-message` 可发送消息，但路由内无认证中间件。
- `api/notification.js:147-180` handler 可触发 WhatsApp/Bark/Webhook 通知发送，且无认证。
- `api/notification.js:149-151` 返回 `Access-Control-Allow-Origin: *`。
- `api/whatsapp-api.js:205-215` `/qr` 返回原始二维码信息，无认证。
- `api/whatsapp-api.js:600-621` `/stats-report` 可触发统计消息发送，无认证。
- `api/whatsapp-api.js:654-803` 多个消息读取/增量/历史接口无认证。

影响：

- 未登录访问者可能触发对外消息发送，形成滥发、骚扰或运营事故。
- 未登录访问者可能读取 WhatsApp QR、消息历史、群组消息或连接状态。
- 若部署在公网，风险直接上升为账号接管、隐私泄露和滥用发送通道。

整改建议：

1. 所有“发送消息 / 触发通知 / 获取 QR / 读消息历史 / 调试状态”接口必须显式加认证。
2. 发送类接口默认 `requireAdminAuth`；只读运营接口至少 `requireAssistantAuth`。
3. `/qr`、`/qr/debug`、连接控制、发送测试统计必须仅管理员可访问。
4. 为每个敏感接口补充 401/403 回归测试，防止未来新增路由绕过认证。
5. CORS 从 `*` 改为白名单环境变量，例如 `ALLOWED_ORIGINS`。

---

### C2. PII 与运行时数据存在误提交/镜像打包风险

- 严重级别：Critical
- 影响范围：联系人、目录、Excel、备份、运行时 DB、日志
- 状态：阻塞合并 / 阻塞部署

证据：

- `data/contacts.json` 当前为 tracked modified，包含约 322 条联系人记录，属于 PII 高风险文件。
- `.gitignore:21-32` 只忽略了部分数据文件，未覆盖 `data/contacts.json`、
  `data/backups/`、`data/runtime.db-wal`、`data/runtime.db-shm`、`*.xlsx`、压缩日志等。
- `.dockerignore` 忽略了部分数据，但未覆盖全部运行时 DB、备份、Excel、日志。
- `Dockerfile:44` 使用 `COPY --chown=nextjs:nodejs . .`，若 dockerignore 不完整，会把敏感运行时文件复制进镜像上下文。

影响：

- 联系人姓名、电话、邮箱、生日、地址、牧养/小组关系等资料可能进入 git 历史或镜像。
- 运行时 DB/WAL/备份文件可能携带生产数据，镜像或 CI artifact 中难以及时清除。
- 即使后续删除，若已经进入远程历史，仍需额外执行历史清理和密钥/数据轮换。

整改建议：

1. 明确 `data/contacts.json` 是否为示例数据。若为真实数据，立即从变更中移除。
2. 更新 `.gitignore` 与 `.dockerignore`，覆盖运行时 DB、WAL/SHM、备份、Excel、日志、诊断文件。
3. 如确需示例数据，提供脱敏 fixture，例如 `data/examples/contacts.sample.json`。
4. 在 CI 增加 secret/PII 文件名扫描与 `git status` 清洁检查。
5. 发布镜像前强制检查镜像上下文不包含 `data/contacts.json`、`data/backups/`、`*.db*`。

---

### M1. Docker Node 20 与 `node:sqlite` 依赖不一致

- 严重级别：Major
- 影响范围：生产启动、联系人/目录持久化、迁移

证据：

- `Dockerfile:2`、`Dockerfile:15` 使用 `node:20-alpine`。
- `backend/runtime-db.js:91-98` 动态导入 `node:sqlite`。
- 代码注释表述依赖 Node 20+，但 `node:sqlite` 在不同 Node 版本/构建中可用性差异明显。

影响：

- 本地 Node 版本可能通过，Docker 生产容器可能启动失败或退化到文件存储。
- 如果退化路径未被显式验证，会形成“本地通过、线上失败”的部署风险。

整改建议：

1. 明确运行基线：升级 Docker 到支持 `node:sqlite` 的 Node 版本，或改用稳定 SQLite 包。
2. 启动阶段打印并验证 SQLite 驱动可用性；不可用时应失败并给出明确错误，而不是静默退化。
3. CI 增加 Docker build + 容器启动 smoke test。

---

### M2. 联系人写入 SQLite 缺少事务，存在数据丢失窗口

- 严重级别：Major
- 影响范围：联系人导入、同步、批量更新

证据：

- `backend/repositories/contacts-repository.js:139-175` 中 `writeContactsToRuntimeDb` 先
  `DELETE FROM contacts`，再逐条 insert，未看到事务包装。
- `backend/repositories/contacts-repository.js:283-290` 同步写 SQLite 与 JSON。

影响：

- 删除成功后若插入中途失败，会造成 SQLite 联系人表为空或部分写入。
- JSON 与 SQLite 可能出现不一致，后续读取来源切换时表现不可预测。

整改建议：

1. 使用 `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` 或 SQLite transaction wrapper。
2. 采用临时表 + rename 或事务内全量替换，确保原子性。
3. 增加“插入中途失败后原数据仍完整”的单元测试。

---

### M3. 目录角色与公开/完整可见性语义不清

- 严重级别：Major
- 影响范围：目录权限、联系人隐私、前端展示

证据：

- `backend/routes/directory.js:11-13` 区分 `admin`、`assistant`、`directory_full` 等编辑角色。
- `backend/routes/directory.js:151-155` 的 `isDirectoryVisible` 只判断 active/hidden，未体现 role 与 `directoryVisibility`。
- `backend/routes/directory.js:173-187` 有 `publicProfileProjection`。
- `backend/routes/directory.js:190-214` 有 `fullProfileProjection`，包含地址、邮箱、生日、受浸/决志、服事、小组、关系等。
- `backend/routes/directory.js:254-266` `/contacts` 列表统一映射到 `fullProfileProjection`。
- `backend/routes/directory.js:272-281` `/contacts/:id` 同样返回完整投影。
- `backend/repositories/contacts-repository.js:58` 默认 `directoryVisibility` 为 `full`。

影响：

- 若 `directory_public` 设计目标是只看公开字段，目前可能越权读取完整资料。
- `directoryVisibility` 字段的存在没有形成可靠权限边界，容易造成隐私预期偏差。

整改建议：

1. 明确角色契约：`directory_public` 能看到哪些字段，`directory_full` 能看到哪些字段。
2. 根据 `req.admin.role` 选择 `publicProfileProjection` 或 `fullProfileProjection`。
3. `directoryVisibility` 应参与可见性决策：例如 `hidden/public/full`。
4. 增加测试：公开角色不得看到 email/homeAddress/birthDate/relationships 等敏感字段。

---

### M4. 助理/目录密码缺少强度校验

- 严重级别：Major
- 影响范围：登录安全、长期可信设备 token

证据：

- `backend/routes/auth-login.js:11-17` 仅对 admin password 做强度检查。
- `backend/routes/auth-login.js:21-39` assistant/directory password 读取未见同等强度校验。
- `backend/routes/auth-login.js:84-97` 登录后会注册设备并返回 trusted token。

影响：

- 新增目录/助理入口如果配置弱密码，会直接暴露联系人目录或后台能力。
- 长期可信设备 token 增加弱密码被猜中后的持续访问风险。

整改建议：

1. 对所有可登录角色密码执行同一强度策略。
2. 启动阶段校验已配置密码；弱密码应 fail fast。
3. 对目录角色设置更短 token TTL 或强制服务端可撤销会话。

---

### M5. 联系人分页参数未做边界限制

- 严重级别：Major
- 影响范围：性能、数据枚举、接口稳定性

证据：

- `backend/repositories/contacts-repository.js:324-360` 中 page/pageSize 未严格 clamp。

影响：

- 负数 page 可能触发异常切片语义。
- 超大 pageSize 可能一次性返回全部联系人，造成性能与隐私枚举问题。

整改建议：

1. 在 API 边界将 page 限制为 `>=1`。
2. 将 pageSize 限制在合理上限，例如 `1..100`。
3. 对非法参数返回 400，或明确采用规范化默认值并记录测试。

---

### M6. Excel 导入与 ZIP 解析缺少足够安全边界

- 严重级别：Major
- 影响范围：联系人导入、数据一致性、资源消耗

证据：

- `backend/services/contacts/contact-spreadsheet.js:258-280` 导入时循环执行 profile upsert，
  最后再写 contacts，存在部分 profile 已写而 contacts 写失败的窗口。
- `backend/utils/simple-zip.js` 解压逻辑未见压缩后/解压后大小、entry 数量、压缩比限制。

影响：

- Excel 导入失败后可能产生半更新状态。
- 上传文件虽有入口大小限制，仍可能通过 zip bomb 造成内存/CPU 消耗。

整改建议：

1. 导入采用 staging：先完整解析与校验，再单事务写 contacts + profiles。
2. ZIP 解析限制 entry 数、总解压大小、单 entry 解压大小和压缩比。
3. 导入失败时返回结构化错误报告，不保留半成功数据。

---

### M7. CI 覆盖不足，无法阻止高风险回归

- 严重级别：Major
- 影响范围：合并质量、冻结模块、安全回归

证据：

- `.github/workflows/docker.yml` 当前主要执行单个后端测试文件和前端 build。
- 未看到 CI 强制执行完整 `npm run test:backend`、`npm run lint`、
  `npm run guard:frozen-modules`、目录权限测试、敏感文件扫描。

影响：

- 本地能发现的问题可能不会在 PR/镜像构建时阻断。
- 后续新增路由可能继续绕过认证。

整改建议：

1. PR CI 增加：`npm run guard:frozen-modules`、`npm run lint`、`npm run test:backend`。
2. 前端增加：`npm --prefix frontend run test`、`npm --prefix frontend run build`。
3. 增加敏感文件/大文件/运行时数据扫描。
4. Docker workflow 增加容器启动 smoke test。

---

### M8. 大文件过多，违反可维护性约束

- 严重级别：Major
- 影响范围：维护、测试、代码评审、未来改造

证据：

- `api/whatsapp-enhanced.js` 约 2276 行。
- `frontend/src/components/ContactsManagementPanel.vue` 约 1471 行。
- `frontend/src/views/DirectoryPage.vue` 约 908 行。
- `backend/repositories/contacts-repository.js` 约 696 行。
- `backend/repositories/contact-profiles-repository.js` 约 694 行。

影响：

- 单文件承担过多职责，回归风险高。
- 审查与测试难以聚焦，后续修改更容易产生跨功能副作用。

整改建议：

1. 按职责拆分：路由、服务、仓储、校验、投影、导入导出、UI 子组件。
2. 每次重构只做一条职责线，配套保留回归测试。
3. 将权限投影、分页校验、导入校验抽出纯函数并单测覆盖。

---

### M9. 冻结业务域存在被触碰风险

- 严重级别：Major
- 影响范围：圣徒日历 / 属灵书籍冻结域

证据：

- `data/saint-calendar.json` 当前处于 tracked modified。
- AGENTS 规则声明“圣徒日历 / 属灵书籍”为默认冻结模块。
- 路径级 guard 当前通过，但规则存在领域级冻结要求，不能仅依赖路径清单。

影响：

- 即使 CI 路径 guard 通过，也可能违反业务冻结范围。
- 数据变更若未说明来源与必要性，难以审计。

整改建议：

1. 明确本次是否确需变更 `data/saint-calendar.json`。
2. 若无必要，从变更中移除。
3. 将领域级冻结路径补充到 guard 规则，避免只靠 AGENTS 文档。

---

### L1. 文档与实际结构不一致

- 严重级别：Low

证据：

- `PROJECT_STRUCTURE.md` 仍描述旧数据文件和旧模块结构。
- README / 部署说明与当前 SQLite、目录、联系人资料新模块不完全一致。

整改建议：

- 在 P0/P1 修复后更新架构文档、数据目录说明、环境变量说明、角色权限表。

---

### L2. Lint warning 与日志噪音仍需清理

- 严重级别：Low

证据：

- `npm run lint` 通过但仍有约 36 个 warning。
- `npm run test:backend` 通过，但测试期间存在预期 console warning/error。

整改建议：

- 将 warning 分类为“可接受测试日志”与“应清理代码告警”。
- 对应测试用 mock logger 或断言日志输出，避免掩盖真实异常。

---

## 5. 安全与隐私专项结论

当前安全边界的最大问题不是单一实现 bug，而是“路由是否需要认证”的策略不集中：
部分新路由内部有认证，部分依赖挂载点，部分完全裸露。建议改为默认拒绝策略：

1. `/api/whatsapp/**` 默认要求管理员或助理认证；个别公开健康检查需显式列白。
2. `/api/instant-message/**` 默认管理员。
3. `/api/notification/**` 默认管理员；如需 webhook 场景，应使用独立签名 token，且不能与浏览器会话混用。
4. `/api/directory/**` 根据角色投影字段，后端返回即完成最小权限裁剪，前端只做展示。
5. 所有数据导出、历史消息、二维码、连接调试接口禁止匿名访问。

PII 处理应遵循：真实数据不入 git、不入 Docker build context、不入测试快照、不入普通日志。

---

## 6. 数据一致性专项结论

当前联系人数据跨 JSON 与 SQLite 两套存储，且 contact profiles 与 contacts 的写入路径不完全一致：

- contacts 写入倾向于 SQLite + JSON 双写，但 SQLite 替换无事务。
- profiles 在 runtime DB 可用时只写 SQLite，不镜像 JSON。
- 导入流程可能先写 profile，再写 contacts，失败后存在半更新。

建议尽快决定唯一事实来源：

- 方案 A：SQLite 为唯一事实来源，JSON 仅作为导入/导出/迁移格式。
- 方案 B：JSON 为事实来源，SQLite 为可重建缓存。

不建议长期保留“有时双写、有时单写、有时回退”的隐式模式。

---

## 7. 发布阻塞项清单

合并/部署前至少完成以下项：

- [ ] 所有消息发送、通知、二维码、消息读取、调试接口完成认证加固。
- [ ] 新增 401/403 权限测试覆盖高风险接口。
- [ ] 明确并修复 `directory_public` / `directory_full` 字段投影边界。
- [ ] 移除或脱敏 `data/contacts.json` 等 PII 变更。
- [ ] 补全 `.gitignore` / `.dockerignore`，防止 DB、备份、日志、Excel 入库/入镜像。
- [ ] 确定 Node/SQLite 运行基线，并让 Docker smoke test 覆盖启动。
- [ ] 联系人写入与导入流程具备事务或 staging，失败不产生半更新。
- [ ] CI 增加 guard、lint、完整后端测试、前端测试/构建。

---

## 8. 建议验收命令

完成整改后建议至少运行：

```powershell
npm run guard:frozen-modules
npm run lint
npm run test:backend
npm --prefix frontend run test
npm --prefix frontend run build
git diff --check -- .
```

如果 Docker 为发布路径，还需运行：

```powershell
docker build -t awcaio:review .
docker run --rm --env-file .env.test awcaio:review node -e "import('./backend/runtime-db.js').then(()=>console.log('runtime ok'))"
```

说明：Docker 命令涉及本地环境和可能的镜像构建耗时，应在专门验证阶段执行。

---

## 9. 最终审查结论

本次审查结论为：退回 / 需关键整改后复审。

理由：虽然现有测试总体通过，但当前变更存在可匿名发送消息、可匿名读取 WhatsApp
敏感信息、PII 文件入库/入镜像风险、运行时版本不一致和数据持久化非原子写入等问题。
这些问题均属于上线前必须解决的安全和可靠性阻塞项。

建议优先按 `.codex/remediation-plan.md` 的 P0/P1 阶段执行，完成后再进行第二轮代码审查。
