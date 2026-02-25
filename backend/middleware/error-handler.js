// backend/middleware/error-handler.js
import { sendAlert, sanitizeMessage } from '../observability/alerts/notifier.js';
import logger, { getCurrentTraceId } from '../observability/logger/index.js';

function sanitizeUrl(url) {
  if (!url) return '';
  try {
    const urlObj = new URL(url, 'http://dummy');
    return urlObj.pathname;
  } catch {
    return url.split('?')[0];
  }
}

function normalizeStatusCode(value, fallback = 500) {
  const num = typeof value === 'number' ? value : Number(value);
  if (Number.isInteger(num) && num >= 100 && num <= 599) return num;
  return fallback;
}

export function errorHandler(err, req, res, next) {
  const statusCode = normalizeStatusCode(err.statusCode ?? err.status);
  const sanitizedUrl = sanitizeUrl(req.originalUrl || req.url);
  const traceId =
    req?.traceId ||
    req?.headers?.['x-trace-id'] ||
    req?.headers?.['x-request-id'] ||
    getCurrentTraceId();

  const severity = typeof err.severity === 'string' ? err.severity : undefined;
  const logLevel = statusCode === 401
    ? 'debug'
    : (severity && ['error', 'warn', 'info', 'debug'].includes(severity))
      ? severity
      : (statusCode >= 500 ? 'error' : 'warn');

  logger[logLevel]('未捕获的错误:', {
    traceId,
    code: err.code,
    error: err.message,
    stack: err.stack,
    url: sanitizedUrl,
    method: req.method,
    ip: req.ip
  });

  if (shouldNotify(err)) {
    const sanitizedErrorMessage = sanitizeMessage(err.message);
    sendAlert({
      title: '服务器错误',
      message: `${req.method} ${sanitizedUrl} [${traceId}]: ${sanitizedErrorMessage}`,
      severity: 'error',
      metadata: {
        traceId,
        url: sanitizedUrl,
        method: req.method,
        error: sanitizedErrorMessage,
        code: err.code
      }
    }).catch(alertErr => {
      logger.error('发送错误通知失败:', alertErr);
    });
  }

  if (res.headersSent) {
    return next(err);
  }

  res.setHeader('X-Trace-Id', traceId);
  const isProd = process.env.NODE_ENV === 'production';
  const publicMessage = isProd && statusCode >= 500
    ? '服务器内部错误'
    : (err.message || '请求失败');
  const errorCode = err.code || (statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');

  res.status(statusCode).json({
    error: publicMessage,
    code: errorCode,
    traceId,
    ...(!isProd && { stack: err.stack })
  });
}

function shouldNotify(err) {
  const ignoreErrors = [
    'ValidationError',
    'UnauthorizedError',
    'NotFoundError',
    'BadRequestError'
  ];

  const statusCode = err.status || err.statusCode;
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    return false;
  }

  if (ignoreErrors.includes(err.name)) {
    return false;
  }

  return true;
}

let handlersSetup = false;

export function setupGlobalErrorHandlers() {
  if (handlersSetup) return;
  handlersSetup = true;

  process.on('unhandledRejection', (reason) => {
    const traceId = getCurrentTraceId();
    logger.error('未处理的 Promise 拒绝:', {
      traceId,
      reason: reason instanceof Error ? reason.message : reason,
      stack: reason instanceof Error ? reason.stack : undefined
    });

    sendAlert({
      title: '未处理的 Promise 拒绝',
      message: reason instanceof Error ? reason.message : String(reason),
      severity: 'critical',
      metadata: { type: 'unhandledRejection', traceId }
    }).catch(err => {
      logger.error('发送错误通知失败:', err);
    });
  });

  process.on('uncaughtException', (error) => {
    const traceId = getCurrentTraceId();
    logger.error('未捕获的异常:', {
      traceId,
      error: error.message,
      stack: error.stack
    });

    sendAlert({
      title: '未捕获的异常',
      message: error.message,
      severity: 'critical',
      metadata: { type: 'uncaughtException', traceId }
    }).catch(err => {
      logger.error('发送错误通知失败:', err);
    });

    setTimeout(() => {
      process.exit(1);
    }, 1000);
  });
}
