import { describe, expect, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';

process.env.LOG_FILE_ENABLED = 'false';

const loggerModule = await import('../../../backend/observability/logger/index.js');
const traceModule = await import('../../../backend/middleware/request-trace.js');

const {
  default: logger,
  getCurrentTraceId,
  runWithTraceId
} = loggerModule;
const { requestTraceMiddleware, resolveIncomingTraceId } = traceModule;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function buildApp() {
  const app = express();
  app.use(requestTraceMiddleware);
  app.get('/trace', async (req, res) => {
    await new Promise(resolve => setTimeout(resolve, 0));
    res.json({ reqTraceId: req.traceId, currentTraceId: getCurrentTraceId() });
  });
  return app;
}

describe('request trace context', () => {
  test('binds incoming trace id to request and async logger context', async () => {
    const res = await request(buildApp())
      .get('/trace')
      .set('X-Trace-Id', 'client-trace-1')
      .expect(200);

    expect(res.headers['x-trace-id']).toBe('client-trace-1');
    expect(res.body).toEqual({
      reqTraceId: 'client-trace-1',
      currentTraceId: 'client-trace-1'
    });
  });

  test('keeps concurrent request trace ids isolated', async () => {
    const app = buildApp();
    const [first, second] = await Promise.all([
      request(app).get('/trace').set('X-Trace-Id', 'trace-a').expect(200),
      request(app).get('/trace').set('X-Trace-Id', 'trace-b').expect(200)
    ]);

    expect(first.body.currentTraceId).toBe('trace-a');
    expect(second.body.currentTraceId).toBe('trace-b');
  });

  test('generates a safe trace id when incoming header is invalid', () => {
    const traceId = resolveIncomingTraceId({ 'x-trace-id': 'bad trace\nid' });

    expect(traceId).toMatch(UUID_PATTERN);
  });

  test('injects current trace id into logger format', () => {
    runWithTraceId('format-trace', () => {
      const info = logger.format.transform({ level: 'info', message: 'probe' });

      expect(info.traceId).toBe('format-trace');
    });
  });
});
