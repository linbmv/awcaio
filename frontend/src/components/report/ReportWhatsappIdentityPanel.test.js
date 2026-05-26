import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportWhatsappIdentityPanel from './ReportWhatsappIdentityPanel.vue'

describe('ReportWhatsappIdentityPanel', () => {
  test('展示读经用户身份和未绑定发送者，不暴露联系人档案操作', async () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u1',
            name: '张三',
            whatsapp_contact_id: '8613800000000@s.whatsapp.net',
            whatsapp_phone: '8613800000000',
            primaryGroupId: 'group@g.us',
          },
          { id: 'u2', name: '李四' },
        ],
        pendingItems: [
          {
            id: 'p1',
            type: 'unlinked_sender',
            senderId: '99887766@lid',
            senderName: '群里发送者',
            groupId: 'group@g.us',
          },
        ],
        groups: [{ id: 'group@g.us', name: '读经群' }],
        ignoredSenders: [
          {
            groupId: 'group@g.us',
            senderJid: '8613666666666@s.whatsapp.net',
            displayName: '已忽略用户',
            ignoredAt: '2026-05-27T03:00:00.000Z',
          }
        ],
      },
    })

    expect(wrapper.text()).toContain('WhatsApp 身份')
    expect(wrapper.text()).toContain('张三')
    expect(wrapper.text()).toContain('李四')
    expect(wrapper.text()).toContain('群里发送者')
    expect(wrapper.text()).toContain('读经群')
    expect(wrapper.text()).toContain('创建读经用户')
    expect(wrapper.text()).toContain('已忽略发送者')
    expect(wrapper.text()).toContain('已忽略用户')
    expect(wrapper.text()).toContain('取消忽略')
    expect(wrapper.text()).not.toContain('联系人管理')
    expect(wrapper.text()).not.toContain('家庭关系')
    expect(wrapper.text()).not.toContain('Excel')

    await wrapper.find('input').setValue('8613900000000@s.whatsapp.net')
    await wrapper.findAll('button').find(button => button.text() === '绑定身份').trigger('click')

    expect(wrapper.emitted('bind-user')?.[0]?.[0]).toEqual(expect.objectContaining({
      whatsappId: '8613900000000@s.whatsapp.net',
    }))

    await wrapper.findAll('button').find(button => button.text() === '取消忽略').trigger('click')
    expect(wrapper.emitted('unignore-sender')?.[0]?.[0]).toEqual(expect.objectContaining({
      senderJid: '8613666666666@s.whatsapp.net',
    }))
  })

  test('同一本地段的 JID 与 LID 视为已关联身份，不再显示未绑定发送者', () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u1',
            name: '林文清',
            whatsapp_contact_id: '226297615757551@s.whatsapp.net',
            whatsapp_phone: '226297615757551',
          },
        ],
        pendingItems: [
          {
            id: 'p1',
            type: 'unlinked_sender',
            senderId: '226297615757551@lid',
            senderName: '57EV3',
          },
        ],
      },
    })

    expect(wrapper.text()).toContain('林文清')
    expect(wrapper.text()).toContain('可真实@')
    expect(wrapper.text()).not.toContain('57EV3')
    expect(wrapper.text()).not.toContain('未绑定')
  })
})
