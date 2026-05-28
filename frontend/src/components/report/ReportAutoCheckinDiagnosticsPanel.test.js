import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportAutoCheckinDiagnosticsPanel from './ReportAutoCheckinDiagnosticsPanel.vue'

const { apiServiceMock } = vi.hoisted(() => ({
  apiServiceMock: {
    exportAutoCheckinDiagnostics: vi.fn(),
    getAutoCheckinDiagnosticsLogs: vi.fn(),
    getAutoCheckinMessages: vi.fn(),
    getAutoCheckinRecords: vi.fn(),
    getUsers: vi.fn(),
    getContacts: vi.fn(),
    getAutoCheckinConfig: vi.fn(),
  }
}))

vi.mock('../../services/api', () => ({
  default: apiServiceMock,
}))

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function stubDownloadRuntime() {
  const click = vi.fn()
  const anchor = { click, href: '', download: '' }
  const originalCreateElement = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(tag => {
    return tag === 'a' ? anchor : originalCreateElement(tag)
  })
  vi.stubGlobal('Blob', vi.fn(parts => ({ parts })))
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:diagnostics'),
    revokeObjectURL: vi.fn(),
  })
  return { anchor, click }
}

describe('ReportAutoCheckinDiagnosticsPanel', () => {
  beforeEach(() => {
    apiServiceMock.exportAutoCheckinDiagnostics.mockReset().mockResolvedValue({
      data: {
        success: true,
        diagnostics: {
          date: '2026-04-25',
          matchedUsers: [
            { id: 'u-1', name: '杨起圣' }
          ],
          userRecords: [
            {
              date: '2026-04-25',
              userId: 'u-1',
              userName: '杨起圣',
              content: '读经完成',
              source: 'whatsapp-auto',
              locked: false,
              messageId: 'm-1',
            }
          ],
          dayHealth: {
            totalRecords: 51,
            autoRecords: 51,
            lockedRecords: 0,
            recordStateMismatches: [
              { id: 'u-1', name: '杨起圣', unreadDays: 1, frozen: false }
            ]
          }
        }
      }
    })

    apiServiceMock.getAutoCheckinDiagnosticsLogs.mockReset().mockResolvedValue({
      data: {
        success: true,
        items: [
          {
            id: 'log-1',
            createdAt: '2026-04-25T14:35:56.000Z',
            phase: 'before_send',
            reason: 'statistics_reconciled',
            userName: '杨起圣',
          }
        ]
      }
    })

    apiServiceMock.getAutoCheckinMessages.mockReset().mockResolvedValue({
      data: { messages: [{ id: 'm-1', message: '读经完成', chatId: 'group-1@g.us' }] }
    })
    apiServiceMock.getAutoCheckinRecords.mockReset().mockResolvedValue({
      data: { records: [{ id: 'r-1', messageId: 'm-1', userId: 'u-1' }] }
    })
    apiServiceMock.getUsers.mockReset().mockResolvedValue({
      data: [{ id: 'u-1', name: '杨起圣', isRead: true, unreadDays: 0, frozen: false }]
    })
    apiServiceMock.getContacts.mockReset().mockResolvedValue({
      data: { contacts: [{ id: 'c-1', linkedUserIds: ['u-1'] }] }
    })
    apiServiceMock.getAutoCheckinConfig.mockReset().mockResolvedValue({
      data: { config: { monitoredGroups: ['group-1@g.us'], keywords: ['读经完成'] } }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('默认不加载诊断，管理打开排错后才查询原因和日志', async () => {
    const wrapper = mount(ReportAutoCheckinDiagnosticsPanel, {
      props: {
        groups: [{ id: 'group-1@g.us', name: '测试群' }]
      }
    })

    await flushPromises()

    expect(apiServiceMock.exportAutoCheckinDiagnostics).not.toHaveBeenCalled()
    expect(apiServiceMock.getAutoCheckinDiagnosticsLogs).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('发现状态不正常时使用')

    await wrapper.find('.diagnostics-toggle').trigger('click')
    await wrapper.find('.query-diagnostics').trigger('click')
    await wrapper.find('.load-logs').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(apiServiceMock.exportAutoCheckinDiagnostics).toHaveBeenCalledWith({
      date: expect.any(String)
    })
    expect(apiServiceMock.getAutoCheckinDiagnosticsLogs).toHaveBeenCalledWith({
      date: expect.any(String),
      limit: 200
    })

    expect(wrapper.text()).toContain('自动统计诊断')
    expect(wrapper.text()).toContain('正式记录')
    expect(wrapper.text()).toContain('51')
    expect(wrapper.text()).toContain('杨起圣')
    expect(wrapper.text()).toContain('statistics_reconciled')
    expect(wrapper.text()).toContain('发现状态不一致')
  })

  test('缺少 WhatsApp 身份的锁定记录会被单独提取到待处理区', async () => {
    apiServiceMock.exportAutoCheckinDiagnostics.mockResolvedValueOnce({
      data: {
        success: true,
        diagnostics: {
          date: '2026-05-27',
          matchedUsers: [],
          userRecords: [
            {
              id: 'locked-1',
              date: '2026-05-27',
              userName: '待确认新人',
              whatsappId: '',
              content: '读经完成',
              source: 'whatsapp-auto-pending-activation',
              locked: true,
              messageId: 'AC0472604B7900D66E7400B18BACBAAA',
            },
            {
              id: 'identity-complete',
              date: '2026-05-27',
              userName: 'Grace',
              whatsappId: '268100633157867@lid',
              content: '读经完成',
              source: 'whatsapp-auto-pending-activation',
              locked: true,
              messageId: 'identity-complete-message',
            },
            {
              id: 'normal-1',
              date: '2026-05-27',
              userName: '美清',
              content: '读经完成',
              source: 'whatsapp-auto',
              locked: false,
              messageId: 'm-2',
            }
          ],
          dayHealth: {
            totalRecords: 2,
            autoRecords: 2,
            lockedRecords: 1,
            recordStateMismatches: [],
            consistencyIssues: [],
          }
        }
      }
    })
    const wrapper = mount(ReportAutoCheckinDiagnosticsPanel)

    await wrapper.find('.diagnostics-toggle').trigger('click')
    await wrapper.find('.query-diagnostics').trigger('click')
    await flushPromises()
    await flushPromises()

    const panel = wrapper.find('.locked-record-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.text()).toContain('需要人工裁定的锁定记录')
    expect(panel.text()).toContain('待确认新人')
    expect(panel.text()).toContain('待补身份')
    expect(panel.text()).toContain('AC0472604B7900D66E7400B18BACBAAA')
    expect(panel.text()).not.toContain('Grace')
    expect(panel.text()).not.toContain('268100633157867@lid')
    expect(panel.text()).not.toContain('美清')
  })

  test('导出诊断 JSON 会下载完整排障证据包', async () => {
    const { anchor, click } = stubDownloadRuntime()
    const wrapper = mount(ReportAutoCheckinDiagnosticsPanel, {
      props: { groups: [{ id: 'group-1@g.us', name: '测试群' }] }
    })

    await wrapper.find('.diagnostics-toggle').trigger('click')
    await wrapper.find('.download-json').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(apiServiceMock.getAutoCheckinMessages).toHaveBeenCalledWith({
      fromDate: expect.stringMatching(/T00:00:00\.000Z$/),
      toDate: expect.stringMatching(/T23:59:59\.999Z$/),
      limit: 2000,
    })
    expect(apiServiceMock.getAutoCheckinRecords).toHaveBeenCalledWith({
      fromDate: expect.any(String),
      toDate: expect.any(String),
    })
    expect(apiServiceMock.getUsers).toHaveBeenCalled()
    expect(apiServiceMock.getContacts).toHaveBeenCalledWith({ page: 1, pageSize: 500 })
    expect(apiServiceMock.getAutoCheckinConfig).toHaveBeenCalled()
    expect(anchor.download).toMatch(/^auto-checkin-evidence-/)
    expect(click).toHaveBeenCalledTimes(1)

    const blobPayload = Blob.mock.calls[0][0][0]
    const bundle = JSON.parse(blobPayload)
    expect(bundle.schema).toBe('auto-checkin-evidence-bundle/v1')
    expect(bundle.files.whatsappMessages.items).toHaveLength(1)
    expect(bundle.files.checkinRecords.items).toHaveLength(1)
    expect(bundle.files.localUsers.items).toHaveLength(1)
    expect(bundle.files.contacts.items).toHaveLength(1)
    expect(bundle.files.autoCheckinConfig.config.keywords).toContain('读经完成')
    expect(bundle.files.autoCheckinDiagnostics.diagnostics.date).toBe('2026-04-25')
    expect(bundle.files.autoCheckinAuditLogs.items[0].id).toBe('log-1')
  })
})
