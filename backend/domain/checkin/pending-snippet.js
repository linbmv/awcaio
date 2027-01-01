// 待审最小原文片段：林宏 2027-01-01 批准启用；Astra 补审 P0 整改后
// 改为「必要片段提取」口径。
//
// 背景：未入账/含糊/锁定条目的人工处置需要看一点原文上下文，但全量原文
// 不得离开服务器、不得送外部审查模型。启用口径：
// - 仅 classification 属于 unrecorded/ambiguous/locked/pending 家族、
//   且尚未处置（handled=false）的条目；已入账（recorded/duplicate/
//   non_report）与已处置条目绝不输出片段；
// - 只提取处置判断必要的日期/天数/关键词片段（以 … 连接），绝不回
//   整条消息：短消息同样只提取，无法形成原文严格子集的合规片段时
//   返回 null（例如整条只有一个关键词、或无任何必要片段）；
// - 掩码手机号样式数字串与邮箱，剥除 JID/LID，掩码标记本身作为
//   片段保留以示「此处有被掩码标识」；
// - 访问留审计（routes/muse.js 的片段访问账本，只记 eventId 不记原文），
//   片段本身不落盘，保留随消息流水 7 个业务日，超期条目不输出；
// - 绝不送外部审查模型。
// 开关：默认启用；环境变量 MUSE_PENDING_SNIPPET_ENABLED=false 为紧急
// 关闭（kill switch），关闭时 capabilities 两字段同步为 false、
// message-events 不输出 snippet 字段；审计账本 7 天清理不受开关影响。

export const PENDING_SNIPPET_ENV = 'MUSE_PENDING_SNIPPET_ENABLED';
export const PENDING_SNIPPET_MAX_LENGTH = 80;

// unrecorded/ambiguous/locked/pending 家族：pending_review 即 ambiguous
// 待审，recorded_locked 即 locked，recorded_partial 为部分入账带未处置
// 待审部分（全入账 recorded 不在此列）。revoked（撤回）不在批准范围：
// 发送者已主动撤回的内容绝不经片段再出口。
export const PENDING_SNIPPET_CLASSIFICATIONS = Object.freeze(new Set([
  'unrecorded_invalid_date',
  'unrecorded_report_like',
  'unrecorded_suspected_report',
  'pending_no_keyword',
  'pending_review',
  'recorded_partial',
  'recorded_locked',
]));

export function isPendingSnippetEnabled(env = process.env) {
  // kill switch 容错：false/0/off/no/disabled/空值（大小写、首尾空白
  // 不敏感）均关闭，紧急关闭时打错格式不得静默失效。
  const raw = env?.[PENDING_SNIPPET_ENV];
  if (raw === undefined || raw === null) return true;
  return !['false', '0', 'off', 'no', 'disabled', '']
    .includes(String(raw).trim().toLowerCase());
}

// 掩码以「数字串」为单位：7 位以上一律掩码，唯一豁免是整串恰为一个
// 真实日历日期或日期范围（处置判断所需）。形似日期的号码串
// （8123-45-67、81-23-45-67、日期后粘连号码）不豁免、照常掩码；
// 不做子串保护，避免把长号码切成小段漏出。
function isRealCalendarDate(year, month, day) {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}
// 短日期（无年份）真实日历校验（Astra P1-1）：各月实际天数封顶，
// 2 月允许 29 日（无年份无法排除闰年，闰日是真实存在的日期），
// 2 月 30 日、4 月 31 日等任何年份都不存在的日期不豁免。
const MONTH_MAX_DAY = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isRealMonthDay(month, day) {
  return month >= 1 && month <= 12 && day >= 1 && day <= MONTH_MAX_DAY[month - 1];
}
function isValidShortDate(a, b) {
  // 单个短日期月/日与日/月两种写法都接受，但至少一种排列须是
  // 真实月日（13/40 两种排列都不成立，不豁免）。
  return isRealMonthDay(a, b) || isRealMonthDay(b, a);
}
function isExemptDateRun(run) {
  let match = run.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/u);
  if (match) return isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = run.match(/^(\d{1,2})[-/.](\d{1,2})$/u);
  if (match) return isValidShortDate(Number(match[1]), Number(match[2]));
  match = run.match(/^(\d{1,2})[-/.](\d{1,2})\s*[-~]\s*(\d{1,2})[-/.](\d{1,2})$/u);
  if (match) {
    const [a, b, c, d] = match.slice(1).map(Number);
    // 范围两端点排列口径统一（Astra P1-1）：同为月/日或同为
    // 日/月，且两端点都是真实月日；一端月/日一端日/月的混合
    // 排列（如 12/27-31/12）不豁免、照常掩码。
    return (isRealMonthDay(a, b) && isRealMonthDay(c, d))
      || (isRealMonthDay(b, a) && isRealMonthDay(d, c));
  }
  return false;
}

export function maskSnippetText(value) {
  return String(value || '')
    .replace(/[０-９]/gu, ch => String(ch.charCodeAt(0) - 0xff10))
    .replace(/＠/gu, '@')
    .replace(/＋/gu, '+')
    .replace(/[－‐]/gu, '-')
    .replace(/[^@\s"'`<>()[\]=,;]+@(?:s\.whatsapp\.net|lid|g\.us)\b/giu, '[redacted-jid]')
    .replace(/[^\s"'`<>()[\]=,;]+@[^\s"'`<>()[\]=,;]+\.[^\s"'`<>()[\]=,;]+/gu, '[redacted-email]')
    .replace(/\+?\d[\d\s\-./–—()（）_·]*\d|\d/gu, (match) => {
      const digits = match.replace(/\D/gu, '');
      if (digits.length < 7) return match;
      return isExemptDateRun(match.trim()) ? match : '[redacted-phone]';
    });
}

// 必要片段提取（Astra P0）：只取日期、天数、处置关键词与掩码标记，
// 按出现序拼接；其余原文（闲聊、人名、语气词等）一律不出口。
// 片段模式按优先级排列，同位置取更长者（日期范围优先于单日、
// 天数优先于裸关键词），重叠片段只保留先到的一段。
const SNIPPET_FRAGMENT_PATTERNS = [
  // ISO 日期与 ISO 范围
  /\d{4}-\d{1,2}-\d{1,2}(?:\s*(?:至|[-~])\s*\d{4}-\d{1,2}-\d{1,2})?/gu,
  // 中文日期：12月27日、12月27-31日、12月27日至31日、11月28日-12月2日
  /\d{1,2}\s*月\s*\d{1,2}\s*(?:[-~至]\s*(?:\d{1,2}\s*月\s*)?\d{1,2}\s*)?日/gu,
  // 短日期范围与短日期：12/27-12/31、12-27
  /\d{1,2}[-/.]\d{1,2}(?:\s*[-~]\s*\d{1,2}[-/.]\d{1,2})?/gu,
  // 天数：3天、两天、几天、3日（日期的「日」已被上面片段占用时不重复）
  /(?:\d+|[一二两三四五六七八九十]+|几)\s*[天日]/gu,
  // 全量与处置关键词、备选/否定/疑问标记
  /全部补完|全部已读|全补完|补读|读经|已读|未读|补完|完成|打卡|还是|或者|或是|还没|尚未|没有|没读|未完成|全部/gu,
  // 掩码标记：示意此处原有被掩码的标识，不含任何原文
  /\[redacted-(?:phone|email|jid)\]/gu,
  // 疑问标记：含糊处置判断所需
  /[？?]/gu,
];

function extractSnippetFragments(masked) {
  const found = [];
  for (const pattern of SNIPPET_FRAGMENT_PATTERNS) {
    for (const match of masked.matchAll(pattern)) {
      found.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
    }
  }
  // 按出现序、同位置长者优先；与已选片段重叠的丢弃。
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const selected = [];
  let coveredUntil = -1;
  for (const fragment of found) {
    if (fragment.start < coveredUntil) continue;
    selected.push(fragment);
    coveredUntil = fragment.end;
  }
  return selected;
}

// 按码点计数/截取（Astra P2-1）：emoji 与增补平面汉字是代理对，
// UTF-16 码元截取会劈开字符；提取式片段本身不含 emoji，长度
// 封顶仍按码点走，保证边界不产生孤代理。
function codePointLength(text) {
  return Array.from(text).length;
}
function truncateCodePoints(text, maxLength) {
  const points = Array.from(text);
  return points.length <= maxLength ? text : points.slice(0, maxLength).join('');
}

/**
 * 纯函数：为待审条目生成最小片段。classification 不在允许家族、文本
 * 为空、无必要片段，或必要片段拼起来恰为整条原文（无法形成严格
 * 子集）时返回 null。片段总长不超过 80 个码点。handled/保留期/
 * 开关判定在路由层，纯函数只管分类、掩码与提取。
 */
export function buildPendingSnippet({ classification, text } = {}) {
  if (!PENDING_SNIPPET_CLASSIFICATIONS.has(classification)) return null;
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return null;
  const masked = maskSnippetText(raw);
  const fragments = extractSnippetFragments(masked);
  if (fragments.length === 0) return null;
  // 严格子集约束（Astra P0）：片段拼起来恰为整条原文的全部实质
  // 内容（只差空白/标点）时，输出即完整原文，必须返回 null，
  // 不得以「长度≤80」放行。掩码标记不是原文，不计入覆盖。
  // 装饰符号/语气词不算实质内容（P2）：只差 ✅/～/啊 的片段
  // 拼起来即全部业务内容，同样返回 null 不出口。
  const stripNoise = value => value
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/[\s，。、；：,.!！?？…·・|/\\()（）\[\]{}"'“”‘’_\-~～啊呀呢吧哦嘛啦]/gu, '');
  const coveredText = fragments
    .filter(fragment => !fragment.text.startsWith('[redacted-'))
    .map(fragment => fragment.text).join('');
  if (stripNoise(coveredText) === stripNoise(masked.replace(/\[redacted-(?:phone|email|jid)\]/gu, ''))) {
    return null;
  }
  const parts = [];
  let totalLength = 0;
  for (const fragment of fragments) {
    const separatorLength = parts.length > 0 ? 1 : 0;
    const fragmentLength = codePointLength(fragment.text);
    if (totalLength + separatorLength + fragmentLength > PENDING_SNIPPET_MAX_LENGTH) {
      // 首个片段本身超长时按码点截取（日期/天数片段实际不会），
      // 其余情况丢弃放不下的尾部片段，不劈开片段中间的字符。
      if (parts.length === 0) {
        parts.push(truncateCodePoints(fragment.text, PENDING_SNIPPET_MAX_LENGTH));
      }
      break;
    }
    parts.push(fragment.text);
    totalLength += separatorLength + fragmentLength;
  }
  const snippet = parts.join('…');
  if (!snippet || snippet === masked) return null;
  return snippet;
}
