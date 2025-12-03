// backend/utils/jid-converter.js
// WhatsApp JID 格式转换工具

/**
 * 将电话号码转换为 @s.whatsapp.net 格式
 * @param {string} phone - 电话号码（可以包含 + 或其他字符）
 * @returns {string} - JID 格式
 */
export function phoneToJid(phone) {
  if (!phone) return null;

  // 如果已经是 JID 格式，直接返回
  if (phone.includes('@')) return phone;

  // 提取纯数字
  const digits = phone.replace(/\D/g, '');
  if (!digits) return null;

  return `${digits}@s.whatsapp.net`;
}

/**
 * 从 JID 提取电话号码
 * @param {string} jid - WhatsApp JID
 * @returns {string} - 电话号码
 */
export function jidToPhone(jid) {
  if (!jid) return null;

  // 提取 @ 之前的部分
  const phone = jid.split('@')[0];
  return phone;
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
 * 检查是否为电话号码格式
 * @param {string} jid - WhatsApp JID
 * @returns {boolean}
 */
export function isPhoneFormat(jid) {
  return jid && (jid.includes('@s.whatsapp.net') || jid.includes('@c.us'));
}

/**
 * 尝试将 LID 转换为电话号码格式（需要联系人映射）
 * @param {string} lid - LID 格式的 JID
 * @param {Map} contactMap - 联系人映射表 (lid -> phone)
 * @returns {string|null} - 电话号码格式的 JID，如果找不到则返回 null
 */
export function lidToPhoneJid(lid, contactMap) {
  if (!lid || !isLidFormat(lid)) return null;
  if (!contactMap || !contactMap.has(lid)) return null;

  return contactMap.get(lid);
}

/**
 * 规范化 JID（统一格式）
 * @param {string} jid - 任意格式的 JID
 * @returns {string} - 规范化后的 JID
 */
export function normalizeJid(jid) {
  if (!jid) return null;

  // 如果是纯数字，转换为 @s.whatsapp.net 格式
  if (/^\d+$/.test(jid)) {
    return `${jid}@s.whatsapp.net`;
  }

  // 已经是 JID 格式，直接返回
  return jid;
}

/**
 * 批量转换 JID
 * @param {string[]} jids - JID 数组
 * @param {Function} converter - 转换函数
 * @returns {string[]} - 转换后的 JID 数组
 */
export function batchConvert(jids, converter) {
  if (!Array.isArray(jids)) return [];
  return jids.map(jid => converter(jid)).filter(Boolean);
}
