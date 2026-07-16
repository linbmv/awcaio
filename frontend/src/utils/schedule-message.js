import {
  TEMPLATE_PLACEHOLDERS,
  findUnknownPlaceholders,
  requiresDailyPlan,
} from './template-placeholders';

export function resolveBroadcastGroupRecipients(groupKey = '', groupsMap = {}) {
  const normalizedKey = typeof groupKey === 'string' ? groupKey.trim() : '';
  if (!normalizedKey || !Array.isArray(groupsMap?.[normalizedKey])) return [];
  return groupsMap[normalizedKey]
    .map(recipient => typeof recipient === 'string' ? recipient.trim() : '')
    .filter(Boolean);
}

export function resolveMessageRecipients(task = {}, groupsMap = {}) {
  const groupKey = typeof task?.broadcastGroup === 'string' ? task.broadcastGroup.trim() : '';
  if (groupKey) return resolveBroadcastGroupRecipients(groupKey, groupsMap);

  if (!Array.isArray(task?.recipients)) return [];
  return task.recipients
    .map(recipient => typeof recipient === 'string' ? recipient.trim() : '')
    .filter(Boolean);
}

export function validateScheduleTemplate(template = '', variables = {}) {
  const normalizedTemplate = typeof template === 'string' ? template.trim() : '';
  if (!normalizedTemplate) {
    return { valid: false, reason: '模板内容不能为空' };
  }

  const unknownPlaceholders = findUnknownPlaceholders(normalizedTemplate);
  if (unknownPlaceholders.length > 0) {
    return {
      valid: false,
      reason: `模板包含未支持的占位符：${unknownPlaceholders.join('、')}`,
    };
  }

  if (requiresDailyPlan(normalizedTemplate) && variables?.includeDailyPlan !== true) {
    return {
      valid: false,
      reason: `模板使用了 ${TEMPLATE_PLACEHOLDERS.READING} 或 ${TEMPLATE_PLACEHOLDERS.SAINT}，请启用 includeDailyPlan`,
    };
  }

  return { valid: true, reason: '' };
}

export function validateScheduleDraft(task = {}, groupsMap = {}) {
  if (typeof task?.name !== 'string' || !task.name.trim()) {
    return { valid: false, reason: '请填写任务名称' };
  }

  const weekdayValid = task.weekday === '*'
    || (Number.isInteger(task.weekday) && task.weekday >= 0 && task.weekday <= 6);
  if (!weekdayValid) {
    return { valid: false, reason: '执行日期必须是每日或周日到周六' };
  }

  const timeMatch = typeof task.time === 'string' && task.time.match(/^(\d{2}):(\d{2})$/);
  if (!timeMatch || Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59) {
    return { valid: false, reason: '执行时间必须是 00:00 到 23:59' };
  }

  const templateValidation = validateScheduleTemplate(task.template, task.variables || {});
  if (!templateValidation.valid) return templateValidation;

  if (resolveMessageRecipients(task, groupsMap).length === 0) {
    return { valid: false, reason: '请至少选择一个有效的接收群组' };
  }

  return { valid: true, reason: '' };
}

