/**
 * @file tests/backend/api/statistics-to-channel.int.test.js
 */
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAssistantAuth } from '../../../backend/middleware/auth.js';
import { signTokens } from '../../../backend/auth/jwt.js';

// Mock WhatsApp service
const mockSendStatistics = jest.fn();

jest.mock('../../../backend/services/whatsapp/index.js', () => ({
  default: {
    messaging: {
      sendStatistics: mockSendStatistics
    }
  }
}));

// Mock database
jest.mock('../../../backend/local-db.js', () => ({
  db: {
    getUsers: jest.fn(),
    saveBibleReadingPlans: jest.fn()
  }
}));

// 创建测试用的 token
const createToken = (role = 'admin') => {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
};

// 创建测试 app
import express from 'express';
import cors from 'cors';

const app = express();
app.use(cors());
app.use(express.json());

// 使用真实的认证中间件
app.post('/api/statistics-to-channel', requireAssistantAuth, async (req, res, next) => {
  try {
    const { groupId, customStats } = req.body;

    if (!groupId) {
      return res.status(400).json({ error: '缺少群组ID' });
    }

    // 调用 WhatsApp 服务
    const whatsappService = await import('../../../backend/services/whatsapp/index.js');
    await whatsappService.default.messaging.sendStatistics({ groupId, customStats });

    res.json({ success: true, message: '统计已发送到群组' });
  } catch (error) {
    next(error);
  }
});

describe('POST /api/statistics-to-channel', () => {
  beforeEach(() => {
    process.env.ADMIN_SECRET = 'admin';
    process.env.APP_PASSWORD = 'app';
    mockSendStatistics.mockReset();
  });

  it('requires auth header', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .send({ groupId: 'g@g.us' });
    expect(res.status).toBe(401);
  });

  it('validates groupId presence', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('缺少群组ID');
  });

  it('allows assistant JWT tokens', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ groupId: 'g@g.us', customStats: 'test' });

    expect(res.status).toBe(200);
    expect(mockSendStatistics).toHaveBeenCalledWith({ groupId: 'g@g.us', customStats: 'test' });
  });

  it('calls whatsapp service when admin token provided', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', 'Bearer admin')
      .send({ groupId: 'g@g.us', customStats: 'test' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockSendStatistics).toHaveBeenCalledWith({ groupId: 'g@g.us', customStats: 'test' });
  });

  it('handles whatsapp service errors', async () => {
    mockSendStatistics.mockRejectedValue(new Error('WhatsApp disconnected'));

    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('admin')}`)
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('发送失败');
  });

  it('rejects assistant tokens on missing payload', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('缺少群组ID');
  });
});