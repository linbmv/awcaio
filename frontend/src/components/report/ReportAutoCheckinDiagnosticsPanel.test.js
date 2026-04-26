import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportAutoCheckinDiagnosticsPanel from './ReportAutoCheckinDiagnosticsPanel.vue'

const { apiServiceMock } = vi.hoisted(() => ({
  apiServiceMock: {
    exportAutoCheckinDiagnostics: vi.fn(),
    getAutoCheckinDiagnosticsLogs: vi.fn(),
  }
}))

vi.mock('../../services/api', () => ({
  default: apiServiceMock,
}))

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0))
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
})
