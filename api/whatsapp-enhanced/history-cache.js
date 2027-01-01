import { createHash } from 'node:crypto';
import {
  classifyWhatsAppTextExtraction,
  extractProtocolEditedMessage,
  hasProtocolEditedMessage,
  KNOWN_WHATSAPP_LEAF_KEYS,
  NO_CONTENT_STUB_TYPES,
} from './message-event-mapper.js';
import {
  appendMessageFailureEvidenceIfAbsent,
} from '../../backend/message-failure-evidence.js';

// fetch 历史补入与实时 mapper 共用正文提取契约（第十二
// 轮 C-P0-7）：classifyWhatsAppTextExtraction 内部经
// unwrapWhatsAppMessage 递归解包 ephemeral/viewOnce 等
// 包装并提取全部正文字段，三分 text/no_text/
// unrecognized；stub 只认 NO_CONTENT_STUB_TYPES 闭集
// （82 值，未改动）为确无内容。已知非文本叶类型空正文
// 行保留空正文+raw.messageType（gate 存量口径放行，
// 普通媒体不误挡）；protocol/pollUpdate/messageContext
// Info 系统事件与闭集 stub 空载荷不落流水（mapper
// 同口径）；无法提取（CIPHERTEXT 等非闭集 stub 空载荷、
// 未知包装）与协议编辑落 unrecognizedMessage 标记行
// 由 gate 阻塞待人工处置，绝不写 '[媒体消息]' 占位
// 正文静默豁免。
const FETCH_NON_TEXT_MESSAGE_TYPES = new Set(
  [...KNOWN_WHATSAPP_LEAF_KEYS]
    .filter(type => ![
      'conversation', 'extendedTextMessage', 'protocolMessage',
      'pollUpdateMessage', 'messageContextInfo',
    ].includes(type)),
);
// 解析 fetch 原消息时间（第十五至十七轮 C-P0-7）：只认
// 有限正数秒级时间戳（number/数字字符串/Long 形态），
// 缺失、非正、NaN/Infinity、异常对象一律返回 null，绝不
// 用 Date.now() 合成回退时间冒充已确认原业务日。对象带
// low/high 任一字段即按混合 Long 形态处理：先验有符号
// 32 位整数与字段范围，字段非法直接判无效，绝不走
// toNumber() 兜底，超范围/带小数字段不得经转换方法内
// 的位运算截断冒充合法时间；字段合法时 toNumber() 若
// 存在须与字段换算结果一致，不一致说明两种表示互相
// 矛盾、时间不可信，判无效（选一致性校验而非忽略
// toNumber，是为不让任一表示静默覆盖另一表示的异常）。
// 无 low/high 字段的纯 toNumber 形态保持既有行为：结果
// 先验数值类型与有限性再换算，BigInt/Symbol 等异常
// 返回值判无效不抛错。普通消息行时间仍走
// fetchTimestampMs 的既有回退口径，不在此改。
const MAX_VALID_TIMESTAMP_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
function isValidOriginalTimestampMs(value) {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value > 0
    && value <= MAX_VALID_TIMESTAMP_MS;
}
// 业务日序号：Asia/Shanghai 04:05 重置（与 recompute
// 默认口径一致），只用于同 ID 时间是否跨业务日冲突的
// 比较，不作业务日期本身的来源。
function originalBusinessDayIndex(timestampMs) {
  const shanghaiOffsetMs = 8 * 60 * 60 * 1000;
  const resetOffsetMs = (4 * 60 + 5) * 60 * 1000;
  return Math.floor(
    (timestampMs + shanghaiOffsetMs - resetOffsetMs) / 86400000,
  );
}
function isSignedInt32Field(field) {
  return Number.isInteger(field)
    && field >= -2147483648
    && field <= 2147483647;
}
function parseFetchTimestampMs(value) {
  let seconds = NaN;
  try {
    if (typeof value === 'number' || typeof value === 'string') {
      seconds = Number(value);
    } else if (value && (typeof value === 'object'
      || typeof value === 'function')) {
      if ('low' in value || 'high' in value) {
        // 混合形态：字段先行校验且只读一次（防 getter
        // 两次读数不一致绕过校验），非法直接判无效，
        // 不得再走 toNumber() 兜底。
        const low = value.low;
        const high = value.high;
        if (!isSignedInt32Field(low) || !isSignedInt32Field(high)) {
          return null;
        }
        seconds = high * 4294967296 + (low >>> 0);
        if ('toNumber' in value) {
          const toNumber = value.toNumber;
          if (typeof toNumber !== 'function'
            || toNumber.call(value) !== seconds) {
            return null;
          }
        }
      } else if (typeof value.toNumber === 'function') {
        seconds = value.toNumber();
      }
    }
  } catch {
    return null;
  }
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)
    || seconds <= 0) {
    return null;
  }
  const timestampMs = seconds * 1000;
  return isValidOriginalTimestampMs(timestampMs)
    ? timestampMs
    : null;
}
function fetchTimestampMs(value) {
  return parseFetchTimestampMs(value) ?? Date.now();
}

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

_normalizeMessages(rawMessages, jid, originalRows = []) {
    const rows = [];
    // 原消息时间索引（第十四、十五轮 C-P0-7）：fetch 协议
    // 编辑 marker 绑原业务日——仓储流水原行时间为准，同批
    // fetch 原消息时间不得覆盖它，只在无仓储原行且为有限
    // 正数有效时间戳时采用；gate 在原日阻塞、编辑日不误
    // 挡。任一来源时间缺失/异常（合成回退时间不算已确认
    // 原日）、同 ID 时间跨业务日冲突或来源查不到时，marker
    // 带 originalDayUnknown，fetchMessages 落持久证据由
    // gate 对该群任何查询日阻塞，不得静默绑错日或只阻塞
    // 编辑日。同批编辑事件自身不入索引，避免把编辑时间
    // 冒充原行时间；同业务日内时间略有差异时以仓储原行
    // （无仓储时取同批最早有效时间）为准，判定与数组顺序
    // 无关。
    const originalTimeById = new Map();
    const originalTimeEntry = id => {
      const key = String(id);
      if (!originalTimeById.has(key)) {
        originalTimeById.set(key, {
          storageTimestamps: [],
          batchTimestamps: [],
          invalid: false,
        });
      }
      return originalTimeById.get(key);
    };
    for (const row of originalRows || []) {
      if (row?.id == null) continue;
      const entry = originalTimeEntry(row.id);
      if (isValidOriginalTimestampMs(row.timestamp)) {
        entry.storageTimestamps.push(row.timestamp);
      } else {
        entry.invalid = true;
      }
    }
    for (const msg of rawMessages || []) {
      if (!msg?.key?.id || hasProtocolEditedMessage(msg.message)) {
        continue;
      }
      const entry = originalTimeEntry(msg.key.id);
      const timestamp = parseFetchTimestampMs(msg.messageTimestamp);
      if (timestamp === null) {
        entry.invalid = true;
      } else {
        entry.batchTimestamps.push(timestamp);
      }
    }
    const resolveOriginalTimestamp = id => {
      const entry = originalTimeById.get(String(id));
      if (!entry || entry.invalid) return null;
      const timestamps = [
        ...entry.storageTimestamps,
        ...entry.batchTimestamps,
      ];
      if (timestamps.length === 0) return null;
      const businessDays = new Set(
        timestamps.map(timestamp => originalBusinessDayIndex(timestamp)),
      );
      if (businessDays.size !== 1) return null;
      return Math.min(...(entry.storageTimestamps.length > 0
        ? entry.storageTimestamps
        : entry.batchTimestamps));
    };
    for (const msg of rawMessages || []) {
      if (!msg?.key?.id) continue;
      const base = {
        id: msg.key.id,
        from: {
          id: msg.key.participant || msg.key.remoteJid || jid,
          name: msg.pushName || '',
          pushName: msg.pushName || '',
        },
        timestamp: fetchTimestampMs(msg.messageTimestamp),
        chatId: jid,
      };
      const emptyPayload = !msg.message
        || typeof msg.message !== 'object'
        || Object.keys(msg.message).length === 0;
      // 闭集无内容 stub 空载荷确无正文，不落流水；
      // CIPHERTEXT 等非闭集 stub 不在此列，下方落标记。
      if (NO_CONTENT_STUB_TYPES.has(Number(msg.messageStubType))
        && emptyPayload) continue;
      // 协议编辑：fetch 无编辑语义，落独立 id 的
      // fail-closed 标记（不覆盖原行正文），gate 阻塞
      // 待人工核对原业务日；不同编辑以载荷摘要区分、
      // 同一编辑重放幂等同 id（mapper 未知编辑同口径）。
      const protocolEdit = extractProtocolEditedMessage(msg.message);
      if (protocolEdit) {
        let editHash;
        try {
          editHash = createHash('sha256')
            .update(JSON.stringify(msg.message))
            .digest('hex').slice(0, 16);
        } catch {
          editHash = createHash('sha256')
            .update(`${msg.key.id}|${msg.messageTimestamp || ''}`)
            .digest('hex').slice(0, 16);
        }
        // 递归提取原消息 ID（包装内编辑也要，第十四轮）；
        // editedMessage 容器无 protocol key 时回退外层 key，
        // 但该回退 ID 不作原行查询键（外层即编辑事件）。
        const originalMessageId = protocolEdit.originalMessageId
          || msg.key.id;
        const editTimestamp = protocolEdit.editTimestamp
          || base.timestamp;
        const originalTimestamp = protocolEdit.originalMessageId
          ? resolveOriginalTimestamp(protocolEdit.originalMessageId)
          : null;
        rows.push({
          ...base,
          id: `${msg.key.id}:unrecognized-fetch-edit:${editHash}`,
          message: '',
          timestamp: originalTimestamp ?? editTimestamp,
          raw: {
            messageType: 'unrecognizedMessage', edited: true,
            originalMessageId,
            editHash,
            editTimestamp,
            originalTimestamp,
            originalDayUnknown: originalTimestamp === null,
          },
        });
        continue;
      }
      const extraction = classifyWhatsAppTextExtraction(msg.message);
      if (extraction.status === 'text') {
        rows.push({
          ...base,
          message: extraction.text,
          raw: { messageType: extraction.messageType },
        });
      } else if (extraction.status === 'no_text') {
        // 已知非文本类型确无正文：空正文+真实类型入库，
        // gate 判 non_report 放行；系统事件类型不落流水。
        if (FETCH_NON_TEXT_MESSAGE_TYPES.has(extraction.messageType)) {
          rows.push({
            ...base,
            message: '',
            raw: { messageType: extraction.messageType },
          });
        }
      } else {
        // 无法提取/未知包装/非闭集 stub 空载荷：标记行
        // 阻塞 gate，绝不以占位正文冒充普通媒体放行。
        rows.push({
          ...base,
          message: '',
          raw: { messageType: 'unrecognizedMessage' },
        });
      }
    }
    return rows;
  },

// fetch 归一化前查流水原行绑原业务日（第十四轮
// C-P0-7）：查不到原行的协议编辑 marker 落持久失败
// 证据（幂等，同 marker 不重复落行），gate 对该群任何
// 查询日阻塞待人工核对删行解除；证据落盘失败上抛
// fail-closed，不静默只阻塞编辑日。
async _normalizeFetchedMessages(rawMessages, jid) {
  let originalRows = [];
  if (typeof db.getWhatsAppMessages === 'function') {
    // fromTimestamp:0 查保留窗全量（仓储无范围时默认只查
    // 近 24 小时，跨日编辑原行会被误判查不到）。
    originalRows = await db.getWhatsAppMessages({
      chatId: jid, fromTimestamp: 0,
    }).catch(() => []);
    if (!Array.isArray(originalRows)) originalRows = [];
  }
  const rows = this._normalizeMessages(rawMessages, jid, originalRows);
  this._recordUnknownFetchEditEvidence(rows, jid);
  return rows;
},

_recordUnknownFetchEditEvidence(rows, jid) {
  for (const row of rows || []) {
    if (row?.raw?.originalDayUnknown !== true) continue;
    try {
      appendMessageFailureEvidenceIfAbsent({
        groupId: jid,
        timestamp: row.raw.editTimestamp || row.timestamp,
        markerId: row.id,
        kind: 'fetch_edit_original_day_unknown',
        originalMessageId: row.raw.originalMessageId,
        editTimestamp: row.raw.editTimestamp,
      });
    } catch (error) {
      throw Object.assign(
        new Error(`fetch 编辑原业务日证据落盘失败: ${error?.message || error}`),
        { code: 'FETCH_EDIT_EVIDENCE_FAILED', cause: error },
      );
    }
  }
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
            const messagesArray = await this._normalizeFetchedMessages(storeMessages, jid);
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
          if (storeError?.code === 'FETCH_EDIT_EVIDENCE_FAILED') throw storeError;
          console.warn('⚠️ store 读取消息失败，回退到协议层:', storeError.message);
        }
      }

      // 路径 2：协议层直接获取
      if (typeof this.sock.fetchMessageHistory === 'function') {
        const history = await this.sock.fetchMessageHistory(jid, limit, sinceMessageId);
        if (history?.messages?.length) {
          const messagesArray = await this._normalizeFetchedMessages(history.messages, jid);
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
            this._recordUnknownFetchEditEvidence(dbMessages, jid);
            const sorted = dbMessages.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, limit);
            console.log(`✅ 从本地数据库获取 ${sorted.length} 条消息`);
            return sorted;
          }
        } catch (dbError) {
          if (dbError?.code === 'FETCH_EDIT_EVIDENCE_FAILED') throw dbError;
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
