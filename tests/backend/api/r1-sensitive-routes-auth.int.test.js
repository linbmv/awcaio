import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { signTokens } from '../../../backend/auth/jwt.js';
import { requireAdminAuth } from '../../../backend/middleware/auth.js';

const mockSendText = jest.fn();
const mockEnhancedWhatsAppService = {
  isConnected: () => false,
  getQRCode: () => 'mock-qr',
  getConnectionStatus: () => ({
    connected: false,
    phase: 'qr_ready',
    hasQR: true,
    isConnecting: false,
  }),
  messageHistory: [
    {
      id: 'msg-1',
      chatId: 'group@g.us',
      message: 'hello',
      timestamp: Date.now(),
    },
  ],
};

jest.unstable_mockModule('../../../api/_lib/message-sender.js', () => ({
  sendText: mockSendText,
  sendMedia: jest.fn(),
}));

jest.unstable_mockModule('../../../api/whatsapp-enhanced.js', () => ({
  default: mockEnhancedWhatsAppService,
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  getConnectionStatus: () => ({
    connected: false,
    phase: 'qr_ready',
    qrReady: true,
    isConnecting: false,
  }),
  ensureConnected: jest.fn(),
  ensureConnectedWithLease: jest.fn(),
  releaseConnection: jest.fn(),
  refreshConnectionActivity: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/local-db.js', () => ({
  db: {
    getUsers: async () => [],
    getAutoCheckinConfig: async () => ({ monitoredGroups: [] }),
    getWhatsAppMessageHistory: async () => ({
      total: 1,
      messages: mockEnhancedWhatsAppService.messageHistory,
    }),
  },
  default: {
    db: {
      getUsers: async () => [],
      getAutoCheckinConfig: async () => ({ monitoredGroups: [] }),
      getWhatsAppMessageHistory: async () => ({
        total: 1,
        messages: mockEnhancedWhatsAppService.messageHistory,
      }),
    },
  },
}));

const mockTriggerJob = jest.fn(async (jobId) => ({
  success: true,
  status: 'success',
  jobId,
  summary: { total: 1, succeeded: 1, failed: 0 },
  results: [{ recipient: 'group@g.us', success: true }],
}));
jest.unstable_mockModule('../../../backend/service-registry.js', () => ({
  registry: {
    get: (key) => (key === 'messageScheduler' ? { triggerJob: mockTriggerJob } : null),
  },
}));

const { default: instantMessageRouter } = await import('../../../api/instant-message.js');
const { default: notificationHandler } = await import('../../../api/notification.js');
const { default: whatsappRouter } = await import('../../../api/whatsapp-api.js');
const { default: triggerMessageHandler } = await import('../../../api/trigger-message.js');

function createToken(role = 'admin') {
  return signTokens({ role, method: 'test', issuedAt: Date.now() }).accessToken;
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/instant-message', requireAdminAuth, instantMessageRouter);
  app.use('/api/notification', notificationHandler);
  app.use('/api/whatsapp', whatsappRouter);
  app.post('/api/trigger-message', requireAdminAuth, triggerMessageHandler);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({
      error: error.message,
      code: error.code,
    });
  });
  return app;
}

describe('R1 sensitive route authentication', () => {
  let app;

  beforeEach(() => {
    process.env.CORS_ALLOWED_ORIGINS = 'https://admin.example.com';
    app = createApp();
    mockSendText.mockReset();
    mockTriggerJob.mockClear();
  });

  it('requires admin auth before sending instant messages', async () => {
    const unauthenticated = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({ content: 'hello', recipients: ['group@g.us'] });

    expect(unauthenticated.status).toBe(401);
    expect(mockSendText).not.toHaveBeenCalled();

    const assistant = await request(app)
      .post('/api/instant-message/send-instant-message')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ content: 'hello', recipients: ['group@g.us'] });

    expect(assistant.status).toBe(403);
    expect(mockSendText).not.toHaveBeenCalled();
  });

  it('requires admin auth before accepting notification pushes', async () => {
    const unauthenticated = await request(app)
      .post('/api/notification')
      .send({ channel: 'notification', message: 'hello' });

    expect(unauthenticated.status).toBe(401);

    const authenticated = await request(app)
      .post('/api/notification')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({});

    expect(authenticated.status).toBe(400);
    expect(authenticated.body.error).toBe('缺少message参数');
  });

  it('notification CORS uses only the canonical exact-origin allowlist', async () => {
    const allowed = await request(app)
      .options('/api/notification')
      .set('Origin', 'https://admin.example.com');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://admin.example.com');

    const denied = await request(app)
      .options('/api/notification')
      .set('Origin', 'https://evil.example.com');
    expect(denied.status).toBe(200);
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('keeps WhatsApp status public but protects QR and stats test send', async () => {
    const status = await request(app).get('/api/whatsapp/status');
    expect(status.status).toBe(200);

    const qr = await request(app).get('/api/whatsapp/qr');
    expect(qr.status).toBe(401);

    const debugQr = await request(app).get('/api/whatsapp/qr/debug');
    expect(debugQr.status).toBe(401);
  });

  it('allows assistants to read message history while rejecting anonymous access', async () => {
    const unauthenticated = await request(app).get('/api/whatsapp/message-history');
    expect(unauthenticated.status).toBe(401);

    const assistant = await request(app)
      .get('/api/whatsapp/message-history')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(assistant.status).toBe(200);
    expect(assistant.body.success).toBe(true);
    expect(assistant.body.total).toBe(1);
    expect(assistant.body.messages[0].id).toBe('msg-1');
  });

  it('requires admin auth before triggering scheduled messages', async () => {
    const unauthenticated = await request(app)
      .post('/api/trigger-message?id=job-1');
    expect(unauthenticated.status).toBe(401);
    expect(mockTriggerJob).not.toHaveBeenCalled();

    const assistant = await request(app)
      .post('/api/trigger-message?id=job-1')
      .set('Authorization', `Bearer ${createToken('assistant')}`);
    expect(assistant.status).toBe(403);
    expect(mockTriggerJob).not.toHaveBeenCalled();

    const admin = await request(app)
      .post('/api/trigger-message?id=job-1')
      .set('Authorization', `Bearer ${createToken('admin')}`);
    expect(admin.status).toBe(200);
    expect(mockTriggerJob).toHaveBeenCalledWith('job-1');
  });
});
