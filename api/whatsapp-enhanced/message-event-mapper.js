import { createHash } from 'node:crypto';
import { MESSAGE_RETENTION_BUSINESS_DAYS } from '../../backend/retention-policy.js';
import {
  appendMessageFailureEvidence,
} from '../../backend/message-failure-evidence.js';

// 正文提取契约（第六轮 C-P0-7、第七轮嵌套容器/入流契约）：
// 全部受支持容器递归解包（ephemeral/viewOnce/documentWithCaption/
// edited/protocol 编辑等任意嵌套组合，深度上限+环保护），再提取
// 全部可装载正文的字段——文本、媒体 caption、按钮/列表/模板
// 文案、位置名称/地址、联系人显示名、投票名、商品标题/描述。
// classifyWhatsAppTextExtraction 三分：
// - text：提取到正文，正常落流水走打卡检测；
// - no_text：已知类型且正文字段确为空（无 caption 照片、纯
//   位置/贴纸等），真无正文不落流水，gate 对存量同类空正文
//   流水亦不整日误挡；
// - unrecognized：未知包装/未知类型/超深嵌套，无法证明无
//   正文——落一条 raw.messageType='unrecognizedMessage' 的
//   空正文流水，gate 判阻塞待人工处置，绝不静默丢弃。
const WRAPPER_KEYS = [
  'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2',
  'viewOnceMessageV2Extension', 'documentWithCaptionMessage',
  'editedMessage', 'deviceSentMessage',
];
// 已知叶类型（第八轮 C-P0-7/R8-P1-2）：每个类型要么在下方
// 候选字段表中有正文提取，要么本身确不装载汇报正文（贴纸/
// 反应/音频/密钥分发/投票更新/非编辑 protocol 系统事件）。
// 仅 messageContextInfo 元数据不算叶——无实际载荷无法证明
// 无正文，判 unrecognized。系统事件（撤回 protocol、投票
// 更新、自身发送 deviceSent 解包）不产生阻塞标记。
// 闭集全集 25 键（第十轮 R10-P1-1 完整展示）：文本 2
// （conversation/extendedTextMessage）+ 旧 gate 手写非文本
// 20（image/video/document/audio/sticker/reaction/location/
// liveLocation/contact/contactsArray/pollCreation V1-V3/
// product/order/invoice/buttons/list/template/
// senderKeyDistribution）+ protocolMessage/pollUpdateMessage/
// messageContextInfo。gate 派生非文本集 = 闭集减文本 2 减
// 后 3，与旧手写 20 逐项相等（r10 用例断言），无收窄无
// 放宽；protocol/pollUpdate 空正文只在 edited 行合法，
// messageContextInfo 只是伴随元数据、永不单独成行。
export const KNOWN_WHATSAPP_LEAF_KEYS = new Set([
  'conversation', 'extendedTextMessage', 'imageMessage',
  'videoMessage', 'documentMessage', 'audioMessage',
  'stickerMessage', 'reactionMessage', 'locationMessage',
  'liveLocationMessage', 'contactMessage', 'contactsArrayMessage',
  'pollCreationMessage', 'pollCreationMessageV2',
  'pollCreationMessageV3', 'pollUpdateMessage', 'productMessage',
  'orderMessage', 'invoiceMessage', 'buttonsMessage', 'listMessage',
  'templateMessage', 'senderKeyDistributionMessage',
  'protocolMessage', 'messageContextInfo',
]);
// 无内容 stub 类型闭集（第十轮 C-P0-7、第十一轮逐值
// 对照）：数值取锁定版 baileys 7.0.0-rc13（package-lock
// node_modules/baileys）proto.WebMessageInfo.StubType
// （node_modules/baileys/WAProto/index.d.ts enum StubType，
// 每值后注枚举名逐值对照）。只列群/系统通知类
// 确无用户正文的类型；UNKNOWN=0、CIPHERTEXT=2、
// FUTUREPROOF=3、PAYMENT_CIPHERTEXT=47、
// PAYMENT_FUTUREPROOF=48、OVERSIZED=68、
// QUARANTINED_MESSAGE=220 等「有内容但不可读/未知」
// 一律不在闭集，空载荷落 unrecognized 标记阻塞 gate，
// 绝不静默丢弃。未列明的 stub 类型同样 fail-closed。
export const NO_CONTENT_STUB_TYPES = new Set([
  1, // REVOKE
  4, // NON_VERIFIED_TRANSITION
  5, // UNVERIFIED_TRANSITION
  6, // VERIFIED_TRANSITION
  7, // VERIFIED_LOW_UNKNOWN
  8, // VERIFIED_HIGH
  9, // VERIFIED_INITIAL_UNKNOWN
  10, // VERIFIED_INITIAL_LOW
  11, // VERIFIED_INITIAL_HIGH
  12, // VERIFIED_TRANSITION_ANY_TO_NONE
  13, // VERIFIED_TRANSITION_ANY_TO_HIGH
  14, // VERIFIED_TRANSITION_HIGH_TO_LOW
  15, // VERIFIED_TRANSITION_HIGH_TO_UNKNOWN
  16, // VERIFIED_TRANSITION_UNKNOWN_TO_LOW
  17, // VERIFIED_TRANSITION_LOW_TO_UNKNOWN
  18, // VERIFIED_TRANSITION_NONE_TO_LOW
  19, // VERIFIED_TRANSITION_NONE_TO_UNKNOWN
  20, // GROUP_CREATE
  21, // GROUP_CHANGE_SUBJECT
  22, // GROUP_CHANGE_ICON
  23, // GROUP_CHANGE_INVITE_LINK
  24, // GROUP_CHANGE_DESCRIPTION
  25, // GROUP_CHANGE_RESTRICT
  26, // GROUP_CHANGE_ANNOUNCE
  27, // GROUP_PARTICIPANT_ADD
  28, // GROUP_PARTICIPANT_REMOVE
  29, // GROUP_PARTICIPANT_PROMOTE
  30, // GROUP_PARTICIPANT_DEMOTE
  31, // GROUP_PARTICIPANT_INVITE
  32, // GROUP_PARTICIPANT_LEAVE
  33, // GROUP_PARTICIPANT_CHANGE_NUMBER
  34, // BROADCAST_CREATE
  35, // BROADCAST_ADD
  36, // BROADCAST_REMOVE
  37, // GENERIC_NOTIFICATION
  38, // E2E_IDENTITY_CHANGED
  39, // E2E_ENCRYPTED
  40, // CALL_MISSED_VOICE
  41, // CALL_MISSED_VIDEO
  45, // CALL_MISSED_GROUP_VOICE
  46, // CALL_MISSED_GROUP_VIDEO
  42, // INDIVIDUAL_CHANGE_NUMBER
  43, // GROUP_DELETE
  44, // GROUP_ANNOUNCE_MODE_MESSAGE_BOUNCE
  69, // GROUP_CHANGE_NO_FREQUENTLY_FORWARDED
  70, // GROUP_V4_ADD_INVITE_SENT
  71, // GROUP_PARTICIPANT_ADD_REQUEST_JOIN
  72, // CHANGE_EPHEMERAL_SETTING
  73, // E2E_DEVICE_CHANGED
  74, // VIEWED_ONCE
  75, // E2E_ENCRYPTED_NOW
  119, // GROUP_CREATING
  121, // GROUP_BOUNCED
  122, // BLOCK_CONTACT
  123, // EPHEMERAL_SETTING_NOT_APPLIED
  130, // DISAPPEARING_MODE
  132, // ADMIN_REVOKE
  133, // GROUP_INVITE_LINK_GROWTH_LOCKED
  134, // COMMUNITY_LINK_PARENT_GROUP
  135, // COMMUNITY_LINK_SIBLING_GROUP
  136, // COMMUNITY_LINK_SUB_GROUP
  137, // COMMUNITY_UNLINK_PARENT_GROUP
  138, // COMMUNITY_UNLINK_SIBLING_GROUP
  139, // COMMUNITY_UNLINK_SUB_GROUP
  140, // GROUP_PARTICIPANT_ACCEPT
  141, // GROUP_PARTICIPANT_LINKED_GROUP_JOIN
  142, // COMMUNITY_CREATE
  143, // EPHEMERAL_KEEP_IN_CHAT
  144, // GROUP_MEMBERSHIP_JOIN_APPROVAL_REQUEST
  145, // GROUP_MEMBERSHIP_JOIN_APPROVAL_MODE
  147, // COMMUNITY_PARTICIPANT_PROMOTE
  148, // COMMUNITY_PARTICIPANT_DEMOTE
  149, // COMMUNITY_PARENT_GROUP_DELETED
  150, // COMMUNITY_LINK_PARENT_GROUP_MEMBERSHIP_APPROVAL
  151, // GROUP_PARTICIPANT_JOINED_GROUP_AND_PARENT_GROUP
  171, // GROUP_MEMBER_ADD_MODE
  172, // GROUP_MEMBERSHIP_JOIN_APPROVAL_REQUEST_NON_ADMIN_ADD
  173, // COMMUNITY_CHANGE_DESCRIPTION
  177, // PINNED_MESSAGE_IN_CHAT
  183, // EMPTY_SUBGROUP_CREATE
  185, // SUBGROUP_ADMIN_TRIGGERED_AUTO_ADD_RICH
  186, // GROUP_CHANGE_RECENT_HISTORY_SHARING
]);
// 协议编辑探测（第十二轮 C-P0-7）：fetch 历史路径没有
// 编辑语义（仓储只认 raw.edited 更新原行，普通行同 id
// INSERT OR IGNORE 会静默保留旧正文），故 fetch 补入的
// protocolMessage.editedMessage / editedMessage 容器
// 必须在解包提取前识别、落 fail-closed 标记，不得把
// 编辑后正文冒充普通新消息入库。沿与 unwrap 相同的
// 包装链探测（深度上限+环保护）。
// 协议编辑递归提取（第十四轮 C-P0-7）：沿包装链找到
// 实际 protocol 节点，返回原消息 ID 与上游编辑时间；
// 包装内编辑不得退化为编辑事件自身 ID。editedMessage
// 容器形态无 protocol key，原 ID 为 null 由调用方回退
// 外层 key。timestampMs 为 number|Long|string，统一数值化。
export function extractProtocolEditedMessage(rawMessage) {
  const toFiniteNumber = value => {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.trim()) return Number(value);
    if (value && typeof value.toNumber === 'function') {
      return value.toNumber();
    }
    if (value && Number.isFinite(value.low)
      && Number.isFinite(value.high)) {
      return value.high * 4294967296 + (value.low >>> 0);
    }
    return NaN;
  };
  let msg = rawMessage;
  const seen = new Set();
  for (let depth = 0; depth <= 8; depth += 1) {
    if (!msg || typeof msg !== 'object' || seen.has(msg)) return null;
    seen.add(msg);
    if (msg.protocolMessage?.editedMessage) {
      const protocol = msg.protocolMessage;
      const timestampMs = toFiniteNumber(protocol.timestampMs);
      return {
        originalMessageId: protocol.key?.id || null,
        editTimestamp: timestampMs > 0 ? timestampMs : null,
        editedMessage: protocol.editedMessage,
      };
    }
    if (msg.editedMessage?.message) {
      return {
        originalMessageId: null,
        editTimestamp: null,
        editedMessage: msg.editedMessage.message,
      };
    }
    const wrapper = WRAPPER_KEYS.find(key => msg[key]?.message);
    if (!wrapper) return null;
    msg = msg[wrapper].message;
  }
  return null;
}
export function hasProtocolEditedMessage(rawMessage) {
  return extractProtocolEditedMessage(rawMessage) !== null;
}
function unwrapWhatsAppMessage(rawMessage) {
  let msg = rawMessage;
  const seen = new Set();
  for (let depth = 0; depth <= 8; depth += 1) {
    if (!msg || typeof msg !== 'object' || seen.has(msg)) {
      return { msg: null, unrecognized: depth > 0 };
    }
    seen.add(msg);
    if (msg.protocolMessage?.editedMessage) {
      msg = msg.protocolMessage.editedMessage;
      continue;
    }
    const wrapper = WRAPPER_KEYS.find(key => msg[key]?.message);
    if (wrapper) {
      msg = msg[wrapper].message;
      continue;
    }
    return { msg, unrecognized: false };
  }
  return { msg: null, unrecognized: true };
}
// 正文候选字段（第八轮 C-P0-7）：全部非空字段拼接交给
// detector，不只取首个（位置名+地址、商品标题+描述、订单
// 标题+留言、联系人数组全部显示名、发票备注）。字段存在但
// 类型不可解释（对象/数组/布尔等）不是「确为空」——判
// unrecognized 阻塞待人工，绝不冒充 no_text 静默丢弃。
function collectCandidateTexts(msg) {
  const template = msg.templateMessage?.hydratedTemplate
    || msg.templateMessage?.hydratedFourRowTemplate || null;
  const contacts = Array.isArray(msg.contactsArrayMessage?.contacts)
    ? msg.contactsArrayMessage.contacts.map(contact => contact?.displayName)
    : (msg.contactsArrayMessage?.contacts == null ? [] : [{}]);
  const values = [
    msg.conversation,
    msg.extendedTextMessage?.text,
    msg.imageMessage?.caption,
    msg.videoMessage?.caption,
    msg.documentMessage?.caption,
    msg.buttonsMessage?.contentText,
    msg.buttonsMessage?.footerText,
    msg.listMessage?.title,
    msg.listMessage?.description,
    msg.listMessage?.footerText,
    template?.hydratedContentText,
    template?.hydratedFooterText,
    msg.locationMessage?.name,
    msg.locationMessage?.address,
    msg.liveLocationMessage?.caption,
    msg.contactMessage?.displayName,
    ...contacts,
    msg.pollCreationMessage?.name,
    msg.pollCreationMessageV2?.name,
    msg.pollCreationMessageV3?.name,
    ...['pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3']
      .flatMap(key => {
        const options = msg[key]?.options;
        if (options == null) return [];
        // options 存在但非数组：形态不可解释，判 malformed
        // （第九轮 C-P0-7），不静默忽略投票正文。
        if (!Array.isArray(options)) return [{}];
        return options.map(option => option?.optionName);
      }),
    msg.productMessage?.product?.title,
    msg.productMessage?.product?.description,
    msg.orderMessage?.orderTitle,
    msg.orderMessage?.message,
    msg.invoiceMessage?.note,
  ];
  const texts = [];
  for (const value of values) {
    if (value == null) continue;
    if (typeof value === 'string') {
      if (value) texts.push(value);
    } else if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      const decoded = Buffer.from(value).toString('utf8');
      if (decoded) texts.push(decoded);
    } else {
      return { texts: [], malformed: true };
    }
  }
  return { texts, malformed: false };
}
export function classifyWhatsAppTextExtraction(rawMessage) {
  const { msg, unrecognized } = unwrapWhatsAppMessage(rawMessage);
  if (unrecognized || !msg || typeof msg !== 'object') {
    return { status: 'unrecognized', text: '', messageType: 'unrecognizedMessage' };
  }
  const leafKeys = Object.keys(msg).filter(key => msg[key] != null);
  // payloadKeys 定义（第十轮 R10-P1-1）：解包后叶对象全部
  // 非空键，唯一排除伴随元数据 messageContextInfo；
  // senderKeyDistributionMessage 等已知伴随键在闭集内，
  // 与正文并存仍判 text（r10 正例断言）。
  const payloadKeys = leafKeys.filter(key => key !== 'messageContextInfo');
  const messageType = payloadKeys[0] || 'unknown';
  // 已知叶的值须为对象（conversation 为字符串）：形态损坏
  // 无法证明正文字段确为空，判 unrecognized。
  const malformedLeaf = payloadKeys.some(key => (
    key === 'conversation'
      ? typeof msg[key] !== 'string'
        && !Buffer.isBuffer(msg[key]) && !(msg[key] instanceof Uint8Array)
      : typeof msg[key] !== 'object' || Array.isArray(msg[key])));
  const { texts, malformed } = collectCandidateTexts(msg);
  if (malformedLeaf || malformed) {
    return { status: 'unrecognized', text: '', messageType: 'unrecognizedMessage' };
  }
  const text = texts.join('\n');
  // 未知载荷键与已知正文并存（第九轮 C-P0-7）：未知键可能
  // 装载另一段汇报正文，提取不完整不得冒充完整正文放行，
  // 判 unrecognized 阻塞待人工。
  if (payloadKeys.some(key => !KNOWN_WHATSAPP_LEAF_KEYS.has(key))) {
    return { status: 'unrecognized', text: '', messageType: 'unrecognizedMessage' };
  }
  if (text) return { status: 'text', text, messageType };
  if (payloadKeys.length > 0
    && leafKeys.every(key => KNOWN_WHATSAPP_LEAF_KEYS.has(key))) {
    return { status: 'no_text', text: '', messageType };
  }
  return { status: 'unrecognized', text: '', messageType: 'unrecognizedMessage' };
}
// 未识别标记落盘（第八轮 C-P0-7）：标记是异常证据的唯一
// 载体，保存失败不得 catch 后静默继续——重试后仍失败抛
// 带码错误由调用方上抛，整批处理 fail-closed 告警，绝不
// 让未知载荷无声绕过 gate 覆盖检查。
async function saveUnrecognizedMarker(db, row) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await db.saveWhatsAppMessages([row]);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  // 持久阻塞证据（第九轮 C-P0-7）：标记进不了流水库时，
  // 失败本身落 DATA_DIR 本地文件（只记群/时间/不透明行 id，
  // 不记正文），gate 读到同群同窗条目即 messagesUnavailable
  // 阻塞，人工核对后删除该行才解除；不靠日志冒充证据。
  try {
    appendMessageFailureEvidence({
      groupId: row.chatId, timestamp: row.timestamp,
      markerId: row.id, kind: 'unrecognized_marker_save_failed',
    });
  } catch { /* 文件亦不可写时仍上抛，下方错误码告警 */ }
  throw Object.assign(
    new Error(`保存未识别消息标记失败: ${lastError?.message || lastError}`),
    { code: 'UNRECOGNIZED_MARKER_SAVE_FAILED', cause: lastError },
  );
}
// 编辑流水保存失败（第九轮 R9-P1-2）：与标记同口径重试后
// 上抛带码错误，编排器撤销/重应用不执行，流水与记录保持
// 编辑前一致待重试，不静默不一致。
async function saveEditedMessage(db, row) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      // 返回仓储判定（第十轮 R10-P1-2）：旧编辑被仓储拒绝
      // 时 mapper 必须感知并跳过编排器，流水与记录不分叉。
      return await db.saveWhatsAppMessages([row]);
    } catch (error) {
      lastError = error;
    }
  }
  // 编辑保存失败留 gate 可见持久证据（第十轮 R9-P1-2
  // 取严）：不靠调用方重投证明，gate 同群同原业务日阻塞，
  // 人工核对后删行解除。
  try {
    appendMessageFailureEvidence({
      groupId: row.chatId,
      timestamp: row.raw?.originalTimestamp || row.timestamp,
      markerId: row.id, kind: 'edit_message_save_failed',
    });
  } catch { /* 文件亦不可写时仍上抛，下方错误码告警 */ }
  throw Object.assign(
    new Error(`保存编辑消息流水失败: ${lastError?.message || lastError}`),
    { code: 'EDIT_MESSAGE_SAVE_FAILED', cause: lastError },
  );
}
// 普通消息实时入库失败（第十四轮 C-P0-7）：与标记/编辑
// 同口径重试 3 次；仍失败落绑定群+消息业务时间的持久
// 失败证据（同源 message-failure-evidence 文件），gate
// 同群同业务日 messagesUnavailable 阻塞，不得只记日志
// 静默吞掉使流水缺失而 gate 无感知。证据落盘后上抛带码
// 错误，编排器不执行，批内后续消息照常处理。
async function saveOrdinaryMessage(db, row) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await db.saveWhatsAppMessages([row]);
    } catch (error) {
      lastError = error;
    }
  }
  try {
    appendMessageFailureEvidence({
      groupId: row.chatId, timestamp: row.timestamp,
      markerId: row.id, kind: 'message_save_failed',
    });
  } catch { /* 文件亦不可写时仍上抛，下方错误码告警 */ }
  throw Object.assign(
    new Error(`保存消息到数据库失败: ${lastError?.message || lastError}`),
    { code: 'MESSAGE_SAVE_FAILED', cause: lastError },
  );
}
export function extractWhatsAppTextContent(rawMessage) {
  return classifyWhatsAppTextExtraction(rawMessage).text;
}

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
    const batchFailures = [];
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

        // 解包装并提取正文（三分契约见 classifyWhatsAppTextExtraction）。
        const extraction = classifyWhatsAppTextExtraction(message.message);
        const textContent = preferUtf8(extraction.text);

        // 调试：输出原始消息结构（用于排查编码问题）
        if (process.env.DEBUG_MESSAGE_DECODE) {
          console.log('[DEBUG] 原始消息结构:', JSON.stringify(message.message, null, 2));
          if (textContent) {
            console.log('[DEBUG] 文本内容字节:', Buffer.from(textContent, 'utf8').toString('hex'));
          }
        }

        // 系统 stub 事件（第八轮 R8-P1-2、第十轮闭集）：
        // 只有 NO_CONTENT_STUB_TYPES 列明的无内容 stub
        // （群通知等）才证明无载荷可处置；CIPHERTEXT/
        // FUTUREPROOF/UNKNOWN 等有内容不可读或未列明类型
        // 的空载荷无法证明无正文，走 unrecognized 标记
        // 阻塞，不静默丢弃。
        const isSystemStub = NO_CONTENT_STUB_TYPES
          .has(Number(message.messageStubType));
        if (isSystemStub && (!message.message
          || typeof message.message !== 'object'
          || Object.keys(message.message).length === 0)) continue;
        // 真无正文（已知类型正文字段确为空，含撤回 protocol/
        // 投票更新等系统事件）不落流水；未知包装无法证明无
        // 正文，落空正文标记流水由 gate 阻塞待人工处置，
        // 绝不静默丢弃（第七轮 C-P0-7）。标记保存失败上抛
        // fail-closed，不静默继续（第八轮）。
        if (extraction.status === 'no_text') continue;
        if (extraction.status === 'unrecognized') {
          await saveUnrecognizedMarker(db, {
            id: messageKey.id || `unrecognized:${createHash('sha256')
              .update(`${jid}|${senderId}|${message.messageTimestamp || ''}`)
              .digest('hex').slice(0, 16)}`,
            from: senderInfo,
            chatId: jid,
            message: '',
            timestamp: message.messageTimestamp ? parseInt(message.messageTimestamp) * 1000 : Date.now(),
            mentionedUsers: [],
            raw: { messageType: 'unrecognizedMessage' },
          });
          continue;
        }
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
          mentionedUsers,
          raw: { messageType: extraction.messageType }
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

        // 保存到数据库（第十四轮 C-P0-7：重试+持久证据+
        // 上抛，不再 catch 后只记日志静默继续）。
        await saveOrdinaryMessage(db, messageInfo);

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
        // 标记证据落盘失败必须上抛告警（C-P0-7），但不中断
        // 同批后续消息（第九轮）：收集失败、批末统一上抛，
        // 后续正常消息照常落流水，不因一条失败整批丢失。
        if (error?.code === 'UNRECOGNIZED_MARKER_SAVE_FAILED'
          || error?.code === 'MESSAGE_SAVE_FAILED') {
          batchFailures.push(error);
        }
      }
    }
    if (batchFailures.length > 0) throw batchFailures[0];

    // 消息批次处理完毕后，异步持久化 pushName 缓存（利用防抖，不阻塞消息流）
    if (this._pushNameDirty) {
      this._savePushNameCache().catch(e => console.warn('pushName 缓存保存失败:', e.message));
    }
  },

async handleMessageUpdate(updates) {
    const batchFailures = [];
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

        const extraction = classifyWhatsAppTextExtraction(protocolMsg.editedMessage);
        const textContent = extraction.text;
        // 编辑时间语义（第十轮 C-P0-7/R10-P1-2，Baileys
        // process-message MESSAGE_EDIT）：update.update.
        // messageTimestamp = protocolMsg.timestampMs/1000，
        // 是上游编辑时间，不是原消息时间；原业务日只认
        // 原流水行时间戳。timestampMs 优先（毫秒精度），
        // 其次 update.update.messageTimestamp（秒）。
        // timestampMs 类型为 number|Long|null（WAProto），
        // Long 对象 Number() 得 NaN，须经 toNumber 或
        // low/high 组合数值化（第十一轮 R10-P1-2）。
        const toFiniteNumber = value => {
          if (typeof value === 'number') return value;
          if (typeof value === 'string' && value.trim()) {
            return Number(value);
          }
          if (value && typeof value.toNumber === 'function') {
            return value.toNumber();
          }
          if (value && Number.isFinite(value.low)
            && Number.isFinite(value.high)) {
            return value.high * 4294967296
              + (value.low >>> 0);
          }
          return NaN;
        };
        const timestampMs = toFiniteNumber(protocolMsg.timestampMs);
        const messageTimestampSec = toFiniteNumber(
          update.update?.messageTimestamp,
        );
        const editTimestamp = timestampMs > 0
          ? timestampMs
          : (messageTimestampSec > 0
            ? messageTimestampSec * 1000 : null);
        let originalTimestamp = null;
        if (typeof db.getWhatsAppMessages === 'function') {
          const rows = await db.getWhatsAppMessages({
            chatId: jid, fromTimestamp: 0,
          }).catch(() => []);
          originalTimestamp = rows.find(row => row.id === key.id)?.timestamp
            || null;
        }
        // 编辑成未知包装：无法证明新正文，落标记流水阻塞
        // gate 待人工处置，不静默跳过、不误撤旧记录。
        // 编辑成已知无正文类型：正文确已移除，按空文本走
        // 编辑撤销语义。
        if (extraction.status === 'unrecognized') {
          // 每次未知编辑可区分（第九轮 C-P0-7）：标记 id 带
          // 编辑载荷摘要，不同未知编辑各落一行不互相覆盖，
          // 同一未知编辑重放幂等同 id；时间戳绑原流水行
          // 业务日（第十轮：不再误用编辑时间），无原行才
          // 用当前时间。
          const editHash = createHash('sha256')
            .update(JSON.stringify(protocolMsg.editedMessage))
            .digest('hex').slice(0, 16);
          await saveUnrecognizedMarker(db, {
            id: `${key.id}:unrecognized-edit:${editHash}`,
            from: { id: senderId, name: update.pushName || senderId.split('@')[0] },
            chatId: jid,
            message: '',
            timestamp: originalTimestamp || Date.now(),
            mentionedUsers: [],
            raw: {
              messageType: 'unrecognizedMessage', edited: true,
              originalMessageId: key.id, editHash, editTimestamp,
              originalTimestamp,
            },
          });
          continue;
        }

        const messageInfo = {
          id: key.id,
          from: { id: senderId, name: update.pushName || senderId.split('@')[0] },
          chatId: jid,
          chatName: isGroup ? '群组' : '私聊',
          isGroup,
          message: textContent,
          timestamp: Date.now(),
          mentionedUsers: [],
          // 编辑落盘形态（第八轮 R8-P1-1）：raw 带真实类型+
          // edited 标记，仓储按 edited 更新原流水行正文
          // （保留原时间戳/业务日）；已知无正文编辑落空正文
          // +已知类型，gate 判合法元素不整日阻塞，旧记录
          // 由编排器撤销重算。
          raw: {
            messageType: extraction.messageType, edited: true,
            // 编辑身份绑定版本（第十轮 R10-P1-2）：摘要含
            // 上游编辑时间版本，A→B→A 第三次版本不同不
            // 误判重放；同版本同内容重放摘要相同被仓储
            // 拒绝。无上游时间时版本为 noversion，退化为
            // 内容摘要（无法区分改回与重放）；同版本恒定
            // 时后果相同。两者被仓储拒绝且内容与当前流水
            // 不同时，下方落 gate 可见证据（第十一轮
            // R10-P1-2），不静默丢弃。
            editHash: createHash('sha256')
              .update(`${editTimestamp ?? 'noversion'}\n${extraction.messageType}\n${textContent}`)
              .digest('hex').slice(0, 16),
            editTimestamp,
            originalTimestamp,
          },
        };
        const saveResult = await saveEditedMessage(db, messageInfo);
        // 仓储拒绝旧编辑（第十轮 R10-P1-2）：流水保留最新
        // 版本，编排器不得按被拒绝编辑重应用，流水与
        // 记录保持一致。有版本且确为旧编辑/同内容重放的
        // 拒绝不上抛不落证据；无版本或版本与已存相同
        // （上游时间恒定）时拒绝无法区分改回旧文本与
        // 重放，若内容与当前流水不同，落 gate 可见持久
        // 证据阻塞原业务日待人工核对（第十一轮
        // R10-P1-2），绝不静默停在旧版本。
        const rejectedEdit = Array.isArray(saveResult?.rejectedEdits)
          ? saveResult.rejectedEdits.find(item => item.id === key.id)
          : null;
        if (rejectedEdit) {
          const unversionedOrSameVersion = editTimestamp === null
            || rejectedEdit.existingEditTimestamp === editTimestamp;
          if (rejectedEdit.contentDiffers === true
            && unversionedOrSameVersion) {
            try {
              appendMessageFailureEvidence({
                groupId: jid,
                timestamp: originalTimestamp || messageInfo.timestamp,
                markerId: key.id,
                kind: 'edit_rejected_unversioned_content_differs',
              });
            } catch { /* 证据文件不可写时仍跳过编排器 */ }
          }
          refreshConnectionActivity('incoming-message-update-rejected');
          continue;
        }

        try {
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
        } catch (orchestratorError) {
          // 保存成功、编排器失败（第十轮 R9-P1-2）：流水已
          // 更新而记录未撤销，落 gate 可见持久证据并上抛
          // 带码错误，绝不静默不一致。编排器队列异步失败
          // 由 orchestrator catch 同口径落证据。
          try {
            appendMessageFailureEvidence({
              groupId: jid,
              timestamp: originalTimestamp || messageInfo.timestamp,
              markerId: key.id, kind: 'edit_orchestrator_failed',
            });
          } catch { /* 证据文件不可写时仍上抛 */ }
          throw Object.assign(
            new Error(`编辑编排器处理失败: ${orchestratorError?.message || orchestratorError}`),
            { code: 'EDIT_ORCHESTRATOR_FAILED', cause: orchestratorError },
          );
        }
        refreshConnectionActivity('incoming-message-update');
      } catch (error) {
        console.error('处理编辑消息时出错', error);
        // 标记/编辑流水保存失败上抛且不丢同批后续编辑
        // （第九轮 C-P0-7/R9-P1-2）：收集后批末统一上抛。
        if (error?.code === 'UNRECOGNIZED_MARKER_SAVE_FAILED'
          || error?.code === 'EDIT_MESSAGE_SAVE_FAILED'
          || error?.code === 'EDIT_ORCHESTRATOR_FAILED') {
          batchFailures.push(error);
        }
      }
    }
    if (batchFailures.length > 0) throw batchFailures[0];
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
