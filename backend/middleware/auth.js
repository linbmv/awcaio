// backend/middleware/auth.js
import { verifyToken } from '../auth/jwt.js';
import { AppError } from '../observability/errors/error-types.js';

export const AUTH_ROLES = Object.freeze({
  ADMIN: 'admin',
  ASSISTANT: 'assistant',
  DIRECTORY_FULL: 'directory_full',
  DIRECTORY_PUBLIC: 'directory_public'
});

const ADMIN_ROLES = [AUTH_ROLES.ADMIN];
const ASSISTANT_ROLES = [AUTH_ROLES.ADMIN, AUTH_ROLES.ASSISTANT];
const DIRECTORY_ROLES = [
  AUTH_ROLES.ADMIN,
  AUTH_ROLES.ASSISTANT,
  AUTH_ROLES.DIRECTORY_FULL,
  AUTH_ROLES.DIRECTORY_PUBLIC
];
const KNOWN_ROLES = [...new Set([...ASSISTANT_ROLES, ...DIRECTORY_ROLES])];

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

function extractTokenFromRequest(req) {
  return extractBearerToken(req) || req.cookies?.accessToken || null;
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

  // JWT 验证
  try {
    const payload = verifyToken(token);
    return normalizePayload(payload);
  } catch {
    throw new AppError({
      message: '认证失效或未登录',
      statusCode: 401,
      code: 'UNAUTHENTICATED'
    });
  }
}

function createRoleGuard(allowedRoles, { allowCookieFallback = true } = {}) {
  return async (req, res, next) => {
    try {
      const token = allowCookieFallback
        ? extractTokenFromRequest(req)
        : extractBearerToken(req);

      const payload = await authenticateToken(token);

      if (!allowedRoles.includes(payload.role)) {
        throw new AppError({
          message: '无权限访问该资源',
          statusCode: 403,
          code: 'FORBIDDEN'
        });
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
export const requireDirectoryAuth = createRoleGuard(DIRECTORY_ROLES);
export const requireKnownAuth = createRoleGuard(KNOWN_ROLES);

export function requireAuthBearer(req, res, next) {
  const guard = createRoleGuard(ASSISTANT_ROLES, {
    allowCookieFallback: false
  });
  return guard(req, res, next);
}
