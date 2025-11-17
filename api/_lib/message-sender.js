/* eslint-disable no-undef */
// 统一的消息发送入口：解析 @mentions + 复用增强服务 + 自动连接 + 发送
import enhancedWhatsAppService from '../whatsapp-enhanced.js';

// 将文本中的 @用户名 替换为 @waid，并生成 mentions 数组
async function resolveMentionsAndText(groupId, text) {
  const mentionRegex = /@([^\s\n]+)/g;
  const mentions = text.match(mentionRegex) || [];
  const mentionedJids = [];
  let processed = text;

  // 优先用增强服务维护的用户名/JID映射，其次用群成员匹配
  const group = enhancedWhatsAppService.groupChats?.get(groupId);

  for (const raw of mentions) {
    const username = raw.substring(1);
    let jid = enhancedWhatsAppService.usernameToJidMap?.get(username);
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
  // 自动连接增强服务（内部带队列、重试、keepAlive）
  if (!enhancedWhatsAppService.isConnected()) {
    await enhancedWhatsAppService.connect();
  }
  const { text, mentionedJids } = await resolveMentionsAndText(to, message);
  return enhancedWhatsAppService.sendMessage(to, text, 3, 60000, mentionedJids);
}

export default { sendText };
