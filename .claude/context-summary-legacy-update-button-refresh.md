# 项目上下文摘要（legacy-update-button-refresh）
生成时间：2026-03-11 23:08:00 +0800

## 1. 相似实现分析
- **实现1**: [frontend/src/App.vue:38-45](frontend/src/App.vue#L38-L45)
  - 模式：旧首页按钮直接触发 `runUpdateWorkflow()`
  - 可复用：保留现有按钮与 `updateLoading` 状态
  - 需注意：旧逻辑仍走 `/api/audit-checkins`，且未传 `groupId`

- **实现2**: [frontend/src/components/ReportSummaryPanel.vue:236-243](frontend/src/components/ReportSummaryPanel.vue#L236-L243)
  - 模式：页面容器调用 composable 的 `refreshGroup(groupId)`
  - 可复用：成功/失败提示与单群刷新入口语义
  - 需注意：必须显式携带 `groupId`

- **实现3**: [frontend/src/composables/use-report-operations.js:143-176](frontend/src/composables/use-report-operations.js#L143-L176)
  - 模式：调用 `/api/whatsapp/auto-checkin/refresh-group` 闭环接口
  - 可复用：自动连接、增量拉消息、自动识别后再回刷页面
  - 需注意：失败时优先透传后端 message/error

## 2. 项目约定
- **命名约定**: 使用 `resolve*`、`refresh*`、`run*` 风格
- **文件组织**: 页面入口逻辑放在 `frontend/src/App.vue`，API 入口收口在 `frontend/src/services/api.js`
- **代码风格**: Vue 组合式 API、ESM、2 空格缩进、简体中文提示

## 3. 可复用组件清单
- `frontend/src/services/api.js`: API 封装与鉴权头生成
- `frontend/src/App.vue`: 旧首页更新按钮与统计文本刷新
- `frontend/src/composables/use-report-operations.js`: 新 report workbench 刷新闭环
- `api/whatsapp-api.js`: `/api/whatsapp/auto-checkin/refresh-group`
- `backend/auto-checkin-service.js`: `processGroupIncrementalMessages(groupId, options)`

## 4. 测试策略
- **测试框架**: 后端 Jest，前端 Vitest
- **参考文件**:
  - `tests/backend/api/checkin-routes.int.test.js`
  - `frontend/src/composables/use-report-operations.test.js`
- **验证方式**:
  - 运行后端打卡路由集成测试
  - 运行前端相关单测与完整前端测试
  - 运行根测试与前端构建，确保旧首页与新运营台共存不报错

## 5. 依赖和集成点
- **依赖来源**: `GET /api/whatsapp/auto-checkin/config` 提供 `monitoredGroups`
- **主闭环接口**: `POST /api/whatsapp/auto-checkin/refresh-group`
- **统计刷新接口**: `GET /api/statistics`
- **失败根因**: `POST /api/audit-checkins` 现已强制要求 `groupId`

## 6. 技术选型理由
- 不再让旧首页继续拼装“审核 + 自动修复”逻辑，直接复用已经存在的新闭环接口
- 统一通过自动打卡配置推导默认 `groupId`，避免旧页面缺失群组上下文
- 统计文本仍复用 `/api/statistics`，最小化改动

## 7. 关键风险点
- 若自动打卡配置里没有 `monitoredGroups`，旧首页“更新”仍无法执行，需要明确提示
- 若 WhatsApp 处于 `qr_ready` 或 `connecting`，后端会返回明确 message，前端需直接展示
- 旧首页仍是全局统计文本，不是多群组运营台详情页，不能混淆两者语义
