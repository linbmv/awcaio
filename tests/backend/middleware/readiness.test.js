import { describe, expect, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import {
  createReadinessState,
  readinessEndpoint,
  readinessGate
} from '../../../backend/middleware/readiness.js';

function buildApp(readinessState) {
  const app = express();
  app.get('/api/ready', readinessEndpoint(readinessState));
  app.use(readinessGate(readinessState));
  app.get('/api/protected', (_req, res) => res.json({ ok: true }));
  app.get('/public', (_req, res) => res.json({ ok: true }));
  return app;
}

describe('readiness middleware', () => {
  test('reports starting state as unavailable but keeps ready endpoint open', async () => {
    const res = await request(buildApp(createReadinessState()))
      .get('/api/ready')
      .expect(503);

    expect(res.body.status).toBe('starting');
  });

  test('blocks api requests until initialization is ready', async () => {
    const res = await request(buildApp(createReadinessState()))
      .get('/api/protected')
      .expect(503);

    expect(res.body.code).toBe('SERVICE_NOT_READY');
    expect(res.body.readiness.status).toBe('starting');
  });

  test('allows api requests after readiness is marked ready', async () => {
    const readinessState = createReadinessState();
    readinessState.markReady();

    const res = await request(buildApp(readinessState))
      .get('/api/protected')
      .expect(200);

    expect(res.body).toEqual({ ok: true });
  });

  test('does not block non api routes during startup', async () => {
    const res = await request(buildApp(createReadinessState()))
      .get('/public')
      .expect(200);

    expect(res.body).toEqual({ ok: true });
  });

  test('exposes initialization failure details on ready endpoint', async () => {
    const readinessState = createReadinessState();
    readinessState.markFailed(new Error('runtime db unavailable'));

    const res = await request(buildApp(readinessState))
      .get('/api/ready')
      .expect(503);

    expect(res.body).toMatchObject({
      status: 'failed',
      error: { message: 'runtime db unavailable' }
    });
  });
});
