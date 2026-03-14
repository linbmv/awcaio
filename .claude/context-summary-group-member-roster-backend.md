## 项目上下文摘要（group-member-roster-backend）
生成时间：2026-03-13 00:16:23 CST

### 1. 相似实现分析
- **实现1**: [backend/local-db.js:627-729](backend/local-db.js#L627-L729)
  - 模式：`db` 对象集中承载用户仓储方法，统一通过 `readData()` / `writeData()` 读写 `local-data.json`
  - 可复用：`getUsers()`、`addUser()`、`getUserById()`、`updateUser()`
  - 需注意：当前 `addUser()` 直接展开 `userData`，新增字段应在调用侧一次性写全；`updateUser()` 是浅合并

- **实现2**: [backend/local-db.js:1826-1935](backend/local-db.js#L1826-L1935)
  - 模式：联系人子域独立为 `readContacts()` / `writeContacts()` 与 `contacts.json`
  - 可复用：`findContactByJid()`、`addContact()`、`updateContact()`、`setContactsSyncTime()`
  - 需注意：联系人数据已经承担“JID -> linkedUserIds”双写职责，群成员标记能力应优先复用这层而不是新造映射表

- **实现3**: [backend/local-db.js:1937-1995](backend/local-db.js#L1937-L1995)
  - 模式：轻量独立 JSON 文件 + 顶层辅助函数，用于 `user-jids.json` 幂等观测缓存
  - 可复用：`upsertUserJid()`、`listUserJids()`、`writeJSON()` 原子写入模式
  - 需注意：该层适合保存“群成员快照/观测数据”，不适合直接承载业务角色语义

- **实现4**: [api/whatsapp-enhanced.js:1109-1207](api/whatsapp-enhanced.js#L1109-L1207)、[api/whatsapp-enhanced.js:1643-1725](api/whatsapp-enhanced.js#L1643-L1725)
  - 模式：运行时从 `groupFetchAllParticipating()` 拉取真实群成员，并把群摘要/联系人缓存写入本地 `data/whatsapp-contacts.json`
  - 可复用：`loadGroupChats()`、`getAllGroups()`、`saveContactsAndGroups()`
  - 需注意：`getAllGroups()` 会 `clear()` 掉带 `participants` 的 `groupChats`，这是本轮必须优先修复的缓存覆盖点

- **实现5**: [api/whatsapp-api.js:565-703](api/whatsapp-api.js#L565-L703)
  - 模式：管理员路由先更新 `users`，再同步双写 `contacts`，在线时额外刷新内存映射
  - 可复用：`/link-contact` 的参数校验、离线可写、联系人双写、在线映射刷新模式
  - 需注意：本轮“标记读经用户”后端能力应沿用同一编排顺序，避免出现 `users` 与 `contacts` 关系不一致

### 2. 项目约定
- **命名约定**: 后端仓储使用 `get*` / `add*` / `update*` / `find*` / `list*`；路由使用 `router.get/post/delete` + 直白路径；局部辅助使用 `normalize*` / `build*`
- **文件组织**: 数据持久化优先放 `backend/local-db.js`；HTTP 编排放 `api/whatsapp-api.js`；运行时 WhatsApp 能力放 `api/whatsapp-enhanced.js`
- **导入顺序**: 先三方依赖，再项目内模块；同类工具函数常并列导入
- **代码风格**: ESM、2 空格缩进、对象字面量尾逗号较少、中文日志/响应、最小化改动

### 3. 可复用组件清单
- [backend/data-store.js](backend/data-store.js): `readJSON()` / `writeJSON()` 原子 JSON 读写
- [api/_lib/user-mapping.js](api/_lib/user-mapping.js): `normalizeJid()`、`normalizePhoneForMapping()`、`buildUserLookupMap()`
- [backend/local-db.js](backend/local-db.js): `findContactByJid()`、`addContact()`、`updateContact()`、`getUserById()`、`updateUser()`
- [api/whatsapp-enhanced.js](api/whatsapp-enhanced.js): `loadGroupChats()`、`getAllGroups()`、`saveContactsAndGroups()`
- [api/whatsapp-api.js](api/whatsapp-api.js): `/link-contact` 路由编排模式

### 4. 测试策略
- **测试框架**: 后端使用 Jest ESM
- **测试模式**: `local-db` 采用 `DATA_DIR` 隔离真实 JSON 文件；API 路由采用 `supertest` + `jest.unstable_mockModule`
- **参考文件**: [tests/backend/db/local-db.test.js](tests/backend/db/local-db.test.js)、[tests/backend/api/checkin-routes.int.test.js](tests/backend/api/checkin-routes.int.test.js)、[tests/backend/whatsapp/send-text.test.js](tests/backend/whatsapp/send-text.test.js)
- **覆盖要求**: 至少覆盖群成员快照读写、同步接口响应、手工标记幂等行为、联系人双写、副作用不污染已有统计字段

### 5. 依赖和集成点
- **外部依赖**: Baileys 通过 `groupFetchAllParticipating()` 提供真实群成员
- **内部依赖**:
  - `api/whatsapp-enhanced.js` 依赖 `backend/local-db.js` 作为本地映射源
  - `api/whatsapp-api.js` 依赖 `enhancedWhatsAppService` + `db`
  - `api/_lib/user-mapping.js` 负责 JID/手机号规范化
- **集成方式**: 预计由路由触发 `enhancedWhatsAppService` 拉实时成员，再落盘到 `local-db`，最后通过新路由返回
- **配置来源**: `DATA_DIR`、`data/*.json`、运行时 WhatsApp 连接状态

### 6. 技术选型理由
- **为什么用独立 JSON 文件保存群成员快照**: 现有仓库已广泛使用 `contacts.json` / `user-jids.json` / `checkin-records.json` 这类轻量持久化，接入成本最低且测试容易隔离
- **优势**: 与现有本地仓储模式一致、便于 `DATA_DIR` 测试、可以离线读取最近一次同步结果
- **劣势和风险**: 需要明确区分“群摘要缓存”和“成员快照缓存”，否则仍会被 `getAllGroups()` 覆盖

### 7. 关键风险点
- **并发问题**: 运行时群组刷新与路由同步成员可能同时写同一快照文件，必须使用 `writeJSON()` 保证串行
- **边界条件**: 群成员可能没有 `name`、只有 `id`；`participants` 可能为空；离线模式需要返回已缓存数据
- **性能瓶颈**: 不应在普通 `/groups` 列表接口中反复重写完整成员快照，避免不必要的大 JSON 写入
- **安全/业务约束**: 助手只能修改 `isRead/unreadDays/frozen`，读经用户身份变更必须保持管理员路由

### 8. 充分性检查
- **接口契约**: 已明确第一阶段要补 `GET /api/whatsapp/groups/:groupId/members` 与 `POST /api/whatsapp/groups/:groupId/sync-members`
- **技术选型理由**: 已确认沿用本地 JSON 仓储 + 现有联系人双写模式最贴合当前代码库
- **主要风险点**: 已识别 `groupChats` 缓存覆盖、离线回退、联系人双写一致性三项关键风险
- **验证方式**: 已明确使用 `tests/backend/db/local-db.test.js` 和 `tests/backend/api/checkin-routes.int.test.js` 补充回归
