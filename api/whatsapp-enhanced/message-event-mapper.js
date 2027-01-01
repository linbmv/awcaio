import { MESSAGE_RETENTION_BUSINESS_DAYS } from '../../backend/retention-policy.js';

export function createMessageEventMapperMethods(dependencies) {
  const {
    refreshConnectionActivity,
    registry,
    messageBus,
    BusEvents,
    resolveOperationalDayWindow,
    shiftOperationalDate,
    recomputeUserStateFromRecordChange,
    MAX_HISTORY_MESSAGES,
    MAX_PUSH_NAME_CACHE_SIZE,
    trimMapToSize,
    db,
  } = dependencies;

  return {
async handleIncomingMessage(messageUpsert) {
    // M9: 业务日窗口过滤 — Baileys 同步时会经 messages.upsert 投递大量历史消息，
    // 保留 yesterday + today 之内的消息，把更早的丢弃以避免污染统计窗口
    const filterEnabled = process.env.BAILEYS_HISTORY_FILTER !== 'off';
    let filterFloor = null;
    if (filterEnabled) {
      const todayWindow = resolveOperationalDayWindow(Date.now(), {});
      if (todayWindow.businessDate) {
        const yesterdayDate = shiftOperationalDate(todayWindow.businessDate, -1);
        filterFloor = resolveOperationalDayWindow(yesterdayDate, {}).windowStart;
      }
    }
    for (const message of messageUpsert.messages) {
      const messageKey = message.key || {};
      if (messageKey.fromMe || message.isStatus) continue;

      if (filterFloor !== null && message.messageTimestamp) {
        const tsMs = parseInt(message.messageTimestamp) * 1000;
        if (Number.isFinite(tsMs) && tsMs < filterFloor) {
          continue;
        }
      }

      try {
        const jid = messageKey.remoteJid;
        if (!jid) continue;
        const isGroup = jid.endsWith('@g.us');
        const senderId = isGroup ? messageKey.participant : jid;
        if (!senderId) continue;

        // 采集 pushName：消息中的 pushName 是获取 LID 用户真实姓名的唯一可靠来源
        if (message.pushName && senderId) {
          const existing = this.pushNameCache.get(senderId);
          if (existing !== message.pushName) {
            this.pushNameCache.set(senderId, message.pushName);
            trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
            this._pushNameDirty = true;
          }
        }

        // 获取发消息的用户信息
        const senderInfo = {
          id: senderId,
          name: message.pushName || this.pushNameCache.get(senderId) || senderId.split('@')[0],
          number: senderId.split('@')[0]
        };

        // 解包装消息（处理 ephemeral、viewOnce、编辑消息等包装类型）
        const unwrapMessage = (msg, depth = 0) => {
          if (!msg || depth > 5) return msg;
          // 编辑消息：protocolMessage.editedMessage 本身即 IMessage
          if (msg.protocolMessage?.editedMessage) {
            return unwrapMessage(msg.protocolMessage.editedMessage, depth + 1);
          }
          return (
            msg.ephemeralMessage?.message ||
            msg.viewOnceMessage?.message ||
            msg.viewOnceMessageV2?.message ||
            msg.viewOnceMessageV2Extension?.message ||
            msg.documentWithCaptionMessage?.message ||
            msg.editedMessage?.message ||
            msg
          );
        };

        // UTF-8 安全转换
        const toUtf8String = (value) => {
          if (value == null) return '';
          if (typeof value === 'string') return value;
          if (Buffer.isBuffer(value)) return value.toString('utf8');
          if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
          return String(value);
        };

        // 检测 mojibake（UTF-8 被当作 latin1 解码的乱码）
        // 检测典型的 UTF-8 mojibake 序列（如 Ã¤ Ã© 等），避免误判正常重音字符
        const looksLikeMojibake = (s) =>
          /Ã[\x80-\xBF]|Â[\x80-\xBF]/.test(s);

        // 修复 UTF-8 编码问题
        const preferUtf8 = (value) => {
          const str = toUtf8String(value);
          if (!str || !looksLikeMojibake(str)) return str;
          // 修复"UTF-8 被当作 latin1 解码"导致的中文乱码
          try {
            const repaired = Buffer.from(str, 'latin1').toString('utf8');
            const hanCount = (x) => (x.match(/\p{Script=Han}/gu) || []).length;
            // 只有当修复后中文字符数量明显增加时才使用修复结果
            return hanCount(repaired) > hanCount(str) ? repaired : str;
          } catch {
            return str;
          }
        };

        // 解包装并提取文本消息
        const unwrappedMsg = unwrapMessage(message.message);
        const textContent =
          preferUtf8(unwrappedMsg?.conversation) ||
          preferUtf8(unwrappedMsg?.extendedTextMessage?.text) ||
          '';

        // 调试：输出原始消息结构（用于排查编码问题）
        if (process.env.DEBUG_MESSAGE_DECODE) {
          console.log('[DEBUG] 原始消息结构:', JSON.stringify(message.message, null, 2));
          if (textContent) {
            console.log('[DEBUG] 文本内容字节:', Buffer.from(textContent, 'utf8').toString('hex'));
          }
        }

        // 只处理文本消息
        if (!textContent) continue;

        // 提取结构化的 mentions 数据
        const mentionedUsers = await this.extractMentions(message);

        // 保存消息信息
        const messageInfo = {
          id: messageKey.id,
          from: senderInfo,
          chatId: jid,
          chatName: isGroup ? '群组' : '私聊',
          isGroup: isGroup,
          message: textContent,
          timestamp: message.messageTimestamp ? parseInt(message.messageTimestamp) * 1000 : Date.now(),
          mentionedUsers
        };

        this.messageHistory.push(messageInfo);

        // 保留最近 MESSAGE_RETENTION_BUSINESS_DAYS × 24h 的消息（用于验证打卡记录）。
        // 为何覆盖 7 个业务日保留窗：业务日以 04:05 切分，保留起点为
        // (当前业务日 - 6) 的 04:05；now 落在当前业务日内时，
        // now - 7×24h ∈ [当前业务日 - 7 的 04:05, 当前业务日 - 6 的 04:05]，
        // 即不晚于保留起点，故内存历史是保留窗的超集、不会先于流水丢消息。
        // 数量上限仍由 MAX_HISTORY_MESSAGES 兜底。
        const retentionFloor = Date.now() - (MESSAGE_RETENTION_BUSINESS_DAYS * 24 * 60 * 60 * 1000);
        this.messageHistory = this.messageHistory.filter(msg => msg.timestamp >= retentionFloor);

        // 强制限制消息历史数量，防止内存无界增长
        if (this.messageHistory.length > MAX_HISTORY_MESSAGES) {
          this.messageHistory = this.messageHistory.slice(-MAX_HISTORY_MESSAGES);
        }

        // 保存到数据库
        try {
          await db.saveWhatsAppMessages([messageInfo]);
        } catch (dbError) {
          console.warn('保存消息到数据库失败:', dbError.message);
        }

        // 如果是群组消息，进行特殊处理
        if (isGroup) {
          await this.processGroupMessage(messageInfo);
        }

        // 事件驱动优先：存在编排器时走 messageBus，否则回落旧链路
        if (registry.get('checkinOrchestrator')) {
          messageBus.emit(BusEvents.MESSAGE_RECEIVED, messageInfo);
        } else {
          await this.processAutoCheckin(messageInfo);
        }
        refreshConnectionActivity('incoming-message');

      } catch (error) {
        console.error('处理消息时出错', error);
      }
    }

    // 消息批次处理完毕后，异步持久化 pushName 缓存（利用防抖，不阻塞消息流）
    if (this._pushNameDirty) {
      this._savePushNameCache().catch(e => console.warn('pushName 缓存保存失败:', e.message));
    }
  },

async handleMessageUpdate(updates) {
    for (const update of updates) {
      try {
        const protocolMsg = update.update?.message?.protocolMessage;
        if (!protocolMsg) continue;

        // Baileys WAProto.ProtocolMessage.Type：0 = REVOKE，3 = MESSAGE_EDIT
        if (protocolMsg.type === 0) {
          const revokedId = protocolMsg.key?.id;
          const revokeKey = update.key || {};
          if (revokedId && !revokeKey.fromMe && revokeKey.remoteJid) {
            const isGroupChat = revokeKey.remoteJid.endsWith('@g.us');
            const revokeInfo = {
              id: revokedId,
              from: { id: isGroupChat ? revokeKey.participant : revokeKey.remoteJid },
              chatId: revokeKey.remoteJid,
              isGroup: isGroupChat,
              timestamp: Date.now(),
            };
            if (registry.get('checkinOrchestrator')) {
              messageBus.emit(BusEvents.MESSAGE_REVOKED, revokeInfo);
            } else {
              await this.revokeEditedCheckinRecords(revokeInfo);
            }
          }
          continue;
        }
        if (!protocolMsg.editedMessage) continue;
        if (protocolMsg.type !== undefined && protocolMsg.type !== 3) {
          console.log(`⏭️ 跳过非编辑类型的 protocolMessage (type=${protocolMsg.type})`);
          continue;
        }

        const key = update.key || {};
        if (key.fromMe) continue;

        const jid = key.remoteJid;
        const isGroup = jid?.endsWith('@g.us');
        const senderId = isGroup ? key.participant : jid;
        if (!senderId || !jid) continue;

        const editedMsg = protocolMsg.editedMessage;
        const textContent =
          editedMsg?.conversation ||
          editedMsg?.extendedTextMessage?.text ||
          '';

        if (!textContent) continue;

        const messageInfo = {
          id: key.id,
          from: { id: senderId, name: update.pushName || senderId.split('@')[0] },
          chatId: jid,
          chatName: isGroup ? '群组' : '私聊',
          isGroup,
          message: textContent,
          timestamp: Date.now(),
          mentionedUsers: []
        };

        if (registry.get('checkinOrchestrator')) {
          // 编辑事件交由编排器做“撤销旧的 + 重新应用”，不再发 MESSAGE_RECEIVED
          // （同 messageId 会被编排器去重缓存丢弃，导致编辑不生效）
          messageBus.emit(BusEvents.MESSAGE_EDITED, messageInfo);
        } else {
          // 降级路径：先清理该 messageId 的旧记录，再按最新文本重新打卡，避免追加重复
          const { shouldRebuild, anchorTimestamp } = await this.revokeEditedCheckinRecords(messageInfo);
          if (shouldRebuild) {
            // 以旧记录时间为锚重建，避免编辑事件的 Date.now() 把打卡漂移到当前业务日
            if (anchorTimestamp) messageInfo.timestamp = anchorTimestamp;
            await this.processAutoCheckin(messageInfo);
          }
        }
        refreshConnectionActivity('incoming-message-update');
      } catch (error) {
        console.error('处理编辑消息时出错', error);
      }
    }
  },

async revokeEditedCheckinRecords(messageInfo) {
    const messageId = messageInfo?.id;
    if (!messageId) return { shouldRebuild: false, anchorTimestamp: null };
    const chatId = messageInfo?.chatId || null;

    try {
      const config = await db.getAutoCheckinConfig();
      const oldRecords = await db.getCheckinRecords({ messageId, chatId: chatId || undefined });
      const anchorTimestamp = oldRecords[0]?.timestamp ?? null;

      const todayWindow = resolveOperationalDayWindow(Date.now(), config);
      const floorDate = todayWindow.businessDate
        ? shiftOperationalDate(todayWindow.businessDate, -1)
        : null;
      const inWindow = (record) => !floorDate || !record.date || record.date >= floorDate;

      const outOfWindowOld = oldRecords.filter(record => !inWindow(record));
      const inWindowOld = oldRecords.filter(inWindow);
      const lockedOld = inWindowOld.filter(record => record.locked);
      const deletableOld = inWindowOld.filter(record => !record.locked);

      const byUser = new Map();
      for (const record of deletableOld) {
        const key = record.userId || '__null__';
        if (!byUser.has(key)) byUser.set(key, []);
        byUser.get(key).push(record);
      }

      for (const [userKey, records] of byUser.entries()) {
        const deleteIds = new Set(records.map(record => record.id));
        if (userKey === '__null__') {
          for (const id of deleteIds) await db.deleteCheckinRecord(id);
          continue;
        }
        const userId = userKey;
        const beforeRecords = await db.getCheckinRecords({ userId });
        for (const id of deleteIds) await db.deleteCheckinRecord(id);
        const afterRecords = beforeRecords.filter(record => !deleteIds.has(record.id));
        await recomputeUserStateFromRecordChange({
          db,
          userId,
          beforeRecords,
          afterRecords,
          affectedRecords: records,
          config,
          referenceTime: Date.now(),
        });
      }

      // 存在受保护旧记录（锁定或窗口外）时不重建，避免绕过保护新增记录
      const protectedOld = lockedOld.length > 0 || outOfWindowOld.length > 0;
      return { shouldRebuild: !protectedOld, anchorTimestamp };
    } catch (error) {
      console.warn('撤销编辑前旧打卡记录失败:', error.message);
      return { shouldRebuild: false, anchorTimestamp: null };
    }
  },

async extractMentions(message) {
    const mentions = [];
    try {
      if (message.message?.extendedTextMessage?.mentionedJid) {
        for (const jid of message.message.extendedTextMessage.mentionedJid) {
          const contact = await this.sock.chatById(jid);
          if (contact) {
            const contactInfo = await contact.getContact();
            mentions.push({
              jid,
              name: contactInfo.notify || contactInfo.pushname || contactInfo.wid.user,
              number: contactInfo.wid.user
            });
          }
        }
      }

      // 也检查文本中的@提及
      const text = message.message?.conversation || message.message?.extendedTextMessage?.text || '';
      const mentionRegex = /@([^\\s\\n\\r]+)/g;
      let match;
      while ((match = mentionRegex.exec(text)) !== null) {
        const username = match[1];
        mentions.push({
          type: 'text',
          username,
          originalText: match[0]
        });
      }

    } catch (error) {
      console.error('提取@用户时出错', error);
    }

    return mentions;
  },

async processGroupMessage(messageInfo) {
    const { chatId, mentionedUsers, from } = messageInfo;

    // 更新群组活跃度统计
    this.updateGroupActivity(chatId);

    // 更新@用户统计
    for (const mention of mentionedUsers) {
      this.updateMentionStats(from, mention, chatId);
    }

    // 管理员卡片页才是统计发送入口；群消息触发只留诊断，不自动发报告。
    if (this.isStatisticTrigger(messageInfo.message)) {
      this.recordIgnoredStatisticTrigger(messageInfo);
    }
  }
  };
}
