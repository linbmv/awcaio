export function registerStatisticsSessionRoutes({
  router,
  db,
  localDbModule,
  enhancedWhatsAppService,
  requireAssistantAuth,
  logger,
}) {
// 统计会话起点
router.post('/statistics-session/start', requireAssistantAuth, async (req, res) => {
  try {
    const { groupId } = req.body || {};
    if (!groupId) {
      return res.status(400).json({ success: false, error: '缺少 groupId 参数' });
    }

    // 复用模块级 db / localDbModule（自托管环境统一使用本地数据库）

    try {
      const prev = (await db.getBatchProcessState?.()) || {};
      if (prev.lastReportTimestamp) {
        if (db.cleanupMessagesBeforeTimestamp) {
          await db.cleanupMessagesBeforeTimestamp(groupId, prev.lastReportTimestamp);
        }
      }
    } catch (e) {
      logger.warn('清理上一轮统计消息失败(可忽略):', e?.message || e);
    }

    const startedAt = Date.now();
    await db.updateBatchProcessState?.({
      lastReportMessageId: null,
      lastReportTimestamp: startedAt,
      groupId
    });

    let saved = 0;
    let upserted = 0;
    if (enhancedWhatsAppService.isConnected()) {
      const messages = await enhancedWhatsAppService.fetchNewMessages(groupId, 200);
      if (Array.isArray(messages) && messages.length) {
        await db.saveWhatsAppMessages(messages);
        saved = messages.length;

        if (localDbModule?.upsertUserJid) {
          for (const msg of messages) {
            const jid = msg?.from?.id;
            if (jid) {
              await localDbModule.upsertUserJid(jid, {
                displayName: msg?.from?.name || msg?.from?.pushName || null,
                lastSeenAt: msg?.timestamp || Date.now(),
                lastMessageId: msg?.id || null
              });
              upserted++;
            }
          }
        }
      }
    }

    res.json({
      success: true,
      groupId,
      startedAt,
      saved,
      upserted
    });
  } catch (error) {
    logger.error('统计会话启动失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});
}
