// 读经状态事实链与 reading-status 派生文件共享的输入契约。
// 标识符会进入 SQLite 查询、事件载荷和扁平文件名，因此只接受稳定的 ASCII 安全子集。

export const MAX_READING_STATE_USER_ID_LENGTH = 88;

const SAFE_USER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;
const BUSINESS_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export class ReadingStateInputError extends Error {
  constructor(code, message, { field = null } = {}) {
    super(message);
    this.name = 'ReadingStateInputError';
    this.code = code;
    this.statusCode = 400;
    this.field = field;
  }
}

function invalidUserId(field) {
  return new ReadingStateInputError(
    'INVALID_READING_STATUS_USER_ID',
    '用户编号无效，请刷新页面后重试',
    { field },
  );
}

export function normalizeReadingStateUserId(value, { field = 'userId' } = {}) {
  let userId;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw invalidUserId(field);
    userId = String(value);
  } else if (typeof value === 'string') {
    userId = value;
  } else {
    throw invalidUserId(field);
  }

  if (!userId
    || userId !== userId.trim()
    || userId.length > MAX_READING_STATE_USER_ID_LENGTH
    || CONTROL_CHARACTER_PATTERN.test(userId)
    || userId.includes('/')
    || userId.includes('\\')
    || userId === '.'
    || userId === '..'
    || userId === 'ct_user_'
    || !SAFE_USER_ID_PATTERN.test(userId)) {
    throw invalidUserId(field);
  }

  return userId;
}

export function isReadingStateBusinessDate(value) {
  if (typeof value !== 'string' || value !== value.trim()) return false;
  const match = value.match(BUSINESS_DATE_PATTERN);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2999) return false;

  const candidate = new Date(Date.UTC(year, month - 1, day));
  return candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day;
}

export function normalizeReadingStateBusinessDate(value, { field = 'businessDate' } = {}) {
  if (!isReadingStateBusinessDate(value)) {
    throw new ReadingStateInputError(
      'INVALID_READING_STATUS_DATE',
      `${field} 必须是有效的 YYYY-MM-DD 日期`,
      { field },
    );
  }
  return value;
}

export function normalizeOptionalReadingStateBusinessDate(value, options = {}) {
  if (value === undefined || value === null) return null;
  return normalizeReadingStateBusinessDate(value, options);
}

export default {
  normalizeReadingStateUserId,
  normalizeReadingStateBusinessDate,
  normalizeOptionalReadingStateBusinessDate,
  isReadingStateBusinessDate,
};
