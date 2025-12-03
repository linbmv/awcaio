// frontend/src/utils/jid-formatter.js
// WhatsApp JID 格式化工具

/**
 * 格式化 JID 用于显示
 * @param {string} jid - WhatsApp JID
 * @param {string} phone - 电话号码（可选）
 * @returns {string} - 格式化后的显示文本
 */
export function formatJidForDisplay(jid, phone = null) {
  if (!jid) return '';

  // 如果提供了电话号码，优先显示
  if (phone) {
    return phone;
  }

  // 如果是 @lid 格式，提取数字部分
  if (jid.includes('@lid')) {
    const digits = jid.split('@')[0];
    return `${digits} (LID)`;
  }

  // 如果是电话号码格式，提取号码
  if (jid.includes('@s.whatsapp.net') || jid.includes('@c.us')) {
    return jid.split('@')[0];
  }

  // 群组格式
  if (jid.includes('@g.us')) {
    return jid.split('@')[0];
  }

  // 其他格式，直接返回
  return jid;
}

/**
 * 检查是否为 LID 格式
 * @param {string} jid - WhatsApp JID
 * @returns {boolean}
 */
export function isLidFormat(jid) {
  return jid && jid.includes('@lid');
}

/**
 * 从 JID 提取电话号码
 * @param {string} jid - WhatsApp JID
 * @returns {string|null} - 电话号码或 null
 */
export function extractPhone(jid) {
  if (!jid) return null;

  // LID 格式无法直接提取电话号码
  if (isLidFormat(jid)) return null;

  // 提取 @ 之前的部分
  return jid.split('@')[0];
}
