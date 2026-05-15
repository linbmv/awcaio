import { createLogger, format, transports } from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';

const { combine, timestamp, json, printf, errors } = format;

const LOG_DIR = process.env.LOG_DIR || path.join(process.cwd(), 'logs');
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const CONSOLE_LOG_LEVEL = process.env.CONSOLE_LOG_LEVEL || LOG_LEVEL;
const traceContext = new AsyncLocalStorage();

const LOG_FILE_ENABLED = (() => {
  const raw = process.env.LOG_FILE_ENABLED;
  if (raw === undefined || raw === '') return true;
  const normalized = String(raw).trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
})();

const LOG_MAX_SIZE = process.env.LOG_MAX_SIZE || '100m';
const LOG_DATE_PATTERN = process.env.LOG_DATE_PATTERN || 'YYYY-MM-DD';

function parseMaxFiles(value, fallback) {
  const raw = value === undefined || value === null ? '' : String(value).trim();
  if (!raw) return fallback;
  return /^[0-9]+$/.test(raw) ? Number(raw) : raw;
}

const LOG_MAX_FILES = parseMaxFiles(process.env.LOG_MAX_FILES, '30d');
const LOG_ERROR_MAX_FILES = parseMaxFiles(
  process.env.LOG_ERROR_MAX_FILES,
  process.env.LOG_MAX_FILES ? LOG_MAX_FILES : '60d'
);

function normalizeTraceId(traceId) {
  if (typeof traceId !== 'string') return randomUUID();
  const normalized = traceId.trim();
  return normalized || randomUUID();
}

export function runWithTraceId(traceId, callback) {
  return traceContext.run({ traceId: normalizeTraceId(traceId) }, callback);
}

export function getCurrentTraceId() {
  const traceId = traceContext.getStore()?.traceId;
  return traceId || randomUUID();
}

export function setTraceId(traceId) {
  const normalized = normalizeTraceId(traceId);
  traceContext.enterWith({ traceId: normalized });
  return normalized;
}

const traceFormat = format((info) => {
  info.traceId = info.traceId || getCurrentTraceId();
  return info;
});

const consoleTransport = new transports.Console({
  level: CONSOLE_LOG_LEVEL,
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

let fileTransport;
let errorTransport;

if (LOG_FILE_ENABLED) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });

    fileTransport = new DailyRotateFile({
      level: LOG_LEVEL,
      dirname: LOG_DIR,
      filename: 'app-%DATE%.log',
      datePattern: LOG_DATE_PATTERN,
      zippedArchive: true,
      maxSize: LOG_MAX_SIZE,
      maxFiles: LOG_MAX_FILES,
      format: combine(
        traceFormat(),
        timestamp(),
        errors({ stack: true }),
        json()
      )
    });

    errorTransport = new DailyRotateFile({
      level: 'error',
      dirname: LOG_DIR,
      filename: 'error-%DATE%.log',
      datePattern: LOG_DATE_PATTERN,
      zippedArchive: true,
      maxSize: LOG_MAX_SIZE,
      maxFiles: LOG_ERROR_MAX_FILES,
      format: combine(
        traceFormat(),
        timestamp(),
        errors({ stack: true }),
        json()
      )
    });
  } catch (err) {
    console.warn('[logger] 文件日志初始化失败，已降级为仅控制台输出:', err?.message || err);
  }
}

const activeTransports = [
  consoleTransport,
  ...(fileTransport ? [fileTransport] : []),
  ...(errorTransport ? [errorTransport] : [])
];

const logger = createLogger({
  level: LOG_LEVEL,
  format: combine(
    traceFormat(),
    timestamp(),
    errors({ stack: true }),
    json()
  ),
  defaultMeta: { service: 'awcaio', env: process.env.NODE_ENV || 'development' },
  transports: activeTransports
});

export function setLogLevel(level) {
  logger.level = level;
  consoleTransport.level = level;
  if (fileTransport) fileTransport.level = level;
}

export default logger;
