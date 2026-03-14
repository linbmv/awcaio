# 验证报告：self-report-auto-promotion

时间：2026-03-14 00:41:57 +0800

## 1. 变更目标
1. 把“普通用户自报读经完成后自动升级为读经用户”插入统一自动打卡检测链路。
2. 严格限制自动升级只对 `self-report` 生效，`proxy` / 代打卡不自动建人。
3. 自动升级成功后同步刷新当前批次共享 `userMap` 与 WhatsApp 运行时映射，避免后续消息和运行中关联滞后。

## 2. 本次改动范围
- 检测编排：`backend/checkin-detector.js`
- 仓储暴露：`backend/local-db.js`
- 批量自动打卡：`backend/auto-checkin-service.js`
- 实时 WhatsApp 入口：`api/whatsapp-enhanced.js`
- 手动检测入口：`api/whatsapp-api.js`
- 检测器测试：`tests/backend/db/checkin-detector.test.js`
- 批量链路测试：`tests/backend/whatsapp/auto-checkin-service.test.js`

## 3. 关键实现确认
1. `backend/checkin-detector.js`
   - `detectAndSave()` 在进入 `ingestWhatsAppCheckinEvent()` 前增加发送者 JID 观测记录与 self-report 自动升级编排。
   - 新增 `maybeAutoPromoteSelfCheckin()`，仅在 `event.mode === 'self'`、未命中旧用户、存在有效 sender JID 时触发。
   - 自动升级后会把新用户补写回共享 `userMap`，保证同一批次后续消息直接命中。
2. `backend/local-db.js`
   - 继续复用既有 `createOrPromoteDevotionalUser()` 作为唯一升格入口，不新增第二套建人逻辑。
   - 把 `upsertUserJid()` / `listUserJids()` 暴露到 `db` 对象上，便于统一检测链路复用发送者观测缓存。
3. `backend/auto-checkin-service.js` / `api/whatsapp-enhanced.js` / `api/whatsapp-api.js`
   - 三条入口统一通过 `detectAndSave(..., options)` 透传 `onAutoPromote`。
   - 自动升级成功后统一调用 `linkReadingUser(...)`，刷新 WhatsApp 运行时映射。
4. 自动升级证据
   - 优先复用群成员快照与发送者 JID 观测作为证据来源。
   - 升级来源固定写为 `self-checkin-auto`，标记者固定写为 `auto-checkin`。

## 4. 本地验证执行结果

### 4.1 检测器定向测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/checkin-detector.test.js`

结果：通过。
- 1 个测试套件通过，23 个测试全部通过。
- 新增覆盖点：
  - self-report 未命中旧用户时自动升级为读经用户；
  - proxy 代打卡不自动升级陌生用户；
  - 自动升级后补写共享 `userMap`，同一发送者后续消息同批次直接命中。

### 4.2 批量自动打卡链路测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/whatsapp/auto-checkin-service.test.js`

结果：通过。
- 1 个测试套件通过，5 个测试全部通过。
- 新增覆盖点：
  - `processGroupIncrementalMessages()` 在自动升级成功后会调用 `linkReadingUser(...)` 刷新 WhatsApp 内存映射。

### 4.3 路由回归测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/api/checkin-routes.int.test.js`

结果：通过。
- 1 个测试套件通过，17 个测试全部通过。
- 说明：自动升级改动未破坏既有群成员读取、同步与手工标记读经用户链路。

### 4.4 仓储回归测试
命令：
`npm --prefix "C:/Users/LinHome/Documents/Github/awcaio" run test:backend -- tests/backend/db/local-db.test.js`

结果：通过。
- 1 个测试套件通过，13 个测试全部通过。
- 说明：新增 `db.upsertUserJid()` / `db.listUserJids()` 暴露后，既有仓储行为未回归。

## 5. 风险与备注
- 本轮只完成“self-report 自动升级”闭环，尚未进入：
  - 历史消息自动标记；
  - 统计报告只 @ 未报告读经用户；
  - 前端“群成员管理”工作台。
- 当前自动升级严格依赖 self-report 语义；proxy / 模糊代报路径仍只记记录，不自动创建读经用户。
- 现有检测测试中仍会输出既有模糊匹配 `console.warn`，但不影响本轮测试通过与自动升级结论。

## 6. 结论
本轮目标已完成：普通用户在监控群内自报“读经完成”后，会在统一自动打卡检测链路中自动升级为读经用户；proxy 代打卡不会误升级；当前批次共享 `userMap` 与 WhatsApp 运行时映射都会同步刷新。相关定向测试与回归测试均已本地通过，可以继续进入下一阶段的“历史自动标记 / 统计提醒口径改造 / 前端群成员管理”工作。