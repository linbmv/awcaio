import { describe, expect, test } from 'vitest'
import {
  resolveBroadcastGroupRecipients,
  resolveMessageRecipients,
  validateScheduleTemplate,
} from './use-message-sender'

describe('resolveBroadcastGroupRecipients', () => {
  test('返回指定共享广播群组成员', () => {
    const recipients = resolveBroadcastGroupRecipients('daily', {
      daily: ['group-1@g.us', 'group-2@g.us']
    })

    expect(recipients).toEqual(['group-1@g.us', 'group-2@g.us'])
  })

  test('缺少共享广播群组时返回空数组', () => {
    const recipients = resolveBroadcastGroupRecipients('daily', {})

    expect(recipients).toEqual([])
  })
})

describe('resolveMessageRecipients', () => {
  test('优先返回任务自身 recipients', () => {
    const recipients = resolveMessageRecipients(
      {
        id: 'weekly-meeting',
        recipients: ['group-1@g.us', 'group-2@g.us'],
        broadcastGroup: 'daily'
      },
      {
        daily: ['group-3@g.us']
      }
    )

    expect(recipients).toEqual(['group-1@g.us', 'group-2@g.us'])
  })

  test('共享广播群组任务返回 broadcastGroups 中的成员', () => {
    const recipients = resolveMessageRecipients(
      {
        id: 'daily-reading-plan',
        broadcastGroup: 'daily'
      },
      {
        daily: ['group-1@g.us', 'group-2@g.us', 'group-3@g.us']
      }
    )

    expect(recipients).toEqual(['group-1@g.us', 'group-2@g.us', 'group-3@g.us'])
  })

  test('缺少 recipients 与共享广播群组时返回空数组', () => {
    const recipients = resolveMessageRecipients(
      {
        id: 'orphan-task'
      },
      {}
    )

    expect(recipients).toEqual([])
  })
})

describe('validateScheduleTemplate', () => {
  test('允许合法的每日读经模板', () => {
    expect(validateScheduleTemplate('今日读经：{READING}', { includeDailyPlan: true })).toEqual({
      valid: true,
      reason: ''
    })
  })

  test('拒绝未知占位符', () => {
    expect(validateScheduleTemplate('今日内容：{UNKNOWN}', {})).toEqual({
      valid: false,
      reason: '模板包含未支持的占位符：{UNKNOWN}'
    })
  })

  test('拒绝未启用 includeDailyPlan 的每日模板', () => {
    expect(validateScheduleTemplate('{SAINT}', {})).toEqual({
      valid: false,
      reason: '模板使用了 {READING} 或 {SAINT}，请启用 includeDailyPlan'
    })
  })
})
