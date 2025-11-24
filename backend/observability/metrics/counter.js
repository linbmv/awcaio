// backend/observability/metrics/counter.js
import {
  httpRequestCounter,
  whatsappMessagesSent,
  cronJobCounter,
  whatsappHeartbeatSuccess,
  whatsappHeartbeatFailure,
  whatsappConnectionClosed,
  whatsappConnectionRetry,
  whatsappConnectionReconnect,
  whatsappConnectionSuccess
} from './prometheus.js';
import logger from '../logger/index.js';

/**
 * 增加计数器
 * @param {string} counterName - 计数器名称
 * @param {object} labels - 标签对象
 */
export function incrementCounter(counterName, labels = {}) {
  try {
    switch (counterName) {
      case 'whatsapp_heartbeat_success_total':
        // WhatsApp心跳成功计数器
        whatsappHeartbeatSuccess.inc({ connection_id: labels.connection_id || 'default' });
        break;

      case 'whatsapp_heartbeat_failure_total':
        // WhatsApp心跳失败计数器
        whatsappHeartbeatFailure.inc({
          connection_id: labels.connection_id || 'default',
          error_type: labels.error_type || 'unknown'
        });
        break;

      case 'whatsapp_connection_closed_total':
        // WhatsApp连接关闭计数器
        whatsappConnectionClosed.inc({ reason: labels.reason || 'unknown' });
        break;

      case 'whatsapp_connection_retry_total':
        // WhatsApp连接重试计数器
        whatsappConnectionRetry.inc({ attempt: labels.attempt || '1' });
        break;

      case 'whatsapp_connection_reconnect_total':
        // WhatsApp连接重连计数器
        whatsappConnectionReconnect.inc({ success: labels.success || 'true' });
        break;

      case 'whatsapp_connection_success_total':
        // WhatsApp连接成功计数器
        whatsappConnectionSuccess.inc({ connection_type: labels.connection_type || 'default' });
        break;

      case 'whatsapp_messages_sent_success':
      case 'whatsapp_messages_sent_failure':
        // WhatsApp消息发送计数器
        whatsappMessagesSent.inc({ result: labels.result || 'unknown' });
        break;

      case 'cron_job_success_total':
      case 'cron_job_failure_total':
        // Cron任务计数器
        cronJobCounter.inc({
          job: labels.job || 'unknown',
          status: labels.status || 'unknown'
        });
        break;

      default:
        // HTTP请求计数器
        httpRequestCounter.inc({
          method: labels.method || 'GET',
          path: labels.path || '/',
          status: labels.status || 200
        });
    }
  } catch (error) {
    console.error('[Metrics] Error incrementing counter:', error);
  }
}