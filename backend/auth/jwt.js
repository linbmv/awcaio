// backend/auth/jwt.js - JWT 认证模块
import jwt from 'jsonwebtoken';

if (!process.env.JWT_SECRET) {
  console.error('❌ 致命错误：未设置 JWT_SECRET 环境变量');
  process.exit(1);
}

const JWT_SECRET = process.env.JWT_SECRET;
const ACCESS_TOKEN_TTL = process.env.JWT_ACCESS_TTL || '15m';
const REFRESH_TOKEN_TTL = process.env.JWT_REFRESH_TTL || '7d';

export function signTokens(payload) {
  const accessToken = jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_TTL });
  const refreshToken = jwt.sign(payload, JWT_SECRET, { expiresIn: REFRESH_TOKEN_TTL });
  return { accessToken, refreshToken };
}

export function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}
