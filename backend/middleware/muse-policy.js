// Muse 独立 Agent API 的最小权限策略；不改变 admin/assistant 路由语义。
export const MUSE_ROLE = 'muse';
export const PROTECTED_SCHEDULE_IDS = Object.freeze(['daily-reading-plan', 'daily-saint-calendar']);
export const RESTRICTED_SCHEDULE_IDS = Object.freeze(['msg-1763146584891', 'msg-1764552411840', 'msg-1776265016857', 'msg-1781081296115']);
export const RESTRICTED_SCHEDULE_ALLOWED_FIELDS = Object.freeze(['template', 'variables', 'enabled']);
export const FLEXIBLE_SCHEDULE_ALLOWED_FIELDS = Object.freeze(['template', 'variables', 'enabled', 'time', 'weekday', 'name']);

const EXACT_GET_PATHS = new Set([
  '/api/auth/session', '/api/whatsapp/status', '/api/statistics', '/api/statistics-preview',
  '/api/group-tabs', '/api/daily-plan', '/api/reading-state/health', '/api/scheduled-messages',
  '/api/admin/devotional-books', '/api/admin/devotional-footnote', '/api/muse/capabilities',
  '/api/muse/users', '/api/muse/statistics/readiness',
]);
const PARAMETERIZED_GET_PATHS = Object.freeze([
  /^\/api\/admin\/devotional-books\/[^/]+$/u,
  /^\/api\/admin\/devotional-books\/[^/]+\/calendar$/u,
]);
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function allowFields(body, fields) {
  return isPlainObject(body) && Object.keys(body).length > 0 && Object.keys(body).every(key => fields.includes(key));
}
function deny(code, reason) { return { allowed: false, code, reason }; }
function allow() { return { allowed: true, code: 'MUSE_ALLOWED', reason: 'Muse 操作符合权限策略' }; }
function normalizeRequest(req) {
  const raw = String(req?.originalUrl || req?.url || '');
  const index = raw.indexOf('?');
  const path = (index >= 0 ? raw.slice(0, index) : raw).replace(/\/+$/u, '') || '/';
  const query = req?.query && Object.keys(req.query).length ? req.query : Object.fromEntries(new URLSearchParams(index >= 0 ? raw.slice(index + 1) : ''));
  return { method: String(req?.method || '').toUpperCase(), pathname: path, query };
}
function validScheduleBody(body, fields) {
  if (!allowFields(body, fields)) return false;
  if (body.template !== undefined && (typeof body.template !== 'string' || body.template.length > 2000)) return false;
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return false;
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 100)) return false;
  if (body.time !== undefined && (typeof body.time !== 'string' || !/^\d{2}:\d{2}$/u.test(body.time))) return false;
  if (body.weekday !== undefined && !((Number.isInteger(body.weekday) && body.weekday >= 0 && body.weekday <= 6) || (typeof body.weekday === 'string' && ['0', '1', '2', '3', '4', '5', '6', '*'].includes(body.weekday)))) return false;
  if (body.variables !== undefined && (!isPlainObject(body.variables) || Object.keys(body.variables).some(key => !['startDate', 'startChapter', 'sentCount', 'meetingDay'].includes(key)))) return false;
  return true;
}
export function isMuseRoleEnabled() { return process.env.MUSE_ROLE_ENABLED === 'true'; }
export function getMuseStatsSendMode() { return process.env.MUSE_STATS_SEND_MODE === 'gated' ? 'gated' : 'off'; }
export function evaluateMuseRequest(req) {
  if (!isMuseRoleEnabled()) return deny('MUSE_ROLE_DISABLED', 'Muse 角色当前未启用');
  const { method, pathname, query } = normalizeRequest(req);
  if (method === 'GET' || method === 'HEAD') return EXACT_GET_PATHS.has(pathname) || PARAMETERIZED_GET_PATHS.some(pattern => pattern.test(pathname))
    ? allow() : deny('MUSE_FORBIDDEN', 'Muse 角色无权访问该接口');
  if (method === 'PUT' && pathname === '/api/admin/devotional-books/active') return isPlainObject(req.body) && allowFields(req.body, ['bookKey']) && typeof req.body.bookKey === 'string' && req.body.bookKey.trim().length > 0 && req.body.bookKey.trim().length <= 64 ? allow() : deny('MUSE_DEVOTIONAL_FIELD_FORBIDDEN', 'bookKey 无效');
  if (method === 'PUT' && pathname === '/api/admin/devotional-footnote') return allowFields(req.body, ['enabled', 'template']) && (req.body.enabled === undefined || typeof req.body.enabled === 'boolean') && (req.body.template === undefined || (typeof req.body.template === 'string' && req.body.template.length <= 500)) ? allow() : deny('MUSE_DEVOTIONAL_FIELD_FORBIDDEN', '脚标字段无效');
  if (method === 'POST' && pathname === '/api/admin/devotional-books/preview') return isPlainObject(req.body) && Object.keys(req.body).length > 0 ? allow() : deny('MUSE_DEVOTIONAL_PREVIEW_FORBIDDEN', '预览参数无效');
  if (method === 'PUT' && pathname === '/api/scheduled-messages') {
    if (Object.keys(query).some(key => key !== 'id')) return deny('MUSE_SCHEDULE_SCOPE_FORBIDDEN', '禁止修改全局模板或广播群组');
    const id = typeof query.id === 'string' ? query.id.trim() : '';
    if (!id) return deny('MUSE_SCHEDULE_BULK_FORBIDDEN', '必须指定单条定时消息 id');
    if (PROTECTED_SCHEDULE_IDS.includes(id)) return deny('MUSE_SCHEDULE_PROTECTED', '内置定时消息不可修改');
    const fields = RESTRICTED_SCHEDULE_IDS.includes(id) ? RESTRICTED_SCHEDULE_ALLOWED_FIELDS : FLEXIBLE_SCHEDULE_ALLOWED_FIELDS;
    return validScheduleBody(req.body, fields) ? allow() : deny('MUSE_SCHEDULE_FIELD_FORBIDDEN', '定时消息字段或类型无效');
  }
  if (method === 'POST' && pathname === '/api/muse/statistics/send') return allow();
  return deny('MUSE_FORBIDDEN', 'Muse 角色无权访问该接口');
}
