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

## 统计消息 @mention 准则
- 统计消息中的真实 @ 必须走 WhatsApp `mentions` / `mentionedJids` 数组，不能只依赖文本 `@姓名` 或 `@号码`。
- 统计发送链路若涉及提醒未读用户，必须保留 `mentionJid` 到最终 `sendMessage(..., mentionedJids)` 的传递。
- JID 与 LID 都是合法 mention 目标：群成员实际身份是 `@lid` 时应使用 LID；是 `@s.whatsapp.net` 时使用传统 JID。
- 若修改统计生成或发送链路，必须补充或保留回归测试，证明可 mention 用户会进入 `mentions` 数组，文本 @ 用户不会被伪装成真实 mention。
- 该准则默认生效，不需要用户在每次相关任务中重复提醒；但仍受安全、隐私、授权与冻结模块规则约束。
