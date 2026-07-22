import { describe, expect, test } from 'vitest'
import {
  buildDevotionalImportPayload,
  buildStatisticsChannelPayload,
  normalizeDevotionalBookKey,
  resolvePreferredGroupId
} from './api'

describe('resolvePreferredGroupId', () => {
  test('优先返回监控群组中的第一个群组', () => {
    expect(resolvePreferredGroupId({
      monitoredGroups: ['group-1@g.us', 'group-2@g.us']
    }, 'fallback@g.us')).toBe('group-1@g.us')
  })

  test('监控群组为空时回退到备用群组', () => {
    expect(resolvePreferredGroupId({ monitoredGroups: [] }, 'fallback@g.us')).toBe('fallback@g.us')
  })

  test('无可用群组时返回空字符串', () => {
    expect(resolvePreferredGroupId({}, '')).toBe('')
  })
})


describe('buildStatisticsChannelPayload', () => {
  test('builds official statistics payload without customStats', () => {
    const payload = buildStatisticsChannelPayload(' g@g.us ')

    expect(payload).toEqual({ groupId: 'g@g.us' })
    expect(payload).not.toHaveProperty('customStats')
  })
})

describe('normalizeDevotionalBookKey', () => {
  test('合法 key 去空白并转为小写，非法字符不再被清洗成另一 key', () => {
    expect(normalizeDevotionalBookKey(' KuangYe-2026 ')).toBe('kuangye-2026')
    expect(normalizeDevotionalBookKey(' KuangYe@2026 ')).toBe('')
    expect(normalizeDevotionalBookKey('../kuangye')).toBe('')
  })

  test('空值返回空字符串', () => {
    expect(normalizeDevotionalBookKey('')).toBe('')
  })
})

describe('buildDevotionalImportPayload', () => {
  test('接收文本导入并携带可选元信息', () => {
    expect(buildDevotionalImportPayload({
      bookKey: ' KuangYe ',
      text: '3月11日\n今日内容',
      overwrite: true,
      defaultYear: 2026,
      name: '荒漠甘泉',
      author: '考门夫人',
      emoji: 'book',
      citationTitle: '荒漠甘泉',
      honorific: '姐妹',
      file: 'kuangye-calendar.json',
      note: '导入测试',
      deliveryLanguage: 'bilingual'
    })).toEqual({
      bookKey: 'kuangye',
      text: '3月11日\n今日内容',
      overwrite: true,
      defaultYear: 2026,
      name: '荒漠甘泉',
      author: '考门夫人',
      emoji: 'book',
      citationTitle: '荒漠甘泉',
      honorific: '姐妹',
      file: 'kuangye-calendar.json',
      note: '导入测试',
      deliveryLanguage: 'bilingual'
    })
  })

  test('传入 data 时优先使用 data', () => {
    const data = [{ date: '2026-03-11', content: '内容A' }]

    expect(buildDevotionalImportPayload({
      bookKey: 'kuangye',
      data,
      text: '不会使用'
    })).toEqual({
      bookKey: 'kuangye',
      overwrite: false,
      data
    })
  })

  test('缺少 bookKey 时抛错', () => {
    expect(() => buildDevotionalImportPayload({
      text: '3月11日\n今日内容'
    })).toThrow('bookKey 必须是长度不超过 64 的安全标识符')
  })

  test('缺少导入内容时抛错', () => {
    expect(() => buildDevotionalImportPayload({
      bookKey: 'kuangye'
    })).toThrow('请提供导入内容')
  })

  test('拒绝字符串年份、非布尔 overwrite 与不安全文件名', () => {
    expect(() => buildDevotionalImportPayload({
      bookKey: 'kuangye',
      text: '正文',
      defaultYear: '2026'
    })).toThrow('defaultYear')
    expect(() => buildDevotionalImportPayload({
      bookKey: 'kuangye',
      text: '正文',
      overwrite: 'true'
    })).toThrow('overwrite')
    expect(() => buildDevotionalImportPayload({
      bookKey: 'kuangye',
      text: '正文',
      file: 'saint-calendar.json'
    })).toThrow('file')
    expect(() => buildDevotionalImportPayload({
      bookKey: 'kuangye',
      text: '正文',
      file: 'kuangye.v2-calendar.json'
    })).toThrow('file')
    expect(() => buildDevotionalImportPayload({
      bookKey: 'kuangye',
      text: '正文',
      deliveryLanguage: 'mixed'
    })).toThrow('deliveryLanguage')
  })
})
