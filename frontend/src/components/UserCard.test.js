import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import UserCard from './UserCard.vue'

describe('UserCard', () => {
  test('不再显示红黄绿身份徽标', () => {
    const wrapper = mount(UserCard, {
      props: {
        user: {
          id: 'u-1',
          name: '完整用户',
          isRead: false,
          unreadDays: 1,
          frozen: false,
          whatsapp_contact_id: '8613800000000@s.whatsapp.net',
          whatsapp_lid: '8613800000000@lid',
          whatsapp_phone: '8613800000000'
        }
      }
    })

    expect(wrapper.find('.binding-badge').exists()).toBe(false)
    expect(wrapper.attributes('title')).toContain('完整用户')
  })

  test('完整用户名直接渲染，不使用省略号类名行为', () => {
    const longName = '杨恩典测试用户全名'
    const wrapper = mount(UserCard, {
      props: {
        user: {
          id: 'u-2',
          name: longName,
          isRead: false,
          unreadDays: 2,
          frozen: false,
        }
      }
    })

    expect(wrapper.find('.user-name').text()).toBe(longName)
    expect(wrapper.find('.binding-badge').exists()).toBe(false)
  })
})
