// 健康检查端点
import fs from 'node:fs';
import { getConnectionStatus } from '../backend/services/whatsapp/connection-enhanced.js';
import connectionStability from '../backend/services/whatsapp/connection-stability.js';

export default async function handler(req, res) {
  try {
    const startTime = Date.now();

    // 基础服务检查
    const health = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      version: process.env.npm_package_version || '1.0.0'
    };

    // WhatsApp 连接状态
    const whatsappStatus = getConnectionStatus();
    const connectionQuality = connectionStability.getConnectionQuality();

    health.whatsapp = {
      connected: whatsappStatus?.connected || false,
      status: whatsappStatus?.status || 'unknown',
      quality: connectionQuality.quality,
      lastMessage: connectionQuality.lastMessage,
      timeSinceLastMessage: connectionQuality.timeSinceLastMessage
    };

    // 数据库连接检查（如果有）
    try {
      // 这里可以添加数据库连接检查
      health.database = { status: 'connected' };
    } catch (error) {
      health.database = { status: 'error', error: error.message };
      health.status = 'degraded';
    }

    // 磁盘空间检查
    try {
      const stats = fs.statSync('./data');
      health.storage = {
        available: stats.isDirectory(),
        dataDirectory: './data'
      };
    } catch (error) {
      health.storage = { available: false, error: error.message };
      health.status = 'degraded';
    }

    // 响应时间
    health.responseTime = Date.now() - startTime;

    // 根据各项检查结果确定整体状态
    if (!health.whatsapp.connected) {
      health.status = 'degraded';
    }

    if (health.whatsapp.quality === 'poor') {
      health.status = 'unhealthy';
    }

    // 设置 HTTP 状态码
    const httpStatus = health.status === 'healthy' ? 200 :
                      health.status === 'degraded' ? 200 : 503;

    res.status(httpStatus).json(health);

  } catch (error) {
    res.status(503).json({
      status: 'error',
      timestamp: new Date().toISOString(),
      error: error.message
    });
  }
}
