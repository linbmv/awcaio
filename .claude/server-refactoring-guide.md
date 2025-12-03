# Server.js 路由拆分实施指南

**生成时间**: 2025-01-24
**Codex Session**: 019acb9d-c4a5-7783-a5a1-c52139822765
**目标**: 将 server.js 从 1200+ 行减少到 <500 行

---

## 📋 路由分组方案

### 新建路由文件 (6个)

1. **`api/auth-routes.js`** - 认证相关
   - POST `/api/auth/login`
   - GET `/api/auth/session`

2. **`api/users-routes.js`** - 用户管理
   - GET `/api/users`
   - GET `/api/users/:id`
   - POST `/api/users`
   - PUT `/api/users/:id`
   - DELETE `/api/users/:id`

3. **`api/statistics-routes.js`** - 统计相关
   - GET `/api/statistics`
   - POST `/api/send-statistics`
   - POST `/api/statistics-to-channel`

4. **`api/whatsapp-routes.js`** - WhatsApp 聚合
   - GET `/api/whatsapp/status`
   - GET `/api/whatsapp/contacts`
   - POST `/api/whatsapp/connect`
   - 挂载 `/api/whatsapp/*` (from whatsapp-api.js)

5. **`api/reading-routes.js`** - 读经计划
   - GET `/api/daily-plan`
   - GET `/api/user-reading-status`
   - POST `/api/user-reading-status`
   - POST `/api/admin/content`
   - POST `/api/admin/week-plan`
   - POST `/api/admin/full-year-plan`
   - POST `/api/send-daily-plan`
   - GET `/api/admin/content`

6. **`api/automation-routes.js`** - 自动化任务
   - POST `/api/scheduler/start`
   - POST `/api/scheduler/stop`
   - GET `/api/metrics`
   - POST `/api/auto-checkin/enable`
   - POST `/api/auto-checkin/disable`
   - POST `/api/test-cron`
   - POST `/api/audit-checkins`
   - GET `/api/debug/status`
   - POST `/api/debug/toggle`

### 保持不变的路由文件

- `api/scheduled-messages-routes.js` (已重构)
- `api/instant-message.js`
- `api/trigger-message.js`
- `api/reading-report-config.js`

---

## 🔧 实施步骤

### 步骤 1: 创建新路由文件

按照 Codex 提供的 unified diff patch 创建 6 个新文件:

1. 创建 `api/auth-routes.js`
2. 创建 `api/users-routes.js`
3. 创建 `api/statistics-routes.js`
4. 创建 `api/whatsapp-routes.js`
5. 创建 `api/reading-routes.js`
6. 创建 `api/automation-routes.js`

**注意**: `automation-routes.js` 使用工厂函数模式,需要传入 `runCronJob` 依赖。

### 步骤 2: 更新 server.js 导入

在 server.js 顶部添加新路由导入:

```javascript
import authRoutes from './api/auth-routes.js';
import userRoutes from './api/users-routes.js';
import statisticsRoutes from './api/statistics-routes.js';
import whatsappAppRoutes from './api/whatsapp-routes.js';
import readingRoutes from './api/reading-routes.js';
import createAutomationRoutes from './api/automation-routes.js';
```

### 步骤 3: 删除 server.js 中的旧路由

删除以下路由块(约 600-800 行):

- 所有 `/api/users` 相关路由
- 所有 `/api/statistics` 相关路由
- 所有 `/api/whatsapp` 相关路由
- 所有 `/api/daily-plan` 相关路由
- 所有 `/api/admin` 相关路由
- 所有 `/api/scheduler` 相关路由
- 所有 `/api/auto-checkin` 相关路由
- 所有 `/api/test-cron` 相关路由
- 所有 `/api/audit-checkins` 相关路由
- 所有 `/api/debug` 相关路由
- `/api/auth/login` 和 `/api/auth/session`

**保留**:
- 全局中间件(CORS, JSON, 监控)
- Cron 任务定义
- 组件初始化逻辑
- 错误处理中间件
- 启动逻辑

### 步骤 4: 注册新路由

在删除旧路由的位置,添加新路由注册:

```javascript
// --- API 路由（拆分后） ---
app.use('/api', authRoutes);
app.use('/api', whatsappAppRoutes);
app.use('/api', userRoutes);
app.use('/api', statisticsRoutes);
app.use('/api', readingRoutes);
app.use('/api', createAutomationRoutes({ runCronJob }));

// 既有独立路由保持不变
const scheduledMessagesRoutes = await import('./api/scheduled-messages-routes.js');
app.use('/api/scheduled-messages', scheduledMessagesRoutes.default);

const instantMessageHandler = await import('./api/instant-message.js');
app.use('/api/instant-message', instantMessageHandler.default);

const triggerMessageHandler = await import('./api/trigger-message.js');
app.post('/api/trigger-message', triggerMessageHandler.default);

const readingReportConfigHandler = await import('./api/reading-report-config.js');
app.get('/api/reading-report-config', readingReportConfigHandler.default);
app.put('/api/reading-report-config', readingReportConfigHandler.default);

// SPA 路由
app.get(/^(?!\/api\/)[^.]*$/, (req, res) => {
    res.sendFile(path.join(__dirname, 'frontend/dist', 'index.html'));
});
```

### 步骤 5: 验证和测试

#### 5.1 语法检查
```bash
npm run lint
```

#### 5.2 运行测试
```bash
npm run test:backend
```

#### 5.3 手动冒烟测试
```bash
# 启动服务器
npm start

# 测试认证
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"password":"your-password"}'

# 测试用户列表
curl http://localhost:3000/api/users \
  -H "Authorization: Bearer <token>"

# 测试统计
curl http://localhost:3000/api/statistics \
  -H "Authorization: Bearer <token>"

# 测试 WhatsApp 状态
curl http://localhost:3000/api/whatsapp/status \
  -H "Authorization: Bearer <token>"

# 测试读经计划
curl http://localhost:3000/api/daily-plan \
  -H "Authorization: Bearer <admin-token>"
```

---

## 📝 完整代码

### 1. api/auth-routes.js

```javascript
import express from 'express';
import { loginHandler } from '../backend/routes/auth-login.js';
import { requireAssistantAuth } from '../backend/middleware/auth.js';

const router = express.Router();

// 登录
router.post('/auth/login', loginHandler);

// 会话校验
router.get('/auth/session', requireAssistantAuth, (req, res) => {
  res.json({ authenticated: true, admin: req.admin });
});

export default router;
```

### 2. api/users-routes.js

```javascript
import express from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../backend/middleware/auth.js';
import { validateBodyCollect, validators as v } from '../backend/middleware/validation.js';
import { db as dbModule } from '../backend/data-store.js';
import { validateUser } from '../backend/utils.js';

const ASSISTANT_ALLOWED_USER_FIELDS = ['isRead', 'unreadDays', 'frozen'];
const router = express.Router();

router.get('/users', requireAssistantAuth, async (req, res) => {
  try {
    const users = await dbModule.getUsers();
    res.json(users);
  } catch {
    res.status(500).json({ error: '获取用户列表失败' });
  }
});

router.get('/users/:id', requireAdminAuth, async (req, res) => {
  const user = await dbModule.getUserById(req.params.id);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  res.json(user);
});

router.post(
  '/users',
  requireAdminAuth,
  validateBodyCollect({ names: [v.required, v.array] }),
  async (req, res) => {
    const { names } = req.body || {};
    if (!names?.length) return res.status(400).json({ error: '用户名单不能为空' });
    const created = [];
    for (const name of names) {
      if (!validateUser({ name })) return res.status(400).json({ error: `用户名 "${name}" 无效` });
      const user = await dbModule.addUser({
        name,
        isRead: false,
        unreadDays: 1,
        frozen: false,
        createdAt: new Date().toISOString()
      });
      created.push(user);
    }
    res.status(201).json(created);
  }
);

router.put('/users/:id', requireAssistantAuth, async (req, res) => {
  const body = req.body || {};
  const actorRole = req.admin?.role || 'admin';
  let updates = body;

  if (actorRole === 'assistant') {
    const disallowed = Object.keys(body).filter(k => !ASSISTANT_ALLOWED_USER_FIELDS.includes(k));
    if (disallowed.length) {
      return res.status(403).json({ error: '助手仅能修改读经状态字段', disallowedFields: disallowed });
    }
    updates = {};
    ASSISTANT_ALLOWED_USER_FIELDS.forEach(k => {
      if (Object.prototype.hasOwnProperty.call(body, k)) updates[k] = body[k];
    });
    if (!Object.keys(updates).length) {
      return res.status(400).json({ error: '请提供读经状态字段（isRead/unreadDays/frozen）' });
    }
  }

  const updated = await dbModule.updateUser(req.params.id, updates);
  if (!updated) return res.status(404).json({ error: '用户不存在' });
  res.json(updated);
});

router.delete('/users/:id', requireAdminAuth, async (req, res) => {
  const result = await dbModule.deleteUser(req.params.id);
  if (!result) return res.status(404).json({ error: '用户不存在' });
  res.json({ message: '用户删除成功' });
});

export default router;
```

### 3-6. 其他路由文件

由于篇幅限制,其他路由文件的完整代码请参考 Codex 提供的 unified diff patch。

**Codex Session**: 019acb9d-c4a5-7783-a5a1-c52139822765

---

## ⚠️ 注意事项

### 1. 全局单例依赖

以下全局对象需要在路由使用前初始化:

- `global.messageScheduler` - 消息调度器
- `global.autoCheckinService` - 自动打卡服务
- `global.debugScheduler` - 调试调度器
- `whatsappServiceInstance` - WhatsApp 服务实例

确保 server.js 中的初始化逻辑在路由注册之前执行。

### 2. 数据层导入

所有新路由文件使用 `backend/data-store.js` 而非 `backend/local-db.js`:

```javascript
import { db as dbModule } from '../backend/data-store.js';
```

### 3. 速率限制

登录路由的速率限制已在 server.js 中应用,auth-routes.js 中不需要重复添加。

### 4. 错误处理

所有路由都应该有适当的 try-catch 和错误响应。

---

## 🧪 测试清单

### 功能测试

- [ ] 登录功能正常
- [ ] 会话验证正常
- [ ] 用户 CRUD 正常
- [ ] 统计查询正常
- [ ] 统计发送正常
- [ ] WhatsApp 状态查询正常
- [ ] WhatsApp 连接正常
- [ ] 读经计划查询正常
- [ ] 读经计划导入正常
- [ ] 调度器启停正常
- [ ] 自动打卡开关正常
- [ ] Metrics 查询正常
- [ ] 审计打卡正常
- [ ] Debug 开关正常

### 权限测试

- [ ] 助手权限正确限制
- [ ] 管理员权限正确限制
- [ ] 未授权请求被拒绝

### 回归测试

- [ ] 所有既有测试通过
- [ ] 前端功能正常
- [ ] Cron 任务正常执行

---

## 📊 预期效果

### 代码行数

- **server.js**: 1200+ 行 → <500 行 (减少 60%)
- **新增路由文件**: 6 个文件,约 800 行
- **净增代码**: 约 100 行 (包含注释和空行)

### 可维护性提升

- ✅ 单一职责原则
- ✅ 模块化清晰
- ✅ 易于测试
- ✅ 易于扩展

### 风险评估

- **风险等级**: 中
- **影响范围**: 所有 API 路由
- **缓解措施**:
  - 完整的测试覆盖
  - 逐步迁移和验证
  - 保留回滚能力

---

## 🎯 后续优化

完成路由拆分后,可以考虑:

1. 为每个路由文件添加单元测试
2. 提取共享的中间件和工具函数
3. 添加 API 文档(Swagger/OpenAPI)
4. 优化错误处理和日志记录
5. 添加请求验证和响应格式化

---

**生成时间**: 2025-01-24
**Codex Session**: 019acb9d-c4a5-7783-a5a1-c52139822765
**状态**: 方案就绪,待实施
