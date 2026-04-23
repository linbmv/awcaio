import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import ReportLedgerMiniPanel from './ReportLedgerMiniPanel.vue'

const {
  reportOpsStoreMock,
  reportOperationsMock,
  userStoreMock,
  getAuthHeadersMock,
} = vi.hoisted(() => ({
  reportOpsStoreMock: {
    pinnedGroupIds: ['group@g.us'],
  },
  reportOperationsMock: {
    toggleRecordLock: vi.fn(),
    auditGroup: vi.fn(),
    addNoKeywordAsKeyword: vi.fn(),
    addNoKeywordAsNormalization: vi.fn(),
    dismissNoKeywordItems: vi.fn(),
    linkUser: vi.fn(),
  },
  userStoreMock: {
    users: [],
    fetchUsers: vi.fn(),
  },
  getAuthHeadersMock: vi.fn(() => ({ Authorization: 'Bearer test-token' })),
}))

vi.mock('../../stores/report-ops-store', () => ({
  useReportOpsStore: () => reportOpsStoreMock,
}))

vi.mock('../../composables/use-report-operations', () => ({
  useReportOperations: () => reportOperationsMock,
}))

vi.mock('../../stores/user-store', () => ({
  useUserStore: () => userStoreMock,
}))

vi.mock('../../services/api', () => ({
  getAuthHeaders: () => getAuthHeadersMock(),
}))

function createJsonResponse(payload, ok = true) {
  return {
    ok,
    async json() {
      return payload
    },
  }
}

describe('ReportLedgerMiniPanel', () => {
  beforeEach(() => {
    reportOpsStoreMock.pinnedGroupIds = ['group@g.us']
    userStoreMock.users = []
    userStoreMock.fetchUsers.mockReset().mockResolvedValue([])
    reportOperationsMock.toggleRecordLock.mockReset()
    reportOperationsMock.auditGroup.mockReset()
    reportOperationsMock.addNoKeywordAsKeyword.mockReset()
    reportOperationsMock.addNoKeywordAsNormalization.mockReset()
    reportOperationsMock.dismissNoKeywordItems.mockReset()
    reportOperationsMock.linkUser.mockReset()
    getAuthHeadersMock.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('通过自动成功项时会携带行上下文并刷新用户列表', async () => {
    let allModeLoads = 0
    const fetchMock = vi.fn(async (url, options = {}) => {
      const method = options?.method || 'GET'
      if (method === 'POST') {
        return createJsonResponse({ success: true })
      }

      if (String(url).includes('mode=all')) {
        allModeLoads += 1
        return createJsonResponse({
          success: true,
          businessDate: '2026-03-30',
          ledger: allModeLoads === 1
            ? [{
              id: 'success-group@g.us-u2-2026-03-30-读经完成',
              type: 'auto_success',
              groupId: 'group@g.us',
              groupName: '测试群',
              userId: 'u2',
              userName: '文文',
              recordId: 'rec-success',
              parsedDate: '2026-03-30',
              date: '2026-03-30',
              messageId: 'msg-success',
              rawText: '读经完成',
              days: 1,
              locked: false,
            }]
            : [],
          pendingQueue: [],
        })
      }

      return createJsonResponse({
        success: true,
        businessDate: '2026-03-30',
        pendingQueue: [],
        ledger: [],
      })
    })

    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(ReportLedgerMiniPanel)
    await flushPromises()

    expect(userStoreMock.fetchUsers).toHaveBeenCalledTimes(1)

    const modeButtons = wrapper.findAll('.btn-mode')
    await modeButtons[1].trigger('click')
    await flushPromises()

    const beforePassFetchUsers = userStoreMock.fetchUsers.mock.calls.length
    await wrapper.find('.btn-inline').trigger('click')
    await flushPromises()

    const passCall = fetchMock.mock.calls.find(([, options]) => options?.method === 'POST')
    expect(passCall).toBeTruthy()

    const [, requestOptions] = passCall
    const body = JSON.parse(requestOptions.body)
    expect(body.ids).toEqual(['success-group@g.us-u2-2026-03-30-读经完成'])
    expect(body.rows).toEqual([
      expect.objectContaining({
        id: 'success-group@g.us-u2-2026-03-30-读经完成',
        userId: 'u2',
        recordId: 'rec-success',
        groupId: 'group@g.us',
        parsedDate: '2026-03-30',
        messageId: 'msg-success',
        rawText: '读经完成',
        days: 1,
        locked: false,
      }),
    ])
    expect(userStoreMock.fetchUsers.mock.calls.length).toBe(beforePassFetchUsers + 1)
  })
})
