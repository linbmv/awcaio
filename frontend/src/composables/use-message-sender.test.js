import { beforeEach, describe, expect, test, vi } from 'vitest'

const compositionMocks = vi.hoisted(() => ({
  schedule: vi.fn(() => ({})),
  send: vi.fn(() => ({ messageToSend: { value: '' } })),
  template: vi.fn(() => ({
    applyTemplate: vi.fn(),
    selectedTemplate: { value: '' },
  })),
}))

vi.mock('./use-send-workflow', () => ({ useSendWorkflow: compositionMocks.send }))
vi.mock('./use-schedule-management', () => ({ useScheduleManagement: compositionMocks.schedule }))
vi.mock('./use-template-management', () => ({
  normalizeTemplatePlaceholders: vi.fn(value => value),
  useTemplateManagement: compositionMocks.template,
}))

import {
  resolveBroadcastGroupRecipients,
  resolveMessageRecipients,
  useMessageSender,
  validateScheduleTemplate,
} from './use-message-sender'

describe('useMessageSender composition', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    compositionMocks.schedule.mockReturnValue({})
    compositionMocks.send.mockReturnValue({
      messageToSend: { value: '' },
      sendMessageToGroups: vi.fn(),
    })
    compositionMocks.template.mockReturnValue({
      applyTemplate: vi.fn(),
      selectedTemplate: { value: '' },
    })
  })

  test('以零参数组合发送和定时管理，API 配置由共享 http-client 负责', () => {
    useMessageSender()

    expect(compositionMocks.send).toHaveBeenCalledWith()
    expect(compositionMocks.schedule).toHaveBeenCalledWith()
    expect(compositionMocks.template).toHaveBeenCalledWith()
  })

  test('透传排程保存和单任务变更状态，供组件使用单一锁来源', () => {
    const scheduleSaving = { value: true }
    const isScheduleMutating = vi.fn(() => true)
    compositionMocks.schedule.mockReturnValueOnce({ scheduleSaving, isScheduleMutating })

    const sender = useMessageSender()

    expect(sender.scheduleSaving).toBe(scheduleSaving)
    expect(sender.isScheduleMutating).toBe(isScheduleMutating)
  })

  test('桥接模板应用与发送时传递对应 ref', () => {
    const applyTemplate = vi.fn()
    const sendMessageToGroups = vi.fn()
    const messageToSend = { value: 'draft' }
    const selectedTemplate = { value: 'template-a' }
    compositionMocks.send.mockReturnValueOnce({ messageToSend, sendMessageToGroups })
    compositionMocks.template.mockReturnValueOnce({ applyTemplate, selectedTemplate })

    const sender = useMessageSender()
    sender.applyTemplate()
    sender.sendMessageToGroups()

    expect(applyTemplate).toHaveBeenCalledWith(messageToSend)
    expect(sendMessageToGroups).toHaveBeenCalledWith(selectedTemplate)
  })
})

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
  test('同时存在两种目标时以共享广播群组为权威', () => {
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

    expect(recipients).toEqual(['group-3@g.us'])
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

  test('共享广播群组为空时不回退到陈旧的直接 recipients', () => {
    expect(resolveMessageRecipients({
      broadcastGroup: 'daily',
      recipients: ['stale@g.us']
    }, { daily: [] })).toEqual([])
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
  test('拒绝空白模板', () => {
    expect(validateScheduleTemplate('   ', {})).toEqual({
      valid: false,
      reason: '模板内容不能为空'
    })
  })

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
