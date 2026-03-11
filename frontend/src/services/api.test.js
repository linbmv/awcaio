import { describe, expect, test } from 'vitest'
import { resolvePreferredGroupId } from './api'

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
