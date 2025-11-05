/* eslint-disable no-undef */
// WhatsApp API 路由处理
import express from 'express';

// 导入并使用全局WhatsApp服务实例（单例）
const whatsappModule = await import('./whatsapp-enhanced.js');
const enhancedWhatsAppService = whatsappModule.default || whatsappModule;

// 创建路由器
const router = express.Router();

// 检查WhatsApp连接状态
router.get('/status', (req, res) => {
  try {
    const isConnected = enhancedWhatsAppService.isConnected();
    res.json({
      connected: isConnected,
      message: isConnected ? 'WhatsApp已连接' : 'WhatsApp未连接'
    });
  } catch (error) {
    res.status(500).json({
      connected: false,
      error: error.message
    });
  }
});

// 获取二维码
router.get('/qr', (req, res) => {
  try {
    // 获取二维码数据（如果有的话）
    const qrData = enhancedWhatsAppService.getQRCode();

    if (qrData) {
      res.json({
        hasQR: true,
        qrCode: qrData
      });
    } else {
      res.json({
        hasQR: false,
        message: '请在服务器控制台中查看并扫描二维码'
      });
    }
  } catch (error) {
    res.status(500).json({
      hasQR: false,
      error: error.message
    });
  }
});

// 获取群组列表
router.get('/groups', async (req, res) => {
  try {
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    const groups = await enhancedWhatsAppService.getAllGroups();
    res.json({ groups });
  } catch (error) {
    console.error('获取群组列表失败:', error);
    res.status(500).json({ error: error.message });
  }
});

// 切换群组监控
router.post('/groups/:groupId/monitor', (req, res) => {
  try {
    const { groupId } = req.params;
    const { action } = req.body;

    // 这里可以实现具体的监控逻辑
    res.json({
      success: true,
      message: `${action === 'start' ? '开始' : '停止'}监控群组 ${groupId}`
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 发送群组统计
router.post('/groups/:groupId/statistic', async (req, res) => {
  try {
    const { groupId } = req.params;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    // 生成并发送统计
    await enhancedWhatsAppService.generateAndSendStatistic(groupId, null);

    res.json({
      success: true,
      message: '统计消息已发送'
    });
  } catch (error) {
    console.error('发送统计失败:', error);
    res.status(500).json({ error: error.message });
  }
});

// 获取统计数据
router.get('/statistics', async (req, res) => {
  try {
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    const report = await enhancedWhatsAppService.getStatisticsReport();

    // 处理@用户排行榜
    const mentionRankings = Object.entries(report.mentionStats)
      .map(([key, stats]) => {
        const [groupId, username] = key.split('_');
        return {
          key,
          name: username,
          count: stats.count,
          percentage: (stats.count / Math.max(report.totalMessages, 1)) * 100
        };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    // 生成活动数据（模拟）
    const activityData = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      activityData.push({
        date: date.toISOString(),
        count: Math.floor(Math.random() * 50) + 10,
        percentage: Math.floor(Math.random() * 100)
      });
    }

    res.json({
      ...report,
      mentionRankings,
      activityData,
      mentionMessages: Object.values(report.mentionStats).reduce((sum, stats) => sum + stats.count, 0)
    });
  } catch (error) {
    console.error('获取统计数据失败:', error);
    res.status(500).json({ error: error.message });
  }
});

// 发送自定义消息
router.post('/send', async (req, res) => {
  try {
    const { to, message } = req.body;

    if (!to || !message) {
      return res.status(400).json({ error: '缺少to或message参数' });
    }

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    const result = await enhancedWhatsAppService.sendMessage(to, message);

    res.json({
      success: true,
      message: '消息发送成功',
      result
    });
  } catch (error) {
    console.error('发送消息失败:', error);
    res.status(500).json({ error: error.message });
  }
});

// 获取联系人列表
router.get('/contacts', async (req, res) => {
  try {
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    // 获取联系人（模拟数据，实际应该从baileys获取）
    const contacts = [
      {
        jid: '1234567890@s.whatsapp.net',
        notify: '张三',
        pushname: '张三',
        waid: '1234567890'
      },
      {
        jid: '9876543210@s.whatsapp.net',
        notify: '李四',
        pushname: '李四',
        waid: '9876543210'
      }
    ];

    res.json({ contacts });
  } catch (error) {
    console.error('获取联系人失败:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
