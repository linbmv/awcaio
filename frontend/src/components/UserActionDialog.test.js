import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, test } from 'vitest'
import UserActionDialog from './UserActionDialog.vue'

function mountDialog(user = { id: 'u-1', name: '测试用户', frozen: false }) {
  return mount(UserActionDialog, {
    props: { user },
    attachTo: document.body,
    global: {
      stubs: { Teleport: true },
    },
  })
}

describe('UserActionDialog', () => {
  test('展示用户操作并把焦点放到第一个命令', async () => {
    const wrapper = mountDialog()
    await nextTick()

    expect(document.body.textContent).toContain('测试用户')
    expect(document.activeElement?.textContent).toContain('改名')
    wrapper.unmount()
  })

  test('命令事件与关闭事件成对发出', async () => {
    const wrapper = mountDialog({ id: 'u-1', name: '测试用户', frozen: true })
    await wrapper.get('button.freeze').trigger('click')

    expect(wrapper.emitted('toggle-freeze')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  test('Escape 关闭 dialog', async () => {
    const wrapper = mountDialog()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()

    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})
