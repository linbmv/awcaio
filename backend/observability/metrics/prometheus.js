// backend/observability/metrics/prometheus.js
import client from 'prom-client';

const register = new client.Registry();
client.collectDefaultMetrics({
  app: 'awcaio',
  timeout: 10000,
  register
});

export const httpRequestCounter = new client.Counter({
  name: 'http_requests_total',
  help: 'HTTP 请求计数',
  labelNames: ['method', 'path', 'status']
});

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP 请求耗时',
  labelNames: ['method', 'path', 'status'],
  buckets: [0.05, 0.1, 0.3, 0.5, 1, 2, 5]
});

export const whatsappConnectionStatus = new client.Gauge({
  name: 'whatsapp_connection_status',
  help: 'WhatsApp 连接状态（1=connected，0=disconnected）'
});

export const whatsappMessagesSent = new client.Counter({
  name: 'whatsapp_messages_total',
  help: 'WhatsApp 消息发送统计',
  labelNames: ['result'] // success / failure
});

export const businessUserGauge = new client.Gauge({
  name: 'business_users_total',
  help: '当前用户总数'
});

export const cronJobCounter = new client.Counter({
  name: 'cron_job_runs_total',
  help: 'Cron 任务执行统计',
  labelNames: ['job', 'status'] // success / failure
});

export const cronJobLastSuccessTimestamp = new client.Gauge({
  name: 'cron_job_last_success_timestamp',
  help: 'Cron 任务最后一次成功执行的时间戳（Unix 秒）',
  labelNames: ['job']
});

// WhatsApp 连接相关指标
export const whatsappHeartbeatSuccess = new client.Counter({
  name: 'whatsapp_heartbeat_success_total',
  help: 'WhatsApp 心跳成功次数',
  labelNames: ['connection_id']
});

export const whatsappHeartbeatFailure = new client.Counter({
  name: 'whatsapp_heartbeat_failure_total',
  help: 'WhatsApp 心跳失败次数',
  labelNames: ['connection_id', 'error_type']
});

export const whatsappConnectionClosed = new client.Counter({
  name: 'whatsapp_connection_closed_total',
  help: 'WhatsApp 连接关闭次数',
  labelNames: ['reason']
});

export const whatsappConnectionRetry = new client.Counter({
  name: 'whatsapp_connection_retry_total',
  help: 'WhatsApp 连接重试次数',
  labelNames: ['attempt']
});

export const whatsappConnectionSuccess = new client.Counter({
  name: 'whatsapp_connection_success_total',
  help: 'WhatsApp 连接成功次数',
  labelNames: ['connection_type']
});

export async function getMetrics() {
  return register.metrics();
}

// 将所有 metric 注册到 registry
[
  httpRequestCounter,
  httpRequestDuration,
  whatsappConnectionStatus,
  whatsappMessagesSent,
  businessUserGauge,
  cronJobCounter,
  cronJobLastSuccessTimestamp,
  whatsappHeartbeatSuccess,
  whatsappHeartbeatFailure,
  whatsappConnectionClosed,
  whatsappConnectionRetry,
  whatsappConnectionSuccess
].forEach(metric => register.registerMetric(metric));

export default register;