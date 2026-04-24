# AGENTS.md — 本地冻结模块补充规则

## 默认冻结模块
以下模块默认禁止触碰，除非用户在当前对话中明确授权：

- 每日读经计划
- 圣徒日历 / 属灵书籍
- 消息发送

## 受保护路径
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

## 执行要求
- 普通任务默认不得修改上述路径
- 如任务必须涉及上述路径，必须先得到用户明确授权
- CI 通过 `npm run guard:frozen-modules` 做路径级保护
