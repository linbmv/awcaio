export function registerMessageHistoryRoutes({
  router,
  enhancedWhatsAppService,
  db,
  requireAssistantAuth,
  logger,
}) {
// 获取聊天记录
router.get('/messages/:jid', requireAssistantAuth, async (req, res) => {
  try {
    const { jid } = req.params;
    const { limit = 50, since } = req.query;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    console.log(`📨 API请求获取聊天记录: ${jid}, 限制: ${limit}, 起始ID: ${since || '最新'}`);

    const messages = await enhancedWhatsAppService.fetchMessages(jid, parseInt(limit), since || null);

    res.json({
      success: true,
      jid: jid,
      messageCount: messages.length,
      messages: messages
    });
  } catch (error) {
    logger.error('获取聊天记录失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 增量获取新消息
router.get('/messages/new/:jid', requireAssistantAuth, async (req, res) => {
  try {
    const { jid } = req.params;
    const { limit = 50 } = req.query;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    console.log(`📨 API请求增量获取新消息: ${jid}, 限制: ${limit}`);

    const messages = await enhancedWhatsAppService.fetchNewMessages(jid, parseInt(limit));

    res.json({
      success: true,
      jid: jid,
      messageCount: messages.length,
      messages: messages,
      mode: 'incremental'
    });
  } catch (error) {
    logger.error('增量获取新消息失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 获取所有群组的新消息
router.get('/groups/messages/new', requireAssistantAuth, async (req, res) => {
  try {
    const { limit = 50 } = req.query;

    if (!enhancedWhatsAppService.isConnected()) {
      return res.status(503).json({ error: 'WhatsApp服务未连接' });
    }

    console.log(`📨 API请求获取所有群组的新消息, 限制: ${limit}`);

    const results = await enhancedWhatsAppService.fetchAllGroupsNewMessages(parseInt(limit));

    const totalMessages = Object.values(results).reduce((sum, group) => sum + group.messageCount, 0);

    res.json({
      success: true,
      groupCount: Object.keys(results).length,
      totalMessages: totalMessages,
      groups: results,
      mode: 'incremental-all'
    });
  } catch (error) {
    logger.error('获取所有群组新消息失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 获取最后已读消息ID
router.get('/messages/last-read/:jid', requireAssistantAuth, async (req, res) => {
  try {
    const { jid } = req.params;

    const lastReadId = await enhancedWhatsAppService.getLastReadMessageId(jid);

    res.json({
      success: true,
      jid: jid,
      lastReadMessageId: lastReadId
    });
  } catch (error) {
    logger.error('获取最后已读消息ID失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// 获取消息历史记录
router.get('/message-history', requireAssistantAuth, async (req, res) => {
  try {
    const rawLimit = String(req.query.limit ?? '100').trim();
    if (!/^\d+$/.test(rawLimit)) {
      return res.status(400).json({ success: false, error: 'limit 必须是 1 至 500 的整数' });
    }
    const limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      return res.status(400).json({ success: false, error: 'limit 必须是 1 至 500 的整数' });
    }
    const groupId = typeof req.query.groupId === 'string' ? req.query.groupId.trim() : '';
    const history = await db.getWhatsAppMessageHistory({
      limit,
      chatId: groupId || undefined,
    });

    res.json({
      success: true,
      total: history.total,
      messages: history.messages
    });
  } catch (error) {
    logger.error('获取消息历史失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});
}
