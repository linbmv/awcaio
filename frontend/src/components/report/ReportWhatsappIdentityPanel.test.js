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
    expect(wrapper.text()).toContain('手动保存')
    expect(wrapper.text()).toContain('关联到读经用户')
    expect(wrapper.text()).toContain('已忽略发送者')
    expect(wrapper.text()).toContain('已忽略用户')
    expect(wrapper.text()).toContain('取消忽略')
    expect(wrapper.text()).not.toContain('联系人管理')
    expect(wrapper.text()).not.toContain('家庭关系')
    expect(wrapper.text()).not.toContain('Excel')

    await wrapper.find('input').setValue('8613900000000@s.whatsapp.net')
    await wrapper.findAll('button').find(button => button.text() === '手动保存').trigger('click')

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
    expect(wrapper.text()).toContain('WhatsApp 名称：57EV3')
    expect(wrapper.text()).toContain('可@待补')
    expect(wrapper.text()).toContain('保存监测身份')
    expect(wrapper.findAll('.identity-row')).toHaveLength(2)
    expect(wrapper.text()).not.toContain('未绑定')
  })

  test('只有 LID 的用户视为已保存身份，不再要求手动输入 JID', () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u1',
            name: '蔡维爱',
            whatsapp_lid: '74986052124775@lid',
            primaryGroupId: 'group@g.us',
          },
        ],
        groups: [{ id: 'group@g.us', name: '泛亚查经' }],
      },
    })

    expect(wrapper.text()).toContain('可真实@')
    expect(wrapper.text()).toContain('已保存 LID')
    expect(wrapper.text()).toContain('无需处理')
    expect(wrapper.text()).not.toContain('手动保存')
    expect(wrapper.find('input').exists()).toBe(false)
  })

  test('可手动固定读经组，并显示自动推断群组', async () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [{ id: 'u1', name: '彩兰' }],
        groups: [
          { id: 'east@g.us', name: '东区联络群' },
          { id: 'west@g.us', name: '西区联络群' },
        ],
        userGroupMap: { u1: ['west@g.us'] },
      },
    })

    expect(wrapper.text()).toContain('自动推断：西区联络群')

    await wrapper.find('select').setValue('east@g.us')

    expect(wrapper.emitted('update-user-group')?.[0]?.[0]).toEqual({
      user: expect.objectContaining({ id: 'u1' }),
      groupId: 'east@g.us',
    })
  })
})
