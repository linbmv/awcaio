import { describe, expect, test } from 'vitest'
import { buildGroupNameMap, buildIdentityRows } from './whatsapp-identity-panel-helpers'

describe('whatsapp-identity-panel-helpers', () => {
  test('LID-only 已保存用户可真实 mention，不需要手动保存', () => {
    const rows = buildIdentityRows({
      users: [{ id: 'u1', name: '蔡维爱', whatsapp_lid: '74986052124775@lid' }],
    })

    expect(rows[0]).toMatchObject({
      name: '蔡维爱',
      status: '可真实@',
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
      }],
      pendingItems: [{
        type: 'unlinked_sender',
        senderId: '226297615757551@lid',
        senderName: '57EV3',
      }],
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      status: '可@待补',
      saveWhatsappId: '226297615757551@lid',
      needsSaveObservedIdentity: true,
    })
    expect(rows[0].identityLabel).toContain('WhatsApp 名称：57EV3')
    expect(rows[0].identityLabel).toContain('已保存 JID')
    expect(rows[0].identityLabel).toContain('监测到 LID')
  })

  test('未固定读经组时可显示自动推断群组', () => {
    const groupNameById = buildGroupNameMap([{ id: 'west@g.us', name: '西区联络群' }])
    const rows = buildIdentityRows({
      users: [{ id: 'u1', name: '彩兰' }],
      userGroupMap: { u1: ['west@g.us'] },
      groupNameById,
    })

    expect(rows[0]).toMatchObject({
      groupName: '西区联络群',
      groupMode: 'inferred',
      inferredGroupId: 'west@g.us',
    })
  })
})
