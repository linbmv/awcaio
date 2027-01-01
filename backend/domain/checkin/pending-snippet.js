// 待审最小原文片段：设计预留，默认关闭，未上线任何接口字段。
//
// 背景：未入账/含糊/锁定条目的人工处置需要看一点原文上下文，但全量原文
// 不得离开服务器、不得送外部审查模型。将来若林宏确认启用，口径为：
// - 仅 classification 属于 unrecorded/ambiguous/locked 家族的条目；
// - 只截关键字/日期附近约 80 字，不回整条消息；
// - 掩码手机号样式数字串，剥除 JID/LID；
// - 访问留审计，保留期随消息流水 7 个业务日；
// - 绝不送外部审查模型。
// 本模块只提供纯函数与开关判定供合成测试验证设计；message-events 路由
// 当前不输出 snippet 字段，即使环境变量被设为 true 也不输出，启用须另行
// 经林宏确认并单独施工（接审计与保留期清理）。

export const PENDING_SNIPPET_ENV = 'MUSE_PENDING_SNIPPET_ENABLED';
export const PENDING_SNIPPET_MAX_LENGTH = 80;

// unrecorded/ambiguous/locked 家族：pending_review 即 ambiguous 待审，
// recorded_locked 即 locked，其余为未入账/部分入账/撤回汇报。
export const PENDING_SNIPPET_CLASSIFICATIONS = Object.freeze(new Set([
  'unrecorded_invalid_date',
  'unrecorded_report_like',
  'unrecorded_suspected_report',
  'pending_no_keyword',
  'pending_review',
  'recorded_partial',
  'recorded_locked',
  'revoked',
]));

export function isPendingSnippetEnabled(env = process.env) {
  return env?.[PENDING_SNIPPET_ENV] === 'true';
}

const ANCHOR_PATTERN = /(补读|读经|已读|完成|\d{1,2}\s*月\s*\d{1,2}\s*日|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[-/.]\d{1,2})/u;

export function maskSnippetText(value) {
  return String(value || '')
    .replace(/[^@\s"'`<>()[\]=,;]+@(?:s\.whatsapp\.net|lid|g\.us)\b/giu, '[redacted-jid]')
    .replace(/\+?\d[\d\s\-./]{5,}\d/gu, '[redacted-phone]');
}

/**
 * 纯函数：为待审条目生成最小片段。classification 不在允许家族、文本为空
 * 时返回 null。片段以关键字/日期锚点为中心截取，总长不超过约 80 字。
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
  let end = Math.min(masked.length, start + PENDING_SNIPPET_MAX_LENGTH);
  start = Math.max(0, end - PENDING_SNIPPET_MAX_LENGTH);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < masked.length ? '…' : '';
  return `${prefix}${masked.slice(start, end)}${suffix}`;
}
