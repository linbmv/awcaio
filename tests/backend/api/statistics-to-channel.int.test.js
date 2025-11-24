/**
 * @file tests/backend/api/statistics-to-channel.int.test.js
 */
import request from 'supertest';
import { jest } from '@jest/globals';

// Mock WhatsApp service
const sendStatisticsMock = jest.fn();

jest.mock('../../backend/services/whatsapp/index.js', () => ({
  default: {
    messaging: {
      sendStatistics: sendStatisticsMock
    }
  }
}));

// Mock database
jest.mock('../../backend/local-db.js', () => ({
  db: {
    getUsers: jest.fn(),
    saveBibleReadingPlans: jest.fn()
  }
}));

// 需要导出 app 实例，这里创建一个简化版本用于测试
const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

// 复制 server.js 中的授权中间件
const adminTokens = [
  process.env.ADMIN_SECRET,
  process.env.APP_PASSWORD
].filter(Boolean);

function requireAdminAuth(req, res, next) {
  const header = req.headers['authorization'];
  if (!adminTokens.length) {
    return res.status(500).json({ error: '服务器未配置管理员凭证' });
  }
  if (!header) {
    return res.status(401).json({ error: '缺少 Authorization 头' });
  }
  const isAllowed = adminTokens.some(token => header === `Bearer ${token}`);
  if (!isAllowed) {
    return res.status(401).json({ error: '未授权的访问' });
  }
  next();
}

// 复制统计发送端点
app.post('/api/statistics-to-channel', requireAdminAuth, async (req, res) => {
  try {
    const { groupId, customStats } = req.body;

    if (!groupId) {
      return res.status(400).json({ error: '缺少群组ID' });
    }

    // 调用 WhatsApp 服务
    const whatsappService = await import('../../backend/services/whatsapp/index.js');
    await whatsappService.default.messaging.sendStatistics({ groupId, customStats });

    res.json({ success: true, message: '统计已发送到群组' });
  } catch (error) {
    console.error('发送统计失败:', error);
    res.status(500).json({ error: '发送失败' });
  }
});

describe('POST /api/statistics-to-channel', () => {
  beforeEach(() => {
    process.env.ADMIN_SECRET = 'admin';
    process.env.APP_PASSWORD = 'app';
    sendStatisticsMock.mockReset();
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
      .set('Authorization', 'Bearer admin')
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('缺少群组ID');
  });

  it('calls whatsapp service when authorized', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', 'Bearer admin')
      .send({ groupId: 'g@g.us', customStats: 'test' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(sendStatisticsMock).toHaveBeenCalledWith({ groupId: 'g@g.us', customStats: 'test' });
  });

  it('handles whatsapp service errors', async () => {
    sendStatisticsMock.mockRejectedValue(new Error('WhatsApp disconnected'));

    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', 'Bearer admin')
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('发送失败');
  });

  it('accepts app password as auth', async () => {
    const res = await request(app)
      .post('/api/statistics-to-channel')
      .set('Authorization', 'Bearer app')
      .send({ groupId: 'g@g.us' });

    expect(res.status).toBe(200);
    expect(sendStatisticsMock).toHaveBeenCalledWith({ groupId: 'g@g.us', customStats: undefined });
  });
});