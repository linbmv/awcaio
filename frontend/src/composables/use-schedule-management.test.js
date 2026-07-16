import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
  feedback: {
    confirm: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../services/http-client', () => ({ default: mocks.api }))
vi.mock('./use-feedback', () => ({ useFeedback: () => mocks.feedback }))

import { useScheduleManagement } from './use-schedule-management'

function configureValidSchedule(schedules, overrides = {}) {
  schedules.scheduleForm.value = {
    ...schedules.scheduleForm.value,
    name: '每周通知',
    weekday: 2,
    time: '08:30',
    recipients: ['group@g.us'],
    template: '聚会提醒 {DATE}',
    variables: { meetingDay: '五', includeDailyPlan: false },
    ...overrides,
  }
}

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('useScheduleManagement saveSchedule', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.api.get.mockResolvedValue({ data: { messages: [], broadcastGroups: {} } })
  })

  test('不再声明未使用的 baseURL 兼容参数', () => {
    expect(useScheduleManagement).toHaveLength(0)
  })

  test('UTC 仍是旧年时，新任务起始日期使用上海新业务日', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T16:30:00.000Z'))

    try {
      const schedules = useScheduleManagement()
      expect(schedules.scheduleForm.value.variables.startDate).toBe('2027-01-01')

      schedules.scheduleForm.value.variables.startDate = '2025-01-01'
      expect(schedules.openScheduleEditor()).toBe(true)
      expect(schedules.scheduleForm.value.variables.startDate).toBe('2027-01-01')
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([
    ['空白模板', { template: '  ' }, '模板内容不能为空'],
    ['非法时间', { time: '99:99' }, '执行时间必须是 00:00 到 23:59'],
    ['越界星期', { weekday: 9 }, '执行日期必须是每日或周日到周六'],
    ['未知变量', { template: '{UNKNOWN}' }, '模板包含未支持的占位符：{UNKNOWN}'],
    ['每日变量未启用', { template: '{READING}' }, '模板使用了 {READING} 或 {SAINT}，请启用 includeDailyPlan'],
    ['无目标', { recipients: [] }, '请至少选择一个有效的接收群组'],
  ])('%s 在 composable 内被拦截且不请求后端', async (_label, overrides, message) => {
    const schedules = useScheduleManagement()
    configureValidSchedule(schedules, overrides)

    await expect(schedules.saveSchedule()).resolves.toBe(false)

    expect(mocks.feedback.error).toHaveBeenCalledWith(message)
    expect(mocks.api.post).not.toHaveBeenCalled()
    expect(mocks.api.put).not.toHaveBeenCalled()
  })

  test('共享群组存在时删除直接 recipients 并提交单一目标来源', async () => {
    mocks.api.post.mockResolvedValue({ data: { success: true } })
    const schedules = useScheduleManagement()
    schedules.broadcastGroups.value = { daily: ['daily@g.us'] }
    configureValidSchedule(schedules, {
      broadcastGroup: 'daily',
      recipients: ['stale@g.us'],
    })

    await expect(schedules.saveSchedule()).resolves.toBe(true)

    const payload = mocks.api.post.mock.calls[0][1]
    expect(payload.broadcastGroup).toBe('daily')
    expect(payload).not.toHaveProperty('recipients')
  })

  test('保存期间拒绝双击重复新建，请求结束后恢复保存状态', async () => {
    const request = createDeferred()
    mocks.api.post.mockReturnValueOnce(request.promise)
    const schedules = useScheduleManagement()
    configureValidSchedule(schedules)

    const firstSave = schedules.saveSchedule()

    expect(schedules.scheduleSaving.value).toBe(true)
    await expect(schedules.saveSchedule()).resolves.toBe(false)
    expect(mocks.api.post).toHaveBeenCalledTimes(1)

    request.resolve({ data: { success: true } })
    await expect(firstSave).resolves.toBe(true)
    expect(schedules.scheduleSaving.value).toBe(false)
  })

  test('保存失败后释放锁并允许再次提交', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.api.post
      .mockRejectedValueOnce(new Error('network failed'))
      .mockResolvedValueOnce({ data: { success: true } })
    const schedules = useScheduleManagement()
    configureValidSchedule(schedules)

    await expect(schedules.saveSchedule()).resolves.toBe(false)
    expect(schedules.scheduleSaving.value).toBe(false)
    await expect(schedules.saveSchedule()).resolves.toBe(true)

    expect(mocks.api.post).toHaveBeenCalledTimes(2)
    expect(schedules.scheduleSaving.value).toBe(false)
    consoleError.mockRestore()
  })
})

describe('useScheduleManagement triggerSchedule', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.feedback.confirm.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('返回并保存成功结果，反馈准确的成功数量', async () => {
    mocks.api.post.mockResolvedValue({
      data: {
        success: true,
        result: {
          success: true,
          status: 'success',
          jobId: 'daily-reading-plan',
          summary: { total: 2, succeeded: 2, failed: 0 },
          results: [
            { recipient: 'a@g.us', success: true },
            { recipient: 'b@g.us', success: true },
          ],
        },
      },
    })
    const schedules = useScheduleManagement()

    const result = await schedules.triggerSchedule('daily-reading-plan')

    expect(mocks.api.post).toHaveBeenCalledWith('/scheduled-messages', null, {
      params: { action: 'trigger', id: 'daily-reading-plan' },
      timeout: 300000,
    })
    expect(result).toMatchObject({
      status: 'success',
      summary: { total: 2, succeeded: 2, failed: 0 },
    })
    expect(schedules.getLastScheduleTriggerResult('daily-reading-plan')).toEqual(result)
    expect(mocks.feedback.success).toHaveBeenCalledWith('成功 2/2')
    expect(mocks.feedback.error).not.toHaveBeenCalled()
    expect(schedules.isScheduleTriggering('daily-reading-plan')).toBe(false)
  })

  test('兼容 result 包装并把部分成功显示为含失败数的错误反馈', async () => {
    mocks.api.post.mockResolvedValue({
      data: {
        result: {
          success: false,
          status: 'partial',
          jobId: 'weekly',
          code: 'PARTIAL_DELIVERY',
          summary: { total: 3, succeeded: 2, failed: 1 },
          results: [
            { recipient: 'a@g.us', success: true },
            { recipient: 'b@g.us', success: true },
            { recipient: 'c@g.us', success: false, error: 'send failed' },
          ],
        },
      },
    })
    const schedules = useScheduleManagement()

    const result = await schedules.triggerSchedule('weekly')

    expect(result).toMatchObject({
      status: 'partial',
      summary: { total: 3, succeeded: 2, failed: 1 },
    })
    expect(mocks.feedback.error).toHaveBeenCalledWith('部分完成：成功 2/3，失败 1')
    expect(mocks.feedback.success).not.toHaveBeenCalled()
    expect(schedules.getLastScheduleTriggerResult('weekly')).toEqual(result)
  })

  test('207 持久化失败明确说明消息已发送且展示错误原因', async () => {
    mocks.api.post.mockResolvedValue({
      data: {
        success: false,
        result: {
          success: false,
          status: 'partial',
          jobId: 'daily-saint-calendar',
          code: 'PERSISTENCE_FAILED',
          error: 'disk full',
          summary: { total: 2, succeeded: 2, failed: 0 },
          results: [
            { recipient: 'a@g.us', success: true },
            { recipient: 'b@g.us', success: true },
          ],
        },
      },
    })
    const schedules = useScheduleManagement()

    const result = await schedules.triggerSchedule('daily-saint-calendar')

    expect(result).toMatchObject({
      status: 'partial',
      code: 'PERSISTENCE_FAILED',
      message: 'disk full',
      summary: { total: 2, succeeded: 2, failed: 0 },
    })
    expect(mocks.feedback.error).toHaveBeenCalledWith('消息已发送，但状态持久化失败：disk full')
    expect(mocks.feedback.success).not.toHaveBeenCalled()
    expect(schedules.getLastScheduleTriggerResult('daily-saint-calendar')).toEqual(result)
  })

  test('同一任务执行期间拒绝重复触发并恢复按钮状态', async () => {
    let resolveRequest
    mocks.api.post.mockImplementation(() => new Promise(resolve => {
      resolveRequest = resolve
    }))
    const schedules = useScheduleManagement()

    const firstTrigger = schedules.triggerSchedule('weekly')
    await vi.waitFor(() => expect(mocks.api.post).toHaveBeenCalledTimes(1))

    expect(schedules.isScheduleTriggering('weekly')).toBe(true)
    expect(schedules.isScheduleTriggering('another-task')).toBe(false)
    await expect(schedules.triggerSchedule('weekly')).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenCalledTimes(1)
    expect(mocks.api.post).toHaveBeenCalledTimes(1)

    resolveRequest({
      data: {
        success: true,
        result: {
          success: true,
          status: 'success',
          jobId: 'weekly',
          summary: { total: 1, succeeded: 1, failed: 0 },
          results: [{ recipient: 'a@g.us', success: true }],
        },
      },
    })
    await expect(firstTrigger).resolves.toMatchObject({ status: 'success' })
    expect(schedules.isScheduleTriggering('weekly')).toBe(false)
  })

  test('触发期间阻止同一任务切换、编辑和删除，不同任务仍可独立更新', async () => {
    const request = createDeferred()
    mocks.api.post.mockReturnValueOnce(request.promise)
    mocks.api.put.mockResolvedValue({ data: { success: true } })
    mocks.api.delete.mockResolvedValue({ data: { success: true } })
    mocks.api.get.mockResolvedValue({ data: { messages: [], broadcastGroups: {} } })
    const schedules = useScheduleManagement()
    const task = { id: 'task-a', name: 'A', enabled: true, recipients: ['a@g.us'] }
    const otherTask = { id: 'task-b', name: 'B', enabled: true, recipients: ['b@g.us'] }

    const triggering = schedules.triggerSchedule(task.id)
    await vi.waitFor(() => expect(mocks.api.post).toHaveBeenCalledTimes(1))

    expect(schedules.isScheduleMutating(task.id)).toBe(true)
    await expect(schedules.toggleSchedule(task)).resolves.toBe(false)
    await expect(schedules.deleteSchedule(task.id)).resolves.toBe(false)
    expect(schedules.openScheduleEditor(task)).toBe(false)
    expect(schedules.showScheduleModal.value).toBe(false)
    expect(mocks.api.put).not.toHaveBeenCalled()
    expect(mocks.api.delete).not.toHaveBeenCalled()
    expect(mocks.feedback.confirm).toHaveBeenCalledTimes(1)

    await expect(schedules.toggleSchedule(otherTask)).resolves.toBe(true)
    expect(mocks.api.put).toHaveBeenCalledWith(
      '/scheduled-messages',
      expect.objectContaining({ id: 'task-b', enabled: false }),
      { params: { id: 'task-b' } },
    )
    expect(schedules.isScheduleMutating(otherTask.id)).toBe(false)
    expect(schedules.isScheduleMutating(task.id)).toBe(true)

    request.resolve({
      data: {
        success: true,
        result: {
          success: true,
          status: 'success',
          jobId: 'task-a',
          summary: { total: 1, succeeded: 1, failed: 0 },
          results: [{ recipient: 'a@g.us', success: true }],
        },
      },
    })
    await triggering

    expect(schedules.isScheduleMutating(task.id)).toBe(false)
    expect(schedules.openScheduleEditor(task)).toBe(true)
    await expect(schedules.toggleSchedule(task)).resolves.toBe(true)
    await expect(schedules.deleteSchedule(task.id)).resolves.toBe(true)
    expect(mocks.api.delete).toHaveBeenCalledWith('/scheduled-messages', { params: { id: 'task-a' } })
  })

  test('触发或删除确认取消后立即释放任务锁', async () => {
    mocks.feedback.confirm.mockResolvedValue(false)
    const schedules = useScheduleManagement()

    await expect(schedules.triggerSchedule('cancel-trigger')).resolves.toBeNull()
    expect(schedules.isScheduleMutating('cancel-trigger')).toBe(false)
    expect(schedules.isScheduleTriggering('cancel-trigger')).toBe(false)

    await expect(schedules.deleteSchedule('cancel-delete')).resolves.toBe(false)
    expect(schedules.isScheduleMutating('cancel-delete')).toBe(false)
    expect(mocks.api.post).not.toHaveBeenCalled()
    expect(mocks.api.delete).not.toHaveBeenCalled()
  })

  test('调度器返回投递未知后，再次触发同一任务必须确认重复风险', async () => {
    mocks.feedback.confirm
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    mocks.api.post.mockResolvedValueOnce({ data: {
      success: false,
      result: {
        success: false,
        status: 'partial',
        jobId: 'unknown-task',
        code: 'PARTIAL_DELIVERY',
        deliveryUnknown: true,
        unknownCount: 1,
        retryable: false,
        summary: { total: 2, succeeded: 1, failed: 1 },
        results: [
          { recipient: 'one@g.us', success: true },
          {
            recipient: 'two@g.us',
            success: false,
            code: 'DELIVERY_STATUS_UNKNOWN',
            deliveryUnknown: true,
            deliveryStatus: 'unknown',
            retryable: false,
          },
        ],
      },
    } })
    const schedules = useScheduleManagement()

    const first = await schedules.triggerSchedule('unknown-task')
    expect(first).toMatchObject({
      status: 'partial',
      deliveryUnknown: true,
      unknownCount: 1,
    })
    expect(mocks.feedback.error).toHaveBeenCalledWith(expect.stringContaining('投递状态未知 1'))

    await expect(schedules.triggerSchedule('unknown-task')).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenLastCalledWith(
      expect.stringContaining('直接重触发可能造成重复消息'),
      { confirmText: '确认重触发' },
    )
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
  })

  test('触发请求无响应时标记执行结果未知，并阻止无警告重触发', async () => {
    mocks.feedback.confirm
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    mocks.api.post.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const schedules = useScheduleManagement()

    const first = await schedules.triggerSchedule('transport-unknown')
    expect(first).toMatchObject({
      status: 'failed',
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryUnknown: true,
      retryable: false,
    })
    expect(mocks.feedback.error).toHaveBeenCalledWith(expect.stringContaining('任务执行结果未知'))

    await expect(schedules.triggerSchedule('transport-unknown')).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenLastCalledWith(
      expect.stringContaining('直接重触发可能造成重复消息'),
      { confirmText: '确认重触发' },
    )
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
    consoleError.mockRestore()
  })

  test('矛盾的 2xx 调度结果按未知投递封闭处理，并阻止无警告重触发', async () => {
    mocks.feedback.confirm
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    mocks.api.post.mockResolvedValueOnce({ data: {
      success: true,
      result: {
        success: true,
        status: 'success',
        jobId: 'malformed-success',
        summary: { total: 2, succeeded: 2, failed: 0 },
        results: [{
          recipient: 'one@g.us',
          success: false,
          code: 'DELIVERY_STATUS_UNKNOWN',
          deliveryUnknown: true,
          deliveryStatus: 'unknown',
          retryable: false,
        }],
      },
    } })
    const schedules = useScheduleManagement()

    const first = await schedules.triggerSchedule('malformed-success')
    expect(first).toMatchObject({
      status: 'failed',
      code: 'INVALID_SCHEDULER_RESULT',
      deliveryUnknown: true,
      unknownCount: 0,
      retryable: false,
      summary: { total: 0, succeeded: 0, failed: 0 },
    })
    expect(mocks.feedback.error).toHaveBeenCalledWith(expect.stringContaining('执行结果未知'))

    await expect(schedules.triggerSchedule('malformed-success')).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenLastCalledWith(
      expect.stringContaining('直接重触发可能造成重复消息'),
      { confirmText: '确认重触发' },
    )
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
  })

  test.each([
    [
      '普通 failed 状态混入已成功目标',
      {
        success: false,
        status: 'failed',
        jobId: 'malformed-fields',
        code: 'DELIVERY_FAILED',
        summary: { total: 2, succeeded: 1, failed: 1 },
        results: [
          { recipient: 'one@g.us', success: true },
          { recipient: 'two@g.us', success: false },
        ],
      },
    ],
    [
      '成功目标携带确认未发送元数据',
      {
        success: true,
        status: 'success',
        jobId: 'malformed-fields',
        summary: { total: 1, succeeded: 1, failed: 0 },
        results: [{
          recipient: 'one@g.us',
          success: true,
          code: 'SEND_QUEUE_DEADLINE_EXCEEDED',
          deliveryStatus: 'not_sent',
          retryable: true,
        }],
      },
    ],
  ])('%s 的 2xx DTO 失败关闭', async (_caseName, schedulerResult) => {
    mocks.api.post.mockResolvedValueOnce({ data: { result: schedulerResult } })
    const schedules = useScheduleManagement()

    await expect(schedules.triggerSchedule('malformed-fields')).resolves.toMatchObject({
      status: 'failed',
      code: 'INVALID_SCHEDULER_RESULT',
      deliveryUnknown: true,
      unknownCount: 0,
      retryable: false,
      summary: { total: 0, succeeded: 0, failed: 0 },
    })
    expect(mocks.feedback.success).not.toHaveBeenCalled()
    expect(mocks.feedback.error).toHaveBeenCalledWith(expect.stringContaining('执行结果未知'))
  })

  test('服务端 500 INVALID_SCHEDULER_RESULT 保留未知投递防重状态', async () => {
    mocks.feedback.confirm
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    mocks.api.post.mockRejectedValueOnce(Object.assign(new Error('HTTP 500'), {
      response: {
        data: {
          success: false,
          result: {
            success: false,
            status: 'failed',
            jobId: 'server-invalid',
            code: 'INVALID_SCHEDULER_RESULT',
            error: '调度器返回了无效的执行结果，实际投递状态未知',
            deliveryUnknown: true,
            unknownCount: 0,
            retryable: false,
            summary: { total: 0, succeeded: 0, failed: 0 },
            results: [],
          },
        },
      },
    }))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const schedules = useScheduleManagement()

    const first = await schedules.triggerSchedule('server-invalid')
    expect(first).toMatchObject({
      status: 'failed',
      code: 'INVALID_SCHEDULER_RESULT',
      deliveryUnknown: true,
      unknownCount: 0,
      retryable: false,
    })

    await expect(schedules.triggerSchedule('server-invalid')).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenLastCalledWith(
      expect.stringContaining('直接重触发可能造成重复消息'),
      { confirmText: '确认重触发' },
    )
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
    consoleError.mockRestore()
  })
})

describe('useScheduleManagement sendInstantMessage', () => {
  beforeEach(() => vi.clearAllMocks())

  test('partial 返回结构化结果且不提示成功', async () => {
    mocks.api.post.mockResolvedValue({ data: {
      status: 'partial', success: false,
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        { recipient: 'one@g.us', success: true },
        { recipient: 'two@lid', success: false },
      ],
    } })
    const schedules = useScheduleManagement()

    const result = await schedules.sendInstantMessage('正文', ['one@g.us', 'two@lid'])

    expect(result.status).toBe('partial')
    expect(mocks.feedback.success).not.toHaveBeenCalled()
    expect(mocks.feedback.error).toHaveBeenCalledWith('消息部分发送：成功 1/2，失败 1')
  })

  test('发送中拒绝重复即时请求并恢复状态', async () => {
    let resolveRequest
    mocks.api.post.mockImplementation(() => new Promise(resolve => { resolveRequest = resolve }))
    const schedules = useScheduleManagement()

    const first = schedules.sendInstantMessage('正文', ['one@g.us'])
    await vi.waitFor(() => expect(schedules.instantMessageSending.value).toBe(true))
    await expect(schedules.sendInstantMessage('正文', ['one@g.us'])).resolves.toBeNull()
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
    resolveRequest({ data: { status: 'success', success: true, summary: { total: 1, succeeded: 1, failed: 0 }, results: [] } })
    await first
    expect(schedules.instantMessageSending.value).toBe(false)
  })

  test('未知投递的失败子集再次发送前必须二次确认', async () => {
    mocks.api.post.mockResolvedValue({ data: {
      success: false,
      status: 'partial',
      deliveryUnknown: true,
      unknownCount: 1,
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        { recipient: 'one@g.us', success: true },
        {
          recipient: 'two@lid',
          success: false,
          code: 'DELIVERY_NOT_CONFIRMED',
          deliveryStatus: 'unconfirmed',
        },
      ],
    } })
    mocks.feedback.confirm.mockResolvedValue(false)
    const schedules = useScheduleManagement()

    const first = await schedules.sendInstantMessage('正文', ['one@g.us', 'two@lid'])
    expect(first).toMatchObject({ status: 'partial', deliveryUnknown: true })

    await expect(schedules.sendInstantMessage('正文', ['two@lid'])).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenCalledWith(
      expect.stringContaining('直接重发可能造成重复'),
      { confirmText: '确认重发' },
    )
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
  })

  test('A、B 先后未知后再次即时发送 A 仍要求二次确认', async () => {
    mocks.api.post.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))
    mocks.feedback.confirm.mockResolvedValue(false)
    const schedules = useScheduleManagement()
    const recipients = ['one@g.us']

    await expect(schedules.sendInstantMessage('消息 A', recipients))
      .resolves.toMatchObject({ deliveryUnknown: true })
    await expect(schedules.sendInstantMessage('消息 B', recipients))
      .resolves.toMatchObject({ deliveryUnknown: true })
    await expect(schedules.sendInstantMessage('消息 A', recipients)).resolves.toBeNull()

    expect(mocks.api.post).toHaveBeenCalledTimes(2)
    expect(mocks.feedback.confirm).toHaveBeenCalledWith(
      expect.stringContaining('直接重发可能造成重复'),
      { confirmText: '确认重发' },
    )
  })

  test('矛盾 success DTO 后再次即时发送必须二次确认', async () => {
    mocks.api.post.mockResolvedValue({ data: {
      success: true,
      status: 'success',
      summary: { total: 1, succeeded: 0, failed: 1 },
      results: [{ recipient: 'one@g.us', success: false }],
    } })
    mocks.feedback.confirm.mockResolvedValue(false)
    const schedules = useScheduleManagement()

    await expect(schedules.sendInstantMessage('正文', ['one@g.us'])).resolves.toMatchObject({
      code: 'INVALID_SEND_RESULT',
      deliveryUnknown: true,
    })
    await expect(schedules.sendInstantMessage('正文', ['one@g.us'])).resolves.toBeNull()

    expect(mocks.api.post).toHaveBeenCalledTimes(1)
    expect(mocks.feedback.confirm).toHaveBeenCalledWith(
      expect.stringContaining('直接重发可能造成重复'),
      { confirmText: '确认重发' },
    )
  })
})
