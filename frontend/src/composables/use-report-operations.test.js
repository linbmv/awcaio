import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useReportOperations } from './use-report-operations'
import { useReportOpsStore } from '../stores/report-ops-store'

const { apiServiceMock } = vi.hoisted(() => ({
  apiServiceMock: {
    getStatisticsPreview: vi.fn()
  }
}))

const { httpClientMock } = vi.hoisted(() => ({
  httpClientMock: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    request: vi.fn()
  }
}))

vi.mock('../services/api', () => ({
  default: apiServiceMock,
  getAuthHeaders: () => ({ Authorization: 'Bearer test-token' }),
  resolvePreferredGroupId: vi.fn((config = {}, fallbackGroupId = '') => {
    const monitoredGroups = Array.isArray(config?.monitoredGroups) ? config.monitoredGroups : []
    return monitoredGroups[0] || fallbackGroupId || ''
  })
}))

vi.mock('../services/http-client', () => ({
  default: httpClientMock,
  getAuthHeaders: () => ({ Authorization: 'Bearer test-token' }),
  resolveAccessToken: () => 'test-token'
}))

function createLocalStorageMock() {
  const storage = new Map()

  return {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null
    },
    setItem(key, value) {
      storage.set(key, String(value))
    },
    removeItem(key) {
      storage.delete(key)
    },
    clear() {
      storage.clear()
    }
  }
}

function makeAxiosError(status, payload) {
  const error = new Error(payload?.message || payload?.error || `HTTP ${status}`)
  error.response = { status, data: payload }
  return error
}

describe('useReportOperations', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createLocalStorageMock())
    setActivePinia(createPinia())
    localStorage.clear()
    vi.restoreAllMocks()
    apiServiceMock.getStatisticsPreview.mockReset()
    httpClientMock.get.mockReset()
    httpClientMock.post.mockReset()
    httpClientMock.put.mockReset()
    httpClientMock.delete.mockReset()
    httpClientMock.request.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('loadGroupDetail 成功时将 statisticsPreview 合并进 detail 状态', async () => {
    const groupId = 'group-1@g.us'
    const today = new Date().toISOString().split('T')[0]
    const preview = {
      text: '📊 *读经提醒*\n\n@alice 今日未读',
      summary: {
        remindableUsers: 2,
        mentionableUsers: 1,
        textOnlyUsers: 1
      },
      mentionableUsers: [
        { userId: 1, name: 'alice', mentionJid: 'alice@s.whatsapp.net', textLabel: '@alice' }
      ],
      textOnlyUsers: [
        { userId: 2, name: 'bob', mentionJid: null, textLabel: '@bob' }
      ]
    }

    apiServiceMock.getStatisticsPreview.mockResolvedValue({ data: preview })

    httpClientMock.get.mockImplementation((url, config = {}) => {
      if (url === '/whatsapp/auto-checkin/messages') {
        return Promise.resolve({ data: { messages: [{ id: 'm-1', message: '读经完成' }] } })
      }
      if (url === '/whatsapp/auto-checkin/records') {
        const sourceType = config?.params?.sourceType
        if (sourceType === 'auto') {
          return Promise.resolve({ data: { records: [{ id: 'auto-1', date: '2026-03-14', locked: false }] } })
        }
        return Promise.resolve({ data: { records: [{ id: 'r-1', date: today, locked: true }] } })
      }
      return Promise.resolve({ data: {} })
    })

    const store = useReportOpsStore()
    const ops = useReportOperations()

    await ops.loadGroupDetail(groupId)

    expect(apiServiceMock.getStatisticsPreview).toHaveBeenCalledWith(groupId)
    expect(store.detailByGroupId[groupId]).toMatchObject({
      messages: [{ id: 'm-1', message: '读经完成' }],
      records: [{ id: 'r-1', date: today, locked: true }],
      autoRecords: [{ id: 'auto-1', date: '2026-03-14', locked: false }],
      statisticsPreview: preview,
      statisticsPreviewError: ''
    })
    expect(store.errorByGroupId[groupId]).toBeUndefined()
    expect(store.loadingByGroupId[groupId]?.detail).toBe(false)
  })

  test('loadGroupDetail 获取 preview 失败时仍保留主详情并写入预览错误', async () => {
    const groupId = 'group-2@g.us'
    const today = new Date().toISOString().split('T')[0]

    apiServiceMock.getStatisticsPreview.mockResolvedValue({
      data: { error: '统计预览加载失败' }
    })

    httpClientMock.get.mockImplementation((url, config = {}) => {
      if (url === '/whatsapp/auto-checkin/messages') {
        return Promise.resolve({ data: { messages: [{ id: 'm-2', message: '补读完成' }] } })
      }
      if (url === '/whatsapp/auto-checkin/records') {
        const sourceType = config?.params?.sourceType
        if (sourceType === 'auto') {
          return Promise.resolve({ data: { records: [] } })
        }
        return Promise.resolve({ data: { records: [{ id: 'r-2', date: today, locked: false }] } })
      }
      return Promise.resolve({ data: {} })
    })

    const store = useReportOpsStore()
    const ops = useReportOperations()

    await ops.loadGroupDetail(groupId)

    expect(store.detailByGroupId[groupId]).toMatchObject({
      messages: [{ id: 'm-2', message: '补读完成' }],
      records: [{ id: 'r-2', date: today, locked: false }],
      autoRecords: [],
      statisticsPreview: null,
      statisticsPreviewError: '统计预览加载失败'
    })
    expect(store.errorByGroupId[groupId]).toBeUndefined()
    expect(store.loadingByGroupId[groupId]?.detail).toBe(false)
  })

  test('refreshGroup 刷新失败时抛出明确错误信息并写入 store', async () => {
    const store = useReportOpsStore()
    store.setPinnedGroupIds(['group-1@g.us'])

    // 批量补扫已下线：refreshGroup 现在只重拉详情+总览，失败来自详情接口
    httpClientMock.get.mockImplementation((url) => {
      if (String(url).startsWith('/whatsapp/auto-checkin/messages')) {
        return Promise.reject(makeAxiosError(400, {
          success: false,
          message: 'WhatsApp 尚未完成连接，请先扫码登录后再重试刷新'
        }))
      }
      return Promise.resolve({ data: {} })
    })

    const ops = useReportOperations()

    await expect(ops.refreshGroup('group-1@g.us')).rejects.toThrow('WhatsApp 尚未完成连接，请先扫码登录后再重试刷新')
    expect(store.errorByGroupId['group-1@g.us']).toBe('WhatsApp 尚未完成连接，请先扫码登录后再重试刷新')
  })

  test('loadKeywords 返回包含 normalizationRules 的配置对象', async () => {
    httpClientMock.get.mockResolvedValue({
      data: {
        config: {
          keywords: ['读经完成'],
          normalizationRules: [{ from: '都已读了', to: '全部读经完成', enabled: true }]
        }
      }
    })

    const ops = useReportOperations()
    const config = await ops.loadKeywords()

    expect(config).toEqual({
      keywords: ['读经完成'],
      normalizationRules: [{ from: '都已读了', to: '全部读经完成', enabled: true }]
    })
    expect(httpClientMock.get).toHaveBeenCalledWith('/whatsapp/auto-checkin/config')
  })

  test('saveKeywords 可提交 normalizationRules 并返回保存结果', async () => {
    httpClientMock.post.mockResolvedValue({
      data: {
        config: {
          keywords: ['读经完成'],
          normalizationRules: [{ from: '全部已读', to: '全部读经完成', enabled: true }]
        }
      }
    })

    const ops = useReportOperations()
    const payload = {
      keywords: ['读经完成'],
      normalizationRules: [{ from: '全部已读', to: '全部读经完成', enabled: true }]
    }

    const saved = await ops.saveKeywords(payload)

    expect(saved).toEqual({
      keywords: ['读经完成'],
      normalizationRules: [{ from: '全部已读', to: '全部读经完成', enabled: true }]
    })
    expect(httpClientMock.post).toHaveBeenCalledWith('/whatsapp/auto-checkin/config', payload)
  })

  test('unignoreIdentitySender 会提交取消忽略请求', async () => {
    httpClientMock.delete.mockResolvedValue({
      data: { success: true, ignoredSenders: [] }
    })

    const ops = useReportOperations()
    const result = await ops.unignoreIdentitySender({
      groupId: 'group@g.us',
      senderJid: '8613700000001@s.whatsapp.net'
    })

    expect(result).toEqual({ success: true, ignoredSenders: [] })
    expect(httpClientMock.delete).toHaveBeenCalledWith('/whatsapp/auto-checkin/ignored-senders', {
      data: {
        groupId: 'group@g.us',
        senderJid: '8613700000001@s.whatsapp.net'
      }
    })
  })

  test('linkUser 先确保联系人存在，再调用唯一联系人绑定入口', async () => {
    httpClientMock.request.mockImplementation(({ url, method, data }) => {
      if (url === '/contacts/ensure-whatsapp-identity') {
        expect(method).toBe('POST')
        expect(data).toEqual({
          whatsappId: '8613900000000@s.whatsapp.net',
          displayName: '张三',
          phone: ''
        })
        return Promise.resolve({ data: { success: true, contact: { id: 'c-1' } } })
      }
      if (url === '/contacts/c-1/link-user') {
        expect(method).toBe('POST')
        expect(data).toEqual({ userId: 'u-1' })
        return Promise.resolve({ data: { success: true } })
      }
      return Promise.reject(new Error(`unexpected ${url}`))
    })

    const ops = useReportOperations()
    const result = await ops.linkUser('u-1', '8613900000000@s.whatsapp.net', { displayName: '张三' })

    expect(result).toEqual({ success: true })
    expect(httpClientMock.post).not.toHaveBeenCalledWith('/whatsapp/link-contact', expect.anything())
    expect(httpClientMock.request).toHaveBeenCalledTimes(2)
  })
})
