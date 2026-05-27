import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path, { dirname } from 'path';
import { schedulerRegistry } from './backend/scheduler/registry.js';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { errorHandler, setupGlobalErrorHandlers } from './backend/middleware/error-handler.js';
import { requestTraceMiddleware } from './backend/middleware/request-trace.js';
import { createReadinessState, readinessEndpoint, readinessGate } from './backend/middleware/readiness.js';
import { validateEnvOrExit } from './config/env-validator.js';
import { registry } from './backend/service-registry.js';
import configDefault from './config/default.js';
import { ingestManualCheckinEvent } from './backend/domain/checkin/event-service.js';
import { buildStatistics } from './backend/domain/reporting/statistics-service.js';
import { CheckinOrchestrator } from './backend/domain/checkin/orchestrator.js';
import { StatisticsOrchestrator } from './backend/domain/reporting/statistics-orchestrator.js';
import { messageBus } from './backend/messaging/message-bus.js';
import { BaileysAdapter } from './backend/messaging/adapters/baileys-adapter.js';
import { getRuntimeDb } from './backend/runtime-db.js';
import { warmupDailyContent } from './backend/daily-content-warmup.js';
import { buildUserLookupMap } from './api/_lib/user-mapping.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

validateEnvOrExit();
console.log('✅ 必需环境变量已就绪: APP_PASSWORD, ADMIN_SECRET, JWT_SECRET');

import { db as dbModule, stopLocalDbTasks } from './backend/local-db.js';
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
    disconnect as disconnectWhatsApp,
    releaseConnection
} from './backend/services/whatsapp/connection-enhanced.js';
import { scheduleAuthBackup, scheduleConnectionWarmup } from './backend/services/whatsapp/tasks.js';
import { requireAdminAuth, requireKnownAuth } from './backend/middleware/auth.js';
import { loginHandler } from './backend/routes/auth-login.js';
import { prometheusHttpMetrics } from './backend/observability/metrics/http-middleware.js';
import {
    getMetrics,
    whatsappConnectionStatus,
    whatsappMessagesSent,
    whatsappConnectionSuccess
} from './backend/observability/metrics/prometheus.js';

import { buildUsersRouter } from './backend/routes/users.js';
import { buildWhatsAppOpsRouter } from './backend/routes/whatsapp-ops.js';
import { buildStatisticsRouter } from './backend/routes/statistics.js';
import { buildContentRouter } from './backend/routes/content.js';
import { buildContactsRouter } from './backend/routes/contacts.js';
import { buildContactProfilesRouter } from './backend/routes/contact-profiles.js';
import { buildDirectoryRouter } from './backend/routes/directory.js';
import { buildReadingStateRouter } from './backend/routes/reading-state.js';
import { generateApiToken, listApiTokens, deleteApiToken } from './backend/routes/api-token.js';
import { listDevices, trustDevice, revokeDevice, deleteDevice, renameDevice } from './backend/routes/device-manager.js';
import { runCronJob } from './server-cron.js';

let whatsappServiceInstance = null;
let serverInstance = null;
let shuttingDown = false;
const readinessState = createReadinessState();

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

    try { registry.get('messageScheduler')?.stop?.(); } catch (e) { console.error('停止定时消息调度失败:', e); }
    try { registry.get('autoCheckinService')?.stop?.(); } catch (e) { console.error('停止自动打卡失败:', e); }
    try { registry.get('debugScheduler')?.stop?.(); } catch (e) { console.error('停止调试器调度失败:', e); }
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

// CORS：默认仅同源（不返回 Access-Control-Allow-Origin），CORS_ALLOWED_ORIGINS 配置后启用 allowlist
// 配置示例：CORS_ALLOWED_ORIGINS="https://app.example.com,https://admin.example.com"
const corsAllowlist = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);

app.use(cors({
    origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (corsAllowlist.length === 0) return callback(null, false);
        if (corsAllowlist.includes(origin)) return callback(null, true);
        return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With']
}));

app.use(express.json({ encoding: 'utf-8' }));
app.use(requestTraceMiddleware);
app.use(prometheusHttpMetrics);
app.get('/api/ready', readinessEndpoint(readinessState));
app.use(readinessGate(readinessState));

// --- 路由挂载 ---
const metricsApi = { whatsappConnectionSuccess, whatsappConnectionStatus, whatsappMessagesSent, getMetrics };

app.use('/api/whatsapp', buildWhatsAppOpsRouter({ initWhatsAppService, ensureConnected, disconnect: disconnectWhatsApp, releaseConnection, metrics: metricsApi }));
app.use('/api/whatsapp', whatsappRoutes);

const notificationHandler = await (async () => (await import('./api/notification.js')).default)();
app.use('/api/notification', notificationHandler);

app.use('/api/users', buildUsersRouter({ db: dbModule, validateUser }));
app.use('/api/reading-state', buildReadingStateRouter({ db: dbModule }));
app.use('/api', buildStatisticsRouter({ db: dbModule, buildStatistics, metrics: metricsApi, getWhatsAppService: initWhatsAppService }));
app.use('/api', buildContentRouter({ db: dbModule, ingestManualCheckinEvent, buildUserLookupMap }));
app.use('/api/contacts', buildContactProfilesRouter({ db: dbModule }));
app.use('/api/contacts', buildContactsRouter({
  db: dbModule,
  getWhatsAppContacts: async () => {
    const svc = await initWhatsAppService();
    if (!svc?.isConnected()) return [];
    return (await svc.getContacts?.()) || [];
  },
  getPushNameCache: async () => {
    const svc = await initWhatsAppService();
    return svc?.pushNameCache || new Map();
  },
  onLinkUser: async ({ user }) => {
    if (!user?.id) return { synced: false, reason: 'missing_user' };
    const svc = await initWhatsAppService();
    if (!svc?.isConnected?.() || typeof svc.linkReadingUser !== 'function') {
      return { synced: false, reason: 'whatsapp_offline' };
    }
    const whatsappId = user.whatsapp_contact_id || user.whatsapp_lid;
    if (!whatsappId) return { synced: false, reason: 'missing_whatsapp_id' };
    await svc.linkReadingUser(user.id, whatsappId, user.whatsapp_phone || user.phone || null);
    return { synced: true };
  },
  onUnlinkUser: async ({ userId }) => {
    const svc = await initWhatsAppService();
    if (!svc?.isConnected?.() || typeof svc.unlinkReadingUser !== 'function') {
      return { synced: false, reason: 'whatsapp_offline' };
    }
    await svc.unlinkReadingUser(userId);
    return { synced: true };
  }
}));
app.use('/api/directory', buildDirectoryRouter({ db: dbModule }));

// Token 认证登录
const loginRateLimiter = (await import('./backend/middleware/rate-limit.js')).buildLoginRateLimiter(configDefault.rateLimit?.login);
app.post('/api/auth/login', loginRateLimiter, loginHandler);
app.get('/api/auth/session', requireKnownAuth, (req, res) => {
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
app.use('/api/instant-message', requireAdminAuth, instantMessageHandler.default);
const triggerMessageHandler = await import('./api/trigger-message.js');
app.post('/api/trigger-message', requireAdminAuth, triggerMessageHandler.default);
const readingReportConfigHandler = await import('./api/reading-report-config.js');
app.get('/api/reading-report-config', requireAdminAuth, readingReportConfigHandler.default);
app.put('/api/reading-report-config', requireAdminAuth, readingReportConfigHandler.default);

// 静态文件（带hash的资源长期缓存，index.html 禁止缓存以确保加载最新构建）
const staticPath = path.join(__dirname, 'frontend/dist');
if (fs.existsSync(staticPath)) {
    app.use('/assets', express.static(path.join(staticPath, 'assets'), { maxAge: '30d' }));
    app.use(express.static(staticPath, { etag: false, lastModified: false, setHeaders(res) { res.set('Cache-Control', 'no-cache, no-store, must-revalidate'); } }));
} else {
    console.warn(`警告: 静态文件目录 ${staticPath} 不存在`);
}

// SPA 回退路由
app.get(/^(?!\/api\/)[^.]*$/, (_req, res) => {
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(__dirname, 'frontend/dist', 'index.html'));
});

// --- Cron 任务注册 ---
schedulerRegistry.registerCron({
    id: 'daily-reset',
    name: '每日重置用户状态',
    cronTime: '5 4 * * *',
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    handler: runCronJob
});

schedulerRegistry.registerCron({
    id: 'daily-content-fetch',
    name: '每日内容预热',
    cronTime: '1 0 * * *',
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    handler: async () => {
        try {
            await warmupDailyContent({
                db: dbModule,
                timezone: process.env.TIMEZONE || 'Asia/Shanghai',
                phase: 'warmup',
                includeTomorrowReading: true,
                notifyOnSuccess: true,
                notifyOnFailure: true,
            });
        } catch (error) {
            console.error('每日内容预热任务执行失败:', error);
        }
    }
});

schedulerRegistry.registerCron({
    id: 'daily-content-preflight',
    name: '发送前内容兜底',
    cronTime: '50 3 * * *',
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    handler: async () => {
        try {
            await warmupDailyContent({
                db: dbModule,
                timezone: process.env.TIMEZONE || 'Asia/Shanghai',
                phase: 'preflight',
                includeTomorrowReading: false,
                notifyOnSuccess: false,
                notifyOnFailure: true,
            });
        } catch (error) {
            console.error('发送前内容兜底任务执行失败:', error);
        }
    }
});

// 启动时做一次静默预热，尽早生成 saint-calendar 权威源并验证当天数据
warmupDailyContent({
    db: dbModule,
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    phase: 'startup',
    includeTomorrowReading: false,
    notifyOnSuccess: false,
    notifyOnFailure: false,
}).catch(error => {
    console.warn('启动预热内容失败（可重试）:', error?.message || error);
});

scheduleConnectionWindows();
scheduleConnectionWarmup({
    timezone: process.env.TIMEZONE || 'Asia/Shanghai',
    cronTime: '59 3 * * *',
    ttlMs: 12 * 60 * 1000
});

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

    await runCritical('runtimeDb', async () => {
        await getRuntimeDb();
    });

    await runCritical('contactUserImport', async () => {
        const users = await dbModule.getUsers();
        const result = await dbModule.importContactsFromUsers(users);
        console.log(`联系人初始化完成：新增 ${result.created}，更新 ${result.updated}，跳过 ${result.skipped}`);
    });

    await runCritical('readingReportParser', async () => {
        const ReadingReportParser = await getReadingReportParserModule();
        const readingReportParser = new ReadingReportParser(dbModule);
        await readingReportParser.loadConfig();
        registry.set('readingReportParser', readingReportParser);
    });

    await runCritical('messageScheduler', async () => {
        const MessageScheduler = await getMessageSchedulerModule();
        const messageScheduler = MessageScheduler.getInstance();
        const service = await initWhatsAppService();
        messageScheduler.setDependencies(service, dbModule);
        const configPath = path.join(process.cwd(), 'data', 'scheduled-messages.json');
        await messageScheduler.loadConfig(configPath);
        await messageScheduler.start();
        registry.set('messageScheduler', messageScheduler);
    });

    try {
        const service = await initWhatsAppService();
        if (service && registry.get('readingReportParser')) {
            service.readingReportParser = registry.get('readingReportParser');
        }
    } catch (error) {
        console.error('关联 readingReportParser 到 WhatsApp 失败:', error);
    }

    await runCritical('autoCheckinService', async () => {
        const AutoCheckinService = (await import('./backend/auto-checkin-service.js')).default;
        const autoCheckinService = new AutoCheckinService(dbModule, initWhatsAppService);
        await autoCheckinService.start();
        registry.set('autoCheckinService', autoCheckinService);
    });

    await runCritical('messageBusAdapter', async () => {
        const adapter = new BaileysAdapter({ messageBus });
        messageBus.registerAdapter(adapter);
        registry.set('messageBus', messageBus);
        registry.set('messageBusAdapter', adapter);
    });

    await runCritical('checkinOrchestrator', async () => {
        const service = await initWhatsAppService();
        const checkinOrchestrator = new CheckinOrchestrator({
            db: dbModule,
            messageBus,
            linkReadingUser: typeof service?.linkReadingUser === 'function' ? service.linkReadingUser.bind(service) : null,
        });
        checkinOrchestrator.start();
        registry.set('checkinOrchestrator', checkinOrchestrator);
    });

    await runCritical('statisticsOrchestrator', async () => {
        const statisticsOrchestrator = new StatisticsOrchestrator({
            db: dbModule,
            messageBus,
        });
        statisticsOrchestrator.start();
        registry.set('statisticsOrchestrator', statisticsOrchestrator);
    });

    try {
        const debugScheduler = await getDebugSchedulerModule();
        debugScheduler.start();
        registry.set('debugScheduler', debugScheduler);
    } catch (error) {
        console.error('调试器初始化失败:', error);
    }

    await runCritical('backupScheduler', async () => { startScheduler(); });

    // 持续在线：启动时自动建立 WhatsApp 连接
    try {
        await ensureConnected(false, { reason: 'startup-auto-connect' });
        console.log('✅ WhatsApp 启动自动连接成功');
    } catch (error) {
        console.warn('⚠️  WhatsApp 启动自动连接失败，将在首次业务调用时重试:', error.message);
    }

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
            readinessState.markReady();
            console.log('Service initialization complete; readiness is ready');
        } catch (error) {
            readinessState.markFailed(error);
            console.error('关键初始化失败，服务即将退出:', error);
            await gracefulShutdown('init_failure', 1);
        }
    });
} else {
    readinessState.markReady();
    console.log('Server initialized in test mode');
}

export default app;
