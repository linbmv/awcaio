# 项目整改方案

- 项目：`awcaio`
- 日期：2026-05-14
- 对应报告：`.codex/review-report.md`
- 目标：先解除上线阻塞，再补齐一致性、CI 与可维护性

---

## 1. 整改原则

1. 安全优先：认证、授权、PII 隔离优先于功能增强。
2. Debug-First：不通过静默兜底掩盖运行时不一致；失败要明确暴露。
3. 小步可验证：每个整改批次都必须有测试和回滚方式。
4. 默认最小权限：后端返回前完成字段裁剪，前端不作为安全边界。
5. 真实数据不入库：生产/真实联系人、DB、备份、日志、Excel 不进入 git 或镜像上下文。
6. 尊重冻结域：每日读经计划、圣徒日历/属灵书籍、消息发送相关受保护路径需要单独授权。

---

## 2. P0：立即阻塞修复（建议当天完成）

### P0-1. 加固未认证高风险 API

范围：

- `api/instant-message.js`
- `api/notification.js`
- `api/whatsapp-api.js`
- `server.js` 路由挂载点

动作：

1. 对发送类接口统一加 `requireAdminAuth`：
   - `/api/instant-message/send-instant-message`
   - `/api/notification/**`
   - `/api/whatsapp/stats-report`
2. 对 WhatsApp QR、debug、连接控制接口加 `requireAdminAuth`。
3. 对消息读取、历史、增量接口至少加 `requireAssistantAuth`；若包含私聊内容，建议只允许 admin。
4. 清理裸露的 `Access-Control-Allow-Origin: *`，改为服务端 CORS 白名单。
5. 新增权限回归测试：未登录 401，低权限 403，正确角色 200。

验收：

```powershell
npm run test:backend
```

并新增针对上述接口的认证测试。

---

### P0-2. 阻断 PII / 运行时数据入库与入镜像

范围：

- `.gitignore`
- `.dockerignore`
- `data/contacts.json`
- 当前 untracked 的 data/log/backup/excel/runtime db 文件

动作：

1. 明确 `data/contacts.json` 是否包含真实联系人：
   - 若是真实数据：从本次变更中移除，不提交。
   - 若需要示例：只保留脱敏 sample。
2. 补全 `.gitignore`：
   - `data/contacts.json`
   - `data/runtime.db*`
   - `data/backups/`
   - `*.xlsx`
   - `logs/`
   - `*.log`, `*.log.*`
   - 临时诊断/导出目录
3. 补全 `.dockerignore`，至少覆盖上述运行时/隐私文件。
4. 发布前检查 Docker context：不得包含真实联系人、DB、备份、Excel、日志。
5. 如果真实数据已经进入远程历史，需单独制定历史清理与数据轮换计划。

验收：

```powershell
git status --short
git check-ignore -v data/contacts.json data/runtime.db data/runtime.db-wal
```

---

### P0-3. 明确目录角色最小权限

范围：

- `backend/routes/directory.js`
- `backend/middleware/auth.js`
- 前端目录页面只做展示适配

动作：

1. 定义角色矩阵：
   - `directory_public`：只能看公开字段。
   - `directory_full`：可看完整目录字段。
   - `assistant/admin`：按业务需要看完整字段并可编辑。
2. 后端按角色选择 projection：
   - public role -> `publicProfileProjection`
   - full/admin/assistant -> `fullProfileProjection`
3. `directoryVisibility` 参与可见性判断。
4. 补测试：public 不返回 email、homeAddress、birthDate、relationships 等敏感字段。

验收：

```powershell
npm run test:backend -- tests/backend/routes/directory*.test.js
```

如目前没有对应测试文件，应新增。

---

## 3. P1：数据一致性与运行时可靠性（1-2 天）

### P1-1. 统一 Node / SQLite 运行基线

选项：

- 方案 A：Docker 升级到支持 `node:sqlite` 的 Node 版本。
- 方案 B：改用稳定 SQLite 依赖包，并固定版本。
- 方案 C：暂时禁用 SQLite，明确 JSON 为事实来源。

建议：选择 A 或 B，并在启动阶段 fail fast。不要让生产环境在 SQLite 不可用时静默回退。

验收：

```powershell
node -e "import('node:sqlite').then(()=>console.log('sqlite ok'))"
docker build -t awcaio:sqlite-check .
```

如选择非 `node:sqlite` 实现，则用对应驱动 smoke test 替换。

---

### P1-2. 联系人写入原子化

范围：

- `backend/repositories/contacts-repository.js`
- `backend/repositories/contact-profiles-repository.js`
- `backend/services/contacts/contact-spreadsheet.js`

动作：

1. `writeContactsToRuntimeDb` 改为事务内全量替换。
2. 明确 profiles 是否镜像 JSON：
   - 若 SQLite 为事实来源，JSON 只导入/导出。
   - 若 JSON 为事实来源，SQLite 只作缓存并可重建。
3. Excel 导入改为 staging：先解析校验全部数据，再一次性提交。
4. 导入失败必须不改变原数据，返回结构化错误。

验收：

- 增加“中途插入失败后原 contacts 保留”的测试。
- 增加“profile 写入失败不产生半更新”的测试。

---

### P1-3. 分页与导入边界

动作：

1. page/pageSize 在 API 层或 repository 层 clamp：
   - page >= 1
   - 1 <= pageSize <= 100
2. ZIP/XLSX 解析加边界：
   - 最大 entry 数
   - 最大单 entry 解压大小
   - 最大总解压大小
   - 最大压缩比
3. 上传文件解析失败时，不写任何数据。

验收：

- 非法分页参数测试。
- zip bomb / 超大 sheet / 空 sheet 测试。

---

## 4. P2：CI 与发布防线（1 天）

### P2-1. 扩展 PR CI

建议 PR 必跑：

```powershell
npm run guard:frozen-modules
npm run lint
npm run test:backend
npm --prefix frontend run test
npm --prefix frontend run build
git diff --check -- .
```

动作：

1. 更新 `.github/workflows/docker.yml` 或新增 `ci.yml`。
2. 增加敏感文件扫描：匹配 `data/*.db*`、`data/contacts.json`、`*.xlsx`、`data/backups/**`。
3. 增加冻结域检查，覆盖 `data/saint-calendar.json` 等领域级数据。
4. Docker workflow 增加 build + container smoke test。

---

### P2-2. 权限回归测试清单

必须覆盖：

- 匿名访问 `/api/instant-message/send-instant-message` -> 401。
- 匿名访问 `/api/notification` -> 401。
- 匿名访问 `/api/whatsapp/qr` -> 401。
- 匿名访问 `/api/whatsapp/message-history` -> 401。
- `directory_public` 访问目录不返回敏感字段。
- `directory_full` 返回完整字段但不可执行 admin-only 操作。
- admin 可执行发送与连接调试。

---

## 5. P3：可维护性重构（2-5 天，分批进行）

### P3-1. 拆分超大后端文件

优先顺序：

1. `api/whatsapp-enhanced.js`
   - 连接生命周期
   - 消息同步
   - 群组成员
   - user mapping
   - 事件发布
2. `backend/repositories/contacts-repository.js`
   - schema/normalizer
   - JSON store
   - SQLite store
   - query/pagination
   - import/export helpers
3. `backend/repositories/contact-profiles-repository.js`
   - profile CRUD
   - relationships
   - photo storage
   - projection/normalization

约束：

- 每次只拆一条职责线。
- 拆分前后测试必须通过。
- 不在重构 PR 中混入行为变化，除非测试明确证明。

---

### P3-2. 拆分超大前端组件

优先顺序：

1. `frontend/src/views/DirectoryPage.vue`
   - 搜索/筛选
   - 详情面板
   - 编辑表单
   - 照片上传
   - 关系编辑
2. `frontend/src/components/ContactsManagementPanel.vue`
   - 导入导出
   - 联系人列表
   - 编辑弹窗
   - WhatsApp 同步
   - 分页/筛选

验收：

- 前端测试通过。
- 目录 public/full 展示与后端 projection 保持一致。

---

## 6. 建议 PR 拆分顺序

1. PR-1：认证加固与权限测试。
2. PR-2：PII/忽略规则/Docker context 清理。
3. PR-3：目录角色字段投影修正。
4. PR-4：Node/SQLite 运行基线与 Docker smoke test。
5. PR-5：联系人事务写入与导入 staging。
6. PR-6：CI 扩展与敏感文件扫描。
7. PR-7+：大文件拆分与文档更新。

每个 PR 的 Definition of Done：

- 对应风险点已修复。
- 新增或更新自动化测试。
- 本地验证命令通过。
- `.codex/testing.md` 记录验证摘要。
- 涉及关键决策时更新 `.codex/operations-log.md`。

---

## 7. 回滚与迁移建议

1. 认证加固回滚：仅在确认业务阻断时临时回滚，但必须保留审计记录。
2. 数据忽略规则回滚：不建议回滚；如误忽略源文件，精确添加例外规则。
3. SQLite 迁移：
   - 迁移前备份 JSON 与 DB。
   - 迁移脚本支持 dry-run。
   - 迁移后校验记录数、关键字段、关系数量。
4. 导入流程改造：先引入 staging 测试，再替换生产路径。

---

## 8. 最终验收标准

整改完成后，至少满足：

- 匿名用户无法发送消息、读取 QR、读取消息历史、触发通知。
- `directory_public` 无法读取敏感字段。
- 真实联系人/DB/备份/Excel/日志不会出现在 git status、Docker context 或 CI artifact。
- Docker 运行环境与本地 SQLite 运行基线一致。
- 联系人批量写入失败不会破坏原数据。
- 完整后端测试、前端测试、前端构建、lint、冻结模块 guard 均通过。
- 审查报告中的 Critical 项全部关闭，Major 项至少 P1/P2 关闭后再考虑发布。
