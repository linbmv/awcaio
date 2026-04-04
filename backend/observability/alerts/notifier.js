// backend/observability/alerts/notifier.js
import logger from '../logger/index.js';
// Node.js 18+ 内置 fetch
const fetch = globalThis.fetch;

// 限流：记录最近发送的通知
const recentAlerts = new Map();
const ALERT_COOLDOWN = 60000; // 1分钟内相同错误只通知一次

/**
 * 清理敏感信息
 */
export function sanitizeMessage(message) {
  if (!message) return '';

  // 移除可能的敏感信息
  return message
    .replace(/password[=:]\s*\S+/gi, 'password=***')
    .replace(/token[=:]\s*\S+/gi, 'token=***')
    .replace(/key[=:]\s*\S+/gi, 'key=***')
    .replace(/secret[=:]\s*\S+/gi, 'secret=***')
    .substring(0, 200); // 限制长度
}

/**
 * 检查是否应该发送通知（限流）
 */
function shouldSendNotification(title, severity) {
  const key = `${title}:${severity}`;
  const lastSent = recentAlerts.get(key);

  if (lastSent && Date.now() - lastSent < ALERT_COOLDOWN) {
    return false;
  }

  recentAlerts.set(key, Date.now());

  // 清理过期记录
  if (recentAlerts.size > 100) {
    const now = Date.now();
    for (const [k, time] of recentAlerts.entries()) {
      if (now - time > ALERT_COOLDOWN) {
        recentAlerts.delete(k);
      }
    }
  }

  return true;
}

/**
 * 通过 Bark 发送 iOS 通知
 */
async function sendBarkNotification(title, message, severity) {
  const barkKey = process.env.BARK_KEY;
  const barkUrl = process.env.BARK_URL || 'https://api.day.app';

  if (!barkKey) {
    logger.warn('Bark 配置未设置 (BARK_KEY)');
    return { success: false, reason: 'Bark未配置' };
  }

  // 限流检查
  if (!shouldSendNotification(title, severity)) {
    logger.info('Bark 通知已限流（1分钟内重复）');
    return { success: false, reason: '限流' };
  }

  // 清理敏感信息
  const sanitizedMessage = sanitizeMessage(message);

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    const response = await fetch(`${barkUrl}/${barkKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: title || '系统通知',
        body: sanitizedMessage,
        sound: 'alarm.caf',
        group: 'awcaio'
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`Bark API 返回错误: ${response.status}`);
    }

    logger.info('Bark 通知发送成功');
    return { success: true };
  } catch (error) {
    if (error.name === 'AbortError') {
      logger.error('Bark 通知发送超时');
    } else {
      logger.error('Bark 通知发送失败:', error);
    }
    return { success: false, error: error.message };
  }
}

/**
 * 发送警报通知
 * @param {object} alert - 警报对象
 * @param {string} alert.title - 警报标题
 * @param {string} alert.message - 警报消息
 * @param {string} alert.severity - 严重程度 (info, warning, error, critical)
 * @param {object} alert.metadata - 额外元数据
 */
export async function sendAlert(alert) {
  const { title, message, severity = 'info', metadata = {}, notifyBark = false } = alert;
  const safeMessage = sanitizeMessage(message);'} invalid maybe? use valid json.{

  try {
    // 记录到日志
    const logMethod = severity === 'critical' ? 'error' :
                     severity === 'error' ? 'error' :
                     severity === 'warning' ? 'warn' : 'info';

    logger[logMethod](`[Alert] ${title}: ${safeMessage}`, {
      severity,
      metadata,
      timestamp: new Date().toISOString()
    });

    // 对于 error / critical，或显式要求 notifyBark 的场景，发送 Bark 通知
    if (severity === 'error' || severity === 'critical' || notifyBark) {
      const severityEmoji = severity === 'critical' ? '🚨' : '⚠️';
      const barkResult = await sendBarkNotification(
        `${severityEmoji} ${title}`,
        safeMessage,
        severity
      );

      if (!barkResult.success) {
        const failureReason = barkResult.reason || barkResult.error || 'Bark通知发送失败';
        logger.warn('Bark 通知发送失败:', failureReason);
        if (severity === 'critical') {
          return { success: false, error: failureReason };
        }
      }
    }

    return { success: true, alertId: generateAlertId() };
  } catch (error) {
    logger.error('Failed to send alert:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 生成警报ID
 */
function generateAlertId() {
  return `alert_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}