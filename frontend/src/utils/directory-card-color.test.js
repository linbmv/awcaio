import { describe, test, expect } from 'vitest'
import {
  DIRECTORY_CARD_COLORS,
  resolveDirectoryCardColor,
  directoryCardColorLabel,
  directoryCardSortWeight,
  sortContactsByDirectoryColor
} from './directory-card-color'

describe('resolveDirectoryCardColor 优先级裁定', () => {
  test('归回天家 → 黑（最高优先级）', () => {
    const c = { churchStatus: 'deceased', baptized: true, decided: true, faithCategory: 'believer' }
    expect(resolveDirectoryCardColor(c)).toBe(DIRECTORY_CARD_COLORS.BLACK)
  })

  test('离开聚会 → 红（覆盖受浸/决志/福音状态）', () => {
    const c = { churchStatus: 'left', baptized: true }
    expect(resolveDirectoryCardColor(c)).toBe(DIRECTORY_CARD_COLORS.RED)
  })

  test('受浸 + 仍在聚会 → 绿', () => {
    expect(resolveDirectoryCardColor({ churchStatus: 'in_church', baptized: true })).toBe(DIRECTORY_CARD_COLORS.GREEN)
    expect(resolveDirectoryCardColor({ baptized: true })).toBe(DIRECTORY_CARD_COLORS.GREEN)
  })

  test('决志但未受浸 → 浅紫', () => {
    expect(resolveDirectoryCardColor({ decided: true, baptized: false })).toBe(DIRECTORY_CARD_COLORS.PURPLE)
    expect(resolveDirectoryCardColor({ decided: true })).toBe(DIRECTORY_CARD_COLORS.PURPLE)
  })

  test('福音朋友 → 黄', () => {
    expect(resolveDirectoryCardColor({ faithCategory: 'gospel_friend' })).toBe(DIRECTORY_CARD_COLORS.YELLOW)
  })

  test('信息不足 → 灰', () => {
    expect(resolveDirectoryCardColor({})).toBe(DIRECTORY_CARD_COLORS.GRAY)
    expect(resolveDirectoryCardColor({ faithCategory: 'unknown' })).toBe(DIRECTORY_CARD_COLORS.GRAY)
  })

  test('null/undefined 输入安全兜底', () => {
    expect(resolveDirectoryCardColor()).toBe(DIRECTORY_CARD_COLORS.GRAY)
    expect(resolveDirectoryCardColor(null)).toBe(DIRECTORY_CARD_COLORS.GRAY)
  })
})

describe('directoryCardColorLabel', () => {
  test('每种颜色都有可读中文标签', () => {
    expect(directoryCardColorLabel(DIRECTORY_CARD_COLORS.GREEN)).toBe('受浸会众')
    expect(directoryCardColorLabel(DIRECTORY_CARD_COLORS.PURPLE)).toBe('决志未受浸')
    expect(directoryCardColorLabel(DIRECTORY_CARD_COLORS.YELLOW)).toBe('福音朋友')
    expect(directoryCardColorLabel(DIRECTORY_CARD_COLORS.GRAY)).toBe('待补充')
    expect(directoryCardColorLabel(DIRECTORY_CARD_COLORS.RED)).toBe('离开聚会')
    expect(directoryCardColorLabel(DIRECTORY_CARD_COLORS.BLACK)).toBe('归回天家')
  })

  test('未知颜色兜底为待补充', () => {
    expect(directoryCardColorLabel('unknown')).toBe('待补充')
  })
})

describe('sortContactsByDirectoryColor 用户偏好顺序：绿 > 浅紫 > 黄 > 灰 > 红 > 黑', () => {
  test('严格按权重排序', () => {
    const list = [
      { id: '1', displayName: '黑', churchStatus: 'deceased' },
      { id: '2', displayName: '红', churchStatus: 'left' },
      { id: '3', displayName: '灰' },
      { id: '4', displayName: '黄', faithCategory: 'gospel_friend' },
      { id: '5', displayName: '紫', decided: true },
      { id: '6', displayName: '绿', baptized: true }
    ]
    const sorted = sortContactsByDirectoryColor(list)
    expect(sorted.map(c => c.displayName)).toEqual(['绿', '紫', '黄', '灰', '红', '黑'])
  })

  test('同色组内按 displayName 中文升序', () => {
    const list = [
      { id: 'a', displayName: '王伟', baptized: true },
      { id: 'b', displayName: '陈晨', baptized: true },
      { id: 'c', displayName: '赵磊', baptized: true }
    ]
    const sorted = sortContactsByDirectoryColor(list)
    expect(sorted.map(c => c.displayName)).toEqual(['陈晨', '王伟', '赵磊'])
  })

  test('不修改原数组', () => {
    const list = [
      { id: '1', displayName: '黑', churchStatus: 'deceased' },
      { id: '2', displayName: '绿', baptized: true }
    ]
    const original = [...list]
    sortContactsByDirectoryColor(list)
    expect(list).toEqual(original)
  })

  test('空数组安全', () => {
    expect(sortContactsByDirectoryColor([])).toEqual([])
    expect(sortContactsByDirectoryColor()).toEqual([])
  })
})

describe('directoryCardSortWeight', () => {
  test('未知颜色权重为最大值（排到末尾）', () => {
    expect(directoryCardSortWeight('unknown')).toBe(Number.MAX_SAFE_INTEGER)
  })

  test('已知颜色权重严格递增', () => {
    const weights = [
      DIRECTORY_CARD_COLORS.GREEN,
      DIRECTORY_CARD_COLORS.PURPLE,
      DIRECTORY_CARD_COLORS.YELLOW,
      DIRECTORY_CARD_COLORS.GRAY,
      DIRECTORY_CARD_COLORS.RED,
      DIRECTORY_CARD_COLORS.BLACK
    ].map(directoryCardSortWeight)
    for (let i = 1; i < weights.length; i++) {
      expect(weights[i]).toBeGreaterThan(weights[i - 1])
    }
  })
})
