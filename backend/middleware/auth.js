// backend/middleware/auth.js
import { verifyToken } from '../auth/jwt.js';
import { AppError } from '../observability/errors/error-types.js';

const SIMPLE_ADMIN_TOKENS = [
  process.env.ADMIN_SECRET,
  process.env.APP_PASSWORD
].filter(Boolean);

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

function isSimpleAdminToken(token) {
  return SIMPLE_ADMIN_TOKENS.some(t => t && token === t);
}

function normalizePayload(payload, method = 'jwt') {
  if (!payload) return null;
  return {
    ...payload,
    role: payload.role || 'admin',
    authenticated: true,
    method
  };
}

function authenticateToken(token) {
  if (!token) {
    throw UNAUTHENTICATED_ERROR;
  }

  if (isSimpleAdminToken(token)) {
    return {
      role: 'admin',
      authenticated: true,
      method: 'simple-token'
    };
  }

  try {
    const payload = verifyToken(token);
    return normalizePayload(payload);
  } catch (err) {
    throw new AppError({
      message: '认证失效或未登录',
      statusCode: 401,
      code: 'UNAUTHENTICATED'
    });
  }
}

function createRoleGuard(allowedRoles, { allowCookieFallback = true } = {}) {
  return (req, res, next) => {
    try {
      const token = allowCookieFallback
        ? extractTokenFromRequest(req)
        : extractBearerToken(req);

      const payload = authenticateToken(token);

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

export const requireAdminAuth = createRoleGuard(['admin']);
export const requireAssistantAuth = createRoleGuard(['admin', 'assistant']);

export function requireAuthBearer(req, res, next) {
  const guard = createRoleGuard(['admin', 'assistant'], {
    allowCookieFallback: false
  });
  return guard(req, res, next);
}
