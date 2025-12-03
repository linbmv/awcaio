import { createLogger, format, transports } from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { v4 as uuid } from 'uuid';
import path from 'path';

const { combine, timestamp, json, printf, errors } = format;

const LOG_DIR = process.env.LOG_DIR || path.join(process.cwd(), 'logs');
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';

// TraceID 追踪
const traceFormat = format((info) => {
  info.traceId = info.traceId || global.__traceId || uuid();
  return info;
});

// 控制台输出（彩色格式）
const consoleTransport = new transports.Console({
  level: LOG_LEVEL,
  format: combine(
    traceFormat(),
    timestamp(),
    errors({ stack: true }),
    printf(({ timestamp, level, message, traceId, ...meta }) => {
      return `${timestamp} [${level}] trace=${traceId} ${message} ${
        Object.keys(meta).length ? JSON.stringify(meta) : ''
      }`;
    })
  )
});

// 应用日志文件
const fileTransport = new DailyRotateFile({
  level: LOG_LEVEL,
  dirname: LOG_DIR,
  filename: 'app-%DATE%.log',
  datePattern: 'YYYY-MM-DD',
  zippedArchive: true,
  maxSize: '100m',
  maxFiles: '30d',
  format: combine(
    traceFormat(),
    timestamp(),
    errors({ stack: true }),
    json()
  )
});

// 错误日志文件
const errorTransport = new DailyRotateFile({
  level: 'error',
  dirname: LOG_DIR,
  filename: 'error-%DATE%.log',
  datePattern: 'YYYY-MM-DD',
  zippedArchive: true,
  maxSize: '100m',
  maxFiles: '60d',
  format: combine(
    traceFormat(),
    timestamp(),
    errors({ stack: true }),
    json()
  )
});

const logger = createLogger({
  level: LOG_LEVEL,
  format: combine(
    traceFormat(),
    timestamp(),
    errors({ stack: true }),
    json()
  ),
  defaultMeta: { service: 'awcaio', env: process.env.NODE_ENV || 'development' },
  transports: [
    consoleTransport,
    fileTransport,
    errorTransport
  ]
});

// 动态调整日志级别
export function setLogLevel(level) {
  logger.level = level;
  logger.transports.forEach(transport => {
    transport.level = level;
  });
}

// 获取 TraceID
export function getCurrentTraceId() {
  return global.__traceId || uuid();
}

// 设置 TraceID
export function setTraceId(traceId) {
  global.__traceId = traceId;
}

export default logger;