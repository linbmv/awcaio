import { describe, test, expect } from 'vitest'
import { phoneHref, mapHref, isIosPlatform } from './directory-link'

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
