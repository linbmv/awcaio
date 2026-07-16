import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ref } from 'vue'

const mocks = vi.hoisted(() => ({
  api: {
    get: vi.fn(),
    put: vi.fn(),
  },
  feedback: {
    confirm: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../services/http-client', () => ({ default: mocks.api }))
vi.mock('./use-feedback', () => ({ useFeedback: () => mocks.feedback }))

import {
  TEMPLATE_OPERATION_STATUS,
  useTemplateManagement,
} from './use-template-management'
import {
  findUnknownLocalTemplatePlaceholders,
  findUnknownPlaceholders,
} from '../utils/template-placeholders'

function weeklySchedule(book = '出埃及记') {
  return [0, 1, 2, 3, 4, 5, 6].map(day => ({ day, book, chapter: 20 + day }))
}

function template(overrides = {}) {
  return {
    id: 'weekly-meeting',
    name: '每周聚会',
    content: '{DATE} {WEEKDAY} {BOOK} 第{CHAPTER}章',
    weeklySchedule: weeklySchedule(),
    ...overrides,
  }
}

function configureDraft(manager, overrides = {}) {
  manager.templateForm.value = {
    ...manager.templateForm.value,
    name: '新模板',
    content: '{DATE} {BOOK} 第{CHAPTER}章',
    weeklySchedule: weeklySchedule(),
    ...overrides,
  }
  manager.showTemplateModal.value = true
}

describe('useTemplateManagement placeholder contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('{BOOK} 只属于本地模板集合，服务端定时集合继续拒绝', () => {
    expect(findUnknownLocalTemplatePlaceholders('{DATE} {BOOK} {CHAPTER}')).toEqual([])
    expect(findUnknownPlaceholders('{DATE} {BOOK} {CHAPTER}')).toEqual(['{BOOK}'])
    expect(findUnknownLocalTemplatePlaceholders('{READING}')).toEqual(['{READING}'])
  })

  test('应用模板一次性渲染全部本地变量，不把占位符写入即时消息草稿', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-15T08:00:00.000Z'))
    mocks.api.get.mockResolvedValue({ data: {
      templates: [template({
        content: '${YEAR} {DATE} {WEEKDAY} {BOOK} 第{CHAPTER}章',
      })],
    } })
    const manager = useTemplateManagement()
    await manager.loadTemplatesLocal()
    manager.selectedTemplate.value = 'weekly-meeting'
    const draft = ref('原草稿')

    const result = manager.applyTemplate(draft)

    expect(result.status).toBe('applied')
    expect(draft.value).toBe('2026 7月15日 周三 出埃及记 第23章')
    expect(draft.value).not.toMatch(/\{[A-Z]+\}/)
  })

  test('UTC 仍是旧年时按上海新业务日选择星期、年份和 weeklySchedule', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T16:30:00.000Z'))
    mocks.api.get.mockResolvedValue({ data: {
      templates: [template({
        content: '${YEAR} {DATE} {WEEKDAY} {BOOK} 第{CHAPTER}章',
      })],
    } })
    const manager = useTemplateManagement()
    await manager.loadTemplatesLocal()
    manager.selectedTemplate.value = 'weekly-meeting'
    const draft = ref('原草稿')

    expect(manager.applyTemplate(draft)).toMatchObject({ status: 'applied' })
    expect(draft.value).toBe('2027 1月1日 周五 出埃及记 第25章')
  })

  test('未知或仅服务端变量使模板失效，原消息草稿不变', () => {
    const manager = useTemplateManagement()
    manager.templates.value = [template({ content: '不能发送 {READING}' })]
    manager.selectedTemplate.value = 'weekly-meeting'
    const draft = ref('保留草稿')

    expect(manager.applyTemplate(draft)).toEqual({ status: TEMPLATE_OPERATION_STATUS.INVALID })
    expect(draft.value).toBe('保留草稿')
    expect(mocks.feedback.error).toHaveBeenCalledWith('模板结构无效，无法应用')
  })
})

describe('useTemplateManagement load/cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  test('loadTemplatesLocal 返回可 await Promise，并以服务端模板为权威刷新缓存', async () => {
    mocks.api.get.mockResolvedValue({ data: { templates: [template()] } })
    const manager = useTemplateManagement()

    const pending = manager.loadTemplatesLocal()
    expect(pending).toBeInstanceOf(Promise)
    await expect(pending).resolves.toMatchObject({ status: TEMPLATE_OPERATION_STATUS.SYNCED })
    expect(manager.templates.value).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('whatsapp_templates'))).toEqual(manager.templates.value)
  })

  test.each([
    ['坏 JSON', '{broken'],
    ['非数组 shape', JSON.stringify({ templates: [] })],
    ['坏条目 shape', JSON.stringify([null])],
  ])('服务器失败且缓存为%s时不抛出、不污染既有状态', async (_label, cachedValue) => {
    mocks.api.get.mockRejectedValue(new Error('offline'))
    localStorage.setItem('whatsapp_templates', cachedValue)
    const manager = useTemplateManagement()
    manager.templates.value = [template({ id: 'existing' })]

    await expect(manager.loadTemplatesLocal()).resolves.toMatchObject({
      status: TEMPLATE_OPERATION_STATUS.FAILED,
    })
    expect(manager.templates.value).toEqual([template({ id: 'existing' })])
  })

  test('服务器失败时只读取通过完整 shape 校验的本地缓存', async () => {
    mocks.api.get.mockRejectedValue({ response: { status: 503, data: { error: 'offline' } } })
    localStorage.setItem('whatsapp_templates', JSON.stringify([template({ id: 'cached' })]))
    const manager = useTemplateManagement()

    await expect(manager.loadTemplatesLocal()).resolves.toMatchObject({
      status: TEMPLATE_OPERATION_STATUS.LOCAL_ONLY,
    })
    expect(manager.templates.value[0].id).toBe('cached')
  })
})

describe('useTemplateManagement save authority', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  test('服务器确认前不改本地列表，重复提交返回 busy，成功后采用响应列表', async () => {
    let resolveRequest
    mocks.api.put.mockImplementation((_url, payload) => new Promise(resolve => {
      resolveRequest = () => resolve({ data: { templates: payload.templates } })
    }))
    const manager = useTemplateManagement()
    configureDraft(manager)

    const first = manager.saveTemplate()
    await vi.waitFor(() => expect(mocks.api.put).toHaveBeenCalledTimes(1))
    expect(manager.templates.value).toEqual([])
    await expect(manager.saveTemplate()).resolves.toEqual({ status: TEMPLATE_OPERATION_STATUS.BUSY })

    resolveRequest()
    await expect(first).resolves.toMatchObject({ status: TEMPLATE_OPERATION_STATUS.SYNCED })
    expect(manager.templates.value).toHaveLength(1)
    expect(mocks.feedback.success).toHaveBeenCalledWith('模板创建并同步成功')
    expect(mocks.api.put).toHaveBeenCalledTimes(1)
  })

  test('请求期间编辑草稿时只提交快照，不关闭后来修改的草稿', async () => {
    let resolveRequest
    mocks.api.put.mockImplementation((_url, payload) => new Promise(resolve => {
      resolveRequest = () => resolve({ data: { templates: payload.templates } })
    }))
    const manager = useTemplateManagement()
    configureDraft(manager, { content: '快照 {DATE}' })

    const pending = manager.saveTemplate()
    await vi.waitFor(() => expect(mocks.api.put).toHaveBeenCalledTimes(1))
    manager.templateForm.value.content = '请求后的新草稿'
    resolveRequest()

    await expect(pending).resolves.toMatchObject({
      status: TEMPLATE_OPERATION_STATUS.SYNCED,
      draftUnchanged: false,
    })
    expect(manager.templates.value[0].content).toBe('快照 {DATE}')
    expect(manager.templateForm.value.content).toBe('请求后的新草稿')
    expect(manager.showTemplateModal.value).toBe(true)
  })

  test.each([401, 403])('%i 明确降级为 local_only，不能提示同步成功', async (status) => {
    mocks.api.put.mockRejectedValue({
      response: { status, data: { error: 'forbidden' } },
    })
    const manager = useTemplateManagement()
    configureDraft(manager)

    await expect(manager.saveTemplate()).resolves.toMatchObject({
      status: TEMPLATE_OPERATION_STATUS.LOCAL_ONLY,
      error: { status },
    })
    expect(manager.templates.value).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('whatsapp_templates'))).toEqual(manager.templates.value)
    expect(mocks.feedback.success).not.toHaveBeenCalled()
    expect(mocks.feedback.error).toHaveBeenCalledWith(
      '没有管理员权限，模板仅保存在本机，未同步到服务器',
      { duration: 0 },
    )
  })

  test('非权限失败不改列表和缓存，也不产生伪成功', async () => {
    const original = template({ id: 'existing', content: '原正文' })
    mocks.api.put.mockRejectedValue({
      response: { status: 500, data: { error: 'disk full' } },
    })
    const manager = useTemplateManagement()
    manager.templates.value = [original]
    localStorage.setItem('whatsapp_templates', JSON.stringify([original]))
    manager.openTemplateEditor(original)
    manager.templateForm.value.content = '修改后正文'

    await expect(manager.saveTemplate()).resolves.toMatchObject({
      status: TEMPLATE_OPERATION_STATUS.FAILED,
    })
    expect(manager.templates.value).toEqual([original])
    expect(JSON.parse(localStorage.getItem('whatsapp_templates'))).toEqual([original])
    expect(mocks.feedback.success).not.toHaveBeenCalled()
  })

  test('不支持占位符在请求前被拒绝', async () => {
    const manager = useTemplateManagement()
    configureDraft(manager, { content: '{UNKNOWN}' })

    await expect(manager.saveTemplate()).resolves.toEqual({ status: TEMPLATE_OPERATION_STATUS.INVALID })
    expect(mocks.api.put).not.toHaveBeenCalled()
  })
})

describe('useTemplateManagement delete authority', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mocks.feedback.confirm.mockResolvedValue(true)
  })

  test('删除在服务器确认前不改列表，成功后采用服务器响应', async () => {
    let resolveRequest
    mocks.api.put.mockImplementation(() => new Promise(resolve => {
      resolveRequest = () => resolve({ data: { templates: [] } })
    }))
    const manager = useTemplateManagement()
    manager.templates.value = [template()]

    const pending = manager.deleteTemplate('weekly-meeting')
    await vi.waitFor(() => expect(mocks.api.put).toHaveBeenCalledTimes(1))
    expect(manager.templates.value).toHaveLength(1)
    resolveRequest()

    await expect(pending).resolves.toEqual({
      status: TEMPLATE_OPERATION_STATUS.SYNCED,
      id: 'weekly-meeting',
    })
    expect(manager.templates.value).toEqual([])
    expect(mocks.feedback.success).toHaveBeenCalledWith('模板删除并同步成功')
  })

  test('并发删除 A/B 时只允许首个整表 mutation，避免后一请求复活 A', async () => {
    let resolveRequest
    mocks.api.put.mockImplementation((_url, payload) => new Promise(resolve => {
      resolveRequest = () => resolve({ data: { templates: payload.templates } })
    }))
    const manager = useTemplateManagement()
    manager.templates.value = [
      template({ id: 'template-a' }),
      template({ id: 'template-b' }),
    ]

    const deleteA = manager.deleteTemplate('template-a')
    await vi.waitFor(() => expect(mocks.api.put).toHaveBeenCalledTimes(1))
    await expect(manager.deleteTemplate('template-b')).resolves.toEqual({
      status: TEMPLATE_OPERATION_STATUS.BUSY,
    })
    expect(mocks.api.put).toHaveBeenCalledTimes(1)

    resolveRequest()
    await expect(deleteA).resolves.toMatchObject({ status: TEMPLATE_OPERATION_STATUS.SYNCED })
    expect(manager.templates.value.map(item => item.id)).toEqual(['template-b'])
  })

  test('保存进行中拒绝并发删除，避免 save/delete 使用不同整表快照', async () => {
    let resolveRequest
    mocks.api.put.mockImplementation((_url, payload) => new Promise(resolve => {
      resolveRequest = () => resolve({ data: { templates: payload.templates } })
    }))
    const manager = useTemplateManagement()
    const existing = template({ id: 'existing' })
    manager.templates.value = [existing]
    manager.openTemplateEditor(existing)
    manager.templateForm.value.name = '修改后的模板'

    const saving = manager.saveTemplate()
    await vi.waitFor(() => expect(mocks.api.put).toHaveBeenCalledTimes(1))
    expect(manager.templateMutating.value).toBe(true)
    await expect(manager.deleteTemplate('existing')).resolves.toEqual({
      status: TEMPLATE_OPERATION_STATUS.BUSY,
    })
    expect(mocks.feedback.confirm).not.toHaveBeenCalled()

    resolveRequest()
    await expect(saving).resolves.toMatchObject({ status: TEMPLATE_OPERATION_STATUS.SYNCED })
    expect(manager.templateMutating.value).toBe(false)
  })

  test('500 删除失败不改本地列表或缓存', async () => {
    const original = template()
    mocks.api.put.mockRejectedValue({ response: { status: 500, data: { error: 'write failed' } } })
    const manager = useTemplateManagement()
    manager.templates.value = [original]
    localStorage.setItem('whatsapp_templates', JSON.stringify([original]))

    await expect(manager.deleteTemplate(original.id)).resolves.toMatchObject({
      status: TEMPLATE_OPERATION_STATUS.FAILED,
    })
    expect(manager.templates.value).toEqual([original])
    expect(JSON.parse(localStorage.getItem('whatsapp_templates'))).toEqual([original])
    expect(mocks.feedback.success).not.toHaveBeenCalled()
  })

  test.each([401, 403])('%i 删除明确返回 local_only 且不提示同步成功', async (status) => {
    mocks.api.put.mockRejectedValue({ response: { status, data: { error: 'denied' } } })
    const manager = useTemplateManagement()
    manager.templates.value = [template()]

    await expect(manager.deleteTemplate('weekly-meeting')).resolves.toMatchObject({
      status: TEMPLATE_OPERATION_STATUS.LOCAL_ONLY,
      error: { status },
    })
    expect(manager.templates.value).toEqual([])
    expect(mocks.feedback.success).not.toHaveBeenCalled()
    expect(mocks.feedback.error).toHaveBeenCalledWith(
      '没有管理员权限，模板仅从本机删除，服务器未同步',
      { duration: 0 },
    )
  })
})
