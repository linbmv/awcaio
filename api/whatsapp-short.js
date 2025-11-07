/* eslint-disable no-undef */
// WhatsApp 短连接服务（复用增强服务的稳定连接）
// 核心思想：使用增强服务的已建立连接，简化发送逻辑

// 直接使用增强服务的连接
import enhancedWhatsAppService from './whatsapp-enhanced.js';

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
        console.log(`📤 开始发送消息到: ${recipient}`);
        console.log(`📝 消息内容: ${this.ensureUtf8(message).substring(0, 50)}...`);

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            console.log(`🔄 尝试 ${attempt}/${maxRetries}`);

            try {
                // 检查增强服务连接是否可用
                if (!enhancedWhatsAppService.isConnected()) {
                    throw new Error('WhatsApp服务未连接');
                }

                // 使用增强服务发送消息（但不启用复杂的重试逻辑）
                const result = await this.sendWithEnhancedService(recipient, message, timeoutMs);
                console.log('✅ 消息发送成功:', result?.key?.id);
                return result;
            } catch (error) {
                console.error(`❌ 尝试 ${attempt} 失败:`, error.message);

                // 判断是否应该重试
                const shouldRetry = this.shouldRetryError(error) && attempt < maxRetries;
                if (shouldRetry) {
                    console.log('⏳ 等待 2 秒后重试...');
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
                const result = await enhancedWhatsAppService.sock.sendMessage(formattedNumber, { text: message });
                resolve(result);
            } catch (error) {
                reject(error);
            }
        });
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
        if (number.includes('@')) return number;
        if (number.includes('g.us')) return number;
        if (/^\d+$/.test(number)) return `${number}@s.whatsapp.net`;
        return number;
    }

    // 延迟函数
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

// 导出单例
export default new WhatsAppShortService();
