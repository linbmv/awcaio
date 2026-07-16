import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
  feedback: {
    confirm: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  },
  focusTrap: vi.fn(),
  sender: null,
}))

vi.mock('../services/http-client', () => ({ default: harness.api }))
vi.mock('../composables/use-feedback', () => ({ useFeedback: () => harness.feedback }))
vi.mock('../composables/use-focus-trap', () => ({ useFocusTrap: harness.focusTrap }))
vi.mock('../composables/use-message-sender', () => ({
  resolveMessageRecipients: task => task?.resolvedRecipients || task?.recipients || [],
  useMessageSender: () => harness.sender,
}))

import MessageSenderPanel from './MessageSenderPanel.vue'

function createSenderState() {
  const state = {
    groups: ref([]),
    selectedGroupIds: ref(['group-1@g.us']),
    messageToSend: ref('普通消息'),
    sending: ref(false),
    selectedTemplate: ref(''),
    templates: ref([]),
    showTemplateModal: ref(false),
    editingTemplate: ref(null),
    templateForm: ref({ name: '', content: '' }),
    savingTemplate: ref(false),
    templateMutating: ref(false),
    scheduledMessages: ref([]),
    broadcastGroups: ref({ daily: [] }),
    showScheduleModal: ref(false),
    editingScheduleId: ref(null),
    scheduleSaving: ref(false),
    scheduleForm: ref({
      name: '',
      weekday: '*',
      time: '',
      recipients: [''],
      resolvedRecipients: [],
      broadcastGroup: '',
      template: '',
      variables: {
        includeDailyPlan: false,
        startDate: '',
        startChapter: 1,
        meetingDay: '',
      },
      enabled: true,
    }),
    loadTemplatesLocal: vi.fn(),
    loadScheduledMessages: vi.fn().mockResolvedValue(undefined),
    addBroadcastGroupMember: vi.fn().mockResolvedValue(undefined),
    removeBroadcastGroupMember: vi.fn().mockResolvedValue(undefined),
    applyTemplate: vi.fn(),
    openTemplateEditor: vi.fn(),
    saveTemplate: vi.fn(),
    deleteTemplate: vi.fn(),
    openScheduleEditor: vi.fn(),
    saveSchedule: vi.fn().mockResolvedValue(undefined),
    deleteSchedule: vi.fn(),
    toggleSchedule: vi.fn(),
    isScheduleMutating: vi.fn(() => false),
    isScheduleTriggering: vi.fn(() => false),
    getLastScheduleTriggerResult: vi.fn(() => null),
    triggerSchedule: vi.fn().mockResolvedValue(undefined),
    instantMessageSending: ref(false),
    sendInstantMessage: vi.fn().mockResolvedValue({
      status: 'success',
      summary: { total: 1, succeeded: 1, failed: 0 },
      results: [],
    }),
    sendMessageToGroups: vi.fn().mockResolvedValue(undefined),
    normalizeTemplatePlaceholders: vi.fn(value => value),
    validateScheduleTemplate: vi.fn(() => ({ valid: true })),
  }
  state.getBroadcastGroupRecipients = vi.fn(key => state.broadcastGroups.value[key] || [])
  return state
}

describe('MessageSenderPanel', () => {
  const wrappers = new Set()

  function mountPanel() {
    const wrapper = mount(MessageSenderPanel)
    wrappers.add(wrapper)
    return wrapper
  }

  beforeEach(() => {
    harness.sender = createSenderState()
    harness.api.get.mockReset().mockImplementation(async url => {
      if (url === '/whatsapp/groups') {
        return { data: { groups: [{ id: 'group-1@g.us', name: '测试群组' }] } }
      }
      if (url === '/whatsapp/contacts') return { data: { contacts: [] } }
      if (url === '/whatsapp/message-history') return { data: { messages: [] } }
      throw new Error(`unexpected request: ${url}`)
    })
    harness.api.post.mockReset().mockResolvedValue({ data: {} })
    harness.feedback.confirm.mockReset().mockResolvedValue(true)
    harness.feedback.error.mockReset()
    harness.feedback.success.mockReset()
    harness.focusTrap.mockClear()
    localStorage.clear()
  })

  afterEach(() => {
    for (const wrapper of wrappers) wrapper.unmount()
    wrappers.clear()
  })

  test('联系人名称补全请求遵守消息历史接口的 500 条上限', async () => {
    mountPanel()
    await flushPromises()

    expect(harness.api.get).toHaveBeenCalledWith('/whatsapp/message-history', {
      params: { limit: 500 },
    })
  })

  test('模板 modal 使用 scoped class，仍可通过遮罩关闭', async () => {
    harness.sender.showTemplateModal.value = true
    const wrapper = mountPanel()
    await flushPromises()

    const templateDialog = wrapper.get('[aria-labelledby="template-modal-title"]')
    expect(templateDialog.classes()).toEqual(expect.arrayContaining([
      'modal-overlay',
      'modal-overlay-priority',
    ]))
    expect(templateDialog.get('.utility-modal').exists()).toBe(true)
    expect(wrapper.findAll('[style]')).toHaveLength(0)

    await templateDialog.trigger('click')
    expect(harness.sender.showTemplateModal.value).toBe(false)
  })

  test('联系人选择保留真实 LID，展示号码仅使用 WhatsApp 返回身份', async () => {
    harness.api.get.mockImplementation(async url => {
      if (url === '/whatsapp/groups') return { data: { groups: [] } }
      if (url === '/whatsapp/contacts') {
        return { data: { contacts: [{ jid: '226297615757551@lid', waid: '8613800000000', name: '测试联系人' }] } }
      }
      if (url === '/whatsapp/message-history') return { data: { messages: [] } }
      throw new Error(`unexpected request: ${url}`)
    })
    localStorage.setItem('contactPhoneNumbers', JSON.stringify({
      '226297615757551@lid': '19999999999',
    }))
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.get('.recipient-tabs button:nth-child(2)').trigger('click')
    const contact = wrapper.get('.groups-list .group-item')
    expect(contact.get('input').element.value).toBe('226297615757551@lid')
    expect(contact.get('.id').text()).toBe('8613800000000')
    expect(contact.text()).not.toContain('19999999999')
  })

  test('普通、即时和定时发送在进行中保持禁用及 aria-busy，结束后恢复调用', async () => {
    const triggering = ref(true)
    harness.sender.sending.value = true
    harness.sender.instantMessageSending.value = true
    harness.sender.isScheduleMutating.mockImplementation(() => triggering.value)
    harness.sender.isScheduleTriggering.mockImplementation(() => triggering.value)
    harness.sender.scheduledMessages.value = [{
      id: 'task-1',
      name: '测试任务',
      weekday: '*',
      time: '08:00',
      recipients: ['group-1@g.us'],
      enabled: true,
    }]
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.get('.send-btn').attributes('aria-busy')).toBe('true')
    expect(wrapper.get('.send-btn').attributes()).toHaveProperty('disabled')
    expect(wrapper.get('.send-instant-btn').text()).toContain('发送中')
    expect(wrapper.get('.send-instant-btn').attributes()).toHaveProperty('disabled')
    expect(wrapper.get('.btn-trigger').text()).toContain('触发中')
    expect(wrapper.get('.btn-trigger').attributes('aria-busy')).toBe('true')
    expect(wrapper.get('.btn-enable, .btn-disable').attributes()).toHaveProperty('disabled')
    expect(wrapper.get('.btn-edit').attributes()).toHaveProperty('disabled')
    expect(wrapper.get('.btn-delete').attributes()).toHaveProperty('disabled')

    harness.sender.sending.value = false
    harness.sender.instantMessageSending.value = false
    triggering.value = false
    await nextTick()
    await wrapper.get('.recipient-row select').setValue('group-1@g.us')
    await wrapper.get('.instant-send-section textarea').setValue('即时消息')

    await wrapper.get('.send-btn').trigger('click')
    await wrapper.get('.send-instant-btn').trigger('click')
    await wrapper.get('.btn-trigger').trigger('click')
    await flushPromises()

    expect(harness.sender.sendMessageToGroups).toHaveBeenCalledTimes(1)
    expect(harness.sender.sendInstantMessage).toHaveBeenCalledWith('即时消息', ['group-1@g.us'])
    expect(harness.sender.triggerSchedule).toHaveBeenCalledWith('task-1')
  })

  test('保存状态禁用保存和取消按钮并展示忙碌文本，结束后恢复', async () => {
    harness.sender.showScheduleModal.value = true
    harness.sender.scheduleSaving.value = true
    harness.sender.scheduleForm.value = {
      ...harness.sender.scheduleForm.value,
      name: '测试任务',
      time: '08:00',
      recipients: ['group-1@g.us'],
      template: '通知 {DATE}',
    }
    const wrapper = mountPanel()
    await flushPromises()

    const saveButton = wrapper.get('.schedule-modal-wide .save-btn')
    const cancelButton = wrapper.get('.schedule-modal-wide .cancel-btn')
    expect(saveButton.text()).toContain('保存中')
    expect(saveButton.attributes('aria-busy')).toBe('true')
    expect(saveButton.attributes()).toHaveProperty('disabled')
    expect(cancelButton.attributes()).toHaveProperty('disabled')

    await saveButton.trigger('click')
    await cancelButton.trigger('click')
    expect(harness.sender.saveSchedule).not.toHaveBeenCalled()
    expect(harness.sender.showScheduleModal.value).toBe(true)

    harness.sender.scheduleSaving.value = false
    await nextTick()
    expect(saveButton.text()).toBe('保存')
    expect(saveButton.attributes()).not.toHaveProperty('disabled')
    await saveButton.trigger('click')
    await flushPromises()
    expect(harness.sender.saveSchedule).toHaveBeenCalledTimes(1)
  })

  test('模板 mutation 期间禁用编辑、保存、删除和关闭入口', async () => {
    harness.sender.showTemplateModal.value = true
    harness.sender.templates.value = [{ id: 'tpl-1', name: '模板', content: '正文' }]
    harness.sender.savingTemplate.value = true
    harness.sender.templateMutating.value = true
    const wrapper = mountPanel()
    await flushPromises()

    const modal = wrapper.get('.utility-modal')
    const saveButton = modal.get('.save-btn')
    const cancelButton = modal.get('.cancel-btn')
    expect(saveButton.text()).toContain('保存中')
    expect(saveButton.attributes('aria-busy')).toBe('true')
    expect(saveButton.attributes()).toHaveProperty('disabled')
    expect(cancelButton.attributes()).toHaveProperty('disabled')
    expect(modal.get('.edit-btn').attributes()).toHaveProperty('disabled')
    expect(modal.get('.delete-btn').attributes()).toHaveProperty('disabled')

    await wrapper.get('.modal-overlay-priority').trigger('click')
    expect(harness.sender.showTemplateModal.value).toBe(true)
  })

  test('单任务锁只禁用对应行的切换、编辑、触发和删除', async () => {
    harness.sender.scheduledMessages.value = [
      { id: 'task-a', name: 'A', weekday: '*', time: '08:00', recipients: ['a@g.us'], enabled: true },
      { id: 'task-b', name: 'B', weekday: '*', time: '09:00', recipients: ['b@g.us'], enabled: false },
    ]
    harness.sender.isScheduleMutating.mockImplementation(id => id === 'task-a')
    harness.sender.isScheduleTriggering.mockImplementation(id => id === 'task-a')
    const wrapper = mountPanel()
    await flushPromises()

    const taskRows = wrapper.findAll('.task-item')
    expect(taskRows).toHaveLength(2)
    for (const button of taskRows[0].findAll('.task-actions button')) {
      expect(button.attributes()).toHaveProperty('disabled')
    }
    for (const button of taskRows[1].findAll('.task-actions button')) {
      expect(button.attributes()).not.toHaveProperty('disabled')
    }
    expect(taskRows[0].get('.btn-trigger').text()).toContain('触发中')
    expect(taskRows[1].get('.btn-trigger').text()).toBe('立即触发')
  })

  test('最近调度结果明确展示投递未知，不伪装成普通失败', async () => {
    harness.sender.scheduledMessages.value = [{
      id: 'unknown-task',
      name: '未知任务',
      weekday: '*',
      time: '08:00',
      recipients: ['a@g.us', 'b@g.us'],
      enabled: true,
    }]
    harness.sender.getLastScheduleTriggerResult.mockReturnValue({
      status: 'partial',
      deliveryUnknown: true,
      unknownCount: 1,
      summary: { total: 2, succeeded: 1, failed: 1 },
    })
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.get('.schedule-last-result').text()).toContain('已确认成功 1/2')
    expect(wrapper.get('.schedule-last-result').text()).toContain('投递状态未知 1')
    expect(wrapper.get('.schedule-last-result').text()).not.toContain('执行失败')
  })

  test('即时发送返回错误结果时保留用户草稿供重试', async () => {
    harness.sender.sendInstantMessage.mockResolvedValueOnce(null)
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.get('.instant-send-section textarea').setValue('保留这条消息')
    await wrapper.get('.recipient-row input').setValue('custom-user@s.whatsapp.net')
    await wrapper.get('.send-instant-btn').trigger('click')
    await flushPromises()

    expect(harness.sender.sendInstantMessage).toHaveBeenCalledWith(
      '保留这条消息',
      ['custom-user@s.whatsapp.net'],
    )
    expect(wrapper.get('.instant-send-section textarea').element.value).toBe('保留这条消息')
    expect(wrapper.get('.recipient-row input').element.value).toBe('custom-user@s.whatsapp.net')
  })
})
