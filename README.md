# AWCAIO 泛亚中文读经管理系统

AWCAIO 是一个基于 Vue 3、Express 和 WhatsApp Baileys 的读经管理系统，
用于管理读经用户、每日读经状态、每日内容、自动打卡、定时消息和统计推送。

当前项目以 **Docker/私有服务器部署** 为主。历史文档中提到的 Vercel
Edge Config / Gist 存储属于早期方案，现阶段不作为推荐生产路径。

---

## 核心功能

- 读经用户管理：用户状态、冻结/解冻和 WhatsApp 身份绑定。
- 每日读经状态：按业务日维护已读/未读状态和连续未读天数。
- 每日内容：读经计划、圣徒日历/属灵书籍内容预热与展示。
- WhatsApp 集成：Baileys 登录、连接状态、消息发送、消息拉取。
- 自动打卡：识别群内读经完成报告，并写入读经状态。
- 定时消息：通过 `data/scheduled-messages.json` 配置每日/每周消息。
- 每日统计：生成统计报告并通过配置的消息链路发送。
- 权限控制：管理员与助理两类角色。

生产稳定性约束：

1. 每日读经计划 / 圣徒日历必须保持正常。
2. 定时消息必须保持正常。
3. 每日统计发送必须保持正常。

任何改动涉及上述链路时，必须先单独评估和确认。

---

## 技术栈

- 前端：Vue 3、Vite、Pinia、Axios
- 后端：Node.js、Express、node-cron、Baileys
- 数据：`data/` 下的 JSON 文件 + `data/runtime.db` SQLite 运行库
- 容器：Docker、Docker Compose
- 认证：JWT、设备 Token、长期 API Token
- 质量门禁：Jest、ESLint、冻结模块检查、敏感文件扫描、import smoke

> 建议本地和生产使用 Node.js 24。项目依赖 `node:sqlite`，启动和 CI
> 都会执行运行时 SQLite 可用性检查。

---

## 快速开始

### 1. 安装依赖

```bash
npm install
pnpm --dir frontend install
```

> 前端统一使用 pnpm（Docker/CI 同源），请勿在 frontend/ 内使用 npm install，
> 以免生成 package-lock.json 造成双锁文件漂移。

### 2. 准备环境变量

```bash
cp .env.example .env
```

至少需要修改：

- `APP_PASSWORD`
- `ADMIN_SECRET`
- `JWT_SECRET`
- `ASSISTANT_PASSWORDS`（如需要助理登录）
- `WHATSAPP_GROUP_1` / `WHATSAPP_GROUP_2` / `WHATSAPP_GROUP_3`

口令要求：管理员、管理员密钥和角色口令必须至少 12 位，并包含大小写、
数字和特殊字符。

生成 JWT 密钥示例：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 3. 构建和启动

```bash
npm run build
npm start
```

开发模式：

```bash
npm run dev
```

默认服务地址：

```text
http://localhost:3001
```

---

## Docker 部署

```bash
docker-compose up -d --build
docker-compose logs -f
```

Compose 会先运行一次 `permissions-init` 收敛持久化目录所有权，正式 `app` 容器固定以
`1001:1001` 非 root 用户运行并丢弃全部 Linux capabilities。详细目录权限和 rootless
Docker 处理见 `DEPLOY_GUIDE.md`。

默认挂载目录：

- `./data:/app/data`
- `./whatsapp_auth:/app/whatsapp_auth`
- `./logs:/app/logs`
- `./static-data:/app/static-data`

生产迁移或备份时至少保留：

- `.env`
- `data/`
- `whatsapp_auth/`

建议同时保留：

- `logs/`
- `static-data/`

---

## 运行时数据与提交规则

以下内容属于运行时数据或敏感数据，不应提交到 Git：

- `data/runtime.db*`
- `data/backups/`
- `data/contacts.json`
- `whatsapp_auth/`
- `logs/`
- 真实 Excel 联系人文件
- 诊断导出文件

提交前建议执行：

```bash
npm run guard:frozen-modules
npm run scan:pollution:staged
```

---

## 权限模型

登录入口：

```http
POST /api/auth/login
```

请求体：

```json
{ "password": "your-password" }
```

返回短期 `accessToken` 和 `role`，不签发 refresh token。Token 到期或服务端返回 401 后，前端会清理本地会话并要求重新登录。后续 API 使用：

```http
Authorization: Bearer <accessToken>
```

角色：

| 角色 | 说明 |
|---|---|
| `admin` | 完整管理权限，可管理配置、Token、设备、发送相关能力 |
| `assistant` | 助理权限，可处理日常管理和部分只读/维护接口 |

联系人/名册产品入口已停用。联系人表和资料仓储仅作为 WhatsApp 身份绑定与历史兼容层，
不再提供独立 directory 登录角色或 `/api/directory` 产品 API。

---

## 定时任务概览

代码内固定任务：

| 时间 | 任务 |
|---|---|
| 00:01 | 每日内容预热 |
| 02:00 | WhatsApp 认证备份 |
| 03:50 | 发送前内容兜底 |
| 03:59 | WhatsApp 发送前预热连接 |
| 04:05 | 每日读经状态重置 |

业务定时消息来自：

```text
data/scheduled-messages.json
```

该配置可用于每日读经计划、圣徒日历、每周通知等消息。建议使用
`${WHATSAPP_GROUP_1}` 等环境变量占位符，避免把真实群组 ID 写死到模板中。

---

## 常用验证命令

```bash
npm run check:runtime-sqlite
npm run smoke:imports
npm run lint
npm run test:backend
npm --prefix frontend run test
npm --prefix frontend run build
npm run test:ci
```

完整 CI 本地验证：

```bash
npm run test:ci
```

---

## 故障排查

### 启动时报环境变量错误

检查 `.env` 是否存在，并确认 `APP_PASSWORD`、`ADMIN_SECRET`、
`JWT_SECRET` 已设置。管理员口令和管理员密钥必须满足强度要求。

### WhatsApp 无法连接

1. 检查 `whatsapp_auth/` 是否可读写。
2. 查看服务日志中的二维码或连接错误。
3. 确认网络可访问 WhatsApp 服务。
4. 必要时重新扫码登录。

### 定时消息未发送

1. 检查 `data/scheduled-messages.json` 中任务是否 `enabled: true`。
2. 检查 `recipients` 或 `broadcastGroup` 是否正确。
3. 检查 `${WHATSAPP_GROUP_1}` 等环境变量是否存在。
4. 检查 WhatsApp 连接状态。
5. 查看 `logs/` 和容器日志。

### 每日统计未发送

1. 先确认统计页面能正常生成统计内容。
2. 再确认消息发送链路和目标群组配置。
3. 查看后端日志中的统计编排器和消息总线错误。

---

## 项目内审计资料

本轮审计、整改计划、测试摘要和操作记录保存在：

- `.codex/review-report.md`
- `.codex/executable-remediation-plan.md`
- `.codex/testing.md`
- `.codex/operations-log.md`
