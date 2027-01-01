export function createCheckinEventPublisherMethods(dependencies) {
  const {
    buildUserLookupMap,
    db,
    detectAndSave,
    appendAutoCheckinAuditLog,
  } = dependencies;

  return {
recordIgnoredStatisticTrigger(messageInfo = {}) {
    const sender = messageInfo.from || {};
    console.warn(`[统计触发] 已忽略群消息统计触发，需由管理员卡片页点击发送: ${messageInfo.chatId}`);
    appendAutoCheckinAuditLog({
      type: 'statistics',
      phase: 'message_trigger',
      groupId: messageInfo.chatId || null,
      messageId: messageInfo.id || null,
      senderId: sender.id || null,
      senderName: sender.name || null,
      rawText: messageInfo.message || null,
      result: 'ignored',
      reason: 'admin_card_required_for_statistics',
      details: {
        policy: 'admin_card_is_authoritative',
      },
    }).catch(err => console.warn('写入统计触发诊断日志失败:', err.message));
  },

async applyAutoCheckin(messageInfo, source = '实时', skipEnabledCheck = false) {
    try {
      const config = await db.getAutoCheckinConfig();
      if (!skipEnabledCheck && source === '实时' && (!config || !config.enabled)) {
        return;
      }

      const { chatId, from, message, id: messageId, timestamp } = messageInfo;
      const senderId = from?.id;
      const processedTimestamp = typeof timestamp === 'number' ? timestamp : Number(timestamp) || Date.now();

      if (!senderId || !message) {
        console.warn(`[自动打卡分析 - ${source}] 消息缺少必要字段`);
        return;
      }

      // 构建消息对象
      const messageObj = {
        id: messageId,
        chatId: chatId,
        from: { id: senderId, name: from?.name },
        message: message,
        timestamp: processedTimestamp
      };

      // 构建统一用户映射（集中复用 user-mapping）
      const users = await db.getUsers();
      const userMap = buildUserLookupMap(users);

      // 使用统一检测引擎
      const result = await detectAndSave(messageObj, config || {}, db, userMap, {
        onAutoPromote: async (user) => {
          if (!user?.id || typeof this.linkReadingUser !== 'function') {
            return;
          }
          await this.linkReadingUser(user.id, user.whatsapp_contact_id, user.whatsapp_phone || user.phone || null);
        }
      });

      const logTime = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).format(new Date(processedTimestamp));

      if (result.success) {
        const coveredDays = Number.isFinite(Number(result.days)) ? Number(result.days) : 1;
        console.log(`✅[自动打卡分析 - ${source}] [${logTime}] chat=${chatId} messageId=${messageId} user=${result.userName} mode=${result.mode || 'self'} records=${result.saved || 0} days=${coveredDays}`);

        const shouldBackfillSenderIdentity = result.user && result.mode === 'self';
        // 自动补充 whatsapp_phone：如果用户通过 @s.whatsapp.net 格式发送消息
        // 且该用户的 whatsapp_phone 为空，则自动保存电话号码。代报不能写到被代报人身上。
        if (shouldBackfillSenderIdentity && senderId.includes('@s.whatsapp.net')) {
          const phone = senderId.split('@')[0];
          if (phone && !result.user.whatsapp_phone) {
            try {
              await db.updateUser(result.user.id, { whatsapp_phone: phone });
              console.log(`📱 自动补充用户 ${result.user.name} 的电话号码: ${phone}`);
            } catch (e) {
              console.warn('自动补充电话号码失败:', e.message);
            }
          }
        }
        // 自动补充 whatsapp_lid：如果用户通过 @lid 格式发送消息且数据库中尚未存 LID
        if (shouldBackfillSenderIdentity && senderId.includes('@lid') && !result.user.whatsapp_lid) {
          try {
            const updates = { whatsapp_lid: senderId };
            const resolvedPhone = this.resolvePhoneFromLid(senderId);
            if (resolvedPhone && !result.user.whatsapp_phone) {
              updates.whatsapp_phone = resolvedPhone;
            }
            if (resolvedPhone && !result.user.whatsapp_contact_id) {
              updates.whatsapp_contact_id = `${resolvedPhone}@s.whatsapp.net`;
            }
            await db.updateUser(result.user.id, updates);
            console.log(`🔗 自动补充用户 ${result.user.name} 的 LID: ${senderId}`);
          } catch (e) {
            console.warn('自动补充 LID 失败:', e.message);
          }
        }
        // 自动补充 whatsapp_contact_id：如果用户通过手机号 JID 发送消息且数据库中尚未存
        if (shouldBackfillSenderIdentity && senderId.includes('@s.whatsapp.net') && !result.user.whatsapp_contact_id) {
          try {
            await db.updateUser(result.user.id, { whatsapp_contact_id: senderId });
            console.log(`📲 自动补充用户 ${result.user.name} 的手机号 JID: ${senderId}`);
          } catch (e) {
            console.warn('自动补充手机号 JID 失败:', e.message);
          }
        }
      } else {
        console.log(`ℹ️[自动打卡分析 - ${source}] [${logTime}] chat=${chatId} messageId=${messageId} sender=${senderId} reason=${result.reason || 'unknown'}`);
      }

      // 未完整入账（进待审）或处理失败必须落审计并关联待审条目 id，
      // 与主路径 orchestrator 同口径，message-events 才能对账挡 gate。
      // 完整入账的常规消息不额外写审计，避免与主路径重复。
      const pendingReview = Array.isArray(result?.pendingReview) ? result.pendingReview : [];
      if (pendingReview.length > 0) {
        appendAutoCheckinAuditLog({
          type: 'auto_checkin_message',
          phase: 'event_driven',
          groupId: chatId || null,
          messageId: messageId || null,
          senderId: senderId || null,
          senderName: from?.name || null,
          rawText: message || null,
          userId: result?.user?.id || result?.results?.[0]?.userId || null,
          userName: result?.userName || result?.results?.[0]?.userName || null,
          result: result?.success ? 'processed' : 'ignored',
          reason: pendingReview[0]?.reason || result?.reason
            || result?.results?.find(item => item?.reason)?.reason || null,
          details: {
            saved: result?.saved || 0,
            skipped: result?.skipped || 0,
            userUpdated: Boolean(result?.userUpdated),
            results: result?.results || [],
            reason: pendingReview[0]?.reason || result?.reason || null,
            pendingReviewIds: result?.pendingReviewIds || [],
            pendingReview,
            pendingReviewPersisted: result?.pendingReviewPersisted !== false,
            ...(result?.pendingReviewError ? { pendingReviewError: result.pendingReviewError } : {}),
            source,
          },
        }).catch(err => console.warn('写入自动统计诊断日志失败:', err.message));
      }
      return result;

    } catch (error) {
      console.error(`❌[自动打卡分析 - ${source}] 处理失败:`, error);
    }
  },

async processAutoCheckin(messageInfo) {
    await this.applyAutoCheckin(messageInfo, '实时');
  }
  };
}
