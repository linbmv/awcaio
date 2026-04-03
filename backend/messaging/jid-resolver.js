// JID/LID 格式转换工具
// 提供 WhatsApp JID 规范化、电话号码格式化、LID 判断等纯函数

export function normalizeJid(input) {
  if (!input) return null
  const v = String(input).trim()
  if (v.includes('@g.us') || v.includes('@s.whatsapp.net') || v.includes('@lid')) return v
  const digits = v.replace(/\D/g, '')
  return digits ? `${digits}@s.whatsapp.net` : null
}

export function formatPhoneNumber(phoneNumber) {
  const v = String(phoneNumber || '').trim()
  if (!v) throw new Error('Invalid recipient')
  if (v.includes('@')) return v
  const cleanNumber = v.replace(/\D/g, '')
  if (!cleanNumber) throw new Error('Invalid recipient')
  const withCc = cleanNumber.startsWith('0')
    ? cleanNumber.replace(/^0/, '86')
    : cleanNumber
  return `${withCc}@s.whatsapp.net`
}

export function normalizePhoneForMapping(input) {
  if (!input) return null
  const digits = String(input).replace(/\D/g, '')
  return digits || null
}

export function isLidFormat(jid) {
  return Boolean(jid && String(jid).includes('@lid'))
}

export function extractTextMentions(text) {
  const mentions = []
  const mentionRegex = /@([^\s\n\r]+)/g
  let match
  while ((match = mentionRegex.exec(text)) !== null) {
    mentions.push({
      type: 'text',
      username: match[1],
      originalText: match[0],
    })
  }
  return mentions
}
