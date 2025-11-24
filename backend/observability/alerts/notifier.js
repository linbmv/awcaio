// backend/observability/alerts/notifier.js
import logger from '../logger/index.js';

/**
 * 发送警报通知
 * @param {object} alert - 警报对象
 * @param {string} alert.title - 警报标题
 * @param {string} alert.message - 警报消息
 * @param {string} alert.severity - 严重程度 (info, warning, error, critical)
 * @param {object} alert.metadata - 额外元数据
 */
export async function sendAlert(alert) {
  const { title, message, severity = 'info', metadata = {} } = alert;

  try {
    // 记录到日志
    const logMethod = severity === 'critical' ? 'error' :
                     severity === 'error' ? 'error' :
                     severity === 'warning' ? 'warn' : 'info';

    logger[logMethod](`[Alert] ${title}: ${message}`, {
      severity,
      metadata,
      timestamp: new Date().toISOString()
    });

    // 在生产环境中，这里可以扩展为发送到外部系统
    // 例如：发送邮件、Slack、钉钉、企业微信等
    if (process.env.NODE_ENV === 'production') {
      // TODO: 实现生产环境警报通知
      console.log(`[Production Alert] ${title}: ${message}`);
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