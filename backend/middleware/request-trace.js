import { randomUUID } from 'node:crypto';
import { runWithTraceId } from '../observability/logger/index.js';

const TRACE_ID_HEADER = 'X-Trace-Id';
const TRACE_ID_PATTERN = /^[A-Za-z0-9._:-]+$/u;
const MAX_TRACE_ID_LENGTH = 128;

function firstHeaderValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function isValidTraceId(traceId) {
  return traceId.length <= MAX_TRACE_ID_LENGTH && TRACE_ID_PATTERN.test(traceId);
}

export function resolveIncomingTraceId(headers = {}) {
  const rawTraceId = firstHeaderValue(headers['x-trace-id'] || headers['x-request-id']);
  if (typeof rawTraceId !== 'string') return randomUUID();

  const traceId = rawTraceId.trim();
  return traceId && isValidTraceId(traceId) ? traceId : randomUUID();
}

export function requestTraceMiddleware(req, res, next) {
  const traceId = resolveIncomingTraceId(req.headers);
  req.traceId = traceId;
  res.setHeader(TRACE_ID_HEADER, traceId);

  // AsyncLocalStorage 绑定必须包住 next()，后续异步路由/错误处理才能读到同一 traceId。
  return runWithTraceId(traceId, next);
}
