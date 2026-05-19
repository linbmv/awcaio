import { describe, test, expect } from 'vitest'
import { phoneHref, mapHref } from './directory-link'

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

describe('mapHref', () => {
  test('中文地址 URL 编码', () => {
    const href = mapHref('上海市浦东新区世纪大道 100 号')
    expect(href.startsWith('https://www.google.com/maps/search/?api=1&query=')).toBe(true)
    expect(decodeURIComponent(href.split('query=')[1])).toBe('上海市浦东新区世纪大道 100 号')
  })

  test('英文地址 URL 编码', () => {
    expect(mapHref('1600 Amphitheatre Pkwy, Mountain View, CA'))
      .toBe('https://www.google.com/maps/search/?api=1&query=1600%20Amphitheatre%20Pkwy%2C%20Mountain%20View%2C%20CA')
  })

  test('空值或纯空白返回空串', () => {
    expect(mapHref('')).toBe('')
    expect(mapHref('  ')).toBe('')
    expect(mapHref(null)).toBe('')
    expect(mapHref(undefined)).toBe('')
  })
})
