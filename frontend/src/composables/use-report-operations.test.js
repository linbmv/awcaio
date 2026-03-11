import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useReportOperations } from './use-report-operations'
import { useReportOpsStore } from '../stores/report-ops-store'

vi.mock('../services/api', () => ({
  default: {
    auditCheckins: vi.fn(),
  },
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

describe('useReportOperations.refreshGroup', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createLocalStorageMock())
    setActivePinia(createPinia())
    localStorage.clear()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('刷新失败时抛出后端明确错误信息并写入 store', async () => {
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
})
