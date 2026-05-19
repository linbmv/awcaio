/**
 * 名册卡片电话与地址的链接化辅助。
 *
 * 移动端策略：
 * - tel: 协议在 iOS / Android / 桌面浏览器都会触发拨号或弹出确认
 * - https://www.google.com/maps/search/?api=1&query=... 在 iOS Safari 自动跳 Apple Maps 或
 *   用户默认地图 app；Android Chrome 自动跳 Google Maps app；桌面浏览器打开网页
 */

export function phoneHref(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''

  // 保留前导 + 与所有数字，丢弃空格 / 括号 / 横线 / 中间的 +
  const hasPlus = raw.startsWith('+')
  const digits = raw.replace(/\D+/g, '')
  if (!digits) return ''
  return `tel:${hasPlus ? '+' : ''}${digits}`
}

export function mapHref(address) {
  const trimmed = String(address ?? '').trim()
  if (!trimmed) return ''
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(trimmed)}`
}

export default { phoneHref, mapHref }
