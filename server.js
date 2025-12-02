import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path, { dirname } from 'path';
import cron from 'node-cron';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { errorHandler, setupGlobalErrorHandlers } from './backend/middleware/error-handler.js';
import { signTokens } from './backend/auth/jwt.js';
import { validateEnvOrExit } from './config/env-validator.js';
import { validateBodyCollect, validators as v } from './backend/middleware/validation.js';
import { buildLoginRateLimiter } from './backend/middleware/rate-limit.js';
import configDefault from './config/default.js';

// For compatibility with CommonJS-style path operations
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// 启动前强制校验关键环境变量与口令强度
validateEnvOrExit();
console.log('✅ 必需环境变量已就绪: APP_PASSWORD, ADMIN_SECRET, JWT_SECRET');

// 导入模块
import { db as dbModule, stopLocalDbTasks } from './backend/data-store.js';
import { startScheduler, stopScheduler as stopBackupScheduler } from './backend/backup-manager.js';
const getUtilsModule = async () => await import('./backend/utils.js');
const getWhatsAppRoutes = async () => {
  const whatsappRoutesModule = await import('./api/whatsapp-api.js');
  return whatsappRoutesModule.default;
};
const getScraperModule = async () => await import('./backend/scraper.js');
const getWhatsAppEnhancedModule = async () => {
  const whatsappModule = await import('./api/whatsapp-enhanced.js');
  return whatsappModule.default || whatsappModule;
};
const getMessageSchedulerModule = async () => {
  const schedulerModule = await import('./backend/scheduler.js');
  return schedulerModule.default;
};
const getReadingReportParserModule = async () => {
  const parserModule = await import('./backend/reading-report-parser.js');
  return parserModule.default;
};
const getDebugSchedulerModule = async () => {
  const debugModule = await import('./backend/debug-scheduler.js');
  return debugModule.default;
};
const utilsModule = await getUtilsModule();
const { generateStatisticsText, validateUser } = utilsModule;
const ASSISTANT_ALLOWED_USER_FIELDS = ['isRead', 'unreadDays', 'frozen'];
const whatsappRoutes = await getWhatsAppRoutes();
const scraperModule = await getScraperModule();

// 导入增强连接管理模块
import {
  getService as getWhatsAppService,
  ensureConnected,
  getConnectionStatus,
  onStatusChange,
  scheduleConnectionWindows,
  disconnect as disconnectWhatsApp
} from './backend/services/whatsapp/connection-enhanced.js';

// 导入统一认证中间件
import { requireAdminAuth, requireAssistantAuth, requireAuthBearer } from './backend/middleware/auth.js';
import { loginHandler } from './backend/routes/auth-login.js';

// 导入监控模块
import { prometheusHttpMetrics } from './backend/observability/metrics/http-middleware.js';
import {
  getMetrics,
  whatsappConnectionStatus,
  whatsappMessagesSent,
  whatsappConnectionSuccess,
  whatsappConnectionClosed,
  businessUserGauge,
  cronJobCounter
} from './backend/observability/metrics/prometheus.js';

// 全局WhatsApp服务实例（使用增强连接管理）
let whatsappServiceInstance = null;
let serverInstance = null;
let shuttingDown = false;

// 初始化WhatsApp服务（使用增强连接管理）
const initWhatsAppService = async () => {
    if (!whatsappServiceInstance) {
        whatsappServiceInstance = await getWhatsAppService();
    }
    return whatsappServiceInstance;
};

// 优雅关闭，集中释放资源
async function gracefulShutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`🛑 接收到 ${reason}，开始优雅关闭...`);

  try {
    global.messageScheduler?.stop?.();
  } catch (error) {
    console.error('停止定时消息调度失败:', error);
  }

  try {
    global.autoCheckinService?.stop?.();
  } catch (error) {
    console.error('停止自动打卡失败:', error);
  }

  try {
    stopBackupScheduler?.();
  } catch (error) {
    console.error('停止备份调度失败:', error);
  }

  try {
    await disconnectWhatsApp();
  } catch (error) {
    console.error('断开 WhatsApp 失败:', error);
  }

  try {
    stopLocalDbTasks?.();
  } catch (error) {
    console.error('停止本地定时任务失败:', error);
  }

  if (serverInstance) {
    await new Promise(resolve => serverInstance.close(resolve));
  }

  process.exit(exitCode);
}

['SIGINT', 'SIGTERM'].forEach(signal => {
  process.once(signal, () => gracefulShutdown(signal, 0));
});

const app = express();
app.use(cors());
// 显式设置UTF-8编码以支持中文
app.use(express.json({ encoding: 'utf-8' }));

// 添加Prometheus监控中间件
app.use(prometheusHttpMetrics);

// WhatsApp 状态 API（需要助手权限）
app.get('/api/whatsapp/status', requireAssistantAuth, async (req, res) => {
    try {
        const service = await initWhatsAppService();
        const isConnected = service.isConnected();

        // 更新Prometheus指标
        whatsappConnectionStatus.set(isConnected ? 1 : 0);

        res.json({
            connected: isConnected,
            queueLength: service.sendQueue?.length || 0
        });
    } catch (error) {
        whatsappConnectionStatus.set(0);
        res.json({ connected: false, error: error.message });
    }
});

// 删除重复路由，统一使用 api/whatsapp-api.js 中的实时获取逻辑

app.post('/api/whatsapp/contacts', requireAdminAuth, async (req, res) => {
    try {
        const fs = await import('fs/promises');
        const path = await import('path');
        const contactsFile = path.join(process.cwd(), 'data', 'whatsapp-contacts.json');

        const data = {
            contacts: req.body.contacts || [],
            groups: req.body.groups || [],
            lastUpdate: new Date().toISOString()
        };

        await fs.writeFile(contactsFile, JSON.stringify(data, null, 2), 'utf-8');
        res.json({ success: true, message: '联系人已保存' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/whatsapp/connect', requireAdminAuth, async (req, res) => {
    try {
        const service = await initWhatsAppService();
        if (service.isConnected()) {
            return res.json({ success: true, message: '已经连接' });
        }
        await ensureConnected(true); // 使用增强连接管理，强制重连

        // 记录连接成功指标
        whatsappConnectionSuccess.inc({ connection_type: 'manual' });
        whatsappConnectionStatus.set(1);

        res.json({ success: true, message: '连接成功' });
    } catch (error) {
        whatsappConnectionStatus.set(0);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/whatsapp/logout', requireAdminAuth, async (req, res) => {
    try {
        const service = await initWhatsAppService();
        if (service.sock) {
            await service.sock.logout();
        }
        whatsappConnectionStatus.set(0);
        res.json({ success: true, message: '已断开连接' });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// 使用WhatsApp API路由
app.use('/api/whatsapp', whatsappRoutes);

// 使用通知API路由
const getNotificationModule = async () => {
  const notificationModule = await import('./api/notification.js');
  return notificationModule.default;
};
const notificationHandler = await getNotificationModule();
app.use('/api/notification', notificationHandler);

// 本地环境服务构建后的静态文件
const staticDir = 'frontend/dist';
const staticPath = path.join(__dirname, staticDir);
if (fs.existsSync(staticPath)) {
  app.use(express.static(staticPath));
} else {
  console.warn(`警告: 静态文件目录 ${staticPath} 不存在`);
}

// --- API 路由 ---
// 获取所有用户
app.get('/api/users', requireAssistantAuth, async (req, res) => {
    try {
        const users = await dbModule.getUsers();
        res.json(users);
    } catch (error) {
        res.status(500).json({ error: '获取用户列表失败' });
    }
});

// 获取单个用户
app.get('/api/users/:id', requireAdminAuth, async (req, res) => {
    try {
        const user = await dbModule.getUserById(req.params.id);
        if (!user) {
            return res.status(404).json({ error: '用户不存在' });
        }
        res.json(user);
    } catch (error) {
        res.status(500).json({ error: '获取用户失败' });
    }
});

// 添加用户
app.post('/api/users', requireAdminAuth, validateBodyCollect({
    names: [v.required, v.array]
}), async (req, res) => {
    try {
        const { names } = req.body;
        if (names.length === 0) {
            return res.status(400).json({ error: '用户名列表不能为空' });
        }

        const createdUsers = [];
        for (const name of names) {
            if (!validateUser({ name })) {
                return res.status(400).json({ error: `用户名 "${name}" 无效` });
            }
            const user = await dbModule.addUser({ name, isRead: false, unreadDays: 1, frozen: false, createdAt: new Date().toISOString() });
            createdUsers.push(user);
        }
        res.status(201).json(createdUsers);
    } catch (error) {
        res.status(500).json({ error: '添加用户失败' });
    }
});

// 更新用户
app.put('/api/users/:id', requireAssistantAuth, async (req, res) => {
    try {
        const requestBody = req.body || {};
        const actorRole = req.admin?.role || 'admin';
        let updates = requestBody;

        if (actorRole === 'assistant') {
            const disallowedFields = Object.keys(requestBody).filter(
                key => !ASSISTANT_ALLOWED_USER_FIELDS.includes(key)
            );

            if (disallowedFields.length) {
                return res.status(403).json({
                    error: '助理仅能修改读经状态相关字段',
                    disallowedFields
                });
            }

            const filteredUpdates = {};
            for (const field of ASSISTANT_ALLOWED_USER_FIELDS) {
                if (Object.prototype.hasOwnProperty.call(requestBody, field)) {
                    filteredUpdates[field] = requestBody[field];
                }
            }

            if (Object.keys(filteredUpdates).length === 0) {
                return res.status(400).json({ error: '请提供读经状态字段（isRead、unreadDays、frozen）' });
            }

            updates = filteredUpdates;
        }

        const updatedUser = await dbModule.updateUser(req.params.id, updates);
        if (!updatedUser) {
            return res.status(404).json({ error: '用户不存在' });
        }
        res.json(updatedUser);
    } catch (error) {
        res.status(500).json({ error: '更新用户失败' });
    }
});

// 删除用户
app.delete('/api/users/:id', requireAdminAuth, async (req, res) => {
    try {
        const result = await dbModule.deleteUser(req.params.id);
        if (!result) {
            return res.status(404).json({ error: '用户不存在' });
        }
        res.json({ message: '用户删除成功' });
    } catch (error) {
        res.status(500).json({ error: '删除用户失败' });
    }
});

// 获取统计信息
app.get('/api/statistics', requireAssistantAuth, async (req, res) => {
    try {
        const users = await dbModule.getUsers();
        const statsText = generateStatisticsText(users);
        res.json({ statistics: statsText });
    } catch (error) {
        res.status(500).json({ error: '获取统计信息失败' });
    }
});

// 发送统计信息
app.post('/api/send-statistics', requireAdminAuth, async (req, res) => {
    try {
        // 这里可以添加发送到WhatsApp等的逻辑
        const { statistics } = req.body;
        console.log('Sending statistics:', statistics);
        res.json({ success: true, message: '统计信息已发送' });
    } catch (error) {
        res.status(500).json({ error: '发送统计信息失败' });
    }
});

// 调试器控制API
app.get('/api/debug/status', requireAdminAuth, (req, res) => {
    try {
        const debugScheduler = global.debugScheduler;
        if (!debugScheduler) {
            return res.status(503).json({ error: '调试器服务未启动' });
        }

        const next = debugScheduler.getNextSchedule();
        res.json({
            enabled: debugScheduler.debugEnabled,
            currentSchedule: debugScheduler.currentSchedule,
            nextSchedule: next
        });
    } catch (error) {
        res.status(500).json({ error: '获取调试器状态失败' });
    }
});

app.post('/api/debug/toggle', requireAdminAuth, (req, res) => {
    try {
        const debugScheduler = global.debugScheduler;
        if (!debugScheduler) {
            return res.status(503).json({ error: '调试器服务未启动' });
        }

        const { enabled } = req.body;
        if (enabled) {
            debugScheduler.enableDebug({ reason: '手动启用', start: 'N/A', end: 'N/A', priority: 'manual' }, true);
        } else {
            debugScheduler.disableDebug(true);
        }

        res.json({ success: true, enabled: debugScheduler.debugEnabled, manualOverride: debugScheduler.manualOverride });
    } catch (error) {
        res.status(500).json({ error: '切换调试器状态失败' });
    }
});

// 通过特定渠道发送统计信息 (使用增强连接管理)
app.post('/api/statistics-to-channel', requireAssistantAuth, async (req, res) => {
    try {
        const { groupId, customStats } = req.body;

        if (!groupId) {
            return res.status(400).json({ error: '必须提供 groupId' });
        }

        console.log(`[API] 收到请求: 发送统计到群组 ${groupId}`);

        // 使用增强连接管理确保连接
        const whatsappService = await ensureConnected();

        if (!whatsappService.isConnected()) {
            console.warn('[API] WhatsApp 未连接，无法发送统计。');
            return res.status(503).json({ error: 'WhatsApp 服务未连接，请稍后重试' });
        }

        if (customStats && typeof customStats === 'string' && customStats.trim()) {
            const { sendText } = await import('./api/_lib/message-sender.js');
            await sendText(groupId, customStats);
        } else {
            await whatsappService.generateAndSendStatistic(groupId, 'api-request');
        }

        // 记录消息发送成功指标
        whatsappMessagesSent.inc({ result: 'success' });

        res.json({
            success: true,
            message: `统计报告已成功发送到群组 ${groupId}。请在 WhatsApp 中查看。`
        });

    } catch (error) {
        console.error('发送统计信息失败:', error);
        // 记录消息发送失败指标
        whatsappMessagesSent.inc({ result: 'failure' });
        res.status(500).json({ error: error.message });
    }
});

// Token 认证登录(加入速率限制)
const loginRateLimiter = buildLoginRateLimiter(configDefault.rateLimit?.login);
app.post('/api/auth/login', loginRateLimiter, loginHandler);

// 验证会话
app.get('/api/auth/session', requireAssistantAuth, (req, res) => {
    res.json({ authenticated: true, admin: req.admin });
});

// API Token 管理
import { generateApiToken, listApiTokens, deleteApiToken } from './backend/routes/api-token.js';
app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
app.get('/api/auth/tokens', requireAdminAuth, listApiTokens);
app.delete('/api/auth/tokens/:id', requireAdminAuth, deleteApiToken);

// 设备管理
import { listDevices, trustDevice, revokeDevice, deleteDevice, renameDevice } from './backend/routes/device-manager.js';
app.get('/api/auth/devices', requireAdminAuth, listDevices);
app.post('/api/auth/devices/:id/trust', requireAdminAuth, trustDevice);
app.post('/api/auth/devices/:id/revoke', requireAdminAuth, revokeDevice);
app.delete('/api/auth/devices/:id', requireAdminAuth, deleteDevice);
app.put('/api/auth/devices/:id/name', requireAdminAuth, renameDevice);

// 全局调度器启停
app.post('/api/scheduler/start', requireAdminAuth, async (req, res) => {
    try {
        const scheduler = global.messageScheduler;
        if (!scheduler) {
            return res.status(500).json({ success: false, error: '调度器未初始化' });
        }
        try { scheduler.stop(); } catch {}
        await scheduler.start();
        res.json({ success: true, message: '调度器已启动' });
    } catch (error) {
        console.error('启动调度器失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/scheduler/stop', requireAdminAuth, async (req, res) => {
    try {
        const scheduler = global.messageScheduler;
        if (!scheduler) {
            return res.json({ success: true, message: '调度器未初始化' });
        }
        scheduler.stop();
        res.json({ success: true, message: '调度器已停止' });
    } catch (error) {
        console.error('停止调度器失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Prometheus metrics导出端点
app.get('/metrics', requireAdminAuth, async (req, res) => {
  try {
    const metrics = await getMetrics();
    res.set('Content-Type', 'text/plain');
    res.send(metrics);
  } catch (error) {
    console.error('获取metrics失败:', error);
    res.status(500).send('Error generating metrics');
  }
});

// 自动打卡启停
app.post('/api/auto-checkin/enable', requireAdminAuth, async (req, res) => {
    try {
        console.log('[调试] 启用自动打卡 - 开始');
        const config = await dbModule.getAutoCheckinConfig();
        console.log('[调试] 启用自动打卡 - 当前配置:', JSON.stringify(config));
        config.enabled = true;
        await dbModule.saveAutoCheckinConfig(config);
        console.log('[调试] 启用自动打卡 - 配置已保存');
        const service = global.autoCheckinService;
        console.log('[调试] 启用自动打卡 - 服务实例存在:', !!service);
        if (service) {
            await service.start();
            console.log('[调试] 启用自动打卡 - 服务已启动');
        }
        res.json({ success: true, message: '自动打卡已启用' });
    } catch (error) {
        console.error('启用自动打卡失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/auto-checkin/disable', requireAdminAuth, async (req, res) => {
    try {
        const config = await dbModule.getAutoCheckinConfig();
        config.enabled = false;
        await dbModule.saveAutoCheckinConfig(config);
        const service = global.autoCheckinService;
        if (service) {
            service.stop();
        }
        res.json({ success: true, message: '自动打卡已禁用' });
    } catch (error) {
        console.error('禁用自动打卡失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// --- 定时任务 ---
const { getBibleReadingPlanForWeek, getBibleReadingPlanForYear, getBibleReadingPlanFromWebsite, getSaintCalendarFromWebsite } = scraperModule;

async function runCronJob() {
    try {
        console.log('开始执行定时任务 at', new Date().toISOString());

        // 获取所有用户和配置
        const users = await dbModule.getUsers();
        console.log(`获取到 ${users.length} 个用户`);

        const config = await dbModule.getConfig();
        const maxUnreadDays = config.maxUnreadDays || 7;
        console.log(`最大未读天数配置: ${maxUnreadDays}`);

        let processedUsers = 0;
        for (const user of users) {
            if (!user.frozen) {
                if (!user.isRead) {
                    user.unreadDays++;
                    if (user.unreadDays >= maxUnreadDays) {
                        user.frozen = true;
                        user.unreadDays = maxUnreadDays;
                        console.log(`用户 ${user.name} 已被冻结，未读天数: ${user.unreadDays}`);
                    } else {
                        console.log(`用户 ${user.name} 未读天数增加到: ${user.unreadDays}`);
                    }
                } else {
                    user.isRead = false;
                    user.unreadDays = 1;
                    console.log(`用户 ${user.name} 状态重置为未读`);
                }
                await dbModule.updateUser(user.id, {
                    isRead: user.isRead,
                    unreadDays: user.unreadDays,
                    frozen: user.frozen
                });
                processedUsers++;
            } else {
                console.log(`用户 ${user.name} 已被冻结，跳过处理`);
            }
        }

        // 每天获取今日读经计划数据并存入数据库
        try {
            const today = new Date();
            const todayStr = today.toISOString().split('T')[0];
            console.log(`开始获取今日(${todayStr})的读经计划数据...`);

            const todayPlan = await scraperModule.getBibleReadingPlanFromWebsite(todayStr);
            if (todayPlan) {
                await dbModule.saveBibleReadingPlans([todayPlan]);
                console.log(`今日(${todayStr})读经计划数据获取并保存完成`);
            } else {
                console.warn(`今日(${todayStr})读经计划数据获取失败`);
            }
        } catch (dailyScrapeError) {
            console.error('获取今日读经计划失败:', dailyScrapeError);
        }

        // 清理24小时外的消息
        try {
            await dbModule.cleanupOldMessages();
        } catch (cleanupError) {
            console.error('清理旧消息失败:', cleanupError);
        }

        // 清除所有打卡记录的锁定状态（临时锁定，仅持续到每日重置）
        await dbModule.clearCheckinRecordLocks();
        await dbModule.updateLastResetTime();
        console.log(`定时任务完成。处理了 ${processedUsers} 个用户，总共 ${users.length} 个用户。`);

        // 更新用户总数指标
        businessUserGauge.set(users.length);
        // 记录cron任务成功执行
        cronJobCounter.inc({ job: 'daily-reset', status: 'success' });

        return users; // Return for testing purposes
    } catch (error) {
        console.error('定时任务执行失败:', error);
        // 记录cron任务执行失败
        cronJobCounter.inc({ job: 'daily-reset', status: 'failure' });
        throw error;
    }
}

// 04:01 发送读经计划和圣徒日历到群组
cron.schedule('1 4 * * *', async () => {
    console.log('⏰ [04:01] 发送每日读经计划和圣徒日历...');
    try {
        // 使用增强连接管理确保连接
        const service = await ensureConnected();
        if (!service.isConnected()) {
            console.log('WhatsApp 未连接，跳过发送');
            return;
        }

        const now = new Date();
        // 使用北京时区的日期（避免UTC时区问题）
        const beijingDate = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
        const year = beijingDate.getFullYear();
        const month = String(beijingDate.getMonth() + 1).padStart(2, '0');
        const day = String(beijingDate.getDate()).padStart(2, '0');
        const today = `${year}-${month}-${day}`;

        console.log(`📅 当前日期: ${today}, 年份: ${year}`);

        let data = await dbModule.getBibleReadingPlan(today);
        let calendar = await dbModule.getSaintCalendar(today);

        // 如果数据库中没有今天的数据，尝试从网站获取
        if (!data) {
            console.log(`⚠️ 数据库中没有 ${today} 的读经计划，尝试从网站获取...`);
            data = await getBibleReadingPlanFromWebsite(today);
            if (data) {
                await dbModule.saveBibleReadingPlans([data]);
                console.log(`✅ 已从网站获取并保存 ${today} 的读经计划`);
            }
        }

        if (!calendar) {
            console.log(`⚠️ 数据库中没有 ${today} 的圣徒日历，尝试从网站获取...`);
            calendar = await getSaintCalendarFromWebsite(today);
            if (calendar) {
                await dbModule.saveSaintCalendar([calendar]);
                console.log(`✅ 已从网站获取并保存 ${today} 的圣徒日历`);
            }
        }

        const groups = [
            process.env.WHATSAPP_GROUP_1,
            process.env.WHATSAPP_GROUP_2,
            process.env.WHATSAPP_GROUP_3
        ].filter(Boolean);

        const planContent = data?.content?.replace('{YEAR}', year) || '';
        const calendarContent = calendar?.content || '';

        console.log(`📝 准备发送消息到 ${groups.length} 个群组`);

        let messagesSent = 0;
        let messagesFailed = 0;

        for (const groupId of groups) {
            try {
                // 发送读经计划
                if (planContent) {
                    await service.sendMessage(groupId, planContent);
                    console.log(`✅ 已发送读经计划到群组: ${groupId}`);
                    messagesSent++;
                    await new Promise(resolve => setTimeout(resolve, 2000)); // 等待2秒
                }

                // 发送圣徒日历
                if (calendarContent) {
                    await service.sendMessage(groupId, calendarContent);
                    console.log(`✅ 已发送圣徒日历到群组: ${groupId}`);
                    messagesSent++;
                }
            } catch (error) {
                console.error(`发送到群组 ${groupId} 失败:`, error);
                messagesFailed++;
            }
        }

        // 记录消息发送指标
        for (let i = 0; i < messagesSent; i++) {
            whatsappMessagesSent.inc({ result: 'success' });
        }
        for (let i = 0; i < messagesFailed; i++) {
            whatsappMessagesSent.inc({ result: 'failure' });
        }

        // 记录cron任务成功执行
        cronJobCounter.inc({ job: 'daily-digest', status: 'success' });
    } catch (error) {
        console.error('发送失败:', error);
        cronJobCounter.inc({ job: 'daily-digest', status: 'failure' });
    }
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });

// 04:05 重置用户状态
cron.schedule('5 4 * * *', runCronJob, {
    timezone: process.env.TIMEZONE || 'Asia/Shanghai'
});
console.log('定时任务已配置: 04:01 发送消息, 04:05 重置用户状态');

// 每天凌晨00:15获取当日与明日的读经计划和当日的圣徒日历
cron.schedule('15 0 * * *', async () => {
    console.log('开始执行数据获取定时任务 at', new Date().toISOString());
    try {
        // 获取今天的数据
        const today = new Date();
        const todayDate = today.toISOString().split('T')[0];
        console.log(`开始获取今天(${todayDate})的读经计划和圣徒日历数据...`);

        // 获取今天的读经计划数据
        const readingPlanDataToday = await getBibleReadingPlanFromWebsite(todayDate);
        if (readingPlanDataToday) {
            await dbModule.saveBibleReadingPlans([readingPlanDataToday]);
            console.log(`今天(${todayDate})的读经计划数据获取并保存完成`);
        }

        // 获取明天的读经计划数据
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const tomorrowDate = tomorrow.toISOString().split('T')[0];
        console.log(`开始获取明天(${tomorrowDate})的读经计划数据...`);

        const readingPlanDataTomorrow = await getBibleReadingPlanFromWebsite(tomorrowDate);
        if (readingPlanDataTomorrow) {
            await dbModule.saveBibleReadingPlans([readingPlanDataTomorrow]);
            console.log(`明天(${tomorrowDate})的读经计划数据获取并保存完成`);
        }

        // 获取今天的圣徒日历数据（仅获取今天的圣徒日历）
        const saintCalendarDataToday = await getSaintCalendarFromWebsite(todayDate);
        if (saintCalendarDataToday) {
            await dbModule.saveSaintCalendar([saintCalendarDataToday]);
            console.log(`今天(${todayDate})的圣徒日历数据获取并保存完成`);
        }
    } catch (error) {
        console.error('数据获取定时任务执行失败:', error);
    }
}, {
    timezone: process.env.TIMEZONE || 'Asia/Shanghai'
});
console.log('Local data fetch cron job scheduled for 00:15 daily (00:15)');

// 定时连接 WhatsApp（使用增强连接管理）
// 配置连接时间窗口
const connectionWindows = [
  { connectAt: '50 3 * * *', disconnectAt: '10 4 * * *' }, // 03:50-04:10
  { connectAt: '50 9 * * *', disconnectAt: '20 10 * * *' }, // 09:50-10:20
  { connectAt: '20 22 * * *', disconnectAt: '10 23 * * *' }  // 22:20-23:10
];

// 启动定时连接窗口
scheduleConnectionWindows(connectionWindows, process.env.TIMEZONE || 'Asia/Shanghai');

console.log('WhatsApp 定时连接任务已配置:');
console.log('  - 03:50-04:10 (20分钟)');
console.log('  - 09:50-10:20 (30分钟)');
console.log('  - 22:20-23:10 (50分钟)');

// 每天 02:00 备份认证文件
cron.schedule('0 2 * * *', async () => {
    console.log('⏰ [02:00] 备份 WhatsApp 认证文件...');
    const { exec } = await import('child_process');
    const scriptPath = path.join(__dirname, 'scripts', 'backup-whatsapp-auth.js');
    exec(`node "${scriptPath}"`, (error, stdout, stderr) => {
        if (error) console.error('备份失败:', error);
        else console.log(stdout);
    });
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });
console.log('WhatsApp 认证文件每日备份任务已配置 (02:00)');

// Test endpoint to manually trigger cron job for testing
app.post('/api/test-cron', requireAdminAuth, async (req, res) => {
    try {
        const result = await runCronJob();
        res.json({ message: 'Cron job executed successfully', result });
    } catch (error) {
        console.error('Cron job failed:', error);
        res.status(500).json({ error: 'Cron job failed' });
    }
});

// 审核打卡记录与消息的一致性
app.post('/api/audit-checkins', requireAdminAuth, async (req, res) => {
    try {
        const { days = 7, autoFix = false } = req.body;
        const { extractCheckinEvents, normalizeJid } = await import('./backend/checkin-detector.js');

        // 获取 WhatsApp 消息记录
        const whatsappMessages = await dbModule.getWhatsAppMessages();

        // 获取所有用户并构建映射
        const users = await dbModule.getUsers();
        const userMap = new Map();
        users.forEach(u => {
            if (u.whatsapp_contact_id) {
                userMap.set(normalizeJid(u.whatsapp_contact_id), u);
            }
        });

        // 获取所有打卡记录并构建索引
        const endDate = new Date();
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - days);
        const allCheckins = await dbModule.getCheckinRecords({
            startDate: startDate.toISOString().split('T')[0],
            endDate: endDate.toISOString().split('T')[0]
        });

        const checkinIndex = new Map();
        allCheckins.forEach(c => {
            const key = `${c.userId}_${c.date}`;
            checkinIndex.set(key, c);
        });

        const issues = [];
        const stats = {
            totalMessages: 0,
            messagesWithKeyword: 0,
            userNotFound: 0,
            missingCheckin: 0,
            hasCheckin: 0
        };

        // 使用统一的解析逻辑处理每条消息
        for (const msg of whatsappMessages) {
            stats.totalMessages++;

            const messageObj = {
                id: msg.id,
                chatId: msg.chatId,
                from: { id: msg.from?.id, name: msg.from?.name },
                message: msg.message,
                timestamp: msg.timestamp
            };

            // 使用统一的事件提取逻辑
            const events = await extractCheckinEvents(messageObj, {}, dbModule, userMap);

            if (events.length > 0) {
                stats.messagesWithKeyword++;
            }

            for (const event of events) {
                if (!event.user) {
                    issues.push({
                        type: 'user_not_found',
                        message: '发送者未关联到任何用户',
                        details: {
                            sender: event.senderName || event.senderJid,
                            senderId: event.senderJid,
                            extractedUserName: event.parsedUserName,
                            date: event.date,
                            content: event.line,
                            timestamp: event.timestamp
                        }
                    });
                    stats.userNotFound++;
                    continue;
                }

                // 检查是否有对应的打卡记录
                const checkinKey = `${event.user.id}_${event.date}`;
                const hasCheckin = checkinIndex.has(checkinKey);

                if (!hasCheckin) {
                    issues.push({
                        type: 'missing_checkin',
                        message: '用户发送了"读经完成"但没有打卡记录',
                        details: {
                            userName: event.user.name,
                            userId: event.user.id,
                            sender: event.senderName || event.senderJid,
                            senderId: event.senderJid,
                            chatId: event.chatId,
                            messageId: event.messageId,
                            date: event.date,
                            content: event.line,
                            timestamp: event.timestamp
                        }
                    });
                    stats.missingCheckin++;
                } else {
                    stats.hasCheckin++;
                }
            }
        }

        // 自动修复：为缺失的打卡记录创建记录
        let fixedCount = 0;
        if (autoFix) {
            for (const issue of issues) {
                if (issue.type === 'missing_checkin') {
                    try {
                        await dbModule.saveCheckinRecord({
                            userId: issue.details.userId,
                            userName: issue.details.userName,
                            date: issue.details.date,
                            whatsappId: issue.details.senderId,
                            chatId: issue.details.chatId,
                            messageId: issue.details.messageId,
                            content: issue.details.content,
                            source: 'audit-fix',
                            timestamp: issue.details.timestamp,
                            autoDetected: false
                        });

                        await dbModule.updateUserReadingStatus(issue.details.userId, issue.details.date, {
                            is_read: true,
                            completed: true,
                            timestamp: issue.details.timestamp,
                            source: 'audit-fix'
                        });

                        fixedCount++;
                    } catch (error) {
                        console.error(`创建打卡记录失败:`, error);
                    }
                }
            }
        }

        res.json({
            success: true,
            stats,
            issues,
            fixed: autoFix ? fixedCount : undefined,
            period: {
                start: startDate.toISOString().split('T')[0],
                end: endDate.toISOString().split('T')[0],
                days
            }
        });
    } catch (error) {
        console.error('审核打卡记录失败:', error);
        res.status(500).json({ error: '审核失败', message: error.message });
    }
});

// 新增API路由 - 在SPA路由之前
// 每日读经计划API
app.get('/api/daily-plan', requireAdminAuth, async (req, res) => {
    try {
        const { date: queryDate, type } = req.query;

        let date;
        if (queryDate) {
            date = queryDate;
        } else {
            const today = new Date();
            date = today.toISOString().split('T')[0];
        }

        let result;
        if (type === 'reading') {
            result = await dbModule.getBibleReadingPlan(date);
        } else if (type === 'calendar') {
            result = await dbModule.getSaintCalendar(date);
        } else {
            // 返回完整的每日内容 - use Promise.all for better performance
            const [readingPlan, saintCalendar] = await Promise.all([
                dbModule.getBibleReadingPlan(date),
                dbModule.getSaintCalendar(date)
            ]);
            result = { readingPlan, saintCalendar };
        }

        if (!result) {
            return res.status(404).json({ error: '未找到指定日期的内容' });
        }

        res.status(200).json(result);
    } catch (error) {
        console.error('获取每日计划失败:', error);
        res.status(500).json({ error: '服务器错误' });
    }
});

// 用户读经状态API
app.get('/api/user-reading-status', requireAdminAuth, async (req, res) => {
    try {
        const { date } = req.query;
        const userId = req.headers['user-id']; // 从请求头获取用户ID

        if (!userId || !date) {
            return res.status(400).json({ error: '缺少用户ID或日期参数' });
        }

        const status = await dbModule.getUserReadingStatus(userId, date);
        res.status(200).json(status || { is_read: false });
    } catch (error) {
        console.error('获取用户读经状态失败:', error);
        res.status(500).json({ error: '服务器错误' });
    }
});

app.post('/api/user-reading-status', requireAdminAuth, async (req, res) => {
    try {
        const { date } = req.body;
        const userId = req.headers['user-id']; // 从请求头获取用户ID

        if (!userId || !date) {
            return res.status(400).json({ error: '缺少用户ID或日期参数' });
        }

        const status = await dbModule.updateUserReadingStatus(userId, date, {
            is_read: true,
            read_time: new Date().toISOString()
        });

        res.status(200).json(status);
    } catch (error) {
        console.error('更新用户读经状态失败:', error);
        res.status(500).json({ error: '服务器错误' });
    }
});

// 管理员内容管理API
app.post('/api/admin/content', requireAdminAuth, async (req, res) => {

    try {
        // 批量导入读经计划
        if (req.body.type === 'bible-reading-plans') {
            const result = await dbModule.saveBibleReadingPlans(req.body.data);
            return res.status(200).json(result);
        }

        // 批量导入圣徒日历
        if (req.body.type === 'saint-calendar') {
            const result = await dbModule.saveSaintCalendar(req.body.data);
            return res.status(200).json(result);
        }

        res.status(400).json({ error: '无效的请求' });
    } catch (error) {
        console.error('管理员内容管理错误:', error);
        res.status(500).json({ error: '服务器错误' });
    }
});

// 管理员获取一周读经计划并保存到数据库
app.post('/api/admin/week-plan', requireAdminAuth, async (req, res) => {
    try {
        const { startDate } = req.body;
        if (!startDate) {
            return res.status(400).json({ error: '缺少开始日期参数' });
        }

        console.log(`开始获取从 ${startDate} 开始的一周读经计划...`);
        const plans = await scraperModule.getBibleReadingPlanForWeek(startDate);

        // 确保将获取到的一周计划保存到数据库中
        if (plans && plans.length > 0) {
            await dbModule.saveBibleReadingPlans(plans);
        }

        res.status(200).json({ message: `从 ${startDate} 开始的一周读经计划获取并保存完成`, count: plans.length });
    } catch (error) {
        console.error('获取一周读经计划失败:', error);
        res.status(500).json({ error: '服务器错误' });
    }
});

// 管理员获取全年读经计划并保存到数据库
app.post('/api/admin/full-year-plan', requireAdminAuth, async (req, res) => {

    try {
        const { year } = req.body;
        if (!year || isNaN(year)) {
            return res.status(400).json({ error: '缺少有效的年份参数' });
        }

        console.log(`开始获取并保存 ${year} 年的读经计划...`);
        const plans = await getBibleReadingPlanForYear(parseInt(year));

        // 确保将获取到的全年计划保存到数据库中
        if (plans && plans.length > 0) {
            await dbModule.saveBibleReadingPlans(plans);
        }

        res.status(200).json({ message: `${year} 年读经计划获取并保存完成`, count: plans.length });
    } catch (error) {
        console.error('获取全年读经计划失败:', error);
        res.status(500).json({ error: '服务器错误' });
    }
});

// 手动发送今日读经计划到群组（使用增强连接管理）
app.post('/api/send-daily-plan', requireAdminAuth, async (req, res) => {
    try {
        const service = await ensureConnected();
        const today = new Date().toISOString().split('T')[0];
        const data = await dbModule.getBibleReadingPlan(today);
        const calendar = await dbModule.getSaintCalendar(today);

        const groups = [
            process.env.WHATSAPP_GROUP_1,
            process.env.WHATSAPP_GROUP_2,
            process.env.WHATSAPP_GROUP_3
        ].filter(Boolean);

        const year = new Date().getFullYear();
        const planContent = data?.content?.replace('{YEAR}', year) || '';
        const calendarContent = calendar?.content || '';
        const results = [];

        for (const groupId of groups) {
            if (planContent) {
                await service.sendMessage(groupId, planContent);
                await new Promise(resolve => setTimeout(resolve, 2000)); // 等待2秒
            }
            if (calendarContent) {
                await service.sendMessage(groupId, calendarContent);
            }
            results.push({ groupId, status: 'success' });
        }

        res.json({ success: true, results });
    } catch (error) {
        console.error('发送失败:', error);
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/admin/content', requireAdminAuth, async (req, res) => {

    try {
        // 获取特定日期的读经计划
        if (req.query.type === 'bible-reading-plan' && req.query.date) {
            const plan = await dbModule.getBibleReadingPlan(req.query.date);
            return res.status(200).json(plan || {});
        }

        // 获取特定日期的圣徒日历
        if (req.query.type === 'saint-calendar' && req.query.date) {
            const calendar = await dbModule.getSaintCalendar(req.query.date);
            return res.status(200).json(calendar || {});
        }

        res.status(400).json({ error: '无效的请求' });
    } catch (error) {
        console.error('管理员内容管理错误:', error);
        res.status(500).json({ error: '服务器错误' });
    }
});

// 定期消息管理 API
const scheduledMessagesRoutes = await import('./api/scheduled-messages-routes.js');
app.use('/api/scheduled-messages', scheduledMessagesRoutes.default);

// 即时消息API
const instantMessageHandler = await import('./api/instant-message.js');
app.use('/api/instant-message', instantMessageHandler.default);

// 手动触发消息 API
const triggerMessageHandler = await import('./api/trigger-message.js');
app.post('/api/trigger-message', triggerMessageHandler.default);

// 读经报告配置 API
const readingReportConfigHandler = await import('./api/reading-report-config.js');
app.get('/api/reading-report-config', readingReportConfigHandler.default);
app.put('/api/reading-report-config', readingReportConfigHandler.default);

// SPA路由 - 在所有API路由之后
app.get(/^(?!\/api\/)[^.]*$/, (req, res) => {
    res.sendFile(path.join(__dirname, 'frontend/dist', 'index.html'));
});

const PORT = process.env.PORT || 3001; // 使用环境变量PORT，如果未设置则使用3001

// 初始化所有组件

async function initializeComponents() {
  console.log('?? ???????...');

  const criticalFailures = [];
  const runCritical = async (name, runner) => {
    try {
      await runner();
    } catch (error) {
      criticalFailures.push({ name, error });
      console.error(`?${name} ?????:`, error);
    }
  };

  await runCritical('readingReportParser', async () => {
    const ReadingReportParser = await getReadingReportParserModule();
    const readingReportParser = new ReadingReportParser(dbModule);
    await readingReportParser.loadConfig();
    global.readingReportParser = readingReportParser;
    console.log('????????????');
  });

  await runCritical('messageScheduler', async () => {
    const MessageScheduler = await getMessageSchedulerModule();
    const messageScheduler = MessageScheduler.getInstance();
    const service = await initWhatsAppService();
    messageScheduler.setDependencies(service, dbModule);
    const configPath = path.join(process.cwd(), 'data', 'scheduled-messages.json');
    await messageScheduler.loadConfig(configPath);
    await messageScheduler.start();
    global.messageScheduler = messageScheduler;
    console.log('???????????');
  });

  try {
    const service = await initWhatsAppService();
    if (service && global.readingReportParser) {
      service.readingReportParser = global.readingReportParser;
      console.log('????????????WhatsApp??');
    }
  } catch (error) {
    console.error('????????????:', error);
  }

  await runCritical('autoCheckinService', async () => {
    const AutoCheckinService = (await import('./backend/auto-checkin-service.js')).default;
    const service = await initWhatsAppService();
    const autoCheckinService = new AutoCheckinService(dbModule, service);
    await autoCheckinService.start();
    global.autoCheckinService = autoCheckinService;
    console.log('??????????');
  });

  try {
    const debugScheduler = await getDebugSchedulerModule();
    debugScheduler.start();
    global.debugScheduler = debugScheduler;
  } catch (error) {
    console.error('???????????:', error);
  }

  if (process.env.WHATSAPP_BAILEYS_AUTO_INIT === 'true') {
    try {
      console.log('?? ???? WhatsApp...');
      await ensureConnected();
    } catch (error) {
      console.error('????? WhatsApp ??:', error);
    }
  }

  await runCritical('backupScheduler', async () => {
    startScheduler();
    console.log('?????????');
  });

  if (criticalFailures.length) {
    const detail = criticalFailures.map(item => `${item.name}:${item.error?.message || 'unknown'}`).join('; ');
    const aggregated = new Error(`???????: ${detail}`);
    aggregated.causes = criticalFailures;
    throw aggregated;
  }

  console.log('??????????');
}
// 设置全局错误处理
setupGlobalErrorHandlers();

// 错误处理中间件（必须放在所有路由之后）
app.use(errorHandler);

if (process.env.NODE_ENV !== 'test') {
  serverInstance = app.listen(PORT, async () => {
    console.log(`Server is running on port ${PORT}`);
    try {
      await initializeComponents();
    } catch (error) {
      console.error('关键初始化失败，服务即将退出:', error);
      await gracefulShutdown('init_failure', 1);
    }
  });
} else {
  console.log('Server initialized in test mode');
}

// 导出 app 用于测试或本地模块化使用
export default app;
