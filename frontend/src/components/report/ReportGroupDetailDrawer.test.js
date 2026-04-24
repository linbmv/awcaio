import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportGroupDetailDrawer from './ReportGroupDetailDrawer.vue'

describe('ReportGroupDetailDrawer', () => {
  test('在报告汇总详情中提供状态时间线入口', async () => {
    const wrapper = mount(ReportGroupDetailDrawer, {
      global: {
        stubs: {
          Teleport: true,
        }
      },
      props: {
        modelValue: true,
        groupId: 'group@g.us',
        users: [{ id: 'user-1', name: '林小芳' }],
        detailState: {
          statisticsPreview: {
            mentionableUsers: [
              { userId: 'user-1', name: '林小芳', textLabel: '@林小芳', mentionJid: 'user-1@s.whatsapp.net' }
            ],
            textOnlyUsers: [],
          },
          messages: [],
          records: [
            { id: 'record-1', userId: 'user-1', userName: '林小芳', date: '2026-04-24', locked: false }
          ]
        }
      }
    })

    const buttons = wrapper.findAll('button').filter(button => button.text() === '时间线')
    expect(buttons.length).toBeGreaterThanOrEqual(2)

    await buttons[0].trigger('click')
    const [firstEmit] = wrapper.emitted('open-timeline') || []
    expect(firstEmit?.[0]).toEqual(expect.objectContaining({ id: 'user-1', name: '林小芳' }))
  })
})
