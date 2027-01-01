export function registerAutoCheckinReviewRoutes({
  router,
  db,
  requireAdminAuth,
  logger,
  buildUserLookupMap,
  normalizeJid,
  ingestWhatsAppCheckinEvent,
  recomputeUserStateFromRecordChange,
  publishAutoCheckinStreamEvent,
}) {
// 切换打卡记录锁定状态
router.post('/auto-checkin/toggle-lock', requireAdminAuth, async (req, res) => {
  try {
    const { groupId, recordId, whatsappId, date, locked } = req.body;

    if ((!recordId && !whatsappId) || typeof locked !== 'boolean' || (!recordId && !date)) {
      return res.status(400).json({
        success: false,
        error: '缺少必需参数：recordId，或 whatsappId+date，以及 locked'
      });
    }

    const configData = await db.getConfig();

    let targetRecord = null;
    if (recordId) {
      targetRecord = await db.getCheckinRecordById?.(recordId);
      if (!targetRecord) {
        return res.status(404).json({ success: false, error: 'not_found' });
      }
    } else {
      const matches = await db.getCheckinRecords({ whatsappId, date, chatId: groupId || undefined });
      if (Array.isArray(matches) && matches.length > 1) {
        return res.status(409).json({
          success: false,
          error: 'ambiguous_lock_target',
          message: 'whatsappId+date 命中多条记录，请改用 recordId',
          total: matches.length
        });
      }
      if (!matches || matches.length === 0) {
        return res.status(404).json({ success: false, error: 'not_found' });
      }
      targetRecord = matches[0];
    }

    const result = await db.updateCheckinRecordLockById(targetRecord.id, locked);
    if (!result.success) {
      const status = result.error === 'no_records' || result.error === 'not_found' ? 404 : 500;
      return res.status(status).json({ success: false, error: result.error || '更新失败' });
    }

    const affectedUserId = result.record?.userId || result.previousRecord?.userId || targetRecord.userId;
    let recompute = null;

    if (affectedUserId) {
      const relatedRecords = await db.getCheckinRecords({ userId: affectedUserId });
      const beforeRecords = Array.isArray(relatedRecords)
        ? relatedRecords.map(record => record?.id === targetRecord.id
          ? { ...record, locked: Boolean(result.previousLocked) }
          : record)
        : [];
      const afterRecords = Array.isArray(relatedRecords)
        ? relatedRecords.map(record => record?.id === targetRecord.id
          ? { ...record, locked: Boolean(locked) }
          : record)
        : [];

      recompute = await recomputeUserStateFromRecordChange({
        db,
        userId: affectedUserId,
        beforeRecords,
        afterRecords,
        affectedRecords: [result.record || targetRecord],
        config: configData,
        referenceTime: Date.now(),
      });
    }

    publishAutoCheckinStreamEvent({
      type: 'record_lock_changed',
      reason: locked ? 'record_locked' : 'record_unlocked',
      groupId: groupId || targetRecord.chatId || null,
      groupIds: [groupId || targetRecord.chatId].filter(Boolean),
      businessDate: targetRecord.date || null,
      userId: affectedUserId || null,
      source: 'auto-checkin/toggle-lock',
    });

    res.json({
      success: true,
      recordId: targetRecord.id,
      message: `打卡记录锁定状态已${locked ? '设置' : '取消'}`,
      updated: result.updated,
      userId: affectedUserId || null,
      recompute,
    });
  } catch (error) {
    logger.error('切换打卡记录锁定状态失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// 更新打卡记录（将自动统计结果写入最终统计报告）
router.post('/auto-checkin/update-records', requireAdminAuth, async (req, res) => {
  try {
    const { groupId, fromDate, toDate, records } = req.body;

    if (!groupId || !fromDate || !toDate || !Array.isArray(records)) {
      return res.status(400).json({
        success: false,
        error: '缺少必需参数：groupId, fromDate, toDate, records'
      });
    }

    const users = await db.getUsers();
    const userMap = buildUserLookupMap(users);
    const configData = await db.getConfig();

    let savedCount = 0;
    let skippedCount = 0;
    const results = [];

    for (const record of records) {
      const normalizedWhatsappId = normalizeJid(record.whatsappId) || record.whatsappId || null;
      const existingRecords = await db.getCheckinRecords({
        whatsappId: normalizedWhatsappId,
        date: record.date,
        chatId: groupId,
      });

      if (existingRecords.length > 0 && existingRecords.some(existingRecord => existingRecord?.locked)) {
        skippedCount++;
        results.push({
          date: record.date,
          whatsappId: normalizedWhatsappId,
          saved: false,
          reason: 'locked_existing_record',
        });
        continue;
      }

      const mappedUsers = record.userId
        ? [users.find(user => String(user.id) === String(record.userId))].filter(Boolean)
        : (() => {
            const mapped = userMap.get(normalizedWhatsappId);
            if (!mapped) return [];
            return Array.isArray(mapped) ? mapped : [mapped];
          })();

      // 如果没有映射用户，创建一个 unmapped 事件
      if (mappedUsers.length === 0) {
        const ingestResult = await ingestWhatsAppCheckinEvent({
          db,
          config: configData,
          event: {
            user: null,
            mode: 'unmapped',
            line: record.content || 'manual_import',
            date: record.date,
            days: Number.isFinite(Number(record.days)) ? Number(record.days) : 1,
            parsedUserName: record.userName || null,
            needsAdminReview: true,
            reviewReason: 'manual_review',
            reviewReasons: ['manual_review'],
            senderJid: normalizedWhatsappId,
            senderName: record.userName || null,
            messageId: record.messageId || record.id || null,
            chatId: groupId,
            timestamp: record.timestamp || Date.now(),
            source: record.autoDetected === false ? 'manual-import' : 'whatsapp-auto-import',
          },
        });

        if (ingestResult?.success) {
          savedCount++;
          results.push({ date: record.date, whatsappId: normalizedWhatsappId, saved: true });
        } else {
          skippedCount++;
          results.push({
            date: record.date,
            whatsappId: normalizedWhatsappId,
            saved: false,
            reason: ingestResult?.reason || 'unknown',
          });
        }
        continue;
      }

      // 为每个映射的用户创建打卡事件
      for (const mappedUser of mappedUsers) {
        const ingestResult = await ingestWhatsAppCheckinEvent({
          db,
          config: configData,
          event: {
            user: mappedUser,
            mode: 'self',
            line: record.content || 'manual_import',
            date: record.date,
            days: Number.isFinite(Number(record.days)) ? Number(record.days) : 1,
            parsedUserName: record.userName || mappedUser?.name || null,
            needsAdminReview: false,
            senderJid: normalizedWhatsappId,
            senderName: record.userName || mappedUser?.name || null,
            messageId: record.messageId || record.id || null,
            chatId: groupId,
            timestamp: record.timestamp || Date.now(),
            source: record.autoDetected === false ? 'manual-import' : 'whatsapp-auto-import',
          },
        });

        if (ingestResult?.success) {
          savedCount++;
          results.push({
            date: record.date,
            whatsappId: normalizedWhatsappId,
            userId: mappedUser.id,
            saved: true
          });
        } else {
          skippedCount++;
          results.push({
            date: record.date,
            whatsappId: normalizedWhatsappId,
            userId: mappedUser.id,
            saved: false,
            reason: ingestResult?.reason || 'unknown',
          });
        }
      }
    }

    if (savedCount > 0 || skippedCount > 0) {
      publishAutoCheckinStreamEvent({
        type: 'records_updated',
        reason: 'manual_update_records',
        groupId,
        groupIds: [groupId],
        businessDate: toDate || null,
        source: 'auto-checkin/update-records',
      });
    }

    res.json({
      success: true,
      message: `成功更新 ${savedCount} 条打卡记录，跳过 ${skippedCount} 条记录`,
      updated: savedCount,
      skipped: skippedCount,
      results,
    });
  } catch (error) {
    logger.error('更新打卡记录失败:', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});
}
