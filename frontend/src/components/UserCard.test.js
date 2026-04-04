import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import UserCard from './UserCard.vue'

describe('UserCard', () => {
  test('只渲染用户名与未读角标，不显示身份徽标', () => {
    const wrapper = mount(UserCard, {
      props: {
        user: {
          id: 'u-1',
          name: '完整用户',
          isRead: false,
          unreadDays: 1,
          frozen: false,
        }
      }
    })

    expect(wrapper.text()).toContain('完整用户')
    expect(wrapper.find('.unread-badge').exists()).toBe(true)
    expect(wrapper.find('.binding-badge').exists()).toBe(false)
  })

  test('完整用户名直接渲染', () => {
    const longName = '杨恩典测试用户全名'
    const wrapper = mount(UserCard, {
      props: {
        user: {
          id: 'u-2',
          name: longName,
          isRead: false,
          unreadDays: 0,
          frozen: false,
        }
      }
    })

    expect(wrapper.text()).toContain(longName)
    expect(wrapper.find('.binding-badge').exists()).toBe(false)
  })
})
