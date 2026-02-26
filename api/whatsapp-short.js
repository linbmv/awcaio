/* eslint-disable no-undef */
// WhatsApp 短连接服务（复用增强服务的稳定连接）
// 核心思想：使用增强服务的已建立连接，简化发送逻辑

// 直接使用增强服务的连接
import enhancedWhatsAppService from './whatsapp-enhanced.js';
import logger from '../backend/observability/logger/enhanced.js';
import { formatPhoneNumber } from './_lib/user-mapping.js';

class WhatsAppShortService {
    // 编码处理函数：确保UTF-8编码正确（针对Windows环境）
    ensureUtf8(str) {
        if (typeof str !== 'string') return str;
        try {
            // 使用Buffer确保UTF-8编码正确
            return Buffer.from(str, 'utf8').toString('utf8');
        } catch (error) {
            return str;
        }
    }

    // 发送消息（复用增强服务的连接）
    async sendMessage(recipient, message, maxRetries = 3, timeoutMs = 60000) {
        logger.info(`开始发送消息到: ${recipient}`);
        logger.debug(`消息内容: ${this.ensureUtf8(message).substring(0, 50)}...`);

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            logger.debug(`尝试 ${attempt}/${maxRetries}`);

            try {
                // 检查增强服务连接是否可用
                if (!enhancedWhatsAppService.isConnected()) {
                    throw new Error('WhatsApp服务未连接');
                }

                // 使用增强服务发送消息（但不启用复杂的重试逻辑）
                const result = await this.sendWithEnhancedService(recipient, message, timeoutMs);
                logger.info('消息发送成功:', { messageId: result?.key?.id });
                return result;
            } catch (error) {
                logger.error(`尝试 ${attempt} 失败:`, { error: error.message });

                // 判断是否应该重试
                const shouldRetry = this.shouldRetryError(error) && attempt < maxRetries;
                if (shouldRetry) {
                    logger.debug('等待 2 秒后重试...');
                    await this.delay(2000);
                } else {
                    throw error;
                }
            }
        }

        throw new Error('所有重试均失败');
    }

    // 使用增强服务发送消息（简化版）
    async sendWithEnhancedService(recipient, message, timeoutMs) {
        // 直接调用enhanced服务的sendMessage，但不传递重试参数
        // 这样可以复用enhanced服务的稳定连接，避免重复创建连接的问题
        return new Promise(async (resolve, reject) => {
            try {
                // 检查连接
                if (!enhancedWhatsAppService.isConnected()) {
                    reject(new Error('WhatsApp服务未连接'));
                    return;
                }

                // 直接发送消息，不使用复杂的重试逻辑
                const formattedNumber = this.formatNumber(recipient);

                // 检查是否需要处理mentions
                const { text, mentionedJids } = await this.processMentions(message, recipient);

                // 准备消息选项
                const messageOptions = { text };

                // 如果有提及的用户，添加到消息选项中
                if (mentionedJids && mentionedJids.length > 0) {
                    messageOptions.mentions = mentionedJids;
                    logger.debug(`准备提及 ${mentionedJids.length} 个用户:`, { mentionedJids });
                }

                const result = await enhancedWhatsAppService.sock.sendMessage(formattedNumber, messageOptions);
                resolve(result);
            } catch (error) {
                reject(error);
            }
        });
    }

    // 处理消息中的mentions
    async processMentions(text, recipient) {
        try {
            // 识别消息中的@提及模式
            const mentionRegex = /@([^\s]+)/g;
            let matches = [...text.matchAll(mentionRegex)];
            let mentionedJids = [];

            for (const match of matches) {
                const username = match[1];

                // 使用增强服务中的方法查找联系人
                const contact = enhancedWhatsAppService.findContactByUsername(username);

                if (contact && contact.jid) {
                    mentionedJids.push(contact.jid);
                }
            }

            return { text, mentionedJids };
        } catch (error) {
            logger.error('处理mentions失败:', { error: error.message });
            // 如果处理mentions失败，返回原始文本和空的mentions数组
            return { text, mentionedJids: [] };
        }
    }

    // 判断错误是否应该重试
    shouldRetryError(error) {
        const message = error.message || '';
        return message.includes('timeout') ||
               message.includes('xml-not-well-formed') ||
               message.includes('Stream Errored') ||
               message.includes('Connection Closed') ||
               message.includes('socket');
    }

    // 格式化电话号码
    formatNumber(number) {
        return formatPhoneNumber(number);
    }

    // 延迟函数
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

// 导出单例
export default new WhatsAppShortService();
