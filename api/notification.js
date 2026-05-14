/* eslint-disable no-undef */
// /api/notification.js - 消息推送API

import { sendText } from './_lib/message-sender.js';
import { requireAdminAuth } from '../backend/middleware/auth.js';
import logger, { getCurrentTraceId } from '../backend/observability/logger/index.js';

class NotificationService {
    async sendWhatsAppBaileys(message) {
        const recipientGroupId = process.env.WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID;
        const recipientPhone = process.env.WHATSAPP_BAILEYS_RECIPIENT_PHONE;
        const baileysEnabled = process.env.WHATSAPP_BAILEYS_ENABLED === 'true';
        const recipient = recipientGroupId || recipientPhone;

        if (!baileysEnabled || !recipient) {
            logger.warn('WhatsApp Baileys 配置未设置 (WHATSAPP_BAILEYS_ENABLED=true, WHATSAPP_BAILEYS_RECIPIENT_GROUP_ID 或 WHATSAPP_BAILEYS_RECIPIENT_PHONE)');
            return;
        }

        try {
            logger.info('发送WhatsApp消息到:', { recipient });
            const result = await sendText(recipient, message);
            logger.info('WhatsApp消息发送成功');
            return result;
        } catch (error) {
            logger.error('发送 WhatsApp 消息失败:', { error: error.message });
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

function resolveAllowedOrigin(req) {
    const origin = req.headers?.origin;
    if (!origin) return null;
    const configuredOrigins = (process.env.ALLOWED_ORIGINS || process.env.CORS_ORIGIN || '')
        .split(',')
        .map(item => item.trim())
        .filter(Boolean);
    if (configuredOrigins.includes('*') || configuredOrigins.includes(origin)) {
        return origin;
    }
    return null;
}

function setCorsHeaders(req, res) {
    const allowedOrigin = resolveAllowedOrigin(req);
    if (allowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
        res.setHeader('Vary', 'Origin');
    } else {
        res.removeHeader?.('Access-Control-Allow-Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function requireNotificationAdmin(req, res, traceId) {
    return new Promise(resolve => {
        requireAdminAuth(req, res, error => {
            if (!error) {
                resolve(true);
                return;
            }
            const statusCode = error.statusCode || 401;
            res.status(statusCode).json({
                error: error.message || '未授权的访问',
                code: error.code || 'UNAUTHENTICATED',
                traceId
            });
            resolve(false);
        });
    });
}

// Vercel Serverless Function for notification
const handler = async (req, res) => {
    setCorsHeaders(req, res);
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

    if (!(await requireNotificationAdmin(req, res, traceId))) {
        return;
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
