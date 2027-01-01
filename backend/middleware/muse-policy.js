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
  '/api/muse/users', '/api/muse/statistics/readiness', '/api/muse/daily-message/status',
]);
const PARAMETERIZED_GET_PATHS = Object.freeze([
  /^\/api\/admin\/devotional-books\/[^/]+$/u,
  /^\/api\/admin\/devotional-books\/[^/]+\/calendar$/u,
]);
const GROUP_RE = /^[^@\s|]+@g\.us$/u;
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
  const pathname = (index >= 0 ? raw.slice(0, index) : raw).replace(/\/+$/u, '') || '/';
  const query = req?.query && Object.keys(req.query).length ? req.query : Object.fromEntries(new URLSearchParams(index >= 0 ? raw.slice(index + 1) : ''));
  return { method: String(req?.method || '').toUpperCase(), pathname, query };
}
export function getMuseAllowedGroupIds(actor) {
  return Array.isArray(actor?.scope?.allowedGroupIds) ? actor.scope.allowedGroupIds : null;
}
export function isMuseGroupAllowed(actor, groupId) {
  const allowed = getMuseAllowedGroupIds(actor);
  return GROUP_RE.test(String(groupId || '')) && (!allowed || allowed.includes(groupId));
}
export function hasMuseCapability(actor, flag, defaultWhenUnscoped = false) {
  if (!actor?.scope) return defaultWhenUnscoped;
  return actor.scope[flag] === true;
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
export function evaluateMuseRequest(req, actor = null) {
  if (!isMuseRoleEnabled()) return deny('MUSE_ROLE_DISABLED', 'Muse 角色当前未启用');
  const { method, pathname, query } = normalizeRequest(req);
  const scoped = Boolean(getMuseAllowedGroupIds(actor));
  if (pathname.startsWith('/api/admin/muse-onboarding-requests') || pathname.startsWith('/api/users')) return deny('MUSE_FORBIDDEN', 'Muse 角色无权访问该接口');
  if (scoped && (pathname === '/api/statistics' || pathname === '/api/group-tabs')) return deny('MUSE_GROUP_SCOPE_FORBIDDEN', '此接口包含跨群信息');
  if (scoped && pathname === '/api/statistics-preview' && !isMuseGroupAllowed(actor, query.groupId)) return deny('MUSE_GROUP_SCOPE_FORBIDDEN', '群组超出 Token 范围');
  if (scoped && pathname === '/api/muse/users' && query.groupId && !isMuseGroupAllowed(actor, query.groupId)) return deny('MUSE_GROUP_SCOPE_FORBIDDEN', '群组超出 Token 范围');
  if (scoped && pathname === '/api/muse/statistics/readiness' && !isMuseGroupAllowed(actor, query.groupId)) return deny('MUSE_GROUP_SCOPE_FORBIDDEN', '群组超出 Token 范围');
  if (scoped && pathname.startsWith('/api/admin/devotional-') && !hasMuseCapability(actor, 'allowDevotionalWrite', false)) return deny('MUSE_FORBIDDEN', '属灵书籍接口未授权');
  if (scoped && pathname === '/api/scheduled-messages' && !hasMuseCapability(actor, 'allowScheduleWrite', false)) return deny('MUSE_FORBIDDEN', '定时消息接口未授权');
  if (pathname === '/api/muse/daily-message/status' && method === 'GET') return !scoped && hasMuseCapability(actor, 'allowDailyResend', true) ? allow() : deny('MUSE_DAILY_RESEND_FORBIDDEN', '每日消息补发仅总控 Muse 可用');
  if (pathname === '/api/muse/daily-message/resend' && method === 'POST') {
    const body = req.body || {};
    const valid = !scoped && hasMuseCapability(actor, 'allowDailyResend', true) && isPlainObject(body)
      && Object.keys(body).every(key => ['id', 'reason'].includes(key))
      && PROTECTED_SCHEDULE_IDS.includes(body.id)
      && (body.reason === undefined || (typeof body.reason === 'string' && body.reason.length <= 200));
    return valid ? allow() : deny('MUSE_DAILY_RESEND_FORBIDDEN', '每日消息补发仅限总控 Muse 且只能补发两个核心任务');
  }
  if (pathname === '/api/muse/logs' && method === 'GET') {
    return !scoped && hasMuseCapability(actor, 'allowLogsRead')
      ? allow()
      : deny('MUSE_LOGS_FORBIDDEN', '运行日志仅总控 Muse 可查看');
  }
  if (pathname === '/api/muse/whatsapp/reconnect' && method === 'POST') {
    const body = req.body ?? {};
    const valid = !scoped && hasMuseCapability(actor, 'allowWhatsAppReconnect')
      && isPlainObject(body)
      && Object.keys(body).every(key => key === 'reason')
      && (body.reason === undefined || (typeof body.reason === 'string' && body.reason.length <= 200));
    return valid ? allow() : deny('MUSE_WHATSAPP_RECONNECT_FORBIDDEN', 'WhatsApp 重连仅总控 Muse 可用或参数无效');
  }
  const onboardingReviewMatch = pathname.match(/^\/api\/muse\/onboarding-requests\/([^/]+)\/(approve|reject)$/u);
  if (onboardingReviewMatch && method === 'POST') {
    const [, requestId, action] = onboardingReviewMatch;
    const body = req.body ?? {};
    const validBody = action === 'approve'
      ? isPlainObject(body) && Object.keys(body).length === 0
      : isPlainObject(body)
        && Object.keys(body).every(key => key === 'reason')
        && (body.reason === undefined || (typeof body.reason === 'string' && body.reason.length <= 200));
    const valid = requestId !== '.' && requestId !== '..'
      && !scoped && hasMuseCapability(actor, 'allowOnboardingReview') && validBody;
    return valid ? allow() : deny('MUSE_ONBOARDING_REVIEW_FORBIDDEN', '新成员入群审批仅总控 Muse 可用或参数无效');
  }
  if (pathname === '/api/muse/groups' && method === 'GET') return allow();
  if (pathname === '/api/muse/diagnostics' && method === 'GET') return hasMuseCapability(actor, 'allowDiagnostics') && isMuseGroupAllowed(actor, query.groupId) ? allow() : deny('MUSE_FORBIDDEN', '排错接口未授权或群组超范围');
  if ((pathname === '/api/muse/report-events' || pathname === '/api/muse/message-events') && method === 'GET') {
    if (!hasMuseCapability(actor, 'allowDiagnostics')) {
      return deny(
        pathname === '/api/muse/message-events' ? 'MUSE_MESSAGE_EVENTS_FORBIDDEN' : 'MUSE_REPORT_EVENTS_FORBIDDEN',
        '汇报事件接口未授权',
      );
    }
    const groupId = typeof query.groupId === 'string' ? query.groupId.trim() : '';
    if (GROUP_RE.test(groupId) && !isMuseGroupAllowed(actor, groupId)) {
      return deny('MUSE_GROUP_SCOPE_FORBIDDEN', '群组超出 Token 范围');
    }
    return allow();
  }
  if (pathname === '/api/muse/reading-state' && method === 'POST') {
    const body = req.body || {};
    const allowedKeys = ['userId', 'action', 'payload', 'reason'];
    const valid = hasMuseCapability(actor, 'allowReadingStateWrite') && isPlainObject(body)
      && Object.keys(body).every(key => allowedKeys.includes(key))
      && typeof body.userId === 'string' && body.userId.trim().length > 0 && body.userId.length <= 128
      && ['mark_read', 'set_unread_days', 'freeze_user', 'unfreeze_user'].includes(body.action)
      && (body.payload === undefined || isPlainObject(body.payload))
      && (body.reason === undefined || (typeof body.reason === 'string' && body.reason.length <= 200));
    return valid ? allow() : deny('MUSE_READING_STATE_FORBIDDEN', '读经状态变更请求无效或未授权');
  }
  if (pathname === '/api/muse/message-events/dispositions' && method === 'POST') {
    const body = req.body || {};
    const allowedKeys = [
      'groupId', 'date', 'eventId', 'userId', 'action', 'payload',
      'correctionDays', 'formulaText', 'formula', 'reason', 'approvalBasis',
      'approvalNote', 'registerOnly', 'dispositionType', 'memberConfirmation',
      'linkedDispositionId', 'unresolvedMemberRef',
    ];
    const valid = hasMuseCapability(actor, 'allowReadingStateWrite') && isPlainObject(body)
      && Object.keys(body).every(key => allowedKeys.includes(key))
      && isMuseGroupAllowed(actor, body.groupId)
      && typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(body.date)
      && typeof body.eventId === 'string' && /^msg:[a-f0-9]{16}$/u.test(body.eventId)
      && (body.userId === undefined || body.userId === null
        || (typeof body.userId === 'string' && body.userId.trim().length > 0 && body.userId.length <= 128))
      && (body.action === undefined || body.action === null
        || ['mark_read', 'set_unread_days', 'freeze_user', 'unfreeze_user'].includes(body.action))
      && (body.payload === undefined || isPlainObject(body.payload))
      && (body.correctionDays === undefined || body.correctionDays === null
        || (Number.isInteger(body.correctionDays) && body.correctionDays >= 0 && body.correctionDays <= 30))
      && (body.formulaText === undefined || body.formulaText === null
        || (typeof body.formulaText === 'string' && body.formulaText.length <= 100))
      && typeof body.reason === 'string' && body.reason.trim().length > 0 && body.reason.length <= 200
      && ['standing_authorization', 'admin_approved', 'designated_handler'].includes(body.approvalBasis)
      && (body.approvalNote === undefined || body.approvalNote === null
        || (typeof body.approvalNote === 'string' && body.approvalNote.length <= 200))
      && (body.formula === undefined || body.formula === null || isPlainObject(body.formula))
      && (body.memberConfirmation === undefined || typeof body.memberConfirmation === 'boolean')
      && (body.linkedDispositionId === undefined || body.linkedDispositionId === null
        || (typeof body.linkedDispositionId === 'string'
          && body.linkedDispositionId.trim().length > 0
          && body.linkedDispositionId.length <= 128))
      && (body.unresolvedMemberRef === undefined || body.unresolvedMemberRef === null
        || (typeof body.unresolvedMemberRef === 'string'
          && /^[a-f0-9]{16}$/u.test(body.unresolvedMemberRef)))
      && (body.registerOnly === undefined || typeof body.registerOnly === 'boolean')
      && (body.dispositionType === undefined || body.dispositionType === null
        || ['corrected', 'dismissed', 'no_action', 'registered'].includes(body.dispositionType));
    return valid ? allow() : deny('MUSE_DISPOSITION_FORBIDDEN', '未入账处置请求无效或未授权');
  }
  if (pathname === '/api/muse/onboarding-requests' && method === 'GET') {
    return hasMuseCapability(actor, 'allowOnboardingProposal') || hasMuseCapability(actor, 'allowOnboardingReview')
      ? allow()
      : deny('MUSE_ONBOARDING_FORBIDDEN', '新增用户申请未授权');
  }
  if (pathname === '/api/muse/onboarding-requests' && method === 'POST') {
    if (!hasMuseCapability(actor, 'allowOnboardingProposal')) return deny('MUSE_ONBOARDING_FORBIDDEN', '新增用户申请未授权');
    const body = req.body || {};
    const keys = ['groupId', 'name', 'phone', 'whatsappJid', 'whatsappLid', 'note'];
    const valid = isPlainObject(body) && Object.keys(body).every(key => keys.includes(key))
      && isMuseGroupAllowed(actor, body.groupId) && typeof body.name === 'string' && body.name.trim().length > 0 && body.name.length <= 60;
    return valid ? allow() : deny('MUSE_ONBOARDING_INVALID', '新增用户申请字段无效或群组超范围');
  }
  if (method === 'GET' || method === 'HEAD') {
    return EXACT_GET_PATHS.has(pathname) || PARAMETERIZED_GET_PATHS.some(pattern => pattern.test(pathname)) ? allow() : deny('MUSE_FORBIDDEN', 'Muse 角色无权访问该接口');
  }
  if (method === 'PUT' && /^\/api\/muse\/devotional-books\/[^/]+\/content$/u.test(pathname)) {
    return !scoped && hasMuseCapability(actor, 'allowDevotionalWrite', true)
      ? allow()
      : deny('MUSE_DEVOTIONAL_IMPORT_FORBIDDEN', '属灵书籍内容导入未授权');
  }
  if (method === 'PUT' && pathname === '/api/admin/devotional-books/active') {
    if (!hasMuseCapability(actor, 'allowDevotionalWrite', true)) return deny('MUSE_FORBIDDEN', '属灵书籍接口未授权');
    return isPlainObject(req.body) && allowFields(req.body, ['bookKey']) && typeof req.body.bookKey === 'string' && req.body.bookKey.trim().length > 0 && req.body.bookKey.trim().length <= 64 ? allow() : deny('MUSE_DEVOTIONAL_FIELD_FORBIDDEN', 'bookKey 无效');
  }
  if (method === 'PUT' && pathname === '/api/admin/devotional-footnote') {
    if (!hasMuseCapability(actor, 'allowDevotionalWrite', true)) return deny('MUSE_FORBIDDEN', '属灵书籍接口未授权');
    return allowFields(req.body, ['enabled', 'template']) && (req.body.enabled === undefined || typeof req.body.enabled === 'boolean') && (req.body.template === undefined || (typeof req.body.template === 'string' && req.body.template.length <= 500)) ? allow() : deny('MUSE_DEVOTIONAL_FIELD_FORBIDDEN', '脚标字段无效');
  }
  if (method === 'POST' && pathname === '/api/admin/devotional-books/preview') {
    if (!hasMuseCapability(actor, 'allowDevotionalWrite', true)) return deny('MUSE_FORBIDDEN', '属灵书籍接口未授权');
    return isPlainObject(req.body) && Object.keys(req.body).length > 0 ? allow() : deny('MUSE_DEVOTIONAL_PREVIEW_FORBIDDEN', '预览参数无效');
  }
  if (method === 'PUT' && pathname === '/api/scheduled-messages') {
    if (!hasMuseCapability(actor, 'allowScheduleWrite', true)) return deny('MUSE_FORBIDDEN', '定时消息修改未授权');
    if (Object.keys(query).some(key => key !== 'id')) return deny('MUSE_SCHEDULE_SCOPE_FORBIDDEN', '禁止修改全局模板或广播群组');
    const id = typeof query.id === 'string' ? query.id.trim() : '';
    if (!id) return deny('MUSE_SCHEDULE_BULK_FORBIDDEN', '必须指定单条定时消息 id');
    if (PROTECTED_SCHEDULE_IDS.includes(id)) return deny('MUSE_SCHEDULE_PROTECTED', '内置定时消息不可修改');
    const fields = RESTRICTED_SCHEDULE_IDS.includes(id) ? RESTRICTED_SCHEDULE_ALLOWED_FIELDS : FLEXIBLE_SCHEDULE_ALLOWED_FIELDS;
    return validScheduleBody(req.body, fields) ? allow() : deny('MUSE_SCHEDULE_FIELD_FORBIDDEN', '定时消息字段或类型无效');
  }
  if (method === 'POST' && pathname === '/api/muse/statistics/send') {
    if (!isMuseGroupAllowed(actor, req.body?.groupId)) return deny('MUSE_GROUP_SCOPE_FORBIDDEN', '群组超出 Token 范围');
    return allow();
  }
  return deny('MUSE_FORBIDDEN', 'Muse 角色无权访问该接口');
}
