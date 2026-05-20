import { describe, test, expect } from 'vitest'
import { phoneHref, mapHref, isIosPlatform, formatInternationalPhone } from './directory-link'

describe('phoneHref', () => {
  test('国内号码无 + 前缀', () => {
    expect(phoneHref('13812345678')).toBe('tel:13812345678')
  })

  test('国际号码保留 +', () => {
    expect(phoneHref('+86 138 1234 5678')).toBe('tel:+8613812345678')
  })

  test('剥离括号、横线、空格', () => {
    expect(phoneHref('(021) 5555-1234')).toBe('tel:02155551234')
    expect(phoneHref('021-5555 1234')).toBe('tel:02155551234')
  })

  test('仅前导 + 保留，中间 + 丢弃', () => {
    expect(phoneHref('+86+138')).toBe('tel:+86138')
  })

  test('空值或纯空白返回空串', () => {
    expect(phoneHref('')).toBe('')
    expect(phoneHref('   ')).toBe('')
    expect(phoneHref(null)).toBe('')
    expect(phoneHref(undefined)).toBe('')
  })

  test('无任何数字返回空串（避免 tel: 空 href）', () => {
    expect(phoneHref('+++')).toBe('')
    expect(phoneHref('abc')).toBe('')
  })
})

describe('isIosPlatform', () => {
  test('iPhone UA 命中', () => {
    expect(isIosPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 'iPhone', 5)).toBe(true)
  })

  test('iPad 老版 UA 命中', () => {
    expect(isIosPlatform('Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)', 'iPad', 5)).toBe(true)
  })

  test('iPadOS 桌面伪装：platform MacIntel + 多触点视为 iOS', () => {
    expect(isIosPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 13_0)', 'MacIntel', 5)).toBe(true)
  })

  test('真桌面 Mac：MacIntel + 无触控不算 iOS', () => {
    expect(isIosPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 13_0)', 'MacIntel', 0)).toBe(false)
  })

  test('Android UA 不命中', () => {
    expect(isIosPlatform('Mozilla/5.0 (Linux; Android 13; Pixel 7)', 'Linux armv8l', 5)).toBe(false)
  })

  test('Windows UA 不命中', () => {
    expect(isIosPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32', 0)).toBe(false)
  })
})

describe('mapHref', () => {
  test('iOS 平台显式参数：跳 Apple Maps', () => {
    expect(mapHref('上海市浦东新区世纪大道 100 号', { ios: true }))
      .toBe(`https://maps.apple.com/?q=${encodeURIComponent('上海市浦东新区世纪大道 100 号')}`)
  })

  test('非 iOS 平台显式参数：跳 Google Maps', () => {
    expect(mapHref('1600 Amphitheatre Pkwy, Mountain View, CA', { ios: false }))
      .toBe('https://www.google.com/maps/search/?api=1&query=1600%20Amphitheatre%20Pkwy%2C%20Mountain%20View%2C%20CA')
  })

  test('中文地址 URL 编码（默认走 Google Maps，因为测试环境 navigator 非 iOS）', () => {
    const href = mapHref('上海市浦东新区世纪大道 100 号')
    expect(href.startsWith('https://www.google.com/maps/search/?api=1&query=')
      || href.startsWith('https://maps.apple.com/?q=')).toBe(true)
    const queryKey = href.includes('maps.apple.com') ? 'q=' : 'query='
    expect(decodeURIComponent(href.split(queryKey)[1])).toBe('上海市浦东新区世纪大道 100 号')
  })

  test('空值或纯空白返回空串', () => {
    expect(mapHref('')).toBe('')
    expect(mapHref('  ')).toBe('')
    expect(mapHref(null)).toBe('')
    expect(mapHref(undefined)).toBe('')
  })
})

describe('formatInternationalPhone', () => {
  test('带 + 的国际号码按国家分组格式化', () => {
    expect(formatInternationalPhone('+6583388520')).toBe('+65 8338 8520')
    expect(formatInternationalPhone('+8613812345678')).toBe('+86 138 1234 5678')
    expect(formatInternationalPhone('+14155552671')).toBe('+1 415 555 2671')
  })

  test('assumeE164: 无 + 的紧凑数字补 + 后格式化（WhatsApp 字段场景）', () => {
    expect(formatInternationalPhone('6583388520', { assumeE164: true })).toBe('+65 8338 8520')
    expect(formatInternationalPhone('8613812345678', { assumeE164: true })).toBe('+86 138 1234 5678')
    expect(formatInternationalPhone('60123456789', { assumeE164: true })).toBe('+60 12 345 6789')
  })

  test('默认不假设 E.164：本地号码无 + 时原样返回（避免 +1 NANP 误判）', () => {
    expect(formatInternationalPhone('13812345678')).toBe('13812345678')
    expect(formatInternationalPhone('021-5555 1234')).toBe('021-5555 1234')
  })

  test('解析失败时原样返回', () => {
    expect(formatInternationalPhone('+123', { assumeE164: true })).toBe('+123')
    expect(formatInternationalPhone('abc')).toBe('abc')
  })

  test('strict: 解析失败返回空串（用于 LID 残留兜底）', () => {
    expect(formatInternationalPhone('166210989748453', { assumeE164: true, strict: true })).toBe('')
    expect(formatInternationalPhone('240870607556751', { assumeE164: true, strict: true })).toBe('')
    expect(formatInternationalPhone('abc', { strict: true })).toBe('')
    expect(formatInternationalPhone('+123', { strict: true })).toBe('')
  })

  test('strict: 有效号码仍正常返回', () => {
    expect(formatInternationalPhone('6583388520', { assumeE164: true, strict: true })).toBe('+65 8338 8520')
    expect(formatInternationalPhone('+8613812345678', { strict: true })).toBe('+86 138 1234 5678')
  })

  test('defaultCountry: 本地号码按指定国家解析（SG 8 位号码场景）', () => {
    expect(formatInternationalPhone('98999895', { defaultCountry: 'SG' })).toBe('+65 9899 9895')
    expect(formatInternationalPhone('91271620', { defaultCountry: 'SG' })).toBe('+65 9127 1620')
    expect(formatInternationalPhone('98999895', { assumeE164: true, defaultCountry: 'SG', strict: true })).toBe('+65 9899 9895')
  })

  test('defaultCountry 必须优先于 assumeE164，避免短号被误判为 Iran 等区号', () => {
    // 8 位 SG 号 98318641 若先走 assumeE164 → +98318641 会被 libphonenumber 错配为伊朗
    expect(formatInternationalPhone('98318641', { assumeE164: true, defaultCountry: 'SG' })).toBe('+65 9831 8641')
    expect(formatInternationalPhone('98180545', { assumeE164: true, defaultCountry: 'SG', strict: true })).toBe('+65 9818 0545')
    expect(formatInternationalPhone('98269232', { assumeE164: true, defaultCountry: 'SG' })).toBe('+65 9826 9232')
  })

  test('defaultCountry: 带国家码的号码仍按 E.164 解析（不被 defaultCountry 干扰）', () => {
    expect(formatInternationalPhone('6598999895', { assumeE164: true, defaultCountry: 'SG' })).toBe('+65 9899 9895')
    expect(formatInternationalPhone('+8613812345678', { defaultCountry: 'SG' })).toBe('+86 138 1234 5678')
  })

  test('空值返回空串', () => {
    expect(formatInternationalPhone('')).toBe('')
    expect(formatInternationalPhone('   ')).toBe('')
    expect(formatInternationalPhone(null)).toBe('')
    expect(formatInternationalPhone(undefined)).toBe('')
  })
})
