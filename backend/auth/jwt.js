// backend/auth/jwt.js
import jwt from 'jsonwebtoken';

const ACCESS_TOKEN_TTL = process.env.JWT_ACCESS_TTL || '15m';
const REFRESH_TOKEN_TTL = process.env.JWT_REFRESH_TTL || '7d';
const JWT_SECRET = process.env.JWT_SECRET || 'change-me-in-production';

export function signTokens(payload) {
  const accessToken = jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_TTL });
  const refreshToken = jwt.sign(payload, JWT_SECRET, { expiresIn: REFRESH_TOKEN_TTL });
  return { accessToken, refreshToken };
}

export function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

export function generateJWTSecret() {
  if (!process.env.JWT_SECRET) {
    console.warn('[JWT] 使用默认密钥，生产环境请设置 JWT_SECRET 环境变量');
  }
}