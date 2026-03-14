## 项目上下文摘要（前端上传导入属灵书籍并自动生成日历）
生成时间：2026-03-12 16:45:00 +0800

### 1. 相似实现分析
- **实现1**: [frontend/src/components/AdminPanel.vue:46-65](frontend/src/components/AdminPanel.vue#L46-L65)
  - 模式：通过管理面板提交导入数据到后端接口。
  - 可复用：导入交互文案、统一反馈提示、鉴权头处理方式。
  - 需注意：当前仅支持手工粘贴 JSON，缺少文件上传和结构化书籍元数据。

- **实现2**: [backend/routes/content.js:184-198](backend/routes/content.js#L184-L198)
  - 模式：在 `content` 路由中集中处理内容导入逻辑。
  - 可复用：`requireAdminAuth` 权限保护、导入接口返回风格。
  - 需注意：当前只支持 `bible-reading-plans` / `saint-calendar`，需要扩展“书籍上传导入”能力。

- **实现3**: [backend/local-db.js:493-643](backend/local-db.js#L493-L643)
  - 模式：按“激活书籍 + 文件路径”读取圣徒日历数据，优先本地文件，失败再回退。
  - 可复用：日期匹配策略（`YYYY-MM-DD` / `M-D` / `MM-DD`）、本地 JSON 数据结构。
  - 需注意：当前书籍配置仅从 `static-data/devotional-books.json` 读取，运行时新增书籍不可持久化注册。

- **实现4**: [backend/local-db.js:680-713](backend/local-db.js#L680-L713)
  - 模式：导入后去重、排序、版本化元信息写入。
  - 可复用：`writeJSON` 持久化、`added/total` 返回结构。
  - 需注意：该能力只覆盖统一 `saint-calendar.json`，尚未覆盖“按书籍文件保存”。

### 2. 项目约定
- **命名约定**：沿用 `get*` / `save*` / `list*` / `import*` 风格。
- **文件组织**：后端路由改动集中在 `backend/routes/content.js`；数据仓储改动集中在 `backend/local-db.js`；前端管理入口通过 `frontend/src/views/AdminPage.vue` 新增标签页并挂载组件。
- **导入顺序**：Vue 组件保持“Vue 核心 → 本地组件/服务”的既有顺序；后端保持“依赖导入 → Router 构建”的既有风格。
- **代码风格**：ESM、2 空格缩进、简体中文提示、最小必要改动。

### 3. 可复用组件清单
- `frontend/src/services/api.js`：统一 API 基础地址与鉴权头处理。
- `frontend/src/views/AdminPage.vue`：现有管理页标签容器，可直接扩展新标签。
- `backend/routes/content.js`：现有内容导入和查询路由入口。
- `backend/local-db.js`：本地 JSON 仓储、日期匹配、去重写入。
- `backend/data-store.js`：原子写入与串行化写保护。
- `static-data/devotional-books.json`：既有属灵书籍注册结构模板。

### 4. 测试策略
- **测试框架**：后端 Jest + Supertest；前端 Vitest；前端构建使用 Vite。
- **后端参考文件**：`tests/backend/api/checkin-routes.int.test.js`（路由集成测试模式）；`tests/backend/db/local-db.test.js`（本地仓储测试模式）。
- **前端参考文件**：`frontend/src/services/api.test.js`（服务层纯函数测试样例）。
- **覆盖重点**：
  1) 上传内容可解析并标准化为日历记录；
  2) 书籍配置可持久化并可被查询；
  3) 按书籍调用日历内容可正确命中。

### 5. 依赖和集成点
- **外部依赖**：Express、Vue3、Axios、Jest、Vitest。
- **内部依赖**：`/api/admin/content`、`/api/daily-plan`、`db.getSaintCalendar(...)`。
- **集成方式**：前端上传文件文本 → 后端解析生成标准日历项 → 本地落盘与书籍索引更新 → 通过现有查询接口按日期调用。
- **配置来源**：静态默认配置 `static-data/devotional-books.json` + 运行时覆盖配置 `data/devotional-books.json`（新增）。

### 6. 技术选型理由
- **为什么用这个方案**：复用当前 `content` 路由和 `local-db` 仓储，不新增额外服务层即可实现“上传→生成→保存→调用”闭环。
- **优势**：改动集中、可维护；与现有 `{SAINT}` 调度链路保持兼容；可渐进支持更多书籍。
- **风险**：上传格式不规范会导致解析失败，需要在后端统一给出明确错误；运行时写入静态目录不可控，因此需优先写入 `data` 目录。

### 7. 关键风险点
- **并发问题**：多人同时导入同一书籍时可能覆盖；通过串行写与显式 `overwrite` 选项降低冲突。
- **边界条件**：日期格式混乱（`YYYY-MM-DD`/`M-D`/`M.D`/`M月D日`）、缺少内容字段、重复日期。
- **性能瓶颈**：大文件导入时 JSON 解析与排序开销增加，当前场景可接受。
- **安全考虑**：仅管理员可调用导入接口；后端对 `bookKey` 和输入结构做白名单校验，避免路径注入。