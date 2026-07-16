export function createStatisticsSenderMethods(dependencies) {
  const {
    resolvePreferredGroupMemberSnapshot,
    db,
    buildStatistics,
    filterUsersByGroupMembership,
    appendAutoCheckinAuditLog,
  } = dependencies;

  return {
isStatisticTrigger(message) {
    const triggers = ['@统计', '@读经', '@admin', '@管理', '@状态'];
    const text = String(message || '');
    return triggers.some(trigger => text.includes(trigger));
  },

buildNamesAndMentionsForUsers(users, groupId) {
    const names = [];
    const mentioned = new Set();

    // 群成员JID集合，用于过滤只能@群成员
    const group = this.groupChats?.get(groupId);
    const participantJids = new Set(
      (group?.participants || []).map(p => p.id)
    );

    for (const u of users) {
      let jid = null;
      const mapping = this.userMapping?.get(u.id);

      // 优先使用 @lid 格式
      if (mapping?.whatsappId) {
        jid = this.normalizeJid(mapping.whatsappId);
      } else if (u.whatsapp_contact_id) {
        jid = this.normalizeJid(u.whatsapp_contact_id);
      } else if (u.name && this.usernameToJidMap?.has(u.name)) {
        jid = this.normalizeJid(this.usernameToJidMap.get(u.name));
      }

      // 如果 @lid 不在群成员中，尝试使用电话号码格式
      if (jid && !participantJids.has(jid) && mapping?.phone) {
        const phoneJid = `${mapping.phone}@s.whatsapp.net`;
        if (participantJids.has(phoneJid)) {
          jid = phoneJid;
        }
      }

      // 仅当是群成员时才进行真实@mention
      if (jid && participantJids.has(jid)) {
        names.push(`@${jid.split('@')[0]}`);
        mentioned.add(jid);
      } else {
        names.push(u.name);
      }
    }

    return {
      text: names.join(', ') || '暂无',
      mentionedJids: Array.from(mentioned)
    };
  },

async generateAndSendStatistic(groupId, requester) {
    console.log('📊 调用 generateAndSendStatistic 方法（按管理员卡片最终状态发送统计）');
    try {
      // 基于当前用户卡片状态生成提醒文本与 mentions。
      const [allUsers, config, groupSnapshots] = await Promise.all([
        db.getUsers(),
        db.getAutoCheckinConfig(),
        db.listGroupMemberSnapshots(),
      ]);
      const { groupMembers } = await resolvePreferredGroupMemberSnapshot({
        groupId,
        db,
        service: this
      });

      // 按群组过滤用户：与 routes/statistics.js#/statistics-preview 共用
      // filterUsersByGroupMembership，避免预览人数与实际发送 mention 不一致。
      const users = filterUsersByGroupMembership({
        users: allUsers,
        groupId,
        groupMembers,
        monitoredGroupIds: config?.monitoredGroups,
        groupSnapshots,
      });

      const statistics = buildStatistics(users, { groupMembers });
      appendAutoCheckinAuditLog({
        type: 'statistics',
        phase: 'before_send',
        groupId,
        result: 'generated',
        reason: 'admin_card_authoritative',
        details: {
          remindableUsers: statistics.summary?.remindableUsers || 0,
          requester: requester || null,
          automaticMutationSkipped: true,
          preSendReconcileRemoved: true,
        },
      }).catch(err => console.warn('写入统计诊断日志失败:', err.message));

      const mentionedJids = statistics.mentionableUsers
        .map(user => user.mentionJid)
        .filter(Boolean);

      await this.sendMessage(groupId, statistics.text, 3, 60000, mentionedJids);
      console.log(`✅ 已向 ${groupId} 发送读经提醒(请求人 ${requester || '未知'}, mentions=${mentionedJids.length})`);

    } catch (error) {
      console.error('批量分析失败:', error);
      throw error;
    }
  },

async getStatisticsReport() {
    return {
      totalGroups: this.groupChats.size,
      totalMessages: this.messageHistory.length,
      mentionStats: Object.fromEntries(this.userMentionCounts),
      ...this._mappingManager.exportMappings(),
      generatedAt: new Date()
    };
  }
  };
}
