# Review Report
- Date: 2025-11-25 14:57:42
- Reviewer: Codex
- Task: Scheduler/template UI fixes review
- Branch: feature/ui-improvements

## Scores
- Technical Quality: 62/100
- Strategic Alignment: 55/100
- Overall: 58/100 (需改进)

## Key Findings
1. **章节计算仍依赖当前日期而非聚会日期** – ackend/scheduler.js:107-135 仍旧用 calculateWeeksFromStart(now) 推导 {CHAPTER}，当通知在周二发送而聚会在周五时，周数保持 0，章节号不会推进，不能真正修复“本周/下周”错乱的问题。
2. **同日发送被强制跳到下一周** – ackend/scheduler.js:125-134 在 daysUntilMeeting <= 0 时一律加 7 天，导致周五上午发送的提醒会展示下周日期，与用户预期不符。
3. **meetingDay 自由输入与后端映射不兼容** – UI (rontend/src/views/MessageSender.vue:175-188) 允许任意字符串，后端映射 (ackend/scheduler.js:125-130) 只识别 “一…日”，不匹配时静默回退周五，造成 {DATE} 错误而 {WEEKDAY} 显示用户输入。
4. **编辑定时任务会直接污染列表数据** – rontend/src/composables/use-message-sender.js:272-311 在 openScheduleEditor 内直接复用 	ask.recipients 与 	ask.variables 引用，编辑/取消都会改变 scheduledMessages 中的对象，存在脏数据和意外保存风险。
5. **模板应用逻辑与新后台脱节** – rontend/src/composables/use-message-sender.js:77-90 仍用本地 weeklySchedule 和“今天日期”渲染 {CHAPTER}/{DATE}，而 UI 已移除“每周内容”输入，导致手工发送的内容永远停留在默认经卷，与后台真实发送不一致。
6. **配置仍持续写入 sentCount** – ackend/scheduler.js:262-267 每次发送都会持久化递增的 sentCount，虽然新的章节逻辑已不再使用它，既造成无谓 I/O 也会误导后续运维人员。

## Recommendation
- 修正 {CHAPTER} 为以“下次聚会日期”而非“当前时间”计算周次，并复用 calculateNextDate。
- 只在 daysUntilMeeting < 0 时滚动到下一周或根据当前时间与聚会时间对比。
- 将 meetingDay 字段改为下拉输入或在保存时将 "周五"、"5" 等归一化。
- 深拷贝 ecipients/ariables 后再赋值给 scheduleForm，避免未保存改动污染。
- 在前端模板应用中移除本地章节/日期替换或与后端逻辑保持一致，让用户看见真实发送内容。
- 若章节逻辑完全基于 startDate，移除 sentCount 的写入，或者在 UI 中解释其作用。
