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
  const days = chineseToNumber(match[2]);
  if (days && days > 0) result.days = days;

  let prefix = applySelfReportPrefix(result, match[1].trim());
  if (dateMatch) prefix = prefix.replace(dateMatch[0], '').trim();
  prefix = prefix.replace(/都$/u, '').trim();
  if (prefix) {
    result.userName = prefix;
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

function splitCommaSeparatedSegment(segment) {
  const parts = String(segment || '').split(/[，,]+/).map(part => part.trim()).filter(Boolean);
  const clauses = [];
  let current = '';
  for (const part of parts) {
    if (!current) {
      current = part;
    } else if (isRemainingUnreadHintOnly(part)) {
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
  return String(message || '')
    .split(/[\n；;。!?！？]+/)
    .flatMap(splitCommaSeparatedSegment)
    .map(line => line.trim())
    .filter(Boolean);
}

function extractDayCountPrefix(prefix, action, result) {
  if (action === '读经完成' && /^([1-9]\d)\s*日$/.test(prefix)) {
    result.days = 1;
    return '';
  }

  const daysMatch = prefix.match(DAY_COUNT_PREFIX_PATTERN);
  if (!daysMatch) return prefix;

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

function createParseResult() {
  return {
    userName: null,
    days: 1,
    date: null,
    isProxy: false,
    needsAdminReview: false,
    relativeDateOffset: null,
    remainingUnreadDays: null,
  };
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
      // 无效/倒置/未来日期范围：不入账，转人工审核，不再静默丢弃或记到未来
      result.needsAdminReview = true;
      return match;
    }
    result.date = formatDateParts(endYear, endMonth, endDay);
    result.days = spanDays;
    result.rangeDays = spanDays;
    return match;
  }
  return null;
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
      result.needsAdminReview = true;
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
      result.needsAdminReview = true;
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
  if (/读经(?:已|以)?完成|补读(?:已|以)?完成/.test(prefix)) return;
  if (dateMatch) prefix = prefix.replace(dateMatch[0], '').trim();
  prefix = extractDayCountPrefix(prefix, action, result);
  prefix = applySelfReportPrefix(result, prefix);
  prefix = applySelfReportPrefix(result, prefix.replace(/都$/u, '').trim());
  if (/^全部?$/.test(prefix)) {
    result.allCatchUp = true;
    return;
  }
  if (prefix) {
    result.userName = prefix;
    result.isProxy = true;
  }
}

/**
 * 解析消息，提取用户名、天数、日期
 * @param {string} message - 消息内容
 * @param {Object} config - 配置对象
 * @returns {Object|null} 解析结果
 */
function parseMessage(message, config = {}, options = {}) {
  if (!message || typeof message !== 'string') return null;

  const text = normalizeCheckinTypos(message.trim(), config);
  if (!hasKeyword(text, config)) return null;

  const result = createParseResult();
  applyRemainingUnreadHint(result, text);
  const dateMatch = applyDateMatch(result, text, config, options);

  // 提取”完成动作”前的内容
  const match = text.match(/^(.+?)(读经(?:已|以)?完成|补读(?:已|以)?完成)/);
  if (!match) {
    if (parseColloquialCompletion(text, result, dateMatch)) return result;
    return result;
  }

  applyCompletionPrefix({ result, match, dateMatch });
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

  for (const line of lines) {
    const parsed = parseMessage(line, config, { ...options, timestamp: messageObj.timestamp });
    if (!parsed) continue;

    const resolvedBaseDate = parsed.date || resolveCheckinDate(messageObj.timestamp || Date.now(), config);
    // 显式日期已定日，相对词（昨天/今天）不再叠加偏移，避免双重错位
    const baseDate = !parsed.date && Number.isInteger(parsed.relativeDateOffset) && resolvedBaseDate
      ? shiftOperationalDate(resolvedBaseDate, parsed.relativeDateOffset)
      : resolvedBaseDate;
    let days = Math.max(1, parsed.days || 1);

    const nameCandidates = parsed.userName ? splitProxyNames(parsed.userName) : [];
    const targetNames = nameCandidates.length > 0 ? nameCandidates : [parsed.userName || null];

    for (const targetName of targetNames) {
      const { users, mode, ambiguous } = await resolveUser(messageObj.from.id, targetName, userMap, db);

      const resolvedUsers = users.length > 0 ? users : [null];

      // 为每个用户生成独立的打卡事件；未绑定发送者保留 user:null 事件进入待审核
      for (const user of resolvedUsers) {
        // 全量补读：用用户当前的未读天数作为打卡天数
        let eventDays = days;
        if (parsed.allCatchUp && user) {
          const userRecords = typeof db?.getCheckinRecords === 'function'
            ? await db.getCheckinRecords({ userId: user.id })
            : [];
          const stateEvents = typeof db?.listReadingStateEvents === 'function'
            ? await db.listReadingStateEvents({ userId: user.id, final: true })
            : [];
          eventDays = deriveOutstandingUnreadDaysFromHistory({
            currentUser: user,
            userId: user.id,
            records: userRecords,
            stateEvents,
            config,
            referenceTime: normalizeTimestamp(messageObj.timestamp) ?? Date.now(),
          });
        }

        const quality = evaluateCheckinQuality({
          type: 'checkin_event',
          parsed,
          userId: user?.id || null,
          targetNames,
          days: eventDays,
          needsAdminReview: parsed?.needsAdminReview,
        });

        events.push({
          user,
          mode,
          line,
          date: baseDate,
          dateSource: resolveParsedDateSource(parsed),
          days: eventDays,
          remainingUnreadDays: parsed.remainingUnreadDays,
          semanticHints: {
            remainingUnreadDays: parsed.remainingUnreadDays,
          },
          parsedUserName: targetName || null,
          needsAdminReview: Boolean(parsed.needsAdminReview) || Boolean(quality.requireManualReview) || Boolean(ambiguous),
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

  event.needsAdminReview = true;
  event.pendingActivation = true;
  event.pendingActivationContactId = contactResult?.contact?.id || null;
  event.source = 'whatsapp-auto-pending-activation';
  event.semanticHints = {
    ...(event.semanticHints || {}),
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
async function detectAndSave(messageObj, config, db, userMap, options = {}) {
  try {
    const validation = validateMessageForProcessing(messageObj, config, options);
    if (!validation.valid) {
      return {
        success: false,
        reason: validation.reason,
        noKeywordCandidates: Array.isArray(validation.noKeywordCandidates) ? validation.noKeywordCandidates : []
      };
    }

    const observedSender = await recordObservedSenderJid(db, messageObj);
    const events = await extractCheckinEvents(messageObj, config, db, userMap, options);
    let totalSaved = 0;
    let totalSkipped = 0;
    let pendingActivationContact = null;
    const allResults = [];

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

      const ingestResult = await ingestWhatsAppCheckinEvent({
        db,
        event,
        config
      });

      if (ingestResult.success && ingestResult.saved) {
        totalSaved++;
      } else if (ingestResult.success && ingestResult.saved === false) {
        totalSkipped++;
      }

      allResults.push({
        date: event.date,
        line: event.line,
        userId: event.user?.id || null,
        userName: event.user?.name || event.parsedUserName || event.senderName || null,
        locked: Boolean(event.needsAdminReview),
        saved: Boolean(ingestResult.saved),
        skipped: Boolean(ingestResult.success && ingestResult.saved === false),
        reason: ingestResult.reason || null,
        userUpdated: Boolean(ingestResult.userUpdated),
        compensated: Boolean(ingestResult.compensated),
        autoPromoted: false,
        pendingActivation: Boolean(event.pendingActivation),
        pendingActivationContactId: event.pendingActivationContactId || null,
        primaryGroupAssigned: groupAssigned,
      });
    }

    return {
      success: true,
      saved: totalSaved,
      skipped: totalSkipped,
      results: allResults,
      reason: events.length > 0 ? null : 'parsed_no_event',
      userUpdated: allResults.some(result => result.userUpdated),
      user: events[0]?.user || null,
      userName: events[0]?.user?.name || events[0]?.senderName || events[0]?.parsedUserName || '未知用户',
      mode: events[0]?.mode || 'self',
      days: events[0]?.days || 1,
      autoPromoted: false,
      autoPromotedUser: null,
      pendingActivation: allResults.some(result => result.pendingActivation),
      pendingActivationContact,
    };
  } catch (error) {
    logDetectionError(error, messageObj, options);
    return {
      success: false,
      reason: 'exception',
      error: error.message
    };
  }
}

export {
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
  hasKeyword
};

export default {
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
  hasKeyword
};
