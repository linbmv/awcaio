import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path, { dirname } from 'path';
import cron from 'node-cron';
import { fileURLToPath } from 'url';
import fs from 'fs';

// For compatibility with CommonJS-style path operations
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// 导入模块
import { db as dbModule } from './backend/local-db.js';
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
const whatsappRoutes = await getWhatsAppRoutes();
const scraperModule = await getScraperModule();

// 全局WhatsApp服务实例（确保单例）
let whatsappServiceInstance = null;

// 初始化WhatsApp服务（按需模式）
const initWhatsAppService = async () => {
    if (!whatsappServiceInstance) {
        const whatsappModule = await import('./api/whatsapp-enhanced.js');
        whatsappServiceInstance = whatsappModule.default || whatsappModule;
    }
    return whatsappServiceInstance;
};

const app = express();
app.use(cors());
// 显式设置UTF-8编码以支持中文
app.use(express.json({ encoding: 'utf-8' }));

// WhatsApp 状态和联系人 API（必须在 whatsappRoutes 之前）
app.get('/api/whatsapp/status', async (req, res) => {
    try {
        const service = await initWhatsAppService();
        res.json({
            connected: service.isConnected(),
            queueLength: service.sendQueue?.length || 0
        });
    } catch (error) {
        res.json({ connected: false, error: error.message });
    }
});

app.get('/api/whatsapp/contacts', async (req, res) => {
    try {
        const fs = await import('fs/promises');
        const path = await import('path');
        const contactsFile = path.join(process.cwd(), 'data', 'whatsapp-contacts.json');

        try {
            const data = await fs.readFile(contactsFile, 'utf-8');
            res.json(JSON.parse(data));
        } catch (error) {
            res.json({ groups: [], lastUpdate: null, message: '暂无数据，请先连接 WhatsApp' });
        }
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/whatsapp/connect', async (req, res) => {
    try {
        const service = await initWhatsAppService();
        if (service.isConnected()) {
            return res.json({ success: true, message: '已经连接' });
        }
        await service.connect();
        res.json({ success: true, message: '连接成功' });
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
app.get('/api/users', async (req, res) => {
    try {
        const users = await dbModule.getUsers();
        res.json(users);
    } catch (error) {
        res.status(500).json({ error: '获取用户列表失败' });
    }
});

// 获取单个用户
app.get('/api/users/:id', async (req, res) => {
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
app.post('/api/users', async (req, res) => {
    try {
        const { names } = req.body;
        if (!names || !Array.isArray(names) || names.length === 0) {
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
app.put('/api/users/:id', async (req, res) => {
    try {
        const updatedUser = await dbModule.updateUser(req.params.id, req.body);
        if (!updatedUser) {
            return res.status(404).json({ error: '用户不存在' });
        }
        res.json(updatedUser);
    } catch (error) {
        res.status(500).json({ error: '更新用户失败' });
    }
});

// 删除用户
app.delete('/api/users/:id', async (req, res) => {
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
app.get('/api/statistics', async (req, res) => {
    try {
        const users = await dbModule.getUsers();
        const statsText = generateStatisticsText(users);
        res.json({ statistics: statsText });
    } catch (error) {
        res.status(500).json({ error: '获取统计信息失败' });
    }
});

// 发送统计信息
app.post('/api/send-statistics', async (req, res) => {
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
app.get('/api/debug/status', (req, res) => {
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

app.post('/api/debug/toggle', (req, res) => {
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

// 通过特定渠道发送统计信息 (已更新为使用 EnhancedWhatsAppService)
app.post('/api/statistics-to-channel', async (req, res) => {
    try {
        const { groupId, customStats } = req.body;

        if (!groupId) {
            return res.status(400).json({ error: '必须提供 groupId' });
        }

        console.log(`[API] 收到请求: 发送统计到群组 ${groupId}`);

        // 初始化并获取增强的 WhatsApp 服务
        const whatsappService = await initWhatsAppService();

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

        res.json({
            success: true,
            message: `统计报告已成功发送到群组 ${groupId}。请在 WhatsApp 中查看。`
        });

    } catch (error) {
        console.error('发送统计信息失败:', error);
        res.status(500).json({ error: error.message });
    }
});

// 密码验证
app.post('/api/verify-password', async (req, res) => {
    try {
        const { password } = req.body;
        // 从环境变量获取密码，如果不存在则使用默认密码
        const correctPassword = process.env.APP_PASSWORD || 'admin123';

        if (password === correctPassword) {
            res.json({ valid: true });
        } else {
            res.status(401).json({ valid: false, error: '密码错误' });
        }
    } catch (error) {
        res.status(500).json({ error: '密码验证失败' });
    }
});

// 全局调度器启停
app.post('/api/scheduler/start', async (req, res) => {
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

app.post('/api/scheduler/stop', async (req, res) => {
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

// 自动打卡启停
app.post('/api/auto-checkin/enable', async (req, res) => {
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

app.post('/api/auto-checkin/disable', async (req, res) => {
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

        return users; // Return for testing purposes
    } catch (error) {
        console.error('定时任务执行失败:', error);
        throw error;
    }
}

// 04:01 发送读经计划和圣徒日历到群组
cron.schedule('1 4 * * *', async () => {
    console.log('⏰ [04:01] 发送每日读经计划和圣徒日历...');
    try {
        const service = await initWhatsAppService();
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

        for (const groupId of groups) {
            // 发送读经计划
            if (planContent) {
                await service.sendMessage(groupId, planContent);
                console.log(`✅ 已发送读经计划到群组: ${groupId}`);
                await new Promise(resolve => setTimeout(resolve, 2000)); // 等待2秒
            }

            // 发送圣徒日历
            if (calendarContent) {
                await service.sendMessage(groupId, calendarContent);
                console.log(`✅ 已发送圣徒日历到群组: ${groupId}`);
            }
        }
    } catch (error) {
        console.error('发送失败:', error);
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

// 定时连接 WhatsApp（三个时间段）
// 时间段1: 03:50-04:10
cron.schedule('50 3 * * *', async () => {
    console.log('⏰ [03:50] 连接 WhatsApp...');
    const service = await initWhatsAppService();
    if (!service.isConnected()) await service.connect();
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });

cron.schedule('10 4 * * *', async () => {
    console.log('⏰ [04:10] 断开 WhatsApp...');
    if (whatsappServiceInstance?.isConnected()) {
        await whatsappServiceInstance.sock?.end();
    }
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });

// 时间段2: 09:50-10:20
cron.schedule('50 9 * * *', async () => {
    console.log('⏰ [09:50] 连接 WhatsApp...');
    const service = await initWhatsAppService();
    if (!service.isConnected()) await service.connect();
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });

cron.schedule('20 10 * * *', async () => {
    console.log('⏰ [10:20] 断开 WhatsApp...');
    if (whatsappServiceInstance?.isConnected()) {
        await whatsappServiceInstance.sock?.end();
    }
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });

// 时间段3: 22:20-23:10
cron.schedule('20 22 * * *', async () => {
    console.log('⏰ [22:20] 连接 WhatsApp...');
    const service = await initWhatsAppService();
    if (!service.isConnected()) await service.connect();
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });

cron.schedule('10 23 * * *', async () => {
    console.log('⏰ [23:10] 断开 WhatsApp...');
    if (whatsappServiceInstance?.isConnected()) {
        await whatsappServiceInstance.sock?.end();
    }
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });

console.log('WhatsApp 定时连接任务已配置:');
console.log('  - 03:50-04:10 (20分钟)');
console.log('  - 09:50-10:20 (30分钟)');
console.log('  - 22:20-23:10 (50分钟)');

// 每天 02:00 备份认证文件
cron.schedule('0 2 * * *', async () => {
    console.log('⏰ [02:00] 备份 WhatsApp 认证文件...');
    const { exec } = await import('child_process');
    exec('node scripts/backup-whatsapp-auth.js', (error, stdout, stderr) => {
        if (error) console.error('备份失败:', error);
        else console.log(stdout);
    });
}, { timezone: process.env.TIMEZONE || 'Asia/Shanghai' });
console.log('WhatsApp 认证文件每日备份任务已配置 (02:00)');

// Test endpoint to manually trigger cron job for testing
app.post('/api/test-cron', async (req, res) => {
    try {
        const result = await runCronJob();
        res.json({ message: 'Cron job executed successfully', result });
    } catch (error) {
        console.error('Cron job failed:', error);
        res.status(500).json({ error: 'Cron job failed' });
    }
});

// 新增API路由 - 在SPA路由之前
// 每日读经计划API
app.get('/api/daily-plan', async (req, res) => {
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
app.get('/api/user-reading-status', async (req, res) => {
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

app.post('/api/user-reading-status', async (req, res) => {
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
app.post('/api/admin/content', async (req, res) => {
    // 验证管理员权限 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET;
    const appPassword = process.env.APP_PASSWORD;

    if (authHeader !== `Bearer ${adminSecret}` && authHeader !== `Bearer ${appPassword}`) {
        return res.status(401).json({ error: '未授权的访问' });
    }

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
app.post('/api/admin/week-plan', async (req, res) => {
    // 验证管理员权限 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET;
    const appPassword = process.env.APP_PASSWORD;

    if (authHeader !== `Bearer ${adminSecret}` && authHeader !== `Bearer ${appPassword}`) {
        return res.status(401).json({ error: '未授权的访问' });
    }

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

// 管理员获取一周读经计划并保存到数据库
app.post('/api/admin/week-plan', async (req, res) => {
    // 验证管理员权限 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET;
    const appPassword = process.env.APP_PASSWORD;

    if (authHeader !== `Bearer ${adminSecret}` && authHeader !== `Bearer ${appPassword}`) {
        return res.status(401).json({ error: '未授权的访问' });
    }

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
app.post('/api/admin/full-year-plan', async (req, res) => {
    // 验证管理员权限 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET;
    const appPassword = process.env.APP_PASSWORD;

    if (authHeader !== `Bearer ${adminSecret}` && authHeader !== `Bearer ${appPassword}`) {
        return res.status(401).json({ error: '未授权的访问' });
    }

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

// 手动发送今日读经计划到群组（自动唤醒 WhatsApp）
app.post('/api/send-daily-plan', async (req, res) => {
    try {
        const service = await initWhatsAppService();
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

app.get('/api/admin/content', async (req, res) => {
    // 验证管理员权限 - 同时接受 ADMIN_SECRET 和 APP_PASSWORD
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET;
    const appPassword = process.env.APP_PASSWORD;

    if (authHeader !== `Bearer ${adminSecret}` && authHeader !== `Bearer ${appPassword}`) {
        return res.status(401).json({ error: '未授权的访问' });
    }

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
const scheduledMessagesHandler = await import('./api/scheduled-messages.js');
app.get('/api/scheduled-messages', scheduledMessagesHandler.default);
app.post('/api/scheduled-messages', scheduledMessagesHandler.default);
app.put('/api/scheduled-messages', scheduledMessagesHandler.default);
app.delete('/api/scheduled-messages', scheduledMessagesHandler.default);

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
  console.log('🚀 初始化系统组件...');

  // 1. 初始化读经报告解析器
  try {
    const ReadingReportParser = await getReadingReportParserModule();
    const readingReportParser = new ReadingReportParser(dbModule);
    await readingReportParser.loadConfig();
    global.readingReportParser = readingReportParser;
    console.log('✅ 读经报告解析器已初始化');
  } catch (error) {
    console.error('❌ 初始化读经报告解析器失败:', error);
  }

  // 2. 初始化定期消息调度器
  try {
    const MessageScheduler = await getMessageSchedulerModule();
    const messageScheduler = MessageScheduler.getInstance();

    // 设置依赖
    const service = await initWhatsAppService();
    messageScheduler.setDependencies(service, dbModule);

    // 加载配置并启动
    const configPath = path.join(process.cwd(), 'data', 'scheduled-messages.json');
    await messageScheduler.loadConfig(configPath);
    await messageScheduler.start();

    global.messageScheduler = messageScheduler;
    console.log('✅ 定期消息调度器已启动');
  } catch (error) {
    console.error('❌ 初始化定期消息调度器失败:', error);
  }

  // 3. 将解析器注入到 WhatsApp 服务
  try {
    const service = await initWhatsAppService();
    if (service && global.readingReportParser) {
      service.readingReportParser = global.readingReportParser;
      console.log('✅ 读经报告解析器已注入到 WhatsApp 服务');
    }
  } catch (error) {
    console.error('❌ 注入读经报告解析器失败:', error);
  }

  // 4. 初始化自动打卡服务
  try {
    const AutoCheckinService = (await import('./backend/auto-checkin-service.js')).default;
    const service = await initWhatsAppService();
    const autoCheckinService = new AutoCheckinService(dbModule, service);
    await autoCheckinService.start();
    global.autoCheckinService = autoCheckinService;
    console.log('✅ 自动打卡服务已启动');
  } catch (error) {
    console.error('❌ 初始化自动打卡服务失败:', error);
  }

  // 5. 启动智能调试器调度服务（静默模式，自动运行）
  try {
    const debugScheduler = await getDebugSchedulerModule();
    debugScheduler.start(); // 默认静默模式，自动根据时段启用/禁用调试
    global.debugScheduler = debugScheduler;
  } catch (error) {
    console.error('❌ 初始化智能调试器失败:', error);
  }

  // 6. 根据环境变量自动连接 WhatsApp
  if (process.env.WHATSAPP_BAILEYS_AUTO_INIT === 'true') {
    try {
      console.log('🔗 自动连接 WhatsApp...');
      const service = await initWhatsAppService();
      if (!service.isConnected()) {
        await service.connect();
      }
    } catch (error) {
      console.error('❌ 自动连接 WhatsApp 失败:', error);
    }
  }

  console.log('✅ 系统组件初始化完成');
}

app.listen(PORT, async () => {
  console.log(`Server is running on port ${PORT}`);
  await initializeComponents();
});

// 导出 app 用于测试或本地模块化使用
export default app;