import { db as dbModule } from './backend/local-db.js';
import {
    businessUserGauge,
    cronJobCounter
} from './backend/observability/metrics/prometheus.js';

export async function runCronJob() {
    try {
        console.log('开始执行定时任务 at', new Date().toISOString());
        const users = await dbModule.getUsers();
        console.log(`获取到 ${users.length} 个用户`);
        const config = await dbModule.getConfig();
        const maxUnreadDays = config.maxUnreadDays || 7;

        let processedUsers = 0;
        for (const user of users) {
            if (user.frozen) continue;

            // 使用 modifyUser 原子操作：锁内读取最新状态再计算，
            // 避免与实时打卡并发时覆盖对方的更新
            await dbModule.modifyUser(user.id, (freshUser) => {
                if (freshUser.frozen) return null;

                if (!freshUser.isRead) {
                    const unreadDays = (freshUser.unreadDays || 0) + 1;
                    return {
                        isRead: false,
                        unreadDays: Math.min(unreadDays, maxUnreadDays),
                        frozen: unreadDays >= maxUnreadDays,
                    };
                }

                return {
                    isRead: false,
                    unreadDays: 1,
                };
            });
            processedUsers++;
        }

        try {
            const todayStr = new Date().toISOString().split('T')[0];
            await dbModule.getBibleReadingPlan(todayStr);
        } catch (e) {
            console.error('获取今日读经计划失败:', e);
        }

        try {
            await dbModule.cleanupOldMessages();
        } catch (e) {
            console.error('清理旧消息失败:', e);
        }

        await dbModule.clearCheckinRecordLocks();
        await dbModule.updateLastResetTime();
        console.log(`定时任务完成。处理了 ${processedUsers} 个用户，总共 ${users.length} 个用户。`);
        businessUserGauge.set(users.length);
        cronJobCounter.inc({ job: 'daily-reset', status: 'success' });
        return users;
    } catch (error) {
        console.error('定时任务执行失败:', error);
        cronJobCounter.inc({ job: 'daily-reset', status: 'failure' });
        throw error;
    }
}
