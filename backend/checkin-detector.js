// 统一打卡检测引擎
// 提供统一的消息解析、用户解析与保存逻辑，供实时/批量/手动检测复用
import { ingestWhatsAppCheckinEvent } from './domain/checkin/event-service.js';
import {
  deriveOutstandingUnreadDaysFromHistory,
  resolveOperationalDate,
  shiftOperationalDate,
} from './domain/checkin/recompute-service.js';
import { DEFAULT_CHECKIN_KEYWORDS } from './domain/checkin/default-keywords.js';
import { buildRuleSuggestion, evaluateCheckinQuality } from './domain/checkin/checkin-quality-service.js';
import { normalizeJid } from '../api/_lib/user-mapping.js';
import { normalizeTimestamp } from './utils/normalize-timestamp.js';
import { createHash } from 'node:crypto';

// 中文数字映射
const CN_NUM_MAP = {
  '零': 0, '〇': 0, '○': 0,
  '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10
};

/**
 * 中文数字转阿拉伯数字
 */
function chineseToNumber(input) {
  if (!input) return null;
  if (/^\d+$/.test(input)) return parseInt(input, 10);
  if (CN_NUM_MAP[input] !== undefined) return CN_NUM_MAP[input];

  // 处理"十一"、"十二"等
  if (input.startsWith('十')) {
    if (input.length === 1) return 10;
    return 10 + (CN_NUM_MAP[input[1]] || 0);
  }

  // 处理"二十"、"三十"等
  if (input.endsWith('十')) {
    const head = CN_NUM_MAP[input[0]] || 0;
    if (input.length === 2) return head * 10;
    return head * 10 + (CN_NUM_MAP[input[2]] || 0);
  }

  // 处理"二十一"等
  if (input.includes('十')) {
    const [h, t] = input.split('十');
    const head = CN_NUM_MAP[h] || 0;
    const tail = CN_NUM_MAP[t] || 0;
    return head * 10 + tail;
  }

  return null;
}

/**
 * 按业务日规则转换日期 YYYY-MM-DD
 */
function resolveCheckinDate(msOrDateLike, config = {}) {
  const ms = normalizeTimestamp(msOrDateLike);
  const normalizedInput = ms !== null ? ms : msOrDateLike;
  return resolveOperationalDate(normalizedInput, config);
}

function getDynamicNormalizationRules(config = {}) {
  if (!Array.isArray(config?.normalizationRules)) {
    return [];
  }

  return config.normalizationRules
    .map(rule => {
      if (!rule || typeof rule !== 'object') return null;
      const from = String(rule.from || '').trim();
      const to = String(rule.to || '').trim();
      const enabled = rule.enabled !== false;
      if (!enabled || !from || !to) return null;
      return { from, to };
    })
    .filter(Boolean);
}

/**
 * 检查消息是否包含关键词
 */
function hasKeyword(text, config) {
  const userKeywords = Array.isArray(config?.keywords) ? config.keywords : [];
  const keywords = [...new Set([...DEFAULT_CHECKIN_KEYWORDS, ...userKeywords])];
  const normalized = normalizeCheckinTypos(String(text || ''), config);
  const lower = normalized.toLowerCase();

  const hitExact = keywords.some(k => lower.includes(normalizeCheckinTypos(String(k), config).toLowerCase()));
  if (hitExact) return true;

  // 模糊匹配：覆盖常见的“读了X章/✅/创1-3”类表达，减少漏打
  // 仅对短消息启用，避免误判转发长文
  const trimmed = normalized.trim();
  if (!trimmed || trimmed.length > 80) return false;

  // 1) “读/补” + “章/节/篇”组合
  if (/读了?.{0,15}[章节篇]/u.test(trimmed)) return true;
  if (/补读?.{0,15}[章节篇]/u.test(trimmed)) return true;
  const hasColloquialDayCount = /(?:读了|已读|读经了|读经|补了|补读了|补读)\s*[0-9零一二三四五六七八九十两〇○]+\s*[日天]/u
    .test(trimmed);
  if (hasColloquialDayCount) {
    return true;
  }
  const hasDayFirstColloquialRead = /[0-9零一二三四五六七八九十两〇○]+\s*[日天]\s*(?:已读|读完|读了|补读)/u
    .test(trimmed);
  if (hasDayFirstColloquialRead) {
    return true;
  }

  // 2) ✅ emoji 短消息
  if (trimmed.includes('✅') && trimmed.length < 50) return true;

  // 3) 章节范围简写（如“创1-3”“出2~4”）
  if (/^[\u4e00-\u9fff]{1,5}\d+[-~]\d+/.test(trimmed) && trimmed.length < 30) return true;

  return false;
}

function normalizeCheckinTypos(input, config = {}) {
  const text = String(input || '')
    .replace(/[０-９]/gu, ch => String(ch.charCodeAt(0) - 0xff10))
    .replace(/～/gu, '~');
  const typoWhitelist = [
    [/读経/g, '读经'],
    [/讀經/g, '读经'],
    [/读经以完成/g, '读经已完成'],
    [/读经己完成/g, '读经已完成'],
    [/补读以完成/g, '补读已完成'],
    [/补读己完成/g, '补读已完成'],
    [/已读经完成/g, '读经已完成'],
    [/以读经完成/g, '读经已完成'],
    // 全量补读表达必须在单项规则之前匹配，避免子串被先消费
    [/全部都读了/g, '全部读经完成'],
    [/全都读了/g, '全部读经完成'],
    [/都读完了/g, '全部读经完成'],
    [/全读完了/g, '全部读经完成'],
    [/全部已读/g, '全部读经完成'],
    [/全都已读/g, '全部读经完成'],
    [/都已读了/g, '全部读经完成'],
    [/全都补完了/g, '全部补读完成'],
    [/全补完了/g, '全部补读完成'],
    [/已读完(?:了)?/g, '读经完成'],
    [/(?<!补)读完(?:了)?/g, '读经完成'],
    [/今天补上了?/g, '今天补读完成'],
    [/补上了?/g, '补读完成'],
    [/补完([0-9零一二三四五六七八九十两〇○]+)\s*天了?/g, '$1天补读完成'],
    [/补完了?/g, '补读完成'],
    [/((?:\d{4}年)?\d{1,2}月\d{1,2}日?\s*(?:至|到|[-~—–])\s*(?:\d{4}年)?(?:\d{1,2}月)?\d{1,2}日)\s*(?:已)?完成/g, '$1补读完成'],
    [/(?<!\d|至|到|[-~—–])(\d{4})年(\d{1,2})月(\d{1,2})日\s*(已)?完成/g, '$1-$2-$3 读经完成'],
    [/(?<!\d|年|至|到|[-~—–])(\d{1,2})月(\d{1,2})日\s*(已)?完成/g, '$1/$2 读经完成'],
    [/我和(.+?)都完成/g, '我和$1都读经完成']
  ];

  let normalized = text;
  for (const [pattern, replacement] of typoWhitelist) {
    normalized = normalized.replace(pattern, replacement);
  }

  const dynamicRules = getDynamicNormalizationRules(config);
  for (const rule of dynamicRules) {
    normalized = normalized.split(rule.from).join(rule.to);
  }

  return normalized;
}

function splitProxyNames(input) {
  const source = String(input || '').trim();
  if (!source) return [];

  return source
    .split(/[、,，及与跟和]/)
    .map(name => name.trim())
    .filter(Boolean);
}

const SELF_ALIAS_TOKENS = new Set(['我', '本人', '自己']);

// 非汇报标记：统计/讨论/通知类消息提及完成关键字不是打卡汇报。
// 用于 isReportLikeMessage 过滤，也用于 proxy 名字提取拒绝（P1-c）：
// 「未读统计读经完成」「讨论读经完成的标准」的前缀不是人名，
// 不得解析成 userName=未读统计/讨论 的 proxy 事件灌待审挡 gate。
const NON_REPORT_MARKERS = /未读统计|统计|已读名单|未读名单|读经计划|圣徒日历|完成率|讨论|分享会|通知|公告/u;
// 明显非人名的句式词（关于/一下/大家/标准…）：出现在 proxy 候选里
// 说明这是句子片段而非姓名。只收句式词，不收有/在等可入名的单字，
// 避免误伤真实代打卡（真实人名+完成）。
const NON_NAME_MARKERS = /关于|有关|对于|针对|一下|大家|你们|他们|谁|什么|怎么|为什么|是否|标准|情况|问题|时候|已经|还没|没有|一起|共同|读经|补读|完成/u;

function isPlausibleProxyName(candidate) {
  const name = String(candidate || '').trim();
  if (!name) return false;
  if (SELF_ALIAS_TOKENS.has(name)) return true;
  if (NON_REPORT_MARKERS.test(name) || NON_NAME_MARKERS.test(name)) return false;
  // 冒号/问号等标点说明是标签或句子，不是姓名（如「未读统计：张三」整段）
  if (/[：:；;？?！!。…]/u.test(name)) return false;
  if (/^\d+$/u.test(name)) return false;
  // 纯中文长串多半是句子片段；真实姓名/称呼（欧阳娜娜弟兄）远短于此
  if (/^[\u4e00-\u9fff]+$/u.test(name) && name.length > 8) return false;
  if (name.length > 24) return false;
  return true;
}

// 纯非汇报候选判定（第五轮 P2）：只有 NON_REPORT_MARKERS 命中且
// 去掉标记词/句式词/标点后不剩任何疑似姓名内容，才整行抑制
// （未读统计/讨论/大家讨论一下）。「张三讨论后」「今天讨论后」去掉
// 讨论仍剩姓名/时间状语，是真实汇报的句式变体，不得抑制丢失；
// 「未读统计：张三」是统计标签行，标签后的人名不构成汇报，仍抑制。
const NON_REPORT_LABEL_PREFIX = /^(?:未读统计|统计|已读名单|未读名单|读经计划|圣徒日历|通知|公告)[：:]/u;
function isPureNonReportCandidate(candidate) {
  const name = String(candidate || '').trim();
  if (!NON_REPORT_MARKERS.test(name)) return false;
  if (NON_REPORT_LABEL_PREFIX.test(name)) return true;
  const remainder = name
    .replace(/未读统计|已读名单|未读名单|读经计划|圣徒日历|完成率|分享会|统计|讨论|通知|公告/gu, '')
    .replace(/关于|有关|对于|针对|一下|大家|你们|他们|谁|什么|怎么|为什么|是否|标准|情况|问题|时候|已经|还没|没有|一起|共同|读经|补读|完成/gu, '')
    .replace(/[\s：:；;？?！!。…、,，·\-—的了呢吗吧啊呀哦嗯]/gu, '');
  return remainder.length === 0;
}

// proxy 前缀清洗：逐候选过滤非人名。全部被拒时分两路（第五轮 P2）：
// - 全部为纯非汇报候选（统计/讨论标签）：suppressedNonReport 整行
//   零事件，不入账、不进待审、不挡 gate（P1-c 不变）；
// - 其他被拒候选（大家/谁/张三讨论后/超长多名连写）：真实汇报
//   形态，恢复进 user_unbound 待审由管理员处置，绝不静默抑制，
//   也绝不回退成发送者自报入账。
function sanitizeProxyPrefix(result, prefix) {
  const candidates = splitProxyNames(prefix);
  const plausible = candidates.filter(isPlausibleProxyName);
  if (candidates.length > 0 && plausible.length === 0) {
    if (candidates.every(isPureNonReportCandidate)) {
      result.suppressedNonReport = true;
    } else {
      result.rejectedProxyName = String(prefix || '').trim();
      markNeedsAdminReview(result, 'user_unbound');
    }
    return null;
  }
  return plausible.length > 0 ? plausible.join('、') : null;
}

const RELATIVE_DATE_OFFSETS = new Map([
  ['今天', 0], ['今日', 0], ['当天', 0], ['本日', 0],
  ['昨天', -1], ['昨日', -1], ['前天', -2],
]);

function consumeSelfReportPrefix(input) {
  let prefix = String(input || '').trim();
  let relativeDateOffset = null;

  for (let guard = 0; guard < 3; guard += 1) {
    const match = prefix.match(/^(今天|今日|当天|本日|昨天|昨日|前天)的?/u);
    if (!match) break;
    relativeDateOffset = RELATIVE_DATE_OFFSETS.get(match[1]);
    prefix = prefix.slice(match[0].length).trim();
  }

  prefix = prefix.replace(/^的+/u, '').trim();
  // 「已经」是完成副词不是姓名成分（已经读经完成/我已经读经完成/
  // 张三已经读经完成）：剥除后按自报/代打卡正常解析，不进待审、
  // 不被 NON_NAME_MARKERS 抑制（第五轮 P2）。
  prefix = prefix.replace(/已经/gu, '').trim();
  return { prefix, relativeDateOffset };
}

function applySelfReportPrefix(result, prefix) {
  const consumed = consumeSelfReportPrefix(prefix);
  if (Number.isInteger(consumed.relativeDateOffset)) {
    result.relativeDateOffset = consumed.relativeDateOffset;
  }
  return consumed.prefix;
}

function resolveParsedDateSource(parsed = {}) {
  if (parsed.date) return 'explicit';
  if (Number.isInteger(parsed.relativeDateOffset)) return 'relative';
  return 'timestamp';
}


const CN_DIGIT_TOKEN = '[\u96f6\u3007\u25cb\u4e00\u4e8c\u4e24\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d]';
const CN_TENS_HEAD = '[\u4e8c\u4e24\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d]';
const DAY_COUNT_VALUE_PATTERN = `[0-9]+|\u5341${CN_DIGIT_TOKEN}?|${CN_TENS_HEAD}\u5341${CN_DIGIT_TOKEN}?|${CN_DIGIT_TOKEN}`;
const DAY_COUNT_PREFIX_PATTERN = new RegExp(
  `(${DAY_COUNT_VALUE_PATTERN})\\s*(\u65e5|\u5929)$`,
  'u'
);
const REMAINING_UNREAD_PATTERN = new RegExp(
  `(?:还有|还剩|剩余|剩|还差)\\s*(${DAY_COUNT_VALUE_PATTERN})\\s*(?:日|天)?\\s*(?:未读|没读|未完成|未补)?`,
  'u'
);
const COLLOQUIAL_READ_PATTERN = new RegExp(
  `^(.{0,30}?)(?:读了|已读|读经了|读经|补了|补读了|补读)\\s*(${DAY_COUNT_VALUE_PATTERN})\\s*(?:日|天)(?:\\s*[了啦喽咯])?`,
  'u'
);
const COLLOQUIAL_DAY_FIRST_READ_PATTERN = new RegExp(
  `^(.{0,30}?)(${DAY_COUNT_VALUE_PATTERN})\\s*(?:日|天)\\s*(?:已读|读完|读了|补读)(?:\\s*[了啦喽咯])?`,
  'u'
);

function extractRemainingUnreadDays(input) {
  const match = String(input || '').match(REMAINING_UNREAD_PATTERN);
  if (!match) return null;
  const days = chineseToNumber(match[1]);
  return days && days >= 0 ? days : null;
}

function applyRemainingUnreadHint(result, text) {
  const remainingDays = extractRemainingUnreadDays(text);
  if (remainingDays !== null) result.remainingUnreadDays = remainingDays;
}

function parseColloquialCompletion(text, result, dateMatch) {
  const match = text.match(COLLOQUIAL_READ_PATTERN)
    || text.match(COLLOQUIAL_DAY_FIRST_READ_PATTERN);
  if (!match || /(?:没|未|没有|还没)\s*(?:读|补)/u.test(text)) return false;
  // 累计/连续/坚持是统计口径（共读了20天），不是本次完成天数
  if (/(?:共|连续|坚持|累计)/u.test(match[1])) return false;
  const days = chineseToNumber(match[2]);
  if (days && days > 0) result.days = days;

  let prefix = applySelfReportPrefix(result, match[1].trim());
  if (dateMatch) prefix = prefix.replace(dateMatch[0], '').trim();
  prefix = stripChapterTokenFromPrefix(result, prefix);
  prefix = prefix.replace(/都$/u, '').trim();
  const proxyName = prefix ? sanitizeProxyPrefix(result, prefix) : null;
  if (proxyName) {
    result.userName = proxyName;
    result.isProxy = true;
  }
  return true;
}

function isRemainingUnreadHintOnly(input) {
  const text = String(input || '').trim();
  if (!text) return false;
  if (/读经(?:已|以)?完成|补读(?:已|以)?完成|读了|已读|补了|补读/u.test(text)) {
    return false;
  }
  return extractRemainingUnreadDays(text) !== null;
}

// 备选天数疑问分句（Astra 第二阶段 P1-1）：「还是3天？」一类分句
// 与前句构成天数备选，实际完成量未定。逗号切行时不得把备选分句
// 切成独立行静默抑制、让前句天数直接入账；保留与前句同行，交
// parseMessage 的尾随问句分句解析判 ambiguous 进待审。
// 选择词后可重复动词（还是补了3天？/还是补读3天），无问号结尾
// 的备选分句（补了2天，还是3天）同样是备选关系（B-P1-1）。
const ALTERNATIVE_DAYS_PATTERN = /(?:还是|或者|或是|或)\s*(?:补了|补读了|补读|补完|完成了|完成|读了|已读|补)?\s*(\d+|[一二两三四五六七八九十]+)\s*[天日]/gu;
function extractAlternativeDayCounts(text) {
  const days = [];
  for (const match of String(text || '').matchAll(ALTERNATIVE_DAYS_PATTERN)) {
    const value = chineseToNumber(match[1]);
    if (Number.isFinite(value) && value > 0) days.push(value);
  }
  return days;
}
function isAlternativeDaysClause(part) {
  // 不要求问号结尾：选择词本身已表达备选关系。
  return extractAlternativeDayCounts(part).length > 0;
}

function splitCommaSeparatedSegment(segment) {
  const parts = String(segment || '').split(/[，,]+/).map(part => part.trim()).filter(Boolean);
  const clauses = [];
  let current = '';
  for (const part of parts) {
    if (!current) {
      current = part;
    } else if (isRemainingUnreadHintOnly(part) || isAlternativeDaysClause(part)) {
      current = `${current}，${part}`;
    } else {
      clauses.push(current);
      current = part;
    }
  }
  if (current) clauses.push(current);
  return clauses;
}

function splitCheckinLines(message) {
  // 问号终结符保留在行尾（第六轮 P3）：「谁读经完成了？」切掉问号
  // 后与无问号的真实汇报变体无法区分，问句抑制会失效；其余分隔符
  // 照旧丢弃。重复内容归一化会剥尾随问号，不影响去重匹配。
  return String(message || '')
    .split(/[\n；;。!！]+/)
    .flatMap(segment => segment.split(/(?<=[？?])/u))
    .flatMap(splitCommaSeparatedSegment)
    .map(line => line.trim())
    .filter(Boolean);
}

function extractDayCountPrefix(prefix, action, result) {
  // 裸「N日读经完成」（1日/31日）：不解析为几号日期（date 保持
  // null），按 plain 今日完成 1 天入账到消息业务日（第五轮 P3
  // 注释与行为对齐，入账结果不变）。
  if (action === '读经完成' && /^([1-9]\d)\s*日$/.test(prefix)) {
    result.days = 1;
    return '';
  }

  const daysMatch = prefix.match(DAY_COUNT_PREFIX_PATTERN);
  if (!daysMatch) return prefix;

  // 序号/剩余/累计数字不是完成天数（第5天/欠3天/剩下2天/连续打卡30天/
  // 已坚持100天）：不设 days（按今日 1 天），前缀只保留可能的姓名部分。
  const head = prefix.slice(0, daysMatch.index).trimEnd();
  if (/(?:第|连续打卡|连续|坚持打卡|坚持|累计|打卡|共|欠|剩下|剩余|还差|还有|还剩|差|剩|还|共读了|共已读|累计读了)$/u.test(head)) {
    let cleaned = head;
    let previous;
    do {
      previous = cleaned;
      cleaned = cleaned.replace(
        /(?:连续打卡|坚持打卡|连续|坚持|累计|打卡|共读了|共|第|欠|剩下|剩余|还差|还有|还剩|差|剩|还|读了|已读|补了|补读|完成|还没|尚未|没有|未|没|已)$/u,
        '',
      ).trimEnd();
    } while (cleaned !== previous);
    return cleaned;
  }

  const days = chineseToNumber(daysMatch[1]);
  if (days && days > 0 && !result.rangeDays) {
    result.days = daysMatch[2] === '日' && days >= 7 ? 1 : days;
  }

  return prefix.slice(0, daysMatch.index).trim();
}

function normalizeSelfAliasName(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[（）()【】\[\]{}<>《》"'“”‘’·•・,，。!！?？:：;；\s_-]/g, '')
    .replace(/(姐妹|姊妹|弟兄|老师|老師|牧师|牧師|传道|傳道)$/u, '');
}

function isSenderSelfAlias(targetName, aliasCandidates = []) {
  const normalizedTarget = normalizeSelfAliasName(targetName);
  if (!normalizedTarget) return false;
  if (SELF_ALIAS_TOKENS.has(normalizedTarget)) return true;

  return aliasCandidates
    .map(alias => normalizeSelfAliasName(alias))
    .filter(Boolean)
    .some(alias => alias === normalizedTarget);
}

// 英文书名/缩写形态（John/Ps/Psalm/1 Cor）：只有这类拉丁词紧贴数字才按
// 章节处理；普通拉丁词（ok/Day）后的数字是真实天数/日期，不得剥除（R6）。
const LATIN_BOOK_NAME_PATTERN = '(?:[1-3]\\s*)?(?:Genesis|Gen|Exodus|Exod|Ex|Leviticus|Lev|Numbers|Num|Deuteronomy|Deut|Joshua|Josh|Judges|Judg|Ruth|Samuel|Sam|Kings|Kgs|Chronicles|Chr|Ezra|Nehemiah|Neh|Esther|Esth|Job|Psalms|Psalm|Psa|Ps|Proverbs|Prov|Ecclesiastes|Eccl|Song|Isaiah|Isa|Jeremiah|Jer|Lamentations|Lam|Ezekiel|Ezek|Daniel|Dan|Hosea|Hos|Joel|Amos|Obadiah|Obad|Jonah|Micah|Mic|Nahum|Nah|Habakkuk|Hab|Zephaniah|Zeph|Haggai|Hag|Zechariah|Zech|Malachi|Mal|Matthew|Matt|Mark|Luke|John|Acts|Romans|Rom|Corinthians|Cor|Galatians|Gal|Ephesians|Eph|Philippians|Phil|Colossians|Col|Thessalonians|Thess|Timothy|Tim|Titus|Philemon|Phlm|Hebrews|Heb|James|Jas|Peter|Pet|Jude|Revelation|Rev)';

function createParseResult() {
  return {
    userName: null,
    days: 1,
    date: null,
    isProxy: false,
    needsAdminReview: false,
    // 审核原因集：fallback 只移除 invalid_date 一项，其他原因保留锁定（R1）
    reviewReasons: [],
    dateInvalid: false,
    relativeDateOffset: null,
    remainingUnreadDays: null,
    // 统计/讨论类非汇报行：零事件，不入账不进待审（P1-c）
    suppressedNonReport: false,
    // 被拒的 proxy 前缀（大家/谁/张三讨论后）：进 user_unbound 待审
    // 由管理员处置，不抑制、不回退发送者自报（第五轮 P2）
    rejectedProxyName: null,
    // 英文章节 token（John 3-5）：从 proxy 前缀剥除，按自报今日完成处理
    chapterToken: null,
    chapterPair: null,
  };
}

function markNeedsAdminReview(result, reason) {
  result.needsAdminReview = true;
  if (reason && !result.reviewReasons.includes(reason)) {
    result.reviewReasons.push(reason);
  }
}

function isValidDateParts(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day;
}

function formatDateParts(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function referenceDateParts(config = {}, options = {}) {
  const timestamp = normalizeTimestamp(options?.timestamp);
  const businessDate = resolveCheckinDate(timestamp ?? Date.now(), config);
  const match = String(businessDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  if (match) return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

// 已知拉丁人名+数字对的日期窗（P2）：成员叫 John/Mark 时，所有人
// 「John 3-5读经完成」不得被解析成 3月5日。仅当数字对是补读窗口内
// 合理近期日期（最近一次出现距业务日 -62..+1 天，62 与日期范围
// 跨度上限一致）才按人名+日期解释；否则保留章节解释。
const KNOWN_NAME_DATE_WINDOW_DAYS = 62;
function nearestDateDiffDays(month, day, ref) {
  let best = null;
  for (const year of [ref.year - 1, ref.year, ref.year + 1]) {
    if (!isValidDateParts(year, month, day)) continue;
    const diff = Math.round(
      (Date.UTC(year, month - 1, day) - Date.UTC(ref.year, ref.month - 1, ref.day))
      / (24 * 60 * 60 * 1000),
    );
    if (best === null || Math.abs(diff) < Math.abs(best)) best = diff;
  }
  return best;
}

function isPlausibleRecentDatePair(month, day, ref) {
  const diff = nearestDateDiffDays(month, day, ref);
  return diff !== null && diff >= -KNOWN_NAME_DATE_WINDOW_DAYS && diff <= 1;
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

// 章节 token（John 3-5）不是 proxy 姓名：从完成前缀剥除，
// 「John 3-5读经完成」按发送者自报今日完成，「张三 John 3-5读经完成」
// 仍是代张三打卡。token/pair 由 applyDateMatch 记录在 result 上。
function stripChapterTokenFromPrefix(result, prefix) {
  if (!result?.chapterToken || !result?.chapterPair) return prefix;
  const pattern = new RegExp(
    `\\b${escapeRegExp(result.chapterToken)}\\.?\\s*${escapeRegExp(result.chapterPair)}`,
    'iu',
  );
  return String(prefix || '').replace(pattern, ' ').replace(/\s+/gu, ' ').trim();
}

// 日期范围补读（如「12月27-31日补读完成」）：结束日为记录日期，
// 范围天数为补读天数。旧逻辑只匹配第一个「27-31」并当成月-日，
// 生成 2026-27-31 这类无效日期后整条被丢弃且不进待处理。
function applyDateRangeMatch(result, text, config, options) {
  const ref = referenceDateParts(config, options);
  const patterns = [
    {
      // 2026-12-27-31 / 2026/12/27~2027/1/2 / 2026-12-27~1-2
      regex: /(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*(?:[-~—–]|至|到)\s*(?:(\d{4})[-/])?(?:(\d{1,2})[-/])?(\d{1,2})(?!\d)/u,
      extract: m => ({
        startYear: Number(m[1]), startMonth: Number(m[2]), startDay: Number(m[3]),
        endYear: m[4] ? Number(m[4]) : null,
        endMonth: m[5] ? Number(m[5]) : Number(m[2]), endDay: Number(m[6]),
        explicitYear: true,
      }),
    },
    {
      // 12月27-31日 / 12月27日至31日 / 2026年12月27日至2027年1月2日
      regex: /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日?\s*(?:[-~—–]|至|到)\s*(?:(\d{4})年)?(?:(\d{1,2})月)?(\d{1,2})日?/u,
      extract: m => ({
        startYear: m[1] ? Number(m[1]) : ref.year,
        startMonth: Number(m[2]), startDay: Number(m[3]),
        endYear: m[4] ? Number(m[4]) : null,
        endMonth: m[5] ? Number(m[5]) : Number(m[2]), endDay: Number(m[6]),
        explicitYear: Boolean(m[1] || m[4]),
      }),
    },
    {
      // 12/27-31 / 12-27~31 / 12/27-1/2
      regex: /(?<!\d)(\d{1,2})[-/](\d{1,2})\s*(?:[-~—–]|至|到)\s*(?:(\d{1,2})[-/])?(\d{1,2})(?!\d)/u,
      extract: m => ({
        startYear: ref.year, startMonth: Number(m[1]), startDay: Number(m[2]),
        endYear: null,
        endMonth: m[3] ? Number(m[3]) : Number(m[1]), endDay: Number(m[4]),
        explicitYear: false,
      }),
    },
    {
      // 27日至31日（无月份，推断同下）
      regex: /(?<!\d)(\d{1,2})日\s*(?:至|到)\s*(\d{1,2})日/u,
      extract: m => {
        let { year, month } = ref;
        if (Number(m[2]) > ref.day) {
          month -= 1;
          if (month < 1) { month = 12; year -= 1; }
        }
        return {
          startYear: year, startMonth: month, startDay: Number(m[1]),
          endYear: null, endMonth: month, endDay: Number(m[2]),
          explicitYear: false,
        };
      },
    },
    {
      // 27-31日（无月份，按消息业务月推断；结束日在业务日之后则为上月）
      regex: /(?<!\d)(\d{1,2})\s*[-~—–]\s*(\d{1,2})日/u,
      extract: m => {
        let { year, month } = ref;
        if (Number(m[2]) > ref.day) {
          month -= 1;
          if (month < 1) { month = 12; year -= 1; }
        }
        return {
          startYear: year, startMonth: month, startDay: Number(m[1]),
          endYear: null, endMonth: month, endDay: Number(m[2]),
          explicitYear: false,
        };
      },
    },
  ];

  for (const { regex, extract } of patterns) {
    const match = text.match(regex);
    if (!match) continue;
    const parts = extract(match);
    let { startYear, endYear } = parts;
    const { startMonth, startDay, endMonth, endDay } = parts;
    if (endYear === null) endYear = startYear + (endMonth < startMonth ? 1 : 0);
    // 年初汇报去年底范围（如 1 月报 12月27-31日）：结束日远在业务日之后则整体退一年
    if (!parts.explicitYear && isValidDateParts(endYear, endMonth, endDay)) {
      const endMs = Date.UTC(endYear, endMonth - 1, endDay);
      const refMs = Date.UTC(ref.year, ref.month - 1, ref.day);
      if (endMs - refMs > 183 * 24 * 60 * 60 * 1000) {
        startYear -= 1;
        endYear -= 1;
      } else if (refMs - endMs > 350 * 24 * 60 * 60 * 1000) {
        // 年底汇报明年初范围（如 12-31 报 1月1-2日）：整体进一年再走未来校验
        startYear += 1;
        endYear += 1;
      }
    }
    const valid = isValidDateParts(startYear, startMonth, startDay)
      && isValidDateParts(endYear, endMonth, endDay);
    const spanDays = valid
      ? Math.round((Date.UTC(endYear, endMonth - 1, endDay)
        - Date.UTC(startYear, startMonth - 1, startDay)) / (24 * 60 * 60 * 1000)) + 1
      : 0;
    const endAfterRefDays = valid
      ? Math.round((Date.UTC(endYear, endMonth - 1, endDay)
        - Date.UTC(ref.year, ref.month - 1, ref.day)) / (24 * 60 * 60 * 1000))
      : 0;
    if (!valid || spanDays < 1 || spanDays > 62 || endAfterRefDays > 1) {
      // 无效/倒置/未来日期范围：不按该日期入账；先走天数兜底，兜底不了进待审
      markNeedsAdminReview(result, 'invalid_date');
      result.dateInvalid = true;
      return match;
    }
    result.date = formatDateParts(endYear, endMonth, endDay);
    result.days = spanDays;
    result.rangeDays = spanDays;
    return match;
  }
  return null;
}

// 已知用户名/别名（拉丁名）：token 与已知用户同名时是人名不是书名，
// 不得按章节解释吞掉其后的日期/天数（如用户 Dan 报「Dan 12-30」）。
// 来源：options.knownUserNames（extract 从 userMap 收集）或 config 同名字段。
function knownLatinNameSet(config = {}, options = {}) {
  const names = [
    ...(Array.isArray(options?.knownUserNames) ? options.knownUserNames : []),
    ...(Array.isArray(config?.knownUserNames) ? config.knownUserNames : []),
  ];
  const set = new Set();
  for (const name of names) {
    const normalized = String(name || '').trim().toLowerCase().replace(/\s+/gu, ' ');
    if (!normalized) continue;
    set.add(normalized);
    set.add(normalized.split(' ')[0]);
  }
  return set;
}

function applyDateMatch(result, text, config = {}, options = {}) {
  const rangeMatch = applyDateRangeMatch(result, text, config, options);
  if (rangeMatch) return rangeMatch;

  const ref = referenceDateParts(config, options);
  const refMs = Date.UTC(ref.year, ref.month - 1, ref.day);
  // 无年份单日：与范围版一致的最近年份推断。1 月报 12月31日退到去年；
  // 明显未来或一年前歧义日期转人工，不静默记错年。
  const applySingleDate = (explicitYear, month, day) => {
    let year = explicitYear ?? ref.year;
    if (!isValidDateParts(year, month, day)) {
      markNeedsAdminReview(result, 'invalid_date');
      result.dateInvalid = true;
      return;
    }
    let diffDays = Math.round((Date.UTC(year, month - 1, day) - refMs) / (24 * 60 * 60 * 1000));
    if (!explicitYear && diffDays > 183) {
      year -= 1;
      diffDays = Math.round((Date.UTC(year, month - 1, day) - refMs) / (24 * 60 * 60 * 1000));
    } else if (!explicitYear && diffDays < -350) {
      // 年底报明年 1月1日：进一年（+1 天在允许窗内），不再记到一年前
      year += 1;
      diffDays = Math.round((Date.UTC(year, month - 1, day) - refMs) / (24 * 60 * 60 * 1000));
    }
    if (diffDays > 1) {
      markNeedsAdminReview(result, 'invalid_date');
      result.dateInvalid = true;
      return;
    }
    result.date = formatDateParts(year, month, day);
  };

  // 单日中文日期：12月31日 / 2026年12月31日
  const chineseMatch = text.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/u);
  if (chineseMatch) {
    applySingleDate(
      chineseMatch[1] ? Number(chineseMatch[1]) : null,
      Number(chineseMatch[2]),
      Number(chineseMatch[3]),
    );
    return chineseMatch;
  }

  const dateMatch = text.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2})/);
  if (!dateMatch) return null;
  // 章节范围（如「出埃及记12-14章」「诗篇23-25」）不是日期，按当日处理
  const afterMatch = text.slice(dateMatch.index + dateMatch[0].length);
  if (/^\s*[章节篇]/u.test(afterMatch)) return null;
  // 书名/简称紧贴数字范围是章节（如「创1-3」「出埃及记12-14」「约3-16」），不是日期
  const beforeMatch = text.slice(0, dateMatch.index).trimEnd();
  // 英文书名（John 3-5）与「读到3-5」是章节，不是月-日日期；
  // 普通拉丁词（ok 12-31）后的数字是真实日期，不得丢弃（R6）。
  // 书名须有前置边界：Alex 尾部的 ex 不是 Exodus，不得吞掉 12-30（P2-a）；
  // token 与已知用户名/别名相同（Dan）是人名，同样不按章节解释。
  const latinBookMatch = beforeMatch.match(
    new RegExp(`(?:^|[^A-Za-z])(${LATIN_BOOK_NAME_PATTERN})\\.?$`, 'iu'),
  );
  const latinToken = latinBookMatch
    ? latinBookMatch[1].trim().toLowerCase().replace(/\s+/gu, ' ') : null;
  if (latinToken) {
    const isKnownName = knownLatinNameSet(config, options).has(latinToken);
    const pairParts = dateMatch[1].replace(/\//g, '-').split('-').map(Number);
    // 已知人名+显式年份日期或补读窗口内近期日期：按人名+日期解释（Dan 12-30）；
    // 已知人名+非近期数字对（John 3-5 在 12-31）与未知书名一样是章节（P2）。
    const knownNameDate = isKnownName && (pairParts.length === 3
      || isPlausibleRecentDatePair(pairParts[0], pairParts[1], ref));
    if (!knownNameDate) {
      // 已知人名 + 合法日历日期但在补读窗口外（12-31 发
      // 「John 10-15读经完成」，77 天前）：更像超窗补读日期而非
      // 章节，进 invalid_date 待审，绝不剥 token 让发送者自报得
      // 今日 1 天（第五轮 P2）。规则按实述（第六轮 P3）：数字对
      // 最近一次出现落在过去且距业务日超过 62 天即进待审——最近
      // 一次出现的距今本就至多约半年，旧「>= -183」下界是 no-op
      // 已删，不收紧频带（收紧会让更旧的超窗日期变回章节自报）。
      // 最近一次出现是未来日期的数字对（12-31 的 John 3-5、
      // John 6-15）仍按章节自报，不误伤。
      if (isKnownName && pairParts.length === 2) {
        const diffDays = nearestDateDiffDays(pairParts[0], pairParts[1], ref);
        if (diffDays !== null && diffDays < -KNOWN_NAME_DATE_WINDOW_DAYS) {
          markNeedsAdminReview(result, 'invalid_date');
          result.dateInvalid = true;
          return dateMatch;
        }
      }
      result.chapterToken = latinBookMatch[1].trim();
      result.chapterPair = dateMatch[1];
      return null;
    }
  }
  if (/(?:读到|读至|看到)$/u.test(beforeMatch)) return null;
  if (/(?:创世记|出埃及记|利未记|民数记|申命记|约书亚记|士师记|路得记|撒母耳记|列王纪|历代志|以斯拉记|尼希米记|以斯帖记|约伯记|诗篇|箴言|传道书|雅歌|以赛亚书|耶利米书|哀歌|以西结书|但以理书|何西阿书|约珥书|阿摩司书|俄巴底亚书|约拿书|弥迦书|那鸿书|哈巴谷书|西番雅书|哈该书|撒迦利亚书|玛拉基书|马太福音|马可福音|路加福音|约翰福音|使徒行传|罗马书|哥林多前书|哥林多后书|加拉太书|以弗所书|腓立比书|歌罗西书|帖撒罗尼迦前书|帖撒罗尼迦后书|提摩太前书|提摩太后书|提多书|腓利门书|希伯来书|雅各书|彼得前书|彼得后书|约翰一书|约翰二书|约翰三书|犹大书|启示录|[创出利民申书士得撒王代拉尼斯伯诗箴传歌赛耶哀结但何珥摩俄拿弥鸿哈番该亚玛太可路约徒罗林加弗腓西帖提多门来雅彼犹启])$/u.test(beforeMatch)) return null;
  const normalized = dateMatch[1].replace(/\//g, '-').split('-').map(Number);
  if (normalized.length === 2 && (normalized[0] > 12 || normalized[1] > 31)) {
    // 无日/月标记且不像月-日：多半是章节等数字范围，不当日期也不转人工
    return null;
  }
  const [explicitYear, month, day] = normalized.length === 3
    ? normalized
    : [null, normalized[0], normalized[1]];
  applySingleDate(explicitYear, month, day);
  return dateMatch;
}

function applyCompletionPrefix({ result, match, dateMatch }) {
  const action = match[2];
  let prefix = applySelfReportPrefix(result, match[1].trim());
  // 否定完成（还没完成/未补读完成）不是汇报完成：转人工，不入账不静默丢
  if (/(?:还没|尚未|没有|还未|未|没)(?:完成|补读|读经)/u.test(prefix)) {
    markNeedsAdminReview(result, 'negated_completion');
    return;
  }
  if (/读经(?:已|以)?完成|补读(?:已|以)?完成/.test(prefix)) return;
  if (dateMatch) prefix = prefix.replace(dateMatch[0], '').trim();
  prefix = stripChapterTokenFromPrefix(result, prefix);
  prefix = extractDayCountPrefix(prefix, action, result);
  prefix = applySelfReportPrefix(result, prefix);
  prefix = applySelfReportPrefix(result, prefix.replace(/都$/u, '').trim());
  if (/^全部?$/.test(prefix)) {
    result.allCatchUp = true;
    return;
  }
  const proxyName = prefix ? sanitizeProxyPrefix(result, prefix) : null;
  if (proxyName) {
    result.userName = proxyName;
    result.isProxy = true;
  }
}


// --- 天数兜底解析（第二阶段）---
// 关键字命中但日期解析失败/无日期时，次级解析只提取「完成天数」：
// 显式数字/中文数字天数、裸范围跨度（如 27~31）、全部补完=未读余额、
// 今日完成=1（正常路径已覆盖）。章节范围（诗篇23-25、出埃及记12-14章）
// 与带月/日标记的日期串先剥除，绝不把章节数字或无效日期的跨度当补读天数——
// 无效/未来日期本身可能是笔误，跨度不可信；只有与日期串分离的显式天数才兜底。
// 多个冲突数字（如「补了3天又5天」）判含糊，交待审不入账。
const FULL_BOOK_NAMES = '创世记|出埃及记|利未记|民数记|申命记|约书亚记|士师记|路得记|撒母耳记|列王纪|历代志|以斯拉记|尼希米记|以斯帖记|约伯记|诗篇|箴言|传道书|雅歌|以赛亚书|耶利米书|哀歌|以西结书|但以理书|何西阿书|约珥书|阿摩司书|俄巴底亚书|约拿书|弥迦书|那鸿书|哈巴谷书|西番雅书|哈该书|撒迦利亚书|玛拉基书|马太福音|马可福音|路加福音|约翰福音|使徒行传|罗马书|哥林多前书|哥林多后书|加拉太书|以弗所书|腓立比书|歌罗西书|帖撒罗尼迦前书|帖撒罗尼迦后书|提摩太前书|提摩太后书|提多书|腓利门书|希伯来书|雅各书|彼得前书|彼得后书|约翰一书|约翰二书|约翰三书|犹大书|启示录';
const CHAPTER_RANGE_STRIP_PATTERNS = [
  // 全称书名紧贴数字（范围或单章）：出埃及记12-14、诗篇23
  new RegExp(`(?:${FULL_BOOK_NAMES})\\s*\\d+\\s*(?:[-~—–]\\s*\\d+)?\\s*[章节篇]?`, 'gu'),
  // 单字书名简称只剥章节形态（范围或带章节单位）：创1-3、约3-16、诗23篇。
  // 裸「多3天」不是章节——「多」是量词，剥掉会吞掉真实完成天数。
  /[创出利民申书士得撒王代拉尼斯伯诗箴传歌赛耶哀结但何珥摩俄拿弥鸿哈番该亚玛太可路约徒罗林加弗腓西帖提多门来雅彼犹启]\s*\d+\s*(?:[-~—–]\s*\d+\s*[章节篇]?|[章节篇])/gu,
  // 英文书名/缩写章节（John 3-5、Ps 23-25）由 stripLatinChapterTokens
  // 单独处理：须判已知人名与数字后跟天/日，静态正则表达不了（P2-a）
  // 「读到23-25」是读到第几章，不是补读跨度
  /(?:读到|读至|看到|读完第)\s*\d+\s*(?:[-~—–]\s*\d+)?\s*[章节篇]?/gu,
  // 数字范围带章节单位：12-14章、23-25篇、3章
  /\d+\s*(?:[-~—–]\s*\d+)?\s*[章节篇]/gu,
];
const DATE_TOKEN_STRIP_PATTERNS = [
  // 带年月日标记的日期/范围串（含无效与未来日期）：13月40日、12月31-27日、2026-13-40
  /(?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*日?\s*(?:(?:[-~—–]|至|到)\s*(?:\d{4}\s*年\s*)?(?:\d{1,2}\s*月\s*)?\d{1,2}\s*日?)?/gu,
  /\d{4}\s*[-/]\s*\d{1,2}\s*[-/]\s*\d{1,2}(?:\s*(?:[-~—–]|至|到)\s*(?:\d{4}\s*[-/])?(?:\d{1,2}\s*[-/])?\d{1,2})?/gu,
  // 月-日/月/日范围串：12/27-31、12-27~1-2（正常解析已处理，兜底不重复取跨度）
  /(?<!\d)\d{1,2}\s*[-/]\s*\d{1,2}\s*(?:[-~—–]|至|到)\s*(?:\d{1,2}\s*[-/]\s*)?\d{1,2}(?!\d)/gu,
  // 日范围串：27日至31日、27-31日（正常解析已处理或已判无效）
  /(?<!\d)\d{1,2}\s*日\s*(?:至|到)\s*\d{1,2}\s*日/gu,
  /(?<!\d)\d{1,2}\s*[-~—–]\s*\d{1,2}\s*日/gu,
];

// 兜底只接受「完成形」天数：动词+天数（补了N天/完成N天/补完N天/补读N天/
// 补读完成N天/读了N天）或天数+完成（N天补读完成/N天已读）。序号（第N天）、
// 剩余（还差/还有/欠/剩下/没读/未读）、连续/共/坚持打卡、N天后/前都不是
// 本次完成天数，绝不入账——剩余数几乎总在余额内，误记会把未读错误清零。
const FALLBACK_VERB_FIRST_PATTERN = new RegExp(
  `(?:补读完成|读经完成|补完了|补完|补读了|补读|补了|补上|完成了|完成|读完了|读完|读了|已读)\\s*(${DAY_COUNT_VALUE_PATTERN})\\s*(天|日)`,
  'gu',
);
const FALLBACK_COUNT_FIRST_PATTERN = new RegExp(
  `(${DAY_COUNT_VALUE_PATTERN})\\s*(天|日)\\s*(?:补读完成|读经完成|补完了|补完|补读|读完了|读完|已读|完成了|完成)`,
  'gu',
);
// 计数前紧贴这些词说明数字是序号/剩余/累计，不是本次完成
const FALLBACK_REJECT_PREFIX = /(?:第|连续打卡|连续|坚持打卡|坚持|累计|共读了|共|还差|还有|还剩|剩下|剩余|欠|差|剩|还|没读|未读|打卡)$/u;
// 动词前紧贴否定说明未完成（还没完成N天/未补读N天）
const FALLBACK_REJECT_VERB_PREFIX = /(?:还没|尚未|没有|没|未|还未)$/u;

// 英文书名/缩写章节剥除：John 3-5、Ps 23-25、Psalm 23。
// 不剥除的情形：普通拉丁词（ok 3天，R6，\b 已挡）；数字后跟「天/日」
// 是完成天数不是章节（Peter 3天补读完成兜底应=3）；token 与已知
// 用户名/别名相同且数字对是补读窗口内近期日期时是人名+日期
// （Dan 12-30 不得被当章节吞掉）；已知人名+非近期数字对（成员 John
// 在场时所有人的 John 3-5 / John 23-25）仍是章节，必须剥除，
// 不得把章节跨度当补读天数兜底（P2）。
function stripLatinChapterTokens(text, knownNames, ref) {
  const pattern = new RegExp(
    `\\b(${LATIN_BOOK_NAME_PATTERN})\\.?\\s*(\\d+)\\s*(?:[-~—–]\\s*(\\d+))?\\s*[章节篇]?`,
    'giu',
  );
  return text.replace(pattern, (match, token, first, second, offset, whole) => {
    const normalizedToken = String(token).trim().toLowerCase().replace(/\s+/gu, ' ');
    if (knownNames.has(normalizedToken)) {
      if (second === undefined) return match;
      if (ref && isPlausibleRecentDatePair(Number(first), Number(second), ref)) return match;
      return ' ';
    }
    if (/^\s*[天日]/u.test(whole.slice(offset + match.length))) return match;
    return ' ';
  });
}

function extractFallbackDayCount(text, parsed = {}, options = {}) {
  const normalized = normalizeCheckinTypos(String(text || '').trim());
  if (parsed?.allCatchUp || /全部(?:补读|读经)完成/u.test(normalized)) {
    return { allCatchUp: true, days: null, source: 'all_catch_up' };
  }
  let stripped = normalized;
  // 「还剩X天未读」是剩余提示，不是完成天数
  stripped = stripped.replace(new RegExp(REMAINING_UNREAD_PATTERN.source, 'gu'), ' ');
  for (const pattern of CHAPTER_RANGE_STRIP_PATTERNS) stripped = stripped.replace(pattern, ' ');
  stripped = stripLatinChapterTokens(
    stripped,
    knownLatinNameSet(options.config || {}, options),
    referenceDateParts(options.config || {}, options),
  );
  for (const pattern of DATE_TOKEN_STRIP_PATTERNS) stripped = stripped.replace(pattern, ' ');

  const candidates = []; // { value, start, end }
  const accept = (value, unit, start, end) => {
    if (value === null || value < 1) return;
    // X日 且 X>=7 是日期（几号），不是天数，与 extractDayCountPrefix 口径一致
    if (unit === '日' && value >= 7) return;
    // N天后/N天前是时间偏移，不是完成天数
    if (/^[后前]/u.test(stripped.slice(end))) return;
    candidates.push({ value, start, end });
  };

  for (const match of stripped.matchAll(FALLBACK_VERB_FIRST_PATTERN)) {
    const before = stripped.slice(0, match.index).trimEnd();
    if (FALLBACK_REJECT_VERB_PREFIX.test(before)) continue;
    // 「共读了20天」是累计；动词前紧贴共/连续/坚持同样拒绝
    if (/(?:共|连续|坚持|累计)$/u.test(before)) continue;
    accept(chineseToNumber(match[1]), match[2], match.index, match.index + match[0].length);
  }
  for (const match of stripped.matchAll(FALLBACK_COUNT_FIRST_PATTERN)) {
    const before = stripped.slice(0, match.index).trimEnd();
    if (FALLBACK_REJECT_PREFIX.test(before)) continue;
    if (/(?:还没|尚未|没有|还未|未|没)(?:完成|补读|读经)?$/u.test(before)) continue;
    accept(chineseToNumber(match[1]), match[2], match.index, match.index + match[0].length);
  }
  // 紧贴已接受完成形的裸天数（读经完成3天5天/补了3天又5天）是冲突数字，判含糊
  const barePattern = new RegExp(`(${DAY_COUNT_VALUE_PATTERN})\\s*(天|日)`, 'gu');
  for (const match of stripped.matchAll(barePattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (candidates.some(c => start >= c.start && end <= c.end)) continue;
    const adjacent = candidates.some((c) => {
      const between = stripped.slice(c.end, start);
      return start >= c.end && /^\s*(?:又|再|和|、|，|,)?\s*$/u.test(between);
    });
    if (adjacent) accept(chineseToNumber(match[1]), match[2], start, end);
  }
  // 裸范围跨度只在完成语境下接受：27~31补读完成 / 补读27~31。
  // 章节（John 3-5、读到23-25）已在上面剥除，不会走到这里。
  for (const match of stripped.matchAll(/(?<!\d)(\d{1,2})\s*([-~—–])\s*(\d{1,2})(?!\d)/gu)) {
    // 连字符月-日形态（12-30）是日期不是跨度，正常解析优先按日期；
    // 兜底不得把它算成 19 天（Alex/Dan 12-30）。波浪号范围（27~31）仍是跨度。
    if (match[2] === '-' && Number(match[1]) <= 12 && Number(match[3]) <= 31) continue;
    const before = stripped.slice(0, match.index).trimEnd();
    const after = stripped.slice(match.index + match[0].length).trimStart();
    const completionContext = /(?:补读|补了|补完|读经|完成)$/u.test(before)
      || /^(?:补读完成|读经完成|补完|完成|已读)/u.test(after);
    if (!completionContext) continue;
    const start = Number(match[1]);
    const end = Number(match[3]);
    if (start >= 1 && end >= start && end <= 31) {
      candidates.push({ value: end - start + 1, start: match.index, end: match.index + match[0].length });
    } else {
      candidates.push({ value: Number.NaN, start: match.index, end: match.index + match[0].length });
    }
  }

  if (!candidates.length) {
    // 无效日期 +「今天」完成：日期串是笔误，完成的是今天，兜底 1 天
    if (parsed?.dateInvalid
      && (parsed?.relativeDateOffset === 0 || /今天|今日/u.test(normalized))) {
      return { days: 1, source: 'today' };
    }
    return null;
  }
  const distinct = [...new Set(candidates.map(c => c.value))];
  if (distinct.length > 1 || distinct.some(value => !Number.isFinite(value) || value < 1)) {
    return { ambiguous: true, days: null, candidates: distinct.filter(Number.isFinite) };
  }
  return { days: distinct[0], source: 'explicit_day_count' };
}

// 未读余额：优先用户快照 unreadDays（状态引擎维护），缺失时按历史推导。
// 兜底上限 = 余额 + 1：当日 04:05 重置已 +1，但快照可能尚未同步今日重置，
// 且「今日完成」本身占 1 天；允许比余额多 1 避免把正常今日打卡挡进待审，
// 超出则更像误报/章节数字冒充，进待审不入账。
async function resolveUnreadBalance({ user, db, config, messageObj }) {
  // 快照存在但非有限（Infinity/NaN/非数字）是数据损坏：返回 NaN，
  // 调用方一律进待审，绝不让 NaN 比较恒假绕过余额上限（P3）。
  // 快照缺失（undefined）才按历史推导。
  if (user?.unreadDays !== undefined && user?.unreadDays !== null && user?.unreadDays !== ''
    && !Number.isFinite(Number(user.unreadDays))) {
    return Number.NaN;
  }
  const snapshot = Number(user?.unreadDays);
  if (Number.isFinite(snapshot) && snapshot >= 0) return snapshot;
  const userRecords = typeof db?.getCheckinRecords === 'function'
    ? await db.getCheckinRecords({ userId: user.id }) : [];
  const stateEvents = typeof db?.listReadingStateEvents === 'function'
    ? await db.listReadingStateEvents({ userId: user.id, final: true }) : [];
  return deriveOutstandingUnreadDaysFromHistory({
    currentUser: user,
    userId: user.id,
    records: userRecords,
    stateEvents,
    config,
    referenceTime: normalizeTimestamp(messageObj?.timestamp) ?? Date.now(),
  });
}

// 显式天数判定（跨消息同日重复用）：天数>1、日期范围、全量补完、
// 或文本明说 1 天（补了1天/1天补读完成/一日补读完成）都是显式补读；
// 裸「读经完成/补读完成」是默认 1 天今日完成，重复时进待审不双记（P1-a）。
// 行首裸「1日读经完成」不解析为 1 号日期（date=null），按 plain
// 今日完成 1 天入账到消息业务日，不是显式天数（P1-1，第五轮 P3
// 注释对齐）：计数在前的数字+日一律不算显式，只有动词+1日
// （补了1日）与中文一日算。
function hasExplicitDayCount(line, parsed = {}, eventDays = 1) {
  if (parsed?.allCatchUp || parsed?.rangeDays) return true;
  if (Number(eventDays) > 1) return true;
  const text = normalizeCheckinTypos(String(line || ''));
  return /(?:补了|补读了|补读|补完|完成了|完成|读了|已读)\s*(?:1|一)\s*[天日]/u.test(text)
    || /(?:^|[^\d月年])(?:1\s*天|一\s*[天日])\s*(?:补读|读经|已读|完成)/u.test(text);
}

// 跨消息重复匹配的文本归一化（P2）：尾随/前导标点与 emoji 不构成
// 新汇报（读经完成。✅！ 与读经完成同文），空白差异同样忽略。
function normalizeDuplicateContent(text) {
  return normalizeCheckinTypos(String(text || ''))
    .replace(/\s+/gu, '')
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D。．.!！?？~～…·、,，;；:：]+/gu, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D。．.!！?？~～…·、,，;；:：]+$/gu, '');
}

function isSameDuplicateContent(line, recordContent) {
  const normalizedLine = normalizeDuplicateContent(line);
  const normalizedRecord = normalizeDuplicateContent(recordContent);
  if (normalizedLine && normalizedLine === normalizedRecord) return true;
  return String(line || '').trim() === String(recordContent || '').trim();
}

// 同文内容典范键（第九轮 P2）：与 isSameDuplicateContent 等价——
// 归一非空时以归一为准，归一为空（纯 emoji/标点行）时以原文
// trim 为准。isSame(a,b) 为真当且仅当两键相等：归一相等且
// 非空即同键；原文相等则归一必相等、或同为空走原文键；归一
// 一空一非空时原文不可能相等。occurrence 计数用此键，与
// matchingApplied 的 isSame 谓词同口径，不再出现归一同键但
// isSame 为假（✅ 与 ！归一同为空）时错位认领。
function canonicalDuplicateContentKey(text) {
  return normalizeDuplicateContent(text) || String(text || '').trim();
}

// plain 今日完成判定（P2 不变式：一人一日一次 plain 今日完成）：
// 默认 1 天的读经/补读完成形（读经完成/今日读经完成/补读完成/
// 1日读经完成），换措辞重复同样命中；显式补读（补了1天）与
// 全量补完不是 plain，可与 plain 同日并存。
function isPlainCompletionContent(text, days) {
  if (Number(days) !== 1) return false;
  const normalized = normalizeDuplicateContent(text);
  if (!/(?:读经|补读)(?:已|以)?完成/u.test(normalized)) return false;
  return !hasExplicitDayCount(normalized, {}, 1);
}

// 已应用记录天数（累计判定用）：非法/缺失按 1 天计，fail-closed
// 不让坏记录以 0 天绕过累计上限。
function appliedRecordDays(record) {
  const days = Number(record?.days);
  return Number.isFinite(days) && days > 0 ? days : 1;
}

// 日初余额推算（第六轮 P1 累计判定）：累计上限 = 日初余额 + 1
// （+1 是今日完成/snapshot 未同步重置的 allowance，同日任何类型
// 记录共同消耗，只给一次）。当前新鲜余额已扣掉今日已入账部分，
// 日初 = 新鲜余额 + 同日已 applied 天数——但余额触底 0 后信息
// 丢失：余额 0 入账 1 天与余额 1 入账 1 天后新鲜余额同为 0，
// 直接相加会把前者日初高估成 1、allowance 双吃。故优先用状态
// 审计还原：同日已 applied 记录对应的审计 previousState 最大值
// 即首笔入账前余额（审计按 recordId 关联，不靠排序）；并以
// 新鲜余额+已入账为上界封顶（防期间人工调低余额后仍按旧日初
// 放行）。无审计可用时：新鲜余额 >0 时相加精确；触底 0 时无
// 证据证明日初 >= 已入账，按 allowance 已消耗保守推算
// 日初 = 已入账 - 1（fail-closed 进待审，管理员可处置放行）。
//
// 审计 previousState 口径（Astra 第二阶段 P1-3）：区分三日——
// 记录日（record.date）、快照业务日（audit.businessDate）、
// 写入日（audit.timestamp 的业务日）。previousState 是写入
// 时刻的余额快照，只有快照业务日与写入日都等于记录日时，才
// 能证明它对应原记录日的日初余额。管理员异日释放锁定记录的
// record_recomputed 审计：businessDate 是释放回算窗口日、
// timestamp 是释放时刻，previousState 是释放前（已经历跨日
// 重置累加的）余额，不得拿来还原原记录日日初——否则累计上限
// 被重置天数放宽、原日超额汇报误放。无法证明对应原业务日的
// 审计一律不用，走保守推算进待审，管理员可处置放行。
// 新鲜余额同理：消息业务日（referenceDate）晚于记录日，或
// 最近重置日（config.lastReset）晚于记录日时，新鲜余额已含
// 记录日之后的重置累加，不对应记录日，不得相加还原日初。
async function resolveDayStartBalance({
  db, userId, appliedRecords, appliedDays, freshBalance,
  eventDate = null, referenceDate = null, config = {},
}) {
  const recordDateById = new Map(appliedRecords
    .filter(record => record?.id)
    .map(record => [String(record.id), record.date || eventDate]));
  const recordIds = [...recordDateById.keys()];
  let lastReset = null;
  let configReadFailed = false;
  try {
    if (typeof db?.getConfig !== 'function') {
      configReadFailed = true;
    } else {
      const dbConfig = await db.getConfig();
      if (!dbConfig || typeof dbConfig !== 'object' || Array.isArray(dbConfig)) {
        configReadFailed = true;
      } else if (typeof dbConfig.lastReset !== 'string'
        || !dbConfig.lastReset.trim()) {
        // lastReset 缺失/null/空串（双模第三轮 B-P1-3）：无法证明
        // 新鲜余额未含记录日之后重置，不用新鲜余额，走审计还原
        // 或保守推算。配置契约未证明「空=从未重置」，不假设。
        configReadFailed = true;
      } else {
        lastReset = dbConfig.lastReset.slice(0, 10);
        const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(lastReset)
          ? new Date(`${lastReset}T00:00:00Z`) : null;
        if (!parsed || Number.isNaN(parsed.getTime())
          || parsed.toISOString().slice(0, 10) !== lastReset) {
          configReadFailed = true;
          lastReset = null;
        }
      }
    }
  } catch {
    configReadFailed = true;
    lastReset = null;
  }
  // 重置证据缺失不回退误用新鲜余额（B-P1-3）：getConfig 失败/
  // 结构无效/lastReset 缺失时无法证明新鲜余额未含记录日之后
  // 重置，不对应原日，走审计还原或保守推算。
  const freshCorrespondsToEventDate = !configReadFailed && (!eventDate
    || ((!referenceDate || referenceDate <= eventDate)
      && (!lastReset || lastReset <= eventDate)));
  // 按 recordIds 过滤审计（第七轮 P3）：只取同日已 applied
  // 记录对应的审计行，不再全历史加载后内存过滤；仓储不支持
  // 该过滤时返回超集，下面的 recordId 与三日口径过滤仍保证
  // 正确。recordIds 为空时短路不查（第八轮 P3）：仓储把空
  // 数组视为未提供过滤、会全历史加载，且无 recordId 本就无
  // 审计可关联，直接走保守推算。
  if (recordIds.length > 0
    && typeof db?.listReadingStateAuditEntries === 'function') {
    try {
      const audits = await db.listReadingStateAuditEntries({
        userId, recordIds,
      });
      const previousBalances = (Array.isArray(audits) ? audits : [])
        .filter(entry => {
          const recordDate = entry?.recordId
            ? recordDateById.get(String(entry.recordId)) : null;
          if (!recordDate) return false;
          // 快照业务日与写入日都须等于记录日（见上 P1-3 口径）。
          if (String(entry.businessDate || '').slice(0, 10) !== recordDate) return false;
          return resolveCheckinDate(entry.timestamp, config) === recordDate;
        })
        .map(entry => Number(entry?.previousState?.unreadDays))
        .filter(value => Number.isFinite(value) && value >= 0);
      if (previousBalances.length > 0) {
        const restored = Math.max(...previousBalances);
        return freshCorrespondsToEventDate
          ? Math.min(restored, freshBalance + appliedDays)
          : restored;
      }
    } catch {
      // 审计读失败走保守推算，不放行也不整条异常
    }
  }
  if (freshCorrespondsToEventDate && freshBalance > 0) {
    return freshBalance + appliedDays;
  }
  return Math.max(0, appliedDays - 1);
}

function hashPendingReviewKey(value) {
  let hash = 0x811c9dc5;
  for (const ch of String(value || '')) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

// 构建待审条目（进 noKeywordInbox 同一队列，type=pending_review）。
// date 用消息业务日（不是汇报里写的过去日期），message-events 按日查询才找得到。
function buildPendingReviewCandidate(messageObj = {}, {
  line = null, reason, type = 'pending_review', user = null,
  parsedUserName = null, details = {}, config = {},
} = {}) {
  const rawText = String(line || messageObj.message || '').trim();
  const timestamp = normalizeTimestamp(messageObj.timestamp) ?? Date.now();
  const userId = user?.id ? String(user.id) : null;
  return {
    id: `pending-review-${messageObj.chatId || 'unknown'}-${messageObj.id || 'na'}-${hashPendingReviewKey(`${userId || parsedUserName || ''}|${canonicalDuplicateContentKey(rawText)}`)}`,
    type,
    reason,
    groupId: messageObj.chatId || null,
    date: resolveCheckinDate(timestamp, config),
    senderId: normalizeJid(messageObj.from?.id) || messageObj.from?.id || null,
    senderName: messageObj.from?.name || null,
    userId,
    userName: user?.name || parsedUserName || null,
    messageId: messageObj.id || null,
    summary: `待审汇报（${reason}）：${rawText}`,
    rawText,
    normalizedText: normalizeCheckinTypos(rawText, config),
    timestamp,
    details,
  };
}

// 陈述+尾随问句按分句解析（第八轮 F3、第九轮改按解析器判定）：
// strongQuestionForm 测整行结尾，「读经完成了，你们呢？」
// 「补了2天，对吗？」整行抑制会把前一分句的真实汇报静默丢弃。
// 第八轮用平行正则 CLAUSE_REPORT_HIT_PATTERN 判定分句命中、
// statement 时保留整行 parse 结果——平行词表与解析器漂移
// （裸「补3天」「还是3天」「张三呢」正则不命中），且整行
// 结果的 days/userName 可能来自尾巴。第九轮改：递归守卫下
// 重解析 head 分句，statement 直接用 head 结果入账（入账值
// 只来自 head）；尾巴去问句尾词后重解析，解析出 days>0
// （含解析器默认 1 天的完成形）/userName/rejectedProxyName/
// allCatchUp，或天数兜底提取出天数，即视为尾巴带汇报命中，
// 与陈述并存归属含糊 → mixed 进 question_form 待审（锁定
// 记录天数/归属仍取 head，管理员看原文处置）。尾巴解析不
// 出汇报（你们呢/对吗/张三呢/补3天吗一类裸问句）
// 不否定 head 陈述，按 head 入账——两例钉死：「读经完成了、
// 补3天吗？」入账 1、「我读经完成了、张三呢？」入账自报 1，
// 尾巴的裸天数/裸人名不进入账值。例外（Astra 第二阶段
// P1-1）：尾巴是备选天数疑问（还是/或者/或是+N天）且与 head
// 天数不同时，实际完成量未定，不得按 head 入账，进
// ambiguous_fallback_days 待审；备选与 head 同天数或普通社交
// 尾问仍按 head 入账。head 本身含问句分句（？/吗）同样 mixed。无陈述
// 分句（纯问句「读经完成？」「张三读经完成了吗？」）维持
// 整行抑制；head 是统计/讨论纯非汇报不复活。
// head 无关键字但疑似汇报（「补2天对吗？」「今天已读、你们
// 呢？」的 head「补2天」「今天已读」解析器不认完成形）：
// 不静默丢，合成 question_form 待审（锁定天数取下限 1，
// 不把裸天数写进锁定记录供误批），管理员处置。
// 逗号路径不一致（以生产路径为准）：detectAndSave 先经
// splitCheckinLines 按逗号/分号/句号切行，逗号版「读经完成
// 了，张三读经完成了吗？」生产结果是 head 入账 1 + 尾随问句
// 抑制、无待审；parseMessage 整行口径则判 mixed 待审。生产
// 以切行为准，parse 的 mixed 只在 、分隔/无分隔时于生产
// 生效；直调 parseMessage 的调用方须知此差异（测试钉死）。
// 备选天数分句例外：splitCheckinLines 不切开备选分句（见
// isAlternativeDaysClause），逗号版备选疑问同样进待审。
const TRAILING_QUESTION_MAX_DEPTH = 3;

function splitTrailingQuestion(text) {
  const clauses = String(text || '')
    .split(/[，,、；;。!！]+/u)
    .map(clause => clause.trim())
    .filter(Boolean);
  if (clauses.length >= 2) {
    const tail = clauses[clauses.length - 1];
    if (!/[？?]\s*$/u.test(tail) && !/[吗呢]\s*[？?]?\s*$/u.test(tail)
      && extractAlternativeDayCounts(tail).length === 0) return null;
    // 纯确认分句（对吗/是吗）不算旁置问句分句
    const headClauses = clauses.slice(0, -1)
      .filter(clause => !/^(?:对吗|是吗)[？?]?$/u.test(clause));
    if (!headClauses.length) return null;
    return { headClauses, headText: headClauses.join('、'), tailText: tail };
  }
  // 无分隔尾随问句短语（读经完成了你们呢？/补了2天对吗？）：
  // 只认独立的询问短语，裸「吗」紧贴完成形（张三读经完成了
  // 吗？）是纯问句不剥。
  const tailMatch = String(text || '').match(
    /^(.*?)(?:你们|大家|各位|他们|她们|你|他|她)呢\s*[？?]*\s*$|^(.*?)(?:对吗|是吗)\s*[？?]*\s*$/u,
  );
  if (tailMatch) {
    const headText = String(tailMatch[1] ?? tailMatch[2] ?? '').trim();
    if (!headText) return null;
    return { headClauses: [headText], headText, tailText: text.slice(headText.length) };
  }
  // 无分隔备选天数疑问（补了2天还是3天？）：head 须自带天数
  // 陈述，备选尾巴单独切出交备选判定，不整行抑制静默丢。
  const alternativeMatch = String(text || '').match(
    /^(.+?)((?:还是|或者|或是)\s*(?:补了|补读了|补读|补完|完成了|完成|读了|已读|补)?\s*(?:\d+|[一二两三四五六七八九十]+)\s*[天日]\s*[？?吗呢]*\s*)$/u,
  );
  if (!alternativeMatch) return null;
  const headText = alternativeMatch[1].trim().replace(/[，,、；;]+$/u, '').trim();
  if (!headText) return null;
  return { headClauses: [headText], headText, tailText: alternativeMatch[2].trim() };
}

// 尾巴分析（第九轮汇报命中 + 第十轮 P2-2 整行门禁）：只问
// 解析器与天数兜底，不再维护平行词表。尾巴先去问句尾词再
// 解析（补了3天吗→补了3天解析出 3 天即命中；补3天/张三解析
// 不出，不命中）。备选天数（还是/或者/或是+N天）单独提取到
// alternativeDays，由 resolveTrailingQuestion 与 head 天数
// 比较后判定，不并入 hasReportHit（同天数备选不进待审）。门禁标记只在尾巴时（统计/讨论等
// 非汇报标记、无效日期、否定、被拒前缀）head 重解析不得把
// 整行门禁丢弃后按 head 直接入账：「读经完成了、昨天没读
// 吗？」整行解析本身不置否定原因（完成形锚定 head）、
// 「读经完成了、未读统计吗？」整行亦不置抑制，故除整行
// 结果门禁合并（见 parseMessageInternal）外，尾巴自身的
// 门禁在此检出并随 mixed 合并进 head 进待审，不静默丢、
// 不入账。裸问句尾巴（你们呢/补3天吗/张三呢）无
// 门禁无命中，statement 入账不变。
function trailingTailAnalysis(tailText, config, options, depth) {
  const analysis = {
    hasReportHit: false, gateReasons: [], dateInvalid: false, suppressedNonReport: false,
    alternativeDays: extractAlternativeDayCounts(tailText),
  };
  const stripped = String(tailText || '').trim().replace(/[？?吗呢]+\s*$/u, '').trim();
  if (!stripped) return analysis;
  const addGateReason = (reason) => {
    if (reason && !analysis.gateReasons.includes(reason)) analysis.gateReasons.push(reason);
  };
  if (NON_REPORT_MARKERS.test(stripped)) analysis.suppressedNonReport = true;
  // 否定完成/未读：未读统计/未读名单是统计标记不是个人否定，
  // 已按 suppressedNonReport 门禁处理，不再叠 negated 原因。
  if (!analysis.suppressedNonReport
    && /(?:还没|尚未|没有|还未|未|没)(?:读|完成|补读|读经)/u.test(stripped)) {
    addGateReason('negated_completion');
  }
  // 尾巴无效日期单独检出（Astra P2-3）：尾巴无关键字时
  // parseMessageInternal 直接返回 null、dateInvalid 无从检出
  // （补2天、13月40日吗？），用同一日期解析器探针判定，
  // 原因随 pending/mixed 合并，不丢失。
  const dateProbe = createParseResult();
  applyDateMatch(dateProbe, stripped, config, options);
  if (dateProbe.dateInvalid) {
    analysis.dateInvalid = true;
    addGateReason('invalid_date');
  }
  const tailParsed = parseMessageInternal(stripped, config, options, depth + 1);
  if (tailParsed) {
    if (tailParsed.suppressedNonReport) analysis.suppressedNonReport = true;
    if (tailParsed.dateInvalid) {
      analysis.dateInvalid = true;
      addGateReason('invalid_date');
    }
    for (const reason of tailParsed.reviewReasons || []) {
      if (reason !== 'user_unbound') addGateReason(reason);
    }
    if (Number(tailParsed.days) > 0 || tailParsed.userName
      || tailParsed.rejectedProxyName || tailParsed.allCatchUp) {
      analysis.hasReportHit = true;
    }
  }
  if (!analysis.hasReportHit) {
    const fallback = extractFallbackDayCount(stripped, tailParsed || {}, {
      config,
      timestamp: options?.timestamp,
      knownUserNames: options?.knownUserNames,
    });
    analysis.hasReportHit = Boolean(
      fallback?.allCatchUp || Number(fallback?.days) > 0 || fallback?.ambiguous,
    );
  }
  analysis.hasGate = analysis.suppressedNonReport
    || analysis.dateInvalid || analysis.gateReasons.length > 0;
  return analysis;
}

// 陈述+尾随问句解析：返回 { kind, headResult, gateReasons,
// dateInvalid }，kind 为 'statement'（用 head 结果）/'mixed'
// （head 结果+question_form 待审）/'pending'（head 疑似汇报
// 合成待审）；无陈述分句或 head 纯非汇报返回 null（维持
// 整行抑制/原结果）。gateReasons/dateInvalid 是尾巴门禁
// （第十轮 P2-2），调用方合并进 head，不丢整行门禁。
function resolveTrailingQuestion(text, config, options, depth) {
  const split = splitTrailingQuestion(text);
  if (!split) return null;
  if (depth >= TRAILING_QUESTION_MAX_DEPTH) {
    // 递归超限（第十轮 P2-1）：仅含关键字才 fail-closed 进
    // 待审不入账（调用方以整行结果锁定）；无关键字普通闲聊
    // （你好吗、吃了吗、睡了吗、走了吗、好吗？）返回 null，
    // 不绕过 looksLikeCheckinReport 造 question_form 待审。
    // 全部分句都是纯问句时同样返回 null（Astra P2-1）：连续
    // 询问多人是否完成（张三读经完成了吗、李四读经完成了吗…）
    // 没有陈述性汇报证据，不得因含关键字合成 mixed 灌入待审；
    // 备选天数分句不是纯问句（带天数备选），不适用此抑制。
    const clauses = String(text || '')
      .split(/[，,、；;。!！]+/u).map(clause => clause.trim()).filter(Boolean);
    const allPureQuestions = clauses.length > 0 && clauses.every(clause =>
      /[吗呢？?]\s*$/u.test(clause) && extractAlternativeDayCounts(clause).length === 0);
    if (allPureQuestions || !hasKeyword(text, config)) return null;
    return { kind: 'mixed', headResult: null, gateReasons: [], dateInvalid: false };
  }
  const tail = trailingTailAnalysis(split.tailText, config, options, depth);
  const headResult = parseMessageInternal(split.headText, config, options, depth + 1);
  if (!headResult) {
    if (!looksLikeCheckinReport(normalizeCheckinTypos(split.headText, config))) {
      return null;
    }
    const pendingResult = createParseResult();
    markNeedsAdminReview(pendingResult, 'question_form');
    // head 天数未知时备选天数无从比对，原因集保留 ambiguous
    // 供管理员处置（Astra 第二阶段 P1-1）。
    const gateReasons = tail.alternativeDays.length > 0
      ? [...tail.gateReasons, 'ambiguous_fallback_days'] : tail.gateReasons;
    return {
      kind: 'pending', headResult: pendingResult,
      gateReasons, dateInvalid: tail.dateInvalid,
    };
  }
  if (headResult.suppressedNonReport) return null;
  const headHasQuestionClause = split.headClauses.some(clause => /[？?吗]/u.test(clause));
  // 备选天数与 head 天数不同（或 head 无天数）：完成量未定，
  // 进 ambiguous_fallback_days 待审不入账（Astra P1-1）；
  // 备选与 head 同天数时入账值不变，仍按 statement。
  const headDays = Number(headResult.days);
  const alternativeAmbiguous = tail.alternativeDays
    .some(days => !(headDays > 0) || days !== headDays);
  if (alternativeAmbiguous) {
    return {
      kind: 'mixed', headResult,
      gateReasons: [...tail.gateReasons, 'ambiguous_fallback_days'],
      dateInvalid: tail.dateInvalid,
    };
  }
  if (headHasQuestionClause || tail.hasReportHit || tail.hasGate) {
    return {
      kind: 'mixed', headResult,
      gateReasons: tail.gateReasons, dateInvalid: tail.dateInvalid,
    };
  }
  return { kind: 'statement', headResult, gateReasons: [], dateInvalid: false };
}

// 把尾随问句/整行门禁原因合并进 head 结果进待审（第十轮
// P2-2）：锁定天数/归属仍取 head，原因集保留具体门禁
// （negated_completion/invalid_date 等）供管理员处置；
// dateInvalid 同步传播，extract 仍走无效日期兜底口径。
function mergeTrailingGate(base, gateReasons = [], dateInvalid = false) {
  markNeedsAdminReview(base, 'question_form');
  for (const reason of gateReasons) markNeedsAdminReview(base, reason);
  if (dateInvalid) base.dateInvalid = true;
  return base;
}

/**
 * 解析消息，提取用户名、天数、日期
 * @param {string} message - 消息内容
 * @param {Object} config - 配置对象
 * @returns {Object|null} 解析结果
 */
function parseMessage(message, config = {}, options = {}) {
  return parseMessageInternal(message, config, options, 0);
}

function parseMessageInternal(message, config = {}, options = {}, depth = 0) {
  if (!message || typeof message !== 'string') return null;

  const text = normalizeCheckinTypos(message.trim(), config);
  if (!hasKeyword(text, config)) {
    // 无关键字但陈述+尾随问句形态（补2天对吗？/今天已读、你们
    // 呢？）：head 疑似汇报不静默丢，进 question_form 待审；
    // head 能解析出汇报时按分句结果走（statement/mixed）。
    // 廉价预过滤（第十轮 P3）：行尾非 ？/吗/呢 或切不出尾随
    // 问句分句时直接返回，不进递归解析；与 splitTrailingQuestion
    // 的尾巴形态等价，不改变判定结果。
    if (!splitTrailingQuestion(text)
      || (!/[？?吗呢]\s*$/u.test(text)
        && extractAlternativeDayCounts(text).length === 0)) return null;
    const trailing = resolveTrailingQuestion(text, config, options, depth);
    if (!trailing) return null;
    if (trailing.kind === 'mixed' || trailing.kind === 'pending') {
      const base = trailing.headResult || createParseResult();
      return mergeTrailingGate(base, trailing.gateReasons, trailing.dateInvalid);
    }
    return trailing.headResult;
  }

  const result = createParseResult();
  applyRemainingUnreadHint(result, text);
  const dateMatch = applyDateMatch(result, text, config, options);

  // 提取”完成动作”前的内容
  const match = text.match(/^(.+?)(读经(?:已|以)?完成|补读(?:已|以)?完成)/);
  if (!match) {
    parseColloquialCompletion(text, result, dateMatch);
  } else {
    applyCompletionPrefix({ result, match, dateMatch });
  }

  // 问句形态是询问不是汇报（第六轮 P3 起、第七轮 F3/P3 扩围）：
  // isReportLikeMessage 本就判 false，但逐行事件会绕过该过滤入账
  // 或以 user_unbound 进待审挡 gate，故在此整行抑制（零事件、
  // 不入账、不进待审）。扩围前只有被拒疑问/集体前缀（谁/大家）
  // 被抑制，已接受人名/自报的问句（张三读经完成了吗？/读经
  // 完成？/补了1天?）仍入账——问句与汇报的区分只看句式不看
  // 人名是否已接受，统一抑制。强问句形态 = ？/? 结尾或
  // 吗[？?] 结尾；呢结尾可能是陈述语气（读经完成了呢），
  // 不在扩围内（被拒前缀的旧规则仍含呢，见下）。无问号的
  // 「谁读经完成了」保留 user_unbound 待审（可能是真实汇报
  // 变体）；带 invalid_date/negated 等其他审核原因的行不抑制、
  // 不静默丢（N2 部分入账+问号仍入待审不变）。
  // 陈述+尾随问句按分句解析（见 resolveTrailingQuestion）：
  // statement 用 head 重解析结果入账（被拒前缀的 user_unbound
  // 待审亦保留），mixed 以 head 结果锁定进 question_form 待审，
  // 无陈述分句维持整行抑制（带其他审核原因时不抑制、保留
  // 原结果进待审）。
  const strongQuestionForm = /[？?]\s*$/u.test(text) || /吗\s*[？?]?\s*$/u.test(text);
  const questionForm = strongQuestionForm || /呢\s*[？?]?\s*$/u.test(text);
  // 无问号备选天数（补了2天，还是3天/补了2天还是补了3天）：
  // 备选尾巴存在即进分句解析判 ambiguous，不按 head 入账。
  const alternativeTail = extractAlternativeDayCounts(text).length > 0
    && Boolean(splitTrailingQuestion(text));
  if (strongQuestionForm || alternativeTail
    || (questionForm && result.rejectedProxyName)) {
    const trailing = resolveTrailingQuestion(text, config, options, depth);
    // 整行门禁合并（第十轮 P2-2）：整行 suppressedNonReport/
    // dateInvalid/非 user_unbound 原因（invalid_date、negated
    // 等）不得被 head 重解析丢弃后按 head 入账。statement/
    // pending 遇整行门禁改走待审：门禁原因合并进 head 锁定
    // （不整行抑制静默丢 head 陈述，管理员看原文处置）；
    // mixed 同样合并整行+尾巴原因。整行仅 user_unbound（被拒
    // 前缀在 head）时 head 已保留该待审，statement 不变。
    const wholeGateReasons = (result.reviewReasons || [])
      .filter(reason => reason !== 'user_unbound');
    const wholeGate = Boolean(result.suppressedNonReport)
      || Boolean(result.dateInvalid) || wholeGateReasons.length > 0;
    if (trailing?.kind === 'statement' || trailing?.kind === 'pending') {
      // pending 始终合并尾巴门禁（Astra P2-3）：head 无关键字
      // 疑似汇报时尾巴的具体原因（invalid_date/negated 等）
      // 不得因整行无门禁被丢弃；只有 statement 且整行、尾巴
      // 均无门禁时才直接返回 head 结果入账。
      const tailGate = trailing.kind === 'pending'
        || (trailing.gateReasons || []).length > 0 || trailing.dateInvalid;
      if (!wholeGate && !tailGate) return trailing.headResult;
      return mergeTrailingGate(
        trailing.headResult,
        [...wholeGateReasons, ...(trailing.gateReasons || [])],
        Boolean(result.dateInvalid || trailing.dateInvalid),
      );
    }
    if (trailing?.kind === 'mixed') {
      const base = trailing.headResult || result;
      return mergeTrailingGate(
        base,
        [...wholeGateReasons, ...(trailing.gateReasons || [])],
        Boolean(result.dateInvalid || trailing.dateInvalid),
      );
    }
    if ((strongQuestionForm || (questionForm && result.rejectedProxyName))
      && !result.suppressedNonReport
      && !result.dateInvalid
      && (result.reviewReasons || []).every(reason => reason === 'user_unbound')) {
      result.suppressedNonReport = true;
      result.rejectedProxyName = null;
      result.needsAdminReview = false;
      result.reviewReasons = [];
    }
  }
  return result;
}

/**
 * 解析用户（自己/代打卡）
 * @param {string} senderJid - 发送者JID
 * @param {string} extractedName - 提取的用户名
 * @param {Map} userMap - 用户映射（JID -> user）
 * @param {Object} db - 数据库对象 (可选，用于模糊匹配)
 * @returns {Object} { user, mode }
 */
async function resolveUser(senderJid, extractedName, userMap, db = null) {
  const normalizedSender = normalizeJid(senderJid);
  let found = [];
  let mode = 'self';
  // 姓名匹配歧义标记：为真时跳过发送者回退，让事件以 user:null 进入待审核路径
  let ambiguous = false;

  if (extractedName) {
    // 代打卡模式：按姓名查找
    mode = 'proxy';

    // 首先尝试精确匹配
    for (const users of userMap.values()) {
      const userList = Array.isArray(users) ? users : [users];
      for (const user of userList) {
        const candidates = [user.name, user.username, user.nickname].filter(Boolean);
        if (candidates.some(n => String(n).trim() === String(extractedName).trim())) {
          found.push(user);
          break;
        }
      }
      if (found.length > 0) break;
    }

    // 如果精确匹配失败，且提供了数据库实例，则尝试模糊匹配（连续两个字）
    // 收集全部候选后统一裁决，禁止“找到即绑定”，避免把代报文本错绑到他人
    if (found.length === 0 && db && extractedName.length >= 2) {
      try {
        const allUsers = await db.getUsers();
        const forwardMatches = []; // 正向包含：extractedName 是 user.name 的连续子串
        const reverseMatches = []; // 反向包含：user.name 是 extractedName 的连续子串
        for (const user of allUsers) {
          if (!user.name || user.name.length < 2) continue;
          if (String(user.name).trim() === String(extractedName).trim()) {
            // DB 中的精确命中优先级最高
            forwardMatches.unshift(user);
            continue;
          }
          if (user.name.includes(extractedName)) {
            forwardMatches.push(user);
          } else if (extractedName.includes(user.name)) {
            reverseMatches.push(user);
          }
        }

        const exactMatches = forwardMatches.filter(user => String(user.name).trim() === String(extractedName).trim());
        if (exactMatches.length === 1) {
          found.push(exactMatches[0]);
          console.log(`[模糊匹配] 精确命中用户: ${exactMatches[0].name} <- ${extractedName}`);
        } else if (exactMatches.length === 0 && forwardMatches.length === 1 && reverseMatches.length === 0) {
          // 唯一且正向匹配：保持原有自动绑定行为
          found.push(forwardMatches[0]);
          console.log(`[模糊匹配] 找到用户: ${forwardMatches[0].name} <- ${extractedName} (连续子串)`);
        } else if (forwardMatches.length + reverseMatches.length > 0) {
          // 多候选，或仅反向包含（如“文文爸妈”包含用户“文文”）：
          // 不自动绑定，标记歧义转人工，走既有 user:null 待审核路径
          ambiguous = true;
          const names = [...forwardMatches, ...reverseMatches].map(u => u.name).join(', ');
          console.warn(`[模糊匹配] 姓名匹配存在歧义，转人工审核: ${extractedName} -> 候选 [${names}]`);
        } else {
          console.warn(`[模糊匹配] 未找到用户: ${extractedName}`);
        }
      } catch (error) {
        console.warn('模糊匹配用户失败:', error.message);
      }
    }

    if (found.length === 0 && !ambiguous) {
      const senderBoundUsers = userMap.get(normalizedSender) || userMap.get(senderJid) || null;
      if (senderBoundUsers) {
        found = Array.isArray(senderBoundUsers) ? senderBoundUsers : [senderBoundUsers];
        mode = 'self';
        console.log(`[resolveUser] 姓名未命中，回退到发送者已绑定用户: ${found.map(u => u.name).join(', ')} (${normalizedSender})`);
      } else if (db && normalizedSender) {
        try {
          const dbUser = await db.getUserByWhatsappContactId(normalizedSender) || null;
          if (dbUser) {
            found = [dbUser];
            mode = 'self';
            console.log(`[resolveUser] 姓名未命中，DB 回退命中发送者绑定用户: ${dbUser.name} (${normalizedSender})`);
          }
        } catch (err) {
          console.warn('[resolveUser] proxy 分支 DB fallback 查询失败:', err.message);
        }
      }
    }
  } else {
    // 自己打卡模式：按JID查找
    const mappedUsers = userMap.get(normalizedSender) || userMap.get(senderJid) || null;
    if (mappedUsers) {
      found = Array.isArray(mappedUsers) ? mappedUsers : [mappedUsers];
    }

    // userMap 未命中时回落到 DB 查询（处理前端手动新建、尚未同步到 map 的用户）
    if (found.length === 0 && db && normalizedSender) {
      try {
        const dbUser = await db.getUserByWhatsappContactId(normalizedSender) || null;
        if (dbUser) {
          found = [dbUser];
          console.log(`[resolveUser] userMap miss → DB fallback 命中: ${dbUser.name} (${normalizedSender})`);
        }
      } catch (err) {
        console.warn('[resolveUser] DB fallback 查询失败:', err.message);
      }
    }
  }

  return { users: found, mode, ambiguous };
}

/**
 * 判断单行文本是否"看起来像读经报告"，用于预筛选 no-keyword 候选
 * 规则：字数 3-30、至少含 2 个中文字符、包含读经相关词根、非问句
 */
function looksLikeCheckinReport(text) {
  if (!text || typeof text !== 'string') return false;

  const trimmed = text.trim();

  // 字数限制：太短或太长都不像打卡报告
  if (trimmed.length < 3 || trimmed.length > 30) return false;

  // 至少包含 2 个中文字符（排除纯数字、纯符号、纯表情）
  const chineseChars = trimmed.match(/[\u4e00-\u9fff]/g);
  if (!chineseChars || chineseChars.length < 2) return false;

  // 排除问句
  if (/[？?]\s*$/.test(trimmed)) return false;
  if (/[吗呢嘛么]\s*[？?]?\s*$/.test(trimmed)) return false;

  // 包含读经相关词根（至少命中一个）
  const checkinRoots = [
    '读', '经', '完', '卡', '补',
    '打', '成', '已', '了',
  ];
  const hasRoot = checkinRoots.some(root => trimmed.includes(root));
  if (!hasRoot) return false;

  // 排除明显的噪声模式
  const noisePatterns = [
    /^(早|晚|大家|兄弟|姐妹|弟兄|感谢|谢谢|阿[门們]|哈利路亚|赞美|祷告|祈祷)/,
    /http|www\.|\.com|\.cn/i,
    /未读/,                      // 统计提醒消息（如"@xxx 四日未读"）
    /读经计划/,                  // 每日读经计划推送
    /聚会|团契|敬拜|崇拜|主日/,  // 活动通知
    /^@\d+/,                     // @纯数字 开头的统计 mention
  ];
  if (noisePatterns.some(pattern => pattern.test(trimmed))) return false;

  return true;
}

/**
 * 收集未命中关键词但疑似读经报告的消息，进入待处理队列供管理员审核
 */
function collectNoKeywordCandidates(messageObj = {}) {
  const lines = String(messageObj.message || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, 20);

  if (!lines.length) {
    return [];
  }

  const senderJid = normalizeJid(messageObj.from?.id) || messageObj.from?.id || null;
  const senderName = messageObj.from?.name || null;
  const timestamp = normalizeTimestamp(messageObj.timestamp) ?? Date.now();
  const businessDate = resolveCheckinDate(timestamp, {});

  return lines
    .filter(line => looksLikeCheckinReport(normalizeCheckinTypos(line)))
    .map((line, index) => ({
      id: `nokeyword-${messageObj.chatId || 'unknown'}-${messageObj.id || 'na'}-${index}`,
      type: 'no_keyword',
      reason: 'no_keyword',
      groupId: messageObj.chatId || null,
      date: businessDate,
      senderId: senderJid,
      senderName,
      messageId: messageObj.id || null,
      summary: `未命中关键词：${line}`,
      rawText: line,
      normalizedText: normalizeCheckinTypos(line),
      timestamp,
      quality: evaluateCheckinQuality({ type: 'no_keyword' }),
      ruleSuggestion: buildRuleSuggestion({
        rawText: line,
        normalizedText: normalizeCheckinTypos(line),
      }),
    }));
}

function validateMessageForProcessing(messageObj, config = {}, options = {}) {
  if (!messageObj || !messageObj.message || !messageObj.from?.id) {
    return { valid: false, reason: 'invalid_message' };
  }

  if (config?.adminJid) {
    const senderJid = normalizeJid(messageObj.from.id);
    const adminJid = normalizeJid(config.adminJid);
    if (senderJid === adminJid) {
      return { valid: false, reason: 'admin_ignored' };
    }
  }

  if (config?.monitoredGroups && Array.isArray(config.monitoredGroups) && config.monitoredGroups.length > 0) {
    if (!config.monitoredGroups.includes(messageObj.chatId)) {
      return { valid: false, reason: 'group_not_monitored' };
    }
  }

  if (!options?.skipKeywordCheck && !hasKeyword(messageObj.message, config)) {
    return {
      valid: false,
      reason: 'no_keyword',
      noKeywordCandidates: collectNoKeywordCandidates(messageObj)
    };
  }

  return { valid: true };
}

/**
 * 提取消息中的逐行逐日期打卡事件
 */
async function extractCheckinEvents(messageObj, config = {}, db, userMap, options = {}) {
  const lines = splitCheckinLines(messageObj.message);
  const events = [];
  // 未能生成事件的汇报行（无关键字疑似/无效日期兜底失败/天数含糊或超限）
  // 以待审候选形式随事件数组返回，detectAndSave 负责入队，绝不静默丢弃。
  const pendingCandidates = [];
  // 多行累计消耗（R2）：余额快照是消息前状态，逐行各查会让多行合计超上限。
  // 每条接受行都记消耗（正常路径也记，不只兜底行）；本消息内同用户后续行
  // 与已接受天数合计超过余额时，超限行进待审不入账（定案 A：
  // 明确天数 n>余额整条待审不截断，累计天花板保留）。
  // 零余额幂等忽略计数（双模定案 A）：全部补完/明确今日在余额
  // ≤0 时入账 0 忽略、不进待审；detectAndSave 据此不把零事件
  // 误判 parsed_no_event 待审。
  let idempotentIgnoredCount = 0;
  // 零余额忽略决定（B-P1-2）：逐行记录成员+当时余额+业务日，
  // detectAndSave 返回、orchestrator 落审计，gate 消费决定。
  const idempotentIgnoredDecisions = [];
  // 忽略行审计行（第六轮 B-P1-2）：与决定同 rowKey 落审计
  // results，gate 按 userId+rowKey 与决定逐行精确对应。
  const idempotentIgnoredRows = [];
  // 决定逐行标识（第五轮 B-P1-2）：行内容摘要+同成员同行
  // 出现序号，gate 按 rowKey 逐行对应、重复决定不冒充多行。
  const ignoredRowOccurrences = new Map();
  const ignoredRowKey = (userId, lineText) => {
    const hash = createHash('sha256').update(String(lineText || ''))
      .digest('hex').slice(0, 16);
    const base = `${userId}|${hash}`;
    const occurrence = (ignoredRowOccurrences.get(base) || 0) + 1;
    ignoredRowOccurrences.set(base, occurrence);
    return `${hash}#${occurrence}`;
  };
  const acceptedDaysByUser = new Map();
  const balanceByUser = new Map();
  // 已知用户名/别名（P2-a）：拉丁名与书名缩写同形（Dan/Peter）时按人名
  // 解析，不按章节吞日期/天数。低成本来源：userMap 全部用户。
  const knownUserNames = [
    ...(Array.isArray(options?.knownUserNames) ? options.knownUserNames : []),
    ...[...(userMap?.values?.() || [])].flatMap(users =>
      (Array.isArray(users) ? users : [users])
        .flatMap(user => [user?.name, user?.username, user?.nickname])),
  ].filter(Boolean);
  // 余额来源核实（第七轮 F1/F2）：userMap 是调用方在消息处理前
  // 构建的快照，实时路径逐消息重建尚新鲜，但批量重扫/诊断路径
  // 同一 userMap 跨多条消息复用，快照余额不扣此前消息已入账
  // 部分——extract 的消息内累计上限（acceptedDaysByUser）与
  // allCatchUp 天数若用快照，可放行超日初+1 或重复清零。故
  // 余额与 allCatchUp 推导一律先取新鲜用户（getUserById），
  // 取不到/读失败才回退快照（detectAndSave 的跨消息累计检查
  // 仍兜底封顶，见 F1 同消息累计）。
  const freshUserByUser = new Map();
  const resolveFreshUser = async (user) => {
    const key = String(user.id);
    if (!freshUserByUser.has(key)) {
      let fresh = null;
      if (typeof db?.getUserById === 'function') {
        try {
          fresh = await db.getUserById(user.id);
        } catch {
          fresh = null;
        }
      }
      freshUserByUser.set(key, fresh && String(fresh.id) === key ? fresh : user);
    }
    return freshUserByUser.get(key);
  };
  const resolveBalanceCached = async (user) => {
    const key = String(user.id);
    if (!balanceByUser.has(key)) {
      const freshUser = await resolveFreshUser(user);
      balanceByUser.set(key, await resolveUnreadBalance({
        user: freshUser, db, config, messageObj,
      }));
    }
    return balanceByUser.get(key);
  };
  for (const line of lines) {
    const parsed = parseMessage(line, config, {
      ...options, timestamp: messageObj.timestamp, knownUserNames,
    });
    if (!parsed) {
      // 无关键字行：疑似汇报进待审，纯闲聊不入队
      if (looksLikeCheckinReport(normalizeCheckinTypos(line, config))) {
        pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
          line, reason: 'no_keyword', type: 'no_keyword', config,
        }));
      }
      continue;
    }
    // 统计/讨论类非汇报行（P1-c）：零事件零候选，整条零事件时由
    // detectAndSave 的 parsed_no_event + isReportLikeMessage 过滤，
    // 不入账、不进待审、不挡 gate。
    if (parsed.suppressedNonReport) continue;

    const resolvedBaseDate = parsed.date || resolveCheckinDate(messageObj.timestamp || Date.now(), config);
    // 显式日期已定日，相对词（昨天/今天）不再叠加偏移，避免双重错位
    const baseDate = !parsed.date && Number.isInteger(parsed.relativeDateOffset) && resolvedBaseDate
      ? shiftOperationalDate(resolvedBaseDate, parsed.relativeDateOffset)
      : resolvedBaseDate;
    const days = Math.max(1, parsed.days || 1);

    // 天数兜底触发条件：日期无效/未来（needsAdminReview+dateInvalid），或
    // 无日期且正常解析只拿到默认 1 天（显式天数/范围没被正常路径捕获）。
    // 已正常解析出日期或显式天数的路径不走兜底；多行累计上限见下（R2）。
    const fallbackRequired = Boolean(parsed.dateInvalid);
    const fallbackOptional = !parsed.date && !parsed.needsAdminReview
      && !parsed.allCatchUp && days === 1;
    const fallback = (fallbackRequired || fallbackOptional)
      ? extractFallbackDayCount(line, parsed, {
        knownUserNames, config, timestamp: messageObj.timestamp,
      })
      : null;

    const nameCandidates = parsed.userName ? splitProxyNames(parsed.userName) : [];
    const targetNames = parsed.rejectedProxyName
      ? [parsed.rejectedProxyName]
      : (nameCandidates.length > 0 ? nameCandidates : [parsed.userName || null]);

    for (const targetName of targetNames) {
      // 被拒前缀不做姓名解析、不回退发送者：user:null 锁定事件进
      // user_unbound 待审，管理员确认归属后处置（第五轮 P2）。
      const { users, mode, ambiguous } = parsed.rejectedProxyName
        ? { users: [], mode: 'proxy', ambiguous: false }
        : await resolveUser(messageObj.from.id, targetName, userMap, db);

      const resolvedUsers = users.length > 0 ? users : [null];

      // 为每个用户生成独立的打卡事件；未绑定发送者保留 user:null 事件进入待审核
      for (const user of resolvedUsers) {
        // 全量补读：用用户当前的未读天数作为打卡天数
        let eventDays = days;
        let eventDate = baseDate;
        let eventDateSource = resolveParsedDateSource(parsed);
        // 审核原因集（R1/R7）：fallback 只移除 invalid_date，其他原因
        // （否定完成/歧义/未绑定/人工审核）保留，primary reason 另行选定，
        // 全部原因随事件与待审 details 保留，不互相覆盖。
        const reviewReasons = new Set(parsed.reviewReasons || []);
        if (parsed.needsAdminReview && reviewReasons.size === 0) {
          reviewReasons.add('manual_review');
        }
        if (ambiguous) reviewReasons.add('ambiguous_user');
        let needsAdminReview = reviewReasons.size > 0;
        let fallbackApplied = false;

        if (parsed.allCatchUp && user) {
          // 全部补完入账 = max(0, 当前余额)（双模定案 A，推翻
          // 第九/十轮无历史待审与下限 1 天）：04:05 重置 +1 后
          // 余额含今日，归零即今日已完成；余额 ≤0 时入账 0
          // 幂等忽略、不进待审，不论有无历史。实际天数在下方
          // 正常/兜底共用判定里按有效余额落定；此处先占位，
          // 带其他审核原因时锁定记录天数取下限 1 不写 0。
          eventDays = 1;
        }

        if (fallbackRequired || (fallbackOptional && fallback)) {
          // 兜底判定：天数明确、>=1、不超过未读余额才入账并标记 fallback；
          // 超限/含糊/无天数可兜底 -> 不生成事件，进待审（不入账、不静默丢）。
          const reject = (reason, details = {}) => {
            pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
              line, reason, user, parsedUserName: targetName, config,
              details: {
                ...details,
                dateInvalid: Boolean(parsed.dateInvalid),
                reviewReasons: [...new Set([...reviewReasons, reason])],
              },
            }));
          };
          if (!user) {
            // 未绑定者兜底拒绝不得跳过 pending activation：生成锁定事件走
            // 正常未绑定路径（maybeQueueSelfCheckinActivation 建联系人 +
            // 锁定记录 + 待审），而不是只进待审队列就丢掉激活流程。
            // 锁定记录天数可信化（R7）：只用明确兜底天数；含糊/无天数/
            // 全部补完（无余额可依）一律记 1 天，不把无效日期跨度或
            // 解析残留天数写进锁定记录供管理员误批。
            const trustedFallbackDays = (!fallback?.ambiguous && fallback?.days)
              ? fallback.days : null;
            eventDays = trustedFallbackDays ?? 1;
            eventDate = baseDate;
            eventDateSource = 'fallback_days';
            reviewReasons.add('user_unbound');
            if (fallback?.ambiguous) reviewReasons.add('ambiguous_fallback_days');
            needsAdminReview = reviewReasons.size > 0;
            fallbackApplied = Boolean(trustedFallbackDays);
          } else if (fallback?.ambiguous) {
            reject('ambiguous_fallback_days', { candidates: fallback.candidates || [] });
            continue;
          }
          const balance = user ? await resolveBalanceCached(user) : null;
          // 兜底全量与正常全量共用定案 A：入账 = max(0, 余额)，
          // 余额 ≤0 入账 0 幂等忽略（下方共用判定落定），
          // 不再按下限 1 天入账、不因无历史进待审。
          const fallbackDays = fallback?.allCatchUp
            ? (Number.isFinite(balance) ? Math.max(0, balance) : null)
            : fallback?.days;
          if (!user) {
            // 已按锁定事件处理（见上），不做余额判定
          } else if (!fallbackDays) {
            if (fallbackRequired) {
              reject('invalid_date', { unreadBalance: balance });
              continue;
            }
            // 无日期、无显式天数：今日完成=1，正常路径不变
          } else if (!options?.skipKeywordCheck && (!Number.isFinite(balance)
            || (acceptedDaysByUser.get(String(user.id)) || 0) + fallbackDays > balance)) {
            reject('fallback_days_over_limit', {
              fallbackDays,
              unreadBalance: balance,
              acceptedDays: acceptedDaysByUser.get(String(user.id)) || 0,
            });
            continue;
          } else if (fallbackRequired || fallbackDays !== days) {
            eventDays = fallbackDays;
            // 保留相对日期偏移（昨天补了2天落在昨天），不用未偏移的业务日
            eventDate = baseDate;
            eventDateSource = 'fallback_days';
            // 只移除 invalid_date 这一项贡献；其他审核原因保留锁定（R1）
            reviewReasons.delete('invalid_date');
            needsAdminReview = reviewReasons.size > 0;
            fallbackApplied = true;
          }
        }

        const quality = evaluateCheckinQuality({
          type: 'checkin_event',
          parsed,
          userId: user?.id || null,
          targetNames,
          days: eventDays,
          needsAdminReview,
        });
        if (quality.requireManualReview) reviewReasons.add('manual_review');
        needsAdminReview = reviewReasons.size > 0;
        // user_unbound 进原因集供 primary/details 使用；自报未绑定在
        // extract 阶段不单独置 needsAdminReview（activation 阶段置锁定，
        // 保持 extract 既有契约），兜底未绑定已在上面置锁定（R7）。
        if (!user) reviewReasons.add('user_unbound');
        // primary reason 供既有 reason 字段/审计使用；完整原因集另行保留
        const reviewReason = [
          'ambiguous_user', 'user_unbound', 'negated_completion',
          'invalid_date', 'ambiguous_fallback_days', 'question_form',
          'all_catchup_no_history', 'manual_review',
        ].find(reason => reviewReasons.has(reason)) || null;

        // 正常/兜底共用余额判定（双模定案 A，前提：04:05 重置
        // +1 后余额含今日，归零即今日已完成）：
        // - 全部补完入账 = max(0, 有效余额)；余额 ≤0 入账 0
        //   幂等忽略、不进待审，不论有无历史；
        // - 明确今日完成（plain 1 天、无显式天数/日期增量）在
        //   余额 ≤0 时同样入账 0 幂等忽略；
        // - 明确天数 n（显式天数/日期范围/过去日期/提前读
        //   表述）n > 有效余额时无法确认是重复，整条进待审
        //   不截断、不自动入账（零余额明确增量同此）；
        // - 累计上限保留天花板：本消息已接受 + 本行不得超过
        //   余额 + 1（多行累计 R2，detectAndSave 跨消息累计
        //   日初 + 1 天花板亦保留）。
        // 带其他审核原因的锁定事件不走此判定（待审优先）。
        // 管理员 force-checkin（skipKeywordCheck）是人工确认，
        // 不受零余额幂等忽略/超余额待审判定拦截，但全部补完
        // 天数仍按 max(0, 有效余额) 赋值。
        const adminForced = Boolean(options?.skipKeywordCheck);
        if (user && !needsAdminReview) {
          const balance = await resolveBalanceCached(user);
          const acceptedDays = acceptedDaysByUser.get(String(user.id)) || 0;
          const effectiveBalance = Number.isFinite(balance)
            ? balance - acceptedDays : Number.NaN;
          const isAllCatchUp = Boolean(parsed.allCatchUp || fallback?.allCatchUp);
          const explicitDays = hasExplicitDayCount(line, parsed, eventDays)
            || Number(eventDays) > 1
            || Boolean(fallbackApplied && fallback?.days);
          const messageBusinessDate = resolveCheckinDate(
            messageObj.timestamp || Date.now(), config,
          );
          const futureClaim = /(?:提前|明天|明日|后天)/u.test(line)
            || Boolean(eventDate && messageBusinessDate && eventDate > messageBusinessDate);
          const dateIncrement = Boolean(eventDate && messageBusinessDate
            && eventDate !== messageBusinessDate);
          const rejectOverBalance = () => {
            pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
              line, reason: 'days_over_balance', user,
              parsedUserName: targetName, config,
              details: {
                days: eventDays,
                unreadBalance: Number.isFinite(balance) ? balance : null,
                acceptedDays,
                futureClaim,
                reviewReasons: ['days_over_balance'],
              },
            }));
          };
          if (!Number.isFinite(effectiveBalance) && !adminForced) {
            rejectOverBalance();
            continue;
          }
          if (isAllCatchUp) {
            if (Number.isFinite(effectiveBalance)) {
              eventDays = Math.max(0, effectiveBalance);
            }
            if (eventDays === 0 && !adminForced) {
              idempotentIgnoredCount += 1;
              const rowKey = ignoredRowKey(user.id, line);
              idempotentIgnoredDecisions.push({
                userId: String(user.id), balance: effectiveBalance,
                businessDate: eventDate, kind: 'all_catch_up', rowKey,
              });
              idempotentIgnoredRows.push({
                date: eventDate, line, userId: String(user.id),
                userName: user.name || targetName || null, days: 0,
                locked: false, saved: false, skipped: true,
                reason: 'idempotent_zero_balance', rowKey,
              });
              continue;
            }
          } else if (!adminForced && (explicitDays || futureClaim || dateIncrement)) {
            if (eventDays > effectiveBalance) {
              rejectOverBalance();
              continue;
            }
          } else if (!adminForced && effectiveBalance <= 0) {
            // 明确今日完成且余额已归零：今日已完成，幂等忽略。
            idempotentIgnoredCount += 1;
            const rowKey = ignoredRowKey(user.id, line);
            idempotentIgnoredDecisions.push({
              userId: String(user.id), balance: effectiveBalance,
              businessDate: eventDate, kind: 'plain_today', rowKey,
            });
            idempotentIgnoredRows.push({
              date: eventDate, line, userId: String(user.id),
              userName: user.name || targetName || null, days: 0,
              locked: false, saved: false, skipped: true,
              reason: 'idempotent_zero_balance', rowKey,
            });
            continue;
          }
          if (!adminForced && acceptedDays > 0 && acceptedDays + eventDays > balance + 1) {
            pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
              line, reason: 'multi_line_days_over_limit', user,
              parsedUserName: targetName, config,
              details: {
                days: eventDays, unreadBalance: balance, acceptedDays,
                reviewReasons: ['multi_line_days_over_limit'],
              },
            }));
            continue;
          }
          acceptedDaysByUser.set(
            String(user.id), acceptedDays + Math.max(0, eventDays || 0),
          );
        }

        events.push({
          user,
          mode,
          line,
          date: eventDate,
          dateSource: eventDateSource,
          days: eventDays,
          remainingUnreadDays: parsed.remainingUnreadDays,
          semanticHints: {
            remainingUnreadDays: parsed.remainingUnreadDays,
            ...(fallbackApplied ? { fallback: true, fallbackDays: eventDays } : {}),
            ...(reviewReasons.size ? { reviewReasons: [...reviewReasons] } : {}),
          },
          fallback: fallbackApplied,
          fallbackDays: fallbackApplied ? eventDays : null,
          explicitDayCount: hasExplicitDayCount(line, parsed, eventDays),
          allCatchUp: Boolean(parsed.allCatchUp),
          parsedUserName: targetName || null,
          // message/target 幂等键：代打卡按目标姓名、自报按发送者。
          // 重处理解析到不同用户时同一 target 不得双记（见 event-service）。
          targetKey: targetName
            ? `name:${targetName}`
            : `self:${normalizeJid(messageObj.from.id) || messageObj.from.id || ''}`,
          needsAdminReview,
          reviewReason,
          reviewReasons: [...reviewReasons],
          senderJid: normalizeJid(messageObj.from.id),
          senderName: messageObj.from?.name || null,
          messageId: messageObj.id,
          chatId: messageObj.chatId || null,
          timestamp: normalizeTimestamp(messageObj.timestamp) ?? Date.now(),
          quality,
        });
      }
    }
  }

  events.pendingCandidates = pendingCandidates;
  events.idempotentIgnoredCount = idempotentIgnoredCount;
  events.idempotentIgnoredDecisions = idempotentIgnoredDecisions;
  events.idempotentIgnoredRows = idempotentIgnoredRows;
  return events;
}

async function recordObservedSenderJid(db, messageObj = {}) {
  if (typeof db?.upsertUserJid !== 'function') {
    return null;
  }

  const senderJid = normalizeJid(messageObj.from?.id) || messageObj.from?.id || null;
  if (!senderJid) {
    return null;
  }

  try {
    return await db.upsertUserJid(senderJid, {
      displayName: messageObj.from?.name || null,
      lastSeenAt: normalizeTimestamp(messageObj.timestamp) ?? Date.now(),
      lastMessageId: messageObj.id || null
    });
  } catch (error) {
    console.warn('记录发送者 JID 观测失败:', error.message);
    return null;
  }
}

async function resolveSelfCheckinPromotionContext(db, messageObj = {}, senderJid, observedSender = null) {
  const normalizedSender = normalizeJid(senderJid) || senderJid;
  let groupMember = null;

  if (typeof db?.getGroupMemberSnapshot === 'function' && messageObj.chatId) {
    try {
      const snapshot = await db.getGroupMemberSnapshot(messageObj.chatId);
      groupMember = (snapshot?.members || []).find(member => (normalizeJid(member?.jid) || member?.jid) === normalizedSender) || null;
    } catch (error) {
      console.warn('读取群成员快照失败:', error.message);
    }
  }

  let latestObservedSender = observedSender;
  if (!latestObservedSender && typeof db?.listUserJids === 'function') {
    try {
      const observedList = await db.listUserJids();
      latestObservedSender = (observedList || []).find(item => (normalizeJid(item?.jid) || item?.jid) === normalizedSender) || null;
    } catch (error) {
      console.warn('读取发送者 JID 观测失败:', error.message);
    }
  }

  return {
    groupMember,
    observedSender: latestObservedSender,
  };
}

function buildSelfCheckinActivationEvidence(messageObj = {}, senderJid, context = {}, options = {}) {
  const { groupMember = null, observedSender = null } = context;
  const { parsedUserName = null, matchedBySelfAlias = false } = options;

  return {
    type: 'self-checkin-pending-activation',
    jid: senderJid,
    groupId: messageObj.chatId || null,
    messageId: messageObj.id || null,
    messageText: String(messageObj.message || '').slice(0, 500),
    senderName: messageObj.from?.name || null,
    memberName: groupMember?.displayName || groupMember?.notify || groupMember?.pushName || null,
    observedDisplayName: observedSender?.displayName || null,
    reportedName: parsedUserName,
    matchedBy: {
      selfAlias: Boolean(matchedBySelfAlias),
      groupSnapshot: Boolean(groupMember),
      observedJid: Boolean(observedSender),
    },
    markedAt: new Date().toISOString(),
  };
}

function isActiveDevotionalUser(user) {
  return Boolean(user?.id) && user.isDevotionalUser !== false;
}

function normalizeGroupId(value) {
  return String(value || '').trim();
}

function isMonitoredCheckinGroup(config = {}, groupId = '') {
  const normalizedGroupId = normalizeGroupId(groupId);
  if (!normalizedGroupId) return false;
  return (config?.monitoredGroups || [])
    .map(normalizeGroupId)
    .filter(Boolean)
    .includes(normalizedGroupId);
}

function resolveReportGroupId(messageObj = {}, event = {}, config = {}) {
  const groupId = normalizeGroupId(messageObj.chatId || event.chatId);
  return isMonitoredCheckinGroup(config, groupId) ? groupId : null;
}

async function ensureActiveUserReportGroup({ event, messageObj, db, config }) {
  if (!isActiveDevotionalUser(event?.user) || event.user.primaryGroupId) return false;
  if (typeof db?.updateUser !== 'function') return false;

  const reportGroupId = resolveReportGroupId(messageObj, event, config);
  if (!reportGroupId) return false;

  const updated = await db.updateUser(event.user.id, { primaryGroupId: reportGroupId });
  event.user = updated || { ...event.user, primaryGroupId: reportGroupId };
  return true;
}

function resolveSelfCheckinDisplayName({ messageObj = {}, senderJid, context = {} }) {
  return String(
    messageObj?.from?.name
    || context.groupMember?.displayName
    || context.groupMember?.notify
    || context.groupMember?.pushName
    || context.observedSender?.displayName
    || senderJid.split('@')[0]
  ).trim() || senderJid.split('@')[0];
}

async function ensurePendingActivationContact({ db, senderJid, displayName, context = {} }) {
  if (typeof db?.ensureContactFromWhatsAppSender !== 'function') {
    return null;
  }
  return await db.ensureContactFromWhatsAppSender({
    jid: senderJid,
    name: displayName,
    phone: context.groupMember?.phone || null,
    source: 'checkin_pending_activation',
  });
}

async function maybeQueueSelfCheckinActivation({ event, messageObj, db, observedSender = null, config = {} }) {
  const senderJid = normalizeJid(event?.senderJid || messageObj?.from?.id);
  if (!senderJid) {
    return { pendingActivation: false, user: event?.user || null };
  }

  const context = await resolveSelfCheckinPromotionContext(db, messageObj, senderJid, observedSender);
  const aliasCandidates = [
    messageObj?.from?.name,
    context.groupMember?.displayName,
    context.groupMember?.notify,
    context.groupMember?.pushName,
    context.observedSender?.displayName,
  ].filter(Boolean);
  const matchedBySelfAlias = event?.mode === 'proxy' && isSenderSelfAlias(event?.parsedUserName, aliasCandidates);

  if (event?.mode !== 'self' && !matchedBySelfAlias) {
    return { pendingActivation: false, user: event?.user || null };
  }

  if (isActiveDevotionalUser(event?.user)) {
    return { pendingActivation: false, user: event.user };
  }

  if (matchedBySelfAlias) {
    event.mode = 'self';
  }

  const displayName = resolveSelfCheckinDisplayName({ messageObj, senderJid, context });
  const existingUserId = event?.user?.id || null;
  const contactResult = await ensurePendingActivationContact({ db, senderJid, displayName, context });
  const defaultPrimaryGroupId = resolveReportGroupId(messageObj, event, config);

  // 双 reason 保留（R7）：user_unbound 为 primary，原审核原因不被覆盖；
  // needsAdminReview 只由原因集派生，不直接赋值绕过原因集（P2-b）
  event.reviewReasons = [...new Set([
    ...(event.reviewReasons || []),
    ...(event.reviewReason ? [event.reviewReason] : []),
    'user_unbound',
  ])];
  event.needsAdminReview = event.reviewReasons.length > 0;
  event.reviewReason = 'user_unbound';
  event.pendingActivation = true;
  event.pendingActivationContactId = contactResult?.contact?.id || null;
  event.source = 'whatsapp-auto-pending-activation';
  event.semanticHints = {
    ...(event.semanticHints || {}),
    reviewReasons: event.reviewReasons,
    pendingActivation: true,
    contactId: contactResult?.contact?.id || null,
    defaultPrimaryGroupId,
    existingUserId,
    evidence: buildSelfCheckinActivationEvidence(messageObj, senderJid, context, {
      parsedUserName: event?.parsedUserName || null,
      matchedBySelfAlias,
    }),
  };
  event.user = null;

  return {
    pendingActivation: true,
    contact: contactResult?.contact || null,
    user: null,
  };
}

function buildDetectionErrorContext(error, messageObj = {}, options = {}) {
  return {
    traceId: options.traceId || messageObj.traceId || null,
    messageId: messageObj.id || null,
    groupJid: messageObj.chatId || null,
    senderJid: normalizeJid(messageObj.from?.id) || messageObj.from?.id || null,
    senderName: messageObj.from?.name || null,
    error: error?.message || String(error),
    stack: error?.stack || null,
  };
}

function logDetectionError(error, messageObj, options = {}) {
  const context = buildDetectionErrorContext(error, messageObj, options);
  const logger = options.logger?.error ? options.logger : console;
  logger.error('[checkin-detector] detection failed', context);
  return context;
}

/**
 * 检测并保存打卡记录
 * @param {Object} messageObj - 消息对象 { id, chatId, from:{id,name}, message, timestamp }
 * @param {Object} config - 配置对象
 * @param {Object} db - 数据库对象
 * @param {Map} userMap - 用户映射
 * @returns {Object} 处理结果
 */
// 待审入队：候选统一进 noKeywordInbox（appendNoKeywordInbox 按去重键防重复）。
// 入队失败不掩盖原结果，返回 persisted=false + error，调用方写进审计 details，
// message-events 仍可凭 keywordHit/审计 reason 挡 gate，不会静默放行。
async function enqueuePendingReview(db, candidates = []) {
  const list = (Array.isArray(candidates) ? candidates : []).filter(Boolean);
  if (!list.length) return { pendingReview: [], pendingReviewIds: [], pendingReviewPersisted: true };
  // 候选缺 messageId/groupId/date/rawText 时 normalize 会静默过滤：
  // 逐项校验、逐项报 persisted，绝不把被丢弃的候选报成已持久化，
  // ids 与候选逐项对齐（未持久化项 id 为 null）。
  const validity = list.map(candidate => Boolean(
    candidate.messageId && candidate.groupId && candidate.date
    && String(candidate.rawText || '').trim(),
  ));
  const validCandidates = list.filter((_, index) => validity[index]);
  let appendedIds = [];
  let appendError = null;
  if (validCandidates.length) {
    if (typeof db?.appendNoKeywordInbox !== 'function') {
      appendError = 'inbox_unavailable';
    } else {
      try {
        const result = await db.appendNoKeywordInbox(validCandidates);
        if (result?.success === false) {
          appendError = result.error || 'inbox_append_failed';
        } else if (Array.isArray(result?.results)) {
          appendedIds = result.results.map(item => (item?.persisted ? item.id : null));
        } else {
          appendedIds = Array.isArray(result?.ids) ? result.ids : [];
        }
      } catch (error) {
        appendError = error?.message || String(error);
      }
    }
  }
  // 逐项 persisted 与 ids 一致（R3）：某项被丢弃只标该项 persisted=false、
  // id=null，已持久化项保留真实 id 并进 pendingReviewIds，不连坐全批。
  let validIndex = 0;
  const pendingReview = list.map((candidate, index) => {
    const appendedId = validity[index] ? (appendedIds[validIndex] || null) : null;
    if (validity[index]) validIndex += 1;
    const persisted = Boolean(appendedId);
    return {
      id: persisted ? appendedId : null,
      type: candidate.type || 'pending_review',
      reason: candidate.reason || null,
      userId: candidate.userId || null,
      rawText: candidate.rawText,
      persisted,
    };
  });
  const allPersisted = pendingReview.every(item => item.persisted);
  return {
    pendingReview,
    pendingReviewIds: pendingReview.filter(item => item.persisted).map(item => item.id),
    pendingReviewPersisted: allPersisted,
    ...(allPersisted ? {} : {
      pendingReviewError: appendError
        || (validity.some(valid => !valid)
          ? 'candidate_missing_message_id_or_date' : 'inbox_candidate_dropped'),
    }),
  };
}

// 汇报形态判定：用于无关键字 suspected 与 parsed_no_event（关键字命中
// 却零事件）候选的过滤——统计/讨论消息提及关键字（未读统计、读经
// 完成率、讨论读经完成的标准）不得灌进待审队列挡 gate（P1-b）。
// 已解析事件的 per-line 候选（invalid_date/user_unbound/入账失败/
// duplicate 待审）一律入队，不受此过滤（N2 本意），调用方不得用它
// 拦截那类候选；parsed_no_event 分支只在零事件且零候选时才走过滤。
// NON_REPORT_MARKERS 定义在文件前部，与 proxy 名字拒绝共用（P1-c）。
function isReportLikeMessage(messageObj = {}, config = {}) {
  const text = normalizeCheckinTypos(String(messageObj.message || ''), config);
  if (!text.trim() || NON_REPORT_MARKERS.test(text)) return false;
  if (/[？?]\s*$/u.test(text.trim()) || /[吗呢]\s*[？?]?\s*$/u.test(text.trim())) return false;
  const lines = splitCheckinLines(text);
  if (lines.some(line => looksLikeCheckinReport(line))) return true;
  // 完成形汇报（可带代打卡姓名/日期/天数），长度受限防转发长文
  return lines.some(line => line.trim().length <= 60
    && /(?:读经|补读)(?:已|以)?完成|补了?\s*[0-9零一二三四五六七八九十两]+\s*[天日]|全部(?:补完|已读)|补完/u.test(line));
}

async function detectAndSave(messageObj, config, db, userMap, options = {}) {
  const pendingCandidates = [];
  let parsedEventCount = 0;
  let totalSavedCount = 0;
  try {
    let validation = validateMessageForProcessing(messageObj, config, options);
    if (!validation.valid && validation.reason === 'no_keyword') {
      // 无关键字陈述+尾随问句（第九轮 F3：补2天对吗？/今天已读、
      // 你们呢？）整行无关键字会被入口挡下静默丢弃，但逐行
      // parseMessage 能合成 question_form 待审——任一行解析
      // 非空即放行进 extract（admin/群组检查已在 keyword 前
      // 通过），其余无关键字消息维持原 no_keyword 路径。
      const hasParsableLine = splitCheckinLines(messageObj.message)
        .some(line => parseMessage(line, config, {
          ...options, timestamp: messageObj.timestamp,
        }));
      if (hasParsableLine) validation = { valid: true };
    }
    if (!validation.valid) {
      const noKeywordCandidates = Array.isArray(validation.noKeywordCandidates)
        ? validation.noKeywordCandidates : [];
      // 无关键字疑似汇报进待审（此前 candidates 被调用方丢弃，实际不进队列）；
      // admin_ignored/group_not_monitored/invalid_message 是明确不处理，不入队。
      const queued = validation.reason === 'no_keyword'
        ? await enqueuePendingReview(db, noKeywordCandidates)
        : { pendingReview: [], pendingReviewIds: [], pendingReviewPersisted: true };
      return {
        success: false,
        reason: validation.reason,
        noKeywordCandidates,
        ...queued,
      };
    }

    const observedSender = await recordObservedSenderJid(db, messageObj);
    const events = await extractCheckinEvents(messageObj, config, db, userMap, options);
    parsedEventCount = events.length;
    // 已入账重扫防新增待审（双模第二轮 P1-10）：extract 的余额
    // 判定在自身已入账记录认领之前，已成功入账的行重扫时余额
    // 已扣减会再生成超余额待审候选。按行身份（用户+典范内容+
    // 天数出现序）过滤掉已有 applied 记录对应的候选；第二行
    // 等无自身记录的候选保留。
    let extractCandidates = events.pendingCandidates || [];
    if (extractCandidates.length > 0 && messageObj.id
      && typeof db?.getCheckinRecords === 'function') {
      try {
        const ownRecords = await db.getCheckinRecords({
          messageId: messageObj.id,
          chatId: messageObj.chatId || undefined,
        });
        if (Array.isArray(ownRecords)) {
          const appliedCounts = new Map();
          for (const record of ownRecords) {
            if (!record || record.locked || record.needsAdminReview) continue;
            const key = [
              String(record.userId || ''),
              canonicalDuplicateContentKey(record.content),
              Number(record.days),
            ].join('|');
            appliedCounts.set(key, (appliedCounts.get(key) || 0) + 1);
          }
          // 出现序含已成事件的行：同文两行第一行成事件、
          // 第二行候选时，候选是第二次出现，不得被自身记录过滤。
          const seenCounts = new Map();
          for (const event of events) {
            if (!event?.user?.id || !Number.isFinite(Number(event.days))) continue;
            const key = [
              String(event.user.id),
              canonicalDuplicateContentKey(event.line),
              Number(event.days),
            ].join('|');
            seenCounts.set(key, (seenCounts.get(key) || 0) + 1);
          }
          extractCandidates = extractCandidates.filter(candidate => {
            const days = Number(candidate?.details?.fallbackDays
              ?? candidate?.details?.days);
            if (!candidate?.userId || !Number.isFinite(days)) return true;
            const key = [
              String(candidate.userId),
              canonicalDuplicateContentKey(candidate.rawText),
              days,
            ].join('|');
            const seen = (seenCounts.get(key) || 0) + 1;
            seenCounts.set(key, seen);
            return seen > (appliedCounts.get(key) || 0);
          });
        }
      } catch { /* 记录查询失败保留候选，fail-closed 进待审 */ }
    }
    pendingCandidates.push(...extractCandidates);
    let totalSaved = 0;
    let totalSkipped = 0;
    let pendingActivationContact = null;
    const allResults = [...(events.idempotentIgnoredRows || [])];
    // 本轮同消息已 applied 天数（第七轮 F1，key=userId|date）：
    // 累计判定须含本消息先行入账的行，见下方累计注释。
    const appliedThisRunDays = new Map();
    // 同文事件出现序（第八轮 P2、第九轮对齐谓词，key=userId|
    // date|典范内容键|天数）：同消息同文多行按行身份（出现序）
    // 映射已 applied 记录，排除自身只排除本行对应的那条，
    // 不按内容把先行行的记录误当本行自身排除。key 不含
    // targetKey/chatId：matchingApplied 对记录侧空 targetKey/
    // chatId 通配（旧记录无此字段），若 key 按精确 target/chat
    // 分组，同一条通配记录可被两个分组各认领为自身、双双
    // 排除漏计基数；统一分组后出现序与通配谓词同口径。记录
    // 侧 target/chat 精确不符时 matchingApplied 仍过滤，错位
    // 只会使本行认不到自身、基数多计进待审（fail-closed），
    // 不会漏计误放。内容键用 canonicalDuplicateContentKey，
    // 与 isSameDuplicateContent 等价（见其注释）。
    const identicalEventOccurrences = new Map();

    for (const event of events) {
      const activationResult = await maybeQueueSelfCheckinActivation({
        event,
        messageObj,
        db,
        observedSender,
        config,
      });
      if (activationResult.pendingActivation && activationResult.contact) {
        pendingActivationContact = activationResult.contact;
      }
      const groupAssigned = await ensureActiveUserReportGroup({ event, messageObj, db, config });

      // 处理前快照：同 messageId/targetKey 的已应用记录是重处理佐证
      // （duplicate 跳过不入队）；谓词显式核对 record.date===event.date，
      // 不依赖 db 的 date 过滤是否生效。
      // 跨消息同用户/同日重复（不同 messageId）既不静默丢弃也不无条件
      // 双记。第六轮 P1 改累计判定，取代第五轮的成对类型匹配
      // （plain 只配 plain、显式只配显式时，余额 0「读经完成→
      // 补了1天」或反序仍可两次吃 balance+1 allowance 入账 2 天）：
      // - 同日其他 messageId 已 applied 记录（任何类型）都消耗
      //   allowance：已入账天数合计 + 本事件天数 > 日初余额 + 1
      //   时进待审 duplicate_same_day_review，不入账；不超则入账
      //   （余额 >=1 时 plain+补了1天 两条都入账、余额 3 早晚两次
      //   显式补读都入账，都是累计内合法）。日初余额推算见
      //   resolveDayStartBalance（新鲜余额已扣今日入账、触底用
      //   审计还原，避免双扣与 allowance 双吃）；
      // - 两条更严的既有不变式保留，不被累计上限放宽：plain 今日
      //   完成一人一日一次（已有 plain 记录再报 plain，换措辞/
      //   尾随 emoji 都算，进待审）；同文同天数重复（补了2天原样
      //   重发）按旧规则与当前新鲜余额比较、不加 +1（余额 3
      //   「补了2天」第二次、全部补完原样重复仍进待审）——同文
      //   重发更像误发，换措辞的真实第二报才走累计判定；
      // - duplicate guard fail-closed：getCheckinRecords 缺失（非
      //   函数）/读失败/返回非数组时整条进待审，不静默跳过去重；
      //   余额必须取新鲜用户（getUserById），取不到/非有限进待审，
      //   不用事件里的旧快照放行。
      // 同内容不同天不命中（date 不同），照常入账。
      // 第七轮 F1：累计求和含同消息已 applied 行。extract 的
      // 消息内累计上限（acceptedDaysByUser）以消息前余额为界，
      // 余额取新鲜用户后通常已扣此前消息入账（见 extract 注释），
      // 但新鲜余额取不到回退快照、或处理期间余额被并发改动时，
      // 快照上限可放行多行、每行单独过跨消息检查而合计超
      // 日初+1（日初 1：plain 入 1 后多行消息快照余额 1 放行
      // 2 行，总入 3）。故累计基数 = 其他 messageId 已入账 +
      // 同消息已入账（本轮先行行 + 此前处理已入账的其他行）；
      // 重处理时与本行匹配的旧记录是本行自身、不重复计（其
      // 天数由本事件天数代表，合计仍为已入账总量），但本轮
      // 刚入账的同文行不得借此排除——取「排除自身后的同消息
      // 天数」与「本轮已入账天数」的较大者。
      // 第八轮 P2：排除自身按行身份不按内容。同文两行
      // 「补了1天\n补了1天」第一行已 applied、第二行待审时
      // 重扫，内容匹配会把第一行记录当第二行自身排除、
      // thisRunDays=0，新鲜读数亦 stale 时累计基数漏计第一行
      // （只剩 ingest 幂等静默跳过）。改按出现序映射：第 n 个
      // 同文事件只认第 n 条匹配的已 applied 记录为自身，
      // 先行行的记录计入后续行累计基数；两行都已入账后重扫
      // 则各认自身、基数不重复计。
      let preExistingApplied = null;
      let crossMessageDuplicate = null;
      let appliedOther = [];
      let appliedOtherDays = 0;
      let appliedSameMessage = [];
      let appliedSameMessageDays = 0;
      let priorPlainCompletion = false;
      let sameContentDuplicate = false;
      let duplicateCheckFailed = false;
      const eventPlainCompletion = !event.allCatchUp && !event.explicitDayCount
        && isPlainCompletionContent(event.line, event.days);
      // 同文出现序在查询成败之外先行计数（第八轮 P2），记录
      // 查询失败的行也占一个行身份，后续同文行不错位认领。
      let identicalOccurrence = 0;
      if (event.user?.id) {
        const occurrenceKey = [
          event.user.id, event.date, canonicalDuplicateContentKey(event.line),
          Number(event.days),
        ].join('|');
        identicalOccurrence = identicalEventOccurrences.get(occurrenceKey) || 0;
        identicalEventOccurrences.set(occurrenceKey, identicalOccurrence + 1);
      }
      if (event.user?.id && typeof db?.getCheckinRecords !== 'function') {
        // guard 缺失 fail-closed（第五轮 P3）：无记录可查就不能证明
        // 不是重复，整条进待审，不静默跳过去重直接入账。
        duplicateCheckFailed = true;
      } else if (event.user?.id) {
        let existing = null;
        try {
          existing = await db.getCheckinRecords({
            userId: event.user.id, date: event.date,
          });
        } catch {
          duplicateCheckFailed = true;
        }
        if (!duplicateCheckFailed && !Array.isArray(existing)) {
          duplicateCheckFailed = true;
        }
        const appliedSameDay = (Array.isArray(existing) ? existing : []).filter(record =>
          String(record?.userId) === String(event.user.id)
          && record.date === event.date
          && !record.locked && !record.needsAdminReview);
        // 行身份映射（第八轮 P2）：同文事件按出现序认领匹配的
        // 已 applied 记录为自身；出现序超出已入账条数时本行
        // 无自身记录，先行行记录留在累计基数内不排除。谓词与
        // occurrence key 对齐（第九轮 P2）：内容 isSame 与典范
        // 键等价；targetKey/chatId 空值通配保留（旧记录兼容），
        // key 已去掉这两维防通配记录被多组认领。
        const matchingApplied = appliedSameDay.filter(record =>
          record.messageId === event.messageId
          && isSameDuplicateContent(event.line, record.content)
          && (!record.targetKey || !event.targetKey
            || record.targetKey === event.targetKey)
          && Number(record.days) === Number(event.days)
          && (!event.chatId || !record.chatId || record.chatId === event.chatId));
        preExistingApplied = matchingApplied[identicalOccurrence] || null;
        // 累计判定候选：同日其他 messageId 的全部已 applied 记录，
        // 不分 plain/显式/全量（第六轮 P1）。
        appliedOther = appliedSameDay.filter(record =>
          event.messageId && record.messageId
          && record.messageId !== event.messageId);
        crossMessageDuplicate = appliedOther[0] || null;
        appliedOtherDays = appliedOther
          .reduce((sum, record) => sum + appliedRecordDays(record), 0);
        appliedSameMessage = appliedSameDay.filter(record =>
          event.messageId && record.messageId === event.messageId);
        const sameMessageExcludingSelf = appliedSameMessage
          .filter(record => !preExistingApplied?.id
            || String(record.id) !== String(preExistingApplied.id))
          .reduce((sum, record) => sum + appliedRecordDays(record), 0);
        const thisRunDays = appliedThisRunDays
          .get(`${event.user.id}|${event.date}`) || 0;
        appliedSameMessageDays = Math.max(sameMessageExcludingSelf, thisRunDays);
        priorPlainCompletion = appliedOther.some(record =>
          isPlainCompletionContent(record.content, record.days));
        sameContentDuplicate = appliedOther.some(record =>
          isSameDuplicateContent(event.line, record.content)
          && (Number(record.days) === Number(event.days) || event.allCatchUp));
      }
      // 本行已有 applied 记录（重扫）：直接跳过不新增待审，
      // 不走累计判定把自身入账误判 duplicate 待审（P1-10）。
      if (preExistingApplied && !event.needsAdminReview) {
        totalSkipped++;
        allResults.push({
          date: event.date, line: event.line,
          userId: event.user?.id || null,
          userName: event.user?.name || event.parsedUserName || event.senderName || null,
          days: event.days, locked: false, saved: false, skipped: true,
          reason: 'already_applied',
          fallback: Boolean(event.fallback),
          fallbackDays: event.fallbackDays ?? null,
          userUpdated: false, compensated: false, autoPromoted: false,
          pendingActivation: false, pendingActivationContactId: null,
          primaryGroupAssigned: groupAssigned,
        });
        continue;
      }
      const cumulativeBaseDays = appliedOtherDays + appliedSameMessageDays;
      if ((crossMessageDuplicate || appliedSameMessageDays > 0 || duplicateCheckFailed)
        && !event.needsAdminReview) {
        let duplicateBalance = null;
        let dayStartBalance = null;
        // plain 一人一日一次不变式：已有 plain 记录再报 plain 直接
        // 进待审，不看余额（累计上限内也不放行第二条 plain）。
        let duplicateNeedsReview = duplicateCheckFailed
          || (eventPlainCompletion && priorPlainCompletion);
        if (!duplicateNeedsReview) {
          try {
            const freshUser = typeof db?.getUserById === 'function'
              ? await db.getUserById(event.user.id) : null;
            duplicateBalance = freshUser
              ? await resolveUnreadBalance({
                user: freshUser, db, config, messageObj,
              })
              : Number.NaN;
          } catch {
            duplicateBalance = Number.NaN;
          }
          if (!Number.isFinite(duplicateBalance)) {
            duplicateNeedsReview = true;
          } else if (sameContentDuplicate) {
            // 同文重复保留旧无 +1 规则：与当前新鲜余额比较。
            duplicateNeedsReview = Number(event.days) > duplicateBalance;
          } else {
            // 日初推算的已入账集合含同消息行（审计 previousState
            // 取全部同日已 applied 记录的最大值、封顶新鲜+全部）。
            const appliedRecords = [...appliedOther, ...appliedSameMessage];
            dayStartBalance = await resolveDayStartBalance({
              db,
              userId: event.user.id,
              appliedRecords,
              appliedDays: appliedRecords
                .reduce((sum, record) => sum + appliedRecordDays(record), 0),
              freshBalance: duplicateBalance,
              eventDate: event.date,
              referenceDate: resolveCheckinDate(messageObj?.timestamp, config),
              config,
            });
            duplicateNeedsReview = cumulativeBaseDays + Number(event.days)
              > dayStartBalance + 1;
          }
        }
        if (duplicateNeedsReview) {
          totalSkipped++;
          pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
            line: event.line,
            reason: 'duplicate_same_day_review',
            user: event.user,
            parsedUserName: event.parsedUserName,
            config,
            details: {
              duplicate: true,
              duplicateCheckFailed,
              duplicateRecordId: crossMessageDuplicate?.id || null,
              days: event.days,
              date: event.date,
              unreadBalance: Number.isFinite(duplicateBalance) ? duplicateBalance : null,
              appliedOtherDays,
              appliedSameMessageDays,
              dayStartBalance,
              cumulativeDays: cumulativeBaseDays + Number(event.days),
              reviewReasons: ['duplicate_same_day_review'],
            },
          }));
          allResults.push({
            date: event.date,
            line: event.line,
            userId: event.user?.id || null,
            userName: event.user?.name || event.parsedUserName || event.senderName || null,
            days: event.days,
            locked: false,
            saved: false,
            skipped: true,
            reason: 'duplicate_same_day_review',
            fallback: Boolean(event.fallback),
            fallbackDays: event.fallbackDays ?? null,
            userUpdated: false,
            compensated: false,
            autoPromoted: false,
            pendingActivation: false,
            pendingActivationContactId: null,
            primaryGroupAssigned: groupAssigned,
          });
          continue;
        }
      }
      const ingestResult = await ingestWhatsAppCheckinEvent({ db, event, config });

      if (ingestResult.success && ingestResult.saved) {
        totalSaved++;
        totalSavedCount++;
        // 本轮已 applied 记消耗（锁定行不入账不记），供同消息
        // 后续行累计判定（第七轮 F1）。
        if (event.user?.id && !event.needsAdminReview) {
          const key = `${event.user.id}|${event.date}`;
          appliedThisRunDays.set(
            key, (appliedThisRunDays.get(key) || 0) + appliedRecordDays(event),
          );
        }
      } else if (ingestResult.success && ingestResult.saved === false) {
        totalSkipped++;
      }

      // 未完整入账一律进待审：锁定（未绑定/歧义/人工审核）、入账失败、
      // duplicate 但本人无已应用记录佐证。duplicate 且本人已入账不入队。
      if (ingestResult.success && ingestResult.saved && event.needsAdminReview) {
        pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
          line: event.line,
          reason: event.reviewReason || 'manual_review',
          user: event.user,
          parsedUserName: event.parsedUserName,
          config,
          details: { locked: true, recordSaved: true, days: event.days, date: event.date, reviewReasons: event.reviewReasons || [] },
        }));
      } else if (!ingestResult.success) {
        pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
          line: event.line,
          reason: ingestResult.reason || 'ingest_failed',
          user: event.user,
          parsedUserName: event.parsedUserName,
          config,
          details: { saved: Boolean(ingestResult.saved), days: event.days, date: event.date, reviewReasons: event.reviewReasons || [] },
        }));
      } else if (ingestResult.saved === false) {
        // 佐证 = ingest 去重命中的处理前记录（duplicateRecord）或处理前
        // 快照中同用户同日已应用记录；记录属他人（重处理用户变化）不算佐证，
        // 进待审挡 gate，绝不双记/错记后静默放行。
        const duplicateRecord = ingestResult.duplicateRecord || null;
        const corroborated = Boolean(event.user?.id) && (
          (duplicateRecord
            && String(duplicateRecord.userId) === String(event.user.id)
            && !duplicateRecord.locked)
          || Boolean(preExistingApplied)
        );
        if (!corroborated) {
          pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
            line: event.line,
            reason: ingestResult.reason || 'duplicate_unrecorded',
            user: event.user,
            parsedUserName: event.parsedUserName,
            config,
            details: { duplicate: true, days: event.days, date: event.date, reviewReasons: event.reviewReasons || [] },
          }));
        }
      }

      allResults.push({
        date: event.date,
        line: event.line,
        userId: event.user?.id || null,
        userName: event.user?.name || event.parsedUserName || event.senderName || null,
        days: event.days,
        locked: Boolean(event.needsAdminReview),
        saved: Boolean(ingestResult.saved),
        skipped: Boolean(ingestResult.success && ingestResult.saved === false),
        reason: ingestResult.reason || event.reviewReason || null,
        fallback: Boolean(event.fallback),
        fallbackDays: event.fallbackDays ?? null,
        userUpdated: Boolean(ingestResult.userUpdated),
        compensated: Boolean(ingestResult.compensated),
        autoPromoted: false,
        pendingActivation: Boolean(event.pendingActivation),
        pendingActivationContactId: event.pendingActivationContactId || null,
        primaryGroupAssigned: groupAssigned,
      });
    }

    // 解析无事件（关键字命中却没生成事件）：汇报形态才进待审；
    // 统计/讨论/问句消息零事件不灌队列挡 gate（P1-b）。已有 per-line
    // 失败候选时不重复整条入队，且那些候选不受此过滤（N2 本意）。
    if (events.length === 0 && pendingCandidates.length === 0
      && !(events.idempotentIgnoredCount > 0)
      && isReportLikeMessage(messageObj, config)) {
      pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
        reason: 'parsed_no_event',
        config,
        details: { saved: 0 },
      }));
    }

    const queued = await enqueuePendingReview(db, pendingCandidates);
    return {
      success: true,
      saved: totalSaved,
      skipped: totalSkipped,
      results: allResults,
      reason: events.length > 0
        ? null
        : (events.idempotentIgnoredCount > 0 && pendingCandidates.length === 0
          ? 'idempotent_zero_balance' : 'parsed_no_event'),
      userUpdated: allResults.some(result => result.userUpdated),
      user: events[0]?.user || null,
      userName: events[0]?.user?.name || events[0]?.senderName || events[0]?.parsedUserName || '未知用户',
      mode: events[0]?.mode || 'self',
      days: events[0]?.days || 1,
      autoPromoted: false,
      autoPromotedUser: null,
      pendingActivation: allResults.some(result => result.pendingActivation),
      pendingActivationContact,
      idempotentIgnoredDecisions: events.idempotentIgnoredDecisions || [],
      ...queued,
    };
  } catch (error) {
    logDetectionError(error, messageObj, options);
    // 异常（含部分入账后异常）：已解析事件/关键字命中一律进待审，不受
    // 统计/讨论/问句标记过滤（N2）；无关键字时才用汇报形态过滤 suspected。
    // hasKeyword 是模块级函数（文件顶部定义并导出），异常路径可直接用，
    // 不依赖 try 块内局部变量作用域（P3）。
    let keywordHit = false;
    try { keywordHit = hasKeyword(messageObj?.message, config); } catch { /* 过滤失败按 suspected 处理 */ }
    if (pendingCandidates.length > 0 || parsedEventCount > 0 || totalSavedCount > 0
      || keywordHit || isReportLikeMessage(messageObj, config)) {
      pendingCandidates.push(buildPendingReviewCandidate(messageObj, {
        reason: 'exception',
        config,
        details: { error: String(error?.message || error).slice(0, 300) },
      }));
    }
    const queued = await enqueuePendingReview(db, pendingCandidates);
    return {
      success: false,
      reason: 'exception',
      error: error.message,
      ...queued,
    };
  }
}

export {
  splitCheckinLines,
  parseMessage,
  resolveUser,
  detectAndSave,
  extractCheckinEvents,
  validateMessageForProcessing,
  normalizeTimestamp,
  resolveCheckinDate,
  normalizeJid,
  normalizeCheckinTypos,
  looksLikeCheckinReport,
  hasKeyword,
  extractFallbackDayCount,
  buildPendingReviewCandidate,
  resolveDayStartBalance,
  isReportLikeMessage,
  enqueuePendingReview
};

export default {
  splitCheckinLines,
  parseMessage,
  resolveUser,
  detectAndSave,
  extractCheckinEvents,
  validateMessageForProcessing,
  normalizeTimestamp,
  resolveCheckinDate,
  normalizeJid,
  normalizeCheckinTypos,
  looksLikeCheckinReport,
  hasKeyword,
  extractFallbackDayCount,
  buildPendingReviewCandidate,
  isReportLikeMessage,
  enqueuePendingReview
};
