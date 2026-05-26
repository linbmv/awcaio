import { Router } from 'express';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';
import { resolvePreferredGroupMemberSnapshot } from '../services/whatsapp/group-members.js';
import { normalizeJid, normalizePhoneForMapping } from '../../api/_lib/user-mapping.js';
import { registry } from '../service-registry.js';

function normalizeMonitoredGroupIds(config = {}) {
  return (config?.monitoredGroups || [])
    .map(groupId => String(groupId).trim())
    .filter(Boolean);
}

function buildFilteredMonitoredSnapshots(snapshots = [], monitoredGroupIds = []) {
  const snapshotMap = new Map(
    (Array.isArray(snapshots) ? snapshots : [])
      .filter(snapshot => snapshot?.groupId)
      .map(snapshot => [String(snapshot.groupId).trim(), snapshot]),
  );

  return monitoredGroupIds
    .map(groupId => snapshotMap.get(groupId))
    .filter(Boolean);
}

function buildJidFirstGroupMap(filteredSnapshots = []) {
  const jidFirstGroup = new Map();

  for (const snapshot of filteredSnapshots) {
    for (const member of snapshot.members || []) {
      const jid = normalizeJid(member?.jid || member?.id || member?.whatsappId);
      for (const key of buildIdentityKeys({ jid, phone: member?.phone })) {
        if (!jidFirstGroup.has(key)) {
          jidFirstGroup.set(key, snapshot.groupId);
        }
      }
    }
  }

  return jidFirstGroup;
}

function jidLocalPart(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function buildIdentityKeys({ jid, lid, phone } = {}) {
  const keys = new Set();
  for (const value of [jid, lid]) {
    const normalizedJid = normalizeJid(value);
    if (!normalizedJid) continue;
    keys.add(`jid:${normalizedJid}`);
    const local = jidLocalPart(normalizedJid);
    if (local) keys.add(`local:${local}`);
  }
  const normalizedPhone = normalizePhoneForMapping(phone);
  if (normalizedPhone) keys.add(`phone:${normalizedPhone}`);
  return [...keys];
}

function resolveUserOwnedGroup(user, monitoredSet, jidFirstGroup) {
  const primaryGroupId = String(user?.primaryGroupId || '').trim();
  if (primaryGroupId && monitoredSet.has(primaryGroupId)) {
    return primaryGroupId;
  }

  for (const key of buildIdentityKeys({
    jid: user?.whatsapp_contact_id,
    lid: user?.whatsapp_lid,
    phone: user?.whatsapp_phone || user?.phone,
  })) {
    const groupId = jidFirstGroup.get(key);
    if (groupId) return groupId;
  }

  return null;
}

export function buildStatisticsRouter({ db, buildStatistics, metrics, getWhatsAppService } = {}) {
  const { whatsappMessagesSent, getMetrics } = metrics;
  const router = Router();

  router.get('/group-tabs', requireAssistantAuth, async (_req, res) => {
    try {
      const [users, snapshots, config] = await Promise.all([
        db.getUsers(),
        db.listGroupMemberSnapshots(),
        db.getAutoCheckinConfig(),
      ]);

      const monitoredGroupIds = normalizeMonitoredGroupIds(config);
      const monitoredSet = new Set(monitoredGroupIds);
      const filteredSnapshots = buildFilteredMonitoredSnapshots(snapshots, monitoredGroupIds);
      const jidFirstGroup = buildJidFirstGroupMap(filteredSnapshots);
      const groupUserIds = new Map();
      const userGroupMap = {};
      const ungroupedUserIds = [];

      for (const user of users) {
        const ownerGroup = resolveUserOwnedGroup(user, monitoredSet, jidFirstGroup);
        if (ownerGroup) {
          userGroupMap[user.id] = [ownerGroup];
          if (!groupUserIds.has(ownerGroup)) {
            groupUserIds.set(ownerGroup, []);
          }
          groupUserIds.get(ownerGroup).push(user.id);
          continue;
        }

        if (!normalizeJid(user?.whatsapp_contact_id)) {
          ungroupedUserIds.push(user.id);
        }
      }

      const groups = filteredSnapshots.map(snapshot => ({
        groupId: snapshot.groupId,
        groupName: snapshot.groupName || '',
        userIds: groupUserIds.get(snapshot.groupId) || [],
      }));
      const groupColors = Object.fromEntries(
        Object.entries(config?.groupColors || {}).filter(([groupId]) => monitoredSet.has(String(groupId).trim())),
      );

      res.json({ groups, userGroupMap, groupColors, ungroupedUserIds });
    } catch {
      res.status(500).json({ error: '获取群组标签失败' });
    }
  });

  router.get('/statistics', requireAssistantAuth, async (_req, res) => {
    try {
      const users = await db.getUsers();
      const statistics = buildStatistics(users);
      res.json({
        statistics: statistics.text,
        text: statistics.text,
        displayText: statistics.displayText,
        summary: statistics.summary,
        breakdown: statistics.breakdown,
        generatedAt: statistics.generatedAt,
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

      const [allUsers, config, snapshots] = await Promise.all([
        db.getUsers(),
        db.getAutoCheckinConfig(),
        db.listGroupMemberSnapshots(),
      ]);
      const { snapshot, source, groupMembers } = await resolvePreferredGroupMemberSnapshot({
        groupId,
        db,
        getWhatsAppService,
      });

      const memberKeys = new Set();
      for (const member of groupMembers) {
        const jid = normalizeJid(member?.jid || member?.id || member?.whatsappId);
        for (const key of buildIdentityKeys({ jid, phone: member?.phone })) {
          memberKeys.add(key);
        }
      }

      const monitoredGroupIds = normalizeMonitoredGroupIds(config);
      const monitoredSet = new Set(monitoredGroupIds);
      const filteredSnapshots = buildFilteredMonitoredSnapshots(snapshots, monitoredGroupIds);
      const jidFirstGroup = buildJidFirstGroupMap(filteredSnapshots);

      const users = allUsers.filter(user => {
        const ownerGroup = resolveUserOwnedGroup(user, monitoredSet, jidFirstGroup);
        if (ownerGroup) {
          return ownerGroup === groupId;
        }

        return buildIdentityKeys({
          jid: user?.whatsapp_contact_id,
          lid: user?.whatsapp_lid,
          phone: user?.whatsapp_phone || user?.phone,
        }).some(key => memberKeys.has(key));
      });

      const statistics = buildStatistics(users, { groupMembers });

      res.json({
        groupId,
        source,
        snapshot: snapshot
          ? {
              groupId: snapshot.groupId || groupId,
              groupName: snapshot.groupName || snapshot.subject || '',
              syncedAt: snapshot.syncedAt || null,
              memberCount: Array.isArray(snapshot.members) ? snapshot.members.length : 0,
            }
          : {
              groupId,
              groupName: '',
              syncedAt: null,
              memberCount: 0,
            },
        statistics: statistics.text,
        text: statistics.text,
        displayText: statistics.displayText,
        summary: statistics.summary,
        breakdown: statistics.breakdown,
        reminderUsers: statistics.reminderUsers,
        mentionableUsers: statistics.mentionableUsers,
        textOnlyUsers: statistics.textOnlyUsers,
        generatedAt: statistics.generatedAt,
      });
    } catch {
      res.status(500).json({ error: '获取统计预览失败' });
    }
  });

  router.post('/statistics-to-channel', requireAssistantAuth, async (req, res) => {
    try {
      const { groupId, customStats } = req.body;
      if (!groupId) return res.status(400).json({ error: '必须提供 groupId' });

      const hasCustomStats = typeof customStats === 'string'
        ? customStats.trim().length > 0
        : customStats !== undefined && customStats !== null;
      if (hasCustomStats) {
        return res.status(400).json({
          error: '统计发送已统一由后端生成，不允许前端传入自定义统计文本'
        });
      }

      const { sendStatistics } = await import('../services/whatsapp/messaging.js');
      await sendStatistics({ groupId });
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
      const successCount = results.filter(result => result.success).length;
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

  router.get('/debug/status', requireAdminAuth, (_req, res) => {
    const debugScheduler = registry.get('debugScheduler');
    if (!debugScheduler) return res.status(503).json({ error: '调试器服务未启动' });
    const next = debugScheduler.getNextSchedule();
    res.json({ enabled: debugScheduler.debugEnabled, currentSchedule: debugScheduler.currentSchedule, nextSchedule: next });
  });

  router.post('/debug/toggle', requireAdminAuth, (req, res) => {
    const debugScheduler = registry.get('debugScheduler');
    if (!debugScheduler) return res.status(503).json({ error: '调试器服务未启动' });
    const { enabled } = req.body;
    if (enabled) {
      debugScheduler.enableDebug({ reason: '手动启用', start: 'N/A', end: 'N/A', priority: 'manual' }, true);
    } else {
      debugScheduler.disableDebug(true);
    }
    res.json({ success: true, enabled: debugScheduler.debugEnabled, manualOverride: debugScheduler.manualOverride });
  });

  router.post('/auto-checkin/enable', requireAdminAuth, async (_req, res) => {
    try {
      const config = await db.getAutoCheckinConfig();
      config.enabled = true;
      await db.saveAutoCheckinConfig(config);
      const service = registry.get('autoCheckinService');
      if (service) await service.start();
      res.json({ success: true, message: '自动打卡已启用' });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  router.post('/auto-checkin/disable', requireAdminAuth, async (_req, res) => {
    try {
      const config = await db.getAutoCheckinConfig();
      config.enabled = false;
      await db.saveAutoCheckinConfig(config);
      registry.get('autoCheckinService')?.stop?.();
      res.json({ success: true, message: '自动打卡已禁用' });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  router.post('/scheduler/start', requireAdminAuth, async (_req, res) => {
    try {
      const scheduler = registry.get('messageScheduler');
      if (!scheduler) return res.status(500).json({ success: false, error: '调度器未初始化' });
      try { scheduler.stop(); } catch {}
      await scheduler.start();
      res.json({ success: true, message: '调度器已启动' });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  router.post('/scheduler/stop', requireAdminAuth, async (_req, res) => {
    try {
      const scheduler = registry.get('messageScheduler');
      if (!scheduler) return res.json({ success: true, message: '调度器未初始化' });
      scheduler.stop();
      res.json({ success: true, message: '调度器已停止' });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  router.get('/metrics', requireAdminAuth, async (_req, res) => {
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
