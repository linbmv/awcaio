import {
  findUnknownLocalTemplatePlaceholders,
  findUnknownPlaceholders,
  requiresDailyPlan,
} from './template-placeholders.js';

const MAX_ID_LENGTH = 64;
const MAX_NAME_LENGTH = 120;
const MAX_TEMPLATE_LENGTH = 20_000;
const MAX_TIMEZONE_LENGTH = 100;

const SAFE_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const SAFE_GROUP_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const TIME_REGEX = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ENV_RECIPIENT_REGEX = /^\$\{[A-Z_][A-Z0-9_]*\}$/;
const WHATSAPP_RECIPIENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}@(g\.us|s\.whatsapp\.net|c\.us|lid)$/;
const ALLOWED_MEETING_DAYS = new Set(['一', '二', '三', '四', '五', '六', '日']);

function hasOwn(object, property) {
  return Object.prototype.hasOwnProperty.call(object, property);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function addDetail(details, path, code, message) {
  details.push({ path, code, message });
}

function isValidTimezone(timezone) {
  if (typeof timezone !== 'string' || timezone.length === 0 || timezone.length > MAX_TIMEZONE_LENGTH) {
    return false;
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function isValidISODate(value) {
  if (typeof value !== 'string') return false;
  const match = value.match(ISO_DATE_REGEX);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const candidate = new Date(0);
  candidate.setUTCHours(0, 0, 0, 0);
  candidate.setUTCFullYear(year, month - 1, day);
  return candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day;
}

function validateVariables(variables, { details, path }) {
  if (!isPlainObject(variables)) {
    addDetail(details, path, 'INVALID_VARIABLES', `${path} 必须是普通对象`);
    return false;
  }

  if (hasOwn(variables, 'startDate') && !isValidISODate(variables.startDate)) {
    addDetail(
      details,
      `${path}.startDate`,
      'INVALID_VARIABLE_START_DATE',
      `${path}.startDate 必须是真实的 YYYY-MM-DD 日期`,
    );
  }

  if (
    hasOwn(variables, 'startChapter')
    && !(Number.isSafeInteger(variables.startChapter) && variables.startChapter > 0)
  ) {
    addDetail(
      details,
      `${path}.startChapter`,
      'INVALID_VARIABLE_START_CHAPTER',
      `${path}.startChapter 必须是正安全整数`,
    );
  }

  if (
    hasOwn(variables, 'sentCount')
    && !(Number.isSafeInteger(variables.sentCount) && variables.sentCount >= 0)
  ) {
    addDetail(
      details,
      `${path}.sentCount`,
      'INVALID_VARIABLE_SENT_COUNT',
      `${path}.sentCount 必须是非负安全整数`,
    );
  }

  if (hasOwn(variables, 'meetingDay') && !ALLOWED_MEETING_DAYS.has(variables.meetingDay)) {
    addDetail(
      details,
      `${path}.meetingDay`,
      'INVALID_VARIABLE_MEETING_DAY',
      `${path}.meetingDay 只允许一、二、三、四、五、六、日`,
    );
  }

  return true;
}

function isValidRecipient(recipient, allowEnvPlaceholders) {
  if (typeof recipient !== 'string') return false;
  if (allowEnvPlaceholders && ENV_RECIPIENT_REGEX.test(recipient)) return true;
  return WHATSAPP_RECIPIENT_REGEX.test(recipient);
}

function validateRecipientList(recipients, {
  details,
  path,
  allowEnvPlaceholders,
  requireNonEmpty,
}) {
  if (!Array.isArray(recipients)) {
    addDetail(details, path, 'INVALID_RECIPIENTS', `${path} 必须是数组`);
    return;
  }

  if (requireNonEmpty && recipients.length === 0) {
    addDetail(details, path, 'INVALID_RECIPIENTS', `${path} 解析后不能为空`);
    return;
  }

  let resolvedCount = 0;
  recipients.forEach((recipient, index) => {
    if (isValidRecipient(recipient, allowEnvPlaceholders)) {
      resolvedCount += 1;
      return;
    }

    addDetail(
      details,
      `${path}[${index}]`,
      'INVALID_RECIPIENT',
      `${path}[${index}] 必须是严格 WhatsApp JID/LID${allowEnvPlaceholders ? '或完整环境变量占位符' : ''}`,
    );
  });

  if (requireNonEmpty && recipients.length > 0 && resolvedCount === 0) {
    addDetail(details, path, 'INVALID_RECIPIENTS', `${path} 解析后没有有效接收者`);
  }
}

function validateBroadcastGroupsDefinition(broadcastGroups, {
  details,
  path = 'broadcastGroups',
  allowEnvPlaceholders,
}) {
  if (!isPlainObject(broadcastGroups)) {
    addDetail(details, path, 'INVALID_BROADCAST_GROUPS', `${path} 必须是普通对象`);
    return;
  }

  Object.entries(broadcastGroups).forEach(([groupKey, recipients]) => {
    const groupPath = `${path}.${groupKey}`;
    if (!groupKey || groupKey.length > MAX_ID_LENGTH || !SAFE_GROUP_KEY_REGEX.test(groupKey)) {
      addDetail(details, groupPath, 'INVALID_BROADCAST_GROUP', `广播群组键名「${groupKey}」不安全`);
    }
    validateRecipientList(recipients, {
      details,
      path: groupPath,
      allowEnvPlaceholders,
      requireNonEmpty: false,
    });
  });
}

function validateMessage(message, {
  broadcastGroups,
  allowEnvPlaceholders,
  details,
  path,
}) {
  if (!isPlainObject(message)) {
    addDetail(details, path, 'INVALID_MESSAGE', `${path} 必须是普通对象`);
    return;
  }

  if (
    typeof message.id !== 'string'
    || message.id.length === 0
    || message.id.length > MAX_ID_LENGTH
    || !SAFE_ID_REGEX.test(message.id)
  ) {
    addDetail(details, `${path}.id`, 'INVALID_ID', `${path}.id 必须是长度 1-${MAX_ID_LENGTH} 的安全标识符`);
  }

  if (
    typeof message.name !== 'string'
    || message.name.trim().length === 0
    || message.name.length > MAX_NAME_LENGTH
  ) {
    addDetail(details, `${path}.name`, 'INVALID_NAME', `${path}.name 必须是非空且不超过 ${MAX_NAME_LENGTH} 字符的字符串`);
  }

  if (typeof message.enabled !== 'boolean') {
    addDetail(details, `${path}.enabled`, 'INVALID_ENABLED', `${path}.enabled 必须是布尔值`);
  }

  if (!(message.weekday === '*' || (Number.isInteger(message.weekday) && message.weekday >= 0 && message.weekday <= 6))) {
    addDetail(details, `${path}.weekday`, 'INVALID_WEEKDAY', `${path}.weekday 必须是 * 或 0-6 的整数`);
  }

  if (typeof message.time !== 'string' || !TIME_REGEX.test(message.time)) {
    addDetail(details, `${path}.time`, 'INVALID_TIME', `${path}.time 必须是真实的 HH:MM（00:00-23:59）`);
  }

  if (!isValidTimezone(message.timezone)) {
    addDetail(details, `${path}.timezone`, 'INVALID_TIMEZONE', `${path}.timezone 必须是有效 IANA 时区`);
  }

  if (
    typeof message.template !== 'string'
    || message.template.trim().length === 0
    || message.template.length > MAX_TEMPLATE_LENGTH
  ) {
    addDetail(details, `${path}.template`, 'INVALID_TEMPLATE', `${path}.template 必须是非空且不超过 ${MAX_TEMPLATE_LENGTH} 字符的字符串`);
  } else {
    const unknownPlaceholders = findUnknownPlaceholders(message.template);
    if (unknownPlaceholders.length > 0) {
      addDetail(
        details,
        `${path}.template`,
        'UNKNOWN_PLACEHOLDER',
        `${path}.template 包含未知占位符: ${unknownPlaceholders.join(', ')}`,
      );
    }
  }

  const variablesAreValid = validateVariables(message.variables, {
    details,
    path: `${path}.variables`,
  });
  if (variablesAreValid && requiresDailyPlan(message.template) && message.variables.includeDailyPlan !== true) {
    addDetail(
      details,
      `${path}.variables.includeDailyPlan`,
      'DAILY_PLAN_DISABLED',
      `${path}.template 使用每日内容占位符时 variables.includeDailyPlan 必须为 true`,
    );
  }

  const hasBroadcastGroup = hasOwn(message, 'broadcastGroup') && message.broadcastGroup !== undefined;
  const hasRecipients = hasOwn(message, 'recipients') && message.recipients !== undefined;
  if (Number(hasBroadcastGroup) + Number(hasRecipients) !== 1) {
    addDetail(
      details,
      path,
      'INVALID_DESTINATION',
      `${path} 必须且只能配置 broadcastGroup 或 recipients 其中之一`,
    );
    return;
  }

  if (hasRecipients) {
    validateRecipientList(message.recipients, {
      details,
      path: `${path}.recipients`,
      allowEnvPlaceholders,
      requireNonEmpty: true,
    });
    return;
  }

  if (
    typeof message.broadcastGroup !== 'string'
    || message.broadcastGroup.length === 0
    || message.broadcastGroup.length > MAX_ID_LENGTH
    || !SAFE_GROUP_KEY_REGEX.test(message.broadcastGroup)
  ) {
    addDetail(
      details,
      `${path}.broadcastGroup`,
      'INVALID_BROADCAST_GROUP',
      `${path}.broadcastGroup 必须是安全的非空群组键名`,
    );
    return;
  }

  if (!hasOwn(broadcastGroups, message.broadcastGroup)) {
    addDetail(
      details,
      `${path}.broadcastGroup`,
      'UNKNOWN_BROADCAST_GROUP',
      `共享广播群组不存在: ${message.broadcastGroup}`,
    );
    return;
  }

  const groupRecipients = broadcastGroups[message.broadcastGroup];
  if (!Array.isArray(groupRecipients) || groupRecipients.length === 0) {
    addDetail(
      details,
      `${path}.broadcastGroup`,
      'EMPTY_BROADCAST_GROUP',
      `共享广播群组不能为空: ${message.broadcastGroup}`,
    );
  }
}

function validateLocalTemplate(template, { details, path }) {
  if (!isPlainObject(template)) {
    addDetail(details, path, 'INVALID_TEMPLATE_LIBRARY_ITEM', `${path} 必须是普通对象`);
    return;
  }

  if (
    typeof template.id !== 'string'
    || template.id.length === 0
    || template.id.length > MAX_ID_LENGTH
    || !SAFE_ID_REGEX.test(template.id)
  ) {
    addDetail(details, `${path}.id`, 'INVALID_TEMPLATE_ID', `${path}.id 必须是安全的非空标识符`);
  }

  if (
    typeof template.name !== 'string'
    || template.name.trim().length === 0
    || template.name.length > MAX_NAME_LENGTH
  ) {
    addDetail(details, `${path}.name`, 'INVALID_TEMPLATE_NAME', `${path}.name 必须是非空模板名称`);
  }

  const content = typeof template.content === 'string'
    ? template.content
    : template.template;
  if (
    typeof content !== 'string'
    || content.trim().length === 0
    || content.length > MAX_TEMPLATE_LENGTH
  ) {
    addDetail(details, `${path}.content`, 'INVALID_TEMPLATE_CONTENT', `${path}.content 必须是有效模板正文`);
    return;
  }

  const unknownPlaceholders = findUnknownLocalTemplatePlaceholders(content);
  if (unknownPlaceholders.length > 0) {
    addDetail(
      details,
      `${path}.content`,
      'UNKNOWN_LOCAL_TEMPLATE_PLACEHOLDER',
      `${path}.content 包含模板库不支持的占位符: ${unknownPlaceholders.join(', ')}`,
    );
  }

  const requiresWeeklySchedule = /\{(?:BOOK|CHAPTER)\}/.test(content);
  if (template.weeklySchedule === undefined) {
    if (requiresWeeklySchedule) {
      addDetail(
        details,
        `${path}.weeklySchedule`,
        'INVALID_WEEKLY_SCHEDULE',
        `${path}.weeklySchedule 必须覆盖周日到周六，才能渲染 {BOOK}/{CHAPTER}`,
      );
    }
    return;
  }

  if (!Array.isArray(template.weeklySchedule)) {
    addDetail(details, `${path}.weeklySchedule`, 'INVALID_WEEKLY_SCHEDULE', `${path}.weeklySchedule 必须是数组`);
    return;
  }

  const days = new Set();
  template.weeklySchedule.forEach((entry, index) => {
    const entryPath = `${path}.weeklySchedule[${index}]`;
    if (!isPlainObject(entry)) {
      addDetail(details, entryPath, 'INVALID_WEEKLY_SCHEDULE_ENTRY', `${entryPath} 必须是普通对象`);
      return;
    }
    if (!Number.isInteger(entry.day) || entry.day < 0 || entry.day > 6 || days.has(entry.day)) {
      addDetail(details, `${entryPath}.day`, 'INVALID_WEEKLY_SCHEDULE_DAY', `${entryPath}.day 必须是未重复的 0-6 整数`);
    } else {
      days.add(entry.day);
    }
    if (typeof entry.book !== 'string' || !entry.book.trim()) {
      addDetail(details, `${entryPath}.book`, 'INVALID_WEEKLY_SCHEDULE_BOOK', `${entryPath}.book 必须是非空字符串`);
    }
    if (!(Number.isInteger(entry.chapter) && entry.chapter > 0)) {
      addDetail(details, `${entryPath}.chapter`, 'INVALID_WEEKLY_SCHEDULE_CHAPTER', `${entryPath}.chapter 必须是正整数`);
    }
  });

  if (requiresWeeklySchedule && days.size !== 7) {
    addDetail(
      details,
      `${path}.weeklySchedule`,
      'INVALID_WEEKLY_SCHEDULE',
      `${path}.weeklySchedule 必须完整覆盖 0-6 七天`,
    );
  }
}

function throwIfInvalid(details) {
  if (details.length > 0) {
    throw new ScheduleDefinitionError('定时消息配置校验失败', details);
  }
}

export class ScheduleDefinitionError extends Error {
  constructor(message = '定时消息配置校验失败', details = []) {
    if (Array.isArray(message)) {
      details = message;
      message = '定时消息配置校验失败';
    }
    const normalizedDetails = Array.isArray(details) ? details : [];
    const summary = normalizedDetails
      .slice(0, 3)
      .map(detail => detail?.message)
      .filter(Boolean)
      .join('；');
    const remaining = normalizedDetails.length > 3
      ? `；另有 ${normalizedDetails.length - 3} 项错误`
      : '';
    super(summary ? `${message}: ${summary}${remaining}` : message);
    this.name = 'ScheduleDefinitionError';
    this.code = 'SCHEDULE_VALIDATION_FAILED';
    this.statusCode = 422;
    this.details = normalizedDetails;
  }
}

export function validateScheduledMessageVariables(variables, {
  path = 'variables',
} = {}) {
  const details = [];
  validateVariables(variables, { details, path });
  throwIfInvalid(details);
  return variables;
}

export function validateScheduledMessageDefinition(message, {
  broadcastGroups = {},
  allowEnvPlaceholders = false,
} = {}) {
  const details = [];
  validateBroadcastGroupsDefinition(broadcastGroups, {
    details,
    allowEnvPlaceholders,
  });
  validateMessage(message, {
    broadcastGroups: isPlainObject(broadcastGroups) ? broadcastGroups : {},
    allowEnvPlaceholders,
    details,
    path: 'message',
  });
  throwIfInvalid(details);
  return message;
}

export function validateScheduledMessagesConfig(config, {
  allowEnvPlaceholders = false,
} = {}) {
  const details = [];
  if (!isPlainObject(config)) {
    throw new ScheduleDefinitionError('定时消息配置校验失败', [{
      path: 'config',
      code: 'INVALID_CONFIG',
      message: 'config 必须是普通对象',
    }]);
  }

  const broadcastGroups = config.broadcastGroups === undefined ? {} : config.broadcastGroups;
  validateBroadcastGroupsDefinition(broadcastGroups, {
    details,
    allowEnvPlaceholders,
  });

  if (config.templates !== undefined) {
    if (!Array.isArray(config.templates)) {
      addDetail(details, 'templates', 'INVALID_TEMPLATES', 'templates 存在时必须是数组');
    } else {
      const templateIds = new Set();
      config.templates.forEach((template, index) => {
        validateLocalTemplate(template, { details, path: `templates[${index}]` });
        if (typeof template?.id !== 'string') return;
        if (templateIds.has(template.id)) {
          addDetail(
            details,
            `templates[${index}].id`,
            'DUPLICATE_TEMPLATE_ID',
            `模板 ID 重复: ${template.id}`,
          );
        }
        templateIds.add(template.id);
      });
    }
  }

  if (!Array.isArray(config.messages)) {
    addDetail(details, 'messages', 'INVALID_MESSAGES', 'messages 必须是数组');
    throwIfInvalid(details);
    return config;
  }

  const seenIds = new Map();
  config.messages.forEach((message, index) => {
    const messagePath = `messages[${index}]`;
    validateMessage(message, {
      broadcastGroups: isPlainObject(broadcastGroups) ? broadcastGroups : {},
      allowEnvPlaceholders,
      details,
      path: messagePath,
    });

    if (typeof message?.id !== 'string') return;
    if (seenIds.has(message.id)) {
      addDetail(
        details,
        `${messagePath}.id`,
        'DUPLICATE_ID',
        `${messagePath}.id 与 ${seenIds.get(message.id)} 重复: ${message.id}`,
      );
    } else {
      seenIds.set(message.id, `${messagePath}.id`);
    }
  });

  throwIfInvalid(details);
  return config;
}

export default {
  ScheduleDefinitionError,
  validateScheduledMessageVariables,
  validateScheduledMessageDefinition,
  validateScheduledMessagesConfig,
};
