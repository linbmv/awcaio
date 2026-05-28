import { beforeEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ReportSummaryPanel from './ReportSummaryPanel.vue'
import { useFeedbackStore } from '../stores/feedback-store'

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
    loadAmbiguousDuplicates: vi.fn(),
    mergeAmbiguousDuplicate: vi.fn(),
    linkUser: vi.fn(),
    unlinkUser: vi.fn(),
    markSenderAsReadingUser: vi.fn(),
    ignoreIdentitySender: vi.fn(),
    unignoreIdentitySender: vi.fn(),
  },
  userStoreMock: {
    users: [],
    userGroupMap: {},
    fetchUsers: vi.fn(),
    fetchUserById: vi.fn(),
    updateUser: vi.fn(),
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

vi.mock('./report/ReportWhatsappIdentityPanel.vue', () => ({
  default: {
    name: 'ReportWhatsappIdentityPanel',
    props: ['ignoredSenders', 'ambiguousContactRows'],
    emits: ['bind-user', 'complete-user', 'create-user', 'ignore-sender', 'unignore-sender', 'update-user-group', 'merge-ambiguous-contact'],
    template: `
      <div class="identity-panel-stub">
        <span class="ignored-count">{{ ignoredSenders.length }}</span>
        <span class="ambiguous-count">{{ ambiguousContactRows.length }}</span>
        <button class="identity-bind" @click="$emit('bind-user', { user: { id: 'u1' }, whatsappId: '8613800000000@s.whatsapp.net' })">绑定</button>
        <button class="identity-complete" @click="$emit('complete-user', { id: 'u2', whatsapp_contact_id: '8613900000000@s.whatsapp.net' })">补全</button>
        <button class="identity-create" @click="$emit('create-user', { groupId: 'group@g.us', senderId: '8613700000000@s.whatsapp.net', senderName: '新用户' })">创建</button>
        <button class="identity-ignore" @click="$emit('ignore-sender', { groupId: 'group@g.us', senderId: '8613700000001@s.whatsapp.net', senderName: '忽略用户' })">忽略</button>
        <button class="identity-unignore" @click="$emit('unignore-sender', { groupId: 'group@g.us', senderJid: '8613700000001@s.whatsapp.net', displayName: '忽略用户' })">取消忽略</button>
        <button class="identity-group" @click="$emit('update-user-group', { user: { id: 'u3' }, groupId: 'group@g.us' })">固定群组</button>
        <button class="identity-merge" @click="$emit('merge-ambiguous-contact', { sourceId: 'ct-sheet-grace', sourceName: 'Ling, Grace', targetId: 'ct-user-grace', targetName: 'Grace' })">合并身份</button>
      </div>
    `
  }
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
    userStoreMock.userGroupMap = {}
    userStoreMock.fetchUsers.mockReset().mockResolvedValue([])
    userStoreMock.fetchUserById.mockReset().mockResolvedValue(null)
    userStoreMock.updateUser.mockReset().mockResolvedValue({ id: 'u3', primaryGroupId: 'group@g.us' })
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
      normalizationRules: [{ from: '全部已读', to: '全部读经完成', enabled: true }],
      ignoredSenders: [
        {
          groupId: 'group@g.us',
          senderJid: '8613700000001@s.whatsapp.net',
          displayName: '忽略用户',
        }
      ]
    })
    opsMock.saveKeywords.mockReset().mockImplementation(async config => config)
    opsMock.saveMonitoredGroups.mockReset().mockResolvedValue({ monitoredGroups: ['group@g.us'] })
    opsMock.addNoKeywordAsKeyword.mockReset().mockResolvedValue({ success: true })
    opsMock.addNoKeywordAsNormalization.mockReset().mockResolvedValue({ success: true })
    opsMock.dismissNoKeywordItems.mockReset().mockResolvedValue({ success: true })
    opsMock.loadContacts.mockReset().mockResolvedValue([])
    opsMock.loadAmbiguousDuplicates.mockReset().mockResolvedValue([])
    opsMock.mergeAmbiguousDuplicate.mockReset().mockResolvedValue({ success: true })
    opsMock.linkUser.mockReset().mockResolvedValue(undefined)
    opsMock.unlinkUser.mockReset().mockResolvedValue(undefined)
    opsMock.markSenderAsReadingUser.mockReset().mockResolvedValue({ success: true })
    opsMock.ignoreIdentitySender.mockReset().mockResolvedValue({ success: true })
    opsMock.unignoreIdentitySender.mockReset().mockResolvedValue({ success: true })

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

  test('WhatsApp 身份面板只执行身份绑定、创建读经用户与忽略发送者操作', async () => {
    const wrapper = mount(ReportSummaryPanel)
    await flushPromises()

    await wrapper.find('.identity-bind').trigger('click')
    await flushPromises()
    expect(opsMock.linkUser).toHaveBeenCalledWith('u1', '8613800000000@s.whatsapp.net')

    await wrapper.find('.identity-complete').trigger('click')
    await flushPromises()
    expect(opsMock.linkUser).toHaveBeenCalledWith('u2', '8613900000000@s.whatsapp.net')

    await wrapper.find('.identity-create').trigger('click')
    await flushPromises()
    expect(opsMock.markSenderAsReadingUser).toHaveBeenCalledWith(expect.objectContaining({
      senderId: '8613700000000@s.whatsapp.net'
    }))

    await wrapper.find('.identity-ignore').trigger('click')
    await flushPromises()
    expect(opsMock.ignoreIdentitySender).toHaveBeenCalledWith(expect.objectContaining({
      senderId: '8613700000001@s.whatsapp.net'
    }))

    await wrapper.find('.identity-unignore').trigger('click')
    await flushPromises()
    expect(opsMock.unignoreIdentitySender).toHaveBeenCalledWith(expect.objectContaining({
      senderJid: '8613700000001@s.whatsapp.net'
    }))

    await wrapper.find('.identity-group').trigger('click')
    await flushPromises()
    expect(userStoreMock.updateUser).toHaveBeenCalledWith('u3', { primaryGroupId: 'group@g.us' })
  })

  test('WhatsApp 身份面板可处理疑似重复读经用户身份合并', async () => {
    opsMock.loadAmbiguousDuplicates.mockResolvedValue([
      {
        id: 'ambiguous:ct-sheet-grace',
        sourceId: 'ct-sheet-grace',
        sourceName: 'Ling, Grace',
        targetContacts: [{ id: 'ct-user-grace', name: 'Grace' }],
        defaultTargetId: 'ct-user-grace',
      }
    ])

    const wrapper = mount(ReportSummaryPanel)
    await flushPromises()

    expect(wrapper.find('.ambiguous-count').text()).toBe('1')

    await wrapper.find('.identity-merge').trigger('click')
    await flushPromises()
    useFeedbackStore().resolveConfirm(true)
    await flushPromises()

    expect(opsMock.mergeAmbiguousDuplicate).toHaveBeenCalledWith({
      sourceId: 'ct-sheet-grace',
      targetId: 'ct-user-grace',
    })
    expect(opsMock.loadAmbiguousDuplicates).toHaveBeenCalledTimes(2)
  })
})
