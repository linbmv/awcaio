# 项目结构说明

本文描述当前 AWCAIO 仓库的主要目录、运行时数据边界和关键数据流。

---

## 顶层目录

```text
awcaio/
├── api/                       # Express 挂载的 API 路由与兼容路由
│   └── _lib/                  # API 共享工具
├── backend/                   # 后端领域逻辑、仓库、调度、WhatsApp 服务
│   ├── auth/                  # JWT 等认证能力
│   ├── domain/                # 打卡、统计等业务领域
│   ├── middleware/            # 权限中间件
│   ├── messaging/             # 消息总线与适配器
│   ├── repositories/          # JSON/SQLite 仓库层
│   ├── routes/                # Express router 构建函数
│   ├── scheduler/             # 调度注册表
│   └── services/              # WhatsApp、联系人等服务
├── config/                    # 环境变量与启动校验
├── data/                      # 运行时数据目录（生产需挂载/备份）
├── docs/                      # 补充文档
├── frontend/                  # Vue 3 + Vite 前端
│   ├── src/
│   └── dist/                  # 构建产物，由 Express 托管
├── scripts/                   # 维护、检查、导入、备份脚本
├── static-data/               # 镜像内静态数据，可按需挂载
├── tests/                     # 后端/前端测试
├── whatsapp_auth/             # WhatsApp Baileys 登录凭据（敏感）
├── server.js                  # Express 服务入口
├── Dockerfile
├── docker-compose.yaml
├── package.json
└── README.md
```

---

## 运行时数据边界

生产环境必须重点保护和备份：

- `.env`
- `data/`
- `whatsapp_auth/`
- `static-data/`（如生产有自定义内容）

不应提交到 Git：

- `data/runtime.db*`
- `data/backups/`
- `data/contacts.json`
- `whatsapp_auth/`
- `logs/`
- 真实联系人 Excel
- 诊断导出 JSON

---

## 主要数据文件

| 路径 | 说明 |
|---|---|
| `data/local-data.json` | 读经用户、状态、部分本地业务数据 |
| `data/contacts.json` | 联系人运行时数据，包含真实资料时不得提交 |
| `data/scheduled-messages.json` | 定时消息、模板、共享广播群组配置 |
| `data/reading-report-config.json` | 自动打卡识别配置 |
| `data/runtime.db` | SQLite 运行库，当前承载部分运行时主存储 |
| `data/reading-plans-*.json` | 读经计划缓存/导入数据 |
| `data/saint-calendar*.json` | 圣徒日历/属灵书籍缓存数据 |
| `whatsapp_auth/` | Baileys 登录凭据 |

---

## 后端模块分层

### API 层

- `api/*.js`
- `backend/routes/*.js`

职责：

- 请求参数验证
- 权限中间件接入
- 调用领域服务/仓库
- 返回统一 JSON 响应

### 领域层

- `backend/domain/checkin/**`
- `backend/domain/reporting/**`

职责：

- 自动打卡状态变更
- 统计报告生成
- 业务日和读经状态规则

### 仓库层

- `backend/repositories/**`
- `backend/local-db.js`
- `backend/runtime-db.js`
- `backend/data-store.js`

职责：

- JSON 文件读写
- SQLite 运行库访问
- 写入串行化/事务边界
- 运行时数据迁移兼容

### WhatsApp 与消息层

- `backend/services/whatsapp/**`
- `backend/messaging/**`
- `backend/scheduler.js`
- `backend/scheduler/registry.js`

职责：

- Baileys 连接管理
- 消息发送/拉取
- 定时消息执行
- 统计消息适配

---

## 关键数据流

### 1. 每日读经状态

```text
server.js cron(04:05)
  -> backend/local-db.js runCronJob()
  -> 更新用户已读/未读/连续未读状态
```

### 2. 每日内容预热

```text
server.js cron(00:01 / 03:50 / startup)
  -> backend/daily-content-warmup.js
  -> 读经计划 / 圣徒日历内容读取、缓存、预检
```

### 3. 定时消息

```text
data/scheduled-messages.json
  -> backend/scheduler.js
  -> backend/services/whatsapp/connection-enhanced.js
  -> Baileys 发送到配置的群组
```

### 4. 自动打卡

```text
WhatsApp 群消息
  -> 读经报告解析器
  -> backend/checkin-detector.js
  -> backend/domain/checkin/**
  -> local data / runtime DB
```

### 5. 每日统计

```text
统计编排器
  -> backend/domain/reporting/**
  -> backend/messaging/message-bus.js
  -> BaileysAdapter
  -> WhatsApp 群组
```

---

## 固定调度概览

| 时间 | 任务 | 来源 |
|---|---|---|
| 00:01 | 每日内容预热 | `server.js` |
| 02:00 | WhatsApp 认证备份 | `server.js` / `backend/services/whatsapp/tasks.js` |
| 03:50 | 发送前内容兜底 | `server.js` |
| 03:59 | WhatsApp 发送前预热连接 | `server.js` |
| 04:05 | 每日读经状态重置 | `server.js` |

自定义每日/每周消息不写死在代码中，而是从
`data/scheduled-messages.json` 加载。

---

## 冻结模块提醒

以下业务当前被视为生产关键路径：

- 每日读经计划
- 圣徒日历 / 属灵书籍
- 消息发送
- 定时消息
- 每日统计

触碰这些链路时，应先说明影响范围、风险和验证命令，再执行修改。
