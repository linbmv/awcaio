export function registerAutoCheckinConfigRoutes({
  router,
  db,
  enhancedWhatsAppService,
  requireAuthBearer,
  requireAssistantAuth,
  requireAdminAuth,
  validateBodyCollect,
  v,
  logger,
  registry,
  subscribeCheckinLiveSync,
  writeStreamFrame,
  resolveOperationalDayWindow,
  buildUserLookupMap,
  normalizeJid,
  extractCheckinEvents,
  parseMessage,
  normalizeCheckinTypos,
  resolveCheckinDate,
  looksLikeCheckinReport,
  buildRowQuality,
  hasSameReadingState,
  buildIgnoredSenderSet,
  isIgnoredSender,
  isValidJid,
  ignoredSenderKey,
  publishIgnoredSenderChange,
  publishAutoCheckinStreamEvent,
  normalizeTimestamp,
  buildRootCauseSummary,
  getReadingStateSemantic,
  buildNoKeywordSuggestions,
  buildRuleSuggestion,
  deriveUserStateFromRecordChange,
}) {
// ===== 自动打卡功能 =====

router.get('/auto-checkin/stream', requireAuthBearer, async (req, res) => {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  req.socket?.setTimeout?.(0);

  writeStreamFrame(res, 'checkin-sync', {
    type: 'connected',
    scope: 'devotional_checkin',
    reason: 'stream_connected',
    role: req.admin?.role || null,
    timestamp: Date.now(),
  });

  const unsubscribe = subscribeCheckinLiveSync((event) => {
    writeStreamFrame(res, 'checkin-sync', event);
  });

  const heartbeatTimer = setInterval(() => {
    if (res.writableEnded) return;
    res.write(': keepalive\n\n');
  }, 15000);

  const cleanup = () => {
    clearInterval(heartbeatTimer);
    unsubscribe();
  };

  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on('close', cleanup);
});

// 获取自动打卡配置
router.get('/auto-checkin/config', requireAssistantAuth, async (req, res) => {
  try {
    const config = await db.getAutoCheckinConfig();
    res.json({ success: true, config });
  } catch (error) {
    logger.error('获取自动打卡配置失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 更新自动打卡配置
router.post('/auto-checkin/config', requireAdminAuth, validateBodyCollect({
  enabled: [v.optional(v.boolean)],
  groupId: [v.optional(v.string)],
  monitoredGroups: [v.optional(v.array)],
  checkTime: [v.optional(v.timeHHMM)],
  scheduleTime: [v.optional(v.timeHHMM)],
  keywords: [v.optional(v.array)],
  normalizationRules: [v.optional(v.array)],
  adminReviewKeywords: [v.optional(v.array)],
  adminReviewMinDays: [v.optional(v.number)]
}), async (req, res) => {
  try {
    const existing = await db.getAutoCheckinConfig();
    const input = req.body || {};

    const monitoredGroups = Array.isArray(input.monitoredGroups) && input.monitoredGroups.length
      ? input.monitoredGroups.filter(Boolean)
      : (typeof input.groupId === 'string' && input.groupId.trim())
        ? [input.groupId.trim()]
        : (existing?.monitoredGroups || []);

    const scheduleTime = (typeof input.scheduleTime === 'string' && input.scheduleTime.trim())
      ? input.scheduleTime.trim()
      : (typeof input.checkTime === 'string' && input.checkTime.trim())
        ? input.checkTime.trim()
        : (existing?.scheduleTime || '23:00');

    const normalizedRules = Array.isArray(input.normalizationRules)
      ? input.normalizationRules
        .map(rule => {
          if (!rule || typeof rule !== 'object') return null;
          const from = String(rule.from || '').trim();
          const to = String(rule.to || '').trim();
          const enabled = rule.enabled !== false;
          if (!from || !to) return null;
          return { from, to, enabled };
        })
        .filter(Boolean)
      : (existing?.normalizationRules || []);

    const normalized = {
      ...(existing || {}),
      enabled: typeof input.enabled === 'boolean' ? input.enabled : Boolean(existing?.enabled),
      monitoredGroups,
      scheduleTime,
      keywords: Array.isArray(input.keywords) ? input.keywords.filter(Boolean) : (existing?.keywords || []),
      normalizationRules: normalizedRules,
      adminReviewKeywords: Array.isArray(input.adminReviewKeywords) ? input.adminReviewKeywords.filter(Boolean) : (existing?.adminReviewKeywords || []),
      adminReviewMinDays: Number.isFinite(input.adminReviewMinDays) ? input.adminReviewMinDays : existing?.adminReviewMinDays,
      groupColors: (input.groupColors && typeof input.groupColors === 'object' && !Array.isArray(input.groupColors))
        ? input.groupColors
        : (existing?.groupColors || {})
    };

    await db.saveAutoCheckinConfig(normalized);

    try {
      const service = registry.get('autoCheckinService');
      if (service) {
        if (normalized.enabled) await service.start();
        else service.stop?.();
      }
    } catch (reloadError) {
      logger.warn('自动打卡服务重载失败(可忽略):', { error: reloadError?.message || String(reloadError) });
    }

    res.json({ success: true, message: '配置已保存', config: normalized });
  } catch (error) {
    logger.error('保存自动打卡配置失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 批量补扫/手动刷新已删除：自动打卡只处理实时群消息事件。
// 手动触发拉取消息
router.post('/auto-checkin/fetch-messages', requireAdminAuth, async (req, res) => {
  try {
    const { groupId, mode = 'new', limit } = req.body;

    if (!groupId) {
      return res.status(400).json({ error: '缺少groupId参数' });
    }

    // 检查连接状态
    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ success: false, error: 'WhatsApp服务未连接' });
    }

    // 拉取消息：支持增量模式（默认new），提升实时性与性能
    let messages = [];
    const pageSize = Math.min(parseInt(limit || 200, 10) || 200, 500);
    if (mode === 'new') {
      messages = await enhancedWhatsAppService.fetchNewMessages(groupId, pageSize);
    } else {
      messages = await enhancedWhatsAppService.fetchMessages(groupId, pageSize);
    }

    if (!messages || messages.length === 0) {
      return res.json({ success: true, saved: 0, message: '没有新消息' });
    }

    // 保存到数据库
    const result = await db.saveWhatsAppMessages(messages);

    res.json({
      success: true,
      saved: result.saved,
      total: result.total,
      message: `成功保存 ${result.saved} 条消息`,
      mode: mode
    });
  } catch (error) {
    logger.error('拉取消息失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 手动触发打卡检测（支持按 groupId 执行，不传则扫描全部监控群组）
router.post('/auto-checkin/detect', requireAdminAuth, async (req, res) => {
  try {
    const config = await db.getAutoCheckinConfig();
    const { date, groupId, groupIds } = req.body;
    const targetDate = date || new Date().toISOString().split('T')[0];

    // 确定要检测的群组列表：优先使用请求指定的，否则回退全部监控群组
    let targetGroups
    if (groupId) {
      targetGroups = [groupId]
    } else if (Array.isArray(groupIds) && groupIds.length > 0) {
      targetGroups = groupIds
    } else {
      targetGroups = config.monitoredGroups || []
    }

    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const checkinDetector = await import('../../backend/checkin-detector.js');

    let totalDetected = 0;
    let totalSkipped = 0;

    for (const gid of targetGroups) {
      const messages = await db.getWhatsAppMessages({
        chatId: gid,
        fromDate: `${targetDate}T00:00:00.000Z`,
        toDate: `${targetDate}T23:59:59.999Z`
      });

      for (const message of messages) {
        const messageObj = {
          id: message?.id,
          chatId: message?.chatId || gid,
          from: { id: message?.from?.id, name: message?.from?.name },
          message: message?.message,
          timestamp: message?.timestamp
        };

        const result = await checkinDetector.detectAndSave(messageObj, config, db, userMap, {
          onAutoPromote: async (user) => {
            if (!user?.id || typeof enhancedWhatsAppService?.linkReadingUser !== 'function') {
              return;
            }
            await enhancedWhatsAppService.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null);
          }
        });
        if (result?.success) {
          totalDetected += result.saved || 0;
          totalSkipped += result.skipped || 0;
        }
      }
    }

    if (totalDetected > 0 || totalSkipped > 0) {
      publishAutoCheckinStreamEvent({
        type: 'checkin_detect_completed',
        reason: 'manual_detect',
        groupIds: targetGroups,
        businessDate: targetDate,
        source: 'auto-checkin/detect',
      });
    }

    res.json({
      success: true,
      groups: targetGroups,
      detected: totalDetected,
      skipped: totalSkipped,
      message: `检测到 ${totalDetected} 条打卡记录，跳过 ${totalSkipped} 条重复记录`
    });
  } catch (error) {
    logger.error('打卡检测失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/auto-checkin/ignored-senders', requireAdminAuth, validateBodyCollect({
  senderJid: [v.required, v.string],
  groupId: [v.optional(v.string)],
  displayName: [v.optional(v.string)],
  reason: [v.optional(v.string)],
}), async (req, res) => {
  try {
    const senderJid = normalizeJid(req.body?.senderJid) || String(req.body?.senderJid || '').trim();
    const groupId = String(req.body?.groupId || '').trim() || '*';
    if (!isValidJid(senderJid)) {
      return res.status(400).json({ success: false, error: '无效的 WhatsApp JID 格式' });
    }

    const existing = await db.getAutoCheckinConfig();
    const ignoredSenders = Array.isArray(existing?.ignoredSenders) ? existing.ignoredSenders : [];
    const nextKey = ignoredSenderKey({ groupId, senderJid });
    const exists = ignoredSenders.some(item => ignoredSenderKey(item) === nextKey);
    const nextIgnoredSenders = exists ? ignoredSenders : [
      ...ignoredSenders,
      {
        senderJid,
        groupId,
        displayName: String(req.body?.displayName || '').trim() || null,
        reason: String(req.body?.reason || '').trim() || 'identity_panel_ignore',
        ignoredAt: new Date().toISOString(),
        ignoredBy: req.admin?.role || 'admin',
      },
    ];

    await db.saveAutoCheckinConfig({ ...(existing || {}), ignoredSenders: nextIgnoredSenders });
    publishIgnoredSenderChange({
      reason: 'identity_sender_ignored',
      groupId,
      source: 'auto-checkin/ignored-senders',
    });

    res.json({ success: true, ignoredSenders: nextIgnoredSenders });
  } catch (error) {
    logger.error('忽略发送者失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/auto-checkin/ignored-senders', requireAdminAuth, validateBodyCollect({
  senderJid: [v.required, v.string],
  groupId: [v.optional(v.string)],
}), async (req, res) => {
  try {
    const senderJid = normalizeJid(req.body?.senderJid) || String(req.body?.senderJid || '').trim();
    const groupId = String(req.body?.groupId || '').trim() || '*';
    if (!isValidJid(senderJid)) {
      return res.status(400).json({ success: false, error: '无效的 WhatsApp JID 格式' });
    }

    const existing = await db.getAutoCheckinConfig();
    const ignoredSenders = Array.isArray(existing?.ignoredSenders) ? existing.ignoredSenders : [];
    const removedKey = ignoredSenderKey({ groupId, senderJid });
    const nextIgnoredSenders = ignoredSenders.filter(item => ignoredSenderKey(item) !== removedKey);

    await db.saveAutoCheckinConfig({ ...(existing || {}), ignoredSenders: nextIgnoredSenders });
    publishIgnoredSenderChange({
      reason: 'identity_sender_unignored',
      groupId,
      source: 'auto-checkin/ignored-senders/delete',
    });

    res.json({ success: true, ignoredSenders: nextIgnoredSenders });
  } catch (error) {
    logger.error('取消忽略发送者失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 多群总览聚合接口
router.get('/auto-checkin/overview', requireAssistantAuth, async (req, res) => {
  try {
    const {
      groupIds: groupIdsParam,
      days = 7,
      mode = 'exceptions',
      businessDate: businessDateParam,
      maxItems = '200',
    } = req.query;
    if (!groupIdsParam) {
      return res.status(400).json({ success: false, error: '缺少 groupIds 参数' });
    }

    const groupIds = groupIdsParam.split(',').map(s => s.trim()).filter(Boolean);
    const maxLedgerItems = Math.max(50, Math.min(parseInt(maxItems, 10) || 200, 2000));

    // 业务日范围：默认取当前业务日（按 resetHour），用于全量审核/异常台账。
    const operationalConfig = await db.getConfig?.() || { resetHour: 4, timezone: 'Asia/Shanghai' };
    const referenceTime = businessDateParam
      ? normalizeTimestamp(`${String(businessDateParam).trim()}T12:00:00+08:00`)
      : Date.now();
    const operationalContext = resolveOperationalDayWindow(referenceTime, operationalConfig);
    const businessDate = operationalContext.businessDate;
    const windowStart = operationalContext.windowStart;
    const windowEnd = operationalContext.windowEnd;

    // 为兼容现有 overview 卡片统计，仍保留 fromDate/toDate 的“最近N天”统计口径。
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - Number(days));
    const fromDate = startDate.toISOString().split('T')[0];
    const toDate = endDate.toISOString().split('T')[0];

    const isFullMode = String(mode || '').toLowerCase() === 'all';
    const shouldIncludeNoKeywordInbox = !isFullMode;
    const shouldIncludeEventLedger = true;
    const shouldIncludeOnlyExceptions = !isFullMode;

    const config = await db.getAutoCheckinConfig();
    const ignoredSenderSet = buildIgnoredSenderSet(config?.ignoredSenders);
    const ledger = [];
    const pushLedger = (row) => {
      if (!row || !row.id) return;
      ledger.push(row);
    };
    const trimLedger = () => {
      if (ledger.length <= maxLedgerItems) return;
      ledger.splice(maxLedgerItems);
    };
    const normalizeStr = (value) => String(value || '').trim();
    const buildBaseLedgerRow = ({
      groupId,
      groupName,
      messageId,
      senderId,
      senderName,
      timestamp,
      rawText,
      normalizedText,
      parsed,
      event,
    }) => {
      const ts = normalizeTimestamp(timestamp) ?? Date.now();
      const date = event?.date || parsed?.date || resolveCheckinDate(ts, operationalConfig);
      return {
        id: `ledger-${groupId}-${messageId}-${event?.parsedUserName || ''}-${date}-${event?.line || rawText || ''}`.slice(0, 512),
        groupId,
        groupName,
        messageId,
        senderId,
        senderName,
        timestamp: ts,
        businessDate: businessDate,
        parsedDate: date,
        days: event?.days || parsed?.days || 1,
        rawText: rawText || '',
        normalizedText: normalizedText || '',
        parsedUserName: event?.parsedUserName || parsed?.userName || null,
        mode: event?.mode || (parsed?.isProxy ? 'proxy' : 'self'),
        needsAdminReview: Boolean(event?.needsAdminReview || parsed?.needsAdminReview),
      };
    };

    // 读经用户映射

    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const allCheckins = await db.getCheckinRecords({ fromDate, toDate });
    const checkinIndex = new Map();
    allCheckins.forEach(c => checkinIndex.set(`${c.userId}_${c.date}`, c));
    // 已处理的 senderJid+date 集合（用于排除已关联的 unlinked_sender）
    const processedSenderIndex = new Set();
    allCheckins.forEach(c => {
      if (c.whatsappId && c.date) processedSenderIndex.add(`${normalizeJid(c.whatsappId)}_${c.date}`);
    });

    // 构建群组名称映射表（优先在线，降级缓存）
    const groupNameMap = new Map();
    try {
      let cachedGroups = [];
      if (enhancedWhatsAppService.isConnected()) {
        cachedGroups = await enhancedWhatsAppService.getAllGroups();
      } else {
        const fsModule = await import('fs/promises');
        const pathModule = await import('path');
        const cacheFile = pathModule.join(process.cwd(), 'data', 'whatsapp-contacts.json');
        const raw = await fsModule.readFile(cacheFile, 'utf-8');
        cachedGroups = JSON.parse(raw).groups || [];
      }
      for (const g of cachedGroups) {
        if (g.id && g.name) groupNameMap.set(g.id, g.name);
      }
    } catch { /* 获取群组名称失败时降级为空映射 */ }

    const groups = [];
    const pendingQueue = [];
    const noKeywordInbox = shouldIncludeNoKeywordInbox
      ? await db.listNoKeywordInbox({
        fromDate,
        toDate,
        status: 'pending',
        limit: 1000
      })
      : [];
    const noKeywordByGroup = new Map();
    for (const item of noKeywordInbox) {
      const key = item.groupId || '';
      const list = noKeywordByGroup.get(key) || [];
      list.push(item);
      noKeywordByGroup.set(key, list);
    }

    for (const list of noKeywordByGroup.values()) {
      list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }

    const maxNoKeywordPerGroup = 60;
    const userRecordsCache = new Map();
    const userStateEventsCache = new Map();

    const getUserRecords = async (userId) => {
      const key = String(userId || '');
      if (!key) return [];
      if (!userRecordsCache.has(key)) {
        userRecordsCache.set(key, await db.getCheckinRecords({ userId: key }));
      }
      return userRecordsCache.get(key) || [];
    };

    const getUserStateEvents = async (userId) => {
      const key = String(userId || '');
      if (!key || typeof db.listReadingStateEvents !== 'function') return [];
      if (!userStateEventsCache.has(key)) {
        userStateEventsCache.set(key, await db.listReadingStateEvents({ userId: key, final: true }));
      }
      return userStateEventsCache.get(key) || [];
    };

    for (const gid of groupIds) {
      const gName = groupNameMap.get(gid) || '';
      const noKeywordList = (noKeywordByGroup.get(gid) || []).slice(0, maxNoKeywordPerGroup);
      let noKeywordCount = 0;
      for (const item of noKeywordList) {
        if (isIgnoredSender({ ignoredSenderSet, groupId: gid, senderJid: item?.senderId })) {
          continue;
        }
        const quality = buildRowQuality({ type: 'no_keyword' });
        const ledgerRow = {
          ...item,
          id: item.id,
          type: 'no_keyword',
          issueType: 'no_keyword',
          status: 'pending',
          groupName: item.groupName || gName,
          summary: item.summary || `未命中关键词：${item.rawText}`,
          suggestedAction: 'add_normalization',
          reviewState: 'exception',
          quality,
          ruleSuggestion: buildRuleSuggestion(item),
        };
        noKeywordCount++;
        pendingQueue.push(ledgerRow);
        pushLedger(ledgerRow);
      }

      const messages = await db.getWhatsAppMessages({ chatId: gid, fromTimestamp: windowStart, toTimestamp: windowEnd });
      const records = await db.getCheckinRecords({ chatId: gid, fromDate, toDate });
      const userById = new Map(users.map(user => [String(user.id), user]));
      const autoRecords = records.filter(r =>
        r.source?.startsWith('whatsapp-auto') || r.autoDetected === true || r.source === 'matched'
      );
      const recordsByMessageId = new Map();
      for (const record of records) {
        const key = normalizeStr(record?.messageId);
        if (!key) continue;
        const list = recordsByMessageId.get(key) || [];
        list.push(record);
        recordsByMessageId.set(key, list);
      }

      let pendingCount = noKeywordCount;
      for (const msg of messages) {
        const senderId = normalizeJid(msg.from?.id) || msg.from?.id || null;
        const senderName = msg.from?.name || '';
        const messageText = normalizeStr(msg.message);
        if (!messageText) {
          continue;
        }

        const messageObj = {
          id: msg.id,
          chatId: msg.chatId || gid,
          from: { id: msg.from?.id, name: msg.from?.name },
          message: msg.message,
          timestamp: msg.timestamp
        };

        const lines = messageText.split('\n').map(line => normalizeStr(line)).filter(Boolean).slice(0, 20);
        const candidateLines = lines.filter(line => looksLikeCheckinReport(normalizeCheckinTypos(line, config)));
        const parsedLineMap = new Map();
        for (const line of candidateLines) {
          parsedLineMap.set(line, {
            parsed: parseMessage(line, config),
            normalizedText: normalizeCheckinTypos(line, config),
          });
        }

        const events = await extractCheckinEvents(messageObj, config, db, userMap);
        const messageRecordList = recordsByMessageId.get(normalizeStr(msg.id)) || [];

        if (shouldIncludeEventLedger && candidateLines.length > 0 && events.length === 0) {
          for (const line of candidateLines) {
            const normalizedText = normalizeCheckinTypos(line, config);
            const parsed = parsedLineMap.get(line)?.parsed || null;
            const parsedDate = parsed?.date || resolveCheckinDate(msg.timestamp, operationalConfig);
            const quality = buildRowQuality({
              type: 'candidate_pending',
              parsed,
              targetNames: parsed?.userName ? String(parsed.userName).split(/[\u3001\uFF0C\u53CA\u4E0E\u8DDF\u548C]/u).filter(Boolean) : [],
            });
            const row = {
              id: `candidate-${gid}-${msg.id}-${line}`.slice(0, 512),
              type: 'no_keyword',
              issueType: 'candidate_pending',
              status: 'pending',
              reviewState: 'exception',
              groupId: gid,
              groupName: gName,
              date: parsedDate,
              businessDate,
              parsedDate,
              senderId,
              senderName,
              messageId: msg.id,
              rawText: line,
              normalizedText,
              days: parsed?.days || 1,
              parsedUserName: parsed?.userName || null,
              needsAdminReview: Boolean(parsed?.needsAdminReview),
              summary: `疑似打卡未自动识别：${line}`,
              suggestedAction: 'add_normalization',
              timestamp: normalizeTimestamp(msg.timestamp) ?? Date.now(),
              quality,
              ruleSuggestion: buildRuleSuggestion({ rawText: line, normalizedText }),
            };
            pendingCount++;
            pendingQueue.push(row);
            pushLedger(row);
          }
        }

        for (const event of events) {
          const line = normalizeStr(event.line);
          const normalizedText = normalizeCheckinTypos(line, config);
          const baseRow = buildBaseLedgerRow({
            groupId: gid,
            groupName: gName,
            messageId: msg.id,
            senderId,
            senderName,
            timestamp: msg.timestamp,
            rawText: line,
            normalizedText,
            parsed: null,
            event,
          });
          const matchingRecords = messageRecordList.filter(record => {
            if (normalizeStr(record.content) !== line) return false;
            if (normalizeStr(record.date) !== normalizeStr(event.date)) return false;
            if (event.user?.id && String(record.userId || '') !== String(event.user.id)) return false;
            if (!event.user?.id && normalizeJid(record.whatsappId) !== normalizeJid(event.senderJid)) return false;
            return true;
          });
          const unlockedRecord = matchingRecords.find(record => !record.locked) || null;
          const lockedRecord = matchingRecords.find(record => record.locked) || null;
          const effectiveRecord = unlockedRecord || lockedRecord || null;

          if (!event.user) {
            if (isIgnoredSender({ ignoredSenderSet, groupId: gid, senderJid: event.senderJid })) {
              continue;
            }
            const senderKey = `${normalizeJid(event.senderJid)}_${event.date}`;
            const hasResolvedRecord = processedSenderIndex.has(senderKey)
              && matchingRecords.some(record => record.userId && !record.locked);
            if (hasResolvedRecord) continue;

            const row = {
              ...baseRow,
              id: `unlinked-${gid}-${event.senderJid}-${event.date}-${line}`.slice(0, 512),
              type: 'unlinked_sender',
              issueType: 'unlinked_sender',
              status: 'pending',
              reviewState: 'exception',
              summary: `发送者 ${event.senderName || event.senderJid} 未关联用户`,
              suggestedAction: 'link_sender',
              quality: buildRowQuality({ type: 'unlinked_sender', event }),
            };
            pendingCount++;
            pendingQueue.push(row);
            pushLedger(row);
            continue;
          }

          const hasLockedRecord = Boolean(lockedRecord);
          const hasCheckin = checkinIndex.has(`${event.user.id}_${event.date}`);

          if (event.needsAdminReview && hasLockedRecord) {
            continue;
          }

          if (!hasCheckin) {
            continue;
          }

          let userStateLooksInconsistent = false;
          let expectedUserState = null;
          if (effectiveRecord && !effectiveRecord.locked) {
            const currentUser = userById.get(String(event.user.id));
            if (currentUser) {
              const relatedRecords = await getUserRecords(event.user.id);
              const stateEvents = await getUserStateEvents(event.user.id);
              const derivedState = deriveUserStateFromRecordChange({
                currentUser,
                userId: event.user.id,
                beforeRecords: relatedRecords,
                afterRecords: relatedRecords,
                affectedRecords: [effectiveRecord],
                stateEvents,
                config: operationalConfig,
                referenceTime,
              });
              expectedUserState = derivedState?.updates || null;
              userStateLooksInconsistent = expectedUserState
                ? !hasSameReadingState(currentUser, expectedUserState)
                : false;
              baseRow.currentUserState = currentUser
                ? {
                  isRead: Boolean(currentUser.isRead),
                  unreadDays: Number(currentUser.unreadDays || 0),
                  frozen: Boolean(currentUser.frozen),
                }
                : null;
              baseRow.latestFinalDecision = stateEvents.at(-1) || null;
            }
          }

          if (userStateLooksInconsistent) {
            continue;
          }

          const successRow = {
            ...baseRow,
            id: `success-${gid}-${event.user.id}-${event.date}-${line}`.slice(0, 512),
            type: 'auto_success',
            issueType: 'auto_success',
            status: 'auto_passable',
            reviewState: 'success',
            userId: event.user.id,
            userName: event.user.name,
            recordId: effectiveRecord?.id || null,
            locked: Boolean(effectiveRecord?.locked),
            summary: `${event.user.name} 自动统计成功（${event.days || 1}天）`,
            suggestedAction: 'pass',
            quality: buildRowQuality({ type: 'auto_success', event, userId: event.user.id, locked: Boolean(effectiveRecord?.locked) }),
            statusSemantic: getReadingStateSemantic('apply_record_state', effectiveRecord?.source || 'auto_checkin'),
          };
          if (!shouldIncludeOnlyExceptions) {
            pushLedger(successRow);
          }
        }
      }

      groups.push({
        groupId: gid,
        latestMessageAt: messages.at(-1)?.timestamp || null,
        messageCount: messages.length,
        recordCount: records.length,
        autoRecordCount: autoRecords.length,
        pendingCount,
        noKeywordCount,
        lastRefreshAt: Date.now()
      });
    }

    pendingQueue.sort((a, b) => {
      const left = Number(a?.timestamp || 0);
      const right = Number(b?.timestamp || 0);
      if (left !== right) return right - left;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });
    ledger.sort((a, b) => {
      const left = Number(a?.timestamp || 0);
      const right = Number(b?.timestamp || 0);
      if (left !== right) return right - left;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });
    trimLedger();

    res.json({
      success: true,
      groups,
      pendingQueue,
      ledger,
      ledgerMode: isFullMode ? 'all' : 'exceptions',
      businessDate,
      noKeywordInbox,
      rootCauseSummary: buildRootCauseSummary(isFullMode ? ledger.filter(item => item?.reviewState === 'exception') : pendingQueue),
      noKeywordSuggestions: buildNoKeywordSuggestions(noKeywordInbox),
      serverTime: Date.now()
    });
  } catch (error) {
    logger.error('overview 聚合失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});
}
