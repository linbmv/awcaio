// 统一时间戳规范化工具，从 4 处重复实现中提取

/**
 * 将任意时间戳格式转换为毫秒级 Unix 时间戳
 * @param {*} input - 数字、数字字符串、Date 对象或日期字符串
 * @returns {number|null} 毫秒级时间戳，无法解析时返回 null
 */
export function normalizeTimestamp(input) {
  if (input === null || input === undefined || input === '') return null;
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  if (typeof input === 'string') {
    const direct = Number(input);
    if (Number.isFinite(direct)) return direct;
  }
  const date = new Date(input);
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}
