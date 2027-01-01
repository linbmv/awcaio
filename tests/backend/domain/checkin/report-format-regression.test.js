// 汇报格式回归库（第二阶段：不静默漏记 + 天数兜底 + 格式回归）
//
// 维护规则（只增不减）：
// - 发现新汇报格式/新漏记形态，先在本文件加用例（红），再修解析（绿）；
// - 用例只增不减：删用例等于删掉对该格式的保证，须有等价替代并说明理由；
// - 全部合成数据，不碰生产/真实数据。
//
// 覆盖：日期范围、跨月跨年、中文数字、代打卡、重复、编辑、全部补完、
// 天数兜底、章节数字不误判、无关键字疑似进待审、无效日期进待审、
// 两条 applyAutoCheckin 路径、inbox 去重、编辑/撤回关闭旧待审。
import fs from 'fs/promises';
import path from 'path';
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';

const tempDir = path.join(process.cwd(), 'tests', 'data-report-format-regression');
process.env.DATA_DIR = tempDir;
process.env.AWCAIO_RUNTIME_DB = path.join(tempDir, 'runtime.db');
jest.setTimeout(20000);

const { db, stopLocalDbTasks } = await import('../../../../backend/local-db.js');
const {
  parseMessage, extractFallbackDayCount, detectAndSave, isReportLikeMessage, enqueuePendingReview,
} = await import('../../../../backend/checkin-detector.js');
const { CheckinOrchestrator } = await import('../../../../backend/domain/checkin/orchestrator.js');
const { recomputeUserStateFromRecordChange } = await import('../../../../backend/domain/checkin/recompute-service.js');
const { getRuntimeDb } = await import('../../../../backend/runtime-db.js');
const { createCheckinEventPublisherMethods } = await import('../../../../api/whatsapp-enhanced/checkin-event-publisher.js');
const { buildUserLookupMap } = await import('../../../../api/_lib/user-mapping.js');

const GROUP = 'group@g.us';
const CONFIG = { enabled: true, monitoredGroups: [GROUP], maxUnreadDays: 7, resetHour: 4, resetMinute: 5 };
const TS = Date.parse('2026-12-31T17:00:00+08:00');

let seq = 0;
async function seedUser({ name, unreadDays = 3, jid = null } = {}) {
  seq += 1;
  const whatsappId = jid || `8613800010${String(seq).padStart(3, '0')}@s.whatsapp.net`;
  const user = await db.addUser({
    name: name || `合成用户${seq}`,
    isRead: false,
    unreadDays,
    frozen: false,
    whatsapp_contact_id: whatsappId,
    isDevotionalUser: true,
    primaryGroupId: GROUP,
  });
  return { user, jid: whatsappId };
}

async function send({ id, message, jid, name, timestamp = TS, config = CONFIG }) {
  const users = await db.getUsers();
  return detectAndSave(
    { id, chatId: GROUP, from: { id: jid, name }, message, timestamp },
    config, db, buildUserLookupMap(users),
  );
}

async function pendingInbox() {
  return db.listNoKeywordInbox({ groupId: GROUP, status: 'pending', limit: 1000 });
}

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

beforeEach(async () => {
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  await Promise.all(files.map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true })));
  await db.saveAutoCheckinConfig(CONFIG);
});

afterAll(async () => {
  stopLocalDbTasks();
  await new Promise(resolve => setTimeout(resolve, 200));
  await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---------------------------------------------------------------------------
// 表驱动：正常解析路径（行为不变）
// ---------------------------------------------------------------------------
describe('格式回归：正常解析表', () => {
  const cases = [
    // [消息, 时间戳, 期望子集]
    ['读经完成', TS, { days: 1, date: null, needsAdminReview: false }],
    ['今日读经完成', TS, { days: 1, needsAdminReview: false }],
    ['三天补读完成', TS, { days: 3, needsAdminReview: false }],
    ['3日补读完成', TS, { days: 3, needsAdminReview: false }],
    ['补完2天了', TS, { days: 2, needsAdminReview: false }],
    ['12月27-31日补读完成', TS, { days: 5, date: '2026-12-31', needsAdminReview: false }],
    ['12月27日至31日补读完成', TS, { days: 5, date: '2026-12-31', needsAdminReview: false }],
    ['27日至31日补读完成', TS, { days: 5, date: '2026-12-31', needsAdminReview: false }],
    ['2026-12-27至2026-12-31补读完成', TS, { days: 5, date: '2026-12-31', needsAdminReview: false }],
    // 跨月
    ['11月28日-12月2日补读完成', Date.parse('2026-12-02T10:00:00+08:00'),
      { days: 5, date: '2026-12-02', needsAdminReview: false }],
    // 跨年
    ['12月30日-1月2日补读完成', Date.parse('2027-01-02T10:00:00+08:00'),
      { days: 4, date: '2027-01-02', needsAdminReview: false }],
    ['2026年12月27日至2027年1月2日补读完成', Date.parse('2027-01-02T10:00:00+08:00'),
      { days: 7, date: '2027-01-02', needsAdminReview: false }],
    ['12月31日补读完成', Date.parse('2027-01-02T10:00:00+08:00'),
      { days: 1, date: '2026-12-31', needsAdminReview: false }],
    // 代打卡
    ['张三补读完成', TS, { userName: '张三', isProxy: true, days: 1 }],
    ['张三3天补读完成', TS, { userName: '张三', isProxy: true, days: 3 }],
    // 全部补完
    ['全部补完', TS, { allCatchUp: true }],
    ['全部已读', TS, { allCatchUp: true }],
    // 章节数字不是日期、不是天数
    ['诗篇23-25读经完成', TS, { days: 1, date: null, needsAdminReview: false }],
    ['出埃及记12-14章读经完成', TS, { days: 1, date: null, needsAdminReview: false }],
    ['创1-3读经完成', TS, { days: 1, date: null, needsAdminReview: false }],
    // R6：ok 后的日期是真实日期；John 后的数字范围是章节
    ['ok 12-31读经完成', TS, { days: 1, date: '2026-12-31', needsAdminReview: false }],
    ['John 3-5读经完成', TS, { days: 1, date: null, needsAdminReview: false }],
    // P2-a：Alex 尾部 ex 不是 Exodus（前置边界），日期不得丢；
    // Peter 数字后跟天是天数；Dan 无已知名单时仍按书名缩写章节处理
    ['Alex 12-30读经完成', TS, { userName: 'Alex', days: 1, date: '2026-12-30', needsAdminReview: false }],
    ['Peter 3天补读完成', TS, { userName: 'Peter', days: 3, date: null, needsAdminReview: false }],
    ['Dan 12-30读经完成', TS, { days: 1, date: null, needsAdminReview: false }],
    // 行首裸 1日 不解析为几号日期（date=null），按 plain 今日完成
    // 1 天入账到消息业务日（第四轮 P1-1，第五轮 P3 注释对齐）
    ['1日读经完成', TS, { days: 1, date: null, needsAdminReview: false, userName: null }],
    // 统计/讨论字面前缀不是人名：零事件抑制（第四轮 P1-c）
    ['未读统计读经完成', TS, { suppressedNonReport: true, userName: null, isProxy: false }],
    ['讨论读经完成的标准', TS, { suppressedNonReport: true, userName: null, isProxy: false }],
    // 第五轮 P2：已经是副词剥除后自报；其他被拒前缀不抑制、
    // 进 user_unbound 待审（rejectedProxyName 保留原前缀供处置）
    ['已经读经完成', TS, {
      days: 1, date: null, needsAdminReview: false, userName: null, suppressedNonReport: false,
    }],
    ['大家读经完成', TS, {
      needsAdminReview: true, suppressedNonReport: false, rejectedProxyName: '大家',
    }],
    ['谁读经完成了', TS, {
      needsAdminReview: true, suppressedNonReport: false, rejectedProxyName: '谁',
    }],
    // 第六轮 P3：问句形态+被拒疑问/集体前缀是询问不是汇报，
    // 整行抑制不进待审；无问号的「谁读经完成了」保留待审（上）
    ['谁读经完成了？', TS, {
      needsAdminReview: false, suppressedNonReport: true, rejectedProxyName: null,
    }],
    ['大家读经完成了吗', TS, {
      needsAdminReview: false, suppressedNonReport: true, rejectedProxyName: null,
    }],
    // 第七轮 F3/P3：问句整行抑制扩围到自报/已接受人名/显式天数
    // （？/?/吗结尾）；呢结尾陈述语气不抑制、照常汇报
    ['读经完成？', TS, { suppressedNonReport: true, needsAdminReview: false }],
    ['补了1天?', TS, { suppressedNonReport: true, needsAdminReview: false }],
    ['读经完成？？', TS, { suppressedNonReport: true, needsAdminReview: false }],
    ['张三读经完成了吗？', TS, {
      suppressedNonReport: true, needsAdminReview: false, userName: '张三',
    }],
    ['读经完成了呢', TS, { suppressedNonReport: false, needsAdminReview: false, days: 1 }],
    // 第八轮 F3：陈述+尾随问句不是纯问句，前一分句的汇报不得
    // 整行抑制静默丢弃（切行器按逗号分割时本就入账，parse 整行
    // 口径须对齐；、/无分隔尾随问句同样不丢）。纯问句抑制保留
    // （上「读经完成？」「张三读经完成了吗？」）。
    ['读经完成了，你们呢？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 1,
    }],
    ['补了2天，对吗？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 2,
    }],
    ['我读经完成了，大家呢？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 1, userName: '我',
    }],
    ['读经完成了、你们呢？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 1,
    }],
    ['补了2天对吗？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 2,
    }],
    ['读经完成了你们呢？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 1,
    }],
    // 陈述+带汇报命中的问句分句：不静默丢、也不误入账，
    // 进 question_form 待审由管理员处置
    ['读经完成了，张三读经完成了吗？', TS, {
      suppressedNonReport: false, needsAdminReview: true,
      reviewReasons: ['question_form'],
    }],
    // 两分句都是问句（无陈述汇报）：纯询问，抑制保留
    ['张三读经完成了吗，你们呢？', TS, {
      suppressedNonReport: true, needsAdminReview: false,
    }],
    // 陈述分句本身被拒前缀（大家）：保留 user_unbound 待审不静默丢
    ['大家读经完成了，你们呢？', TS, {
      suppressedNonReport: false, needsAdminReview: true, rejectedProxyName: '大家',
    }],
    // 第九轮 F3 按分句解析：statement 用 head 重解析结果入账，
    // 尾巴裸天数/裸人名解析不出汇报命中，不进进入账值（三例
    // 钉死）；尾巴解析出汇报（补了3天）则 mixed 待审、锁定
    // 天数仍取 head。head 无关键字疑似汇报（补2天/今天已读）
    // 不静默丢，进 question_form 待审锁定下限 1 天。
    ['读经完成了、补3天吗？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 1, userName: null,
    }],
    // 备选天数疑问（Astra P1-1）：完成量未定，进待审不入账
    ['补了2天、还是3天？', TS, {
      suppressedNonReport: false, needsAdminReview: true, days: 2, userName: null,
      reviewReasons: ['question_form', 'ambiguous_fallback_days'],
    }],
    ['我读经完成了、张三呢？', TS, {
      suppressedNonReport: false, needsAdminReview: false, days: 1, userName: '我',
    }],
    ['补了2天、补了3天吗？', TS, {
      suppressedNonReport: false, needsAdminReview: true, days: 2,
      reviewReasons: ['question_form'],
    }],
    ['补2天对吗？', TS, {
      suppressedNonReport: false, needsAdminReview: true, days: 1,
      reviewReasons: ['question_form'],
    }],
    ['今天已读、你们呢？', TS, {
      suppressedNonReport: false, needsAdminReview: true, days: 1,
      reviewReasons: ['question_form'],
    }],
    ['今天讨论后读经完成', TS, {
      needsAdminReview: true, suppressedNonReport: false, rejectedProxyName: '讨论后',
    }],
    ['张三讨论后读经完成', TS, {
      needsAdminReview: true, suppressedNonReport: false, rejectedProxyName: '张三讨论后',
    }],
    ['欧阳娜娜弟兄李四姊妹读经完成', TS, {
      needsAdminReview: true, suppressedNonReport: false,
      rejectedProxyName: '欧阳娜娜弟兄李四姊妹',
    }],
    // 补读1-5：连字符月-日形态（start≤12）不是跨度 5 天；1月5日在
    // 12-31 是未来日期，转人工待审、不按跨度入账（P3 确认）
    ['补读1-5', TS, { days: 1, date: null, needsAdminReview: true, dateInvalid: true }],
    // 无效/未来日期转人工（兜底判定在事件层）
    ['13月40日补读完成', TS, { date: null, needsAdminReview: true, dateInvalid: true }],
    ['12月31-27日补读完成', TS, { date: null, needsAdminReview: true, dateInvalid: true }],
    ['12月27-31日补读完成', Date.parse('2026-07-01T10:00:00+08:00'),
      { date: null, needsAdminReview: true, dateInvalid: true }],
  ];

  test.each(cases)('parse "%s"', (message, timestamp, expected) => {
    expect(parseMessage(message, {}, { timestamp })).toEqual(expect.objectContaining(expected));
  });
});

// ---------------------------------------------------------------------------
// 表驱动：天数兜底提取（纯函数）
// ---------------------------------------------------------------------------
describe('格式回归：天数兜底提取表', () => {
  const cases = [
    ['补读完成三天', { days: 3 }],
    ['读经完成3天', { days: 3 }],
    ['27~31补读完成', { days: 5 }],
    ['13月40日补了3天读经完成', { days: 3 }],
    ['全部补完', { allCatchUp: true }],
    ['读经完成3天5天', { ambiguous: true }],
    ['诗篇23-25读经完成', null],
    ['出埃及记12-14章读经完成', null],
    ['13月40日补读完成', null],
    ['12月31-27日补读完成', null],
    ['今天读经完成，还剩2天未读', null],
    ['读经完成', null],
    // 完成形才接受
    ['补了3天', { days: 3 }],
    ['3天补读完成', { days: 3 }],
    ['完成3天', { days: 3 }],
    ['补完3天', { days: 3 }],
    ['补读3天', { days: 3 }],
    // 序号/剩余/累计/时间偏移绝不误记
    ['读经第5天完成', null],
    ['Day 3读经完成', null],
    ['今天读经完成，还差3天', null],
    ['还有3天没读', null],
    ['欠3天读经完成', null],
    ['剩下2天补读完成', null],
    ['连续打卡30天读经完成', null],
    ['已坚持100天读经完成', null],
    ['共读了20天读经完成', null],
    ['读经完成，3天后出差', null],
    ['3天前补读完成', null],
    ['还没完成3天读经完成', null],
    // 无效日期 + 今天 = 1 天
    ['13月40日今天读经完成', { days: 1 }],
    // 章节剥除：英文书名/读到/单字书名不吞量词
    ['John 3-5读经完成', null],
    ['Ps 23-25读经完成', null],
    ['读到23-25读经完成', null],
    ['多3天补读完成', { days: 3 }],
    // R6：普通拉丁词不是书名缩写，天数不得被剥除
    ['ok 3天补读完成', { days: 3 }],
    // P2-a：Peter 数字后跟天不按章节剥除，兜底=3；
    // Alex/Dan 的 12-30 是月-日不是 19 天跨度
    ['Peter 3天补读完成', { days: 3 }],
    ['Alex 12-30读经完成', null],
    ['Dan 12-30读经完成', null],
    // P3：补读1-5 连字符 span start≤12 跳过，不兜底成跨度 5 天
    ['补读1-5', null],
  ];

  test.each(cases)('fallback "%s"', (message, expected) => {
    const parsed = parseMessage(message, {}, { timestamp: TS }) || {};
    const result = extractFallbackDayCount(message, parsed);
    if (expected === null) expect(result).toBeNull();
    else expect(result).toEqual(expect.objectContaining(expected));
  });
});

// ---------------------------------------------------------------------------
// 入账与待审（合成 db 全链路）
// ---------------------------------------------------------------------------
describe('不静默漏记：入账与待审', () => {
  test('正常汇报入账且不进待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: 'ok-1', message: '读经完成', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.pendingReview).toEqual([]);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('纯闲聊不入队', async () => {
    const { user, jid } = await seedUser({});
    const result = await send({ id: 'chat-1', message: '大家晚上好', jid, name: user.name });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('no_keyword');
    expect(result.pendingReview).toEqual([]);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('无关键字疑似汇报进待审（此前 candidates 被丢弃）', async () => {
    const { user, jid } = await seedUser({});
    const result2 = await send({ id: 'nokw-2', message: '经文看完啦', jid, name: user.name });
    expect(result2.reason).toBe('no_keyword');
    expect(result2.pendingReview).toHaveLength(1);
    expect(result2.pendingReview[0]).toEqual(expect.objectContaining({ type: 'no_keyword', reason: 'no_keyword' }));
    expect(result2.pendingReviewPersisted).toBe(true);
    const pending = await pendingInbox();
    expect(pending.some(item => item.messageId === 'nokw-2' && item.status === 'pending')).toBe(true);
  });

  test('无效日期无天数可兜底：不入账、进待审 invalid_date', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: 'inv-1', message: '13月40日补读完成', jid, name: user.name });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ type: 'pending_review', reason: 'invalid_date', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ messageId: 'inv-1' })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('无效日期但显式天数明确且在上限内：兜底入账并标记 fallback', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: 'fb-1', message: '13月40日补了3天读经完成', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0]).toEqual(expect.objectContaining({ fallback: true, fallbackDays: 3, days: 3 }));
    expect(result.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ messageId: 'fb-1' });
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({
      locked: false, days: 3, fallback: true, fallbackDays: 3, dateSource: 'fallback_days',
    }));
  });

  test('无日期显式天数未被正常路径捕获：兜底入账（中文数字）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 4 });
    const result = await send({ id: 'fb-2', message: '补读完成三天', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0]).toEqual(expect.objectContaining({ fallback: true, fallbackDays: 3 }));
  });

  test('裸范围跨度兜底入账', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const result = await send({ id: 'fb-3', message: '27~31补读完成', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0]).toEqual(expect.objectContaining({ fallback: true, fallbackDays: 5, days: 5 }));
  });

  test('兜底天数超未读余额：不入账、进待审（定案 A 不截断）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 2 });
    const result = await send({ id: 'fb-over', message: '读经完成9天', jid, name: user.name });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ messageId: 'fb-over' })).toHaveLength(0);
  });

  test('兜底天数恰为余额+1 亦进待审（定案 A：余额含今日，无 +1 容差）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 2 });
    const result = await send({ id: 'fb-edge', message: '读经完成3天', jid, name: user.name });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ messageId: 'fb-edge' })).toHaveLength(0);
  });

  test('多个冲突数字含糊：不入账、进待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const result = await send({ id: 'fb-amb', message: '读经完成3天5天', jid, name: user.name });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'ambiguous_fallback_days' }),
    ]);
  });

  test('章节数字不误判为天数：按今日 1 天入账', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: 'chap-1', message: '诗篇23-25读经完成', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0]).toEqual(expect.objectContaining({ days: 1, fallback: false }));
    expect(result.pendingReview).toEqual([]);
  });

  test('全部补完按未读余额入账', async () => {
    const { user, jid } = await seedUser({ unreadDays: 4 });
    const result = await send({ id: 'all-1', message: '全部补完', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0].days).toBe(4);
    expect(result.pendingReview).toEqual([]);
  });

  test('代打卡：一人入账一人未绑定 -> 部分入账 + 待审', async () => {
    const { user: proxyTarget } = await seedUser({ name: '张三', unreadDays: 3 });
    const senderJid = '8613800099999@s.whatsapp.net';
    const result = await send({
      id: 'proxy-1', message: '张三、李四读经完成', jid: senderJid, name: '代报人',
    });
    expect(result.saved).toBe(2); // 张三应用 + 李四锁定记录
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'user_unbound' }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'proxy-1' });
    expect(records.some(r => r.userId === proxyTarget.id && !r.locked)).toBe(true);
    expect(records.some(r => !r.userId && r.locked)).toBe(true);
  });

  test('未绑定发送者汇报进待审 user_unbound', async () => {
    const result = await send({
      id: 'unbound-1', message: '读经完成', jid: '8613800088888@s.whatsapp.net', name: '陌生人',
    });
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'user_unbound' }),
    ]);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('歧义姓名进待审 ambiguous_user', async () => {
    await seedUser({ name: '文文' });
    await seedUser({ name: '文文妈' });
    const result = await send({
      id: 'amb-1', message: '文文爸妈读经完成', jid: '8613800077777@s.whatsapp.net', name: '代报人',
    });
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'ambiguous_user' }),
    ]);
  });

  test('重复汇报且本人已入账：不重复入账、不进待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const first = await send({ id: 'dup-1', message: '读经完成', jid, name: user.name });
    expect(first.saved).toBe(1);
    const second = await send({ id: 'dup-1', message: '读经完成', jid, name: user.name });
    expect(second.saved).toBe(0);
    expect(second.skipped).toBe(1);
    expect(second.pendingReview).toEqual([]);
    expect(await db.getCheckinRecords({ messageId: 'dup-1' })).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('inbox 去重：同一未入账汇报重复处理只留一条待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    await send({ id: 'dedup-1', message: '13月40日补读完成', jid, name: user.name });
    const again = await send({ id: 'dedup-1', message: '13月40日补读完成', jid, name: user.name });
    expect(again.pendingReview).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('异常进待审 exception，不静默丢弃', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const original = db.saveCheckinRecord;
    db.saveCheckinRecord = async () => { throw new Error('synthetic save failure'); };
    try {
      const result = await send({ id: 'exc-1', message: '读经完成', jid, name: user.name });
      expect(result.success).toBe(false);
      expect(result.reason).toBe('exception');
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'exception' }),
      ]);
    } finally {
      db.saveCheckinRecord = original;
    }
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('旧 inbox 条目向后兼容：无 type/reason/status 经 normalize 补 pending 仍挡 gate', async () => {
    await db.saveAutoCheckinConfig({
      ...CONFIG,
      noKeywordInbox: [{
        id: 'legacy-1', groupId: GROUP, date: '2026-12-31', senderId: 'x@lid',
        messageId: 'legacy-msg', rawText: '旧疑似汇报', timestamp: TS,
        // legacy 条目无 status：repository normalize 须补 pending，
        // gate 按 status=pending 查询/过滤才挡得住（P3）
      }],
    });
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toEqual(expect.objectContaining({
      type: 'no_keyword', reason: 'no_keyword', userId: null, details: {}, status: 'pending',
    }));
  });
});

// ---------------------------------------------------------------------------
// 两条 applyAutoCheckin 路径 + 编辑/撤回
// ---------------------------------------------------------------------------
describe('两条路径与编辑/撤回', () => {
  test('orchestrator 路径：无效日期进待审且审计关联待审 id', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const orchestrator = new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
    const result = await orchestrator.applyAutoCheckin(
      { id: 'orch-1', chatId: GROUP, from: { id: jid, name: user.name }, message: '13月40日补读完成', timestamp: TS },
      '事件驱动', true,
    );
    expect(result.pendingReview).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(1);
    // 审计落盘（异步写入，轮询等待）
    const auditFile = path.join(tempDir, `auto-checkin-audit-${new Date().toISOString().slice(0, 10)}.json`);
    let entries = [];
    for (let i = 0; i < 50; i += 1) {
      try {
        entries = JSON.parse(await fs.readFile(auditFile, 'utf-8'));
        if (entries.some(entry => entry.messageId === 'orch-1')) break;
      } catch { /* 未落盘 */ }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const audit = entries.find(entry => entry.messageId === 'orch-1');
    expect(audit).toBeTruthy();
    expect(audit.details.reason).toBe('invalid_date');
    expect(audit.details.pendingReviewIds).toEqual(result.pendingReviewIds);
  });

  test('publisher 路径：无关键字疑似进待审且审计关联待审 id', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const audits = [];
    const methods = createCheckinEventPublisherMethods({
      buildUserLookupMap,
      db,
      detectAndSave,
      appendAutoCheckinAuditLog: async (entry) => { audits.push(entry); },
    });
    const result = await methods.applyAutoCheckin(
      { id: 'pub-1', chatId: GROUP, from: { id: jid, name: user.name }, message: '经文看完啦', timestamp: TS },
      '实时', true,
    );
    expect(result.pendingReview).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(1);
    expect(audits).toHaveLength(1);
    expect(audits[0].details.reason).toBe('no_keyword');
    expect(audits[0].details.pendingReviewIds).toEqual(result.pendingReviewIds);
  });

  test('编辑：旧待审关闭、新文本入账，不重复', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const orchestrator = new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
    await orchestrator.applyAutoCheckin(
      { id: 'edit-pending-1', chatId: GROUP, from: { id: jid, name: user.name }, message: '13月40日补读完成', timestamp: TS },
      '事件驱动', true,
    );
    expect(await pendingInbox()).toHaveLength(1);

    const edited = await orchestrator.applyEditedCheckin({
      id: 'edit-pending-1', chatId: GROUP,
      from: { id: jid, name: user.name }, message: '读经完成', timestamp: TS,
    });
    expect(edited.closedPendingIds).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(0);
    const records = await db.getCheckinRecords({ messageId: 'edit-pending-1' });
    expect(records).toHaveLength(1);
    expect(records[0].locked).toBe(false);
  });

  test('编辑后仍无效：旧待审关闭、新待审一条，不并存', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const orchestrator = new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
    await orchestrator.applyAutoCheckin(
      { id: 'edit-pending-2', chatId: GROUP, from: { id: jid, name: user.name }, message: '13月40日补读完成', timestamp: TS },
      '事件驱动', true,
    );
    await orchestrator.applyEditedCheckin({
      id: 'edit-pending-2', chatId: GROUP,
      from: { id: jid, name: user.name }, message: '14月41日补读完成', timestamp: TS,
    });
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].rawText).toBe('14月41日补读完成');
    expect(await db.getCheckinRecords({ messageId: 'edit-pending-2' })).toHaveLength(0);
  });

  test('撤回：旧待审关闭', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const orchestrator = new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
    await orchestrator.applyAutoCheckin(
      { id: 'revoke-pending-1', chatId: GROUP, from: { id: jid, name: user.name }, message: '13月40日补读完成', timestamp: TS },
      '事件驱动', true,
    );
    expect(await pendingInbox()).toHaveLength(1);
    const revoked = await orchestrator.applyRevokedCheckin({
      id: 'revoke-pending-1', chatId: GROUP, from: { id: jid, name: user.name }, timestamp: TS,
    });
    expect(revoked.closedPendingIds).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 双审整改回归（P0/P1/P2）：部分入账、兜底误记、编辑受保护、重复佐证、
// 队列灌水、id revision、未绑定多目标、激活、累计上限、相对日期、逐项持久化
// ---------------------------------------------------------------------------
describe('双审整改回归', () => {
  test('无效日期+今天：兜底 1 天入账', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: 'fb-today', message: '13月40日今天读经完成', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0]).toEqual(expect.objectContaining({ days: 1, fallback: true }));
    expect(result.pendingReview).toEqual([]);
  });

  test('连续/剩余说法只按今日 1 天入账，不误记大数字', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const streak = await send({ id: 'streak-1', message: '连续打卡30天读经完成', jid, name: user.name });
    expect(streak.saved).toBe(1);
    expect(streak.results[0].days).toBe(1);
    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 3 });
    const remaining = await send({ id: 'remain-1', message: '今天读经完成，还差3天', jid: jid2, name: user2.name });
    expect(remaining.saved).toBe(1);
    expect(remaining.results[0].days).toBe(1);
  });

  test('英文章节/读到章节按今日 1 天入账，日期不误判', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const john = await send({ id: 'john-1', message: 'John 3-5读经完成', jid, name: user.name });
    expect(john.saved).toBe(1);
    expect(john.results[0]).toEqual(expect.objectContaining({ days: 1, date: '2026-12-31' }));
    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 3 });
    const upto = await send({ id: 'upto-1', message: '读到23-25读经完成', jid: jid2, name: user2.name });
    expect(upto.saved).toBe(1);
    expect(upto.results[0]).toEqual(expect.objectContaining({ days: 1, date: '2026-12-31' }));
  });

  test('编辑锁定记录：不覆盖且重新入队挡 gate，不静默丢', async () => {
    const now = Date.now();
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const orchestrator = new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
    await orchestrator.applyAutoCheckin(
      { id: 'edit-locked-1', chatId: GROUP, from: { id: jid, name: user.name }, message: '读经完成', timestamp: now },
      '事件驱动', true,
    );
    const before = await db.getCheckinRecords({ messageId: 'edit-locked-1' });
    await db.updateCheckinRecordLockById(before[0].id, true);
    const edited = await orchestrator.applyEditedCheckin({
      id: 'edit-locked-1', chatId: GROUP,
      from: { id: jid, name: user.name }, message: '二日读经完成', timestamp: now,
    });
    const after = await db.getCheckinRecords({ messageId: 'edit-locked-1' });
    expect(after).toHaveLength(1);
    expect(after[0]).toEqual(expect.objectContaining({ content: '读经完成', locked: true }));
    expect(edited.pendingReviewIds).toHaveLength(1);
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toEqual(expect.objectContaining({
      messageId: 'edit-locked-1', reason: 'edit_protected_record', rawText: '二日读经完成',
    }));
  });

  test('代打卡部分入账后编辑：旧待审不消失，仍有一条挡 gate', async () => {
    const now = Date.now();
    await seedUser({ name: '张三', unreadDays: 3 });
    const orchestrator = new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
    await orchestrator.applyAutoCheckin(
      {
        id: 'edit-proxy-1', chatId: GROUP,
        from: { id: '8613800099998@s.whatsapp.net', name: '代报人' },
        message: '张三、李四读经完成', timestamp: now,
      },
      '事件驱动', true,
    );
    expect(await pendingInbox()).toHaveLength(1);
    await orchestrator.applyEditedCheckin({
      id: 'edit-proxy-1', chatId: GROUP,
      from: { id: '8613800099998@s.whatsapp.net', name: '代报人' },
      message: '张三、李四补读完成', timestamp: now,
    });
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].messageId).toBe('edit-proxy-1');
    const records = await db.getCheckinRecords({ messageId: 'edit-proxy-1' });
    // 李四锁定记录受保护保留；张三可删记录随编辑撤销
    expect(records.some(r => !r.userId && r.locked)).toBe(true);
    expect(records.some(r => r.userId && !r.locked)).toBe(false);
  });

  // P1-a 第三轮整改：跨消息同日同内容默认 1 天重复不双记也不静默丢，
  // 进待审 duplicate_same_day_review；不同内容/显式补读仍处理。
  test('同日新 messageId 重报读经完成：第二次进待审、只入账 1 天', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const first = await send({ id: 'dup-day-1', message: '读经完成', jid, name: user.name });
    expect(first.saved).toBe(1);
    const repeat = await send({ id: 'dup-day-2', message: '读经完成', jid, name: user.name });
    expect(repeat.saved).toBe(0);
    expect(repeat.skipped).toBe(1);
    expect(repeat.pendingReview).toEqual([
      expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records).toHaveLength(1);
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(1);
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toEqual(expect.objectContaining({
      messageId: 'dup-day-2', reason: 'duplicate_same_day_review', status: 'pending',
    }));
    const different = await send({ id: 'dup-day-3', message: '二日补读完成', jid, name: user.name });
    expect(different.saved).toBe(1);
  });

  test('重处理解析到不同用户：不双记，进待审挡 gate', async () => {
    const jid = '8613800066666@s.whatsapp.net';
    const { user: userA } = await seedUser({ name: '甲用户', unreadDays: 3, jid });
    const { user: userB } = await seedUser({ name: '乙用户', unreadDays: 3 });
    const messageObj = {
      id: 'reprocess-1', chatId: GROUP,
      from: { id: jid, name: '发送者' }, message: '读经完成', timestamp: TS,
    };
    const first = await detectAndSave(
      messageObj, CONFIG, db,
      buildUserLookupMap([{ ...userA, whatsapp_contact_id: jid }]),
    );
    expect(first.saved).toBe(1);
    // 同一发送者、同一消息，用户解析变化为乙用户
    const second = await detectAndSave(
      messageObj, CONFIG, db,
      buildUserLookupMap([{ ...userB, whatsapp_contact_id: jid }]),
    );
    expect(second.saved).toBe(0);
    expect(second.skipped).toBe(1);
    expect(second.pendingReview).toHaveLength(1);
    const records = await db.getCheckinRecords({ messageId: 'reprocess-1' });
    expect(records).toHaveLength(1);
    expect(records[0].userId).toBe(userA.id);
  });

  test('关键字统计/讨论消息不入队（isReportLike 结合汇报形态）', async () => {
    expect(isReportLikeMessage({ message: '未读统计：张三读经完成' }, CONFIG)).toBe(false);
    expect(isReportLikeMessage({ message: '大家讨论一下读经完成的标准' }, CONFIG)).toBe(false);
    expect(isReportLikeMessage({ message: '你们读经完成了吗' }, CONFIG)).toBe(false);
    expect(isReportLikeMessage({ message: '读经完成' }, CONFIG)).toBe(true);
    const { user, jid } = await seedUser({});
    const stats = await send({ id: 'stats-1', message: '未读统计：已读12人，未读5人', jid, name: user.name });
    expect(stats.pendingReview).toEqual([]);
    expect(await pendingInbox()).toHaveLength(0);
    // N2 复审整改：已解析事件入账失败（异常）一律入队，不受讨论标记
    // 过滤——过滤只用于无关键字 suspected，正常统计/讨论不灌队列（上）。
    // 第四轮 P1-c 后「讨论…读经完成」本身零事件不入队（见第四轮回归），
    // 这里用真实汇报行+讨论标记尾巴验证异常入队不被标记过滤。
    const original = db.saveCheckinRecord;
    db.saveCheckinRecord = async () => { throw new Error('synthetic save failure'); };
    try {
      const discussed = await send({
        id: 'discuss-1', message: '读经完成，晚上讨论分享', jid, name: user.name,
      });
      expect(discussed.pendingReview).toEqual([
        expect.objectContaining({ reason: 'exception' }),
      ]);
    } finally {
      db.saveCheckinRecord = original;
    }
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('未绑定多目标不合并：李四、王五各一条待审', async () => {
    const result = await send({
      id: 'unbound-multi-1', message: '李四、王五读经完成',
      jid: '8613800055555@s.whatsapp.net', name: '代报人',
    });
    expect(result.pendingReview).toHaveLength(2);
    const pending = await pendingInbox();
    expect(pending.map(item => item.userName).sort()).toEqual(['李四', '王五']);
    expect(pending.every(item => item.reason === 'user_unbound')).toBe(true);
    const records = await db.getCheckinRecords({ messageId: 'unbound-multi-1' });
    expect(records).toHaveLength(2);
    expect(records.every(r => r.locked)).toBe(true);
  });

  test('编辑后同文重入队：inbox id 加 revision 不复用', async () => {
    const now = Date.now();
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const orchestrator = new CheckinOrchestrator({ db, messageBus: new EventEmitter() });
    await orchestrator.applyAutoCheckin(
      { id: 'edit-same-1', chatId: GROUP, from: { id: jid, name: user.name }, message: '13月40日补读完成', timestamp: now },
      '事件驱动', true,
    );
    const firstPending = await pendingInbox();
    expect(firstPending).toHaveLength(1);
    await orchestrator.applyEditedCheckin({
      id: 'edit-same-1', chatId: GROUP,
      from: { id: jid, name: user.name }, message: '13月40日补读完成', timestamp: now,
    });
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].id).not.toBe(firstPending[0].id);
    const superseded = await db.listNoKeywordInbox({ groupId: GROUP, status: 'superseded', limit: 100 });
    expect(superseded.map(item => item.id)).toContain(firstPending[0].id);
  });

  test('兜底未绑定者仍走 pending activation', async () => {
    const result = await send({
      id: 'unbound-fb-1', message: '补读完成三天',
      jid: '8613800044444@s.whatsapp.net', name: '陌生人',
    });
    expect(result.pendingActivation).toBe(true);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'user_unbound' }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'unbound-fb-1' });
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({ locked: true, days: 3 }));
  });

  test('多行兜底累计消耗余额上限', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'fb-multi-1', message: '补读完成3天；补读完成3天', jid, name: user.name,
    });
    expect(result.saved).toBe(1);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit' }),
    ]);
  });

  test('兜底保留相对日期偏移：昨天完成2天落在昨天', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: 'fb-rel-1', message: '昨天读经完成2天', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0]).toEqual(expect.objectContaining({ days: 2, date: '2026-12-30' }));
  });

  test('候选缺 messageId 不得报 persisted（逐项结果）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: null, message: '13月40日补读完成', jid, name: user.name });
    expect(result.pendingReviewPersisted).toBe(false);
    expect(result.pendingReview[0].persisted).toBe(false);
    expect(result.pendingReviewIds).toEqual([]);
    expect(await pendingInbox()).toHaveLength(0);
    const appended = await db.appendNoKeywordInbox([{
      id: 'bad-1', type: 'pending_review', reason: 'invalid_date',
      groupId: GROUP, messageId: 'bad-msg', rawText: '13月40日补读完成',
    }]);
    expect(appended.results).toEqual([{ id: null, persisted: false }]);
  });

  test('reason 不降级为 duplicate', async () => {
    const base = {
      id: 'reason-1', type: 'pending_review', groupId: GROUP, date: '2026-12-31',
      messageId: 'reason-msg', rawText: '李四读经完成', userName: '李四', timestamp: TS,
    };
    await db.appendNoKeywordInbox([{ ...base, reason: 'user_unbound' }]);
    await db.appendNoKeywordInbox([{ ...base, reason: 'duplicate_unrecorded' }]);
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].reason).toBe('user_unbound');
  });
});

// ---------------------------------------------------------------------------
// 第二阶段复审整改（N1/N2/R1/R2/R3/R6/R7）
// ---------------------------------------------------------------------------
describe('复审整改回归', () => {
  test('N1 同内容两天都入账', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const day1 = await send({
      id: 'n1-day1', message: '读经完成', jid, name: user.name,
      timestamp: Date.parse('2026-12-30T17:00:00+08:00'),
    });
    const day2 = await send({ id: 'n1-day2', message: '读经完成', jid, name: user.name });
    expect(day1.saved).toBe(1);
    expect(day2.saved).toBe(1);
    expect(day2.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records.map(r => r.date).sort()).toEqual(['2026-12-30', '2026-12-31']);
  });

  test('N1 同日两次真实补读都入账（早晚各补一次）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const morning = await send({ id: 'n1-am', message: '补了2天', jid, name: user.name });
    const evening = await send({ id: 'n1-pm', message: '补了2天', jid, name: user.name });
    expect(morning.saved).toBe(1);
    expect(evening.saved).toBe(1);
    expect(evening.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records).toHaveLength(2);
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(4);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('N2 部分入账+标记词仍入待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'n2-marker', message: '读经完成；13月40日补读完成，晚上分享会见',
      jid, name: user.name,
    });
    expect(result.saved).toBe(1);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'invalid_date', userId: user.id }),
    ]);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('N2 部分入账+问号仍入待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'n2-question', message: '读经完成；13月40日补读完成，对吗？',
      jid, name: user.name,
    });
    expect(result.saved).toBe(1);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'invalid_date', userId: user.id }),
    ]);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('R1 无效日期+其他审核原因：fallback 只清 invalid_date，仍锁定待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const parsed = parseMessage('13月40日还没完成补了3天读经完成', {}, { timestamp: TS });
    expect(parsed.reviewReasons).toEqual(
      expect.arrayContaining(['invalid_date', 'negated_completion']),
    );
    const result = await send({
      id: 'r1-negated', message: '13月40日还没完成补了3天读经完成', jid, name: user.name,
    });
    expect(result.saved).toBe(1); // 锁定记录已保存，但未应用
    expect(result.results[0]).toEqual(expect.objectContaining({ locked: true, days: 3 }));
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'negated_completion', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'r1-negated' });
    expect(records).toHaveLength(1);
    expect(records[0].locked).toBe(true);
    const pending = await pendingInbox();
    expect(pending[0].details.reviewReasons).toEqual(['negated_completion']);
  });

  test('R2 Opus 例子：正常行记消耗，混合行合计不超余额+1，超限进待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'r2-opus', message: '二日补读完成；补了3天', jid, name: user.name,
    });
    expect(result.saved).toBe(1);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].days).toBe(2);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'days_over_balance', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'r2-opus' });
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBeLessThanOrEqual(4);
  });

  test('R2 正常行消耗计入兜底上限；兜底行消耗计入后续正常行', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const normalFirst = await send({
      id: 'r2-normal-first', message: '二日补读完成；补读完成3天', jid, name: user.name,
    });
    expect(normalFirst.saved).toBe(1);
    expect(normalFirst.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit' }),
    ]);
    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 3 });
    const fallbackFirst = await send({
      id: 'r2-fallback-first', message: '补读完成3天；二日补读完成', jid: jid2, name: user2.name,
    });
    expect(fallbackFirst.saved).toBe(1);
    expect(fallbackFirst.pendingReview).toEqual([
      expect.objectContaining({ reason: 'days_over_balance' }),
    ]);
  });

  test('R3 persisted 与 ids 逐项一致：部分丢弃不连坐已持久化项', async () => {
    const candidate = (id, messageId) => ({
      id, type: 'pending_review', reason: 'invalid_date', groupId: GROUP,
      date: '2026-12-31', messageId, rawText: '13月40日补读完成', timestamp: TS,
    });
    const fakeDb = {
      appendNoKeywordInbox: async () => ({
        success: true,
        results: [{ id: 'kept-1', persisted: true }, { id: null, persisted: false }],
        ids: ['kept-1', null],
      }),
    };
    const result = await enqueuePendingReview(fakeDb, [
      candidate('c1', 'r3-msg-1'), candidate('c2', 'r3-msg-2'),
    ]);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ id: 'kept-1', persisted: true }),
      expect.objectContaining({ id: null, persisted: false }),
    ]);
    expect(result.pendingReviewIds).toEqual(['kept-1']);
    expect(result.pendingReviewPersisted).toBe(false);
    expect(result.pendingReviewError).toBe('inbox_candidate_dropped');
  });

  test('R6 ok 3天补读完成不丢天数', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const result = await send({ id: 'r6-ok', message: 'ok 3天补读完成', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.results[0].days).toBe(3);
    expect(result.pendingReview).toEqual([]);
  });

  test('R7 未绑定兜底保留双 reason，锁定天数可信化', async () => {
    const result = await send({
      id: 'r7-unbound', message: '13月40日补读完成3天5天',
      jid: '8613800033333@s.whatsapp.net', name: '陌生人',
    });
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'user_unbound' }),
    ]);
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].details.reviewReasons).toEqual(expect.arrayContaining([
      'invalid_date', 'ambiguous_fallback_days', 'user_unbound',
    ]));
    const records = await db.getCheckinRecords({ messageId: 'r7-unbound' });
    expect(records).toHaveLength(1);
    // 含糊天数不可信：锁定记录只记 1 天，不写 3/5 任一猜测值
    expect(records[0]).toEqual(expect.objectContaining({ locked: true, days: 1 }));
  });

  test('R7 未绑定+无效日期+明确天数：双 reason 保留，锁定记明确天数', async () => {
    const result = await send({
      id: 'r7-unbound-days', message: '13月40日补了3天读经完成',
      jid: '8613800022222@s.whatsapp.net', name: '陌生人',
    });
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'user_unbound' }),
    ]);
    const pending = await pendingInbox();
    expect(pending[0].details.reviewReasons).toEqual(expect.arrayContaining([
      'invalid_date', 'user_unbound',
    ]));
    const records = await db.getCheckinRecords({ messageId: 'r7-unbound-days' });
    expect(records[0]).toEqual(expect.objectContaining({ locked: true, days: 3 }));
  });
});

// ---------------------------------------------------------------------------
// 第三轮复审整改（P1-a/P1-b/P2-a/P3）
// ---------------------------------------------------------------------------
describe('第三轮复审整改回归', () => {
  test('P1-a 余额 0 读经完成：入账 0 幂等忽略，不进待审（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    for (const id of ['p1a-zero-1', 'p1a-zero-2']) {
      const result = await send({ id, message: '读经完成', jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(result.reason).toBe('idempotent_zero_balance');
    }
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P1-a 显式补读同日两次超余额：第二次进待审；不超余额都入账', async () => {
    // 余额 2：补了2天后余额 0，再补了2天超余额（重复不加 +1），进待审
    const { user, jid } = await seedUser({ unreadDays: 2 });
    const first = await send({ id: 'p1a-over-1', message: '补了2天', jid, name: user.name });
    expect(first.saved).toBe(1);
    const repeat = await send({ id: 'p1a-over-2', message: '补了2天', jid, name: user.name });
    expect(repeat.saved).toBe(0);
    expect(repeat.pendingReview).toEqual([
      expect.objectContaining({ reason: 'days_over_balance', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(2);
    // 显式 1 天补读余额允许时两次都入账（不按默认今日完成拦）
    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 3 });
    const one1 = await send({ id: 'p1a-one-1', message: '补了1天', jid: jid2, name: user2.name });
    const one2 = await send({ id: 'p1a-one-2', message: '补了1天', jid: jid2, name: user2.name });
    expect(one1.saved).toBe(1);
    expect(one2.saved).toBe(1);
    expect(one2.pendingReview).toEqual([]);
  });

  test('P1-a 全部补完同日重复：第二次余额 0 入账 0 幂等忽略（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const first = await send({ id: 'p1a-all-1', message: '全部补完', jid, name: user.name });
    expect(first.saved).toBe(1);
    expect(first.results[0].days).toBe(3);
    const repeat = await send({ id: 'p1a-all-2', message: '全部补完', jid, name: user.name });
    expect(repeat.saved).toBe(0);
    expect(repeat.pendingReview).toEqual([]);
    expect(repeat.reason).toBe('idempotent_zero_balance');
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(3);
  });

  test('P1-b 关键字命中零事件统计/讨论消息不进待审', async () => {
    // 自定义关键字跨分行符号命中整条、逐行无关键字零事件零候选，
    // 走 parsed_no_event 分支：统计/讨论形态被 isReportLikeMessage 过滤
    const { user, jid } = await seedUser({});
    const config = { ...CONFIG, keywords: ['统计；读经计划', '讨论；读经计划'] };
    const stats = await send({
      id: 'p1b-stats', message: '未读统计；读经计划完成率80%', jid, name: user.name, config,
    });
    expect(stats.saved).toBe(0);
    expect(stats.reason).toBe('parsed_no_event');
    expect(stats.pendingReview).toEqual([]);
    const discuss = await send({
      id: 'p1b-discuss', message: '讨论；读经计划的标准', jid, name: user.name, config,
    });
    expect(discuss.saved).toBe(0);
    expect(discuss.pendingReview).toEqual([]);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P2-a 已知用户 Dan：按人名解析日期并入账到 Dan', async () => {
    const parsed = parseMessage('Dan 12-30读经完成', {}, {
      timestamp: TS, knownUserNames: ['Dan'],
    });
    expect(parsed).toEqual(expect.objectContaining({
      userName: 'Dan', days: 1, date: '2026-12-30', needsAdminReview: false,
    }));
    const { user: dan } = await seedUser({ name: 'Dan', unreadDays: 3 });
    const result = await send({
      id: 'p2a-dan', message: 'Dan 12-30读经完成',
      jid: '8613800011111@s.whatsapp.net', name: '代报人',
    });
    expect(result.saved).toBe(1);
    expect(result.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ messageId: 'p2a-dan' });
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({
      userId: dan.id, date: '2026-12-30', days: 1, locked: false,
    }));
  });

  test('P3 异常只靠 keywordHit 入队（非汇报形态、零已解析事件）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const original = db.getCheckinRecords;
    const originalFresh = db.getUserById;
    db.getCheckinRecords = async () => { throw new Error('synthetic records failure'); };
    db.getUserById = async () => ({ ...user, unreadDays: undefined });
    try {
      // 非汇报标记使 isReportLikeMessage=false；余额推导查记录
      // 时异常，parsedEventCount=0/无候选/未入账，只剩
      // keywordHit 触发入队（定案 A 后 allCatchUp 不再查历史
      // 推导，改以余额缺失推导触发同一异常路径）
      const result = await detectAndSave(
        {
          id: 'p3-exc-kw', chatId: GROUP,
          from: { id: jid, name: user.name },
          message: '全部补完，未读统计', timestamp: TS,
        },
        CONFIG, db,
        buildUserLookupMap([{ ...user, whatsapp_contact_id: jid, unreadDays: undefined }]),
      );
      expect(result.success).toBe(false);
      expect(result.reason).toBe('exception');
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'exception' }),
      ]);
    } finally {
      db.getCheckinRecords = original;
      db.getUserById = originalFresh;
    }
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P3 未读余额非有限值：兜底进待审不绕上限', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    // 第七轮起 extract 余额取新鲜用户（getUserById），损坏须
    // 同时出现在新鲜读数与快照才模拟数据损坏；仅快照损坏时
    // 新鲜余额为准（见第七轮 F1 余额来源）。
    const original = db.getUserById;
    db.getUserById = async () => ({ ...user, unreadDays: Infinity });
    let result;
    try {
      result = await detectAndSave(
        {
          id: 'p3-nan-balance', chatId: GROUP,
          from: { id: jid, name: user.name },
          message: '补读完成三天', timestamp: TS,
        },
        CONFIG, db,
        buildUserLookupMap([{ ...user, whatsapp_contact_id: jid, unreadDays: Infinity }]),
      );
    } finally {
      db.getUserById = original;
    }
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ messageId: 'p3-nan-balance' })).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 第四轮复审整改（P1-1/P1-c/P2/P3）
// ---------------------------------------------------------------------------
describe('第四轮复审整改回归', () => {
  test('P1-1 余额 0「补了1天」明确增量整条进待审不入账（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    for (const id of ['p11-one-1', 'p11-one-2', 'p11-one-3']) {
      const result = await send({ id, message: '补了1天', jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
      ]);
    }
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(3);
  });

  test('P1-1 余额 3「补了2天」发两次：第二次进待审（2 > 余额 1）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const first = await send({ id: 'p11-two-1', message: '补了2天', jid, name: user.name });
    expect(first.saved).toBe(1);
    const repeat = await send({ id: 'p11-two-2', message: '补了2天', jid, name: user.name });
    expect(repeat.saved).toBe(0);
    expect(repeat.pendingReview).toEqual([
      expect.objectContaining({ reason: 'days_over_balance', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(2);
  });

  test('P1-1「1日读经完成」同日重复进待审（行首裸 1日 非显式天数）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const first = await send({ id: 'p11-date-1', message: '1日读经完成', jid, name: user.name });
    expect(first.saved).toBe(1);
    const repeat = await send({ id: 'p11-date-2', message: '1日读经完成', jid, name: user.name });
    expect(repeat.saved).toBe(0);
    expect(repeat.pendingReview).toEqual([
      expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(1);
  });

  test('P1-c 默认配置字面统计/讨论消息：不入账、不进待审、不挡 gate', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    for (const [id, message] of [
      ['p1c-stats', '未读统计读经完成'],
      ['p1c-discuss', '讨论读经完成的标准'],
    ]) {
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(await db.getCheckinRecords({ messageId: id })).toHaveLength(0);
    }
    // gate 按 pending 待审挡发送：队列为空即不挡
    expect(await pendingInbox()).toHaveLength(0);
    // 真实代打卡（真实人名+完成）不误伤
    const { user: zhangsan } = await seedUser({ name: '王小明', unreadDays: 3 });
    const proxy = await send({
      id: 'p1c-proxy', message: '王小明读经完成',
      jid: '8613800099997@s.whatsapp.net', name: '代报人',
    });
    expect(proxy.saved).toBe(1);
    expect(proxy.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ messageId: 'p1c-proxy' });
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({ userId: zhangsan.id, locked: false }));
  });

  test('P2 成员 John 在场：他人 John 3-5 按章节自报，John 12-30 按人名+日期', async () => {
    const parsedChapter = parseMessage('John 3-5读经完成', {}, {
      timestamp: TS, knownUserNames: ['John'],
    });
    expect(parsedChapter).toEqual(expect.objectContaining({
      userName: null, days: 1, date: null, needsAdminReview: false,
    }));
    const parsedDate = parseMessage('John 12-30读经完成', {}, {
      timestamp: TS, knownUserNames: ['John'],
    });
    expect(parsedDate).toEqual(expect.objectContaining({
      userName: 'John', days: 1, date: '2026-12-30', needsAdminReview: false,
    }));
    // 兜底同样不把已知人名后的章节跨度当补读天数
    expect(extractFallbackDayCount('John 23-25读经完成', {}, {
      knownUserNames: ['John'], timestamp: TS,
    })).toBeNull();

    const { user: john } = await seedUser({ name: 'John', unreadDays: 3 });
    const { user: sender, jid } = await seedUser({ unreadDays: 3 });
    const chapter = await send({ id: 'p2-john-chap', message: 'John 3-5读经完成', jid, name: sender.name });
    expect(chapter.saved).toBe(1);
    expect(chapter.pendingReview).toEqual([]);
    const chapterRecords = await db.getCheckinRecords({ messageId: 'p2-john-chap' });
    expect(chapterRecords).toHaveLength(1);
    expect(chapterRecords[0]).toEqual(expect.objectContaining({
      userId: sender.id, date: '2026-12-31', days: 1, locked: false,
    }));
    expect(await db.getCheckinRecords({ userId: john.id })).toHaveLength(0);

    const proxy = await send({
      id: 'p2-john-date', message: 'John 12-30读经完成',
      jid: '8613800099996@s.whatsapp.net', name: '代报人',
    });
    expect(proxy.saved).toBe(1);
    expect(proxy.pendingReview).toEqual([]);
    const proxyRecords = await db.getCheckinRecords({ messageId: 'p2-john-date' });
    expect(proxyRecords).toHaveLength(1);
    expect(proxyRecords[0]).toEqual(expect.objectContaining({
      userId: john.id, date: '2026-12-30', days: 1, locked: false,
    }));
  });

  test('P2 duplicate guard fail-closed：getCheckinRecords 读失败整条进待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const original = db.getCheckinRecords;
    db.getCheckinRecords = async () => { throw new Error('synthetic records failure'); };
    let result;
    try {
      result = await send({ id: 'p2-failclosed', message: '读经完成', jid, name: user.name });
    } finally {
      db.getCheckinRecords = original;
    }
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ messageId: 'p2-failclosed' })).toHaveLength(0);
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].details).toEqual(expect.objectContaining({ duplicateCheckFailed: true }));
  });

  test('P2 显式重复无新鲜余额（getUserById 取不到）进待审，不用旧快照放行', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const first = await send({ id: 'p2-fresh-1', message: '补了2天', jid, name: user.name });
    expect(first.saved).toBe(1);
    const original = db.getUserById;
    db.getUserById = async () => null;
    let repeat;
    try {
      repeat = await send({ id: 'p2-fresh-2', message: '补了2天', jid, name: user.name });
    } finally {
      db.getUserById = original;
    }
    expect(repeat.saved).toBe(0);
    expect(repeat.pendingReview).toEqual([
      expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(2);
  });

  test('P2 plain 重复换措辞/尾随 emoji 命中；plain 与显式补读可同日并存', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    expect((await send({ id: 'p2-plain-1', message: '读经完成', jid, name: user.name })).saved).toBe(1);
    const reworded = await send({ id: 'p2-plain-2', message: '今日读经完成', jid, name: user.name });
    expect(reworded.saved).toBe(0);
    expect(reworded.pendingReview).toEqual([
      expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
    ]);

    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 3 });
    expect((await send({ id: 'p2-emoji-1', message: '读经完成', jid: jid2, name: user2.name })).saved).toBe(1);
    const emoji = await send({ id: 'p2-emoji-2', message: '读经完成✅', jid: jid2, name: user2.name });
    expect(emoji.saved).toBe(0);
    expect(emoji.pendingReview).toEqual([
      expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user2.id }),
    ]);

    // 显式补读尾随 emoji 同文归一化：余额 3 补 2 后余 1，重复 2 超余额进待审
    const { user: user3, jid: jid3 } = await seedUser({ unreadDays: 3 });
    expect((await send({ id: 'p2-exp-1', message: '补了2天', jid: jid3, name: user3.name })).saved).toBe(1);
    const explicitEmoji = await send({ id: 'p2-exp-2', message: '补了2天✅', jid: jid3, name: user3.name });
    expect(explicitEmoji.saved).toBe(0);
    expect(explicitEmoji.pendingReview).toEqual([
      expect.objectContaining({ reason: 'days_over_balance', userId: user3.id }),
    ]);

    // plain 今日完成之后显式补 1 天是真实补读，不被 plain 不变式误拦
    const { user: user4, jid: jid4 } = await seedUser({ unreadDays: 3 });
    expect((await send({ id: 'p2-coexist-1', message: '读经完成', jid: jid4, name: user4.name })).saved).toBe(1);
    const explicit = await send({ id: 'p2-coexist-2', message: '补了1天', jid: jid4, name: user4.name });
    expect(explicit.saved).toBe(1);
    expect(explicit.pendingReview).toEqual([]);
  });

  test('P3「补读1-5」不按跨度入账，进待审 invalid_date', async () => {
    const { user, jid } = await seedUser({ unreadDays: 6 });
    const result = await send({ id: 'p3-span-1', message: '补读1-5', jid, name: user.name });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'invalid_date', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ messageId: 'p3-span-1' })).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 第五轮复审整改（P1 显式类型匹配 / P2 suppression 与窗口外日期 / P3）
// ---------------------------------------------------------------------------
describe('第五轮复审整改回归', () => {
  test('P1 余额 0 显式换措辞四条全部整条进待审不入账（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    for (const [id, message] of [
      ['p5-exp-1', '补了1天'],
      ['p5-exp-2', '补读1天'],
      ['p5-exp-3', '1天补读完成'],
      ['p5-exp-4', '补完1天'],
    ]) {
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
      ]);
      expect(await db.getCheckinRecords({ messageId: id })).toHaveLength(0);
    }
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(4);
  });

  test('P1 余额充足早晚两次显式补读（换措辞）都入账保留', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const morning = await send({ id: 'p5-ok-1', message: '补了1天', jid, name: user.name });
    expect(morning.saved).toBe(1);
    expect(morning.pendingReview).toEqual([]);
    const evening = await send({ id: 'p5-ok-2', message: '补读1天', jid, name: user.name });
    expect(evening.saved).toBe(1);
    expect(evening.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records).toHaveLength(2);
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(2);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P2「已经读经完成」剥副词后自报入账，不静默丢', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({ id: 'p5-already-1', message: '已经读经完成', jid, name: user.name });
    expect(result.saved).toBe(1);
    expect(result.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ messageId: 'p5-already-1' });
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({
      userId: user.id, date: '2026-12-31', days: 1, locked: false,
    }));
  });

  test('P2 被拒前缀恢复进 user_unbound 待审，不抑制、不回退发送者', async () => {
    const { user: sender, jid } = await seedUser({ unreadDays: 3 });
    await seedUser({ name: '张三', unreadDays: 3 });
    await seedUser({ name: '李四', unreadDays: 3 });
    for (const [id, message] of [
      ['p5-rej-1', '大家读经完成'],
      ['p5-rej-2', '谁读经完成了'],
      ['p5-rej-3', '今天讨论后读经完成'],
      ['p5-rej-4', '张三讨论后读经完成'],
      ['p5-rej-5', '欧阳娜娜弟兄李四姊妹读经完成'],
    ]) {
      const result = await send({ id, message, jid, name: sender.name });
      expect(result.saved).toBe(1); // 锁定记录入待审，不是已应用入账
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'user_unbound' }),
      ]);
      const records = await db.getCheckinRecords({ messageId: id });
      expect(records).toHaveLength(1);
      expect(records[0].locked).toBe(true);
      expect(records[0].userId).not.toBe(sender.id);
    }
    // 纯非汇报仍抑制：不入账、不进待审
    for (const [id, message] of [
      ['p5-sup-1', '未读统计读经完成'],
      ['p5-sup-2', '讨论读经完成的标准'],
    ]) {
      const result = await send({ id, message, jid, name: sender.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(await db.getCheckinRecords({ messageId: id })).toHaveLength(0);
    }
    expect(await pendingInbox()).toHaveLength(5);
  });

  test('P2 多名连写「张三弟兄李四姊妹读经完成」不静默丢（进待审）', async () => {
    const { user: sender, jid } = await seedUser({ unreadDays: 3 });
    await seedUser({ name: '张三', unreadDays: 3 });
    await seedUser({ name: '李四', unreadDays: 3 });
    const result = await send({
      id: 'p5-multi-1', message: '张三弟兄李四姊妹读经完成', jid, name: sender.name,
    });
    // 第六轮 P3 补断言：锁定记录已保存（saved=1）且进待审，不是
    // 已应用入账、也不是静默丢弃。张三/李四均为已知用户、连写名
    // 同时命中两人，primary reason 实为 ambiguous_user（超长连写
    // 被拒前缀的 user_unbound 见上 p5-rej-5 欧阳娜娜弟兄李四姊妹）
    expect(result.saved).toBe(1);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'ambiguous_user' }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'p5-multi-1' });
    expect(records).toHaveLength(1);
    expect(records.every(record => record.locked)).toBe(true);
    expect(records.some(record => record.userId === sender.id && !record.locked)).toBe(false);
  });

  test('P2 已知人名+窗口外过去日期进 invalid_date 待审，不变发送者自报', async () => {
    const parsed = parseMessage('John 10-15读经完成', {}, {
      timestamp: TS, knownUserNames: ['John'],
    });
    expect(parsed).toEqual(expect.objectContaining({
      userName: 'John', date: null, needsAdminReview: true, dateInvalid: true,
    }));
    // 章节形态不受影响：最近一次出现是未来日期仍按章节
    expect(parseMessage('John 3-5读经完成', {}, {
      timestamp: TS, knownUserNames: ['John'],
    })).toEqual(expect.objectContaining({
      userName: null, date: null, needsAdminReview: false, dateInvalid: false,
    }));

    await seedUser({ name: 'John', unreadDays: 3 });
    const { user: sender, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'p5-john-old', message: 'John 10-15读经完成', jid, name: sender.name,
    });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toHaveLength(1);
    expect(result.pendingReview[0].reason).toBe('invalid_date');
    expect(result.pendingReview[0].userId).not.toBe(sender.id);
    expect(await db.getCheckinRecords({ messageId: 'p5-john-old' })).toHaveLength(0);
    expect(await db.getCheckinRecords({ userId: sender.id })).toHaveLength(0);
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].userName).toBe('John');
  });

  test('P3 getCheckinRecords 非函数时 guard fail-closed 进待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const users = await db.getUsers();
    const result = await detectAndSave(
      {
        id: 'p5-noguard-1', chatId: GROUP,
        from: { id: jid, name: user.name },
        message: '读经完成', timestamp: TS,
      },
      CONFIG, { ...db, getCheckinRecords: undefined }, buildUserLookupMap(users),
    );
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ messageId: 'p5-noguard-1' })).toHaveLength(0);
    const pending = await pendingInbox();
    expect(pending).toHaveLength(1);
    expect(pending[0].details).toEqual(expect.objectContaining({ duplicateCheckFailed: true }));
  });
});

// ---------------------------------------------------------------------------
// 第六轮复审整改（P1 plain/explicit 混合累计判定 / P3 问句与抑制核实）
// ---------------------------------------------------------------------------
describe('第六轮复审整改回归', () => {
  test('P1 余额 0 plain/explicit 混合两序：plain 幂等忽略、explicit 进待审（定案 A）', async () => {
    for (const [tag, firstMessage, secondMessage] of [
      ['plain-first', '读经完成', '补了1天'],
      ['explicit-first', '补了1天', '读经完成'],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 0 });
      const results = [];
      for (const [suffix, message] of [['1', firstMessage], ['2', secondMessage]]) {
        results.push(await send({
          id: `p6-zero-${tag}-${suffix}`, message, jid, name: user.name,
        }));
      }
      const plain = tag === 'plain-first' ? results[0] : results[1];
      const explicit = tag === 'plain-first' ? results[1] : results[0];
      expect(plain.saved).toBe(0);
      expect(plain.pendingReview).toEqual([]);
      expect(explicit.saved).toBe(0);
      expect(explicit.pendingReview).toEqual([
        expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
      ]);
      expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    }
    expect(await pendingInbox()).toHaveLength(2);
  });

  test('P1 余额 1 plain+补了1天 两序只入账 1 天（定案 A：余额含今日）', async () => {
    // plain 先：入账 1 后余额 0，显式增量整条进待审；
    // explicit 先：入账 1 后余额 0，plain 明确今日幂等忽略。
    for (const [tag, firstMessage, secondMessage] of [
      ['plain-first', '读经完成', '补了1天'],
      ['explicit-first', '补了1天', '读经完成'],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 1 });
      const first = await send({
        id: `p6-one-${tag}-1`, message: firstMessage, jid, name: user.name,
      });
      expect(first.saved).toBe(1);
      expect(first.pendingReview).toEqual([]);
      const second = await send({
        id: `p6-one-${tag}-2`, message: secondMessage, jid, name: user.name,
      });
      expect(second.saved).toBe(0);
      if (tag === 'plain-first') {
        expect(second.pendingReview).toEqual([
          expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
        ]);
      } else {
        expect(second.pendingReview).toEqual([]);
        expect(second.reason).toBe('idempotent_zero_balance');
      }
      const records = await db.getCheckinRecords({ userId: user.id });
      expect(records).toHaveLength(1);
      expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(1);
    }
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P1 余额 3 显式早晚两次仍都入账（既有保证不破）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const morning = await send({ id: 'p6-ok-1', message: '补了1天', jid, name: user.name });
    expect(morning.saved).toBe(1);
    expect(morning.pendingReview).toEqual([]);
    const evening = await send({ id: 'p6-ok-2', message: '补读1天', jid, name: user.name });
    expect(evening.saved).toBe(1);
    expect(evening.pendingReview).toEqual([]);
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records).toHaveLength(2);
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(2);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P1 同日三条混合：入账不超日初余额，超余额显式进待审（定案 A）', async () => {
    // 余额 1：plain 入账 1 后余额 0，之后显式增量都进待审
    const { user, jid } = await seedUser({ unreadDays: 1 });
    expect((await send({ id: 'p6-tri-1', message: '读经完成', jid, name: user.name })).saved).toBe(1);
    for (const [id, message] of [['p6-tri-2', '补了1天'], ['p6-tri-3', '补读1天']]) {
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
      ]);
    }
    const records = await db.getCheckinRecords({ userId: user.id });
    expect(records.reduce((sum, r) => sum + r.days, 0)).toBe(1);

    // 余额 2：plain+显式入账 2 后余额 0，第三条显式进待审
    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 2 });
    expect((await send({ id: 'p6-tri2-1', message: '读经完成', jid: jid2, name: user2.name })).saved).toBe(1);
    expect((await send({ id: 'p6-tri2-2', message: '补了1天', jid: jid2, name: user2.name })).saved).toBe(1);
    const third2 = await send({ id: 'p6-tri2-3', message: '补读1天', jid: jid2, name: user2.name });
    expect(third2.saved).toBe(0);
    expect(third2.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user2.id }),
    ]);
    const records2 = await db.getCheckinRecords({ userId: user2.id });
    expect(records2.reduce((sum, r) => sum + r.days, 0)).toBe(2);
  });
  test('P3 问句形态不进待审不挡 gate；无问号「谁读经完成了」保留待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    for (const [id, message] of [
      ['p6-q-1', '谁读经完成了？'],
      ['p6-q-2', '大家读经完成了吗'],
    ]) {
      expect(isReportLikeMessage({ message }, CONFIG)).toBe(false);
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(await db.getCheckinRecords({ messageId: id })).toHaveLength(0);
    }
    expect(await pendingInbox()).toHaveLength(0);

    const noQuestion = await send({
      id: 'p6-q-3', message: '谁读经完成了', jid, name: user.name,
    });
    expect(noQuestion.saved).toBe(1); // 锁定记录，不是已应用入账
    expect(noQuestion.pendingReview).toEqual([
      expect.objectContaining({ reason: 'user_unbound' }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'p6-q-3' });
    expect(records).toHaveLength(1);
    expect(records[0].locked).toBe(true);
    expect(records[0].userId).not.toBe(user.id);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P3 大家/谁不被纯非汇报抑制（无非汇报标记）；带讨论标记才抑制', async () => {
    // isPureNonReportCandidate 先要求 NON_REPORT_MARKERS 命中：
    // 「大家/谁」本身不是标记词，故不抑制、进 user_unbound 待审；
    // 「大家讨论一下」命中讨论且去掉标记/句式词后无剩余，才抑制。
    for (const [message, rejected] of [['大家读经完成', '大家'], ['谁读经完成了', '谁']]) {
      expect(parseMessage(message, {}, { timestamp: TS })).toEqual(expect.objectContaining({
        suppressedNonReport: false, rejectedProxyName: rejected, needsAdminReview: true,
      }));
    }
    expect(parseMessage('大家讨论一下读经完成', {}, { timestamp: TS }))
      .toEqual(expect.objectContaining({ suppressedNonReport: true, rejectedProxyName: null }));

    const { user: sender, jid } = await seedUser({ unreadDays: 3 });
    const discuss = await send({
      id: 'p6-sup-1', message: '大家讨论一下读经完成', jid, name: sender.name,
    });
    expect(discuss.saved).toBe(0);
    expect(discuss.pendingReview).toEqual([]);
    expect(await db.getCheckinRecords({ messageId: 'p6-sup-1' })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P3 同消息两行显式「补了1天」余额 0 全部进待审不入账（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    const result = await send({
      id: 'p6-two-line', message: '补了1天\n补了1天', jid, name: user.name,
    });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toHaveLength(2);
    expect(result.pendingReview.every(
      item => item.reason === 'fallback_days_over_limit',
    )).toBe(true);
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    // 同文两行候选同键去重，队列只一条
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P3 John 窗口规则按实：最近出现过去超 62 天进待审，未来按章节', () => {
    // 12-31：10-15 最近出现在 77 天前（过去超窗）进 invalid_date；
    // 6-15 最近出现在明年（未来）按章节；3-5 同理按章节自报
    expect(parseMessage('John 10-15读经完成', {}, {
      timestamp: TS, knownUserNames: ['John'],
    })).toEqual(expect.objectContaining({
      userName: 'John', needsAdminReview: true, dateInvalid: true,
    }));
    for (const message of ['John 6-15读经完成', 'John 3-5读经完成']) {
      expect(parseMessage(message, {}, {
        timestamp: TS, knownUserNames: ['John'],
      })).toEqual(expect.objectContaining({
        userName: null, date: null, needsAdminReview: false, dateInvalid: false,
      }));
    }
  });
});

// ---------------------------------------------------------------------------
// 第七轮复审整改（F1 同消息累计 / F2 allCatchUp 新鲜天数 /
// F3 问号行抑制 / P3 审计过滤与问句带人名）
// ---------------------------------------------------------------------------
describe('第七轮复审整改回归', () => {
  async function sendWithMap({ id, message, jid, name, userMap }) {
    return detectAndSave(
      { id, chatId: GROUP, from: { id: jid, name }, message, timestamp: TS },
      CONFIG, db, userMap,
    );
  }
  async function totalDays(userId) {
    const records = await db.getCheckinRecords({ userId });
    return records.reduce((sum, r) => sum + r.days, 0);
  }

  test('F1 余额 1 plain 后多行显式（stale userMap）：显式增量超余额进待审', async () => {
    // extract 余额取新鲜用户（0）：plain 入账后余额归零，
    // 多行显式增量整条进待审，不按 stale 快照余额 1 入账。
    const { user, jid } = await seedUser({ unreadDays: 1 });
    const staleMap = buildUserLookupMap(await db.getUsers());
    expect((await send({
      id: 'p7-f1-a', message: '读经完成', jid, name: user.name,
    })).saved).toBe(1);
    const second = await sendWithMap({
      id: 'p7-f1-b', message: '补了1天\n补读1天', jid, name: user.name, userMap: staleMap,
    });
    expect(second.saved).toBe(0);
    expect(second.pendingReview).toHaveLength(2);
    expect(second.pendingReview.every(item => item.reason === 'fallback_days_over_limit')).toBe(true);
    expect(await totalDays(user.id)).toBe(1);
    expect(await pendingInbox()).toHaveLength(2);
  });

  test('F1 累计层独立兜底：新鲜余额亦 stale 时同消息已入账计入累计', async () => {
    // 模拟新鲜读数滞后高估（getUserById 返回余额 2）：
    // extract 放行两行，跨消息累计天花板须含本轮同消息
    // 先行行，第二行进 duplicate_same_day_review。换措辞与
    // 同文两行都验（同文行不得借重处理匹配排除本轮入账）。
    for (const [tag, message] of [
      ['reworded', '补了1天\n补读1天'],
      ['identical', '补了1天\n补了1天'],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 1 });
      const staleMap = buildUserLookupMap(await db.getUsers());
      expect((await send({
        id: `p7-f1c-${tag}-a`, message: '读经完成', jid, name: user.name,
      })).saved).toBe(1);
      const original = db.getUserById;
      db.getUserById = async () => ({ ...user, unreadDays: 2 });
      let second;
      try {
        second = await sendWithMap({
          id: `p7-f1c-${tag}-b`, message, jid, name: user.name, userMap: staleMap,
        });
      } finally {
        db.getUserById = original;
      }
      expect(second.saved).toBe(1);
      expect(second.pendingReview).toEqual([
        expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
      ]);
      const queued = (await pendingInbox())
        .find(item => item.messageId === `p7-f1c-${tag}-b`);
      expect(queued.details).toEqual(expect.objectContaining({
        appliedOtherDays: 1, appliedSameMessageDays: 1,
        dayStartBalance: 1, cumulativeDays: 3,
      }));
      expect(await totalDays(user.id)).toBe(2);
    }
  });

  test('F2 换措辞全量补完「全部补完→全部已读」余额 3：第二次入账 0 幂等忽略', async () => {
    // 定案 A：全部补完 = max(0, 余额)；清零后换措辞重复
    // 入账 0 忽略、不进待审，fresh/stale userMap 结果一致。
    for (const stale of [false, true]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const staleMap = buildUserLookupMap(await db.getUsers());
      const first = await send({
        id: `p7-f2a-${stale}-1`, message: '全部补完', jid, name: user.name,
      });
      expect(first.saved).toBe(1);
      expect(first.results[0].days).toBe(3);
      const second = stale
        ? await sendWithMap({
          id: `p7-f2a-${stale}-2`, message: '全部已读', jid, name: user.name, userMap: staleMap,
        })
        : await send({
          id: `p7-f2a-${stale}-2`, message: '全部已读', jid, name: user.name,
        });
      expect(second.saved).toBe(0);
      expect(second.pendingReview).toEqual([]);
      expect(second.reason).toBe('idempotent_zero_balance');
      expect(await totalDays(user.id)).toBe(3);
    }
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('F2 plain 后全量「读经完成→全部补完」余额 3：全量只清剩余 2 天', async () => {
    // 修复前 stale 快照推导 3 天、合计 4 重复清零 1 天；新鲜
    // 推导剩余 2 天，合计恰为日初余额 3，fresh/stale 一致。
    for (const stale of [false, true]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const staleMap = buildUserLookupMap(await db.getUsers());
      expect((await send({
        id: `p7-f2b-${stale}-1`, message: '读经完成', jid, name: user.name,
      })).saved).toBe(1);
      const second = stale
        ? await sendWithMap({
          id: `p7-f2b-${stale}-2`, message: '全部补完', jid, name: user.name, userMap: staleMap,
        })
        : await send({
          id: `p7-f2b-${stale}-2`, message: '全部补完', jid, name: user.name,
        });
      expect(second.saved).toBe(1);
      expect(second.results[0].days).toBe(2);
      expect(second.pendingReview).toEqual([]);
      expect(await totalDays(user.id)).toBe(3);
    }
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('F3 问号行整行抑制：不入账、不进待审；同消息陈述行照常入账', async () => {
    for (const [id, message] of [
      ['p7-q-1', '读经完成？'],
      ['p7-q-2', '补了1天?'],
      ['p7-q-3', '读经完成？？'],
      ['p7-q-4', '读经完成了吗'],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(await db.getCheckinRecords({ messageId: id })).toHaveLength(0);
      expect(await totalDays(user.id)).toBe(0);
    }
    // 问句行与陈述行同消息：赵六问句抑制、孙七陈述入账
    const { user: zhang } = await seedUser({ name: '赵六', unreadDays: 3 });
    const { user: li } = await seedUser({ name: '孙七', unreadDays: 3 });
    const { user: sender, jid } = await seedUser({ unreadDays: 3 });
    const mixed = await send({
      id: 'p7-q-5', message: '赵六读经完成？孙七读经完成', jid, name: sender.name,
    });
    expect(mixed.saved).toBe(1);
    expect(mixed.pendingReview).toEqual([]);
    expect(await totalDays(zhang.id)).toBe(0);
    expect(await totalDays(li.id)).toBe(1);
    // 已接受人名问句同样抑制（P3），不给赵六入账
    const asked = await send({
      id: 'p7-q-6', message: '赵六读经完成了吗？', jid, name: sender.name,
    });
    expect(asked.saved).toBe(0);
    expect(asked.pendingReview).toEqual([]);
    expect(await totalDays(zhang.id)).toBe(0);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('F3 问句抑制不误伤正常汇报：emoji/呢结尾/代打卡陈述照常入账', async () => {
    const { user: zhang } = await seedUser({ name: '钱八', unreadDays: 3 });
    const { user: sender, jid } = await seedUser({ unreadDays: 3 });
    const proxy = await send({
      id: 'p7-ok-1', message: '钱八读经完成', jid, name: sender.name,
    });
    expect(proxy.saved).toBe(1);
    expect(await totalDays(zhang.id)).toBe(1);

    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 3 });
    const emoji = await send({
      id: 'p7-ok-2', message: '读经完成✅', jid: jid2, name: user2.name,
    });
    expect(emoji.saved).toBe(1);
    expect(emoji.pendingReview).toEqual([]);

    const { user: user3, jid: jid3 } = await seedUser({ unreadDays: 3 });
    const ne = await send({
      id: 'p7-ok-3', message: '读经完成了呢', jid: jid3, name: user3.name,
    });
    expect(ne.saved).toBe(1);
    expect(ne.pendingReview).toEqual([]);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P3 审计查询按 recordIds/业务日过滤，不全历史加载', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    expect((await send({
      id: 'p7-audit-1', message: '读经完成', jid, name: user.name,
    })).saved).toBe(1);
    expect((await send({
      id: 'p7-audit-2', message: '补了1天', jid, name: user.name,
    })).saved).toBe(1);
    const all = await db.listReadingStateAuditEntries({ userId: user.id });
    expect(all.length).toBeGreaterThanOrEqual(2);
    const target = all.find(entry => entry.recordId);
    expect(target).toBeTruthy();
    const byRecord = await db.listReadingStateAuditEntries({
      userId: user.id, recordIds: [target.recordId],
    });
    expect(byRecord.length).toBeGreaterThanOrEqual(1);
    expect(byRecord.every(entry => entry.recordId === target.recordId)).toBe(true);
    expect(byRecord.length).toBeLessThan(all.length);
    const byDate = await db.listReadingStateAuditEntries({
      userId: user.id, businessDate: target.businessDate,
    });
    expect(byDate.length).toBeGreaterThanOrEqual(1);
    expect(byDate.every(entry => entry.businessDate === target.businessDate)).toBe(true);
    const none = await db.listReadingStateAuditEntries({
      userId: user.id, recordIds: ['no-such-record'],
    });
    expect(none).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 第八轮复审整改（F3 陈述+尾随问句不静默丢 / P2 同文两行重扫按
// 行身份排除自身 / P3 审计空 recordIds 短路+businessDate 过滤、
// allCatchUp 余额 0 下限入账后钳制）
// ---------------------------------------------------------------------------
describe('第八轮复审整改回归', () => {
  async function sendWithMap({ id, message, jid, name, userMap }) {
    return detectAndSave(
      { id, chatId: GROUP, from: { id: jid, name }, message, timestamp: TS },
      CONFIG, db, userMap,
    );
  }
  async function totalDays(userId) {
    const records = await db.getCheckinRecords({ userId });
    return records.reduce((sum, r) => sum + r.days, 0);
  }

  test('F3 陈述+尾随问句三例入账不静默丢；纯问句抑制保留', async () => {
    // 切行器已按逗号分割（前一分句入账、尾随问句零事件），
    // parse 整行口径对齐后三例结果一致：入账、无待审。
    for (const [id, message, days] of [
      ['p8-f3-1', '读经完成了，你们呢？', 1],
      ['p8-f3-2', '补了2天，对吗？', 2],
      ['p8-f3-3', '我读经完成了，大家呢？', 1],
      // 、不被切行器分割，靠 parse 陈述+尾随问句判定入账
      ['p8-f3-4', '读经完成了、你们呢？', 1],
      ['p8-f3-5', '补了2天对吗？', 2],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(1);
      expect(result.results[0].days).toBe(days);
      expect(result.pendingReview).toEqual([]);
      expect(await totalDays(user.id)).toBe(days);
    }
    // 纯问句仍整行抑制：零入账、零待审
    for (const [id, message] of [
      ['p8-f3-q1', '读经完成？'],
      ['p8-f3-q2', '张三读经完成了吗？'],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(await totalDays(user.id)).toBe(0);
    }
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('F3 陈述+带汇报命中的问句分句（、不切行）进 question_form 待审不误入账', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'p8-f3-mixed', message: '读经完成了、张三读经完成了吗？', jid, name: user.name,
    });
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'question_form', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'p8-f3-mixed' });
    expect(records).toHaveLength(1);
    expect(records[0].locked).toBe(true);
    // 锁定未入账：余额不变
    expect((await db.getUserById(user.id)).unreadDays).toBe(3);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P2 同文两行重扫：第二行超余额待审，重扫不双入账不叠加', async () => {
    // 余额 1「补了1天\n补了1天」：第一行入账、第二行显式
    // 增量超余额（有效余额 0）进待审（定案 A）。
    const { user, jid } = await seedUser({ unreadDays: 1 });
    const first = await send({
      id: 'p8-p2', message: '补了1天\n补了1天', jid, name: user.name,
    });
    expect(first.saved).toBe(1);
    expect(first.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
    ]);
    expect(await totalDays(user.id)).toBe(1);
    expect(await pendingInbox()).toHaveLength(1);

    // 新鲜读数正确时重扫：两行都超余额待审（候选同键去重），
    // 不双入账、待审不叠加第二条。
    const rescanFresh = await send({
      id: 'p8-p2', message: '补了1天\n补了1天', jid, name: user.name,
    });
    expect(rescanFresh.saved).toBe(0);
    expect(await totalDays(user.id)).toBe(1);
    expect(await pendingInbox()).toHaveLength(1);

    // 快照与新鲜读数都 stale（余额 1）时重扫：第一行按同文
    // 出现序认领已入账记录为自身不双记，第二行超有效余额
    // 进待审，队列仍只有一条。
    const staleMap = buildUserLookupMap((await db.getUsers())
      .map(u => (u.id === user.id ? { ...u, unreadDays: 1 } : u)));
    const original = db.getUserById;
    db.getUserById = async () => ({ ...user, unreadDays: 1 });
    let rescanStale;
    try {
      rescanStale = await sendWithMap({
        id: 'p8-p2', message: '补了1天\n补了1天', jid, name: user.name, userMap: staleMap,
      });
    } finally {
      db.getUserById = original;
    }
    expect(rescanStale.saved).toBe(0);
    expect(rescanStale.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
    ]);
    expect(await totalDays(user.id)).toBe(1);
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P3 审计查询只传 recordIds 不传 businessDate；recordIds 为空时短路不查全历史', async () => {
    const { user, jid } = await seedUser({ unreadDays: 2 });
    expect((await send({
      id: 'p8-audit-1', message: '读经完成', jid, name: user.name,
    })).saved).toBe(1);

    // 累计判定触发日初还原：审计过滤只带 recordIds，不带
    // businessDate 收窄（快照业务日/写入日/记录日三日口径在
    // resolveDayStartBalance 内逐行核对，见 Astra P1-3 用例）。
    const originalAudit = db.listReadingStateAuditEntries;
    const auditFilters = [];
    db.listReadingStateAuditEntries = async (filters) => {
      auditFilters.push(filters);
      return originalAudit(filters);
    };
    let second;
    try {
      second = await send({
        id: 'p8-audit-2', message: '补了1天', jid, name: user.name,
      });
    } finally {
      db.listReadingStateAuditEntries = originalAudit;
    }
    expect(second.saved).toBe(1);
    expect(auditFilters.length).toBeGreaterThanOrEqual(1);
    expect(auditFilters.every(f => f.businessDate === undefined
      && Array.isArray(f.recordIds) && f.recordIds.length > 0)).toBe(true);

    // 已 applied 记录无 id（recordIds 为空）：短路不查审计
    // （仓储空数组=不过滤，会全历史加载），走保守推算。
    // 新鲜余额 stale 为 1 使显式行过 extract 判定、进累计层。
    const { user: user2, jid: jid2 } = await seedUser({ unreadDays: 1 });
    expect((await send({
      id: 'p8-audit-3', message: '读经完成', jid: jid2, name: user2.name,
    })).saved).toBe(1);
    const originalRecords = db.getCheckinRecords;
    const originalFresh = db.getUserById;
    let auditCalls = 0;
    db.getCheckinRecords = async (filters) => {
      const rows = await originalRecords(filters);
      return rows.map(({ id: _id, ...rest }) => rest);
    };
    db.getUserById = async () => ({ ...user2, unreadDays: 1 });
    db.listReadingStateAuditEntries = async () => { auditCalls += 1; return []; };
    let overLimit;
    try {
      overLimit = await send({
        id: 'p8-audit-4', message: '补了1天', jid: jid2, name: user2.name,
      });
    } finally {
      db.getCheckinRecords = originalRecords;
      db.getUserById = originalFresh;
      db.listReadingStateAuditEntries = originalAudit;
    }
    expect(auditCalls).toBe(0);
    // 双模第三轮 B-P1-3：lastReset 缺失（重置日志为空）时不用
    // 新鲜余额还原日初，走保守推算进待审，不再直接入账。
    expect(overLimit.saved).toBe(0);
    expect(await totalDays(user2.id)).toBe(1);
  });

  test('P3 allCatchUp 新鲜余额 0 入账 0 幂等忽略（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const first = await send({
      id: 'p8-all-1', message: '全部补完', jid, name: user.name,
    });
    expect(first.saved).toBe(1);
    expect(first.results[0].days).toBe(3);
    expect((await db.getUserById(user.id)).unreadDays).toBe(0);

    const repeat = await send({
      id: 'p8-all-2', message: '全部已读', jid, name: user.name,
    });
    expect(repeat.saved).toBe(0);
    expect(repeat.pendingReview).toEqual([]);
    expect(repeat.reason).toBe('idempotent_zero_balance');
    expect((await db.getUserById(user.id)).unreadDays).toBe(0);
    expect(await totalDays(user.id)).toBe(3);
    expect(await pendingInbox()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 第九轮复审整改（F3 按分句解析入账 / allCatchUp 无历史新用户
// 进待审 / P2 occurrence 与 matchingApplied 对齐+重扫待审不叠加 /
// P3 admin 异日释放审计 businessDate 不误丢）
// ---------------------------------------------------------------------------
describe('第九轮复审整改回归', () => {
  async function totalDays(userId) {
    const records = await db.getCheckinRecords({ userId });
    return records.reduce((sum, r) => sum + r.days, 0);
  }

  test('F3 两例按 head 入账；备选天数疑问进待审不入账（Astra P1-1）', async () => {
    for (const [id, message, days] of [
      ['p9-f3-1', '读经完成了、补3天吗？', 1],
      ['p9-f3-3', '我读经完成了、张三呢？', 1],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(1);
      expect(result.results[0].days).toBe(days);
      expect(result.pendingReview).toEqual([]);
      expect(await totalDays(user.id)).toBe(days);
    }
    // p9-f3-2 备选天数：余额不变、锁定记录、待审可见
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const alternative = await send({
      id: 'p9-f3-2', message: '补了2天、还是3天？', jid, name: user.name,
    });
    expect(alternative.saved).toBe(1); // 锁定记录已保存，未应用
    expect(alternative.pendingReview).toEqual([
      expect.objectContaining({ reason: 'ambiguous_fallback_days', userId: user.id }),
    ]);
    const records = await db.getCheckinRecords({ messageId: 'p9-f3-2' });
    expect(records).toHaveLength(1);
    expect(records[0].locked).toBe(true);
    expect(await totalDays(user.id)).toBe(2);
    expect((await db.getUserById(user.id)).unreadDays).toBe(3);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('F3 head 无关键字疑似汇报不静默丢：进 question_form 待审不入账', async () => {
    for (const [id, message] of [
      ['p9-f3-p1', '补2天对吗？'],
      ['p9-f3-p2', '今天已读、你们呢？'],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const result = await send({ id, message, jid, name: user.name });
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'question_form', userId: user.id }),
      ]);
      const records = await db.getCheckinRecords({ messageId: id });
      expect(records).toHaveLength(1);
      expect(records[0].locked).toBe(true);
      expect(records[0].days).toBe(1);
      // 锁定未入账：余额不变
      expect((await db.getUserById(user.id)).unreadDays).toBe(3);
    }
    expect(await pendingInbox()).toHaveLength(2);
  });

  test('F3 逗号路径以生产切行为准：逗号 mixed head 入账，、mixed 进待审', async () => {
    // parse 整行口径两者都判 mixed（见解析表），但生产
    // splitCheckinLines 先按逗号切行：head 入账、尾随问句
    // 抑制、无待审；、不切行，靠 parse mixed 进待审。此差异
    // 以生产路径为准钉死，防后续误改切行或 parse 时静默漂移。
    const comma = await seedUser({ unreadDays: 3 });
    const commaResult = await send({
      id: 'p9-f3-comma', message: '读经完成了，张三读经完成了吗？',
      jid: comma.jid, name: comma.user.name,
    });
    expect(commaResult.saved).toBe(1);
    expect(commaResult.results[0].days).toBe(1);
    expect(commaResult.pendingReview).toEqual([]);
    expect(await totalDays(comma.user.id)).toBe(1);

    const dun = await seedUser({ unreadDays: 3 });
    const dunResult = await send({
      id: 'p9-f3-dun', message: '读经完成了、张三读经完成了吗？',
      jid: dun.jid, name: dun.user.name,
    });
    expect(dunResult.pendingReview).toEqual([
      expect.objectContaining({ reason: 'question_form', userId: dun.user.id }),
    ]);
    expect((await db.getUserById(dun.user.id)).unreadDays).toBe(3);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('allCatchUp 新用户余额 0 无历史全部补完入账 0 幂等忽略（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    const result = await send({
      id: 'p9-all-new', message: '全部补完', jid, name: user.name,
    });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([]);
    expect(result.reason).toBe('idempotent_zero_balance');
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect((await db.getUserById(user.id)).unreadDays).toBe(0);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('allCatchUp 有余额按余额入账；余额 0 有历史入账 0 忽略（p9-all-hist-1/2）', async () => {
    // 余额>0 无历史：按余额入账
    const withBalance = await seedUser({ unreadDays: 3 });
    const balanceResult = await send({
      id: 'p9-all-balance', message: '全部补完',
      jid: withBalance.jid, name: withBalance.user.name,
    });
    expect(balanceResult.saved).toBe(1);
    expect(balanceResult.results[0].days).toBe(3);
    expect(balanceResult.pendingReview).toEqual([]);
    expect((await db.getUserById(withBalance.user.id)).unreadDays).toBe(0);

    // p9-all-hist-1 读经完成清零；p9-all-hist-2 余额 0
    // 有历史全部补完入账 0 幂等忽略，不再下限 1 天（定案 A）
    const withHistory = await seedUser({ unreadDays: 1 });
    expect((await send({
      id: 'p9-all-hist-1', message: '读经完成',
      jid: withHistory.jid, name: withHistory.user.name,
    })).saved).toBe(1);
    expect((await db.getUserById(withHistory.user.id)).unreadDays).toBe(0);
    const historyResult = await send({
      id: 'p9-all-hist-2', message: '全部补完',
      jid: withHistory.jid, name: withHistory.user.name,
    });
    expect(historyResult.saved).toBe(0);
    expect(historyResult.pendingReview).toEqual([]);
    expect(historyResult.reason).toBe('idempotent_zero_balance');
    expect(await totalDays(withHistory.user.id)).toBe(1);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P2 归一同文两行（尾随 emoji/标点）重扫按行身份计入，待审不叠加', async () => {
    // canonicalDuplicateContentKey 与 isSameDuplicateContent
    // 等价：补了1天✅ 与 补了1天！ 归一同文，第二行出现序=1
    // 不得认领第一行记录为自身。
    const { user, jid } = await seedUser({ unreadDays: 1 });
    const message = '补了1天✅\n补了1天！';
    const first = await send({ id: 'p9-p2', message, jid, name: user.name });
    expect(first.saved).toBe(1);
    expect(first.pendingReview).toEqual([
      expect.objectContaining({ reason: 'fallback_days_over_limit', userId: user.id }),
    ]);
    expect(await totalDays(user.id)).toBe(1);
    expect(await pendingInbox()).toHaveLength(1);

    const rescan = await send({ id: 'p9-p2', message, jid, name: user.name });
    expect(rescan.saved).toBe(0);
    expect(await totalDays(user.id)).toBe(1);
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(1);
    // 已入账行重扫不新增待审（P1-10）：第一行认领自身记录，
    // 只剩第二行待审，队列仍一条。
    expect(rescan.pendingReview).toHaveLength(1);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P1-3 两次跨日重置+异日释放：释放审计 previousState 不得还原原日日初', async () => {
    // 原记录日 2026-12-31 余额 1，mixed 待审锁定 1 天。
    // 真实两次 04:05 跨日重置（modifyUserOnceDaily 幂等日志
    // 路径）使余额 1→2→3，管理员 2027-01-02 异日释放，
    // record_recomputed 审计 previousState=3 是释放前余额
    // （快照业务日/写入日均为释放日），不是原记录日日初 1。
    // 之后补处理原业务日「补了2天」：累计已入账 1+2=3，
    // 若误用释放审计还原日初 3（上限 4）会误放；正确口径
    // 无法证明对应原业务日则不用该审计、新鲜余额含重置亦
    // 不对应原日，保守日初 0 进待审，超限不入账。
    const { user, jid } = await seedUser({ unreadDays: 1 });
    const lockedResult = await send({
      id: 'p9-audit-1', message: '读经完成了、张三读经完成了吗？',
      jid, name: user.name,
    });
    expect(lockedResult.pendingReview).toEqual([
      expect.objectContaining({ reason: 'question_form', userId: user.id }),
    ]);
    const [lockedRecord] = await db.getCheckinRecords({ messageId: 'p9-audit-1' });
    expect(lockedRecord.locked).toBe(true);
    expect(lockedRecord.date).toBe('2026-12-31');

    const incrementUnread = current => ({ unreadDays: (current.unreadDays || 0) + 1 });
    await db.modifyUserOnceDaily(user.id, '2027-01-01', incrementUnread);
    await db.modifyUserOnceDaily(user.id, '2027-01-02', incrementUnread);
    expect((await db.getUserById(user.id)).unreadDays).toBe(3);

    const unlock = await db.updateCheckinRecordLockById(lockedRecord.id, false);
    expect(unlock.success).toBe(true);
    const related = await db.getCheckinRecords({ userId: user.id });
    const recompute = await recomputeUserStateFromRecordChange({
      db,
      userId: user.id,
      beforeRecords: related.map(r => (r.id === lockedRecord.id ? { ...r, locked: true } : r)),
      afterRecords: related.map(r => (r.id === lockedRecord.id ? { ...r, locked: false } : r)),
      affectedRecords: [unlock.record || lockedRecord],
      config: CONFIG,
      referenceTime: Date.parse('2027-01-02T10:00:00+08:00'),
    });
    expect(recompute.success).toBe(true);
    expect(recompute.changed).toBe(true);

    const audits = await db.listReadingStateAuditEntries({
      userId: user.id, recordIds: [lockedRecord.id],
    });
    const releaseAudit = audits.find(entry => entry.reason === 'record_recomputed');
    expect(releaseAudit).toBeTruthy();
    expect(releaseAudit.businessDate).toBe('2027-01-02');
    expect(releaseAudit.previousState.unreadDays).toBe(3);

    try {
      const overLimit = await send({
        id: 'p9-audit-2', message: '补了2天', jid, name: user.name,
      });
      expect(overLimit.saved).toBe(0);
      expect(overLimit.pendingReview).toEqual([
        expect.objectContaining({ reason: 'duplicate_same_day_review', userId: user.id }),
      ]);
      const queued = (await pendingInbox())
        .find(item => item.messageId === 'p9-audit-2');
      expect(queued.details).toEqual(expect.objectContaining({
        appliedOtherDays: 1, dayStartBalance: 0, cumulativeDays: 3,
      }));
      expect(await totalDays(user.id)).toBe(1);
    } finally {
      // 清理本用例重置日志，避免 lastReset 污染后续用例口径
      const runtimeDb = await getRuntimeDb();
      runtimeDb?.prepare?.('DELETE FROM daily_reset_log WHERE user_id = ?').run(String(user.id));
    }
  });
});

// ---------------------------------------------------------------------------
// 第十轮复审整改（P1 allCatchUp 待审锁定记录不算历史证据 /
// P2-1 递归深度上限不给普通闲聊造待审 / P2-2 head 重解析不丢
// 整行与尾巴门禁 / P3 兜底处置统一锁定形态+历史复用+预过滤）
// ---------------------------------------------------------------------------
describe('第十轮复审整改回归', () => {
  async function appliedDays(userId) {
    const records = await db.getCheckinRecords({ userId });
    return records
      .filter(r => !r.locked && !r.needsAdminReview)
      .reduce((sum, r) => sum + r.days, 0);
  }
  const DAY2 = Date.parse('2027-01-01T17:00:00+08:00');

  test('P1 新用户余额 0 连续两天全部补完都入账 0 幂等忽略（定案 A）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    for (const [id, timestamp] of [['p10-all-1', TS], ['p10-all-2', DAY2]]) {
      const result = await send({
        id, message: '全部补完', jid, name: user.name, timestamp,
      });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(result.reason).toBe('idempotent_zero_balance');
    }
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await appliedDays(user.id)).toBe(0);
    expect((await db.getUserById(user.id)).unreadDays).toBe(0);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P1 余额 0 全部补完忽略后，跨日重置余额 1 再全部补完按余额入账', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    const day1 = await send({
      id: 'p10-rel-1', message: '全部补完', jid, name: user.name,
    });
    expect(day1.saved).toBe(0);
    expect(day1.pendingReview).toEqual([]);
    // 真实跨日重置 +1（余额含今日），第 2 天全部补完入账 1
    await db.modifyUserOnceDaily(user.id, '2027-01-01',
      current => ({ unreadDays: (current.unreadDays || 0) + 1 }));
    try {
      const day2 = await send({
        id: 'p10-rel-2', message: '全部补完', jid, name: user.name, timestamp: DAY2,
      });
      expect(day2.pendingReview).toEqual([]);
      expect(day2.saved).toBe(1);
      expect(day2.results[0].days).toBe(1);
      expect(await appliedDays(user.id)).toBe(1);
      expect((await db.getUserById(user.id)).unreadDays).toBe(0);
    } finally {
      const runtimeDb = await getRuntimeDb();
      runtimeDb?.prepare?.('DELETE FROM daily_reset_log WHERE user_id = ?').run(String(user.id));
    }
  });

  test('P1/P3 兜底全量余额 0 与正常路径一致入账 0 忽略，连续两天不进待审', async () => {
    // 「我全部补读完成」正常解析未标 allCatchUp、仅兜底识别
    // 全量：与主路径共用定案 A 判定，余额 0 入账 0 忽略。
    const { user, jid } = await seedUser({ unreadDays: 0 });
    for (const [id, timestamp] of [['p10-fb-1', TS], ['p10-fb-2', DAY2]]) {
      const result = await send({
        id, message: '我全部补读完成', jid, name: user.name, timestamp,
      });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([]);
      expect(result.reason).toBe('idempotent_zero_balance');
    }
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await appliedDays(user.id)).toBe(0);
    expect((await db.getUserById(user.id)).unreadDays).toBe(0);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('P2-1 普通闲聊连环问句零待审零记录', async () => {
    const message = '你好吗、吃了吗、睡了吗、走了吗、好吗？';
    expect(parseMessage(message, CONFIG, { timestamp: TS })).toBeNull();
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'p10-chat', message, jid, name: user.name,
    });
    expect(result.pendingReview).toEqual([]);
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(0);
    expect((await db.getUserById(user.id)).unreadDays).toBe(3);
  });

  test('P2-2 否定/统计标记只在尾巴时 head 不直接入账，进待审锁定', async () => {
    for (const [id, message, reasons, primaryReason] of [
      ['p10-neg', '读经完成了、昨天没读吗？',
        ['question_form', 'negated_completion'], 'negated_completion'],
      ['p10-stat', '读经完成了、未读统计吗？', ['question_form'], 'question_form'],
    ]) {
      const parsed = parseMessage(message, CONFIG, { timestamp: TS });
      expect(parsed.needsAdminReview).toBe(true);
      expect(parsed.reviewReasons).toEqual(expect.arrayContaining(reasons));
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const result = await send({ id, message, jid, name: user.name });
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: primaryReason, userId: user.id }),
      ]);
      const records = await db.getCheckinRecords({ messageId: id });
      expect(records).toHaveLength(1);
      expect(records[0].locked).toBe(true);
      expect(records[0].days).toBe(1);
      expect(await appliedDays(user.id)).toBe(0);
      expect((await db.getUserById(user.id)).unreadDays).toBe(3);
    }
    expect(await pendingInbox()).toHaveLength(2);
  });

  test('P2-2 无效日期只在尾巴时保留整行门禁进待审不入账', async () => {
    const parsed = parseMessage('读经完成了、13月40日吗？', CONFIG, { timestamp: TS });
    expect(parsed.dateInvalid).toBe(true);
    expect(parsed.reviewReasons).toEqual(
      expect.arrayContaining(['question_form', 'invalid_date']),
    );
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'p10-inv', message: '读经完成了、13月40日吗？', jid, name: user.name,
    });
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'invalid_date', userId: user.id }),
    ]);
    expect(await appliedDays(user.id)).toBe(0);
    expect((await db.getUserById(user.id)).unreadDays).toBe(3);
    expect(await pendingInbox()).toHaveLength(1);
  });

  test('P3 无关键字预过滤不改变判定：吗结尾疑似仍进待审，普通闲聊零待审', async () => {
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const suspected = await send({
      id: 'p10-pre-1', message: '补2天对吗', jid, name: user.name,
    });
    expect(suspected.pendingReview).toEqual([
      expect.objectContaining({ reason: 'question_form', userId: user.id }),
    ]);
    const chatter = await send({
      id: 'p10-pre-2', message: '你好', jid, name: user.name,
    });
    expect(chatter.pendingReview).toEqual([]);
    expect(await pendingInbox()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Astra 补审 A 路整改（备选天数疑问 / 递归纯问句 / 尾句门禁保留 /
// 定案 A 明确天数超余额整条待审与提前读保守待审）
// ---------------------------------------------------------------------------
describe('Astra 补审 A 路整改回归', () => {
  async function totalDays(userId) {
    const records = await db.getCheckinRecords({ userId });
    return records
      .filter(r => !r.locked && !r.needsAdminReview)
      .reduce((sum, r) => sum + r.days, 0);
  }

  test('备选天数疑问逗号/无分隔版同样进待审；同天数备选与社交尾问按 head 入账', async () => {
    for (const [id, message] of [
      ['astra-alt-comma', '补了2天，还是3天？'],
      ['astra-alt-nosep', '补了2天还是3天？'],
      ['astra-alt-or', '补了2天、或者3天？'],
    ]) {
      const { user, jid } = await seedUser({ unreadDays: 3 });
      const result = await send({ id, message, jid, name: user.name });
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'ambiguous_fallback_days', userId: user.id }),
      ]);
      expect(await totalDays(user.id)).toBe(0);
      expect((await db.getUserById(user.id)).unreadDays).toBe(3);
    }
    expect(await pendingInbox()).toHaveLength(3);

    const same = await seedUser({ unreadDays: 3 });
    const sameResult = await send({
      id: 'astra-alt-same', message: '补了2天、还是两天？',
      jid: same.jid, name: same.user.name,
    });
    expect(sameResult.saved).toBe(1);
    expect(sameResult.results[0].days).toBe(2);
    expect(sameResult.pendingReview).toEqual([]);

    const social = await seedUser({ unreadDays: 3 });
    const socialResult = await send({
      id: 'astra-alt-social', message: '读经完成了、你们呢？',
      jid: social.jid, name: social.user.name,
    });
    expect(socialResult.saved).toBe(1);
    expect(socialResult.pendingReview).toEqual([]);
  });

  test('递归上限含关键字连续纯问句零待审零记录', async () => {
    const message = '张三读经完成了吗、李四读经完成了吗、王五读经完成了吗、赵六读经完成了吗、合成甲读经完成了吗？';
    const parsed = parseMessage(message, CONFIG, { timestamp: TS });
    expect(parsed.suppressedNonReport).toBe(true);
    expect(parsed.needsAdminReview).toBe(false);
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'astra-pure-q', message, jid, name: user.name,
    });
    expect(result.saved).toBe(0);
    expect(result.pendingReview).toEqual([]);
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(0);
  });

  test('无关键字疑似 head + 尾句无效日期：原因集保留 invalid_date', async () => {
    const parsed = parseMessage('补2天、13月40日吗？', CONFIG, { timestamp: TS });
    expect(parsed.needsAdminReview).toBe(true);
    expect(parsed.dateInvalid).toBe(true);
    expect(parsed.reviewReasons).toEqual(
      expect.arrayContaining(['question_form', 'invalid_date']),
    );
    const { user, jid } = await seedUser({ unreadDays: 3 });
    const result = await send({
      id: 'astra-tail-inv', message: '补2天、13月40日吗？', jid, name: user.name,
    });
    expect(result.pendingReview).toEqual([
      expect.objectContaining({ reason: 'invalid_date', userId: user.id }),
    ]);
    expect(await totalDays(user.id)).toBe(0);
  });

  test('明确天数 n>余额整条进待审不截断；日期范围同口径', async () => {
    const { user, jid } = await seedUser({ unreadDays: 2 });
    const over = await send({
      id: 'astra-over-1', message: '补了3天', jid, name: user.name,
    });
    expect(over.saved).toBe(0);
    expect(over.pendingReview).toEqual([
      expect.objectContaining({ reason: 'days_over_balance', userId: user.id }),
    ]);
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect((await db.getUserById(user.id)).unreadDays).toBe(2);

    const range = await seedUser({ unreadDays: 3 });
    const rangeResult = await send({
      id: 'astra-over-2', message: '12月27-31日补读完成',
      jid: range.jid, name: range.user.name,
    });
    expect(rangeResult.saved).toBe(0);
    expect(rangeResult.pendingReview).toEqual([
      expect.objectContaining({ reason: 'days_over_balance', userId: range.user.id }),
    ]);
    expect(await totalDays(range.user.id)).toBe(0);
  });

  test('零余额提前读表述进待审不自动入账（保守落地）', async () => {
    const { user, jid } = await seedUser({ unreadDays: 0 });
    for (const [id, message] of [
      ['astra-future-1', '提前读经完成'],
      ['astra-future-2', '明天读经完成'],
    ]) {
      const result = await send({ id, message, jid, name: user.name });
      expect(result.saved).toBe(0);
      expect(result.pendingReview).toEqual([
        expect.objectContaining({ reason: 'days_over_balance', userId: user.id }),
      ]);
    }
    expect(await db.getCheckinRecords({ userId: user.id })).toHaveLength(0);
    expect(await pendingInbox()).toHaveLength(2);
  });
});
