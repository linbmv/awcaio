# AWCAIO 项目重构计划书

> 生成时间：2026-03-18
> 分支：feature/multi-group-ops-foundation
> 状态：待审批

---

## 一、项目现状分析

### 1.1 项目概览

AWCAIO 是一个 WhatsApp 群组自动化管理系统，核心功能包括：
- **定时消息发送**：每日读经计划、圣徒日历等内容的定时提取与推送
- **自动打卡统计**：群组消息自动识别打卡行为并生成统计报告
- **联系人管理**：多群组联系人维护与状态跟踪

技术栈：Node.js (Express) + Vue 3 (Pinia) + Baileys (WhatsApp 协议) + JSON 文件存储

### 1.2 代码规模统计

#### 后端（共约 12,000 行核心代码）

| 文件 | 行数 | 职责 | 问题级别 |
|------|------|------|----------|
| `api/whatsapp-enhanced.js` | 2525 | WhatsApp 服务增强层 | 严重 - 职责过多 |
| `local-db.js` | 2290 | 数据存取核心 | 严重 - 巨石模块 |
| `api/whatsapp-api.js` | 1724 | WhatsApp API 路由 | 中等 - 可拆分 |
| `server.js` | 303 | 应用入口+初始化 | 中等 - 职责混杂 |
| `services/message-scheduler.js` | ~400 | 定时消息调度 | 良好 |
| `services/auto-checkin-service.js` | ~300 | 自动打卡服务 | 良好 |
| `services/checkin-detector.js` | ~250 | 打卡检测引擎 | 良好 |
| `services/event-service.js` | ~200 | 打卡事件处理 | 良好 |

#### 前端（共约 8,500 行组件代码）

| 文件 | 行数 | 职责 | 问题级别 |
|------|------|------|----------|
| `MessageSenderPanel.vue` | 1901 | 消息发送面板 | 严重 - 上帝组件 |
| `WhatsAppPanel.vue` | 1814 | WhatsApp 管理面板 | 严重 - 上帝组件 |
| `ScheduledMessagesPanel.vue` | 923 | 定时消息面板 | 中等 |
| `ContactsManagementPanel.vue` | 783 | 联系人管理面板 | 中等 |
| `ReportSummaryPanel.vue` | 683 | 报告摘要面板 | 中等 |
| `use-message-sender.js` | 668 | 消息发送 composable | 中等 - 职责过多 |
| `DevotionalBookImportPanel.vue` | 593 | 灵修书导入面板 | 可接受 |
| `App.vue` | 513 | 根组件 | 中等 - 混杂路由和业务逻辑 |

### 1.3 核心问题诊断

#### 问题 1：全局变量耦合（影响：可维护性、可测试性）

```
server.js 中挂载：
  global.messageScheduler    → 被 API 路由、定时任务多处引用
  global.autoCheckinService  → 被 API 路由引用
  global.debugScheduler      → 被 API 路由引用
  global.readingReportParser → 被 API 路由引用
```

**危害**：
- 无法独立测试任何一个模块（测试前必须 mock 全局对象）
- 初始化顺序隐式依赖，修改 server.js 时容易引发连锁故障
- IDE 无法提供跳转和类型推断

#### 问题 2：巨石模块（影响：认知负担、改动风险）

**`local-db.js`（2290 行）**：
- 混合了联系人 CRUD、打卡记录、读经计划、消息模板、群组成员等至少 6 个业务域
- 任何一个域的修改都需要通读整个文件以确认影响范围
- 函数命名冲突风险高

**`whatsapp-enhanced.js`（2525 行）**：
- 混合了连接管理、群组监控、消息历史、用户映射、事件分发等职责
- 单文件修改的回归风险极高

#### 问题 3：重复实现（影响：一致性、维护成本）

| 重复函数 | 出现位置 | 行为差异 |
|----------|----------|----------|
| `normalizeTimestamp` | `auto-checkin-service.js`、`checkin-detector.js`、（至少 1 处其他） | 核心逻辑相同，边界处理微有不同 |

#### 问题 4：前端上帝组件（影响：开发效率、协作能力）

- `MessageSenderPanel.vue`（1901 行）和 `WhatsAppPanel.vue`（1814 行）各自承担了过多职责
- `App.vue`（513 行）混合了路由控制、认证逻辑、模态框管理、业务操作
- 13 个函数 + 9 个 ref 变量全部平铺在一个 `<script setup>` 中

#### 问题 5：根目录污染

根目录存在约 10 个临时 `.txt` 文件（`contacts_method.txt`、`events_log.txt` 等），以及 `server-cron.js` 等游离文件，增加项目理解成本。

### 1.4 健康部分（不动的核心）

以下模块设计良好，重构时**完全不触碰其内部逻辑**：

| 模块 | 理由 |
|------|------|
| `services/message-scheduler.js` | `loadConfig → createJob → executeJob` 流程清晰，职责单一 |
| `services/auto-checkin-service.js` | 定时拉取逻辑稳定，接口明确 |
| `services/checkin-detector.js` | 检测引擎独立，可单元测试 |
| `services/event-service.js` | 事件处理逻辑清晰 |
| `data/*.json` 所有数据文件 | 格式稳定，不改变存储结构 |
| Pinia stores (`auth-store.js`, `user-store.js`) | 职责清晰，有测试 |

---

## 二、重构原则

### 2.1 铁律：不破坏已稳定的核心功能

- 定时消息发送（读经计划、圣徒日历）的完整流程不变
- 自动打卡统计的检测逻辑和输出格式不变
- 联系人管理的 API 接口契约不变
- 前端用户看到的界面和操作流程不变
- 所有 `data/*.json` 文件格式不变

### 2.2 重构策略

- **纯结构调整**：只改代码组织方式，不改业务逻辑
- **逐步替换**：每个阶段独立可验证，随时可停
- **快照测试兜底**：重构前先用 API 快照测试锁定当前行为
- **小步提交**：每个子任务独立提交，出问题可精确回滚

---

## 三、重构方案（5 个阶段）

### 阶段 1：清理 + 快照测试基线（预计 1-2 个会话）

**目标**：建立安全网，清除噪音

#### 1.1 清理根目录垃圾文件

```
删除：
  contacts_method.txt
  events_log.txt
  handle_message.txt
  save_contacts.txt
  sync_members.txt

评估后处理：
  server-cron.js → 确认是否有引用，无则删除
```

#### 1.2 消除重复实现

```
创建：backend/utils/timestamp.js
  - 统一 normalizeTimestamp 实现
  - 原有 3 处引用改为 require('./utils/timestamp')
```

#### 1.3 建立快照测试基线

针对以下核心 API 端点，编写请求/响应快照测试：

```
GET  /api/contacts           → 联系人列表
GET  /api/scheduled-messages → 定时消息配置
GET  /api/reading-plans      → 读经计划
POST /api/checkin/statistics  → 打卡统计
GET  /api/whatsapp/status    → 连接状态
```

**验证方式**：`npm test` 全部通过，现有测试无回归

---

### 阶段 2：消除全局变量（预计 1-2 个会话）

**目标**：用显式依赖注入替代 `global.*`

#### 2.1 创建服务容器

```javascript
// backend/container.js
class Container {
  #services = new Map();

  register(name, factory) { ... }
  resolve(name) { ... }
}

// 注册所有服务
container.register('messageScheduler', () => new MessageScheduler(...));
container.register('autoCheckinService', () => new AutoCheckinService(...));
container.register('debugScheduler', () => new DebugScheduler(...));
container.register('readingReportParser', () => new ReadingReportParser(...));
```

#### 2.2 改造 server.js

```
server.js（303 行）拆分为：
  server.js       → ~40 行，仅启动 HTTP 服务
  app.js          → ~100 行，Express 应用配置（中间件、路由挂载）
  bootstrap.js    → ~80 行，服务初始化顺序（使用 container）
```

#### 2.3 改造 API 路由

所有路由文件从 `global.messageScheduler` 改为从 `container` 获取：

```javascript
// 改造前
router.post('/reload', (req, res) => {
  global.messageScheduler.reload();
});

// 改造后
router.post('/reload', (req, res) => {
  const scheduler = container.resolve('messageScheduler');
  scheduler.reload();
});
```

**验证方式**：
- 全局搜索 `global.` 应为 0 个结果（排除 Node.js 内置）
- 快照测试全部通过
- 手动验证：定时消息发送正常、打卡统计正常

---

### 阶段 3：拆分后端巨石模块（预计 2-3 个会话）

**目标**：将 `local-db.js` 和 `whatsapp-enhanced.js` 按业务域拆分

#### 3.1 拆分 local-db.js（2290 行 → 门面 + 5 个仓库）

```
backend/
  local-db.js                     → ~100 行，门面模式，保持原有导出不变
  repositories/
    contacts-repository.js        → 联系人 CRUD（~300 行）
    checkin-repository.js         → 打卡记录读写（~400 行）
    reading-plan-repository.js    → 读经计划读写（~300 行）
    message-template-repository.js → 消息模板读写（~200 行）
    group-membership-repository.js → 群组成员读写（~200 行）
```

**关键**：`local-db.js` 保留为门面，所有现有 `require('./local-db')` 的代码**无需修改**：

```javascript
// backend/local-db.js（重构后）
const contactsRepo = require('./repositories/contacts-repository');
const checkinRepo = require('./repositories/checkin-repository');
// ... 其他仓库

// 保持所有原有导出
module.exports = {
  ...contactsRepo,
  ...checkinRepo,
  // ... 合并所有仓库的导出
};
```

#### 3.2 拆分 whatsapp-enhanced.js（2525 行 → 核心 + 3 个模块）

```
api/
  whatsapp-enhanced.js           → ~500 行，连接管理核心
  whatsapp/
    group-monitor.js             → 群组监控逻辑（~600 行）
    message-history.js           → 消息历史分析（~500 行）
    user-mapper.js               → 用户映射与解析（~400 行）
```

#### 3.3 拆分 whatsapp-api.js（1724 行 → 按域分路由）

```
api/routes/
  whatsapp-routes.js             → 连接/状态相关路由
  contacts-routes.js             → 联系人管理路由
  checkin-routes.js              → 打卡相关路由
  schedule-routes.js             → 定时消息路由
  report-routes.js               → 统计报告路由
```

**验证方式**：
- 快照测试全部通过
- `local-db.js` 的所有现有导出签名不变（`module.exports` 键名完全一致）
- 手动验证：联系人管理、消息发送、打卡统计全部正常

---

### 阶段 4：前端组件拆分（预计 2-3 个会话）

**目标**：拆分上帝组件，提取可复用 composables

#### 4.1 拆分 App.vue（513 行 → ~30 行壳 + 子组件）

```
App.vue              → ~30 行，仅路由出口 + 全局 provider
layouts/
  MainLayout.vue     → 导航栏 + 侧边栏 + 内容区
  AuthGuard.vue      → 认证逻辑 + 登录模态框
```

#### 4.2 拆分 MessageSenderPanel.vue（1901 行）

```
message-sender/
  MessageSenderPanel.vue    → ~200 行，组合容器
  TemplateSelector.vue      → 模板选择器
  RecipientPicker.vue       → 接收者选择
  SendPreview.vue           → 发送预览
  ScheduleConfig.vue        → 定时配置

composables/
  use-template-management.js → 模板管理逻辑
  use-recipient-selection.js → 接收者选择逻辑
```

#### 4.3 拆分 WhatsAppPanel.vue（1814 行）

```
whatsapp/
  WhatsAppPanel.vue         → ~200 行，组合容器
  ConnectionStatus.vue      → 连接状态显示
  GroupList.vue             → 群组列表
  MessageHistory.vue        → 消息历史
  QRCodeDisplay.vue         → 二维码显示
```

#### 4.4 拆分 use-message-sender.js（668 行）

```
composables/
  use-message-sender.js     → ~150 行，组合入口
  use-template-crud.js      → 模板 CRUD 操作
  use-send-workflow.js      → 发送工作流
  use-schedule-management.js → 定时任务管理
```

**验证方式**：
- `npm run build` 无错误
- 现有前端测试通过
- 手动验证：页面功能与重构前完全一致

---

### 阶段 5：目录结构规范化（预计 0.5 个会话）

**目标**：统一目录结构，建立可读性标准

#### 5.1 最终目录结构

```
awcaio/
├── server.js                    # 入口（~40 行）
├── app.js                       # Express 应用配置
├── bootstrap.js                 # 服务初始化
├── container.js                 # 依赖注入容器
│
├── backend/
│   ├── domain/                  # 业务域（已有部分结构）
│   │   ├── checkin/             # 打卡域
│   │   ├── reading/             # 读经域
│   │   └── contacts/            # 联系人域
│   ├── repositories/            # 数据仓库层
│   ├── services/                # 已有的服务层（不动）
│   └── utils/                   # 共享工具（timestamp.js 等）
│
├── api/
│   ├── routes/                  # 按域拆分的路由
│   ├── whatsapp-enhanced.js     # 连接核心（精简后）
│   └── whatsapp/                # WhatsApp 子模块
│
├── frontend/
│   └── src/
│       ├── components/          # 拆分后的组件
│       ├── composables/         # 拆分后的 composables
│       ├── layouts/             # 布局组件
│       └── views/               # 页面视图
│
├── data/                        # 数据文件（不动）
├── tests/                       # 测试（已有）
└── logs/                        # 日志（已有）
```

---

## 四、风险控制

### 4.1 每阶段的回滚方案

| 阶段 | 回滚方式 |
|------|----------|
| 阶段 1 | `git revert` 单次提交 |
| 阶段 2 | 恢复 `global.*` 赋值（container.js 是增量，不破坏原有） |
| 阶段 3 | 删除 repositories/ 目录，恢复 local-db.js 原文件 |
| 阶段 4 | 删除新组件，恢复原 .vue 文件 |
| 阶段 5 | 纯目录移动，`git checkout` 即可 |

### 4.2 不变量清单（每阶段必须验证）

- [ ] `npm test` 全部通过
- [ ] 定时消息能正常触发和发送
- [ ] 打卡统计输出格式与重构前一致
- [ ] 联系人 API 请求/响应结构不变
- [ ] 前端 `npm run build` 无错误
- [ ] WhatsApp 连接/断开/重连流程正常

### 4.3 不做的事情

| 不做 | 原因 |
|------|------|
| 数据库迁移（JSON → SQLite） | 独立决策，与结构重构无关 |
| TypeScript 迁移 | 成本太高，收益不匹配当前阶段 |
| 新增功能 | 纯结构优化，不掺杂功能开发 |
| 性能优化 | 当前瓶颈在网络 I/O，不在代码结构 |
| 更换框架 | Express + Vue 3 足够，无需更换 |

---

## 五、预期收益

### 5.1 量化对比

| 指标 | 重构前 | 重构后 |
|------|--------|--------|
| 单文件最大行数（后端） | 2525 行 | ~500 行 |
| 单文件最大行数（前端） | 1901 行 | ~300 行 |
| `global.*` 使用数 | 4+ 处 | 0 |
| 重复 `normalizeTimestamp` | 3 份 | 1 份 |
| 改打卡逻辑需读文件数 | 5+ 个 | 2-3 个 |
| 新人定位功能模块时间 | 1-2 天 | 30 分钟 |
| 根目录噪音文件 | ~10 个 | 0 |

### 5.2 质性收益

- **可维护性**：每个文件职责单一，改一处不需要通读 2000 行
- **可测试性**：消除全局依赖后，每个模块可独立 mock 和测试
- **可协作性**：不同开发者可并行修改不同域，冲突概率大幅降低
- **可理解性**：目录结构即文档，文件名即功能说明

---

## 六、执行建议

### 推荐执行顺序

```
阶段 1（清理 + 快照测试）
  ↓ 验证通过
阶段 2（消除 global.*）
  ↓ 验证通过
阶段 3（拆分后端巨石）  ←── 收益最大的阶段
  ↓ 验证通过
阶段 4（前端组件拆分）
  ↓ 验证通过
阶段 5（目录规范化）
```

### 可选的最小执行集

如果时间有限，**只做阶段 1 + 2 + 3** 就能获得约 70% 的收益：
- 消除全局变量 → 可测试性质变
- 拆分 `local-db.js` → 日常维护效率质变
- 快照测试 → 后续任何修改都有安全网

阶段 4（前端拆分）可以在有需求改动时**顺便做**，不需要专门安排。
