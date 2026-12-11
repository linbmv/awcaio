// backend/middleware/auth.js
import { verifyAccessToken } from '../auth/jwt.js';
import { AppError } from '../observability/errors/error-types.js';
// [MUSE-ROLE] BEGIN: Muse 使用独立白名单策略
import { evaluateMuseRequest, MUSE_ROLE } from './muse-policy.js';
// [MUSE-ROLE] END

export const AUTH_ROLES = Object.freeze({
  ADMIN: 'admin',
  ASSISTANT: 'assistant',
  // [MUSE-ROLE] 不将 Muse 并入管理员或助理权限集合。
  MUSE: MUSE_ROLE
});

const ADMIN_ROLES = [AUTH_ROLES.ADMIN];
const ASSISTANT_ROLES = [AUTH_ROLES.ADMIN, AUTH_ROLES.ASSISTANT];
const KNOWN_ROLES = ASSISTANT_ROLES;
const API_TOKEN_READ_METHODS = new Set(['GET', 'HEAD']);
const API_TOKEN_PERMISSIONS = new Set(['read', 'write']);

const UNAUTHENTICATED_ERROR = new AppError({
  message: '未登录',
  statusCode: 401,
  code: 'UNAUTHENTICATED'
});

function extractBearerToken(req) {
  const authHeader = req.headers['authorization'];
  return authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.substring(7)
    : null;
}

function normalizePayload(payload, method = 'jwt') {
  if (!payload) return null;
  if (!payload.role) {
    throw new AppError({
      message: '缺少角色信息',
      statusCode: 401,
      code: 'MISSING_ROLE'
    });
  }
  return {
    ...payload,
    authenticated: true,
    method
  };
}

async function authenticateToken(token) {
  if (!token) {
    throw UNAUTHENTICATED_ERROR;
  }

  // 检查是否是设备 Token
  if (token.startsWith('dev_')) {
    const { verifyDeviceToken } = await import('../routes/device-manager.js');
    const deviceData = await verifyDeviceToken(token);
    if (deviceData) {
      return normalizePayload(deviceData, 'device-token');
    }
  }

  // 检查是否是永久 API Token
  if (token.startsWith('awc_')) {
    const { verifyApiToken } = await import('../routes/api-token.js');
    const apiTokenData = await verifyApiToken(token);
    if (apiTokenData) {
      return normalizePayload(apiTokenData, 'api-token');
    }
  }

  // JWT 验证（仅接受 access token，拒绝 refresh token 冒用）
  try {
    const payload = verifyAccessToken(token);
    return normalizePayload(payload);
  } catch {
    throw new AppError({
      message: '认证失效或未登录',
      statusCode: 401,
      code: 'UNAUTHENTICATED'
    });
  }
}

function createRoleGuard(allowedRoles) {
  return async (req, res, next) => {
    try {
      const token = extractBearerToken(req);

      const payload = await authenticateToken(token);

      // [MUSE-ROLE] BEGIN: Muse 仅接受专用 API Token 并执行策略白名单
      if (payload.role === AUTH_ROLES.MUSE) {
        if (payload.method !== 'api-token') {
          throw new AppError({
            message: 'Muse 角色仅允许通过专用 API Token 访问',
            statusCode: 403,
            code: 'MUSE_TOKEN_ONLY'
          });
        }
        const decision = evaluateMuseRequest(req, payload);
        if (!decision.allowed) {
          throw new AppError({
            message: decision.reason,
            statusCode: 403,
            code: decision.code || 'MUSE_FORBIDDEN'
          });
        }
      } else if (!allowedRoles.includes(payload.role)) {
        throw new AppError({
          message: '无权限访问该资源',
          statusCode: 403,
          code: 'FORBIDDEN'
        });
      }
      // [MUSE-ROLE] END

      if (payload.method === 'api-token') {
        const requiredPermission = API_TOKEN_READ_METHODS.has(String(req.method || '').toUpperCase())
          ? 'read'
          : 'write';
        const permissionsValid = Array.isArray(payload.permissions)
          && payload.permissions.length > 0
          && payload.permissions.every(permission => API_TOKEN_PERMISSIONS.has(permission));
        if (!permissionsValid || !payload.permissions.includes(requiredPermission)) {
          throw new AppError({
            message: `API Token 缺少 ${requiredPermission} 权限`,
            statusCode: 403,
            code: 'INSUFFICIENT_SCOPE'
          });
        }
      }

      req.admin = payload;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export const requireAdminAuth = createRoleGuard(ADMIN_ROLES);
export const requireAssistantAuth = createRoleGuard(ASSISTANT_ROLES);
export const requireKnownAuth = createRoleGuard(KNOWN_ROLES);

export function requireAuthBearer(req, res, next) {
  const guard = createRoleGuard(ASSISTANT_ROLES);
  return guard(req, res, next);
}
