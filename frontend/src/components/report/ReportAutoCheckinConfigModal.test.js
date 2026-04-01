import { afterEach, describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportAutoCheckinConfigModal from './ReportAutoCheckinConfigModal.vue'

function factory(props = {}) {
  return mount(ReportAutoCheckinConfigModal, {
    props: {
      modelValue: true,
      config: {
        monitoredGroups: ['group@g.us'],
        keywords: ['读经完成'],
        normalizationRules: [
          { from: '全部已读', to: '全部读经完成', enabled: true }
        ],
        ...props.config,
      },
      ...props,
    },
    global: {
      stubs: {
        teleport: true,
      }
    }
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ReportAutoCheckinConfigModal', () => {
  test('打开时正确回填关键词与归一规则', () => {
    const wrapper = factory()

    expect(wrapper.text()).toContain('打卡识别配置')
    expect(wrapper.text()).toContain('关键词')
    expect(wrapper.text()).toContain('归一规则')

    const inputs = wrapper.findAll('input')
    expect(inputs).toHaveLength(4)
    expect(inputs[0].element.value).toBe('读经完成')
    expect(inputs[1].element.checked).toBe(true)
    expect(inputs[2].element.value).toBe('全部已读')
    expect(inputs[3].element.value).toBe('全部读经完成')
  })

  test('可添加并删除关键词与归一规则', async () => {
    const wrapper = factory()

    const addButtons = wrapper.findAll('.btn-add')
    await addButtons[0].trigger('click')
    await addButtons[1].trigger('click')

    expect(wrapper.findAll('.keyword-row')).toHaveLength(2)
    expect(wrapper.findAll('.rule-row')).toHaveLength(2)

    await wrapper.findAll('.keyword-row .btn-remove')[1].trigger('click')
    await wrapper.findAll('.rule-row .btn-remove')[1].trigger('click')

    expect(wrapper.findAll('.keyword-row')).toHaveLength(1)
    expect(wrapper.findAll('.rule-row')).toHaveLength(1)
  })

  test('保存时发出合并后的完整配置 payload', async () => {
    const wrapper = factory()

    const inputs = wrapper.findAll('input')
    await inputs[0].setValue('新关键词')
    await inputs[1].setValue(false)
    await inputs[2].setValue('都已读了')
    await inputs[3].setValue('全部读经完成')

    await wrapper.find('.btn-primary').trigger('click')

    const emitted = wrapper.emitted('save')
    expect(emitted).toBeTruthy()
    expect(emitted[0][0]).toEqual({
      monitoredGroups: ['group@g.us'],
      keywords: ['新关键词'],
      normalizationRules: [
        { from: '都已读了', to: '全部读经完成', enabled: false }
      ]
    })
  })

  test('点击取消不触发保存', async () => {
    const wrapper = factory()

    await wrapper.find('.btn-secondary').trigger('click')

    expect(wrapper.emitted('save')).toBeFalsy()
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })
})
