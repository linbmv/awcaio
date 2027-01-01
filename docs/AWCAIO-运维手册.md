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
   `POST /api/muse/statistics/send {groupId, previewHash}`，仅发西区。
   服务端会再次校验当日对账：存在未入账未处置条目返回
   `409 MUSE_SEND_BLOCKED_UNRECORDED`；对账不可用/覆盖不完整返回
   `503 MUSE_SEND_BLOCKED_RECONCILIATION_UNAVAILABLE`（fail-closed）。
   已处置条目不挡，`previewHash` 口径不变。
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
| `formulaText` | 算式文本，如 `未读6−5=1`，须含 correctionDays 数字 |
| `reason` | 处置原因（必填，≤200 字） |
| `approvalBasis` | `standing_authorization`（standing 授权）/ `admin_approved`（林宏批准）/ `designated_handler`（专人处理口径） |
| `approvalNote` | 批准依据补充说明（`admin_approved` 时必填，注明批准出处） |
| `registerOnly` | `true` 只登记审计不改状态（补登记已人工修正条目），不得带 action |
| `dispositionType` | `corrected` / `dismissed` / `no_action` / `registered`（可由 action/registerOnly 推导时省略） |

语义与错误码：

- 处置前服务端复核对账：条目不存在 `404 MUSE_DISPOSITION_EVENT_NOT_FOUND`；
  分类无需处置（如闲聊）`409 MUSE_DISPOSITION_NOT_REQUIRED`；
  对账覆盖不完整 `503 MUSE_DISPOSITION_UNAVAILABLE`（不登记）。
- **幂等与并发**：claim 以 nonce 认所有权，只有所有者执行状态变更。
  同条目同参数重复提交返回既有处置（`idempotent:true`），不重复改
  状态；他人处置执行中（`applying` 未过期）一律
  `409 MUSE_DISPOSITION_IN_PROGRESS`，稍后同参数重试或查
  message-events，不得并发二次执行。
- **失败与改参**：状态修正失败记 `failed`、不计入 gate，可同参数
  重试，也可改参 supersede（旧记录进新处置的 `history`，含
  `supersededAt`）。`applying` 超过 5 分钟未释放视为执行方崩溃：
  未 `stateApplied` 的可同参接管或改参 supersede；已
  `stateApplied` 的只许同参 finalize（状态已按旧参变更，改参
  `409 MUSE_DISPOSITION_CONFLICT`）。`handled`/`registered` 为
  终态，改参仍 conflict，不静默覆盖。
- **finalize 重试**：状态变更后先持久化
  `stateApplied`+`previousState`/`nextState` 再写审计；`stateApplied`
  已持久化后 finalize 失败释放 claim，同参数重试只补审计/落
  `handled`，不重复改状态。**残余风险**：若状态已变更但
  `stateApplied` 持久化本身失败（返 `503`），账本未记录已执行，
  过期接管重试可能重复改状态——此时不得直接重试，先人工核对账本
  与当前读经状态，确认后再同参重试。
  `handledBy` 恒为状态变更执行者，审计 operator 与之一致，异
  Token 重试 finalize 不改写。
- **处置后发送**：处置落库后必须重取 readiness/previewHash 再
  发送统计，不沿用处置前 hash。
- 账本落 `DATA_DIR/muse-message-dispositions.json`（600 权限，保留
  365 天），并尝试写读经状态审计（关联 eventId）；成功后通知留痕。
- `registerOnly` 供部署后补登记部署前已人工修正的条目：只登记
  算式/原因/批准依据，不再改状态，登记后 gate 放行。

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
