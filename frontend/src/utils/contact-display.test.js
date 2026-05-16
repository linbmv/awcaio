import { describe, expect, test } from 'vitest'
import { avatarColor, avatarInitial, bestName, isNumericName } from './contact-display'

describe('contact-display', () => {
  test('数字显示名会优先使用 pushName', () => {
    expect(bestName({ displayName: '123456', pushName: '林宏' })).toBe('林宏')
  })

  test('无有效姓名时使用占位符', () => {
    expect(bestName({})).toBe('-')
    expect(avatarInitial({})).toBe('?')
  })

  test('头像首字母和颜色保持稳定', () => {
    const contact = { id: 'contact-1', displayName: 'alice' }
    expect(isNumericName('12345')).toBe(true)
    expect(avatarInitial(contact)).toBe('A')
    expect(avatarColor(contact)).toBe(avatarColor(contact))
  })
})
