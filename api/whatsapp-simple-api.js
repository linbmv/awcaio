// 极简 API 路由
import express from 'express';
import simpleService from './whatsapp-simple.js';

const router = express.Router();

// 1. 触发连接（返回 QR 或已连接状态）
router.post('/connect', async (req, res) => {
  try {
    const result = await simpleService.connect();
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2. 获取 QR 码（轮询用）
router.get('/qr', (req, res) => {
  const qr = simpleService.getQRCode();
  res.json({ qr, hasQR: !!qr });
});

// 3. 检查状态
router.get('/status', (req, res) => {
  res.json({ connected: simpleService.isConnected });
});

// 4. 发送消息
router.post('/send', async (req, res) => {
  try {
    const { to, message } = req.body;
    await simpleService.sendMessage(to, message);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
