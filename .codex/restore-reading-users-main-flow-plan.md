# 恢复读经用户主流程计划

日期：2026-05-27
状态：第一阶段与第二阶段已实施并通过定向验证

## 1. 恢复目标

本轮目标不是回滚代码，而是把产品形态和主流程恢复到“联系人模块出现以前”的使用心智：

- `users` 表示读经用户。
- WhatsApp JID / LID / phone 是读经用户的身份字段，用于自动识别和真实 @。
- `contacts` / `runtime.db` 短期继续承载历史数据，但只作为内部存储和兼容层，不作为前台产品模块暴露。
- 统计、打卡识别、排错都以读经用户最终状态为准，不再让联系人管理参与决策。

## 2. 必须保留的旧功能

- 读经用户卡片。
- 添加 / 删除读经用户。
- 已读、未读天数、冻结、解冻。
- WhatsApp 自动打卡识别。
- 未识别 / 未绑定 / 状态不一致排错。
- 统计预览。
- 统计发送。
- WhatsApp 身份补全：JID / LID / phone，用于真实 @。

## 3. 必须移除或隐藏的联系人产品化功能

第一阶段从 UI 入口移除或隐藏，后端短期不做破坏性删除：

- 联系人管理页。
- 联系人详情资料。
- 家庭关系。
- 照片。
- 目录 / 名册。
- Excel 导入导出。
- 批量删除联系人。
- 合并联系人。
- 快照回溯。
- 通讯录式同步入口。

## 4. 不改边界

本计划明确不触碰 AGENTS.md 冻结模块：

- 每日读经计划。
- 圣徒日历 / 属灵书籍。
- 定时 / 即时消息发送。

受保护路径保持不修改，尤其包括：

- `frontend/src/components/DailyBiblePlan.vue`
- `frontend/src/components/DevotionalBookImportPanel.vue`
- `frontend/src/components/MessageSenderPanel.vue`
- `frontend/src/components/MessageSenderPanel.scoped.css`
- `frontend/src/components/ScheduledMessagesPanel.vue`
- `frontend/src/composables/use-message-sender.js`
- `frontend/src/composables/use-schedule-management.js`
- `frontend/src/composables/use-send-workflow.js`
- `frontend/src/composables/use-template-management.js`
- `backend/repositories/reading-plan-repository.js`
- `backend/daily-content-warmup.js`
- `api/instant-message.js`
- `api/trigger-message.js`
- `api/scheduled-messages-routes.js`
- `api/_lib/message-sender.js`

如果后续发现恢复主流程必须触碰上述路径，需要单独取得明确授权。

## 5. 业务规则

### 5.1 统计口径

- 所有读经用户默认参与统计。
- 只有管理员明确设置为“不参与统计”时，才从统计中排除。
- 冻结用户仍按现有读经卡片最终状态参与统计口径判断，不由联系人状态覆盖。
- 统计预览和统计发送必须共用同一后端统计口径。

### 5.2 自动识别与身份补全

- 自动识别可以提出建议、记录诊断、补全缺失身份字段。
- 自动补身份不能覆盖管理员已经确认的绑定关系。
- 自动建议不能把未绑定发送者直接变成正式读经用户，除非管理员显式确认。
- 自动流程不能覆盖读经用户卡片上的最终已读 / 未读 / 冻结状态。

### 5.3 contacts 的短期角色

- 允许 `contacts` / `runtime.db` 继续作为历史承载和兼容查询来源。
- 后端 `users` 接口继续从当前数据中投影读经用户，避免数据丢失。
- 前台产品文案和导航不再把 contacts 暴露为“联系人管理”。

## 6. 第一阶段执行计划

目标：先恢复主入口和统计语义，不做数据库大结构变更。

1. 管理页移除“联系人管理”入口。
   - 预计涉及：`frontend/src/views/AdminPage.vue`
   - 同步调整：`frontend/src/views/AdminPage.test.js`
   - 行为要求：旧的 `?section=contacts` 深链应回落到报告汇总，不渲染联系人管理组件。

2. `/contacts` 相关复杂写入口在 UI 上不可达。
   - 不删除后端接口。
   - 不做破坏性路由迁移。
   - 若仍有内部诊断只读依赖，可保留服务层调用。

3. 恢复旧式读经用户主界面为核心入口。
   - 核心入口仍是读经用户卡片、统计预览、自动打卡诊断。
   - 管理员主要操作围绕读经用户，而不是联系人档案。

4. 后端 `users` 接口继续投影读经用户。
   - 保持从现有 contacts/runtime 数据读取 `is_reading_user=1` 的兼容策略。
   - 不迁移、不清表、不删除历史字段。

5. 统计口径恢复为“读经用户默认统计”。
   - 重点检查 `backend/domain/reporting/statistics-service.js`。
   - 统计只消费读经用户最终状态。
   - 联系人群组、目录可见性、联系人归档状态不得参与排除读经用户。

6. 排错入口只保留自动统计相关诊断。
   - 保留未识别、未绑定、状态不一致、证据导出等自动打卡诊断能力。
   - 去掉或隐藏联系人档案维护、家庭关系、名册目录、Excel 相关入口。

## 7. 第二阶段执行计划

目标：提供轻量 WhatsApp 身份 / 排错面板，但不命名为联系人模块。

建议名称：

- “WhatsApp 身份”
- “打卡身份排错”
- “自动统计身份”

表格字段：

- 姓名
- WhatsApp JID
- LID
- phone
- 最近打卡群
- 状态
- 操作

仅保留操作：

- 绑定身份
- 补全身份
- 创建读经用户
- 忽略该发送者

明确不做：

- 联系人详情资料。
- 家庭关系。
- 照片。
- 名册 / 目录。
- Excel 导入导出。
- 批量删除联系人。
- 合并联系人。
- 快照回溯。
- 通讯录式同步。

## 8. 预计重点文件

### 前端

- `frontend/src/views/AdminPage.vue`
- `frontend/src/views/AdminPage.test.js`
- `frontend/src/App.vue`
- `frontend/src/router/index.js`
- `frontend/src/components/ReportSummaryPanel.vue`
- `frontend/src/components/report/ReportAutoCheckinDiagnosticsPanel.vue`
- `frontend/src/services/api.js`
- `frontend/src/services/contacts-api.js`

### 后端

- `backend/repositories/users-repository.js`
- `backend/repositories/contacts-repository.js`
- `backend/domain/reporting/statistics-service.js`
- `backend/checkin-detector.js`
- `backend/domain/checkin/checkin-diagnostics-issue-service.js`
- `api/routes` 或现有统计、用户、联系人 API 入口文件

以上为预计扫描范围，不代表全部都会修改。实施时应优先做最小改动，并避开冻结路径。

## 9. 验收标准

第一阶段完成后应满足：

- 管理页不再显示“联系人管理”入口。
- 移动端底部导航不再显示“联系人”。
- 访问管理页 `?section=contacts` 不再进入联系人管理。
- 读经用户卡片仍可添加、删除、标记已读 / 未读、冻结 / 解冻。
- 统计预览与统计发送口径一致。
- 所有读经用户默认进入统计，除非管理员显式设为“不参与统计”。
- 自动打卡识别仍能匹配 WhatsApp JID / LID / phone。
- 未识别 / 未绑定 / 状态不一致诊断仍可用。
- 不修改冻结模块受保护路径。

第二阶段完成后应满足：

- 有轻量身份排错面板，但不暴露为“联系人管理”。
- 面板只服务自动统计识别、真实 @ 和人工排错。
- 自动建议不会覆盖管理员最终决定。

## 10. 建议验证命令

第一阶段最小验证：

```powershell
npm --prefix frontend run test -- src/views/AdminPage.test.js
npm --prefix frontend run test -- src/components/ReportSummaryPanel.test.js src/components/report/ReportAutoCheckinDiagnosticsPanel.test.js
npm run test:backend -- tests/backend/domain/reporting/statistics-service.test.js tests/backend/db/checkin-detector.test.js tests/backend/db/checkin-diagnostics-issue-service.test.js
npm run guard:frozen-modules
```

回归验证：

```powershell
npm --prefix frontend run build
npm run test:ci
```

如某些测试文件名与实际仓库不一致，实施前以 `rg --files` 确认后调整命令。

## 11. 风险与处理

- 风险：联系人管理组件被隐藏后，仍可能有深链或本地存储记住 `section=contacts`。
  - 处理：规范化 section 时只允许仍展示的管理页分区，非法值回落到报告汇总。

- 风险：诊断证据导出当前包含 contacts 数据。
  - 处理：第一阶段可保留内部证据字段，但 UI 文案不再称为联系人管理；第二阶段再收敛为 WhatsApp 身份证据。

- 风险：消息发送面板里存在个人联系人选择入口，但该路径属于冻结“消息发送”模块。
  - 处理：第一阶段不触碰；如后续必须隐藏该入口，需要单独授权。

- 风险：后端 contacts 接口仍可被直接调用。
  - 处理：第一阶段只做 UI 不可达，不删除 API；后续可加权限或只读化策略，但不做破坏性变更。

## 12. 下一步

第一阶段已完成：

1. 已移除管理页“联系人管理”入口和移动端“联系人”入口。
2. 已让管理页 `?section=contacts` 深链回落到报告汇总。
3. 已让前端 `/directory` 名册入口回落到读经用户主界面。
4. 已停止名册账号前端自动进入名册页面。
5. 已补充“读经用户缺省参与统计，明确标记非读经用户才排除”的统计测试。
6. 已运行定向前端、后端、构建与冻结模块保护验证。

第二阶段已完成：

1. 已新增轻量“WhatsApp 身份”面板，放在报告汇总工作台内。
2. 面板只展示姓名、WhatsApp JID、LID、phone、最近打卡群、状态、操作。
3. 已支持绑定身份、补全身份、创建读经用户、忽略发送者。
4. “创建读经用户”复用群成员标记读经用户能力，并写入 WhatsApp 身份。
5. “忽略发送者”写入自动打卡配置 `ignoredSenders`，后续总览不再把该发送者列为未绑定待办。
6. 已修正 users 投影口径：`contacts` 表中 `is_reading_user=1` 的行即读经用户，默认参与统计。
7. 未恢复联系人详情、家庭关系、照片、名册、Excel、合并、批量删除、快照回溯。

第三阶段后续优化已完成：

1. 已在“WhatsApp 身份”面板中展示 `ignoredSenders` 只读审计列表。
2. 已支持“取消忽略发送者”，恢复后端总览中的未绑定发送者待办。

第四阶段后续优化已完成：

1. 已新增 `statisticsExcluded` 独立字段，不再复用联系人产品化语义或 `isDevotionalUser=false` 表示“不参与统计”。
2. 管理员可在读经用户卡片上下文菜单中切换“参与统计 / 不参与统计”。
3. 被排除用户仍是读经用户，保留卡片状态与 WhatsApp 身份，但不进入统计提醒、统计预览和统计发送文本。
