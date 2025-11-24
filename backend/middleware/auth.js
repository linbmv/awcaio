// backend/middleware/auth.js
import { verifyToken } from '../auth/jwt.js';
import { AppError } from '../observability/errors/error-types.js';

export function requireAdminAuth(req, res, next) {
  try {
    // 优先检查Bearer token，其次检查cookie
    let token = null;

    // 检查Authorization header中的Bearer token
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    } else {
      // 回退到cookie
      token = req.cookies?.accessToken;
    }

    // 为了兼容旧系统，如果没有JWT token，则检查简单的token匹配
    if (!token) {
      const adminTokens = [
        process.env.ADMIN_SECRET,
        process.env.APP_PASSWORD
      ].filter(Boolean);

      const header = req.headers['authorization'];
      if (header && adminTokens.some(t => header === `Bearer ${t}`)) {
        // 简单token认证通过，创建一个基本的payload
        req.admin = { authenticated: true, method: 'simple' };
        return next();
      }

      throw new AppError({
        message: '未登录',
        statusCode: 401,
        code: 'UNAUTHENTICATED'
      });
    }

    // 如果是简单token（非JWT格式），直接通过
    if (token === process.env.ADMIN_SECRET || token === process.env.APP_PASSWORD) {
      req.admin = { authenticated: true, method: 'simple' };
      return next();
    }

    // 尝试验证JWT token
    const payload = verifyToken(token);
    req.admin = payload;
    next();
  } catch (err) {
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      next(new AppError({
        message: '认证失效或未登录',
        statusCode: 401,
        code: 'UNAUTHENTICATED'
      }));
    } else {
      next(err);
    }
  }
}

// 可选：支持 Bearer token 的兼容中间件
export function requireAuthBearer(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.substring(7)
      : null;

    if (!token) {
      throw new AppError({
        message: '缺少 Authorization 头',
        statusCode: 401,
        code: 'UNAUTHENTICATED'
      });
    }

    const payload = verifyToken(token);
    req.admin = payload;
    next();
  } catch (err) {
    next(new AppError({
      message: '认证失败',
      statusCode: 401,
      code: 'UNAUTHENTICATED'
    }));
  }
}