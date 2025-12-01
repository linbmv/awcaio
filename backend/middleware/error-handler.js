// backend/middleware/error-handler.js
import { sendAlert, sanitizeMessage } from '../observability/alerts/notifier.js';
import logger from '../observability/logger/index.js';

/**
 * 清理 URL 中的敏感信息
 */
function sanitizeUrl(url) {
  if (!url) return '';
  try {
    const urlObj = new URL(url, 'http://dummy');
    return urlObj.pathname; // 只保留路径，去掉查询参数
  } catch {
    return url.split('?')[0]; // 降级处理
  }
}

/**
 * 全局错误处理中间件
 */
export function errorHandler(err, req, res, next) {
  // 401 认证错误使用 debug 级别，其他错误使用 error 级别
  const statusCode = err.status ?? err.statusCode ?? 500;
  const logLevel = statusCode === 401 ? 'debug' : 'error';

  logger[logLevel]('未捕获的错误:', {
    error: err.message,
    stack: err.stack,
    url: req.url,
    method: req.method,
    ip: req.ip
  });

  // 发送 Bark 通知（仅对严重错误）
  if (shouldNotify(err)) {
    const sanitizedUrl = sanitizeUrl(req.url);
    const sanitizedErrorMessage = sanitizeMessage(err.message);
    sendAlert({
      title: '服务器错误',
      message: `${req.method} ${sanitizedUrl}: ${sanitizedErrorMessage}`,
      severity: 'error',
      metadata: {
        url: sanitizedUrl,
        method: req.method,
        error: sanitizedErrorMessage
      }
    }).catch(alertErr => {
      logger.error('发送错误通知失败:', alertErr);
    });
  }

  // 检查响应是否已发送
  if (res.headersSent) {
    return next(err);
  }

  // 返回错误响应
  const statusCode = err.status ?? err.statusCode ?? 500;
  res.status(statusCode).json({
    error: process.env.NODE_ENV === 'production'
      ? '服务器内部错误'
      : err.message,
    ...(process.env.NODE_ENV !== 'production' && { stack: err.stack })
  });
}

/**
 * 判断是否需要发送通知
 */
function shouldNotify(err) {
  // 不通知的错误类型
  const ignoreErrors = [
    'ValidationError',
    'UnauthorizedError',
    'NotFoundError',
    'BadRequestError'
  ];

  // 不通知 4xx 错误（检查 status 和 statusCode）
  const statusCode = err.status || err.statusCode;
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    return false;
  }

  // 不通知特定类型的错误
  if (ignoreErrors.includes(err.name)) {
    return false;
  }

  return true;
}

// 标记是否已设置全局处理器
let handlersSetup = false;

/**
 * 处理未捕获的 Promise 拒绝
 */
export function setupGlobalErrorHandlers() {
  // 避免重复注册
  if (handlersSetup) return;
  handlersSetup = true;

  process.on('unhandledRejection', (reason, promise) => {
    logger.error('未处理的 Promise 拒绝:', {
      reason: reason instanceof Error ? reason.message : reason,
      stack: reason instanceof Error ? reason.stack : undefined
    });

    sendAlert({
      title: '未处理的 Promise 拒绝',
      message: reason instanceof Error ? reason.message : String(reason),
      severity: 'critical',
      metadata: { type: 'unhandledRejection' }
    }).catch(err => {
      logger.error('发送错误通知失败:', err);
    });
  });

  process.on('uncaughtException', (error) => {
    logger.error('未捕获的异常:', {
      error: error.message,
      stack: error.stack
    });

    sendAlert({
      title: '未捕获的异常',
      message: error.message,
      severity: 'critical',
      metadata: { type: 'uncaughtException' }
    }).catch(err => {
      logger.error('发送错误通知失败:', err);
    });

    // 给通知一些时间发送，然后退出
    setTimeout(() => {
      process.exit(1);
    }, 1000);
  });
}
