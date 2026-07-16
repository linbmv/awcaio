export function createIdentityMappingMethods(dependencies) {
  const {
    path,
    fs,
    normalizePhoneForMapping,
    isLidFormat,
    MAX_MENTION_STATS_ENTRIES,
    MAX_LID_PHONE_CACHE_SIZE,
    MAX_GROUP_CACHE_SIZE,
    trimMapToSize,
    db,
  } = dependencies;

  return {
async _loadLidPhoneMappings() {
    try {
      const authDir = this.authDir || './whatsapp_auth';
      const files = await fs.readdir(authDir);
      const reverseFiles = files.filter(f => f.startsWith('lid-mapping-') && f.endsWith('_reverse.json'));
      for (const file of reverseFiles) {
        const lidUser = file.replace('lid-mapping-', '').replace('_reverse.json', '');
        const content = await fs.readFile(path.join(authDir, file), 'utf8');
        const phoneNumber = JSON.parse(content);
        if (lidUser && phoneNumber) {
          this._lidPhoneCache.set(lidUser, String(phoneNumber));
          trimMapToSize(this._lidPhoneCache, MAX_LID_PHONE_CACHE_SIZE);
        }
      }
    } catch {
      // auth 目录不可用时忽略
    }
  },

resolvePhoneFromLid(lidJid) {
    if (!lidJid || !String(lidJid).includes('@lid')) return null;
    const lidUser = String(lidJid).split('@')[0].split(':')[0];
    return this._lidPhoneCache.get(lidUser) || null;
  },

findContactByUsername(username) {
    // 首先尝试通过用户名到JID的映射查找（优先使用已关联的用户）
    // 这是基于数据库中保存的关联关系，应该优先使用
    if (this.usernameToJidMap && this.usernameToJidMap.has(username)) {
      const jid = this.usernameToJidMap.get(username);
      return { jid, contact: { name: username, id: jid } };
    }

    // 如果在用户名映射中没找到，再检查其他联系人
    if (!this.internalContacts && (!this.store || !this.store.contacts)) {
      return null;
    }

    // 首先在内部联系人中查找
    if (this.internalContacts) {
      for (const [jid, contact] of this.internalContacts.entries()) {
        if (contact.notify === username || contact.name === username || contact.pushName === username) {
          return { jid, contact };
        }
      }
    }

    // 如果在内部联系人中没找到，尝试在store中查找
    if (this.store && this.store.contacts) {
      for (const [jid, contact] of Object.entries(this.store.contacts)) {
        if (contact.notify === username || contact.name === username || contact.pushName === username) {
          return { jid, contact };
        }
      }
    }

    // 如果仍没找到，尝试从群组成员中查找
    for (const [, groupData] of this.groupChats.entries()) {
      if (groupData.participants && Array.isArray(groupData.participants)) {
        for (const participant of groupData.participants) {
          if (participant.notify === username || participant.name === username || participant.pushname === username) {
            return { jid: participant.id, contact: participant };
          }
        }
      }
    }

    return null;
  },

updateGroupActivity(groupId) {
    if (!this.groupChats.has(groupId)) {
      this.groupChats.set(groupId, {
        messageCount: 0,
        lastActivity: new Date()
      });
    }

    const groupInfo = this.groupChats.get(groupId);
    groupInfo.messageCount++;
    groupInfo.lastActivity = new Date();
  },

updateMentionStats(sender, mention, groupId) {
    const key = `${groupId}_${mention.username || mention.name}`;
    if (!this.userMentionCounts.has(key)) {
      this.userMentionCounts.set(key, {
        sender: sender.name,
        mentioned: mention.username || mention.name,
        groupId,
        count: 0,
        lastMentioned: new Date()
      });
    }

    const stats = this.userMentionCounts.get(key);
    stats.count++;
    stats.lastMentioned = new Date();

    // 限制提及统计条目数量，防止内存无界增长
    if (this.userMentionCounts.size > MAX_MENTION_STATS_ENTRIES) {
      // 删除最旧的条目（Map 保持插入顺序）
      const oldestKey = this.userMentionCounts.keys().next().value;
      this.userMentionCounts.delete(oldestKey);
    }
  },

buildGroupSummary(group) {
    if (!group) return null;
    const id = group.id;
    if (!id) return null;
    return {
      id,
      name: group.name || group.subject || id,
      participantCount: Array.isArray(group.participants)
        ? group.participants.length
        : (group.participantCount || 0),
      isActive: this.isGroupActive(id),
      lastActivity: this.getGroupLastActivity(id)
    };
  },

async persistGroupMemberSnapshot(groupId, groupData = {}) {
    if (!groupId) return null;
    const participants = Array.isArray(groupData.participants) ? groupData.participants : [];
    const snapshot = await db.saveGroupMemberSnapshot({
      groupId,
      groupName: groupData.name || groupData.subject || groupId,
      syncedAt: new Date().toISOString(),
      members: participants.map(participant => ({
        jid: participant.id,
        displayName: participant.name || participant.notify || participant.pushName || participant.id?.split('@')[0],
        notify: participant.notify || null,
        pushName: participant.pushName || participant.pushname || null,
        phone: this.resolvePhoneFromLid(participant.id) || (!isLidFormat(participant.id) ? participant.id?.split('@')[0] : null) || null,
        isAdmin: participant.admin === 'admin' || participant.admin === 'superadmin',
        isSuperAdmin: participant.admin === 'superadmin',
        lastSeenAt: new Date().toISOString(),
        source: 'whatsapp-sync'
      }))
    });
    return snapshot;
  },

async syncGroupMembers(groupId) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    const chats = await this.sock.groupFetchAllParticipating();
    const groupData = chats?.[groupId];
    if (!groupData) {
      throw new Error('群组不存在或无法访问');
    }

    const runtimeGroup = {
      id: groupData.id,
      name: groupData.subject,
      participants: groupData.participants || [],
      participantCount: groupData.participants?.length || 0,
      isActive: this.isGroupActive(groupData.id),
      lastActivity: this.getGroupLastActivity(groupData.id)
    };

    this.groupChats.set(groupId, runtimeGroup);
    trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
    this.groupSummaries.set(groupId, this.buildGroupSummary(runtimeGroup));
    trimMapToSize(this.groupSummaries, MAX_GROUP_CACHE_SIZE);
    const snapshot = await this.persistGroupMemberSnapshot(groupId, runtimeGroup);
    this._savePending = true;
    return snapshot;
  },

async getGroupMembers(groupId, { allowCache = true } = {}) {
    if (!groupId) {
      throw new Error('缺少 groupId');
    }

    if (this.isConnected() && !allowCache) {
      return await this.syncGroupMembers(groupId);
    }

    const runtimeGroup = this.groupChats.get(groupId);
    if (runtimeGroup?.participants?.length) {
      return {
        groupId,
        groupName: runtimeGroup.name || groupId,
        syncedAt: new Date().toISOString(),
        memberCount: runtimeGroup.participants.length,
        members: runtimeGroup.participants.map(participant => ({
          jid: participant.id,
          displayName: participant.name || participant.notify || participant.pushName || participant.id?.split('@')[0],
          notify: participant.notify || null,
          pushName: participant.pushName || participant.pushname || null,
          phone: this.resolvePhoneFromLid(participant.id) || (!isLidFormat(participant.id) ? participant.id?.split('@')[0] : null) || null,
          isAdmin: participant.admin === 'admin' || participant.admin === 'superadmin',
          isSuperAdmin: participant.admin === 'superadmin',
          lastSeenAt: new Date().toISOString(),
          source: 'runtime-cache'
        }))
      };
    }

    const cached = await db.getGroupMemberSnapshot(groupId);
    if (cached) {
      return cached;
    }

    if (this.isConnected()) {
      return await this.syncGroupMembers(groupId);
    }

    return null;
  },

async loadGroupChats() {
    // 检查是否正在加载或距离上次加载时间太短
    const now = Date.now();
    if (this._loadingGroups) {
      console.log('ℹ️ 群组正在加载中，跳过重复请求');
      return;
    }
    // 检查是否在频率限制冷却期内
    if (this._nextGroupLoadAllowed && now < this._nextGroupLoadAllowed) {
      const remainingSeconds = Math.ceil((this._nextGroupLoadAllowed - now) / 1000);
      console.log(`⌛ 频率限制冷却中，${remainingSeconds}秒后可重试`);
      return;
    }

    this._loadingGroups = true;
    try {
      console.log('📥 开始加载群组聊天..');
      const chats = await this.sock.groupFetchAllParticipating();
      console.log(`📚 加载了${Object.keys(chats).length} 个群组`);

      // 将群组数据存储到this.groupChats中，以便getContacts方法可以使用
      for (const [groupId, groupData] of Object.entries(chats)) {
        const runtimeGroup = {
          id: groupData.id,
          name: groupData.subject,
          participants: groupData.participants,
          participantCount: groupData.participants?.length || 0,
          isActive: this.isGroupActive(groupData.id),
          lastActivity: this.getGroupLastActivity(groupData.id)
        };
        this.groupChats.set(groupId, runtimeGroup);
        trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
        this.groupSummaries.set(groupId, this.buildGroupSummary(runtimeGroup));
        trimMapToSize(this.groupSummaries, MAX_GROUP_CACHE_SIZE);
        await this.persistGroupMemberSnapshot(groupId, runtimeGroup);
      }
      // 成功后设置1分钟冷却
      this._nextGroupLoadAllowed = now + 60000;
    } catch (error) {
      if (error.data === 429) {
        console.warn('⚠️ WhatsApp API频率限制，将1分钟后重试');
        // 遇到429错误，设置1分钟冷却
        this._nextGroupLoadAllowed = now + 300000;
      } else {
        console.error('加载群组失败:', error);
      }
    } finally {
      this._loadingGroups = false;
    }
  },

async getAllGroups() {
    if (!this.isConnected()) return [];

    // 检查频率限制
    const now = Date.now();
    if (this._loadingGroups) {
      // 群组正在加载中，返回摘要缓存数据
      return Array.from(this.groupSummaries.values());
    }
    // 检查是否在频率限制冷却期内
    if (this._nextGroupLoadAllowed && now < this._nextGroupLoadAllowed) {
      // 频率限制冷却中，使用缓存数据
      return Array.from(this.groupSummaries.values());
    }

    try {
      this._loadingGroups = true;
      console.log('📥 获取群组列表...');
      const chats = await this.sock.groupFetchAllParticipating();
      const groups = Object.values(chats).map(group => ({
        id: group.id,
        name: group.subject,
        participantCount: group.participants.length,
        isActive: this.isGroupActive(group.id),
        lastActivity: this.getGroupLastActivity(group.id)
      }));

      // 更新摘要缓存，不覆盖带 participants 的运行时快照
      for (const group of groups) {
        this.groupSummaries.set(group.id, group);
        trimMapToSize(this.groupSummaries, MAX_GROUP_CACHE_SIZE);
        const existing = this.groupChats.get(group.id);
        if (!existing && Array.isArray(chats[group.id]?.participants)) {
          this.groupChats.set(group.id, {
            id: group.id,
            name: group.name,
            participants: chats[group.id].participants,
            participantCount: group.participantCount,
            isActive: group.isActive,
            lastActivity: group.lastActivity,
          });
          trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
        }
      }
      // 成功后设置1分钟冷却
      this._nextGroupLoadAllowed = now + 60000;

      return groups;
    } catch (error) {
      if (error.data === 429) {
        console.warn('⚠️ WhatsApp API频率限制，使用缓存数据');
        // 遇到429错误，设置1分钟冷却
        this._nextGroupLoadAllowed = now + 300000;
        return Array.from(this.groupSummaries.values());
      }

      console.error('获取群组失败:', error);
      return Array.from(this.groupSummaries.values());
    } finally {
      this._loadingGroups = false;
    }
  },

isGroupActive(groupId) {
    const groupInfo = this.groupChats.get(groupId);
    if (!groupInfo) return false;

    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return groupInfo.lastActivity > oneDayAgo;
  },

getGroupLastActivity(groupId) {
    const groupInfo = this.groupChats.get(groupId);
    return groupInfo?.lastActivity || null;
  },

async loadUserMappingsFromDatabase() {
    try {
      console.log('🔄 从数据库加载用户关联信息...');
      const allUsers = await db.getUsers();
      const count = this._mappingManager.loadFromUsers(allUsers);
      console.log(`📊 总共加载了${count} 个用户关联`);
    } catch (error) {
      console.error('❌ 从数据库加载用户关联信息失败:', error);
    }
  },

async linkReadingUser(readingUserId, whatsappContactId, phoneOverride = null) {
    const user = await db.getUserById(readingUserId);
    const success = this._mappingManager.linkUser(readingUserId, whatsappContactId, {
      username: user?.name,
      phoneOverride: phoneOverride || user?.whatsapp_phone
    });
    if (success) {
      const mapping = this._mappingManager.userMapping.get(readingUserId);
      console.log(`🔗 读经用户 ${readingUserId} 已关联到 WhatsApp ${mapping.whatsappId}${mapping.phone ? ` (phone: ${mapping.phone})` : ''}`);
    } else {
      console.error(`❌ 无效的 whatsappContactId: ${whatsappContactId}`);
    }
  },

normalizePhoneForMapping(input) {
    return normalizePhoneForMapping(input);
  },

unlinkReadingUser(readingUserId) {
    this._mappingManager.unlinkUser(readingUserId);
    console.log(`🔓 读经用户 ${readingUserId} 的WhatsApp关联已取消`);
  },

async tryConvertLidToStandardJid(jid) {
    // 如果不是LID格式，直接返回
    if (!jid.includes('@lid')) {
      return jid;
    }

    try {
      console.log(`🔍 检测到LID格式: ${jid}，尝试查找标准JID...`);

      // 从联系人列表中查找是否有对应的标准JID
      const contacts = await this.getContacts();
      for (const contact of contacts) {
        // 检查联系人是否有LID字段且匹配
        if (contact.lid === jid || contact.id === jid) {
          // 如果联系人有标准JID（@s.whatsapp.net格式），使用它
          if (contact.id && contact.id.includes('@s.whatsapp.net')) {
            console.log(`✅ 找到标准JID: ${contact.id}`);
            return contact.id;
          }
        }
      }

      console.warn(`⚠️ 无法找到LID对应的标准JID`);
      console.warn(`💡 建议：在前端\"手机号管理\"中为此联系人添加真实手机号`);
      // 返回null表示无法转换
      return null;
    } catch (error) {
      console.error(`❌ 转换LID失败:`, error.message);
      return null;
    }
  },

async resolveTargetJid(jid) {
    const converted = await this.tryConvertLidToStandardJid(jid);
    if (converted) return converted;

    if (jid.includes('@lid')) {
      const phoneJid = this.findPhoneJidForContact(jid);
      if (phoneJid) {
        console.log(`🔁 使用 phone JID 作为 ${jid} 的回退: ${phoneJid}`);
        return phoneJid;
      }
    }

    return jid;
  },

findPhoneJidForContact(jid) {
    return this._mappingManager.findPhoneJidForContact(jid);
  },

async _buildParticipantNameMap() {
    const nameMap = new Map();
    // 来源 0：数据库用户表反查（最低优先级兜底）
    try {
      const users = await db.getUsers();
      for (const user of users) {
        if (user.name && user.whatsapp_contact_id) {
          nameMap.set(user.whatsapp_contact_id, user.name);
        }
      }
    } catch {
      // 数据库不可用时忽略
    }
    // 来源 1：消息中采集的 pushName
    for (const [jid, name] of this.pushNameCache) {
      nameMap.set(jid, name);
    }
    // 来源 2：群参与者数据（最高优先级）
    for (const group of this.groupChats.values()) {
      for (const p of (group.participants || [])) {
        const pushName = p.pushname || p.notify || p.pushName;
        if (!pushName) continue;
        if (p.id) nameMap.set(p.id, pushName);
        if (p.lid) nameMap.set(p.lid, pushName);
      }
    }
    return nameMap;
  },

_isNumericName(name) {
    return /^\d+$/.test(String(name || ''));
  }
  };
}
