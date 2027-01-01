# messageVersion 历史时代算法对照（双模复核第五轮 N-P0-3 证据）

以下片段由 `git show <commit>:backend/routes/muse.js` 原文提取，供审查核对当前 `evaluateMessageEvents` 中 era1/era2/era3 候选重算是否忠实原实现。当前 era4 在 era3 基础上增加 unresolvedMemberRefs 集合绑定。

## era1 — 127bd49 fix(muse): Astra补审整改第三阶段处置/发送门 P0x7+P1x6+P2

edited/revoked 定义原文：
```js
        const edited = messageKey ? editedMessageIds.has(messageKey) : false;
        const messageVersion = createHash('sha256').update(JSON.stringify({
          textHash: createHash('sha256').update(text).digest('hex'),
        const revoked = messageKey ? revokedMessageIds.has(messageKey) : false;
        const hasFailure = Boolean(inboxItem)
```
messageVersion 原文：
```js
        const messageVersion = createHash('sha256').update(JSON.stringify({
          textHash: createHash('sha256').update(text).digest('hex'),
          edited, revoked,
          // 分类/待审存在性不入摘要：管理员清除待审条目是处置的
          // 正常后续，不应使处置失效；入账结果变化由记录计数捕获。
          recordCount: linkedRecords.length,
          appliedRecordCount: appliedRecords.length,
          lockedRecordCount: lockedRecords.length,
          parsedDate: parsedDateRaw, parsedDays: parsedDaysRaw ?? null,
          memberUserIds,
        })).digest('hex').slice(0, 32);
        const eventProbe = { classification, revoked, messageVersion };
        const eventDispositions = dispositionsByEventId.get(eventId) || [];
        const validTerminal = eventDispositions.filter(entry =>
          dispositionMatchesEvent(entry, eventProbe));
        // handled 口径：无成员事件级处置；有成员时每位成员都须有
```

## era2 — b91a548 fix(muse): 双模复核第二轮整改 成员集合/旧账本三段键/stale阻塞/claim串行锁 P0全修+P1全修

edited/revoked 定义原文：
```js
        const edited = messageKey ? editedMessageIds.has(messageKey) : false;
        const messageVersion = computeMessageVersion({
          text, edited, revoked,
        const revoked = messageKey ? revokedMessageIds.has(messageKey) : false;
        const hasFailure = Boolean(inboxItem)
```
messageVersion 原文：
```js
        const messageVersion = computeMessageVersion({
          text, edited, revoked,
          records: linkedRecords.map(record => [
            record.userId ?? null, record.days ?? null, record.date ?? null,
            Boolean(record.locked), Boolean(record.needsAdminReview),
          ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
          parsedDate: parsedDateRaw, parsedDays: parsedDaysRaw ?? null,
          memberUserIds, unresolvedMemberCount,
        });
        const eventProbe = {
          classification, revoked, edited, messageVersion, memberUserIds,
        };
        const eventDispositions = dispositionsByEventId.get(eventId) || [];
        const validTerminal = eventDispositions.filter(entry =>
          dispositionMatchesEvent(entry, eventProbe));
        // handled 口径（C-P0-4）：逐人终态必须精确成员匹配，
```

## era3 — d90088f fix(muse): 双模复核第三轮整改 逐成员stale/凭证完整性/claim原子/逐个确认 P0全修+P1全修

edited/revoked 定义原文：
```js
        const edited = (messageKey ? editedMessageIds.has(messageKey) : false)
          || message.raw?.edited === true || message.edited === true;
        const revokedEffective = revoked
        const revoked = messageKey ? revokedMessageIds.has(messageKey) : false;
        const hasFailure = Boolean(inboxItem)
        const revokedEffective = revoked
          || message.raw?.revoked === true || message.revoked === true;
        const messageVersion = computeMessageVersion({
```
messageVersion 原文：
```js
        const messageVersion = computeMessageVersion({
          text, edited, revoked: revokedEffective,
          records: linkedRecords.map(record => [
            record.userId ?? null, record.days ?? null, record.date ?? null,
            Boolean(record.locked), Boolean(record.needsAdminReview),
          ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
          parsedDate: parsedDateRaw, parsedDays: parsedDaysRaw ?? null,
          memberUserIds, unresolvedMemberCount,
        });
        // 旧版无盐版本重算（P0-8 存量兼容比对用，不对外输出）。
        const legacyMessageVersion = createHash('sha256').update(JSON.stringify({
          textHash,
          edited, revoked: revokedEffective,
          recordCount: linkedRecords.length,
          appliedRecordCount: appliedRecords.length,
          lockedRecordCount: lockedRecords.length,
```

## 语义差异小结

- era1：无盐 sha256，输入 textHash/审计 edited/revoked/记录计数/parsedDate/parsedDays/era1 成员（发送者恒入集）。
- era2：HMAC，输入 text/审计 edited/revoked/记录元组/parsedDate/parsedDays/era2 成员/unresolvedMemberCount（只绑数量）。
- era3：HMAC，edited/revokedEffective 含 raw 标记，其余同 era2（era3 成员推导）。
- era4（当前）：同 era3 并增加 unresolvedMemberRefs 集合；新写入 boundMessageVersionEra=4。
- 跨时代不降级：raw 编辑/撤回出现时 era1/era2 候选命中不认；有未解析成员时 era<4 候选须处置带当前 ref。

## golden 向量（第六轮 N-P0-3、第七轮独立生成依据）

`tests/fixtures/message-version-golden.json` 由
`scripts/generate-message-version-golden.mjs` 生成：脚本
分别 `git worktree` 检出 `127bd49`、`b91a548`、`d90088f`，
在各时代实际 `buildMuseRouter` 上以同一合成 fixture
（base/自称 self/raw 编辑 rawedit/非空记录 records/部分
成员 members 五组）调 `GET /api/muse/message-events`，
取返回的 `messageVersion` 固定入仓。重跑
`node scripts/generate-message-version-golden.mjs --write`
应逐字复现（第七轮实跑：既有三组向量与第六轮固定值逐字
一致，新增 records/members 两组）。当前测试逐时代指定
`boundMessageVersionEra=1/2/3` 绑定，强制命中对应时代
候选（era2/era3 向量值相同组亦靠指定时代区分候选）；
rawedit 组 era1/era2 被 raw 编辑保护拒绝、era3 命中。
显式绑定时代同样执行 raw/ref 保护，不绕过。
