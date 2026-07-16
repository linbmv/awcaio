export function createHistoryCacheMethods(dependencies) {
  const {
    path,
    fs,
    normalizeJid,
    formatPhoneNumber,
    MAX_PUSH_NAME_CACHE_SIZE,
    trimMapToSize,
    db,
  } = dependencies;

  return {
async saveContactsAndGroups() {
    // 防抖：60秒内最多保存一次
    const now = Date.now();
    const minInterval = 60000; // 1分钟

    if (now - this._lastSaveTime < minInterval) {
      // 标记有待保存的数据，稍后再保存
      this._savePending = true;
      return;
    }

    try {
      this._lastSaveTime = now;
      this._savePending = false;

      const dataDir = path.join(process.cwd(), 'data');
      const contactsFile = path.join(dataDir, 'whatsapp-contacts.json');

      // 确保目录存在
      await fs.mkdir(dataDir, { recursive: true });

      // 获取所有群组
      const groups = Array.from(this.groupChats.values()).map(g => ({
        id: g.id,
        name: g.name || g.subject,
        participants: g.participants?.length || 0
      }));

      // 收集联系人（优先级：store > internalContacts > 群组参与者）
      const participantNames = await this._buildParticipantNameMap();
      let contacts = [];
      if (this.store && this.store.contacts) {
        contacts = Object.values(this.store.contacts)
          .filter(c => c && c.id)
          .map(c => {
            const id = c.id._serialized || c.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '').replace('@lid', '');
            const rawName = c.name || c.pushName || c.pushname || c.notify;
            const resolvedName = (rawName && !this._isNumericName(rawName))
              ? rawName
              : (participantNames.get(id) || number);
            return {
              jid: id,
              id,
              name: resolvedName,
              notify: c.notify,
              pushname: c.pushName || c.pushname,
              phone: this.resolvePhoneFromLid(id) || null,
              waid: this.resolvePhoneFromLid(id) || number
            };
          });
      } else if (this.internalContacts && this.internalContacts.size) {
        contacts = Array.from(this.internalContacts.entries()).map(([id, c]) => {
          const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '').replace('@lid', '');
          const rawName = c.name || c.pushName || c.pushname || c.notify;
          const resolvedName = (rawName && !this._isNumericName(rawName))
            ? rawName
            : (participantNames.get(id) || number);
          return {
            jid: id,
            id,
            name: resolvedName,
            notify: c.notify,
            pushname: c.pushName || c.pushname,
            phone: this.resolvePhoneFromLid(id) || null,
            waid: this.resolvePhoneFromLid(id) || number
          };
        });
      } else if (this.groupChats.size) {
        const map = new Map();
        for (const g of this.groupChats.values()) {
          for (const p of g.participants || []) {
            if (!map.has(p.id)) {
              const num = p.id.split('@')[0];
              const rawName = p.name || p.pushName || p.pushname || p.notify;
              const resolvedName = (rawName && !this._isNumericName(rawName))
                ? rawName
                : (participantNames.get(p.id) || num);
              map.set(p.id, {
                jid: p.id,
                id: p.id,
                name: resolvedName,
                notify: p.notify,
                pushname: p.pushName || p.pushname,
                phone: this.resolvePhoneFromLid(p.id) || null,
                waid: this.resolvePhoneFromLid(p.id) || num
              });
            }
          }
        }
        contacts = [...map.values()];
      }

      // 保存到文件
      await fs.writeFile(contactsFile, JSON.stringify({
        groups,
        contacts,
        lastUpdate: new Date().toISOString()
      }, null, 2));

      // 同步持久化 pushNameCache（如有变更）
      if (this._pushNameDirty) {
        await this._savePushNameCache();
      }

      // 已保存联系人和群组到本地
    } catch (error) {
      console.error('保存联系人信息失败', error);
    }
  },

async _loadPushNameCache() {
    try {
      const filePath = path.join(process.cwd(), 'data', 'pushname-cache.json');
      const raw = await fs.readFile(filePath, 'utf-8');
      const data = JSON.parse(raw);
      if (data && typeof data.entries === 'object') {
        for (const [jid, name] of Object.entries(data.entries)) {
          this.pushNameCache.set(jid, name);
        }
        trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
        console.log(`📇 已加载 ${this.pushNameCache.size} 条 pushName 缓存（上限 ${MAX_PUSH_NAME_CACHE_SIZE}）`);
      }
    } catch {
      // 文件不存在或解析失败，忽略
    }
  },

async _savePushNameCache() {
    try {
      const dataDir = path.join(process.cwd(), 'data');
      await fs.mkdir(dataDir, { recursive: true });
      const filePath = path.join(dataDir, 'pushname-cache.json');
      const data = {
        entries: Object.fromEntries(this.pushNameCache),
        updatedAt: new Date().toISOString(),
        count: this.pushNameCache.size,
      };
      await fs.writeFile(filePath, JSON.stringify(data, null, 2));
      this._pushNameDirty = false;
    } catch (error) {
      console.error('保存 pushName 缓存失败', error.message);
    }
  },

encodeMessage(message) {
    try {
      // 如果消息不是字符串，转换为字符串
      if (typeof message !== 'string') {
        return String(message);
      }

      // 移除控制字符但保留所有可见字符（包括中文、emoji等）
      return message.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    } catch (error) {
      console.warn('消息编码处理失败，使用原始消息', error.message);
      return String(message);
    }
  },

normalizeJid(input) {
    return normalizeJid(input);
  },

formatPhoneNumber(phoneNumber) {
    return formatPhoneNumber(phoneNumber);
  },

async getContacts() {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    // 从多数据源构建 LID → 姓名 映射，用于补齐纯数字姓名
    const participantNames = await this._buildParticipantNameMap();
    const resolveName = (contact, id, number) => {
      const raw = contact.name || contact.pushName || contact.pushname || contact.notify || '';
      if (raw && !this._isNumericName(raw)) return raw;
      return participantNames.get(id) || participantNames.get(contact.lid) || raw || number;
    };

    try {
      // 首先尝试从store获取所有联系人
      let allContacts = [];

      if (this.store && this.store.contacts) {
        const storeContacts = this.store.contacts;
        allContacts = Object.values(storeContacts)
          .filter(contact => contact && contact.id)
          .map(contact => {
            const id = contact.id._serialized || contact.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '').replace('@lid', '');
            const name = resolveName(contact, id, number);
            return {
              jid: id,
              id: id,
              lid: contact.lid || null,
              notify: name,
              name,
              pushname: name,
              waid: number,
              verifiedName: contact.verifiedName || null,
              imgUrl: contact.imgUrl || null
            };
          });

        console.log(`📞 从store获取了${allContacts.length} 个联系人`);
      } else {
        // 如果store不可用，尝试从socket直接获取联系人
        console.log('📞 Store不可用，尝试从socket获取联系人');
        try {
          if (this.sock && this.sock.contacts) {
            const socketContacts = this.sock.contacts;
            allContacts = Object.values(socketContacts)
              .filter(contact => contact && contact.id)
              .map(contact => {
                const id = contact.id._serialized || contact.id;
                const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
                const name = resolveName(contact, id, number);
                return {
                  jid: id,
                  id: id,
                  notify: name,
                  name,
                  pushname: name,
                  waid: number,
                  verifiedName: contact.verifiedName || null,
                  imgUrl: contact.imgUrl || null
                };
              });

            console.log(`📞 从socket获取了${allContacts.length} 个联系人`);
          }
        } catch (error) {
          console.warn('从socket获取联系人失败', error.message);
        }
      }

      // 如果仍然没有联系人，尝试从内部存储获取（从contacts.set事件收集的）
      if (allContacts.length === 0 && this.internalContacts && this.internalContacts.size > 0) {
        console.log('📞 尝试从内部联系人存储获取联系人');
        allContacts = Array.from(this.internalContacts.values())
          .filter(contact => contact && contact.id)
          .map(contact => {
            const id = contact.id._serialized || contact.id;
            const number = id.replace('@s.whatsapp.net', '').replace('@c.us', '');
            const name = resolveName(contact, id, number);
            return {
              jid: id,
              id: id,
              notify: name,
              name,
              pushname: name,
              waid: number,
              verifiedName: contact.verifiedName || null,
              imgUrl: contact.imgUrl || null
            };
          });

        console.log(`📞 从内部存储获取了 ${allContacts.length} 个联系人`);
      }

      // 如果仍然没有联系人，回退到从群组获取
      if (allContacts.length === 0) {
        console.log('📞 所有数据源为空，回退到从群组参与者获取');
        const contacts = new Map();

        for (const [, groupData] of this.groupChats.entries()) {
          for (const p of (groupData.participants || [])) {
            const contactId = p.id;
            if (!contactId || contacts.has(contactId)) continue;
            const pushName = p.pushname || p.notify || p.pushName || '';
            contacts.set(contactId, {
              jid: contactId,
              notify: pushName || contactId.split('@')[0],
              name: pushName || contactId.split('@')[0],
              pushname: pushName,
              waid: contactId.split('@')[0]
            });
          }
        }

        allContacts = Array.from(contacts.values());
      }

      // 利用 LID 映射填充真实手机号
      for (const c of allContacts) {
        const phone = this.resolvePhoneFromLid(c.jid);
        if (phone) {
          c.phone = phone;
          c.waid = phone;
        }
      }

      return allContacts;
    } catch (error) {
      console.error('获取联系人失败', error);
      // 发生错误时，回退到从群组获取
      try {
        const contacts = new Map();

        for (const [, groupData] of this.groupChats.entries()) {
          for (const p of (groupData.participants || [])) {
            const contactId = p.id;
            if (!contactId || contacts.has(contactId)) continue;
            const pushName = p.pushname || p.notify || p.pushName || '';
            contacts.set(contactId, {
              jid: contactId,
              notify: pushName || contactId.split('@')[0],
              name: pushName || contactId.split('@')[0],
              pushname: pushName,
              waid: contactId.split('@')[0]
            });
          }
        }

        return Array.from(contacts.values());
      } catch (fallbackError) {
        console.error('回退获取联系人也失败:', fallbackError);
        return []; // 最终回退到空数组
      }
    }
  },

_normalizeMessages(rawMessages, jid) {
    return rawMessages
      .filter(msg => msg?.key?.id)
      .map(msg => ({
        id: msg.key.id,
        from: {
          id: msg.key.participant || msg.key.remoteJid || jid,
          name: msg.pushName || '',
          pushName: msg.pushName || '',
        },
        message: msg.message?.conversation
          || msg.message?.extendedTextMessage?.text
          || '[媒体消息]',
        timestamp: msg.messageTimestamp
          ? parseInt(msg.messageTimestamp) * 1000
          : Date.now(),
        chatId: jid,
      }));
  },

async fetchMessages(jid, limit = 50, sinceMessageId = null) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp未连接');
    }

    try {
      console.log(`📨 开始获取聊天记录 ${jid}, 限制: ${limit}`);

      // 路径 1：从 store 读取已同步消息
      if (this.store && typeof this.store.loadMessages === 'function') {
        try {
          const storeMessages = await this.store.loadMessages(jid, limit);
          if (storeMessages && storeMessages.length > 0) {
            const messagesArray = this._normalizeMessages(storeMessages, jid);
            console.log(`✅ 从 store 获取 ${messagesArray.length} 条消息`);
            if (messagesArray.length > 0) {
              const lastMsg = storeMessages[storeMessages.length - 1];
              if (lastMsg?.key?.id) {
                await this.markMessagesAsRead(jid, lastMsg.key.id);
              }
              return messagesArray;
            }
          }
        } catch (storeError) {
          console.warn('⚠️ store 读取消息失败，回退到协议层:', storeError.message);
        }
      }

      // 路径 2：协议层直接获取
      if (typeof this.sock.fetchMessageHistory === 'function') {
        const history = await this.sock.fetchMessageHistory(jid, limit, sinceMessageId);
        if (history?.messages?.length) {
          const messagesArray = this._normalizeMessages(history.messages, jid);
          console.log(`✅ 从协议层获取 ${messagesArray.length} 条消息`);
          const lastMsg = history.messages[history.messages.length - 1];
          if (lastMsg?.key?.id) {
            await this.markMessagesAsRead(jid, lastMsg.key.id);
          }
          return messagesArray;
        }
      }

      // 路径 3：从本地数据库读取已存储的消息（实时监听已入库的消息）
      if (typeof db.getWhatsAppMessages === 'function') {
        try {
          const dbMessages = await db.getWhatsAppMessages({ chatId: jid });
          if (dbMessages && dbMessages.length > 0) {
            const sorted = dbMessages.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, limit);
            console.log(`✅ 从本地数据库获取 ${sorted.length} 条消息`);
            return sorted;
          }
        } catch (dbError) {
          console.warn('⚠️ 数据库读取消息失败:', dbError.message);
        }
      }

      console.log('⚠️ 三种路径均未获取到消息');
      return [];
    } catch (error) {
      console.error('获取聊天记录失败:', error);
      throw error;
    }
  },

async markMessagesAsRead(jid, messageId) {
    try {
      // 从认证目录读取消息标记
      const marksFile = path.join(this.authDir, 'message-marks.json');

      let marks = {};
      try {
        const data = await fs.readFile(marksFile, 'utf8');
        marks = JSON.parse(data);
      } catch {
        // 文件不存在或解析失败，使用默认空对象
        marks = {};
      }

      // 更新该聊天的最后已读消息ID
      marks[jid] = {
        lastReadMessageId: messageId,
        timestamp: new Date().toISOString()
      };

      // 写回文件
      await fs.writeFile(marksFile, JSON.stringify(marks, null, 2), 'utf8');
      console.log(`📌 已标记${jid} 的最后消息 ${messageId}`);
    } catch (error) {
      console.error('标记消息失败:', error);
      // 不抛出错误，避免影响主流程
    }
  },

async getLastReadMessageId(jid) {
    try {
      const marksFile = path.join(this.authDir, 'message-marks.json');
      const data = await fs.readFile(marksFile, 'utf8');
      const marks = JSON.parse(data);
      return marks[jid]?.lastReadMessageId || null;
    } catch {
      // 文件不存在或解析失败，返回null
      return null;
    }
  },

async fetchNewMessages(jid, limit = 50) {
    const lastMessageId = await this.getLastReadMessageId(jid);
    return this.fetchMessages(jid, limit, lastMessageId);
  },

async fetchAllGroupsNewMessages(limit = 50) {
    const results = {};

    for (const [groupId, groupData] of this.groupChats.entries()) {
      try {
        const messages = await this.fetchNewMessages(groupId, limit);
        if (messages.length > 0) {
          results[groupId] = {
            groupName: groupData.subject || groupId,
            messageCount: messages.length,
            messages: messages
          };
        }
      } catch (error) {
        console.warn(`获取群组 ${groupId} 消息失败:`, error.message);
      }
    }

    return results;
  }
  };
}
