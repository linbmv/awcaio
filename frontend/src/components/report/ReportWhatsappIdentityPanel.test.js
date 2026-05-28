import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportWhatsappIdentityPanel from './ReportWhatsappIdentityPanel.vue'

describe('ReportWhatsappIdentityPanel', () => {
  test('只展示需要处理的身份问题，不显示已可真实 @ 的用户', async () => {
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
    expect(wrapper.text()).toContain('李四')
    expect(wrapper.text()).toContain('群里发送者')
    expect(wrapper.text()).toContain('读经群')
    expect(wrapper.text()).toContain('创建读经用户')
    expect(wrapper.text()).toContain('指定打卡群')
    expect(wrapper.text()).toContain('关联到读经用户')
    expect(wrapper.text()).toContain('已忽略发送者')
    expect(wrapper.text()).toContain('已忽略用户')
    expect(wrapper.text()).toContain('取消忽略')
    expect(wrapper.text()).not.toContain('张三')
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

  test('监测到可补存的 LID 时自动保存，不显示为待处理行', async () => {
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

    expect(wrapper.text()).not.toContain('林文清')
    expect(wrapper.text()).not.toContain('57EV3')
    expect(wrapper.text()).toContain('暂无需要处理的 WhatsApp 身份')
    expect(wrapper.emitted('complete-user')?.[0]?.[0]).toEqual({
      user: expect.objectContaining({
        id: 'u1',
        whatsapp_lid: '226297615757551@lid',
      }),
      whatsappId: '226297615757551@lid',
    })
    expect(wrapper.text()).not.toContain('未绑定')
  })

  test('只有 LID 的用户已可真实 @，不显示在排错列表', () => {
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

    expect(wrapper.text()).toContain('暂无需要处理的 WhatsApp 身份')
    expect(wrapper.text()).not.toContain('蔡维爱')
    expect(wrapper.text()).not.toContain('手动保存')
    expect(wrapper.find('input').exists()).toBe(false)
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

  test('在 WhatsApp 身份面板显示有歧义读经用户身份并要求管理员明确合并目标', async () => {
    const wrapper = mount(ReportWhatsappIdentityPanel, {
      props: {
        users: [
          {
            id: 'u-grace',
            name: 'Grace',
            whatsapp_lid: '268100633157867@lid',
            primaryGroupId: 'group@g.us',
          },
        ],
        ambiguousContactRows: [
          {
            id: 'ambiguous:ct-sheet-grace',
            sourceId: 'ct-sheet-grace',
            sourceName: 'Ling, Grace',
            identityLabel: '手机号：96687495',
            status: '待合并',
            statusTone: 'warn',
            defaultTargetId: 'ct-user-grace',
            targetContacts: [
              { id: 'ct-user-grace', name: 'Grace', reason: '姓名相近' },
              { id: 'ct-user-grace-alt', name: 'Grace Tan', reason: '姓名相近' },
            ],
          },
        ],
      },
    })

    expect(wrapper.text()).toContain('WhatsApp 身份')
    expect(wrapper.text()).toContain('有歧义读经用户身份')
    expect(wrapper.text()).toContain('Ling, Grace')
    expect(wrapper.text()).toContain('手机号：96687495')
    expect(wrapper.text()).toContain('合并到指定读经用户')
    expect(wrapper.text()).not.toContain('暂无需要处理')

    const select = wrapper.find('.ambiguous-row select')
    await select.setValue('ct-user-grace-alt')
    await wrapper.findAll('button').find(button => button.text() === '合并到指定读经用户').trigger('click')

    expect(wrapper.emitted('merge-ambiguous-contact')?.[0]?.[0]).toEqual({
      sourceId: 'ct-sheet-grace',
      sourceName: 'Ling, Grace',
      targetId: 'ct-user-grace-alt',
      targetName: 'Grace Tan',
    })
  })
})
