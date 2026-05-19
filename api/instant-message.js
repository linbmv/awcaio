import express from 'express';
import { sendText } from './_lib/message-sender.js';
import logger from '../backend/observability/logger/enhanced.js';
import { extractPlaceholders } from '../backend/domain/scheduling/template-placeholders.js';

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

    // W2-T1：即时消息路径不做模板渲染，调用方必须传预渲染后的最终文本。
    // 若 content 仍含 {DATE}/{READING}/{YEAR} 等未替换占位符，拒绝以防止原始占位符流入群组。
    const unrenderedPlaceholders = extractPlaceholders(content);
    if (unrenderedPlaceholders.length > 0) {
      return res.status(400).json({
        error: `消息内容包含未渲染的模板占位符：${unrenderedPlaceholders.join('、')}。请调用方先渲染后再发送。`,
        unrenderedPlaceholders,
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

    logger.info(`API收到即时消息发送请求，目标: ${recipients.length}个接收者`);

    // 逐个发送消息到每个接收者（统一增强通道）
    const results = [];
    for (const recipient of recipients) {
      try {
        const result = await sendText(recipient, content);
        results.push({
          recipient: recipient,
          success: true,
          result: result
        });
        logger.info(`消息已发送到: ${recipient}`);
      } catch (sendError) {
        const status = sendError?.code === 'WHATSAPP_NOT_READY_FOR_SEND' ? 503 : 500;
        logger.error(`发送到 ${recipient} 失败:`, { error: sendError.message, phase: sendError?.phase, status });
        results.push({
          recipient: recipient,
          success: false,
          error: sendError.message,
          phase: sendError?.phase,
          status
        });
      }
    }

    // 检查是否有发送失败的情况
    const failedSends = results.filter(r => !r.success);
    const successfulSends = results.filter(r => r.success);

    if (failedSends.length > 0) {
      const allNotReady = failedSends.every(item => item.status === 503);
      return res.status(allNotReady ? 503 : 207).json({
        success: !allNotReady,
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
    logger.error('发送即时消息失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

export default router;