import { AUDIT_RETENTION_DAYS } from '../../backend/retention-policy.js';

export function registerDiagnosticsRoutes({
  router,
  db,
  enhancedWhatsAppService,
  requireAssistantAuth,
  requireAdminAuth,
  validateBodyCollect,
  v,
  logger,
  listAutoCheckinAuditLogs,
  buildAutoCheckinDiagnostics,
  buildUserLookupMap,
  publishAutoCheckinStreamEvent,
}) {
// 获取打卡记录
router.get('/auto-checkin/diagnostics/logs', requireAssistantAuth, async (req, res) => {
  try {
    const { date, groupId, messageId, userId, userName, limit } = req.query || {};
    const items = await listAutoCheckinAuditLogs({
      date,
      groupId,
      messageId,
      userId,
      userName,
      limit: Math.min(parseInt(limit, 10) || 300, 1000),
    });
    res.json({ success: true, items, total: items.length, retentionDays: AUDIT_RETENTION_DAYS });
  } catch (error) {
    logger.error('获取自动统计诊断日志失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/auto-checkin/diagnostics/export', requireAssistantAuth, async (req, res) => {
  try {
    const date = String(req.query?.date || new Date().toISOString().slice(0, 10));
    const query = String(req.query?.user || req.query?.query || '').trim();
    const groupId = String(req.query?.groupId || '').trim();
    const diagnostics = await buildAutoCheckinDiagnostics({ db, date, query, groupId });
    res.json({ success: true, diagnostics });
  } catch (error) {
    logger.error('导出自动统计诊断包失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/auto-checkin/no-keyword-inbox', requireAssistantAuth, async (req, res) => {
  try {
    const { groupId, date, fromDate, toDate, status = 'pending', limit = '200' } = req.query || {};
    const items = await db.listNoKeywordInbox({
      groupId,
      date,
      fromDate,
      toDate,
      status,
      limit: Math.min(parseInt(limit, 10) || 200, 1000),
    });
    res.json({ success: true, items, total: items.length });
  } catch (error) {
    logger.error('获取未命中语料失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/keyword', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
  keyword: [v.required, v.string],
}), async (req, res) => {
  try {
    const { ids, keyword } = req.body || {};
    const trimmedKeyword = String(keyword || '').trim();
    if (!trimmedKeyword) {
      return res.status(400).json({ success: false, error: 'keyword 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const keywords = Array.isArray(existing?.keywords) ? existing.keywords : [];
    const nextKeywords = [...new Set([...keywords, trimmedKeyword])];

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      keywords: nextKeywords,
    });

    const markResult = await db.markNoKeywordInboxProcessed(ids);
    if (!markResult?.success) {
      return res.status(400).json({ success: false, error: markResult?.error || '更新语料状态失败' });
    }

    publishAutoCheckinStreamEvent({
      type: 'pending_queue_updated',
      reason: 'keyword_added_from_pending',
      source: 'auto-checkin/no-keyword-inbox/keyword',
    });

    res.json({
      success: true,
      message: `已加入关键词：${trimmedKeyword}`,
      addedKeyword: trimmedKeyword,
      processed: markResult.updated || 0,
      keywords: nextKeywords,
    });
  } catch (error) {
    logger.error('加入关键词失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/normalization', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
  from: [v.required, v.string],
  to: [v.required, v.string],
}), async (req, res) => {
  try {
    const { ids, from, to } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();
    if (!fromText || !toText) {
      return res.status(400).json({ success: false, error: 'from/to 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const exists = rules.some(rule => String(rule?.from || '') === fromText && String(rule?.to || '') === toText);
    const nextRules = exists ? rules : [...rules, { from: fromText, to: toText, enabled: true }];

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    const markResult = await db.markNoKeywordInboxProcessed(ids);
    if (!markResult?.success) {
      return res.status(400).json({ success: false, error: markResult?.error || '更新语料状态失败' });
    }

    publishAutoCheckinStreamEvent({
      type: 'pending_queue_updated',
      reason: 'normalization_added_from_pending',
      source: 'auto-checkin/no-keyword-inbox/normalization',
    });

    res.json({
      success: true,
      message: `已加入归一规则：${fromText} -> ${toText}`,
      processed: markResult.updated || 0,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('加入归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/force-checkin', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
}), async (req, res) => {
  try {
    const normalizedIds = Array.isArray(req.body?.ids)
      ? req.body.ids.map(id => String(id || '').trim()).filter(Boolean)
      : [];
    if (!normalizedIds.length) {
      return res.status(400).json({ success: false, error: 'ids 不能为空' });
    }

    const queueItems = await db.listNoKeywordInbox({ status: 'pending', limit: 1000 });
    const queueMap = new Map(queueItems.map(item => [String(item.id), item]));
    const selectedItems = normalizedIds.map(id => queueMap.get(id)).filter(Boolean);

    if (!selectedItems.length) {
      return res.status(404).json({ success: false, error: '未找到待处理项' });
    }

    const config = await db.getAutoCheckinConfig();
    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const results = [];
    const succeededIds = [];
    let detected = 0;
    let skipped = 0;

    for (const item of selectedItems) {
      const messageObj = {
        id: item.messageId || item.id,
        chatId: item.groupId,
        from: {
          id: item.senderId,
          name: item.senderName || item.senderId || '未知发送者',
        },
        message: item.rawText || item.normalizedText || '',
        timestamp: item.timestamp || Date.now(),
      };

      const checkinDetectorModule = await import('../../backend/checkin-detector.js');
      const result = await checkinDetectorModule.detectAndSave(messageObj, config, db, userMap, {
        skipKeywordCheck: true,
        onAutoPromote: async (user) => {
          if (!user?.id || typeof enhancedWhatsAppService?.linkReadingUser !== 'function') {
            return;
          }
          await enhancedWhatsAppService.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null);
        }
      });

      results.push({
        id: item.id,
        success: Boolean(result?.success),
        reason: result?.reason || null,
        saved: result?.saved || 0,
        skipped: result?.skipped || 0,
        userName: result?.userName || null,
      });

      if (result?.success) {
        detected += result.saved || 0;
        skipped += result.skipped || 0;
        succeededIds.push(item.id);
      }
    }

    if (succeededIds.length > 0) {
      const markResult = await db.markNoKeywordInboxProcessed(succeededIds);
      if (!markResult?.success) {
        return res.status(400).json({ success: false, error: markResult?.error || '更新语料状态失败' });
      }

      publishAutoCheckinStreamEvent({
        type: 'pending_items_confirmed',
        reason: 'force_checkin',
        groupIds: selectedItems.map(item => item?.groupId).filter(Boolean),
        source: 'auto-checkin/no-keyword-inbox/force-checkin',
      });
    }

    res.json({
      success: true,
      processed: succeededIds.length,
      detected,
      skipped,
      results,
      message: `已确认 ${succeededIds.length} 条待处理消息，识别 ${detected} 条打卡记录`,
    });
  } catch (error) {
    logger.error('强制确认打卡失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// ===== 归一规则管理（与关键词配置对齐） =====

router.get('/auto-checkin/normalization-rules', requireAssistantAuth, async (_req, res) => {
  try {
    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    res.json({ success: true, normalizationRules: rules });
  } catch (error) {
    logger.error('获取归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules', requireAdminAuth, validateBodyCollect({
  normalizationRules: [v.required, v.array],
}), async (req, res) => {
  try {
    const { normalizationRules } = req.body || {};
    const existing = await db.getAutoCheckinConfig();

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules,
    });

    const saved = await db.getAutoCheckinConfig();
    res.json({
      success: true,
      message: '归一规则已保存',
      normalizationRules: Array.isArray(saved?.normalizationRules) ? saved.normalizationRules : [],
    });
  } catch (error) {
    logger.error('保存归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules/add', requireAdminAuth, validateBodyCollect({
  from: [v.required, v.string],
  to: [v.required, v.string],
  enabled: [v.optional(v.boolean)],
}), async (req, res) => {
  try {
    const { from, to, enabled } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();
    if (!fromText || !toText) {
      return res.status(400).json({ success: false, error: 'from/to 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const nextEnabled = typeof enabled === 'boolean' ? enabled : true;
    const exists = rules.some(rule => String(rule?.from || '') === fromText && String(rule?.to || '') === toText);
    const nextRules = exists
      ? rules.map(rule => (String(rule?.from || '') === fromText && String(rule?.to || '') === toText)
        ? { ...rule, enabled: nextEnabled }
        : rule)
      : [...rules, { from: fromText, to: toText, enabled: nextEnabled }];

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    res.json({
      success: true,
      message: `已加入归一规则：${fromText} -> ${toText}`,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('加入归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules/remove', requireAdminAuth, validateBodyCollect({
  from: [v.required, v.string],
  to: [v.required, v.string],
}), async (req, res) => {
  try {
    const { from, to } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();
    if (!fromText || !toText) {
      return res.status(400).json({ success: false, error: 'from/to 不能为空' });
    }

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const nextRules = rules.filter(rule => !(String(rule?.from || '') === fromText && String(rule?.to || '') === toText));

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    res.json({
      success: true,
      message: `已移除归一规则：${fromText} -> ${toText}`,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('移除归一规则失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/normalization-rules/toggle', requireAdminAuth, validateBodyCollect({
  from: [v.required, v.string],
  to: [v.required, v.string],
  enabled: [v.required, v.boolean],
}), async (req, res) => {
  try {
    const { from, to, enabled } = req.body || {};
    const fromText = String(from || '').trim();
    const toText = String(to || '').trim();

    const existing = await db.getAutoCheckinConfig();
    const rules = Array.isArray(existing?.normalizationRules) ? existing.normalizationRules : [];
    const nextRules = rules.map(rule => {
      if (String(rule?.from || '') !== fromText) return rule;
      if (String(rule?.to || '') !== toText) return rule;
      return { ...rule, enabled };
    });

    await db.saveAutoCheckinConfig({
      ...(existing || {}),
      normalizationRules: nextRules,
    });

    res.json({
      success: true,
      message: `已${enabled ? '启用' : '禁用'}归一规则：${fromText} -> ${toText}`,
      normalizationRules: nextRules,
    });
  } catch (error) {
    logger.error('切换归一规则启用状态失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/no-keyword-inbox/dismiss', requireAdminAuth, validateBodyCollect({
  ids: [v.required, v.array],
}), async (req, res) => {
  try {
    const { ids } = req.body || {};
    const result = await db.dismissNoKeywordInbox(ids);
    if (!result?.success) {
      return res.status(400).json({ success: false, error: result?.error || '忽略失败' });
    }
    publishAutoCheckinStreamEvent({
      type: 'pending_queue_updated',
      reason: 'pending_items_dismissed',
      source: 'auto-checkin/no-keyword-inbox/dismiss',
    });
    res.json({ success: true, dismissed: result.updated || 0 });
  } catch (error) {
    logger.error('忽略未命中语料失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取打卡记录
router.get('/auto-checkin/records', requireAssistantAuth, async (req, res) => {
  try {
    const { userId, date, fromDate, toDate, whatsappId, chatId, sourceType } = req.query;

    const filters = {};
    if (userId) filters.userId = userId;
    if (date) filters.date = date;
    if (fromDate) filters.fromDate = fromDate;
    if (toDate) filters.toDate = toDate;
    if (whatsappId) filters.whatsappId = whatsappId;
    if (chatId) filters.chatId = chatId;
    if (sourceType) filters.sourceType = sourceType;

    logger.debug('[调试] 获取打卡记录 - 查询参数:', req.query);
    logger.debug('[调试] 获取打卡记录 - 过滤条件:', filters);

    const records = await db.getCheckinRecords(filters);

    logger.debug('[调试] 获取打卡记录 - 结果数量:', records.length);
    if (records.length > 0) {
      logger.debug('[调试] 获取打卡记录 - 第一条记录示例:', JSON.stringify(records[0]));
    }

    res.json({ success: true, records, total: records.length });
  } catch (error) {
    logger.error('获取打卡记录失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取保存的消息
router.get('/auto-checkin/messages', requireAssistantAuth, async (req, res) => {
  try {
    const { chatId, fromDate, toDate, limit } = req.query;

    const filters = {};
    if (chatId) filters.chatId = chatId;
    if (fromDate) filters.fromDate = fromDate;
    if (toDate) filters.toDate = toDate;
    if (limit) filters.limit = parseInt(limit);

    logger.debug('[调试] 获取消息 - 查询参数:', req.query);
    logger.debug('[调试] 获取消息 - 过滤条件:', filters);

    const messages = await db.getWhatsAppMessages(filters);

    logger.debug('[调试] 获取消息 - 结果数量:', messages.length);
    if (messages.length > 0) {
      logger.debug('[调试] 获取消息 - 第一条消息示例:', JSON.stringify(messages[0]));
    }

    res.json({ success: true, messages, total: messages.length });
  } catch (error) {
    logger.error('获取消息失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});
}
