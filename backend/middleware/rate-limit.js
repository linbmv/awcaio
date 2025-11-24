// backend/middleware/rate-limit.js
import rateLimit from 'express-rate-limit';

// 登录接口限制：5分钟内最多10次尝试
export const authLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5分钟
  max: 10,
  message: {
    error: '尝试过于频繁，请稍后再试',
    retryAfter: '5分钟'
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: false
});

// API 接口通用限制：15分钟内最多100次请求
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15分钟
  max: 100,
  message: {
    error: 'API 调用过于频繁，请稍后再试',
    retryAfter: '15分钟'
  },
  standardHeaders: true,
  legacyHeaders: false
});

// 敏感操作限制：1小时内最多20次
export const sensitiveLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1小时
  max: 20,
  message: {
    error: '敏感操作过于频繁，请稍后再试',
    retryAfter: '1小时'
  },
  standardHeaders: true,
  legacyHeaders: false
});