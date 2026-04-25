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
  test('移除非法字符并转为小写', () => {
    expect(normalizeDevotionalBookKey(' KuangYe@2026 ')).toBe('kuangye2026')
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
      defaultYear: '2026',
      name: '荒漠甘泉',
      author: '考门夫人',
      emoji: 'book',
      suffix: '每日默想',
      file: 'kuangye-calendar.json',
      note: '导入测试'
    })).toEqual({
      bookKey: 'kuangye',
      text: '3月11日\n今日内容',
      overwrite: true,
      defaultYear: 2026,
      name: '荒漠甘泉',
      author: '考门夫人',
      emoji: 'book',
      suffix: '每日默想',
      file: 'kuangye-calendar.json',
      note: '导入测试'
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
    })).toThrow('bookKey 不能为空')
  })

  test('缺少导入内容时抛错', () => {
    expect(() => buildDevotionalImportPayload({
      bookKey: 'kuangye'
    })).toThrow('请提供导入内容')
  })
})
