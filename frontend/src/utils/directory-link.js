/**
 * 名册卡片电话与地址的链接化辅助。
 *
 * 移动端策略：
 * - tel: 协议在 iOS / Android / 桌面浏览器都会触发拨号或弹出确认
 * - 地址跳地图按平台拆分：
 *   · iOS（含 iPadOS）：https://maps.apple.com/?q=... — Safari 自动跳 Apple Maps app；
 *     桌面 Safari 打开 maps.apple.com 页面
 *   · 其他平台：https://www.google.com/maps/search/?api=1&query=... — Android Chrome
 *     自动跳 Google Maps app；桌面浏览器打开 Google Maps 网页
 *
 * 之前统一用 Google Maps 通用 URL，在 iOS Safari 上不会跳到 Apple Maps，仅显示
 * maps.google.com 网页（且在中国大陆环境下页面无法加载），因此需要平台分流。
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

export function isIosPlatform(userAgent = '', platform = '', maxTouchPoints = 0) {
  const ua = String(userAgent || '')
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  // iPadOS 13+ 默认伪装成桌面 Mac UA，但 platform 仍为 MacIntel 且支持多点触控
  if (/Mac/i.test(platform) && Number(maxTouchPoints) > 1) return true
  return false
}

function detectIosFromGlobals() {
  if (typeof navigator === 'undefined') return false
  return isIosPlatform(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)
}

export function mapHref(address, options = {}) {
  const trimmed = String(address ?? '').trim()
  if (!trimmed) return ''
  const encoded = encodeURIComponent(trimmed)
  const ios = typeof options.ios === 'boolean' ? options.ios : detectIosFromGlobals()
  if (ios) return `https://maps.apple.com/?q=${encoded}`
  return `https://www.google.com/maps/search/?api=1&query=${encoded}`
}

export default { phoneHref, mapHref, isIosPlatform }
