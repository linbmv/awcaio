# AWCAIO 运维手册（Tina 冷启动接手标准）

> 本手册随仓维护，目标：新接手的 Tina 或助理只读本手册与仓库，即可冷启动
> 接管 AWCAIO 日常运维，不依赖任何个人的聊天记忆。规矩沉进系统与仓库；
> 与林宏最新明确指示冲突时，以林宏指示为准并回写本手册。

## 1. 权责：Tina 主权，助理受限执行

- **Tina 是主权者与裁判**：持有宪章、家规、授权账本与最终裁判权；
  资料主库归 Tina，助理只持工作副本。
- **助理**（Muse、pi、各类模型、church 域等）经 grant 受限执行：
  巡查、对账、天数明确的修正、部署施工。执行范围以 grant 与本手册的
  standing 授权为准。
- **含糊与宪章级事项上报 Tina / 林宏**：天数含糊、授权边界不清、
  涉及宪章/家规/红线的决定，助理不得自行裁定。
- **助理不得自批**：自己申请的处置、发送、部署不得自己批准；
  批准依据必须能在处置账本中查到（见 §5）。
- **助理不得直连家人私域**：不绕过 Tina 直接联系家人私域账号、
  不取用 grant 之外的家人资料。
- 每笔人工处置在账本记录**执行助理（handledBy，服务端按 Token 身份
  派生）与批准依据（approvalBasis）**，事后可审计、可追责、可移交。

## 2. 天数公式（唯一口径）

- 每日 **04:05**（Asia/Shanghai）重置：未读天数 **+1**，业务日以
  04:05 切分（04:05 前的消息属前一业务日）。
- **重置后未读 − 完成天数 = 当前未读**；归零才计已读。
- 带明确日期的补读按天数冲减、不计当日已读；含糊日期进待审，
  不得猜测入账。
- 撤回重发以重发为准，发后编辑以编辑后为准，旧消息不重复入账。
- 提任何修正前，先写含重置的完整算式（如 `未读6−5=1`），对得上
  就不提修正。

## 3. 对账流程（message-events 先行）

发送任何统计前，必须先对账，不许只看后台内部账：

1. 先调 `GET /api/muse/capabilities` 确认服务端实际能力与 Token 范围，
   不凭记忆假设权限；不绕过 403/409/503。
2. `GET /api/muse/message-events?groupId=<群>&date=<业务日>`：
   该群该业务日服务器实际收到的每条消息与入账/审计关联分类。
   回元数据（不透明 `eventId`、分类、时间、姓名、处置状态），
   绝不回手机号、JID/LID、原始 messageId；唯一原文出口是未处置
   待审条目的最小片段 `snippet`（§5，已启用、掩码、留审计）。
3. 看 `summary.gate.balanced`：`true` 要求
   `unhandledUnrecorded=0`（未入账条目须已入账或已处置落库）、
   覆盖完整（未截断、数据源无故障、在流水保留期 7 个业务日内）。
   `balanced=false` 不得发送，先处置或排查。
4. 分类口径：`recorded` 已入账；`recorded_partial` 部分入账带待审；
   `recorded_locked` 锁定/待审记录；`pending_review` /
   `pending_no_keyword` 待审；`unrecorded_*` 未入账；
   `revoked` 撤回汇报；`duplicate` 重复（须有同用户当日已入账佐证）；
   `non_report` 非汇报。除 `recorded`/`duplicate`/`non_report` 外
   均为挡 gate 的未入账家族，已处置（`handled=true`）后不再挡。
5. 三组（东/北/西）各自独立对账、独立 gate，不串组；一组的未处置
   条目不挡另一组发送，反之亦然。
6. 消息流水保留 7 个业务日、审计保留 7 天（UTC 文件 8 个覆盖边界）；
   超出保留期的日期 `coverage.complete=false`，不得据此报 balanced。
   未收到服务器的消息不在对账列内——对账 balanced 不等于独立验证
   WhatsApp 原文无误。

## 4. 每日节奏：04:10 自愈、22:30 预检、23:35 发送

### 04:10 核心消息断线自愈（方案 B 第一项）

1. 查 `GET /api/muse/daily-message/status`。
2. 普通临时断线且核心消息（每日读经计划/圣徒日历）未发时，先查
   WhatsApp 日志排除 401/403/440/conflict/qr_ready，再 reconnect。
3. 复核 `ready_for_send` 且 `resendEligible=true` 后补发缺失消息，
   事后简报。投递不确定不自动重试。

### 22:30 只读对账预检

1. 对西区跑 message-events 对账（§3），核实际报告人数与后台入账人数。
2. 有未入账未处置条目：按 §5 处置（天数明确直接修正落库）或上报；
   异常才告警，无异常静默。
3. 东/北区只做只读巡查，不发送、不处置（除非林宏明确授权）。

### 23:35 西区统计发送（方案 B 第二项）

依次核对，任一异议停发排查，绝不因人数接近就发：

1. message-events `gate.balanced=true`（实际人数与入账/处置对上）；
2. `GET /api/muse/statistics/readiness?groupId=<西区>` 的 `ready=true`：
   WhatsApp `ready_for_send`、当日重置完成、无关键字待处理为 0、
   一致性异常为空、预览非空且快照新鲜；
3. 用当次最新 `previewHash` 调
   `POST /api/muse/statistics/send {groupId, previewHash, dataRevision}`，
   仅发西区（`dataRevision` 取 readiness 返回值，建议必带；
   `previewHash` 本身已绑定该修订版本）。服务端会再次校验当日
   对账：存在未入账未处置、stale 已改状态处置
   （`staleStateAppliedBlocking`，逐成员逐条判定、他人已处置
   不掩盖）、未终态已执行处置（`pendingExecutedBlocking`，
   如 `audit_pending` 后编辑成闲聊）或成员身份未解析阻塞
   （`identityUncertainBlocking`）条目返回
   `409 MUSE_SEND_BLOCKED_UNRECORDED`；对账不可用/覆盖不完整返回
   `503 MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE`（fail-closed）。
   已处置条目不挡。预览/对账/发送须同一数据修订版本
   （`dataRevision`，覆盖消息/编辑撤回/入账/处置/重置/成员
   状态）：处置或数据变化后必须重取 readiness，沿用旧
   `previewHash`/`dataRevision` 返回
   `409 MUSE_STATS_REVISION_CHANGED`。发送 claim 后、实际发送前
   服务端再复核一轮；该复核失败会把当日发送 claim 锁为
   `failed_manual_review`，确认未发出后须人工清理发送账本
   再重发，不得自动重试。
4. 发送结果不确定（409/503/超时）不自动重试、不换 hash 重试，
   人工核对后简报。说停发必须真停用定时任务并回读确认，
   口头说停不算停。

## 5. 未入账处置落库

### 原则

- 未入账不静默丢弃：进待审或由处置账本关联原条目，gate 以账本为准。
- 天数明确：直接修正并落库，事后简报算式；天数含糊：上报
  Tina/林宏确认，不得猜。
- 处置后以账本为据：`message-events` 显示 `handled` 与处置详情，
  gate 把已处置计为已处理。

### 接口

`POST /api/muse/message-events/dispositions`
（muse Token 门禁：`allowReadingStateWrite` + 群范围，与 reading-state
写接口同级；`handledBy` 服务端按 Token 派生，客户端不得自报。）

| 字段 | 说明 |
|---|---|
| `groupId` / `date` | 群与业务日（YYYY-MM-DD） |
| `eventId` | message-events 返回的不透明标识 `msg:<16位十六进制>`，原条目关联键 |
| `userId` | 修正对象（带 action 或 registerOnly/registered 必填，且须属该群） |
| `action` / `payload` | `mark_read`、`set_unread_days`（payload `{unreadDays:0..30}`）、`freeze_user`、`unfreeze_user` |
| `correctionDays` | 修正天数 0..30（corrected/registered 必填） |
| `formula` / `formulaText` | 结构化算式 `{previousUnreadDays, completedDays, nextUnreadDays, kind}`（kind：`backfill` 补读冲减 / `today_read` 当日已读完成 1 / `adjustment` 旧修正冲销回升），或等价文本 `未读6−5=1`；服务端计算生成 canonical 算式并校验 payload 一致，执行时复核当前未读等于修正前，过期 `409 MUSE_DISPOSITION_STATE_CHANGED`。冻结/解冻独立语义不带算式 |
| `reason` | 处置原因（必填，≤200 字） |
| `approvalBasis` | `standing_authorization`（standing 授权）/ `admin_approved`（林宏批准）/ `designated_handler`（专人处理口径） |
| `approvalNote` | 批准依据补充说明。`admin_approved` 新写入须至少 4 字且结构化注明「批准人：X；出处：Y」，批准人与经办人（Token 身份）分离，操作员 Token 须具 `allowAdminApprovalProxy` 代录授权（仅 role=admin 管理员本人默认放行，muse Token 无 scope 不默认放行），解析结果落 `approvalProxy` 绑定本处置（含 scope 成员/事件/来源/净额）；说明可结构化写明「成员：X；来源：Y；净额：N」，写明须与实际处置逐项一致（不一致 `409 MUSE_ADMIN_APPROVAL_SCOPE_MISMATCH`），同一批准出处不得跨成员复用（`409 MUSE_ADMIN_APPROVAL_SCOPE_REUSED`）；历史严格同参终态重交/finalize 按旧契约受理（短说明不死锁，异 ref 历史条目不产生豁免），新建/改参/supersede 新执行适用新校验。字段不全的存量 `admin_approved` 不产生解除效力 |
| `registerOnly` | `true` 只登记审计不改状态（补登记已人工修正条目），不得带 action |
| `dispositionType` | `corrected` / `dismissed` / `no_action` / `registered`（可由 action/registerOnly 推导时省略） |
| `memberConfirmation` | 原事件成员未识别时必填 `true` 且须 `admin_approved`；成员已识别时修正目标必须在事件 `memberUserIds` 内，多人汇报逐人处置齐全才解除阻塞 |
| `unresolvedMemberRef` | 未解析成员逐个确认：事件 `unresolvedMemberRefs` 中的不透明 ref，多个未解析成员时必填指明确认哪一个，一条确认只解除一个；只有一个时可省略自动绑定 |
| `linkedDispositionId` | adjustment 冲销/管理员 `no_action` 核对关联的旧处置 id；冲销来源须为已执行天数扣减修正，冲销量不得超过来源剩余可冲销量 |

语义与错误码：

- 处置前服务端复核对账：条目不存在 `404 MUSE_DISPOSITION_EVENT_NOT_FOUND`；
  分类无需处置（如闲聊）`409 MUSE_DISPOSITION_NOT_REQUIRED`；
  对账覆盖不完整 `503 MUSE_DISPOSITION_UNAVAILABLE`（不登记）。
- **幂等与并发**：claim 以 nonce+执行版本认所有权，只有所有者
  执行状态变更，状态提交事务内复核所有权与当前值，过期执行者
  提交被拒。同条目同参数重复提交返回既有处置
  （`idempotent:true`），不重复改状态；他人处置执行中一律
  `409 MUSE_DISPOSITION_IN_PROGRESS`。
- **版本绑定**：处置绑定 HMAC 消息版本（密钥在
  `DATA_DIR/muse-message-version-secret`，600 权限；丢失/轮换会
  使已绑定处置 stale、gate fail-closed，须重新处置；也可经
  `MUSE_MESSAGE_VERSION_SECRET` 环境变量注入）。编辑/撤回/入账
  结果变化后旧处置 `stale=true` 失效；其中已改状态的处置
  （`staleStateAppliedBlocking`）独立阻塞 gate，即使事件已编辑
  成闲聊 `non_report` 也不放行，直至 adjustment 冲销或管理员
  `no_action` 核对（须引用该 stale 条目）解除；stale 同参重交
  只返回幂等零执行、不再扣减，普通 backfill 不得借 stale 豁免
  已入账/分类复核。部分冲销不解除整笔 stale：累计冲销达到来源
  扣减量才解除，剩余量可续冲（引用原修正 id）或管理员
  `no_action` 核对保留；普通非管理员 corrected supersede 不解除，
  管理员批准的 corrected 才算净额核对。原事件完全消失的已执行
  处置仍挡 gate（`orphanExecutedBlocking`），以管理员 `no_action`
  或 adjustment 引用该处置 id 解除。HMAC 切换前的旧版绑定版本
  按各历史时代算法与成员推导语义兼容比对，同参重交时迁移绑定
  到当前版本，不整批变 stale。冲销用 `kind=adjustment` 且须关联旧修正（supersede
  stale 已改状态终态，或 `linkedDispositionId` 指向同事件同
  成员已改状态处置），无关联返回
  `409 MUSE_DISPOSITION_ADJUSTMENT_UNLINKED`，来源合法但冲销量超过剩余可冲量返回 `409 MUSE_DISPOSITION_ADJUSTMENT_QUOTA_EXCEEDED`；一笔 adjustment
  金额只归属 `linkedDispositionId` 指向的来源（无 linked 的
  存量归属 supersedes），不得双覆盖两个扣减；非管理员
  adjustment 续冲资格统一口径（第九轮 P1-N2）：只限来源已在
  history 的 stale 残留链、来源本身为当前 stale 终态、管理员
  部分 adjustment 已冲一部分后的剩余量、或 orphan 解除；
  直接冲销当前有效终态须管理员批准（拒绝码
  `MUSE_DISPOSITION_ADJUSTMENT_REQUIRES_ADMIN`）；来源扣减量以实际状态差为准
  （gate 阈值与冲销上限同口径），足额冲销可解除。事件消失
  的 orphan 解除只在对账覆盖完整时受理（覆盖不完整时查不到
  不等于消失）；`backfill`/
  `today_read` 零天修正拒绝（零天用 `no_action`）。
- **成员绑定**：成员集合只认审计/待审/入账/零余额决定/解析
  目标姓名证据，发送者不无条件入集（代打卡不得修发送者）；
  逐人终态必须精确成员匹配，无 `userId` 终态不通配多人事件，
  有成员或成员未解析时无 `userId` 处置返回
  `409 MUSE_DISPOSITION_MEMBER_REQUIRED`。修正目标不在事件成员
  集合返回 `409 MUSE_DISPOSITION_MEMBER_MISMATCH`；成员姓名/标识
  未解析标 `memberIdentityUncertain` 独立阻塞 gate，须管理员
  确认成员（`memberConfirmation=true` + `admin_approved` +
  `unresolvedMemberRef` 逐个确认）处置才解除；自报与代报混合
  时本人（「我」/发送者姓名）同样入成员集合；无稳定消息标识（`messageIdentityUncertain=true`）
  禁止终态处置 `409 MUSE_DISPOSITION_IDENTITY_UNCERTAIN`；该成员
  已正常入账返回 `409 MUSE_DISPOSITION_NOT_REQUIRED`，不得重复
  修正。registerOnly 同约束。零余额幂等忽略以处理时持久化的
  决定为准（审计 `details.idempotentIgnoredDecisions`：成员+
  当时余额+业务日+消息版本），gate 不按当前余额重推断；本口径
  上线前处理的消息无决定记录，gate fail-closed 须处置或重处理。
- **失败与改参**：状态修正失败记 `failed`、不计入 gate，可同参数
  重试（执行前复核版本/分类/入账/成员），也可改参 supersede
  （旧记录进 `history`，每次执行尝试记 `attempts`）。
- **执行不确定**：执行意图先持久化（`state_executing`），状态
  事件 id 按 dispositionId 确定化去重。崩溃/落账失败后接管前先
  核实执行凭证：查到凭证只 finalize 不重放（消息已编辑也可
  补审计落终态，随后 stale 独立阻塞）；证明未执行才可重执行，
  且重执行前复核分类/入账/成员/当前状态。双路凭证查询为空
  本身不证明未执行：只有执行意图标记原子凭证（状态+确定化
  事件 `disp-state:`+确定化审计 `disp-state-audit:` 同事务、
  `disp-` 审计豁免 5000 条裁剪）时空结果才算未执行证明，
  其余一律无法证明、不得按余额相等推断；状态命令处置无事务
  协调器时 fail-closed 不执行，不走分步回退。无法证明返回
  `409 MUSE_DISPOSITION_EXECUTION_UNCERTAIN`，禁止自动重放与
  改参接管，先人工核对状态与审计。处置执行全程按群串行锁
  （单进程前提，多进程部署须改跨进程锁）。
- **审计**：处置审计 id 按 dispositionId 确定化去重；审计未确认
  持久化 `audit_pending` 并返回 `503 MUSE_DISPOSITION_AUDIT_PENDING`，
  不进终态，同参重试补写/查回后 finalize。
  `registerOnly`/`dismissed`/`no_action` 未执行状态命令，
  `stateApplied=false`，以 `executionStage` 区分阶段。原事件
  已消失/撤回时同参重试仍可补审计 finalize。
- **处置后发送**：处置落库后必须重取 readiness/previewHash 再
  发送统计，不沿用处置前 hash。
- 账本按群分区落 `DATA_DIR/muse-message-dispositions.<群哈希>.json`
  （600 权限，保留 365 天独立定时清理，主记录与 history 分别到期，
  时间损坏记录隔离 `quarantined` 待人工核对）；单区损坏只
  fail-closed 本区。旧全群账本 `muse-message-dispositions.json`
  只读兼容合并（已登记处置继续有效），启动时一次性迁移各群
  条目入分区并落迁移标记、旧文件保留；迁移后旧文件损坏不再
  跨群阻断。旧三段键与分区键双键并存时双终态独立阻塞，
  不得互相遮蔽。
- `registerOnly` 供部署后补登记部署前已人工修正的条目：只登记
  算式/原因/批准依据，不再改状态，登记后逐成员核对放行。
  旧补登记兼容分层：强兼容只认旧三段键迁移、无版本、
  `stateApplied=true` 的顶层条目，只覆盖其自身成员（无
  userId 登记只认 fingerprint 以当前恰单成员重算命中的
  归属证明，无证明不覆盖、须管理员逐成员确认受控恢复；零成员不归属；当前分类已
  recorded/duplicate 时不再匹配，防与自动入账叠加被掩盖；
  `parse:unknown` 未知目标归属不明，旧登记一律不解除，
  只认逐 ref 管理员确认终态；有 userId 登记须在当前成员
  集合内，零已识别成员不冒充归属），事件消失 orphan 豁免
  只认强兼容。弱兼容恢复其他无版本历史形态
  （`stateApplied=false`/缺失、非旧三段键）：批准完整
  （admin 结构完整或 designated_handler 带经办人+说明）、
  扣减可证、当前分类与原分类一致或审计缺失漂移
  non_report 时只认自身成员（漂移另一阻塞类不沿用，须新
  处置受控恢复；无 userId 同样不覆盖），不享 orphan 豁免、
  不解除 `parse:unknown`。存量盘点用只读脱敏脚本
  `scripts/muse-legacy-inventory.mjs`（只出计数/字段形态，
  可 `--date=` 限定业务日，任何人可在数据副本独立重跑）。
  新写入 registerOnly 带版本绑定不享旧兼容、不得整表豁免
  多人/未解析核对。
- **正文提取契约**：mapper 递归解包全部受支持容器（任意
  嵌套组合）后提取文本、媒体 caption、按钮/列表/模板文案、
  位置名称/地址、联系人/投票/商品文本为正文落流水。提取
  三分：有正文正常落流水；已知类型正文字段确为空（无
  caption 照片、纯位置等）真无正文不落流水，gate 对存量
  同类空正文流水不整日误挡；未知包装/类型无法证明无正文，
  落 `unrecognizedMessage` 标记流水判阻塞待人工处置，
  不静默丢弃，标记保存失败重试后上抛 fail-closed 不静默
  继续。正文字段全部提取拼接（联系人数组、发票备注、订单
  留言、多字段不只取首个）；字段存在但类型不可解释、仅
  元数据载荷判 unrecognized 不冒充无正文。系统事件
  （带 `messageStubType` 的 stub、撤回 protocol、投票更新、
  deviceSent 自身发送）不产生阻塞标记；空载荷无 stub 标记
  无法证明无正文，同样落标记。未知载荷键与正文并存、投票
  options 非数组判 unrecognized。标记保存失败除上抛外落
  `DATA_DIR/unrecognized-marker-failures.jsonl` 持久证据，
  gate 同群同日判流水不可用阻塞，人工核对后删行解除；
  同批后续消息不因一条失败丢失。编辑成未知包装落带载荷
  摘要的唯一标记（每次未知编辑可区分、绑定原业务日）；
  编辑成已知无正文按正文移除走撤销语义，编辑行以空正文+
  已知类型+edited 标记更新原流水（保留原时间戳，gate 与
  mapper 共用已知叶类型闭集，编辑为空的文本/协议类型不
  整日阻塞），旧记录撤销重算；编辑流水保存失败重试后上抛
  `EDIT_MESSAGE_SAVE_FAILED`、编排器不执行不静默不一致；
  编辑带载荷摘要+上游时间，仓储（SQLite/JSON 同口径）拒绝
  旧编辑重放覆盖新编辑。普通消息实时入库失败同样重试
  3 次后落同源持久证据（`message_save_failed`，绑定群+
  消息业务日）并上抛 `MESSAGE_SAVE_FAILED`、编排器不
  执行，gate 同群同日阻塞，不得只记日志静默吞掉。fetch
  历史补入的协议编辑递归提取原消息 ID（包装内编辑
  亦然）并绑原业务日：仓储流水原行时间为准，同批原
  消息时间不得覆盖、只在无仓储原行且为有限正数有效
  时间戳时采用，marker 时间戳取原行时间，gate 原日
  阻塞、编辑日不误挡；原行查不到、同 ID 时间跨业务日
  冲突或任一来源时间缺失/异常（合成回退时间不算已
  确认原日；Long 形态 low/high 须为有符号 32 位整数，
  超范围/带小数或 toNumber 返回非数值一律异常，不得
  截断冒充合法时间；对象同时带 low/high 任一字段与
  toNumber 时先验字段、字段非法不得经 toNumber 返回
  正常时间绕过，字段合法时 toNumber 须与字段换算
  一致、不一致亦异常；无 low/high 字段的纯 toNumber
  形态结果先验类型/有限/为正，异常判无效不抛错）时
  marker 带 `originalDayUnknown` 并
  落持久证据 `fetch_edit_original_day_unknown`（幂等、
  记原消息 ID/编辑时间供人工核对），因原日未知 gate 对
  该群任何查询日阻塞，人工核对后删证据行解除，不得只
  阻塞编辑日。records 结构校验相关性与下游
  `expandRecordCoverageDates` 同语义：覆盖终点为记录
  日期（`dateSource=timestamp` 时为时间戳业务日），自
  终点向前覆盖 `days` 天、不向未来覆盖；记录日期等于
  目标日直接相关，`days` 存在但非正整数（小数/负数/
  非数值）按可能相关处理（不默认 1、不产生零天区间，
  终点不早于目标日者阻塞，终点明确早于目标日者按方向
  语义不覆盖），窗口外正常历史无效记录仍不阻塞。
- **零余额逐行对应**：决定 `rowKey` 为行内容摘要+出现序，
  审计 results 带同 rowKey 的忽略行；gate 核对 rowKey 对应
  实际行、决定与忽略行/普通行按成员逐行身份一对一消费
  （忽略行是决定子集，剩余决定覆盖普通行；现行生产审计
  普通行恒带 line、忽略行带 rowKey+line，普通行带 rowKey
  精确匹配、带 line 按行摘要匹配；存量审计全部决定无
  rowKey 时按成员一对一计数兼容，混合形态不兼容；同一
  决定不得重复满足两行），自造 rowKey 不覆盖。
- **凭证与账本生命周期**：启动顺序迁移→账本清理→凭证清理；
  迁移失败/部分失败不启动清理，未迁入数据不被删改，修复
  旧文件重启后迁移成功才恢复清理，未迁移群读路径
  fail-closed。清理与 POST 同群执行锁互斥，分区群标识
  不可读时不取锁不清理。仍被非终态账本条目（含隔离条目
  history）引用的处置凭证不按自身时间删除；核实双空只在
  凭证保留窗内（intent 时间不得在未来）证明未执行，超窗/
  时间损坏一律 uncertain 不重放。
- **净额批准单一来源**：一份管理员 `no_action` 只覆盖
  `linkedDispositionId` 指向的来源（无 linked 才认
  supersedes），多来源残留须逐笔核对；管理员净额确认保留
  后（含管理员 corrected supersede 覆盖）非管理员不得续冲，
  反向修正须管理员批准（拒绝码
  `MUSE_DISPOSITION_ADMIN_NET_CONFIRMED`）；管理员部分
  adjustment 冲销不等于净额确认，剩余量仍可续冲。adjustment
  已冲销量以实际状态回升量为准，不按公式虚报。

### 独立证据复跑（非施工方，原始输出整份保存）

盘点、比对、golden 三项证据由非施工方在生产只读副本/
本仓重跑，原始输出整份保存为证据文件，不摘录计数、
不只报一行摘要；执行人、快照时间、脚本提交以环境变量
注入随输出记录：

```bash
# 1) 存量盘点全量 + 2026-12-31（原始 JSON 各一份）
INVENTORY_EXECUTOR=<执行人> SNAPSHOT_AT=<快照ISO时间> \
SCRIPT_COMMIT=$(git rev-parse HEAD) DATA_DIR=<生产数据只读副本> \
  node scripts/muse-legacy-inventory.mjs > inventory-full.json
INVENTORY_EXECUTOR=<执行人> SNAPSHOT_AT=<快照ISO时间> \
SCRIPT_COMMIT=$(git rev-parse HEAD) DATA_DIR=<生产数据只读副本> \
  node scripts/muse-legacy-inventory.mjs --date=2026-12-31 \
  > inventory-2026-12-31.json
# 须含 registerOnlyNoVersionNoUserId / byApprovalBasis /
# previousNextStateNull；NoUserId 非 0 时附管理员逐成员
# 确认受控恢复记录。

# 2) 第7项 eventId/detector 脱敏比对（GET 原始 JSON 只存
#    本地不入仓，比对输出不含 eventId/userId/群ID/原文）
python3 ~/workspace/custom-connectors/custom.xq-040103-xyz/bin/xq.py \
  capabilities
python3 ~/workspace/custom-connectors/custom.xq-040103-xyz/bin/xq.py \
  message-events west 2026-12-31 > message-events-2026-12-31.json
EVIDENCE_EXECUTOR=<执行人> SNAPSHOT_AT=<快照ISO时间> \
SCRIPT_COMMIT=$(git rev-parse HEAD) \
SERVER_COMMIT=<服务端提交或镜像标识> \
DATA_DIR=<生产数据只读副本> \
  node scripts/muse-legacy-evidence-compare.mjs \
  --date=2026-12-31 --get=message-events-2026-12-31.json \
  > legacy-compare-2026-12-31.json
# 逐条须 eventIdMatchesCurrentGet=true、当前分类、
# memberFieldPresent=true 且
# memberContainsRegisteredUserId=true、
# unresolvedFieldPresent=true 且
# unresolvedMemberCount=0、handled=true、
# handledByLegacyRegisterOnly=true（绑定 dispositionId
# 唯一匹配、匹配登记自身 handled=true、排除同成员带
# boundMessageVersion 登记与重复登记）且
# otherHandledDispositionCount=0（同事件全部成员的其他
# handled 处置，跨成员也计）；全局
# identityUncertainFieldPresent=true 且
# balanced=true、identityUncertainBlocking=0。
# 输出含 snapshotAt/serverCommit/getRange（日期/事件数/
# 覆盖完整性/窗口，不含群ID）与字段存在性标记
# memberFieldPresent/unresolvedFieldPresent/
# identityUncertainFieldPresent 及各自 source：生产旧版
# GET 无 memberUserIds 等字段时成员回退
# userId+reportedUserId、未解析/身份为 null 并标
# present=false，不得冒充 0；unresolved/identity 的
# 0 须以运行本仓提交的服务端 GET 复跑取得。

# 3) golden 原始 stderr + 退出码（stderr 首行含执行人/
#    node/平台/HEAD/脚本 blob 哈希，逐 era 完整哈希与
#    向量，末行 OK）
GOLDEN_EXECUTOR=<执行人> \
  node scripts/generate-message-version-golden.mjs --check \
  2> golden-check.stderr; echo "exit=$?" >> golden-check.stderr
```

### 待审最小原文片段（已启用，林宏 2027-01-01 批准）

处置含糊条目需要一点原文上下文，但全量原文不得离开服务器。
已启用：capabilities `pendingSnippetEnabled=true`、
`pendingSnippetFieldAvailable=true`。口径：

- 仅 `unrecorded/ambiguous/locked/pending` 家族且**未处置**
  （`handled=false`）条目在 `message-events` 输出 `snippet`
  （`recorded_partial` 因带未处置待审部分在内）；
  已入账（`recorded`/`duplicate`/`non_report`）、已处置与
  **撤回（`revoked`，发送者已主动撤回）**条目绝不输出；
  内部校验（处置分类、发送门）不带片段；
- 只截关键字/日期锚点附近约 80 字，不回整条（无锚点的
  无关键字待审取开头约 80 字）；真实日历日期（ISO/中文/短日期
  范围）保留供判断天数，形似日期的号码串照常掩码；
- 掩码手机号样式数字串（连续/分隔/全角/@提及号码）与邮箱，
  不含 JID/LID；
- **访问留审计**：每次实际输出片段落一笔
  `DATA_DIR/muse-pending-snippet-access.json`（600 权限，只记
  访问者、群、业务日与不透明 `eventId`，不记原文，保留 7 天
  写入时清理）；审计写失败则剥离全部片段、只回元数据
  （响应带 `snippetAuditUnavailable:true`）；
- 片段本身不落盘，保留随消息流水 7 个业务日，超期不输出；
- **绝不送外部审查模型**，不进派活/审查材料；
- 紧急关闭：环境变量 `MUSE_PENDING_SNIPPET_ENABLED=false`
  （kill switch），关闭时 capabilities 两字段同为 `false`；
- 纯函数与合成测试在 `backend/domain/checkin/pending-snippet.js`
  与 `tests/backend/domain/checkin/pending-snippet.test.js`、
  `tests/backend/api/muse-message-dispositions.int.test.js`，
  全部合成文本，绝不用真实群聊原文做测试材料。

## 6. 断线处理

- 普通临时断线：按 §4 的 04:10 自愈流程 reconnect 后复核再补发。
- **立停不清登录态**：`qr_ready`、401、403、440、loggedOut、
  connection replaced、conflict、投递不确定——立即停，
  不清/不重置/不删 WhatsApp 登录态，不代扫码，通知林宏人工处理。
- `whatsapp_ready` 未过或数字久不变，先只读查 WhatsApp 连接与日志
  再汇报；断开根因未经服务端日志验证不得断定。

## 7. 红线（永不触碰）

- 不清/重置/删 WhatsApp 登录态，不代扫码或绕过登录验证；
- 不物理删除用户或历史记录；
- 不改管理员密码，不创建/修改/吊销管理员 Token，不碰管理员 Token；
- 不访问或泄露 `.env` 与各类密钥；凭据不进聊天与文件；
- 不输出手机号、完整 JID/LID、群聊原文、原始 messageId
  （唯一例外：§5 未处置待审条目约 80 字掩码片段，留审计、
  不送外部模型）；
- 东/北区统计发送须林宏明确授权，西区流程绝不连带东/北；
- 后台页面只许看：**绝不点「统计」与成员卡片**（点击即执行、
  无确认弹窗）；
- 不绕防护：不换 UA/代理/源站 IP/域名，不关 Bot 防护，
  不加 Everyone/Bypass 放行；只走正式授权的最小范围入口；
- 统计有异议不发；发送不确定不自动重试。

## 8. Standing 授权范围

已授予（执行完简报，不必事前再问）：

1. **方案 B 第一项**：每日 04:10 核心消息断线自愈补发（§4）。
2. **方案 B 第二项**：每晚约 23:35 只处理西区，全部检查通过才用
   当次最新 previewHash 仅发西区（§4）；22:30 只读预检同属此项。
3. **专人处理口径**：系统无法正确处理的不规则汇报，由指定助理
   每晚亲自核对；天数明确直接修正入账并回读验证、事后简报算式，
   含糊请林宏确认。处置落库后以账本为准（§5）。
4. **全员明确天数直接修正（林宏 2027-01-01 批准）**：全员（不限
   专人处理对象）未入账条目只要完成天数明确，助理可直接修正
   入账并 disposition 落库，`approvalBasis=standing_authorization`，
   回读验证、事后简报算式，不必事前再问；**天数含糊一律上报
   Tina/林宏确认**，不得猜测入账。22:30 预检与 23:35 发送流程
   同此口径。
5. **待审最小原文片段（林宏 2027-01-01 批准启用）**：按 §5 口径
   读取未处置待审条目片段辅助处置；片段不送外部审查模型、
   不进派活材料。

其余写操作须先展示对象/范围/影响/预览并获明确授权：改读经状态
（方案 B、专人处理与全员明确天数 standing 之外）、审批新人、
改属灵书籍/脚注、改普通定时消息、发东/北区统计、改数据库或
发 WhatsApp 的其他操作。

**待定（未定前不执行、不假定）**：

- 一致性异常（如重复汇报）的处置接口——未上线前重复汇报仍会
  使 readiness 停发，不得绕过。

## 9. 格式回归库规矩

- 回归库：`tests/backend/domain/checkin/report-format-regression.test.js`
  与处置/对账演练 `tests/backend/api/muse-message-dispositions.int.test.js`、
  `scripts/awcaio-reconciliation-drill.mjs`（合成演练：
  `node scripts/awcaio-reconciliation-drill.mjs`）。
- 发现新汇报格式/新漏记形态：先加合成用例（红），再修解析（绿）；
  用例只增不减，删用例须有等价替代并说明理由。
- 全部合成数据：不带真实姓名、真实群 ID、真实原文进仓；
  公益/外部渠道只放合成材料，真实凭据与家人档案永不进派活与审查材料。
- 解析改动须跑全量后端测试与 lint；审查独立性靠双模盲审，
  施工与审查不得同模型自审自批。

## 10. xq.py helper 命令表

helper 位于仓外连接器（`custom.xq-040103-xyz/bin/xq.py`），
每次先 `capabilities`。写命令须 `--authorized`（林宏已授权后才传）。

| 命令 | 作用 | 只读 |
|---|---|---|
| `xq.py capabilities` | 服务端能力与 Token 范围 | 是 |
| `xq.py session` | 会话身份 | 是 |
| `xq.py whatsapp-status` | WhatsApp 连接状态 | 是 |
| `xq.py daily-status` | 核心消息补发资格 | 是 |
| `xq.py logs <category>` | 脱敏运行日志 | 是 |
| `xq.py diagnostics <east\|north\|west>` | 诊断与一致性异常 | 是 |
| `xq.py report-events <group> [date]` | 汇报事件（入账口径） | 是 |
| `xq.py message-events <group> [date]` | 消息对账与 gate（§3） | 是 |
| `xq.py users [group]` | 脱敏用户摘要 | 是 |
| `xq.py readiness <group>` | 发送就绪检查与 previewHash | 是 |
| `xq.py send <group> <previewHash> --authorized` | 发送统计（服务端发送门复核对账） | 否 |
| `xq.py reading-state <userId> <action> [unreadDays] --authorized` | 改读经状态 | 否 |
| `xq.py daily-resend <id> --authorized` | 补发核心消息 | 否 |
| `xq.py devotional-import <key> <file> --authorized` | 导入属灵书籍（不自动切换） | 否 |
| `xq.py whatsapp-reconnect --confirm-ordinary-disconnect` | 普通断线重连 | 否 |
| `xq.py disposition <group> <body.json> --authorized` | 未入账处置落库（§5） | 否 |

注：`message-events` 输出的待审片段（§5）只供处置判断，
不得转发、不得送外部模型；helper 对输出再脱敏一层
（手机号样式/JID/邮箱），不改变片段的处置用途。

## 11. Tina 接管清单

接管时逐项核对、留痕，完成后收回旧助理身份：

- [ ] **Token/grant 移交**：Tina 以独立身份签发新 grant（最小范围：
      群、capability、期限）；旧 Muse Token 逐个吊销并回读确认；
      管理员 Token 与密码不移交助理，只归林宏本人。
- [ ] **处置账本导出**：导出 `muse-message-dispositions.json` 与
      读经状态审计到 Tina 主库，核对 handledBy/approvalBasis 完整；
      统计发送账本、每日补发账本一并导出。
- [ ] **定时任务归属**：04:10 自愈、22:30 预检、23:35 发送等
      定时任务改归 Tina 调度，逐个回读启用状态与下次运行时间；
      停用旧助理侧同名任务防双发。
- [ ] **授权范围确认**：standing 授权（§8）逐项由林宏向 Tina
      重新确认；未定项保持未定，不因接管自动扩大。
- [ ] **红线复述**：§7 红线写入 Tina 宪章执行层，助理 grant
      不得包含红线动作。
- [ ] **合成演练验收**：跑 `node scripts/awcaio-reconciliation-drill.mjs`
      与全量后端测试/lint 全绿；用合成数据演练一遍
      对账→处置→gate 放行→发送拒绝/放行，再接真实流量。
- [ ] **收回 Muse 身份**：吊销旧 Token、移除旧 grant、确认旧助理
      无法再调写接口（403 回读），移交与收回路径记录在案。

## 12. 每次操作后汇报格式

检查了什么、发现了什么、是否修改、是否发送、是否改数据库、
影响哪个群、是否需下一步授权、失败原因与能否安全重试。
出错只报发生了什么、影响、现在做什么；不同主题分开标明；
先核证据再总结，不说「以为」。
