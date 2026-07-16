/**
 * 消息模板占位符规范（前端镜像）。
 *
 * 与 backend/domain/scheduling/template-placeholders.js 保持同步；
 * 后端是权威定义，前端引用方仅用本文件以避免跨工程目录 import。
 * 修改任一占位符时必须同步两份文件。
 */

export const TEMPLATE_PLACEHOLDER_REGEX = /\{[A-Za-z][A-Za-z0-9_]*\}|\$\{[A-Za-z][A-Za-z0-9_]*\}/g;

export const TEMPLATE_PLACEHOLDERS = Object.freeze({
  DATE: '{DATE}',
  WEEKDAY: '{WEEKDAY}',
  CHAPTER: '{CHAPTER}',
  YEAR: '{YEAR}',
  YEAR_LOWER: '{year}',
  YEAR_CAPITAL: '{Year}',
  YEAR_DOLLAR: '${YEAR}',
  READING: '{READING}',
  SAINT: '{SAINT}',
  // 仅由模板库结合 weeklySchedule 在浏览器内渲染；定时任务不接受该变量。
  BOOK: '{BOOK}',
});

export const SCHEDULE_TEMPLATE_PLACEHOLDERS = Object.freeze(new Set([
  TEMPLATE_PLACEHOLDERS.DATE,
  TEMPLATE_PLACEHOLDERS.WEEKDAY,
  TEMPLATE_PLACEHOLDERS.CHAPTER,
  TEMPLATE_PLACEHOLDERS.YEAR,
  TEMPLATE_PLACEHOLDERS.YEAR_LOWER,
  TEMPLATE_PLACEHOLDERS.YEAR_CAPITAL,
  TEMPLATE_PLACEHOLDERS.YEAR_DOLLAR,
  TEMPLATE_PLACEHOLDERS.READING,
  TEMPLATE_PLACEHOLDERS.SAINT,
]));

export const LOCAL_TEMPLATE_PLACEHOLDERS = Object.freeze(new Set([
  TEMPLATE_PLACEHOLDERS.DATE,
  TEMPLATE_PLACEHOLDERS.WEEKDAY,
  TEMPLATE_PLACEHOLDERS.CHAPTER,
  TEMPLATE_PLACEHOLDERS.YEAR,
  TEMPLATE_PLACEHOLDERS.YEAR_LOWER,
  TEMPLATE_PLACEHOLDERS.YEAR_CAPITAL,
  TEMPLATE_PLACEHOLDERS.YEAR_DOLLAR,
  TEMPLATE_PLACEHOLDERS.BOOK,
]));

// 兼容既有引用；其语义明确等同于服务端定时模板集合。
export const ALLOWED_PLACEHOLDERS = SCHEDULE_TEMPLATE_PLACEHOLDERS;

export const DAILY_PLAN_PLACEHOLDERS = Object.freeze(new Set([
  TEMPLATE_PLACEHOLDERS.READING,
  TEMPLATE_PLACEHOLDERS.SAINT,
]));

export function requiresDailyPlan(template = '') {
  const text = String(template || '');
  return text.includes(TEMPLATE_PLACEHOLDERS.READING) || text.includes(TEMPLATE_PLACEHOLDERS.SAINT);
}

export function extractPlaceholders(template = '') {
  return [...new Set(String(template || '').match(TEMPLATE_PLACEHOLDER_REGEX) || [])];
}

export function findUnknownPlaceholders(template = '') {
  return extractPlaceholders(template)
    .filter(placeholder => !SCHEDULE_TEMPLATE_PLACEHOLDERS.has(placeholder));
}

export function findUnknownLocalTemplatePlaceholders(template = '') {
  return extractPlaceholders(template)
    .filter(placeholder => !LOCAL_TEMPLATE_PLACEHOLDERS.has(placeholder));
}

export function normalizeTemplatePlaceholders(content = '') {
  return String(content || '').replace(
    /\{([A-Za-z][A-Za-z0-9_]*)\}/g,
    (_, key) => `{${key.toUpperCase()}}`,
  );
}

export default {
  TEMPLATE_PLACEHOLDER_REGEX,
  TEMPLATE_PLACEHOLDERS,
  SCHEDULE_TEMPLATE_PLACEHOLDERS,
  LOCAL_TEMPLATE_PLACEHOLDERS,
  ALLOWED_PLACEHOLDERS,
  DAILY_PLAN_PLACEHOLDERS,
  requiresDailyPlan,
  extractPlaceholders,
  findUnknownPlaceholders,
  findUnknownLocalTemplatePlaceholders,
  normalizeTemplatePlaceholders,
};
