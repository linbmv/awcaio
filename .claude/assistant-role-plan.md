# 助理角色实施计划
日期：2025-11-26
执行：Codex

## 背景与目标
- 服务器最近移除了 `/api/users`、`/api/statistics`、`/api/statistics-to-channel` 的 `requireAdminAuth`，导致匿名用户可读写关键数据。
- 需求提出“Assistant”助理角色，允许在受限范围内协助运营（查看用户/统计、更新读经状态、群发统计），但禁止管理级操作。
- 计划需恢复被移除的安全控制，并以 RBAC 形式实现助理权限，覆盖后端 API、JWT 中间件、前端登录与界面、自动化测试。

## 策略总览
1. **安全回滚**：立即在 `server.js` 重新为四个 API 挂载 `requireAdminAuth`，恢复上线安全基线。
2. **RBAC 扩展**：
   - 在 `backend/middleware/auth.js` 中新增 `requireAssistantAuth`，内部验证 `req.admin.role` 是否为 `admin` 或 `assistant`。
   - `backend/auth/jwt.js` 暂无需大改，但 `signTokens` 调用需包含 `role` 字段。
   - 登录端点解析 `ASSISTANT_PASSWORDS`（逗号/换行分隔），支持多助理密码；JWT payload 结构：`{ role, method, issuedAt }`。
3. **权限 enforcement**：
   - `PUT /api/users/:id` 根据角色应用白名单（助手仅允许 `isRead`、`unreadDays`、`frozen`），非法字段直接 403。
   - `GET /api/users`、`GET /api/statistics`、`POST /api/statistics-to-channel` 改用 `requireAssistantAuth`。
   - `POST /api/users`、`DELETE /api/users/:id` 等管理操作保持 `requireAdminAuth`。
4. **前端更新**：
   - 登录成功后保存 `{ accessToken, refreshToken, role }`，并根据角色控制 UI：助手隐藏添加/删除用户按钮、统计发送按钮仍可用、读经状态按钮可用。
   - `LoginModal` 显示助理帐号说明，`apiService`/`userStore` 对 admin-only 调用做基于 role 的禁用或提示。
5. **测试与文档**：
   - 后端：新增 supertest 集成测试（助理 token 能访问白名单接口、不能修改姓名、可发送统计；管理员保持完整功能）。
   - 前端：为登录流程或关键组件增加单测/端到端冒烟，至少覆盖角色状态切换。
   - 记录测试日志于 `.codex/testing.md` 与 `verification.md`，并编写实施报告。

## 里程碑
| 阶段 | 产出 |
| --- | --- |
| M1 | `server.js` 回滚 + `ASSISTANT_PASSWORDS` 解析方案草拟 |
| M2 | 新增 `requireAssistantAuth`、JWT role payload、PUT 白名单实现 |
| M3 | 前端登录/状态/UI 完成并支持角色限制 |
| M4 | 后端 + 前端测试补齐、运行、记录结果 |
| M5 | `.claude/assistant-role-report.md` 与总结输出 |

## 风险与应对
- **多密码管理混乱**：对 `ASSISTANT_PASSWORDS` 进行 split + trim，过滤空值并在启动时日志提示。
- **白名单遗漏字段**：集中定义 `const ASSISTANT_ALLOWED_FIELDS = [...]`，新增测试覆盖任意其他字段应 403。
- **前端状态不同步**：将 role 保存在 Pinia store，并在请求拦截器中自动带 token；对不允许的操作在 UI 层直接禁用并提示。
- **测试成本**：优先编写 supertest 集成套件，重用现有 `tests/backend/api` 夹具；前端可采用 Vitest + Vue Test Utils 或现有工具。

## 资源需求
- `.env`/`.env.example` 添加 `ASSISTANT_PASSWORDS` 示例。
- 本地 WhatsApp mock/模拟环境用于 statistics 测试（若不可用则以 mock 替代）。
- Node/Vite 测试命令（`npm run test:backend`, `npm run test:frontend` 等）。
