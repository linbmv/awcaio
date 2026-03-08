import { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';

export function buildStatisticsRouter({ db, buildStatistics, metrics }) {
    const { whatsappMessagesSent, getMetrics } = metrics;
    const router = Router();

    router.get('/statistics', requireAssistantAuth, async (req, res) => {
        try {
            const users = await db.getUsers();
            const statistics = buildStatistics(users);
            res.json({
                statistics: statistics.text,
                text: statistics.text,
                summary: statistics.summary,
                breakdown: statistics.breakdown,
                generatedAt: statistics.generatedAt
            });
        } catch {
            res.status(500).json({ error: '获取统计信息失败' });
        }
    });

    router.post('/send-statistics', requireAdminAuth, async (req, res) => {
        try {
            const statistics = req.body?.statistics ?? req.body?.stats ?? '';
            if (typeof statistics !== 'string' || !statistics.trim()) {
                return res.status(400).json({ error: '缺少 statistics/stats 文本' });
            }
            console.log('Sending statistics:', { length: statistics.length });
            res.json({ success: true, message: '统计信息已发送' });
        } catch {
            res.status(500).json({ error: '发送统计信息失败' });
        }
    });

    router.post('/statistics-to-channel', requireAssistantAuth, async (req, res) => {
        try {
            const { groupId, customStats } = req.body;
            if (!groupId) return res.status(400).json({ error: '必须提供 groupId' });

            const { ensureConnected } = await import('../../backend/services/whatsapp/connection-enhanced.js');
            const whatsappService = await ensureConnected();

            if (!whatsappService.isConnected()) {
                return res.status(503).json({ error: 'WhatsApp 服务未连接，请稍后重试' });
            }

            await new Promise(resolve => setTimeout(resolve, 2000));

            if (!whatsappService.isConnected()) {
                return res.status(503).json({ error: 'WhatsApp 连接未就绪，请稍后重试' });
            }

            const { sendText } = await import('../../api/_lib/message-sender.js');
            if (customStats && typeof customStats === 'string' && customStats.trim()) {
                await sendText(groupId, customStats);
            } else {
                const users = await db.getUsers();
                const statistics = buildStatistics(users);
                await sendText(groupId, statistics.text);
            }
            whatsappMessagesSent.inc({ result: 'success' });
            res.json({ success: true, message: `统计报告已成功发送到群组 ${groupId}。请在 WhatsApp 中查看。` });
        } catch (error) {
            whatsappMessagesSent.inc({ result: 'failure' });
            const status = error?.code === 'WHATSAPP_NOT_READY_FOR_SEND' ? 503 : 500;
            res.status(status).json({ error: error.message, phase: error?.phase });
        }
    });

    router.get('/debug/status', requireAdminAuth, (req, res) => {
        const debugScheduler = global.debugScheduler;
        if (!debugScheduler) return res.status(503).json({ error: '调试器服务未启动' });
        const next = debugScheduler.getNextSchedule();
        res.json({ enabled: debugScheduler.debugEnabled, currentSchedule: debugScheduler.currentSchedule, nextSchedule: next });
    });

    router.post('/debug/toggle', requireAdminAuth, (req, res) => {
        const debugScheduler = global.debugScheduler;
        if (!debugScheduler) return res.status(503).json({ error: '调试器服务未启动' });
        const { enabled } = req.body;
        if (enabled) {
            debugScheduler.enableDebug({ reason: '手动启用', start: 'N/A', end: 'N/A', priority: 'manual' }, true);
        } else {
            debugScheduler.disableDebug(true);
        }
        res.json({ success: true, enabled: debugScheduler.debugEnabled, manualOverride: debugScheduler.manualOverride });
    });

    router.post('/auto-checkin/enable', requireAdminAuth, async (req, res) => {
        try {
            const config = await db.getAutoCheckinConfig();
            config.enabled = true;
            await db.saveAutoCheckinConfig(config);
            const service = global.autoCheckinService;
            if (service) await service.start();
            res.json({ success: true, message: '自动打卡已启用' });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    router.post('/auto-checkin/disable', requireAdminAuth, async (req, res) => {
        try {
            const config = await db.getAutoCheckinConfig();
            config.enabled = false;
            await db.saveAutoCheckinConfig(config);
            global.autoCheckinService?.stop?.();
            res.json({ success: true, message: '自动打卡已禁用' });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    router.post('/scheduler/start', requireAdminAuth, async (req, res) => {
        try {
            const scheduler = global.messageScheduler;
            if (!scheduler) return res.status(500).json({ success: false, error: '调度器未初始化' });
            try { scheduler.stop(); } catch {}
            await scheduler.start();
            res.json({ success: true, message: '调度器已启动' });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    router.post('/scheduler/stop', requireAdminAuth, async (req, res) => {
        try {
            const scheduler = global.messageScheduler;
            if (!scheduler) return res.json({ success: true, message: '调度器未初始化' });
            scheduler.stop();
            res.json({ success: true, message: '调度器已停止' });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    router.get('/metrics', requireAdminAuth, async (req, res) => {
        try {
            const metricsData = await getMetrics();
            res.set('Content-Type', 'text/plain');
            res.send(metricsData);
        } catch {
            res.status(500).send('Error generating metrics');
        }
    });

    return router;
}
