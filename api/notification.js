/* eslint-disable no-undef */
// /api/notification.js - 消息推送API

const { generateStatisticsText } = require('./_lib/utils.js');

// 导入Baileys发送器
let WhatsAppSender;
try {
    WhatsAppSender = require('./whatsapp-sender');
} catch (error) {
    console.log('Baileys模块未找到，跳过WhatsApp Baileys支持');
}

// 统一的消息推送服务
class NotificationService {
    // 通过Baileys发送WhatsApp消息（仅发送）
    async sendWhatsAppBaileys(message) {
        // 支持群组或个人号发送
        const recipientGroupId = process.env.WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID;
        const recipientPhone = process.env.WHATSAPP_BAILEYS_RECIPIENT_PHONE;
        const baileysEnabled = process.env.WHATSAPP_BAILEYS_ENABLED === 'true';

        // 优先使用群组ID，如果没有则使用个人号
        const recipient = recipientGroupId || recipientPhone;

        if (!baileysEnabled || !recipient) {
            console.warn('WhatsApp Baileys 配置未设置 (WHATSAPP_BAILEYS_ENABLED=true, WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID 或 WHATSAPP_BAILEYS_RECIPIENT_PHONE)');
            return;
        }

        try {
            // 检查是否已安装Baileys模块
            if (!WhatsAppSender) {
                throw new Error('Baileys模块未安装或未找到');
            }

            // 发送消息的API端点
            const response = await fetch('/api/whatsapp-sender', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    to: recipient,
                    message: message
                })
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(`发送 WhatsApp Baileys 消息失败: ${errorData.error?.message || response.statusText}`);
            }

            console.log(`WhatsApp Baileys 消息发送成功到: ${recipient}`);
        } catch (error) {
            console.error('发送 WhatsApp Baileys 消息失败:', error);
            throw error;
        }
    }

    // 发送到Bark
    async sendBark(message) {
        const barkUrl = process.env.BARK_URL;
        if (!barkUrl) {
            throw new Error('Bark URL未配置');
        }
        // Bark的URL通常是 https://api.day.app/your_device_key/推送内容
        const fullUrl = barkUrl.endsWith('/') ?
            `${barkUrl}${encodeURIComponent(message)}` :
            `${barkUrl}/${encodeURIComponent(message)}`;

        const response = await fetch(fullUrl, {
            method: 'GET'
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`发送 Bark 消息失败: HTTP ${response.status} - ${errorText}`);
        }

        return response;
    }

    // 发送到通用Webhook
    async sendWebhook(message) {
        const webhookUrl = process.env.WEBHOOK_URL;
        if (!webhookUrl) {
            throw new Error('Webhook URL未配置');
        }
        await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: message }), // 很多webhook接受content字段
        });
    }

    async send(channel, message) {
        const adapters = {
            'whatsapp_baileys': this.sendWhatsAppBaileys,
            'bark': this.sendBark,
            'webhook': this.sendWebhook
        };
        if (!adapters[channel]) {
            throw new Error(`不支持的消息渠道: ${channel}`);
        }
        return adapters[channel](message);
    }

    // 发送到所有已配置的渠道
    async sendToAllChannels(message) {
        const channels = [];

        // 检查并收集所有已配置的渠道
        if (process.env.WHATSAPP_BAILEYS_ENABLED === 'true' && process.env.WHATSAPP_BAILEYS_RECIPIENT_PHONE) {
            channels.push('whatsapp_baileys');
        }

        if (process.env.BARK_URL) {
            channels.push('bark');
        }

        if (process.env.WEBHOOK_URL) {
            channels.push('webhook');
        }

        if (channels.length === 0) {
            throw new Error('没有配置任何通知渠道');
        }

        // 并行发送到所有已配置的渠道
        const results = await Promise.allSettled(
            channels.map(channel => this.send(channel, message))
        );

        // 记录结果
        const successful = [];
        const failed = [];

        results.forEach((result, index) => {
            if (result.status === 'fulfilled') {
                successful.push(channels[index]);
            } else {
                failed.push({ channel: channels[index], error: result.reason });
            }
        });

        return {
            successful,
            failed,
            total: channels.length,
            message: `成功发送到 ${successful.length}/${channels.length} 个渠道`
        };
    }
}

// Vercel Serverless Function for notification
module.exports = async (req, res) => {
  // Set CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  // Handle preflight request
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Only allow POST requests
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { channel, message } = req.body;

    if (!message) {
      return res.status(400).json({ error: '缺少message参数' });
    }

    const notificationService = new NotificationService();

    // 如果channel为'all'，则发送到所有已配置的渠道
    let result;
    if (channel === 'all' || channel === 'all_channels') {
      result = await notificationService.sendToAllChannels(message);
      return res.status(200).json({
        success: true,
        message: result.message,
        details: result
      });
    } else {
      if (!channel) {
        return res.status(400).json({ error: '缺少channel参数' });
      }
      await notificationService.send(channel, message);
      return res.status(200).json({ success: true, message: `消息已发送到 ${channel}` });
    }
  } catch (error) {
    console.error(`发送通知失败:`, error);
    return res.status(500).json({ error: error.message });
  }
};

module.exports.config = {
  runtime: 'nodejs',
};
