import express from 'express';
import whatsappShortService from './whatsapp-short.js';

const router = express.Router();

// 发送即时消息
router.post('/send-instant-message', async (req, res) => {
  try {
    const { content, recipients } = req.body;

    if (!content || !recipients || !Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({
        error: '缺少必需参数：content（消息内容）和recipients（接收者列表）'
      });
    }

    // 验证接收者列表
    for (const recipient of recipients) {
      if (!recipient || typeof recipient !== 'string') {
        return res.status(400).json({
          error: `无效的接收者: ${recipient}`
        });
      }
    }

    console.log(`📤 API收到即时消息发送请求，目标: ${recipients.length}个接收者`);

    // 逐个发送消息到每个接收者
    const results = [];
    for (const recipient of recipients) {
      try {
        // 使用短连接服务发送消息
        const result = await whatsappShortService.sendMessage(recipient, content, 3, 60000);
        results.push({
          recipient: recipient,
          success: true,
          result: result
        });
        console.log(`✅ 消息已发送到: ${recipient}`);
      } catch (sendError) {
        console.error(`❌ 发送到 ${recipient} 失败:`, sendError);
        results.push({
          recipient: recipient,
          success: false,
          error: sendError.message
        });
      }
    }

    // 检查是否有发送失败的情况
    const failedSends = results.filter(r => !r.success);
    const successfulSends = results.filter(r => r.success);

    if (failedSends.length > 0) {
      return res.status(207).json({
        success: true, // 部分成功，所以返回true
        message: `消息发送完成，成功: ${successfulSends.length}, 失败: ${failedSends.length}`,
        results: results
      });
    }

    res.json({
      success: true,
      message: `消息已成功发送到 ${successfulSends.length} 个接收者`,
      results: results
    });

  } catch (error) {
    console.error('发送即时消息失败:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

export default router;