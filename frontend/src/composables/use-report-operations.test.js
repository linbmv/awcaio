import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useReportOperations } from './use-report-operations'
import { useReportOpsStore } from '../stores/report-ops-store'

const { apiServiceMock } = vi.hoisted(() => ({
  apiServiceMock: {
    auditCheckins: vi.fn(),
    getStatisticsPreview: vi.fn()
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

describe('useReportOperations', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createLocalStorageMock())
    setActivePinia(createPinia())
    localStorage.clear()
    vi.restoreAllMocks()
    apiServiceMock.auditCheckins.mockReset()
    apiServiceMock.getStatisticsPreview.mockReset()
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

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'm-1', message: '读经完成' }]
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          records: [{ id: 'r-1', date: today, locked: true }]
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          records: [{ id: 'auto-1', date: '2026-03-14', locked: false }]
        })
      })

    vi.stubGlobal('fetch', fetchMock)

    const store = useReportOpsStore()
    const ops = useReportOperations()

    await ops.loadGroupDetail(groupId)

    expect(apiServiceMock.getStatisticsPreview).toHaveBeenCalledWith(groupId)
    expect(store.detailByGroupId[groupId]).toMatchObject({
      messages: [{ id: 'm-1', message: '读经完成' }],
      records: [{ id: 'r-1', date: today, locked: true }],
      autoRecords: [{ id: 'auto-1', date: '2026-03-14', locked: false }],
      statisticsPreview: preview,
      statisticsPreviewError: '',
      auditResult: null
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

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'm-2', message: '补读完成' }]
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          records: [{ id: 'r-2', date: today, locked: false }]
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          records: []
        })
      })

    vi.stubGlobal('fetch', fetchMock)

    const store = useReportOpsStore()
    const ops = useReportOperations()

    await ops.loadGroupDetail(groupId)

    expect(store.detailByGroupId[groupId]).toMatchObject({
      messages: [{ id: 'm-2', message: '补读完成' }],
      records: [{ id: 'r-2', date: today, locked: false }],
      autoRecords: [],
      statisticsPreview: null,
      statisticsPreviewError: '统计预览加载失败',
      auditResult: null
    })
    expect(store.errorByGroupId[groupId]).toBeUndefined()
    expect(store.loadingByGroupId[groupId]?.detail).toBe(false)
  })

  test('refreshGroup 刷新失败时抛出后端明确错误信息并写入 store', async () => {
    const store = useReportOpsStore()
    store.setPinnedGroupIds(['group-1@g.us'])

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({
          success: false,
          message: 'WhatsApp 尚未完成连接，请先扫码登录后再重试刷新'
        })
      })

    vi.stubGlobal('fetch', fetchMock)

    const ops = useReportOperations()

    await expect(ops.refreshGroup('group-1@g.us')).rejects.toThrow('WhatsApp 尚未完成连接，请先扫码登录后再重试刷新')
    expect(store.errorByGroupId['group-1@g.us']).toBe('WhatsApp 尚未完成连接，请先扫码登录后再重试刷新')
  })

  test('loadKeywords 返回包含 normalizationRules 的配置对象', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        config: {
          keywords: ['读经完成'],
          normalizationRules: [{ from: '都已读了', to: '全部读经完成', enabled: true }]
        }
      })
    })

    vi.stubGlobal('fetch', fetchMock)
    const ops = useReportOperations()

    const config = await ops.loadKeywords()

    expect(config).toEqual({
      keywords: ['读经完成'],
      normalizationRules: [{ from: '都已读了', to: '全部读经完成', enabled: true }]
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/whatsapp/auto-checkin/config', expect.any(Object))
  })

  test('saveKeywords 可提交 normalizationRules 并返回保存结果', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        config: {
          keywords: ['读经完成'],
          normalizationRules: [{ from: '全部已读', to: '全部读经完成', enabled: true }]
        }
      })
    })

    vi.stubGlobal('fetch', fetchMock)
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
    expect(fetchMock).toHaveBeenCalledWith('/api/whatsapp/auto-checkin/config', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify(payload)
    }))
  })
})
