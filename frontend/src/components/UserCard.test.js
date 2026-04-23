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
  test('渲染用户名、未读角标与状态语义徽标', () => {
    const wrapper = mount(UserCard, {
      props: {
        user: createUser(),
      },
    })

    expect(wrapper.text()).toContain('完整用户')
    expect(wrapper.find('.unread-badge').exists()).toBe(true)
    expect(wrapper.find('.state-semantic-badge').text()).toContain('人工裁定')
  })

  test('冻结用户仍显示状态语义但不显示未读角标', () => {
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
    expect(wrapper.find('.state-semantic-badge').text()).toContain('人工冻结')
  })
})
