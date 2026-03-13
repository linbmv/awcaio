import { Router } from 'express';
import path from 'path';
import { requireAdminAuth } from '../middleware/auth.js';

export function buildContentRouter({ db, ingestManualCheckinEvent, buildUserLookupMap }) {
    const router = Router();

    router.post('/test-cron', requireAdminAuth, async (req, res) => {
        try {
            const { runCronJob } = await import('../../server-cron.js');
            const result = await runCronJob();
            res.json({ message: 'Cron job executed successfully', result });
        } catch (error) {
            res.status(500).json({ error: 'Cron job failed' });
        }
    });

    router.post('/audit-checkins', requireAdminAuth, async (req, res) => {
        try {
            const { days = 7, autoFix = false, groupId } = req.body;

            // 强制要求 groupId，防止跨群审核
            if (!groupId) {
                return res.status(400).json({ success: false, error: '缺少 groupId 参数' });
            }

            const { extractCheckinEvents } = await import('../../backend/checkin-detector.js');
            const whatsappMessages = await db.getWhatsAppMessages({ chatId: groupId });
            const users = await db.getUsers();
            const userMap = buildUserLookupMap(users);
            const config = await db.getAutoCheckinConfig();

            const endDate = new Date();
            const startDate = new Date();
            startDate.setDate(startDate.getDate() - days);
            const allCheckins = await db.getCheckinRecords({
                fromDate: startDate.toISOString().split('T')[0],
                toDate: endDate.toISOString().split('T')[0]
            });

            const checkinIndex = new Map();
            allCheckins.forEach(c => checkinIndex.set(`${c.userId}_${c.date}`, c));

            const issues = [];
            const stats = { totalMessages: 0, messagesWithKeyword: 0, userNotFound: 0, missingCheckin: 0, hasCheckin: 0 };

            for (const msg of whatsappMessages) {
                stats.totalMessages++;
                const messageObj = {
                    id: msg.id, chatId: msg.chatId,
                    from: { id: msg.from?.id, name: msg.from?.name },
                    message: msg.message, timestamp: msg.timestamp
                };
                const events = await extractCheckinEvents(messageObj, config, db, userMap);
                if (events.length > 0) stats.messagesWithKeyword++;

                for (const event of events) {
                    if (!event.user) {
                        issues.push({ type: 'user_not_found', message: '发送者未关联到任何用户', details: {
                            sender: event.senderName || event.senderJid, senderId: event.senderJid,
                            extractedUserName: event.parsedUserName, date: event.date,
                            content: event.line, timestamp: event.timestamp
                        }});
                        stats.userNotFound++;
                        continue;
                    }
                    const hasCheckin = checkinIndex.has(`${event.user.id}_${event.date}`);
                    if (!hasCheckin) {
                        issues.push({ type: 'missing_checkin', message: '用户发送了"读经完成"但没有打卡记录', details: {
                            userName: event.user.name, userId: event.user.id,
                            sender: event.senderName || event.senderJid, senderId: event.senderJid,
                            chatId: event.chatId, messageId: event.messageId,
                            date: event.date, content: event.line, timestamp: event.timestamp
                        }});
                        stats.missingCheckin++;
                    } else {
                        stats.hasCheckin++;
                    }
                }
            }

            let fixedCount = 0;
            if (autoFix) {
                const configData = await db.getConfig();
                for (const issue of issues.filter(i => i.type === 'missing_checkin')) {
                    try {
                        const user = await db.getUserById(issue.details.userId);
                        if (!user) {
                            continue;
                        }

                        const ingestResult = await ingestManualCheckinEvent({
                            db,
                            user,
                            event: {
                                days: 1,
                                date: issue.details.date,
                                source: 'audit-fix',
                                timestamp: issue.details.timestamp,
                                chatId: issue.details.chatId,
                                senderJid: issue.details.senderId,
                                messageId: issue.details.messageId,
                                line: issue.details.content,
                            },
                            config: configData,
                        });

                        if (ingestResult?.success && ingestResult.saved) {
                            fixedCount++;
                        }
                    } catch (error) {
                        console.error('创建打卡记录失败:', error);
                    }
                }
            }

            res.json({ success: true, groupId, stats, issues, fixed: autoFix ? fixedCount : undefined, period: {
                start: startDate.toISOString().split('T')[0],
                end: endDate.toISOString().split('T')[0], days
            }});
        } catch (error) {
            res.status(500).json({ error: '审核失败', message: error.message });
        }
    });

    router.get('/daily-plan', requireAdminAuth, async (req, res) => {
        try {
            const { date: queryDate, type } = req.query;
            const date = queryDate || new Date().toISOString().split('T')[0];
            let result;
            if (type === 'reading') {
                result = await db.getBibleReadingPlan(date);
            } else if (type === 'calendar') {
                result = await db.getSaintCalendar(date);
            } else {
                const [readingPlan, saintCalendar] = await Promise.all([
                    db.getBibleReadingPlan(date),
                    db.getSaintCalendar(date)
                ]);
                result = { readingPlan, saintCalendar };
            }
            if (!result) return res.status(404).json({ error: '未找到指定日期的内容' });
            res.status(200).json(result);
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.get('/user-reading-status', requireAdminAuth, async (req, res) => {
        try {
            const { date } = req.query;
            const userId = req.headers['user-id'];
            if (!userId || !date) return res.status(400).json({ error: '缺少用户ID或日期参数' });
            const status = await db.getUserReadingStatus(userId, date);
            res.status(200).json(status || { is_read: false });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/user-reading-status', requireAdminAuth, async (req, res) => {
        try {
            const { date, days = 1 } = req.body;
            const userId = req.headers['user-id'];
            if (!userId || !date) return res.status(400).json({ error: '缺少用户ID或日期参数' });
            const user = await db.getUserById(userId);
            if (!user) return res.status(404).json({ error: '用户不存在' });
            const config = await db.getConfig();
            const ingestResult = await ingestManualCheckinEvent({
                db, user, event: { days, date, source: 'manual', timestamp: Date.now() }, config
            });
            const readingStatus = await db.getUserReadingStatus(userId, date);
            const updatedUser = await db.getUserById(userId);
            res.status(200).json({
                ...(readingStatus || { is_read: false }), source: 'manual',
                userState: { id: updatedUser?.id, isRead: updatedUser?.isRead, unreadDays: updatedUser?.unreadDays, frozen: updatedUser?.frozen },
                ingest: ingestResult
            });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/admin/content', requireAdminAuth, async (req, res) => {
        try {
            if (req.body.type === 'bible-reading-plans') {
                const result = await db.saveBibleReadingPlans(req.body.data);
                return res.status(200).json(result);
            }
            if (req.body.type === 'saint-calendar') {
                const result = await db.saveSaintCalendar(req.body.data);
                return res.status(200).json(result);
            }
            res.status(400).json({ error: '无效的请求' });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/admin/week-plan', requireAdminAuth, async (req, res) => {
        try {
            const { startDate } = req.body;
            if (!startDate) return res.status(400).json({ error: '缺少开始日期参数' });
            const plans = [];
            const start = new Date(startDate);
            for (let i = 0; i < 7; i++) {
                const date = new Date(start);
                date.setDate(date.getDate() + i);
                const plan = await db.getBibleReadingPlan(date.toISOString().split('T')[0]);
                if (plan) plans.push(plan);
            }
            res.status(200).json({ message: `从 ${startDate} 开始的一周读经计划获取完成`, count: plans.length, plans });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/send-daily-plan', requireAdminAuth, async (req, res) => {
        try {
            const { sendReadingPackages } = await import('../../backend/services/whatsapp/messaging.js');
            const today = new Date().toISOString().split('T')[0];
            const [data, calendar] = await Promise.all([
                db.getBibleReadingPlan(today),
                db.getSaintCalendar(today, { forSend: true })
            ]);
            const groups = [
                process.env.WHATSAPP_GROUP_1,
                process.env.WHATSAPP_GROUP_2,
                process.env.WHATSAPP_GROUP_3
            ].filter(Boolean);
            const planContent = data?.content || '';
            const calendarContent = calendar?.content || '';

            await sendReadingPackages({
                groups,
                planContent,
                calendarContent,
                delayMs: 2000,
            });

            res.json({
                success: true,
                results: groups.map(groupId => ({ groupId, status: 'success' })),
            });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    router.get('/admin/content', requireAdminAuth, async (req, res) => {
        try {
            if (req.query.type === 'bible-reading-plan' && req.query.date) {
                return res.status(200).json(await db.getBibleReadingPlan(req.query.date) || {});
            }
            if (req.query.type === 'saint-calendar' && req.query.date) {
                return res.status(200).json(await db.getSaintCalendar(req.query.date) || {});
            }
            res.status(400).json({ error: '无效的请求' });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    return router;
}
