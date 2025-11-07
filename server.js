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

// 导入模块（使用动态导入）
const getDbModule = async () => {
  const isVercel = process.env.VERCEL_ENV || process.env.VERCEL || process.env.EDGE_CONFIG; // Vercel环境变量
  if (isVercel) {
    // Vercel环境使用Edge Config
    const dbModuleObj = await import('./backend/db.js');
    return dbModuleObj.db;
  } else {
    // 本地开发环境使用本地数据库
    const localDbModuleObj = await import('./backend/local-db.js');
    return localDbModuleObj.db;
  }
};

const getUtilsModule = async () => await import('./backend/utils.js');

const getWhatsAppRoutes = async () => {
  const whatsappRoutesModule = await import('./api/whatsapp-api.js');
  return whatsappRoutesModule.default;
};

// 导入scraper模块
const getScraperModule = async () => await import('./backend/scraper.js');

// 导入whatsapp-enhanced模块
const getWhatsAppEnhancedModule = async () => {
  const whatsappModule = await import('./api/whatsapp-enhanced.js');
  return whatsappModule.default || whatsappModule;
};

// 根据环境选择数据库实现
const dbModule = await getDbModule();
const utilsModule = await getUtilsModule();
const { generateStatisticsText, validateUser } = utilsModule;
const whatsappRoutes = await getWhatsAppRoutes();
const scraperModule = await getScraperModule();

const app = express();
app.use(cors());
// 显式设置UTF-8编码以支持中文
app.use(express.json({ encoding: 'utf-8' }));

// 使用WhatsApp API路由
app.use('/api/whatsapp', whatsappRoutes);

// 使用通知API路由
const getNotificationModule = async () => {
  const notificationModule = await import('./api/notification.js');
  return notificationModule.default;
};
const notificationHandler = await getNotificationModule();
app.use('/api/notification', notificationHandler);

// 根据环境服务构建后的静态文件
const staticDir = process.env.VERCEL ? 'dist' : 'frontend/dist';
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

// 通过特定渠道发送统计信息
app.post('/api/statistics-to-channel', async (req, res) => {
    try {
        const { customStats, channel } = req.body;

        if (!customStats || !channel) {
            return res.status(400).json({ error: '缺少customStats或channel参数' });
        }

        // 导入notification模块并创建服务实例
        const notificationModule = await import('./api/notification.js');
        const NotificationService = notificationModule.NotificationService;
        const notificationService = new NotificationService();

        await notificationService.send(channel, customStats);

        res.json({
            success: true,
            message: `统计信息已发送到 ${channel}`,
            channel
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

        // 每周获取一次本周的读经计划数据 (执行于每周一凌晨00:15) - 保持原有逻辑
        const dayOfWeek = new Date().getDay(); // 0 = Sunday, 1 = Monday, etc.
        if (dayOfWeek === 1) { // Monday
            try {
                const today = new Date();
                // Set to beginning of today to ensure we get the correct week
                today.setHours(0, 0, 0, 0);
                const weekStartDate = today.toISOString().split('T')[0];
                console.log(`开始获取本周(${weekStartDate}开始)的读经计划数据...`);

                // 获取本周的读经计划数据
                const weeklyReadingPlans = await scraperModule.getBibleReadingPlanForWeek(weekStartDate);
                if (weeklyReadingPlans && weeklyReadingPlans.length > 0) {
                    await dbModule.saveBibleReadingPlans(weeklyReadingPlans);
                    console.log(`本周(${weekStartDate}开始)的读经计划数据获取并保存完成，共${weeklyReadingPlans.length}条`);
                }
            } catch (weeklyScrapeError) {
                console.error('获取本周数据失败:', weeklyScrapeError);
            }
        }

        await dbModule.updateLastResetTime();
        console.log(`定时任务完成。处理了 ${processedUsers} 个用户，总共 ${users.length} 个用户。`);

        return users; // Return for testing purposes
    } catch (error) {
        console.error('定时任务执行失败:', error);
        throw error;
    }
}

// 只在非 Vercel 环境中启动本地定时任务（避免重复执行）
if (!process.env.VERCEL_ENV) {
    // 每天凌晨4点01分执行 - 重置用户状态和发送读经计划/圣徒日历
    cron.schedule('1 4 * * *', runCronJob, {
        timezone: process.env.TIMEZONE || 'Asia/Shanghai'
    });
    console.log('Local cron job scheduled for 04:01 daily (04:01)');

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
} else {
    console.log('Running on Vercel, using Vercel Cron instead of local cron');
}

// 全局WhatsApp服务实例（确保单例）
let whatsappServiceInstance = null;

// 初始化WhatsApp服务
if (process.env.WHATSAPP_BAILEYS_ENABLED === 'true') {
    console.log('正在初始化WhatsApp Baileys服务...');
    try {
        // 导入并获取WhatsApp服务单例
        const whatsappModule = await import('./api/whatsapp-enhanced.js');
        whatsappServiceInstance = whatsappModule.default || whatsappModule;

        if (whatsappServiceInstance && typeof whatsappServiceInstance.connect === 'function') {
            // 检查是否已经连接
            if (!whatsappServiceInstance.isConnected()) {
                whatsappServiceInstance.connect().catch(error => {
                    console.error('WhatsApp Baileys服务连接失败:', error);
                });
            }
            console.log('WhatsApp Baileys服务初始化完成');
        } else {
            console.error('WhatsApp服务模块未正确导出connect方法');
        }
    } catch (error) {
        console.error('导入WhatsApp服务失败:', error);
    }
}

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
    // 验证管理员权限
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET || process.env.APP_PASSWORD || 'admin123';
    if (authHeader !== `Bearer ${adminSecret}`) {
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
    // 验证管理员权限
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET || process.env.APP_PASSWORD || 'admin123';
    if (authHeader !== `Bearer ${adminSecret}`) {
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
    // 验证管理员权限
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET || process.env.APP_PASSWORD || 'admin123';
    if (authHeader !== `Bearer ${adminSecret}`) {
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
    // 验证管理员权限
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET || process.env.APP_PASSWORD || 'admin123';
    if (authHeader !== `Bearer ${adminSecret}`) {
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

app.get('/api/admin/content', async (req, res) => {
    // 验证管理员权限
    const authHeader = req.headers['authorization'];
    const adminSecret = process.env.ADMIN_SECRET || process.env.APP_PASSWORD || 'admin123';
    if (authHeader !== `Bearer ${adminSecret}`) {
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

// SPA路由 - 在所有API路由之后
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'frontend/dist', 'index.html'));
});

// Vercel 兼容的处理函数
const handler = (req, res) => {
  // 代理请求到 Express 应用
  app(req, res);
};

// 只在非 Vercel 环境中启动服务器
if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 3001; // 使用环境变量PORT，如果未设置则使用3001
  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

// 导出 app 用于本地开发和 Vercel 环境
export default app;
export { handler };