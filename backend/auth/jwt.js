// backend/auth/jwt.js - JWT 认证模块
import jwt from 'jsonwebtoken';

if (!process.env.JWT_SECRET) {
  console.error('❌ 致命错误：未设置 JWT_SECRET 环境变量');
  process.exit(1);
}

const JWT_SECRET = process.env.JWT_SECRET;
const ACCESS_TOKEN_TTL = process.env.JWT_ACCESS_TTL || '15m';
const REFRESH_TOKEN_TTL = process.env.JWT_REFRESH_TTL || '7d';
// 固定签名算法，防御算法混淆攻击（如伪造 alg:none 或非对称/对称混用）。
const JWT_ALGORITHM = 'HS256';

export const TOKEN_TYPES = Object.freeze({
  ACCESS: 'access',
  REFRESH: 'refresh'
});

export function signAccessToken(payload, options = {}) {
  return jwt.sign(
    { ...payload, tokenType: TOKEN_TYPES.ACCESS },
    JWT_SECRET,
    { expiresIn: options.accessTtl || ACCESS_TOKEN_TTL, algorithm: JWT_ALGORITHM }
  );
}

export function signTokens(payload, options = {}) {
  const refreshTokenTtl = options.refreshTtl || REFRESH_TOKEN_TTL;
  const accessToken = signAccessToken(payload, options);
  const refreshToken = jwt.sign(
    { ...payload, tokenType: TOKEN_TYPES.REFRESH },
    JWT_SECRET,
    { expiresIn: refreshTokenTtl, algorithm: JWT_ALGORITHM }
  );
  return { accessToken, refreshToken };
}

// 校验 access token：拒绝 refresh token 冒用
export function verifyAccessToken(token) {
  const payload = jwt.verify(token, JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
  if (payload.tokenType && payload.tokenType !== TOKEN_TYPES.ACCESS) {
    const err = new Error('token 类型不匹配：需要 access token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return payload;
}

// 校验 refresh token：拒绝 access token 冒用
export function verifyRefreshToken(token) {
  const payload = jwt.verify(token, JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
  if (payload.tokenType !== TOKEN_TYPES.REFRESH) {
    const err = new Error('token 类型不匹配：需要 refresh token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return payload;
}
