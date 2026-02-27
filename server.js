import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path, { dirname } from 'path';
import { schedulerRegistry } from './backend/scheduler/registry.js';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { v4 as uuid } from 'uuid';
import { errorHandler, setupGlobalErrorHandlers } from './backend/middleware/error-handler.js';
import { validateEnvOrExit } from './config/env-validator.js';
import configDefault from './config/default.js';
import { ingestManualCheckinEvent } from './backend/domain/checkin/event-service.js';
import { buildStatistics } from './backend/domain/reporting/statistics-service.js';
import { buildUserLookupMap } from './api/_lib/user-mapping.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

validateEnvOrExit();
console.log('✅ 必需环境变量已就绪: APP_PASSWORD, ADMIN_SECRET, JWT_SECRET');

import { db as dbModule, stopLocalDbTasks } from './backend/data-store.js';
import { startScheduler, stopScheduler as stopBackupScheduler } from './backend/backup-manager.js';
const getUtilsModule = async () => await import('./backend/utils.js');
const getWhatsAppRoutes = async () => (await import('./api/whatsapp-api.js')).default;
const getMessageSchedulerModule = async () => (await import('./backend/scheduler.js')).default;
const getReadingReportParserModule = async () => (await import('./backend/reading-report-parser.js')).default;
const getDebugSchedulerModule = async () => (await import('./backend/debug-scheduler.js')).default;

const utilsModule = await getUtilsModule();
const { validateUser } = utilsModule;
const whatsappRoutes = await getWhatsAppRoutes();

import {
    getService as getWhatsAppService,
    ensureConnected,
    scheduleConnectionWindows,
    disconnect as disconnectWhatsApp
} from './backend/services/whatsapp/connection-enhanced.js';
import { scheduleDailyBroadcast, scheduleAuthBackup } from './backend/services/whatsapp/tasks.js';
import { requireAdminAuth, requireAssistantAuth, requireAuthBearer } from './backend/middleware/auth.js';
import { loginHandler } from './backend/routes/auth-login.js';
import { prometheusHttpMetrics } from './backend/observability/metrics/http-middleware.js';
import {
    getMetrics,
    whatsappConnectionStatus,
    whatsappMessagesSent,
    whatsappConnectionSuccess,
    businessUserGauge,
    cronJobCounter
} from './backend/observability/metrics/prometheus.js';

import { buildUsersRouter } from './backend/routes/users.js';
import { buildWhatsAppOpsRouter } from './backend/routes/whatsapp-ops.js';
import { buildStatisticsRouter } from './backend/routes/statistics.js';
import { buildContentRouter } from './backend/routes/content.js';
import { generateApiToken, listApiTokens, deleteApiToken } from './backend/routes/api-token.js';
import { listDevices, trustDevice, revokeDevice, deleteDevice, renameDevice } from './backend/routes/device-manager.js';
import { runCronJob } from './server-cron.js';

let whatsappServiceInstance = null;
let serverInstance = null;
let shuttingDown = false;

const initWhatsAppService = async () => {
    if (!whatsappServiceInstance) {
        whatsappServiceInstance = await getWhatsAppService();
    }
    return whatsappServiceInstance;
};

async function gracefulShutdown(reason, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`🛑 接收到 ${reason}，开始优雅关闭...`);

    try { global.messageScheduler?.stop?.(); } catch (e) { console.error('停止定时消息调度失败:', e); }
    try { global.dailyMessageService?.stop?.(); } catch (e) { console.error('停止每日消息发送失败:', e); }
    try { global.autoCheckinService?.stop?.(); } catch (e) { console.error('停止自动打卡失败:', e); }
    try { stopBackupScheduler?.(); } catch (e) { console.error('停止备份调度失败:', e); }
    try { await disconnectWhatsApp(); } catch (e) { console.error('断开 WhatsApp 失败:', e); }
    try { stopLocalDbTasks?.(); } catch (e) { console.error('停止本地定时任务失败:', e); }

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
app.use(express.json({ encoding: 'utf-8' }));

app.use((req, res, next) => {
    const headerTraceId = req.headers['x-trace-id'] || req.headers['x-request-id'];
    const candidate = Array.isArray(headerTraceId) ? headerTraceId[0] : headerTraceId;
    req.traceId = typeof candidate === 'string' && candidate.trim() ? candidate : uuid();
    if (!res.getHeader('X-Trace-Id')) res.setHeader('X-Trace-Id', req.traceId);
    next();
});

app.use(prometheusHttpMetrics);

// --- 路由挂载 ---
const metricsApi = { whatsappConnectionSuccess, whatsappConnectionStatus, whatsappMessagesSent, getMetrics };

app.use('/api/whatsapp', buildWhatsAppOpsRouter({ initWhatsAppService, ensureConnected, metrics: metricsApi }));
app.use('/api/whatsapp', whatsappRoutes);

const notificationHandler = await (async () => (await import('./api/notification.js')).default)();
app.use('/api/notification', notificationHandler);

app.use('/api/users', buildUsersRouter({ db: dbModule, validateUser }));
app.use('/api', buildStatisticsRouter({ db: dbModule, buildStatistics, metrics: metricsApi }));
app.use('/api', buildContentRouter({ db: dbModule, ensureConnected, ingestManualCheckinEvent, buildUserLookupMap }));

// Token 认证登录
const loginRateLimiter = (await import('./backend/middleware/rate-limit.js')).buildLoginRateLimiter(configDefault.rateLimit?.login);
app.post('/api/auth/login', loginRateLimiter, loginHandler);
app.get('/api/auth/session', requireAssistantAuth, (req, res) => {
    res.json({ authenticated: true, admin: req.admin });
});
app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
app.get('/api/auth/tokens', requireAdminAuth, listApiTokens);
app.delete('/api/auth/tokens/:id', requireAdminAuth, deleteApiToken);
app.get('/api/auth/devices', requireAdminAuth, listDevices);
app.post('/api/auth/devices/:id/trust', requireAdminAuth, trustDevice);
app.post('/api/auth/devices/:id/revoke', requireAdminAuth, revokeDevice);
app.delete('/api/auth/devices/:id', requireAdminAuth, deleteDevice);
app.put('/api/auth/devices/:id/name', requireAdminAuth, renameDevice);

// 定期消息管理 API
const scheduledMessagesRoutes = await import('./api/scheduled-messages-routes.js');
app.use('/api/scheduled-messages', scheduledMessagesRoutes.default);
const instantMessageHandler = await import('./api/instant-message.js');
app.use('/api/instant-message', instantMessageHandler.default);
const triggerMessageHandler = await import('./api/trigger-message.js');
app.post('/api/trigger-message', triggerMessageHandler.default);
const readingReportConfigHandler = await import('./api/reading-report-config.js');
app.get('/api/reading-report-config', requireAdminAuth, readingReportConfigHandler.default);
app.put('/api/reading-report-config', requireAdminAuth, readingReportConfigHandler.default);

// 静态文件
const staticPath = path.join(__dirname, 'frontend/dist');
if (fs.existsSync(staticPath)) {
    app.use(express.static(staticPath));
} else {
    console.warn(`警告: 静态文件目录 ${staticPath} 不存在`);
}

// SPA 回退路由
app.get(/^(?!\/api\/)[^.]*$/, (req, res) => {
    res.sendFile(path.join(__dirname, 'frontend/dist', 'index.html'));
});

// --- Cron 任务注册 ---
scheduleDailyBroadcast({
    db: dbModule,
    groups: [process.env.WHATSAPP_GROUP_1, process.env.WHATSAPP_GROUP_2, process.env.WHATSAPP_GROUP_3].filter(Boolean),
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    sendAt: '1 4 * * *'
});

schedulerRegistry.registerCron({
    id: 'daily-reset',
    name: '每日重置用户状态',
    cronTime: '5 4 * * *',
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    handler: runCronJob
});

schedulerRegistry.registerCron({
    id: 'daily-content-fetch',
    name: '每日内容预取',
    cronTime: '15 0 * * *',
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    handler: async () => {
        try {
            const today = new Date().toISOString().split('T')[0];
            const tomorrow = new Date();
            tomorrow.setDate(tomorrow.getDate() + 1);
            await Promise.all([
                dbModule.getBibleReadingPlan(today),
                dbModule.getBibleReadingPlan(tomorrow.toISOString().split('T')[0]),
                dbModule.getSaintCalendar(today)
            ]);
        } catch (error) {
            console.error('数据获取定时任务执行失败:', error);
        }
    }
});

scheduleConnectionWindows([
    { connectAt: '50 3 * * *', disconnectAt: '30 4 * * *' },
    { connectAt: '50 9 * * *', disconnectAt: '20 10 * * *' },
    { connectAt: '30 22 * * *', disconnectAt: '59 23 * * *' }
], process.env.TIMEZONE || 'Asia/Shanghai');

ensureConnected().catch(err => console.error('WhatsApp 启动连接失败:', err.message));

scheduleAuthBackup({
    command: `node "${path.join(__dirname, 'scripts', 'backup-whatsapp-auth.js')}"`,
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    cronTime: '0 2 * * *'
});

// --- 初始化 ---
async function initializeComponents() {
    const criticalFailures = [];
    const runCritical = async (name, runner) => {
        try { await runner(); }
        catch (error) { criticalFailures.push({ name, error }); console.error(`${name} 初始化失败:`, error); }
    };

    await runCritical('readingReportParser', async () => {
        const ReadingReportParser = await getReadingReportParserModule();
        const readingReportParser = new ReadingReportParser(dbModule);
        await readingReportParser.loadConfig();
        global.readingReportParser = readingReportParser;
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
    });

    try {
        const service = await initWhatsAppService();
        if (service && global.readingReportParser) {
            service.readingReportParser = global.readingReportParser;
        }
    } catch (error) {
        console.error('关联 readingReportParser 到 WhatsApp 失败:', error);
    }

    await runCritical('autoCheckinService', async () => {
        const AutoCheckinService = (await import('./backend/auto-checkin-service.js')).default;
        const autoCheckinService = new AutoCheckinService(dbModule, initWhatsAppService);
        await autoCheckinService.start();
        global.autoCheckinService = autoCheckinService;
    });

    try {
        const debugScheduler = await getDebugSchedulerModule();
        debugScheduler.start();
        global.debugScheduler = debugScheduler;
    } catch (error) {
        console.error('调试器初始化失败:', error);
    }

    if (process.env.WHATSAPP_BAILEYS_AUTO_INIT === 'true') {
        try { await ensureConnected(); }
        catch (error) { console.error('初始化 WhatsApp 失败:', error); }
    }

    await runCritical('backupScheduler', async () => { startScheduler(); });

    await runCritical('dailyMessageService', async () => {
        const DailyMessageService = (await import('./backend/services/MessageScheduler.js')).default;
        const service = await initWhatsAppService();
        const dailyMessageService = new DailyMessageService();
        await dailyMessageService.initialize(service);
        dailyMessageService.start();
        global.dailyMessageService = dailyMessageService;
    });

    if (criticalFailures.length) {
        const detail = criticalFailures.map(item => `${item.name}:${item.error?.message || 'unknown'}`).join('; ');
        const aggregated = new Error(`初始化失败: ${detail}`);
        aggregated.causes = criticalFailures;
        throw aggregated;
    }
}

setupGlobalErrorHandlers();
app.use(errorHandler);

const PORT = process.env.PORT || 3001;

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

export default app;
