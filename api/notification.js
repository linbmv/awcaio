/* eslint-disable no-undef */
// /api/notification.js - 消息推送API

// 导入新的短连接WhatsApp服务
import whatsappShortService from './whatsapp-short.js';
import logger, { getCurrentTraceId } from '../backend/observability/logger/index.js';

// 统一的消息推送服务
class NotificationService {
    // 通过Baileys发送WhatsApp消息（短连接模式，参考用户脚本）
    async sendWhatsAppBaileys(message) {
        // 支持群组或个人号发送
        const recipientGroupId = process.env.WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID;
        const recipientPhone = process.env.WHATSAPP_BAILEYS_RECIPIENT_PHONE;
        const baileysEnabled = process.env.WHATSAPP_BAILEYS_ENABLED === 'true';

        // 优先使用群组ID，如果没有则使用个人号
        const recipient = recipientGroupId || recipientPhone;

        if (!baileysEnabled || !recipient) {
            logger.warn('WhatsApp Baileys 配置未设置 (WHATSAPP_BAILEYS_ENABLED=true, WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID 或 WHATSAPP_BAILEYS_RECIPIENT_PHONE)');
            return;
        }

        try {
            logger.info('使用短连接模式发送WhatsApp消息到:', { recipient });

            // 使用新的短连接服务（每次发送创建新连接，发送后关闭）
            const result = await whatsappShortService.sendMessage(
                recipient,
                message,
                2000  // 2秒延迟（参考用户脚本）
            );

            logger.info('WhatsApp消息发送成功');
            return result;
        } catch (error) {
            logger.error('发送 WhatsApp 消息失败:', { error: error.message });
            throw error;
        }
    }

    // 获取聊天记录功能
    async fetchChatMessages(groupId, options = {}) {
        try {
            logger.info('开始获取聊天记录...');

            const result = await whatsappShortService.fetchAndMarkMessages({
                groupId,
                markAsRead: true,
                limit: options.limit || 100,
                since: options.since || null
            });

            logger.info(`获取到 ${result.count} 条消息`);
            return result;
        } catch (error) {
            logger.error('获取聊天记录失败:', { error: error.message });
            throw error;
        }
    }

    // 获取增量消息（只获取新消息）
    async fetchNewMessages(groupId) {
        try {
            logger.debug('获取新消息...');

            const result = await whatsappShortService.fetchNewMessages(groupId);

            return result;
        } catch (error) {
            logger.error('获取新消息失败:', { error: error.message });
            throw error;
        }
    }

    // 通过Bark发送iOS通知
    async sendBark(message) {
        const barkKey = process.env.BARK_KEY;
        const barkUrl = process.env.BARK_URL;

        if (!barkKey) {
            logger.warn('Bark 配置未设置 (BARK_KEY)');
            return;
        }

        try {
            // 使用Bark API发送通知
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 15000); // 15秒超时

            const response = await fetch(`${barkUrl || 'https://api.day.app'}/${barkKey}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    body: message,
                    title: '读经追踪通知',
                    icon: 'https://example.com/icon.png',
                    sound: 'minuet.caf'
                }),
                signal: controller.signal
            });

            clearTimeout(timeoutId);

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(`发送 Bark 通知失败: ${errorData.error || response.statusText}`);
            }

            const result = await response.json();
            logger.info('Bark通知发送成功:', result);
            return result;
        } catch (error) {
            if (error.name === 'AbortError') {
                logger.error('发送 Bark 通知超时:', { error: error.message });
                throw new Error('发送通知超时');
            }
            logger.error('发送 Bark 通知失败:', { error: error.message });
            throw error;
        }
    }

    // 通过webhook发送通知
    async sendWebhook(message) {
        const webhookUrl = process.env.WEBHOOK_URL;

        if (!webhookUrl) {
            logger.warn('Webhook 配置未设置 (WEBHOOK_URL)');
            return;
        }

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 15000); // 15秒超时

            const response = await fetch(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    text: message,
                    title: '读经追踪通知'
                }),
                signal: controller.signal
            });

            clearTimeout(timeoutId);

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(`发送 Webhook 通知失败: ${errorData.error || response.statusText}`);
            }

            const result = await response.json();
            logger.info('Webhook通知发送成功:', result);
            return result;
        } catch (error) {
            if (error.name === 'AbortError') {
                logger.error('发送 Webhook 通知超时:', { error: error.message });
                throw new Error('发送通知超时');
            }
            logger.error('发送 Webhook 通知失败:', { error: error.message });
            throw error;
        }
    }

    // 统一的消息发送接口
    async send(channel, message) {
        logger.info(`开始通过渠道 ${channel} 发送消息...`);

        switch (channel) {
            case 'whatsapp':
            case 'whatsapp_baileys':
                return await this.sendWhatsAppBaileys(message);

            case 'bark':
                return await this.sendBark(message);

            case 'webhook':
                return await this.sendWebhook(message);

            case 'notification':
            default:
                logger.debug('默认通知渠道:', { message });
                return { success: true, message: '消息已处理', channel };
        }
    }
}

// 导出NotificationService类
export { NotificationService };

// Vercel Serverless Function for notification
const handler = async (req, res) => {
    // Set CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    const traceId =
        req.traceId ||
        req.headers?.['x-trace-id'] ||
        req.headers?.['x-request-id'] ||
        getCurrentTraceId();

    if (!res.getHeader('X-Trace-Id')) {
        res.setHeader('X-Trace-Id', traceId);
    }

    // Handle preflight request
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    // Only allow POST requests
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed', traceId });
    }

    try {
        const { channel, message } = req.body;

        if (!message) {
            return res.status(400).json({ error: '缺少message参数', traceId });
        }

        const notificationService = new NotificationService();
        await notificationService.send(channel || 'notification', message);

        res.status(200).json({
            success: true,
            message: `消息已通过渠道 ${channel || 'notification'} 发送`,
            traceId
        });
    } catch (error) {
        logger.error('Notification发送失败:', { traceId, error: error.message, stack: error.stack });
        res.status(500).json({ error: error.message, traceId });
    }
};

export default handler;
