import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ContactPager from './ContactPager.vue'

function mountPager(props = {}) {
  return mount(ContactPager, {
    props: {
      total: 380,
      page: 1,
      totalPages: 19,
      loading: false,
      ...props
    }
  })
}

describe('ContactPager 跳转指定页', () => {
  test('单页（totalPages = 1）不渲染跳转表单', () => {
    const wrapper = mountPager({ total: 5, page: 1, totalPages: 1 })
    expect(wrapper.find('.pager-jump').exists()).toBe(false)
  })

  test('多页时渲染跳转输入与按钮', () => {
    const wrapper = mountPager()
    expect(wrapper.find('.pager-jump').exists()).toBe(true)
    const input = wrapper.find('.pager-jump__input')
    expect(input.exists()).toBe(true)
    expect(input.attributes('min')).toBe('1')
    expect(input.attributes('max')).toBe('19')
  })

  test('输入合法目标页并提交，emit jump 携带数字', async () => {
    const wrapper = mountPager({ page: 1, totalPages: 19 })
    await wrapper.find('.pager-jump__input').setValue('15')
    await wrapper.find('.pager-jump').trigger('submit.prevent')
    const events = wrapper.emitted('jump')
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual([15])
  })

  test('输入等于当前页时按钮禁用且不 emit', async () => {
    const wrapper = mountPager({ page: 7, totalPages: 19 })
    await wrapper.find('.pager-jump__input').setValue('7')
    const submitBtn = wrapper.find('.pager-jump button[type="submit"]')
    expect(submitBtn.attributes('disabled')).toBeDefined()
    await wrapper.find('.pager-jump').trigger('submit.prevent')
    expect(wrapper.emitted('jump')).toBeUndefined()
  })

  test('超出范围（>totalPages）按钮禁用', async () => {
    const wrapper = mountPager({ page: 1, totalPages: 19 })
    await wrapper.find('.pager-jump__input').setValue('99')
    const submitBtn = wrapper.find('.pager-jump button[type="submit"]')
    expect(submitBtn.attributes('disabled')).toBeDefined()
  })

  test('loading 期间禁用全部控件', async () => {
    const wrapper = mountPager({ loading: true, page: 1, totalPages: 19 })
    expect(wrapper.find('.pager-jump__input').attributes('disabled')).toBeDefined()
    const buttons = wrapper.findAll('button')
    for (const btn of buttons) {
      expect(btn.attributes('disabled')).toBeDefined()
    }
  })

  test('父组件 page 变化时输入框同步', async () => {
    const wrapper = mountPager({ page: 3, totalPages: 19 })
    expect(wrapper.find('.pager-jump__input').element.value).toBe('3')
    await wrapper.setProps({ page: 8 })
    expect(wrapper.find('.pager-jump__input').element.value).toBe('8')
  })
})
