import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportWhatsappIdentityPanel from './ReportWhatsappIdentityPanel.vue'

describe('ReportWhatsappIdentityPanel', () => {
  test('展示全部读经用户，身份完整用户显示为正确', async () => {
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
    expect(wrapper.text()).toContain('指定打卡群')
    expect(wrapper.text()).toContain('关联到读经用户')
    expect(wrapper.text()).toContain('已忽略发送者')
    expect(wrapper.text()).toContain('已忽略用户')
    expect(wrapper.text()).toContain('取消忽略')
    expect(wrapper.text()).toContain('正确')
    expect(wrapper.text()).not.toContain('手动保存')
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('联系人管理')
    expect(wrapper.text()).not.toContain('家庭关系')
    expect(wrapper.text()).not.toContain('Excel')

    await wrapper.findAll('button').find(button => button.text() === '取消忽略').trigger('click')
    expect(wrapper.emitted('unignore-sender')?.[0]?.[0]).toEqual(expect.objectContaining({
      senderJid: '8613666666666@s.whatsapp.net',
    }))
  })

  test('监测到可补存的 LID 时自动保存，并保留读经用户名单显示', async () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u1',
            name: '林文清',
            whatsapp_contact_id: '226297615757551@s.whatsapp.net',
            whatsapp_phone: '226297615757551',
            primaryGroupId: 'group@g.us',
          },
        ],
        pendingItems: [
          {
            id: 'p1',
            type: 'unlinked_sender',
            senderId: '226297615757551@lid',
            senderName: '57EV3',
            groupId: 'group@g.us',
          },
        ],
        groups: [{ id: 'group@g.us', name: '读经群' }],
      },
    })

    await new Promise(resolve => setTimeout(resolve, 0))

    expect(wrapper.text()).toContain('林文清')
    expect(wrapper.text()).toContain('57EV3')
    expect(wrapper.text()).toContain('正确')
    expect(wrapper.emitted('complete-user')?.[0]?.[0]).toEqual({
      user: expect.objectContaining({
        id: 'u1',
        whatsapp_lid: '226297615757551@lid',
      }),
      whatsappId: '226297615757551@lid',
    })
    expect(wrapper.text()).not.toContain('未绑定')
  })

  test('只有 LID 的用户可真实 @，显示在读经用户名单且不报错', () => {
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

    expect(wrapper.text()).toContain('蔡维爱')
    expect(wrapper.text()).toContain('正确')
    expect(wrapper.text()).not.toContain('手动保存')
    expect(wrapper.text()).not.toContain('待关联发送者')
    expect(wrapper.find('input').exists()).toBe(false)
  })

  test('代报读经用户显示代理人身份，不再提示等待本人发消息', () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u-proxy',
            contactId: 'ct-proxy',
            name: '李霞',
            whatsapp_lid: '98144398352405@lid',
            whatsapp_phone: '87783850',
            primaryGroupId: 'group@g.us',
          },
          {
            id: 'u-child',
            contactId: 'ct-child',
            name: '唯牧',
            checkinProxyContactId: 'ct-proxy',
            primaryGroupId: 'group@g.us',
          },
        ],
        groups: [{ id: 'group@g.us', name: '西区联络群' }],
      },
    })

    expect(wrapper.text()).toContain('唯牧')
    expect(wrapper.text()).toContain('由李霞代报')
    expect(wrapper.text()).toContain('代理人已保存 LID / WhatsApp 电话')
    expect(wrapper.text()).not.toContain('等待该用户在群内发消息')
  })

  test('无法自动推断读经组时可手动固定', async () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [{ id: 'u1', name: '彩兰' }],
        groups: [
          { id: 'east@g.us', name: '东区联络群' },
          { id: 'west@g.us', name: '西区联络群' },
        ],
      },
    })

    expect(wrapper.text()).toContain('彩兰')
    expect(wrapper.text()).toContain('待指定群')

    await wrapper.find('select').setValue('east@g.us')

    expect(wrapper.emitted('update-user-group')?.[0]?.[0]).toEqual({
      user: expect.objectContaining({ id: 'u1' }),
      groupId: 'east@g.us',
    })
  })

  test('完整读经用户名单会显示为正确状态，不再出现歧义合并区', async () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u-grace',
            name: 'Grace',
            whatsapp_lid: '268100633157867@lid',
            whatsapp_phone: '268100633157867',
            primaryGroupId: 'group@g.us',
          },
        ],
        pendingItems: [],
      },
    })

    expect(wrapper.text()).toContain('WhatsApp 身份')
    expect(wrapper.text()).toContain('Grace')
    expect(wrapper.text()).toContain('正确')
    expect(wrapper.text()).toContain('WhatsApp 电话')
    expect(wrapper.text()).not.toContain('有歧义读经用户身份')
    expect(wrapper.text()).not.toContain('待合并')
    expect(wrapper.text()).not.toContain('合并到指定读经用户')
    expect(wrapper.text()).not.toContain('暂无需要处理的 WhatsApp 身份或有歧义联系人')
    expect(wrapper.find('.pending-section').exists()).toBe(false)
    expect(wrapper.find('.ambiguous-section').exists()).toBe(false)
    expect(wrapper.find('.identity-row--head').text()).toContain('读经用户')
    expect(wrapper.findAll('.identity-row').some(row => row.text().includes('Grace') && row.text().includes('正确'))).toBe(true)
    expect(wrapper.emitted('bind-sender')).toBeFalsy()
    expect(wrapper.emitted('create-user')).toBeFalsy()
    expect(wrapper.emitted('ignore-sender')).toBeFalsy()
    expect(wrapper.emitted('update-user-group')).toBeFalsy()
  })

  test('待关联发送者仍显示在单独区域', async () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u1',
            name: '林文清',
            whatsapp_contact_id: '226297615757551@s.whatsapp.net',
            whatsapp_phone: '226297615757551',
            primaryGroupId: 'group@g.us',
          },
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
      },
    })

    expect(wrapper.text()).toContain('待关联发送者')
    expect(wrapper.text()).toContain('群里发送者')
    expect(wrapper.text()).toContain('关联到读经用户')
    expect(wrapper.text()).toContain('创建读经用户')
    expect(wrapper.text()).toContain('忽略该发送者')
  })
})
