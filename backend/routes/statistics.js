import { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';
import { resolvePreferredGroupMemberSnapshot } from '../services/whatsapp/group-members.js';
import { normalizeJid } from '../../api/_lib/user-mapping.js';

export function buildStatisticsRouter({ db, buildStatistics, metrics, getWhatsAppService } = {}) {
    const { whatsappMessagesSent, getMetrics } = metrics;
    const router = Router();

    // 群组标签列表 + 用户→群组映射（仅返回运营台配置的 monitoredGroups）
    router.get('/group-tabs', requireAssistantAuth, async (req, res) => {
        try {
            const [users, snapshots, config] = await Promise.all([
                db.getUsers(),
                db.listGroupMemberSnapshots(),
                db.getAutoCheckinConfig(),
            ]);

            // 仅保留 monitoredGroups 中配置的群组；未配置时返回空列表，避免泄漏未纳入运营台的群组
            const monitoredSet = new Set(
                (config?.monitoredGroups || []).map(g => String(g).trim()).filter(Boolean)
            );
            const filteredSnapshots = monitoredSet.size > 0
                ? snapshots.filter(s => monitoredSet.has(s.groupId))
                : [];

            // 构建 memberJid → groupId[] 的反向索引
            const jidGroups = new Map();
            for (const snap of filteredSnapshots) {
                for (const m of (snap.members || [])) {
                    const jid = m.jid;
                    if (!jid) continue;
                    if (!jidGroups.has(jid)) jidGroups.set(jid, []);
                    jidGroups.get(jid).push(snap.groupId);
                }
            }

            // 群组 → 所属 userId 集合
            const groupUserIds = new Map();
            const userGroupMap = {};

            for (const user of users) {
                // primaryGroupId 优先：管理员指定的统计群组
                if (user.primaryGroupId && monitoredSet.has(user.primaryGroupId)) {
                    userGroupMap[user.id] = [user.primaryGroupId];
                    if (!groupUserIds.has(user.primaryGroupId)) groupUserIds.set(user.primaryGroupId, []);
                    groupUserIds.get(user.primaryGroupId).push(user.id);
                    continue;
                }

                // 回退：通过 JID 匹配群组成员快照
                const contactJid = user.whatsapp_contact_id;
                if (!contactJid) continue;

                const groups = jidGroups.get(contactJid) || [];
                if (groups.length === 0) continue;

                userGroupMap[user.id] = groups;
                for (const gid of groups) {
                    if (!groupUserIds.has(gid)) groupUserIds.set(gid, []);
                    groupUserIds.get(gid).push(user.id);
                }
            }

            const groups = filteredSnapshots.map(snap => ({
                groupId: snap.groupId,
                groupName: snap.groupName || '',
                userIds: groupUserIds.get(snap.groupId) || [],
            }));
            const groupColors = Object.fromEntries(
                Object.entries(config?.groupColors || {}).filter(([groupId]) => monitoredSet.has(String(groupId).trim()))
            );

            res.json({ groups, userGroupMap, groupColors });
        } catch {
            res.status(500).json({ error: '获取群组标签失败' });
        }
    });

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

    router.get('/statistics-preview', requireAssistantAuth, async (req, res) => {
        try {
            const groupId = typeof req.query?.groupId === 'string' ? req.query.groupId.trim() : '';
            if (!groupId) {
                return res.status(400).json({ error: '必须提供 groupId' });
            }

            const allUsers = await db.getUsers();
            const { snapshot, source, groupMembers } = await resolvePreferredGroupMemberSnapshot({
                groupId,
                db,
                getWhatsAppService
            });

            // 构建该群组成员 JID 集合，用于过滤出属于此群组的用户
            const memberJids = new Set();
            for (const m of groupMembers) {
                const jid = normalizeJid(m?.jid || m?.id || m?.whatsappId);
                if (jid) memberJids.add(jid);
            }

            // 只保留属于该群组的用户：primaryGroupId 匹配或 JID 在群组成员中
            const users = allUsers.filter(u => {
                if (u.primaryGroupId) return u.primaryGroupId === groupId;
                const jid = normalizeJid(u.whatsapp_contact_id);
                return jid && memberJids.has(jid);
            });

            const statistics = buildStatistics(users, { groupMembers });

            res.json({
                groupId,
                source,
                snapshot: snapshot ? {
                    groupId: snapshot.groupId || groupId,
                    groupName: snapshot.groupName || snapshot.subject || '',
                    syncedAt: snapshot.syncedAt || null,
                    memberCount: Array.isArray(snapshot.members) ? snapshot.members.length : 0
                } : {
                    groupId,
                    groupName: '',
                    syncedAt: null,
                    memberCount: 0
                },
                statistics: statistics.text,
                text: statistics.text,
                summary: statistics.summary,
                breakdown: statistics.breakdown,
                reminderUsers: statistics.reminderUsers,
                mentionableUsers: statistics.mentionableUsers,
                textOnlyUsers: statistics.textOnlyUsers,
                generatedAt: statistics.generatedAt
            });
        } catch {
            res.status(500).json({ error: '获取统计预览失败' });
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

            const { sendStatistics } = await import('../services/whatsapp/messaging.js');
            await sendStatistics({ groupId, customStats: typeof customStats === 'string' ? customStats : '' });
            whatsappMessagesSent.inc({ result: 'success' });
            res.json({ success: true, message: `统计报告已成功发送到群组 ${groupId}。请在 WhatsApp 中查看。` });
        } catch (error) {
            whatsappMessagesSent.inc({ result: 'failure' });
            const status = error?.code === 'WHATSAPP_NOT_READY_FOR_SEND' ? 503 : 500;
            res.status(status).json({ error: error.message, phase: error?.phase });
        }
    });

    router.post('/statistics-to-channels', requireAssistantAuth, async (req, res) => {
        try {
            const { groupIds } = req.body;
            if (!Array.isArray(groupIds) || groupIds.length === 0) {
                return res.status(400).json({ error: '必须提供非空 groupIds 数组' });
            }

            const { sendStatisticsBatch } = await import('../services/whatsapp/messaging.js');
            const results = await sendStatisticsBatch({ groupIds });
            const successCount = results.filter(r => r.success).length;
            const failCount = results.length - successCount;

            whatsappMessagesSent.inc({ result: 'success' }, successCount);
            if (failCount > 0) whatsappMessagesSent.inc({ result: 'failure' }, failCount);

            res.json({ success: failCount === 0, results, summary: { total: results.length, success: successCount, failed: failCount } });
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
