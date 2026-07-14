import { db as dbModule } from './backend/local-db.js';
import {
    businessUserGauge,
    cronJobCounter
} from './backend/observability/metrics/prometheus.js';
import { applyDailyUnreadProgress } from './backend/domain/checkin/checkin-state-engine.js';
import { resolveOperationalDate } from './backend/domain/checkin/recompute-service.js';
import { sendAlert } from './backend/observability/alerts/notifier.js';

// 每日读经状态重置。
// 幂等由 modifyUserOnceDaily 的每用户/每业务日日志（daily_reset_log）保证：
// cron 抖动、进程重启补跑、部分失败后重跑，只会补处理当日尚无日志的用户，
// 已成功用户不会被重复累加 unreadDays。
// force=true 时无视每用户日志强制执行（仅供管理员显式触发的排障场景）。
export async function runCronJob({ force = false } = {}) {
    try {
        console.log('开始执行定时任务 at', new Date().toISOString());
        const config = await dbModule.getConfig();

        const todayBusinessDate = resolveOperationalDate(Date.now(), config);
        if (!todayBusinessDate) {
            throw new Error('无法解析当前业务日，拒绝执行每日重置（幂等日志需要有效的 business_date）');
        }
        const runId = `cron-${Date.now()}`;

        const users = await dbModule.getUsers();
        console.log(`获取到 ${users.length} 个用户`);

        let processedUsers = 0;
        let skippedUsers = 0;
        let failedUsers = 0;
        for (const user of users) {
            if (user.frozen) continue;

            // modifyUserOnceDaily：幂等日志插入与用户状态更新在同一事务内，
            // 锁内读取最新状态再计算，避免与实时打卡并发时覆盖对方的更新。
            // 单用户失败不中断整批：一条损坏记录不应阻断其余用户当日重置。
            try {
                const { skipped } = await dbModule.modifyUserOnceDaily(user.id, todayBusinessDate, (freshUser) => {
                    if (freshUser.frozen) return null;
                    return applyDailyUnreadProgress(freshUser, config);
                }, { force, runId });
                if (skipped) {
                    skippedUsers++;
                } else {
                    processedUsers++;
                }
            } catch (userError) {
                failedUsers++;
                console.error(`用户 ${user.id} 每日重置失败，已跳过：`, userError);
            }
        }

        // 04:05 只负责推进新业务日的用户状态，不再附带执行其它副作用任务，
        // 以免自动统计/历史锁定记录在凌晨反向改写管理员当日最终裁定。
        if (processedUsers === 0 && failedUsers === 0 && skippedUsers > 0) {
            console.log(`业务日 ${todayBusinessDate} 全部用户已重置，本次为空跑（如需强制请传 force）`);
            cronJobCounter.inc({ job: 'daily-reset', status: 'skipped' });
            businessUserGauge.set(users.length);
            return users;
        }

        console.log(`定时任务完成。成功 ${processedUsers} 个，跳过 ${skippedUsers} 个，失败 ${failedUsers} 个，总共 ${users.length} 个用户。`);
        businessUserGauge.set(users.length);
        cronJobCounter.inc({ job: 'daily-reset', status: failedUsers === 0 ? 'success' : 'partial_failure' });

        if (failedUsers > 0) {
            await sendAlert({
                title: '每日读经状态重置部分失败',
                message: `${failedUsers}/${users.length} 个用户重置失败，业务日 ${todayBusinessDate} 将在下次运行仅补跑失败用户`,
                severity: 'error',
                metadata: { job: 'daily-reset', failedUsers, totalUsers: users.length, businessDate: todayBusinessDate },
            }).catch(() => {});
        }
        return users;
    } catch (error) {
        console.error('定时任务执行失败:', error);
        cronJobCounter.inc({ job: 'daily-reset', status: 'failure' });
        await sendAlert({
            title: '每日读经状态重置失败',
            message: `runCronJob 整体异常，全体用户今日未重置：${error?.message || error}`,
            severity: 'critical',
            metadata: { job: 'daily-reset' },
        }).catch(() => {});
        throw error;
    }
}
