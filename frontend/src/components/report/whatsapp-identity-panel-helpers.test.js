import { describe, expect, test } from 'vitest'
import { buildGroupNameMap, buildIdentityRows } from './whatsapp-identity-panel-helpers'

describe('whatsapp-identity-panel-helpers', () => {
  test('LID-only 已保存用户可真实 mention，且不会留在排错列表', () => {
    const rows = buildIdentityRows({
      users: [{
        id: 'u1',
        name: '蔡维爱',
        whatsapp_lid: '74986052124775@lid',
        primaryGroupId: 'group@g.us',
      }],
    })

    expect(rows).toEqual([])

    const allRows = buildIdentityRows({
      users: [{
        id: 'u1',
        name: '蔡维爱',
        whatsapp_lid: '74986052124775@lid',
        primaryGroupId: 'group@g.us',
      }],
      includeResolved: true,
    })
    expect(allRows[0]).toMatchObject({
      name: '蔡维爱',
      status: '正确',
      identityLabel: '已保存 LID',
      needsManualIdentity: false,
      needsSaveObservedIdentity: false,
    })
  })

  test('已有 JID 且监测到同本地段 LID 时要求补存 LID，但仍可 mention', () => {
    const rows = buildIdentityRows({
      users: [{
        id: 'u1',
        name: '林文清',
        whatsapp_contact_id: '226297615757551@s.whatsapp.net',
        whatsapp_phone: '226297615757551',
        primaryGroupId: 'group@g.us',
      }],
      pendingItems: [{
        type: 'unlinked_sender',
        senderId: '226297615757551@lid',
        senderName: '57EV3',
      }],
    })

    expect(rows).toEqual([])

    const allRows = buildIdentityRows({
      users: [{
        id: 'u1',
        name: '林文清',
        whatsapp_contact_id: '226297615757551@s.whatsapp.net',
        whatsapp_phone: '226297615757551',
        primaryGroupId: 'group@g.us',
      }],
      pendingItems: [{
        type: 'unlinked_sender',
        senderId: '226297615757551@lid',
        senderName: '57EV3',
      }],
      includeResolved: true,
    })
    expect(allRows).toHaveLength(1)
    expect(allRows[0]).toMatchObject({
      status: '正确',
      saveWhatsappId: '226297615757551@lid',
      needsSaveObservedIdentity: true,
      autoSaveIdentity: true,
    })
    expect(allRows[0].identityLabel).toContain('WhatsApp 名称：57EV3')
    expect(allRows[0].identityLabel).toContain('已保存 JID')
    expect(allRows[0].identityLabel).toContain('监测到 LID')
  })

  test('未固定但可推断读经组时不留在排错列表', () => {
    const groupNameById = buildGroupNameMap([{ id: 'west@g.us', name: '西区联络群' }])
    const rows = buildIdentityRows({
      users: [{ id: 'u1', name: '彩兰' }],
      userGroupMap: { u1: ['west@g.us'] },
      groupNameById,
    })

    expect(rows).toEqual([])

    const allRows = buildIdentityRows({
      users: [{ id: 'u1', name: '彩兰' }],
      userGroupMap: { u1: ['west@g.us'] },
      groupNameById,
      includeResolved: true,
    })
    expect(allRows[0]).toMatchObject({
      groupName: '西区联络群',
      groupMode: 'inferred',
      inferredGroupId: 'west@g.us',
    })
  })

  test('无法推断读经组时保留给管理员手动指定', () => {
    const rows = buildIdentityRows({
      users: [{ id: 'u1', name: '彩兰' }],
    })

    expect(rows[0]).toMatchObject({
      name: '彩兰',
      status: '待指定群',
      needsGroupAssignment: true,
    })
  })

  test('代报用户显示代理人身份，不再提示等待本人发消息', () => {
    const rows = buildIdentityRows({
      users: [
        {
          id: 'proxy-user',
          contactId: 'ct-proxy',
          name: '李霞',
          whatsapp_lid: '98144398352405@lid',
          whatsapp_phone: '87783850',
          primaryGroupId: 'group@g.us',
        },
        {
          id: 'child-user',
          contactId: 'ct-child',
          name: '唯牧',
          checkinProxyContactId: 'ct-proxy',
          primaryGroupId: 'group@g.us',
        },
      ],
      includeResolved: true,
    })

    expect(rows.find(row => row.name === '唯牧')).toMatchObject({
      identityLabel: '由李霞代报 · 代理人已保存 LID / WhatsApp 电话',
      needsManualIdentity: false,
      status: '正确',
    })
    expect(rows.find(row => row.name === '唯牧').identityLabel)
      .not.toContain('等待该用户在群内发消息')
  })
})
