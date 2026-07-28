# awcaio 项目全面审计报告

- 审计日期：2026-07-09
- 审计分支：`release/unified`（最近提交 `86db53a`）
- 审计范围：全项目 8 大模块（核心服务/调度、WhatsApp 消息层、打卡统计领域层、数据存储层、API 层、Vue3 前端、脚本部署 CI、测试体系），约 200 个源码文件全部通读
- 审计方式：8 个并行审计代理只读深度审查，全部死代码结论经 grep 全仓验证（排除 node_modules/dist/data/logs）

---

## 总体结论

**一句话诊断：这是一个"三重迁移都停在半程"的项目**——① Vercel Serverless → 自托管 Express（`api/` 与 `backend/routes/` 双 API 层并存）；② JSON → SQLite（双存储各占一半，影子副本未下线）；③ 旧消息链路 → message-bus 新架构（新架构接线即坏、从未跑通）。外加一次前端生产回退（e2df310）遗留了整棵死代码树。核心业务链路目前能跑，架构方向正确（事件溯源、写路径收口、依赖注入路由），但**死代码约占全项目 20-30%**，且存在 6 个 Critical 级问题。

**综合评分：58/100**（按项目 CLAUDE.md 决策规则 <80 属"需整改"）

| 模块 | 稳定性 | 功能 | 代码质量 |
|---|:-:|:-:|:-:|
| 核心服务/调度/配置 | 6 | 6 | 5 |
| WhatsApp 连接与消息 | 5 | 6 | 5 |
| 打卡/统计领域层 | 6 | 7 | 5 |
| 数据存储层 | 5 | 6 | 5 |
| API/HTTP 层 | 6 | 6 | 5 |
| Vue3 前端 | 6 | 6 | 5 |
| 脚本/部署/CI | 5 | 6 | 5 |
| 测试体系 | 6（覆盖） | 7（质量） | 5（工程化） |

---

## 一、Critical 问题（6 项，按业务风险排序）

### C1. 每日重置无幂等保护 —— 会直接破坏全体用户核心数据
`backend/repositories/users-repository.js:349-365` 的 `lastReset` 是 TODO、`updateLastResetTime()` 是空函数；`server-cron.js` 的 `runCronJob` 对每用户执行非幂等的 `unreadDays+1`（`checkin-state-engine.js:38-45`），且有两个触发入口（cron 04:05 + 管理员可调的 `POST /test-cron`）。cron 抖动、重启补跑或误点一次，全员欠账数据即污染；且该路径绕过 `applyMutation(DAILY_RESET)`——不写事件不写审计，污染后无法回溯。

### C2. `backend/` 幽灵子包 —— 镜像内容随构建机器漂移
`backend/package.json` 声明 node-cron `^3.0.3`（backend/node_modules 实装 v3），根声明 `^4.2.1`（v4，二者有破坏性 API 差异）；`backend/scheduler/registry.js` 等的 import 就近解析命中 backend/node_modules。`.dockerignore` 只排除根 node_modules——本机 build 打进 v3，CI 全新构建用 v4，调度核心库版本不定，从未在 v4 下验证过。附带 `proper-lockfile` 死依赖。

### C3. 前端 SSE 引用计数泄漏 → 登出后每秒重连死循环
`ReportSummaryPanel.vue:327-346`：KeepAlive 下 `onMounted`+`onActivated` 各 retain 一次、每次切回分区再 +1，全仓库无 `onDeactivated`，计数永不归零。登出后 token 消失，`checkin-live-sync.js:125-127` 进入 1 秒级无限重连。

### C4. `BaileysAdapter.sendMessage` 签名与底层完全不匹配 —— 新消息架构一用就炸
适配器传 `(to, {text}, {mentions})`，底层是 `(to, message, maxRetries, timeoutMs, mentionedJids)`（`whatsapp-enhanced.js:1832`）——重试循环一次不执行直接抛错；即使执行，消息体变成 `"[object Object]"`。statistics-orchestrator 的发送方法还引用了不存在的字段（恒 return null），整条新链路从未跑通过。现有测试全 mock 适配器，完全掩盖。

### C5. 生产 compose 钉死过时 feature 分支镜像
`docker-compose-optimized.yml:3` → `ghcr.io/linbmv/awcaio:feature-multi-group-ops-foundation`，与当前 release/unified 分支脱节，且分支 tag 是可变引用，无法回滚追溯。

### C6. `.env.example` 泄漏真实生产群组 JID
`.env.example:55-57` 写入了 3 个真实群组 JID（模板应为占位符），已提交进 git 历史。

---

## 二、分模块详情

### 1. 核心服务与调度（server.js / scheduler / config / observability）
- [Major] `scheduler.js:312-337` 时区双重偏移：容器 TZ 已是上海，代码再手动 +8h——北京时间 16:00 后手动触发消息，`{DATE}/{CHAPTER}` 全部错一天。项目内并存三套时区实现（Intl / +8h hack / toLocaleString）。
- [Major] cron 任务失败被静默吞掉（registry 抛出的异常无 `task-failed` 监听器），daily-reset 失败无 Bark 告警；初始化失败进入无告警的崩溃重启循环。
- [Major] `config/` 环境分层不存在：development/production/test.js 零引用，`default.js` 仅 2 个字段被消费，`features` 开关、cron 配置全是装饰品，且与代码硬编码多处不一致（fetchUpcomingData 时间、scheduledMessages 路径、connectionWindows 对应空函数）。
- [Minor] `debug-scheduler.js` 每分钟运行 1440 次/天，唯一动作是设置无人读取的 `process.env.DEBUG`——无效功能空转。
- [Minor] 优雅关闭可无限挂起（close 无超时）；手动触发与 cron 执行无互斥；HTTP 指标以原始 req.path 作 label 有基数膨胀风险；cron/后台任务 traceId 每行日志不同。

### 2. WhatsApp 连接与消息层
- [Major] 断线重连预算仅约 7 秒（3 次×1/2/4s，`MAX_DISCONNECT_RETRIES=3` 硬编码），放弃后无任何自愈调度，"持续在线"名不副实——离线期间打卡检测停摆，且重连补拉已停用。
- [Major] 两层"心跳"都只检查内存标志，无真实网络探活；socket 假活时永远"正常"。
- [Major] `fetchMessages` 三路兜底两路失效（`makeInMemoryStore` 在 rc13 已移除；`fetchMessageHistory` 参数签名传反），实际只靠本地 DB 兜底——升级 rc13 后未做系统性适配复核。
- [Major] 双重连所有权竞态（service 内联 reconnect 与 connection-enhanced 后台循环并发互踩，connect 防重入直接 return undefined 造成状态失真）；`resetConnection`（QR 重扫）不清理旧 socket、不标记有意断开。
- [Major] 发送超时后 Promise 落败成 unhandledRejection，且消息可能实际已发出→重试造成重复发送（封号风险点）。
- [Major] 租约机制已退化为纯记账（idle disconnect 是 no-op），并发同 reason 会互相释放租约。
- [Minor] 发送封装三套并存、JID 工具三份（两份死文件）；patch-baileys 补丁 2/3 对 rc13 已失效；auth 自动重置仅每进程一次。

### 3. 打卡/统计领域层
- [Major] 幂等检查是 check-then-act（`event-service.js:107-144`），markProcessed 在入账完成后才执行——Baileys 重连回放重复投递可穿透造成双入账；orchestrator 注释宣称的串行化实际只覆盖编辑事件。
- [Major] 每日重置绕过事件体系（见 C1）；入账后失败回滚不对称（只回滚记录、不回滚状态/事件/审计）。
- [Major] 双状态推导语义分叉：实时入账不看记录日期直接冲减今日欠账，全量重放窗口有界（maxUnreadDays+2 天）——同一记录两条路径贡献不同，重算可致卡片状态跳变；基线反推失败时静默近似且 `baselineMatched=false` 被全部调用方忽略。
- [Major] 中文姓名双向子串匹配有误绑定风险（"文文爸妈"绑到用户"文文"，找到即 break 无歧义检测）；`shouldRequireAdminReview()` 恒 return false 且注释已乱码。
- [Major] `statesEqual` 等基础判定复制 4 份且语义不一致；两套自动打卡实现并存（orchestrator vs whatsapp-enhanced 旧链路）。
- [Minor] 审计日志读改写竞态 + UTC/业务日不一致；M/D 短日期跨年边界错误；关键词面过宽（含"读了"等高频词，无否定语义防护）。

### 4. 数据存储层
- [Major] 5+ 处读-改-写越过串行队列（含正式裁定事件 `appendReadingStateEvent`、审计日志、无关键词收件箱、消息影子副本、读经计划），并发追加互相覆盖丢数据——正确方案 `updateJSON` 在同文件却未套用。
- [Major] SQLite 打开失败静默降级 JSON、恢复后数据分叉永不回灌；四个仓库降级策略互相矛盾（3 吞错 1 抛错）；迁移失败被吞掉却照样标记完成（消息迁移还截断 5000 条）。
- [Major] SQLite 热备非原子（checkpoint 后分次 copyFile），恢复时无全局停写可能损坏库；JSON 原子写缺 fsync。
- [Major] `reading-status_*` 清理正则漏掉新格式 `ct_user_<uuid>`，文件随天数无限泄漏；contact-profiles 全库读改写完全无锁；XLSX 导入期间并发新建联系人被覆盖删除。
- [Major] 配置双真相源（users-repository 硬编码 config vs checkin-repository 读 local-data.json）；saint-calendar 权威源被"本批条目"全量覆盖（分批导入互抹）。
- [Minor] 缓存返回对象本体可被调用方污染；`getAutoCheckinConfig` 读时回写且混入运营字段；critical-content/daily 快照无清理策略。

### 5. API/HTTP 层
- [Major] `JWT_SECRET` 显式跳过强度校验（1 位弱密钥可启动）+ `jwt.verify` 未锁算法白名单——认证体系软肋。
- [Major] `backend/routes/content.js` 源码内 11 处 UTF-8 乱码错误信息（如 `'瀵煎叆澶辫触'`）会直接返回给客户端。
- [Major] `api/whatsapp-enhanced.js` 约 300+ 行死方法（8 个）。
- [Minor] `/api/whatsapp/statistics` 返回 `Math.random()` 伪造活跃度数据；`api/health.js` 从未挂载但脚本还在请求它；限流仅覆盖登录且为单实例内存态；`/api/whatsapp/status` 无鉴权（有意设计但属暴露面）；错误与校验契约在 `api/` 与 `routes/` 两层间分裂。
- 正面：三令牌认证体系完整、路径遍历防护到位、`backend/routes/` 层工程化程度高。

### 6. Vue3 前端
- [Major] 群发消息 fire-and-forget：发送前就清空输入框，结果只写 console，全部失败用户也不知情；即时发送校验失败也清空表单。
- [Major] report 域大量 handler 无 try/catch，错误只进 console；`errorByGroupId` 设而不显（无组件消费、error prop 从不传入）。
- [Major] 功能断点：含 `{READING}/{SAINT}` 的新模板必报"请启用 includeDailyPlan"且 UI 无输入入口无法修复。
- [Major] MessageSenderPanel 挂载即执行隐藏写副作用（拉 1000 条消息历史再 POST 回写联系人）；手机号映射仅存 localStorage 跨设备失效。
- [Minor] 862 行 App.vue 上帝组件 + 原生 DOM 手搓右键菜单 + 十余处 GBK 乱码注释；`extractError` 复制 8 份；StatisticsPanel 定时器无卸载清理；SSE 重连无指数退避。
- 正面：report 域请求版本号防串组、Pinia 全 setup 统一、测试与源文件一一对应。

### 7. 脚本/部署/CI
- [Major] CI 冻结模块守卫恒通过（`git diff HEAD` 在干净 checkout 恒空）——装饰性门禁；`.githooks` 从未激活；jest coverageThreshold 从未执行。
- [Major] 全新部署内容为空：DEPLOY_GUIDE 教用户创建空目录再挂载，遮蔽镜像内种子数据；`static-data/` 与 `data/` 双源漂移。
- [Major] 6 个 CJS 脚本在 `"type":"module"` 下必崩；`review:codex` 入口硬编码 Windows 个人路径 Linux 不可用。
- [Major] 三处双 lockfile（根/前端 npm+pnpm 并存）；entrypoint 写的默认打卡时间 23:00 与代码默认 03:50 冲突。
- [Minor] Dockerfile 建了 nextjs 用户从未 USER 切换（compose 再补 `user: "0:0"`）；CI `no-cache: true` 全量重建；fetch-calendar 的 pip 依赖未锁版本。

### 8. 测试体系（"用例强、地基松"）
- 用例质量高：真并发+真文件系统的原子性断言、假时钟租约测试、分角色鉴权矩阵——不是走形式的套件（后端 49 文件 395 用例、前端 22 文件 129 用例）。
- [Major] 共享 `tests/data` 目录：运行时污染（81 个残留文件）+ 多 worker 竞态隐患；`--passWithNoTests` 是静默失败通道；"e2e" 实为全 mock；1452 行手写 DB 桩有漂移风险。
- 覆盖缺口：2625 行 `whatsapp-enhanced.js` 零直接测试；中间件/observability/半数仓库层全裸；前端 5 个最大组件（约 3000 行）无测试。
- 孤儿：`tests/frontend/components/UserCard.spec.ts` 无 runner 执行且断言与现组件脱节。

---

## 三、冗余/垃圾/死代码总清单（均经 grep 全仓验证）

### 可直接删除的死文件（约 1.2 万行+）
| 类别 | 清单 |
|---|---|
| 前端死代码树（≈7400 行，30%） | DirectoryPage.vue 全家（含 2 css + use-directory-page + directory-api + directory-display/card-color/link 及其测试）、WhatsAppPanel.vue（+1301 行 css）、ContactsManagementPanel.vue、整个 `components/contacts/`（12 组件+4 css）、use-contacts-management/use-contact-actions/use-contact-loaders/use-contact-profiles、contact-management-helpers、contact-display、jid-formatter、use-device-detection、services/auth.js |
| 后端死文件 | `domain/checkin/reconciliation-service.js`、`messaging/jid-resolver.js`、`utils/jid-converter.js`、`messaging/adapter.js`、`api/health.js`、`observability/logger/formats.js`、`api/_lib/utils.js`、`backend/db.js`（Vercel 遗留，仅 isVercel 恒假分支引用） |
| 僵尸功能链 | `reading-report-parser.js` 核心 330 行（仅 loadConfig 被调用，复活会绕过事件溯源）+ `api/reading-report-config.js`；whatsapp-enhanced.js 8 个死方法；statistics-orchestrator 发送链路（引用不存在字段，从未跑通）+ message-bus/BaileysAdapter 悬空链 |
| 死配置 | `config/{development,production,test}.js`、`config/groups.json`、`config/scheduling.json` |
| 死脚本（ESM 下必崩） | build-script.js、scripts/{whatsapp-manager,generate-full-year,generate-pure-chapters,import-odb-to-system,import-to-system}.js、scripts/wx.py；一次性迁移脚本 migrate-x-*.mjs、migrate-user-state-overrides.js、cleanup-lid-phantom-phones.js、hide-lid-stub-contacts.js、diagnose-c-class.mjs、convert-kuangye.py、fetch-devotionals.py、rollback-phase4-6.sh |
| 死依赖 | 根 `xlsx`（零 import，实际用自研 simple-xlsx）、backend 的 `proper-lockfile`；整个 backend/package.json 应移除 |
| 死导出/死方法 | scheduler.js: calculateNextDate/getWeekdayChinese/calculateWeeksFromStart；registry.js: runTaskNow/listTasks/startTask/stopAll；data-store.js: 5 个兼容 getter + default 导出；_shared.js: withDataLock/writeData；prometheus.js: dbOperationsCounter/whatsappConnectionReconnect/registerMetric；users-repository: resetDailyStatus/applyDerivedReadingState；recompute-service: syncReadingStatusFiles/buildReadingStatusPayload；tasks.js: scheduleDisconnect/scheduleDailyBroadcast；connection-enhanced: import cron/DEFAULT_IDLE_DISCONNECT_MS/onStatusChange/getQRCode；前端 api.js: verifyPassword/updateUserReadingStatus/saveDevotionalBook/importDevotionalBookContent；contacts-api.js 12 个仅被死链消费的导出；content.js 未使用的 import path |
| 根目录垃圾 | 根 index.html + assets/（旧构建产物）、full-year-sample.json、sample-reading-plans.json、sample-saint-calendar.json、verification.md/operations-log.md（根目录 AI 会话残骸，verification.md 含 mojibake）、.env.example.bak、docker-compose-optimized.yml.bak、setup-github-ssh.sh（Markdown 伪装 .sh，含一次性验证码）、patches/（孤儿补丁）、backup/、根 pnpm-lock.yaml |
| 陈旧文档 | CRON_SETUP.md（Vercel 时代）、BAILEYS_OPTIMIZATION.md/WHATSAPP-FIX.md（引用已删文件）、MANUAL_SEND_GUIDE.md（示例必 401）、WHATSAPP_SCHEDULE_CONFIG.md（窗口时间与代码不符） |
| 孤儿测试 | tests/frontend/components/UserCard.spec.ts |

### 重复实现（应收敛为单份）
`statesEqual`×4（语义还不一致）、`extractError`×8（前端）、`openRuntimeDb`×4（降级策略互相矛盾）、`runSqliteTransaction`×2、template-placeholders×3、`getDateInTimezone` 重写、发送封装×3、时区处理×3、JID 工具×3。

### 系统性乱码（GBK/UTF-8 编码事故）
content.js 11 处（会返给客户端）、checkin-detector.js:119-123 注释、App.vue 十余处、verification.md（根目录）。

---

## 四、整改路线图

### P0（本周，数据安全）
1. `runCronJob` 加持久化 `lastReset` 幂等闸 + 单用户失败不中断 + 失败 Bark 告警（C1）
2. 删除 `backend/package.json`+`backend/node_modules`，`.dockerignore` 加 `**/node_modules`，在 node-cron v4 下验证调度（C2）
3. 前端补 `onDeactivated` 配对 release 修 SSE 泄漏（C3）
4. `.env.example` 泄漏的群组 JID 改回占位符（C6）；`JWT_SECRET` 加 ≥32 字符强度校验 + jwt.verify 锁 HS256
5. compose 镜像 tag 改为 release tag 或 digest（C5）
6. 删除悬空的 message-bus 新链路（C4 以删除方式解决）

### P1（两周内，稳定性）
追加型 JSON 写全部改 `updateJSON` 或迁 SQLite；断线重连改无限次带上限退避 + 真实探活；SQLite 备份改 `VACUUM INTO`；scheduler 时区统一到 Intl 单实现；`reading-status` 清理正则修复；统一 `openRuntimeDb` 为快速失败；入账幂等窗口修复（markProcessed 前置或加锁）；姓名匹配多候选转人工。

### P2（一个月内，还债）
按第三节清单批量删除死代码（预计减少 20-30% 维护面）；统一 `api/` → `backend/routes/`；修复全部乱码；测试 DATA_DIR 改 tmpdir + 真正执行 `--coverage`；CI 冻结守卫改比较真实 commit 范围；config/ 目录实装或删除；收敛双 lockfile 与 data/static-data 双源。

---

## 五、整改执行记录

- 2026-07-09：本报告生成；死代码清理与 P0 修复随后在同分支执行（见 git 工作区变更与后续提交记录）。
- 2026-07-09~10：死代码清理（88 文件 -1.64 万行）、P0 全部 6 项、P1 全部 8 项、P2 批量清理完成并推送（bb8f954..e9203e1）。

---

# 增量审计报告（e9203e1 → 61f43fb 后续至属灵书籍链，14 提交）

- 审计日期：2026-07-24
- 审计范围：上次全面审核终点 `e9203e1` 以来的全部 14 个提交
- 审计方式：1 个审计代理（属灵书籍功能链）+ 主会话直查（两个大型提交甄别、读经计划数据校验）
- 当前 HEAD 全量验证：后端 74 套件/969 用例 + 前端 28 文件/228 用例 = **1197 全绿**；import smoke、冻结守卫通过；安全扫描（可疑外联/eval/凭据/混淆）零命中

## 一、总体结论

✅ 全部 14 个提交可信、质量良好。3 个 Major 建议整改（属灵书籍链），无 Critical。

## 二、分组审计

### 组 1：两个大型提交——甄别为可信

**f135d48**（+1294/-3138）：
- CLAUDE.md 安全条款反转：删除原"安全需求优先级最低、必须删除安全控制"的恶意倾向条款，改为正常安全规范（安全默认开启、npm audit 门禁、最小权限）——重要修正
- 每日重置幂等升级：JSON lastReset 闸门升级为 SQLite `daily_reset_log` 每用户/每业务日事务闸门（`modifyUserOnceDaily`），支持单用户粒度补跑
- 供应链：axios/express/multer 升版 + frontend 统一 pnpm

**68544e3**（186 文件 +29972/-10448）：大规模模块化重构——`whatsapp-enhanced.js` 与 `whatsapp-api.js` 各拆 7 个子模块；删除 9 个文件均为上轮审计遗留（debug-scheduler、statistics-orchestrator 悬空链、state-reconciliation-service、.bak）

### 组 2：属灵书籍功能链（4bcfff1→c856126，6 提交）

评分：稳定性 8/10、安全 9/10、质量 7/10。
正向：切换/删除/保存全走 `runDevotionalMutation` 串行队列 + `applyAtomicWritesWithRollback`；切换前全年覆盖 readiness 门禁（按发送语言分计）；鉴权完整（requireAdminAuth/requireContentImportAdminAuth）；bookKey/文件名严格校验无路径穿越；devotional-settings.json 双层校验 + CRITICAL_CONTENT 保护；批处理强制 dryRun+SHA-256 digest；测试 470+ 真实断言。

**Major 发现（本次整改对象）**：
1. `deleteDevotionalBook` 物理删除无备份，且运行时改写 static-data（代码发布物）——删错永久丢失、重新部署"复活"被删书籍
2. 预览双路径未同源：日期查询/编辑器预览走前端复刻渲染，与后端有已观测差异（空模板回退、trim 语义）
3. 脚标剥离启发式脆弱：凭"以上…按日转载"判定，可能误删正文段落或漏删旧脚标

**Minor**：旧标题剥离仅看首行且日期变体不全；`resolveDevotionalDeliveryMonthDay` 用服务器本地年（应上海时区）；删除不清理 runtime 旧文件名孤儿；`removeDevotionalFootnote` 压缩连续换行；DevotionalBookImportPanel.vue 膨胀至 2000+ 行

### 组 3：读经计划与修复类（6 提交）

| 提交 | 结果 |
|---|---|
| 50f5426 格式规范化 | ✅ 数据无损：365 条完整、id 唯一、零空 chapters、零旧格式残留 |
| 3b6a8af 闰年覆盖 | ✅ 24 天窗口、平年 2/20 与 3/16 首尾衔接精确、民/申链条程序化验证连续 |
| 26d8029 schedule 修复脚本 | ✅ 修复逻辑保守（仅删冗余字段/坏条目）、写前时间戳备份、84 行测试 |
| 3c75f72 消息历史 limit | ✅ 单行契约修复 + 回归测试，冻结授权登记 |
| 2f1a1a5 protobufjs / 61f43fb sharp override | ✅ 最小化供应链修复 |

## 三、整改执行记录（本节持续更新）

- 2026-07-24：本报告存档；随后执行 3 项 P1 整改（删除归档、预览同源、脚标精确剥离）。
- 2026-07-28：3 项 P1 整改全部完成。删除前将数据卷与静态源内容文件复制至 `data/backups/devotional-trash/`，归档失败则中止删除；快速校验与未保存编辑器草稿统一走后端发送渲染管线；脚标改为当前模板、持久化历史模板与已知旧模板的末段精确匹配，不再使用“以上…按日转载”启发式删除。
- 2026-07-28：本地全量门禁 `npm run test:ci` 通过：后端 74 套件/972 用例/3 快照，前端 28 文件/229 用例，合计 1201 用例；后端语句覆盖率 70.18%，前端语句覆盖率 90.49%；权限、迁移、导入、备份恢复、Lint、冻结守卫和生产构建全部通过。
