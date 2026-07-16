export function registerGroupRoutes({
  router,
  enhancedWhatsAppService,
  db,
  requireAdminAuth,
  requireAssistantAuth,
  validateBodyCollect,
  v,
  sendText,
  logger,
  isValidJid,
  normalizeJid,
  upsertLinkedContactForDevotionalUser,
  buildGroupMemberEvidence,
  unlinkReadingUserFromAllContacts,
  publishAutoCheckinStreamEvent,
}) {
// 获取群组列表（支持离线模式）
router.get('/groups', requireAdminAuth, async (req, res) => {
  try {
    // 在线模式：获取实时群组
    if (enhancedWhatsAppService.isConnected()) {
      const groups = await enhancedWhatsAppService.getAllGroups();
      return res.json({ groups, source: 'live' });
    }

    // 离线模式：从本地缓存读取
    try {
      const fs = await import('fs/promises');
      const path = await import('path');
      const cacheFile = path.join(process.cwd(), 'data', 'whatsapp-contacts.json');
      const cacheData = await fs.readFile(cacheFile, 'utf-8');
      const cache = JSON.parse(cacheData);

      res.json({
        groups: cache.groups || [],
        source: 'cache',
        lastUpdate: cache.lastUpdate
      });
    } catch (cacheError) {
      logger.error('读取缓存失败:', { error: cacheError.message });
      res.status(503).json({
        error: 'WhatsApp服务未连接且无可用缓存',
        details: cacheError.message
      });
    }
  } catch (error) {
    logger.error('获取群组列表失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});


router.get('/groups/:groupId/members', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;
    const forceSync = String(req.query?.force || '').toLowerCase() === 'true';
    let snapshot = null;

    if (enhancedWhatsAppService.isConnected()) {
      snapshot = forceSync
        ? await enhancedWhatsAppService.syncGroupMembers(groupId)
        : await enhancedWhatsAppService.getGroupMembers(groupId, { allowCache: true });
    } else {
      snapshot = await db.getGroupMemberSnapshot(groupId);
    }

    if (!snapshot) {
      return res.status(404).json({ error: '未找到群成员快照' });
    }

    res.json({
      success: true,
      source: enhancedWhatsAppService.isConnected() ? (forceSync ? 'live-sync' : 'live-or-cache') : 'cache',
      snapshot,
    });
  } catch (error) {
    logger.error('获取群成员快照失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/groups/:groupId/sync-members', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    const snapshot = await enhancedWhatsAppService.syncGroupMembers(groupId);
    res.json({
      success: true,
      message: '群成员同步成功',
      snapshot,
    });
  } catch (error) {
    logger.error('同步群成员失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/groups/:groupId/members/:jid/mark-devotional', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;
    const jid = decodeURIComponent(req.params.jid || '').trim();
    const { userId, displayName = '' } = req.body || {};

    if (!groupId || !jid) {
      return res.status(400).json({ success: false, error: '缺少 groupId 或 jid 参数' });
    }

    if (!isValidJid(jid)) {
      return res.status(400).json({ success: false, error: '无效的 WhatsApp JID 格式' });
    }

    const snapshot = enhancedWhatsAppService.isConnected()
      ? await enhancedWhatsAppService.getGroupMembers(groupId, { allowCache: true })
      : await db.getGroupMemberSnapshot(groupId);

    if (!snapshot) {
      return res.status(404).json({ success: false, error: '未找到群成员快照' });
    }

    const normalizedJid = normalizeJid(jid) || jid;
    const member = (snapshot.members || []).find(item => (normalizeJid(item?.jid) || item?.jid) === normalizedJid);
    if (!member) {
      return res.status(404).json({ success: false, error: '群成员不存在于当前快照中' });
    }

    const markedBy = req.admin?.sub || req.admin?.username || req.admin?.name || req.admin?.role || 'admin';
    const evidence = buildGroupMemberEvidence({ groupId, jid: normalizedJid, member, markedBy });

    let user = null;
    if (userId) {
      user = await db.markUserAsDevotional(userId, {
        source: 'manual',
        markedBy,
        evidence,
        whatsappContactId: normalizedJid,
        whatsappPhone: member.phone,
        primaryGroupId: groupId,
      });
      if (!user) {
        return res.status(404).json({ success: false, error: '目标读经用户不存在' });
      }
    } else {
      user = await db.createOrPromoteDevotionalUser({
        jid: normalizedJid,
        name: String(displayName || member.displayName || member.notify || member.pushName || '').trim() || normalizedJid.split('@')[0],
        phone: member.phone,
        primaryGroupId: groupId,
        source: 'manual',
        evidence,
        markedBy,
      });
    }

    await upsertLinkedContactForDevotionalUser(user, normalizedJid, member);

    if (enhancedWhatsAppService.isConnected()) {
      enhancedWhatsAppService.linkReadingUser?.(user.id, normalizedJid);
    }

    return res.json({
      success: true,
      message: userId ? '已将群成员标记到现有读经用户' : '已将群成员标记为读经用户',
      snapshot: {
        groupId: snapshot.groupId,
        groupName: snapshot.groupName,
        syncedAt: snapshot.syncedAt,
      },
      member,
      user,
    });
  } catch (error) {
    logger.error('手工标记读经用户失败:', { error: error.message });
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 解绑用户的 WhatsApp 关联
router.delete('/users/:userId/unlink-whatsapp', requireAdminAuth, async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await db.getUserById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: '用户不存在'
      });
    }

    const bindingTypes = [
      user.whatsapp_contact_id ? 'whatsapp_contact_id' : null,
      user.whatsapp_lid ? 'whatsapp_lid' : null,
      user.whatsapp_phone ? 'whatsapp_phone' : null
    ].filter(Boolean);

    if (bindingTypes.length === 0) {
      return res.status(400).json({
        success: false,
        error: '该用户未绑定 WhatsApp'
      });
    }

    // 先更新数据库和联系人反向关联；只有持久化成功后才清理运行时映射。
    const unlinkResult = await unlinkReadingUserFromAllContacts({ db, userId });
    if (!unlinkResult?.success) {
      return res.status(unlinkResult?.status || 500).json({
        success: false,
        error: unlinkResult?.error || '解绑 WhatsApp 失败'
      });
    }

    let runtimeMappingCleared = false;
    if (enhancedWhatsAppService.isConnected()) {
      try {
        enhancedWhatsAppService.unlinkReadingUser(userId);
        runtimeMappingCleared = true;
      } catch (runtimeError) {
        // 运行时映射是派生缓存，数据库已完成解绑；记录失败但不暴露任何绑定详情。
        logger.warn('用户 WhatsApp 运行时映射清理失败:', {
          userId,
          userName: user.name,
          error: runtimeError.message
        });
      }
    }

    publishAutoCheckinStreamEvent({
      type: 'user_whatsapp_unlinked',
      reason: 'manual_unlink',
      userId,
      source: 'users/unlink-whatsapp',
    });

    logger.info('用户 WhatsApp 绑定已解除:', {
      userId,
      userName: user.name,
      removedBindingTypes: bindingTypes,
      updatedContacts: unlinkResult.updatedContacts || 0,
      runtimeMappingCleared
    });

    return res.json({
      success: true,
      message: 'WhatsApp 绑定已解除',
      userId,
      userName: user.name,
      removedBindingTypes: bindingTypes,
      updatedContacts: unlinkResult.updatedContacts || 0,
      runtimeMappingCleared
    });
  } catch (error) {
    logger.error('解绑 WhatsApp 失败:', { error: error.message });
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 切换群组监控（管理员限定）
router.post('/groups/:groupId/monitor', requireAdminAuth, (req, res) => {
  try {
    const { groupId } = req.params;
    const { action } = req.body;

    res.json({
      success: true,
      message: `${action === 'start' ? '开始' : '停止'}监控群组 ${groupId}`
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 发送群组统计（管理员限定）
router.post('/groups/:groupId/statistic', requireAdminAuth, async (req, res) => {
  try {
    const { groupId } = req.params;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    await enhancedWhatsAppService.generateAndSendStatistic(groupId, null);

    res.json({
      success: true,
      message: '统计消息已发送'
    });
  } catch (error) {
    logger.error('发送统计失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// 获取统计数据（助手可读）
router.get('/statistics', requireAssistantAuth, async (req, res) => {
  try {
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    const report = await enhancedWhatsAppService.getStatisticsReport();

    // 处理@用户排行榜
    const mentionRankings = Object.entries(report.mentionStats)
      .map(([key, stats]) => {
        const [, username] = key.split('_');
        return {
          key,
          name: username,
          count: stats.count,
          percentage: (stats.count / Math.max(report.totalMessages, 1)) * 100
        };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    // 生成活动数据（模拟）
    const activityData = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      activityData.push({
        date: date.toISOString(),
        count: Math.floor(Math.random() * 50) + 10,
        percentage: Math.floor(Math.random() * 100)
      });
    }

    res.json({
      ...report,
      mentionRankings,
      activityData,
      mentionMessages: Object.values(report.mentionStats).reduce((sum, stats) => sum + stats.count, 0)
    });
  } catch (error) {
    logger.error('获取统计数据失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// 发送自定义消息（统一走增强服务封装）
router.post('/send', requireAdminAuth, validateBodyCollect({
  to: [v.required, v.jid],
  message: [v.required, v.string]
}), async (req, res) => {
  try {
    const { to, message } = req.body;

    logger.info('API收到发送请求:', { to, messageLength: message.length });

    const result = await sendText(to, message);

    res.json({
      success: true,
      message: '消息发送成功（增强统一通道）',
      result,
      mode: 'enhanced-unified'
    });
  } catch (error) {
    const status = error?.code === 'WHATSAPP_NOT_READY_FOR_SEND' ? 503 : 500;
    logger.error('发送消息失败:', { error: error.message, phase: error?.phase, status });
    res.status(status).json({
      error: error.message,
      phase: error?.phase,
      mode: 'enhanced-unified'
    });
  }
});

// 获取联系人列表（支持离线模式）
router.get('/contacts', requireAdminAuth, async (req, res) => {
  try {
    // 在线模式：获取实时联系人和群组
    if (enhancedWhatsAppService.isConnected()) {
      const contacts = await enhancedWhatsAppService.getContacts();
      const groups = await enhancedWhatsAppService.getAllGroups();
      return res.json({ contacts, groups, source: 'live' });
    }

    // 离线模式：从本地缓存读取
    try {
      const fs = await import('fs/promises');
      const path = await import('path');
      const cacheFile = path.join(process.cwd(), 'data', 'whatsapp-contacts.json');
      const cacheData = await fs.readFile(cacheFile, 'utf-8');
      const cache = JSON.parse(cacheData);

      res.json({
        contacts: cache.contacts || [],
        groups: cache.groups || [],
        source: 'cache',
        lastUpdate: cache.lastUpdate
      });
    } catch (cacheError) {
      logger.error('读取缓存失败:', { error: cacheError.message });
      res.status(503).json({
        error: 'WhatsApp服务未连接且无可用缓存',
        details: cacheError.message
      });
    }
  } catch (error) {
    logger.error('获取联系人失败:', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});
}
