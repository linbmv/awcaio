import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import UserCard from './UserCard.vue'

function createUser(overrides = {}) {
  return {
    id: 'u-1',
    name: '完整用户',
    isRead: false,
    unreadDays: 1,
    frozen: false,
    readingStateMeta: {
      currentSummary: '未读1天',
      semanticKey: 'manual_decision',
      semanticLabel: '人工裁定',
      sourceLabel: '前端卡片',
    },
    ...overrides,
  }
}

describe('UserCard', () => {
  test('仅展示用户名与未读角标，不显示状态语义徽标', () => {
    const wrapper = mount(UserCard, {
      props: {
        user: createUser(),
      },
    })

    expect(wrapper.text()).toContain('完整用户')
    expect(wrapper.find('.unread-badge').exists()).toBe(true)
    expect(wrapper.find('.state-semantic-badge').exists()).toBe(false)
  })

  test('冻结用户不显示未读角标，卡片保持干净', () => {
    const wrapper = mount(UserCard, {
      props: {
        user: createUser({
          frozen: true,
          unreadDays: 7,
          readingStateMeta: {
            currentSummary: '冻结（未读7天）',
            semanticKey: 'manual_freeze',
            semanticLabel: '人工冻结',
            sourceLabel: '前端卡片',
          },
        }),
      },
    })

    expect(wrapper.classes()).toContain('frozen')
    expect(wrapper.find('.unread-badge').exists()).toBe(false)
    expect(wrapper.find('.state-semantic-badge').exists()).toBe(false)
  })

  test('不参与统计用户有明确卡片状态', () => {
    const wrapper = mount(UserCard, {
      props: {
        user: createUser({ statisticsExcluded: true }),
      },
    })

    expect(wrapper.classes()).toContain('statistics-excluded')
    expect(wrapper.attributes('title')).toContain('不参与统计')
  })

  test('桌面端单击卡片触发状态修改事件', async () => {
    const wrapper = mount(UserCard, {
      props: {
        user: createUser(),
      },
    })

    await wrapper.trigger('click')

    expect(wrapper.emitted('state-change')).toBeTruthy()
    expect(wrapper.emitted('state-change')[0][0]).toEqual(expect.objectContaining({ id: 'u-1' }))
  })
})
