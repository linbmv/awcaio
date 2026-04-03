import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import UserCard from './UserCard.vue'

describe('UserCard', () => {
  test('完整绑定用户显示绿色状态徽标', () => {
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

    const badge = wrapper.find('.binding-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.classes()).toContain('binding--ok')
    expect(wrapper.attributes('title')).toContain('身份绑定完整')
  })

  test('缺失绑定字段的用户显示黄色或红色状态徽标', () => {
    const wrapper = mount(UserCard, {
      props: {
        user: {
          id: 'u-2',
          name: '缺失用户',
          isRead: false,
          unreadDays: 2,
          frozen: false,
          whatsapp_contact_id: '8613900000000@s.whatsapp.net',
          whatsapp_lid: '',
          whatsapp_phone: ''
        }
      }
    })

    const badge = wrapper.find('.binding-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.classes()).toContain('binding--partial')
    expect(wrapper.attributes('title')).toContain('缺失：LID、电话')
  })
})
