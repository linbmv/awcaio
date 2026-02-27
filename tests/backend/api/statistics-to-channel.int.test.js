import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import cors from 'cors';

const mockSendText = jest.fn();
const mockEnsureConnected = jest.fn();

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  ensureConnected: mockEnsureConnected
}));

jest.unstable_mockModule('../../../api/_lib/message-sender.js', () => ({
  sendText: mockSendText
}));

const { buildStatisticsRouter } = await import('../../../backend/routes/statistics.js');
const { signTokens } = await import('../../../backend/auth/jwt.js');

function createToken(role = 'admin') {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
}

function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const db = {
    getUsers: jest.fn(async () => [
      { id: 1, username: 'alice', completed: 10 },
      { id: 2, username: 'bob', completed: 8 }
    ])
  };

  const buildStatistics = jest.fn(() => ({
    text: '统计内容',
    summary: { totalUsers: 2 },
    breakdown: [],
    generatedAt: new Date().toISOString()
  }));

  const metrics = {
    whatsappMessagesSent: { inc: jest.fn() },
    getMetrics: jest.fn(async () => 'ok')
  };

  app.use('/api', buildStatisticsRouter({ db, buildStatistics, metrics }));

  app.use((error, req, res, next) => {
    res.status(error?.statusCode || 500).json({
      error: error?.message || '内部错误',
      code: error?.code
    });
  });

  return { app, db, buildStatistics, metrics };
}

describe('POST /api/statistics-to-channel', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';

    mockSendText.mockReset().mockResolvedValue({ status: 1 });
    mockEnsureConnected.mockReset().mockResolvedValue({
      isConnected: () => true
    });
  });

  it('requires auth header', async () => {
    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(401);
  });

  it('validates groupId presence', async () => {
    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('必须提供 groupId');
  });

  it('allows assistant JWT tokens and sends custom stats', async () => {
    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupId: 'g@g.us', customStats: 'test custom stats' });

    expect(res.status).toBe(200);
    expect(mockSendText).toHaveBeenCalledWith('g@g.us', 'test custom stats');
  });

  it('builds and sends statistics when customStats is missing', async () => {
    const { app, buildStatistics } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(200);
    expect(buildStatistics).toHaveBeenCalled();
    expect(mockSendText).toHaveBeenCalledWith('g@g.us', '统计内容');
  });

  it('returns 503 when WhatsApp service is disconnected', async () => {
    mockEnsureConnected.mockResolvedValueOnce({
      isConnected: () => false
    });

    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(503);
    expect(res.body.error).toBe('WhatsApp 服务未连接，请稍后重试');
    expect(mockSendText).not.toHaveBeenCalled();
  });

  it('returns 503 for WHATSAPP_NOT_READY_FOR_SEND errors', async () => {
    const error = new Error('发送前连接不可用');
    error.code = 'WHATSAPP_NOT_READY_FOR_SEND';
    error.phase = 'connect';
    mockSendText.mockRejectedValueOnce(error);

    const { app } = createApp();
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ groupId: 'g@g.us', customStats: 'test' });

    expect(res.status).toBe(503);
    expect(res.body.error).toBe('发送前连接不可用');
    expect(res.body.phase).toBe('connect');
  });
});
