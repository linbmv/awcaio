## 项目上下文摘要（WhatsApp管理面板重构）
生成时间：2025-01-24

### 1. 相似实现分析
- **实现1**: api/whatsapp-enhanced.js:1-1040
  - 模式：单例服务模式，封装 Baileys 连接和消息队列
  - 可复用：sendMessage、getContacts、getAllGroups、fetchNewMessages、findContactByUsername
  - 需注意：必须复用现有连接，避免多实例冲突

- **实现2**: api/whatsapp-api.js:1-520
  - 模式：Express Router 模块化 API
  - 可复用：/status、/qr、/contacts、/send、/link-contact、/auto-checkin/* 端点
  - 需注意：Bearer token 验证需统一，JID 格式需校验

- **实现3**: frontend/src/composables/useMessageSender.js:1
  - 模式：Vue Composable 状态管理
  - 可复用：模板加载/保存逻辑、消息发送流程
  - 需注意：需从 localStorage 迁移到服务端

### 2. 项目约定
- **命名约定**: camelCase 变量/函数，PascalCase 组件，kebab-case 文件名
- **文件组织**: api/ 后端路由，frontend/src/components/ 组件，frontend/src/composables/ 逻辑复用
- **导入顺序**: Node 内置 → 第三方库 → 本地模块
- **代码风格**: 2空格缩进，单引号字符串，async/await 优于 Promise

### 3. 可复用组件清单
- `api/whatsapp-enhanced.js`: WhatsApp 核心服务（连接、发送、获取联系人/群组/消息）
- `api/whatsapp-short.js`: 简化发送接口（复用 enhanced 连接，支持 mentions）
- `backend/scheduler.js`: 定时任务调度器（支持变量替换）
- `frontend/src/services/api.js`: 前端 API 封装
- `frontend/src/composables/useMessageSender.js`: 消息发送逻辑

### 4. 测试策略
- **测试框架**: 未明确（需补充）
- **测试模式**: 手动验证为主
- **参考文件**: 无现有测试文件
- **覆盖要求**: 连接状态、消息发送、联系人关联、24小时监控

### 5. 依赖和集成点
- **外部依赖**: @whiskeysockets/baileys（WhatsApp 客户端）、express、node-cron
- **内部依赖**:
  - enhancedWhatsAppService 单例（全局共享连接）
  - db 模块（用户、消息持久化）
  - scheduler 单例（定时消息）
- **集成方式**: Express 路由挂载、Vue 组件通信
- **配置来源**: data/scheduled-messages.json、data/reading-report-config.json、data/whatsapp-contacts.json

### 6. 技术选型理由
- **为什么用 Baileys**: 开源、无需官方 API、支持多设备
- **优势**: 免费、功能完整、社区活跃
- **劣势和风险**:
  - 连接不稳定（需重连机制）
  - 会话持久化依赖文件系统
  - 反垃圾限制（需队列和延迟）

### 7. 关键风险点
- **并发问题**: enhancedWhatsAppService 必须单例，避免多连接冲突
- **边界条件**: JID 格式校验、空消息处理、离线状态处理
- **性能瓶颈**: 大群组消息拉取（需分页）、高频发送（需队列限流）
- **安全考虑**: Bearer token 验证、JID 注入防护、敏感信息不暴露

### 8. MVP 实施路径（最小化）
1. **模板管理**：扩展 api/scheduled-messages.js 支持 ?scope=templates
2. **前端模板迁移**：修改 useMessageSender.js 从服务端加载/保存
3. **JID 校验**：后端 api/whatsapp-api.js 添加格式验证
4. **增量消息拉取**：支持 mode=new 参数，调用 fetchNewMessages
5. **前端鉴权统一**：添加 getAuthHeaders 辅助函数
6. **UI 优化**：WhatsAppPanel 添加 JID 预校验

### 9. 编码前检查清单
- [x] 已查阅上下文摘要文件
- [x] 将使用以下可复用组件：
  - enhancedWhatsAppService: 消息发送、联系人获取、增量拉取
  - api/scheduled-messages.js: 模板存储扩展
  - useMessageSender.js: 前端模板管理逻辑
- [x] 将遵循命名约定：camelCase 变量、PascalCase 组件
- [x] 将遵循代码风格：2空格、单引号、async/await
- [x] 确认不重复造轮子：复用现有 API 和服务，仅扩展功能
