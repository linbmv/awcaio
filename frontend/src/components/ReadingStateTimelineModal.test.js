import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ReadingStateTimelineModal from './ReadingStateTimelineModal.vue'

describe('ReadingStateTimelineModal', () => {
  test('展示用户状态时间线', () => {
    const wrapper = mount(ReadingStateTimelineModal, {
      props: {
        show: true,
        user: {
          id: 'u1',
          name: '敏姜',
          readingStateMeta: {
            currentSummary: '已读',
          },
        },
        timeline: [
          {
            id: 'evt-1',
            label: '人工裁定',
            createdAt: '2026-04-23T10:00:00.000Z',
            description: '管理员将用户裁定为已读',
            stateSummary: '已读',
            sourceLabel: '前端卡片',
          },
        ],
      },
    })

    expect(wrapper.text()).toContain('状态时间线')
    expect(wrapper.text()).toContain('敏姜')
    expect(wrapper.text()).toContain('人工裁定')
    expect(wrapper.text()).toContain('前端卡片')
  })
})
