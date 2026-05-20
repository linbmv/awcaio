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
 *
 * 电话展示策略：
 * - WhatsApp 后端存的是 E.164 不带 +（如 "6583388520"），直接展示用户难以辨认；
 * - 用 libphonenumber-js 解析后按各国分组规则格式化为「+65 8338 8520」；
 * - 解析失败（残缺号、奇怪格式）原样回退，避免吞没数据；
 * - 拨号 href 仍走 phoneHref，tel: 协议接受紧凑数字，不受展示格式影响。
 */

import { parsePhoneNumberFromString } from 'libphonenumber-js/min'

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

/**
 * 将后端存储的电话号码格式化为「+国家码 本地号码」展示形式。
 *
 * 输入约定：
 * - WhatsApp 字段：E.164 不带 + 的紧凑数字（如 "6583388520"），传 assumeE164: true；
 * - 住宅电话：可能是本地号或带 +，若无 + 不应强加（11 位国内手机会被误判 +1 NANP）。
 *
 * 解析优先级：
 * 1. 带 + → 直接按国际号解析；
 * 2. defaultCountry → 优先按本地号码解析。必须先于 E.164，否则 8 位 SG 号
 *    "98318641" 会被 assumeE164 强行解读成 "+98 318641"（libphonenumber 对短
 *    Iran 号 isValid 偏宽，结果错配为伊朗），失去走 SG 兜底的机会；
 * 3. assumeE164 → 仍解析不出时按 E.164 尝试 +<digits>（10+ 位带国家码的号码）。
 *
 * 选项：
 * - strict: true → 解析失败返回空串（调用方据此回退或隐藏字段，避免显示
 *   形似 LID 的 15 位长数字等噪声）；默认 false → 原样返回原始字符串。
 */
export function formatInternationalPhone(value, options = {}) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const { assumeE164 = false, strict = false, defaultCountry = null } = options
  const hasPlus = raw.startsWith('+')
  const digits = raw.replace(/\D+/g, '')
  if (!digits) return strict ? '' : raw

  if (hasPlus) {
    const parsed = parsePhoneNumberFromString(`+${digits}`)
    if (parsed && parsed.isValid()) return parsed.formatInternational()
    return strict ? '' : raw
  }

  if (defaultCountry) {
    const parsed = parsePhoneNumberFromString(digits, defaultCountry)
    if (parsed && parsed.isValid()) return parsed.formatInternational()
  }

  if (assumeE164) {
    const parsed = parsePhoneNumberFromString(`+${digits}`)
    if (parsed && parsed.isValid()) return parsed.formatInternational()
  }

  return strict ? '' : raw
}

export default { phoneHref, mapHref, isIosPlatform, formatInternationalPhone }
