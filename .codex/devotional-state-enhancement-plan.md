# 读经自动打卡 / 审核 / 未读状态 / 用户冻结解冻
## 修改增强计划书（严格排除禁改模块）

Date: 2026-04-23
Owner: Codex
Status: Draft v1（计划落地，尚未开始按阶段实施）

---

## 1. 计划目标

本计划只针对以下闭环做改造与增强：

1. 读经自动打卡
2. 异常台账 / 审核入账
3. 用户未读状态
4. 用户冻结 / 解冻
5. 前端卡片修改状态与后台审核入账统一为“最终结果”
6. 上述链路的前后端实时同步

最终目标：

> 后端接收 WhatsApp 消息 -> 正确分析 -> 自动处理 -> 前端实时更新  
> 且前端卡片修改状态与后台审核入账具有同等效力、同样落库、同样作为最终结果

---

## 2. 硬边界（严禁改动）

以下模块禁止改动：

1. 每日读经计划
2. 圣徒日历
3. 消息发送

### 2.1 禁改模块的典型文件范围

后端：
- `backend/repositories/reading-plan-repository.js`
- `backend/daily-content-warmup.js`
- `backend/scheduler.js`
- `api/scheduled-messages-routes.js`
- `api/instant-message.js`
- `api/trigger-message.js`
- `api/reading-report-config.js` 中与每日内容发送相关部分

前端：
- `frontend/src/components/MessageSenderPanel.vue`
- `frontend/src/components/ScheduledMessagesPanel.vue`
- `frontend/src/components/DevotionalBookImportPanel.vue`
- 与读经计划 / 圣徒日历 / 消息发送直接相关的页面与交互

### 2.2 允许改动范围

- `api/whatsapp-api.js`
- `api/whatsapp-enhanced.js` 中与自动打卡消息入库/事件发射直接相关部分
- `backend/domain/checkin/*`
- `backend/routes/users.js`
- `backend/routes/content.js` 中用户读经状态相关接口
- `backend/repositories/users-repository.js`
- `backend/repositories/checkin-repository.js`
- `backend/repositories/_shared.js`
- `backend/data-store.js`
- `frontend/src/App.vue`
- `frontend/src/stores/user-store.js`
- `frontend/src/components/UserCard.vue`
- `frontend/src/components/UnreadDaysModal.vue`
- `frontend/src/components/ReportSummaryPanel.vue`
- `frontend/src/components/report/ReportLedgerMiniPanel.vue`
- `frontend/src/services/api.js`
- `frontend/src/services/checkin-live-sync.js`
- 对应测试文件

---

## 3. 当前核心问题

### 3.1 状态真相源分裂

当前同时存在三类状态来源：

1. 正式打卡记录
2. 用户快照 `user.isRead / unreadDays / frozen`
3. 异常台账修正动作

导致结果：
- 台账“修正状态”后，主页面再手改状态，会再次制造 `state_mismatch`
- 前端卡片状态与后台审核语义不统一

### 3.2 前端卡片修改尚未被系统视为正式裁定

现状：
- 卡片点击会直接改 `user` 快照
- 但 overview 异常判断按正式记录推导“应有状态”

结果：
- “在页面改过状态”并不被系统承认为正式最终结果
- 下一次 overview 仍可能报 `state_mismatch`

### 3.3 全量补读依赖 `user.unreadDays`

现状：
- `backend/checkin-detector.js` 的 `allCatchUp` 直接使用 `user.unreadDays`

风险：
- 当用户快照是脏的时，补读天数也跟着脏

### 3.4 文件读取存在静默回空风险

现状：
- 某些 JSON 读取失败会直接回默认值/空数组/空结构

风险：
- 文件损坏时不 fail fast
- 可能在错误数据基础上继续覆盖写回

---

## 4. 目标架构（P0 定版）

### 4.1 最终真相模型

最终状态由两类“正式结果”共同决定：

1. 正式打卡结果  
   - 自动识别入账
   - 后台审核通过入账
   - 手工补录入账

2. 正式人工裁定结果  
   - 卡片设为已读
   - 卡片设为未读 N 天
   - 卡片冻结
   - 卡片解冻

### 4.2 最终计算规则

> 最终用户状态 = 正式打卡记录推导结果 + 最新正式人工裁定覆盖

### 4.3 统一命令入口

以后所有“最终状态变更”都必须走命令层：

- 卡片操作 -> 写正式人工裁定 -> 回算 -> 推送前端
- 台账审核 -> 写正式审核结果 -> 回算 -> 推送前端

---

## 5. 分阶段实施计划

## 阶段 A：先收口状态模型（P0-A）

### A1. 新增正式人工裁定事件存储

新增：
- `data/reading-state-events.json`
- `backend/repositories/reading-state-event-repository.js`

职责：
- 保存人工最终裁定事件
- 支持按用户 / 业务日读取

### A2. 新增统一命令服务

新增：
- `backend/domain/checkin/reading-state-command-service.js`

职责：
- 执行以下命令：
  - `mark_read`
  - `set_unread_days`
  - `freeze_user`
  - `unfreeze_user`
  - `confirm_checkin_record`
  - `unlock_and_apply`
- 写正式裁定事件
- 调用统一回算
- 产出最终用户快照

### A3. 改造回算服务

修改：
- `backend/domain/checkin/recompute-service.js`

新增能力：
- `deriveFinalUserState(...)`
- `getLatestFinalDecisionForUser(...)`
- `deriveOutstandingUnreadDaysFromRecords(...)`

要求：
- 支持“正式打卡记录 + 正式人工裁定”联合计算

---

## 阶段 B：收口前后端写入口（P0-B）

### B1. 禁止卡片直接写 user 快照

修改：
- `frontend/src/App.vue`
- `frontend/src/stores/user-store.js`
- `frontend/src/components/UserCard.vue`
- `frontend/src/components/UnreadDaysModal.vue`

改造要求：
- 删除/废弃直接写 `isRead/unreadDays/frozen` 的逻辑
- 改为调用命令接口

### B2. 禁止 `/api/users/:id` 直接改读经状态

修改：
- `backend/routes/users.js`
- `backend/repositories/users-repository.js`

改造要求：
- 从允许字段中移除：
  - `isRead`
  - `unreadDays`
  - `frozen`
- 用户状态只允许经命令服务和回算服务更新

### B3. 后台审核入口统一走命令层

修改：
- `api/whatsapp-api.js`
- `backend/routes/content.js`

改造要求：
- `overview/pass`
- `repairState`
- `unlock_and_apply`
- 手工补录入口

全部改为：
- 写正式审核/裁定结果
- 统一回算
- 返回最终用户状态

---

## 阶段 C：修复 overview 异常判定（P0-C）

修改：
- `api/whatsapp-api.js`

改造要求：
- `state_mismatch` 判定不能只认正式记录
- 必须按“最终正式结果”判断

结果要求：
- 卡片人工裁定为最终结果后
- overview 不再把该状态重新判成异常

---

## 阶段 D：处理历史脏数据（P0-D）

新增：
- `scripts/migrate-user-state-overrides.js`

---

## 6. 统计 / 用户管理整改补充计划（2026-04-24）

> 范围限定：只涉及统计、用户管理、用户卡片与报告汇总交互。  
> 明确排除：每日读经计划、圣徒日历 / 属灵书籍、消息发送。

### 6.1 当前确认问题

1. 联系人关联仍存在 `number/string userId` 混型比较
2. 联系人管理缺少“解绑 / 重绑”闭环
3. 删除用户缺少引用检查，可能留下孤儿联系人/记录/状态事件
4. 卡片桌面端曾存在 `click + dblclick` 双触发风险
5. 成功反馈过多，失败反馈和成功反馈不对称

### 6.2 已确认产品约束

- PC 卡片：单击改状态
- 移动端卡片：双击手势改状态
- 成功操作默认静默，不主动弹成功提示
- 未读用户排序保持当前逻辑，不调整
- 以下冻结模块默认禁止触碰：
  - 每日读经计划
  - 圣徒日历 / 属灵书籍
  - 消息发送

### 6.3 实施顺序

#### 阶段 E：卡片交互与冻结保护

目标：
- 收口卡片交互语义
- 建立冻结模块保护，避免误改禁区

实施项：
- `frontend/src/components/UserCard.vue`
- `frontend/src/components/UserCard.test.js`
- `AGENTS.md`
- `scripts/guard-frozen-modules.mjs`
- `package.json`

验收：
- PC 单击触发状态修改
- 移动端继续双击手势触发
- `npm run guard:frozen-modules` 能阻止禁改路径变更进入 CI

#### 阶段 F：联系人关联闭环

目标：
- 统一联系人关联 userId 口径
- 补齐解绑 / 重绑交互

实施项：
- `frontend/src/components/ContactsManagementPanel.vue`
- `backend/routes/contacts.js`
- `tests/backend/api/contacts.int.test.js`

验收：
- 已关联联系人可直接解绑
- 已关联联系人可直接改绑到其他用户
- 前后端比较 userId 时统一兼容 `number/string`

#### 阶段 G：删除用户引用检查

目标：
- 删除用户前阻止留下孤儿引用

实施项：
- `frontend/src/App.vue`
- `backend/routes/users.js`
- `tests/backend/api/users.int.test.js`（新增）

验收：
- 若用户仍被联系人 / 打卡记录 / 状态事件 / 审计记录引用，则删除被阻止
- 前端能明确看到阻止原因

#### 阶段 H：成功反馈静默化

目标：
- 成功操作不打断管理员

实施项：
- `frontend/src/components/ReportSummaryPanel.vue`
- `frontend/src/components/ContactsManagementPanel.vue`
- 对应前端测试

验收：
- 成功操作默认静默
- 失败仍保留明确提示

职责：
- 扫描当前 `user` 快照与正式记录推导结果的差异
- 为历史人工改动补写 `legacy_manual_override` 事件
- 将历史手工状态补正为正式裁定

---

## 阶段 E：增强可观测性与运营可解释性（P1）

### E1. 台账异常原因明细

修改：
- `api/whatsapp-api.js`
- `frontend/src/components/report/ReportLedgerMiniPanel.vue`

增强：
- 展示当前状态
- 展示系统推导状态
- 展示最终裁定来源
- 展示冲突原因

### E2. 操作审计

新增：
- `data/reading-state-audit-log.json`
- `backend/repositories/reading-state-audit-repository.js`

记录：
- 谁改了哪个用户状态
- 来源是卡片还是后台审核

### E3. 每日自动对账

新增：
- `backend/domain/checkin/reconciliation-service.js`
- 定时触发入口（只针对自动打卡/状态闭环，不能碰每日内容/消息发送）

职责：
- 检查正式记录、正式裁定、用户快照是否一致
- 自动修复或输出报告

---

## 6. 实施顺序（严格执行）

1. 先建计划书（本文件）  
2. 建正式人工裁定事件层  
3. 改回算服务支持最终裁定  
4. 改卡片入口为正式命令  
5. 改后台审核入口为正式命令  
6. 改 overview 异常判定  
7. 跑历史迁移脚本  
8. 再做原因明细 / 审计 / 对账增强  

---

## 7. 每阶段交付物

### 阶段 A 交付物
- 新 repository
- 新 command service
- 回算能力升级
- 单元测试

### 阶段 B 交付物
- 卡片入口不再直改 user
- 后台审核统一走命令服务
- `/api/users/:id` 收口
- 前后端测试

### 阶段 C 交付物
- overview 只按最终正式结果判定
- `state_mismatch` 数量显著下降

### 阶段 D 交付物
- 历史手工改状态被补正为正式裁定
- 老数据迁移报告

### 阶段 E 交付物
- 更可解释的异常台账
- 操作审计
- 每日自动对账

---

## 8. 验收标准

### 8.1 卡片修改必须成为最终结果

验证标准：
- 卡片修改状态后，数据库中存在正式裁定事件
- 用户快照同步更新
- 前端实时同步更新
- overview 不再把这次卡片裁定判成 `state_mismatch`

### 8.2 后台审核与卡片裁定同级

验证标准：
- 后台审核写正式结果
- 卡片裁定写正式结果
- 两者都走同一回算链路

### 8.3 历史异常可收敛

验证标准：
- 跑迁移后，历史 `state_mismatch` 明显下降
- 新操作不再持续制造新的 `state_mismatch`

### 8.4 禁改边界不被突破

验证标准：
- 每日读经计划、圣徒日历、消息发送模块零改动

---

## 9. 重点风险

1. 老数据迁移可能把“用户当前状态”固化为正式裁定，需要审慎回放策略
2. 新命令层落地后，旧入口必须同步封死，否则仍会产生双写冲突
3. overview 判定切换后，需要同步更新测试口径
4. 前端卡片和后台台账必须共享同一语义，不能再各自解释

---

## 10. 当前执行策略

当前只完成：
- 计划落地

当前尚未开始：
- P0-A ~ P1 的代码实施

下一步按本计划执行时，必须遵守：
- 不改每日读经计划
- 不改圣徒日历
- 不改消息发送
- 每完成一个阶段，先验证再进入下一阶段
