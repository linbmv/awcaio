import { beforeEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ReportSummaryPanel from './ReportSummaryPanel.vue'

const { apiServiceMock, opsMock, userStoreMock, liveStoreMock } = vi.hoisted(() => ({
  apiServiceMock: {
    getReadingStateHealth: vi.fn(),
    getReadingStateTimeline: vi.fn(),
  },
  opsMock: {
    loadGroups: vi.fn(),
    loadOverview: vi.fn(),
    loadGroupDetail: vi.fn(),
    refreshGroup: vi.fn(),
    rerunStatistics: vi.fn(),
    toggleRecordLock: vi.fn(),
    loadKeywords: vi.fn(),
    saveKeywords: vi.fn(),
    saveMonitoredGroups: vi.fn(),
    addNoKeywordAsKeyword: vi.fn(),
    addNoKeywordAsNormalization: vi.fn(),
    dismissNoKeywordItems: vi.fn(),
    loadContacts: vi.fn(),
    linkUser: vi.fn(),
    unlinkUser: vi.fn(),
  },
  userStoreMock: {
    users: [],
    fetchUsers: vi.fn(),
    fetchUserById: vi.fn(),
  },
  liveStoreMock: {
    versions: { users: 0, overview: 0, groupDetail: 0 },
    connectionStatus: 'connected',
    connectionText: '实时同步已连接',
    lastEvent: null,
    retain: vi.fn(),
    release: vi.fn(),
  },
}))

vi.mock('../composables/use-report-operations', () => ({
  useReportOperations: () => opsMock,
}))

vi.mock('../stores/user-store', () => ({
  useUserStore: () => userStoreMock,
}))

vi.mock('../stores/checkin-live-store', () => ({
  useCheckinLiveStore: () => liveStoreMock,
}))

vi.mock('../services/api', () => ({
  default: apiServiceMock,
}))

vi.mock('./report/ReportGroupOverviewGrid.vue', () => ({
  default: { name: 'ReportGroupOverviewGrid', template: '<div class="grid-stub" />' }
}))

vi.mock('./report/ReportPendingQueue.vue', () => ({
  default: { name: 'ReportPendingQueue', template: '<div class="queue-stub" />' }
}))

vi.mock('./report/ReportAutoCheckinDiagnosticsPanel.vue', () => ({
  default: { name: 'ReportAutoCheckinDiagnosticsPanel', template: '<div class="diagnostics-stub" />' }
}))

vi.mock('./report/ReportGroupDetailDrawer.vue', () => ({
  default: {
    name: 'ReportGroupDetailDrawer',
    emits: ['open-timeline'],
    template: '<button class="drawer-stub" @click="$emit(\'open-timeline\', { id: \'user-1\', name: \'林小芳\' })">打开时间线</button>'
  }
}))

vi.mock('./report/ReportContactMappingModal.vue', () => ({
  default: { name: 'ReportContactMappingModal', template: '<div class="mapping-stub" />' }
}))

vi.mock('./DeviceManager.vue', () => ({
  default: { name: 'DeviceManager', template: '<div class="device-stub" />' }
}))

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe('ReportSummaryPanel', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()

    userStoreMock.users = []
    userStoreMock.fetchUsers.mockReset().mockResolvedValue([])
    userStoreMock.fetchUserById.mockReset().mockResolvedValue(null)
    liveStoreMock.retain.mockReset()
    liveStoreMock.release.mockReset()
    liveStoreMock.versions = { users: 0, overview: 0, groupDetail: 0 }
    liveStoreMock.lastEvent = null
    liveStoreMock.connectionStatus = 'connected'
    liveStoreMock.connectionText = '实时同步已连接'
    apiServiceMock.getReadingStateHealth.mockReset().mockResolvedValue({
      data: { success: true, healthy: true, files: [] }
    })
    apiServiceMock.getReadingStateTimeline.mockReset().mockResolvedValue({
      data: {
        success: true,
        timeline: [
          {
            id: 'timeline-1',
            label: '人工裁定',
            createdAt: '2026-04-24T10:00:00.000Z',
            description: '管理员在报告汇总中查看历史',
          }
        ]
      }
    })

    opsMock.loadGroups.mockReset().mockResolvedValue([
      { id: 'group@g.us', name: '测试群' }
    ])
    opsMock.loadOverview.mockReset().mockResolvedValue(undefined)
    opsMock.loadGroupDetail.mockReset().mockResolvedValue(undefined)
    opsMock.refreshGroup.mockReset().mockResolvedValue({ message: '刷新完成' })
    opsMock.rerunStatistics.mockReset().mockResolvedValue(undefined)
    opsMock.toggleRecordLock.mockReset().mockResolvedValue(undefined)
    opsMock.loadKeywords.mockReset().mockResolvedValue({
      monitoredGroups: ['group@g.us'],
      keywords: ['读经完成'],
      normalizationRules: [{ from: '全部已读', to: '全部读经完成', enabled: true }]
    })
    opsMock.saveKeywords.mockReset().mockImplementation(async config => config)
    opsMock.saveMonitoredGroups.mockReset().mockResolvedValue({ monitoredGroups: ['group@g.us'] })
    opsMock.addNoKeywordAsKeyword.mockReset().mockResolvedValue({ success: true })
    opsMock.addNoKeywordAsNormalization.mockReset().mockResolvedValue({ success: true })
    opsMock.dismissNoKeywordItems.mockReset().mockResolvedValue({ success: true })
    opsMock.loadContacts.mockReset().mockResolvedValue([])
    opsMock.linkUser.mockReset().mockResolvedValue(undefined)
    opsMock.unlinkUser.mockReset().mockResolvedValue(undefined)

    vi.stubGlobal('alert', vi.fn())
    vi.stubGlobal('prompt', vi.fn())
    vi.stubGlobal('confirm', vi.fn(() => true))
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => '[]'),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    })
  })

  test('头部统一入口可打开统一配置面板并透传配置', async () => {
    const wrapper = mount(ReportSummaryPanel)
    await flushPromises()

    const header = wrapper.findComponent({ name: 'ReportWorkbenchHeader' })
    await header.vm.$emit('open-config')
    await flushPromises()

    const modal = wrapper.findComponent({ name: 'ReportAutoCheckinConfigModal' })
    expect(modal.exists()).toBe(true)
    expect(modal.props('modelValue')).toBe(true)
    expect(modal.props('config')).toEqual(expect.objectContaining({
      keywords: ['读经完成'],
      normalizationRules: [
        { from: '全部已读', to: '全部读经完成', enabled: true }
      ]
    }))
  })

  test('保存统一配置时只调用一次保存入口并关闭弹窗', async () => {
    const wrapper = mount(ReportSummaryPanel)
    await flushPromises()

    const header = wrapper.findComponent({ name: 'ReportWorkbenchHeader' })
    await header.vm.$emit('open-config')
    await flushPromises()

    const modal = wrapper.findComponent({ name: 'ReportAutoCheckinConfigModal' })
    const payload = {
      monitoredGroups: ['group@g.us'],
      keywords: ['新关键词'],
      normalizationRules: [
        { from: '都已读了', to: '全部读经完成', enabled: false }
      ]
    }

    opsMock.saveKeywords.mockResolvedValue(payload)

    await modal.vm.$emit('save', payload)
    await flushPromises()

    expect(opsMock.saveKeywords).toHaveBeenCalledTimes(1)
    expect(opsMock.saveKeywords).toHaveBeenCalledWith(payload)
    expect(globalThis.alert).not.toHaveBeenCalled()

    const modalAfterSave = wrapper.findComponent({ name: 'ReportAutoCheckinConfigModal' })
    expect(modalAfterSave.props('modelValue')).toBe(false)
    expect(modalAfterSave.props('config')).toEqual(payload)
  })

  test('会显示关键数据文件健康状态', async () => {
    apiServiceMock.getReadingStateHealth.mockResolvedValue({
      data: {
        success: true,
        healthy: false,
        files: [
          { fileName: 'checkin-records.json', healthy: false, error: 'invalid_json' }
        ]
      }
    })

    const wrapper = mount(ReportSummaryPanel)
    await flushPromises()

    expect(wrapper.text()).toContain('关键数据文件异常 1 项')
    expect(wrapper.text()).toContain('checkin-records.json')
  })

  test('状态时间线入口已迁移到报告汇总区域', async () => {
    const wrapper = mount(ReportSummaryPanel)
    await flushPromises()

    expect(wrapper.text()).toContain('打开时间线')
    await wrapper.find('.drawer-stub').trigger('click')
    await flushPromises()

    expect(apiServiceMock.getReadingStateTimeline).toHaveBeenCalledWith('user-1')
    expect(wrapper.text()).toContain('状态时间线')
    expect(wrapper.text()).toContain('林小芳')
    expect(wrapper.text()).toContain('人工裁定')
  })
})
