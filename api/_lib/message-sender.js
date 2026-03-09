/* eslint-disable no-undef */
// 统一的消息发送入口：解析 @mentions + 复用增强服务 + 自动连接 + 发送
import {
  ensureConnected,
  refreshConnectionActivity,
  releaseConnection,
} from '../../backend/services/whatsapp/connection-enhanced.js';

// 将文本中的 @用户名 替换为 @waid，并生成 mentions 数组
async function resolveMentionsAndText(service, groupId, text) {
  const mentionRegex = /@([^\s\n]+)/g;
  const mentions = text.match(mentionRegex) || [];
  const mentionedJids = [];
  let processed = text;

  // 优先用增强服务维护的用户名/JID映射，其次用群成员匹配
  const group = service.groupChats?.get(groupId);

  for (const raw of mentions) {
    const username = raw.substring(1);
    let jid = service.usernameToJidMap?.get(username);
    if (!jid && group?.participants) {
      const p = group.participants.find((m) => m.name === username);
      if (p) jid = p.id;
    }
    if (jid) {
      mentionedJids.push(jid);
      const waid = jid.split('@')[0];
      processed = processed.replace(raw, `@${waid}`);
    }
  }
  return { text: processed, mentionedJids };
}

export async function sendText(to, message) {
  const leaseReason = 'send-text';
  const service = await ensureConnected(false, { reason: leaseReason });

  try {
    if (!service.isConnected()) {
      const state = typeof service.getConnectionStatus === 'function'
        ? service.getConnectionStatus()
        : null;
      const phase = state?.phase || 'disconnected';

      const err = new Error(`WhatsApp not ready_for_send (phase=${phase})`);
      err.code = 'WHATSAPP_NOT_READY_FOR_SEND';
      err.phase = phase;
      throw err;
    }

    const { text, mentionedJids } = await resolveMentionsAndText(service, to, message);
    const result = await service.sendMessage(to, text, 3, 60000, mentionedJids);
    refreshConnectionActivity('send-text-success');
    return result;
  } finally {
    releaseConnection(leaseReason);
  }
}

export default { sendText };
