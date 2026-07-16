import { beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn() },
  feedback: { confirm: vi.fn(), success: vi.fn(), error: vi.fn() },
}))

vi.mock('../services/http-client', () => ({ default: mocks.api }))
vi.mock('./use-feedback', () => ({ useFeedback: () => mocks.feedback }))

import { useSendWorkflow } from './use-send-workflow'

function prepare(workflow) {
  workflow.messageToSend.value = '原始正文'
  workflow.selectedGroupIds.value = ['one@g.us', 'two@lid']
}

describe('useSendWorkflow', () => {
  beforeEach(() => vi.clearAllMocks())

  test('不再声明未使用的 baseURL 兼容参数', () => {
    expect(useSendWorkflow).toHaveLength(0)
  })

  test('全成功时等待批量 API 后才清空草稿和模板', async () => {
    mocks.api.post.mockResolvedValue({
      data: { success: true, status: 'success', summary: { total: 2, succeeded: 2, failed: 0 }, results: [] },
    })
    const workflow = useSendWorkflow()
    const selectedTemplate = { value: 'template-1' }
    prepare(workflow)

    const result = await workflow.sendMessageToGroups(selectedTemplate)

    expect(mocks.api.post).toHaveBeenCalledWith('/instant-message/send-instant-message', {
      content: '原始正文',
      recipients: ['one@g.us', 'two@lid'],
    }, { timeout: 300000 })
    expect(result.status).toBe('success')
    expect(workflow.messageToSend.value).toBe('')
    expect(workflow.selectedGroupIds.value).toEqual([])
    expect(selectedTemplate.value).toBe('')
  })

  test('partial 保留正文并仅选中失败目标，LID 不在浏览器转换', async () => {
    mocks.api.post.mockResolvedValue({
      data: {
        success: false,
        status: 'partial',
        summary: { total: 2, succeeded: 1, failed: 1 },
        results: [
          { recipient: 'one@g.us', success: true },
          { recipient: 'two@lid', success: false, error: 'failed' },
        ],
      },
    })
    const workflow = useSendWorkflow()
    prepare(workflow)

    const result = await workflow.sendMessageToGroups({ value: 'template-1' })

    expect(result.status).toBe('partial')
    expect(workflow.messageToSend.value).toBe('原始正文')
    expect(workflow.selectedGroupIds.value).toEqual(['two@lid'])
    expect(mocks.feedback.success).not.toHaveBeenCalled()
  })

  test('502/网络失败保留全部草稿且返回 failed', async () => {
    mocks.api.post.mockRejectedValue({
      response: { data: { success: false, status: 'failed', error: '全部失败', summary: { total: 2, succeeded: 0, failed: 2 }, results: [] } },
    })
    const workflow = useSendWorkflow()
    prepare(workflow)

    const result = await workflow.sendMessageToGroups()

    expect(result.status).toBe('failed')
    expect(workflow.messageToSend.value).toBe('原始正文')
    expect(workflow.selectedGroupIds.value).toEqual(['one@g.us', 'two@lid'])
  })

  test('同一工作流发送中拒绝重复请求', async () => {
    let resolveRequest
    mocks.api.post.mockImplementation(() => new Promise(resolve => { resolveRequest = resolve }))
    const workflow = useSendWorkflow()
    prepare(workflow)

    const first = workflow.sendMessageToGroups()
    await vi.waitFor(() => expect(workflow.sending.value).toBe(true))
    await expect(workflow.sendMessageToGroups()).resolves.toBeNull()
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
    resolveRequest({ data: { status: 'success', success: true, summary: { total: 2, succeeded: 2, failed: 0 }, results: [] } })
    await first
    expect(workflow.sending.value).toBe(false)
  })

  test('矛盾的 success DTO 失败关闭且不清空草稿', async () => {
    mocks.api.post.mockResolvedValue({ data: {
      success: true,
      status: 'success',
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        { recipient: 'one@g.us', success: true },
        { recipient: 'two@lid', success: false },
      ],
    } })
    const workflow = useSendWorkflow()
    const selectedTemplate = { value: 'template-1' }
    prepare(workflow)

    const result = await workflow.sendMessageToGroups(selectedTemplate)

    expect(result).toMatchObject({
      status: 'failed',
      code: 'INVALID_SEND_RESULT',
      summary: { total: 2, succeeded: 0, failed: 2 },
    })
    expect(workflow.messageToSend.value).toBe('原始正文')
    expect(workflow.selectedGroupIds.value).toEqual(['one@g.us', 'two@lid'])
    expect(selectedTemplate.value).toBe('template-1')
    expect(mocks.feedback.success).not.toHaveBeenCalled()

    mocks.feedback.confirm.mockResolvedValue(false)
    await expect(workflow.sendMessageToGroups(selectedTemplate)).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenCalledWith(
      expect.stringContaining('直接重发可能造成重复'),
      { confirmText: '确认重发' },
    )
    expect(mocks.api.post).toHaveBeenCalledTimes(1)
  })

  test('请求期间形成的新草稿不被旧成功响应清空', async () => {
    let resolveRequest
    mocks.api.post.mockImplementation(() => new Promise(resolve => { resolveRequest = resolve }))
    const workflow = useSendWorkflow()
    const selectedTemplate = { value: 'template-1' }
    prepare(workflow)

    const first = workflow.sendMessageToGroups(selectedTemplate)
    await vi.waitFor(() => expect(workflow.sending.value).toBe(true))
    workflow.messageToSend.value = '发送期间输入的新正文'
    workflow.selectedGroupIds.value = ['new@g.us']
    selectedTemplate.value = 'template-2'
    resolveRequest({ data: {
      success: true,
      status: 'success',
      summary: { total: 2, succeeded: 2, failed: 0 },
      results: [
        { recipient: 'one@g.us', success: true },
        { recipient: 'two@lid', success: true },
      ],
    } })
    await first

    expect(workflow.messageToSend.value).toBe('发送期间输入的新正文')
    expect(workflow.selectedGroupIds.value).toEqual(['new@g.us'])
    expect(selectedTemplate.value).toBe('template-2')
  })

  test('无 HTTP 响应时标记投递结果未知并保留全部草稿', async () => {
    mocks.api.post.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))
    const workflow = useSendWorkflow()
    prepare(workflow)

    const result = await workflow.sendMessageToGroups()

    expect(result).toMatchObject({
      status: 'failed',
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryUnknown: true,
    })
    expect(workflow.messageToSend.value).toBe('原始正文')
    expect(workflow.selectedGroupIds.value).toEqual(['one@g.us', 'two@lid'])
    expect(mocks.feedback.error).toHaveBeenCalledWith(expect.stringContaining('避免立即重试'))
  })

  test('partial unknown 排除已确认成功目标，原样重发前必须二次确认', async () => {
    mocks.api.post.mockResolvedValueOnce({ data: {
      success: false,
      status: 'partial',
      code: 'PARTIAL_DELIVERY',
      deliveryUnknown: true,
      unknownCount: 1,
      retryable: false,
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        { recipient: 'one@g.us', success: true },
        {
          recipient: 'two@lid',
          success: false,
          code: 'DELIVERY_STATUS_UNKNOWN',
          deliveryStatus: 'unknown',
          deliveryUnknown: true,
        },
      ],
    } }).mockResolvedValueOnce({ data: {
      success: true,
      status: 'success',
      summary: { total: 1, succeeded: 1, failed: 0 },
      results: [{ recipient: 'two@lid', success: true }],
    } })
    mocks.feedback.confirm.mockResolvedValue(false)
    const workflow = useSendWorkflow()
    prepare(workflow)

    const result = await workflow.sendMessageToGroups()

    expect(result).toMatchObject({ status: 'partial', deliveryUnknown: true })
    expect(workflow.messageToSend.value).toBe('原始正文')
    expect(workflow.selectedGroupIds.value).toEqual(['two@lid'])
    await expect(workflow.sendMessageToGroups()).resolves.toBeNull()
    expect(mocks.feedback.confirm).toHaveBeenCalledWith(
      expect.stringContaining('直接重发可能造成重复'),
      { confirmText: '确认重发' },
    )
    expect(mocks.api.post).toHaveBeenCalledTimes(1)

    mocks.feedback.confirm.mockResolvedValue(true)
    await expect(workflow.sendMessageToGroups()).resolves.toMatchObject({ status: 'success' })
    expect(mocks.api.post).toHaveBeenCalledTimes(2)
  })

  test('A、B 先后未知后再次发送 A 仍要求二次确认', async () => {
    mocks.api.post.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))
    mocks.feedback.confirm.mockResolvedValue(false)
    const workflow = useSendWorkflow()
    workflow.selectedGroupIds.value = ['one@g.us']

    workflow.messageToSend.value = '消息 A'
    await expect(workflow.sendMessageToGroups()).resolves.toMatchObject({ deliveryUnknown: true })

    workflow.messageToSend.value = '消息 B'
    await expect(workflow.sendMessageToGroups()).resolves.toMatchObject({ deliveryUnknown: true })

    workflow.messageToSend.value = '消息 A'
    await expect(workflow.sendMessageToGroups()).resolves.toBeNull()

    expect(mocks.api.post).toHaveBeenCalledTimes(2)
    expect(mocks.feedback.confirm).toHaveBeenCalledWith(
      expect.stringContaining('直接重发可能造成重复'),
      { confirmText: '确认重发' },
    )
  })

  test('超过 20 个接收者时在请求前拒绝', async () => {
    const workflow = useSendWorkflow()
    workflow.messageToSend.value = '正文'
    workflow.selectedGroupIds.value = Array.from({ length: 21 }, (_, index) => `group-${index}@g.us`)

    await expect(workflow.sendMessageToGroups()).resolves.toBeNull()

    expect(mocks.api.post).not.toHaveBeenCalled()
    expect(mocks.feedback.error).toHaveBeenCalledWith(expect.stringContaining('最多发送给 20 个'))
  })
})
