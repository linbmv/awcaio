// 待审最小原文片段：林宏 2027-01-01 批准启用。
//
// 背景：未入账/含糊/锁定条目的人工处置需要看一点原文上下文，但全量原文
// 不得离开服务器、不得送外部审查模型。启用口径：
// - 仅 classification 属于 unrecorded/ambiguous/locked/pending 家族、
//   且尚未处置（handled=false）的条目；已入账（recorded/duplicate/
//   non_report）与已处置条目绝不输出片段；
// - 只截关键字/日期锚点附近约 80 字，不回整条消息；
// - 掩码手机号样式数字串与邮箱，剥除 JID/LID；
// - 访问留审计（routes/muse.js 的片段访问账本，只记 eventId 不记原文），
//   片段本身不落盘，保留随消息流水 7 个业务日，超期条目不输出；
// - 绝不送外部审查模型。
// 开关：默认启用；环境变量 MUSE_PENDING_SNIPPET_ENABLED=false 为紧急
// 关闭（kill switch），关闭时 capabilities 两字段同步为 false、
// message-events 不输出 snippet 字段。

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

const ANCHOR_PATTERN = /(补读|读经|已读|完成|\d{1,2}\s*月\s*\d{1,2}\s*日|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[-/.]\d{1,2})/u;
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
function isValidShortDate(a, b) {
  // 短日期月/日顺序两种写法都接受，但两段都须落在真实月日范围。
  return a >= 1 && b >= 1 && ((a <= 12 && b <= 31) || (b <= 12 && a <= 31));
}
function isExemptDateRun(run) {
  let match = run.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/u);
  if (match) return isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = run.match(/^(\d{1,2})[-/.](\d{1,2})$/u);
  if (match) return isValidShortDate(Number(match[1]), Number(match[2]));
  match = run.match(/^(\d{1,2})[-/.](\d{1,2})\s*[-~]\s*(\d{1,2})[-/.](\d{1,2})$/u);
  if (match) {
    return isValidShortDate(Number(match[1]), Number(match[2]))
      && isValidShortDate(Number(match[3]), Number(match[4]));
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

/**
 * 纯函数：为待审条目生成最小片段。classification 不在允许家族、文本为空
 * 时返回 null。片段以关键字/日期锚点为中心截取，总长不超过约 80 字。
 * handled/保留期/开关判定在路由层，纯函数只管分类与掩码截断。
 */
export function buildPendingSnippet({ classification, text } = {}) {
  if (!PENDING_SNIPPET_CLASSIFICATIONS.has(classification)) return null;
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return null;
  const masked = maskSnippetText(raw);
  if (masked.length <= PENDING_SNIPPET_MAX_LENGTH) return masked;
  const anchor = masked.match(ANCHOR_PATTERN);
  const anchorIndex = anchor ? anchor.index : 0;
  const half = Math.floor(PENDING_SNIPPET_MAX_LENGTH / 2);
  let start = Math.max(0, anchorIndex - half);
  const end = Math.min(masked.length, start + PENDING_SNIPPET_MAX_LENGTH);
  start = Math.max(0, end - PENDING_SNIPPET_MAX_LENGTH);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < masked.length ? '…' : '';
  return `${prefix}${masked.slice(start, end)}${suffix}`;
}
