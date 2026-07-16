import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const httpClientMock = vi.hoisted(() => ({
  get: vi.fn()
}))

vi.mock('../services/http-client', () => ({ default: httpClientMock }))

import DailyBiblePlan from './DailyBiblePlan.vue'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function plan(date, chapters = ['创世记1章']) {
  return { data: { date, chapters } }
}

describe('DailyBiblePlan', () => {
  const wrappers = new Set()

  function mountPlan() {
    const wrapper = mount(DailyBiblePlan)
    wrappers.add(wrapper)
    return wrapper
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-15T15:00:00.000Z'))
    httpClientMock.get.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    for (const wrapper of wrappers) {
      wrapper.unmount()
    }
    wrappers.clear()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('初始请求绑定上海业务日快照，并提供可访问的加载与成功状态', async () => {
    const pending = deferred()
    httpClientMock.get.mockReturnValueOnce(pending.promise)

    const wrapper = mountPlan()
    await wrapper.vm.$nextTick()

    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.get('[role="status"]').text()).toContain('正在加载读经计划')
    expect(httpClientMock.get).toHaveBeenCalledWith('/daily-plan', {
      params: { date: '2026-07-15', type: 'reading' },
      timeout: 30000
    })

    pending.resolve(plan('7-15', ['创世记1章', '马太福音1章']))
    await flushPromises()

    expect(wrapper.attributes('aria-busy')).toBe('false')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('❤️2026读经计划❤️')
    expect(wrapper.text()).toContain('7月15日')
    expect(wrapper.text()).toContain('创世记1章 马太福音1章')
    expect(wrapper.vm.loadedDate).toBe('2026-07-15')
  })

  test('初始失败时显示可访问错误并清空计划，不伪装成成功加载', async () => {
    httpClientMock.get.mockRejectedValueOnce(new Error('network down'))

    const wrapper = mountPlan()
    await flushPromises()

    expect(wrapper.attributes('aria-busy')).toBe('false')
    expect(wrapper.get('[role="alert"]').text()).toContain('将在一分钟后自动重试')
    expect(wrapper.find('.reading-plan').exists()).toBe(false)
    expect(wrapper.vm.loadedDate).toBeNull()
  })

  test('200 返回错误日期时不推进日期，并在下一分钟重试正确 DTO', async () => {
    httpClientMock.get
      .mockResolvedValueOnce(plan('2026-07-14', ['错日计划']))
      .mockResolvedValueOnce(plan('7-15', ['重试后的正确计划']))

    const wrapper = mountPlan()
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBeNull()
    expect(wrapper.find('.reading-plan').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('自动重试')
    expect(wrapper.text()).not.toContain('错日计划')

    await vi.advanceTimersByTimeAsync(60 * 1000)
    await flushPromises()

    expect(httpClientMock.get).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.loadedDate).toBe('2026-07-15')
    expect(wrapper.text()).toContain('重试后的正确计划')
  })

  test('date 与 id 标识互相矛盾时拒绝 200 DTO', async () => {
    httpClientMock.get.mockResolvedValueOnce({
      data: {
        date: '7-15',
        id: '7-14',
        chapters: ['不应显示']
      }
    })

    const wrapper = mountPlan()
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBeNull()
    expect(wrapper.get('[role="alert"]').text()).toContain('自动重试')
    expect(wrapper.text()).not.toContain('不应显示')
  })

  test.each([
    ['空 chapters', { date: '7-15', chapters: [] }],
    ['缺少 chapters', { date: '7-15' }],
    ['包含空字符串', { date: '7-15', chapters: ['创世记1章', '   '] }],
    ['包含非字符串', { date: '7-15', chapters: ['创世记1章', 2] }],
    ['错误对象', { error: 'not found' }]
  ])('200 返回%s时失败关闭', async (_label, payload) => {
    httpClientMock.get.mockResolvedValueOnce({ data: payload })

    const wrapper = mountPlan()
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBeNull()
    expect(wrapper.find('.reading-plan').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('自动重试')
  })

  test('兼容仓储合法的 content-only 计划并优先展示最终正文', async () => {
    httpClientMock.get.mockResolvedValueOnce({
      data: {
        id: '2026-07-15',
        date: '2026-07-15',
        content: '  Genesis 1-2  '
      }
    })

    const wrapper = mountPlan()
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBe('2026-07-15')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Genesis 1-2')
  })

  test('chapters 非法但最终 content 合法时安全降级展示 content', async () => {
    httpClientMock.get.mockResolvedValueOnce({
      data: {
        date: '7-15',
        chapters: ['创世记1章', '   '],
        content: '创世记1章（权威正文）'
      }
    })

    const wrapper = mountPlan()
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBe('2026-07-15')
    expect(wrapper.text()).toContain('创世记1章（权威正文）')
  })

  test('换日成功前不推进已加载日期，成功后原子切换到新计划', async () => {
    vi.setSystemTime(new Date('2026-07-15T15:59:30.000Z'))
    const nextDayRequest = deferred()
    httpClientMock.get
      .mockResolvedValueOnce(plan('7-15'))
      .mockReturnValueOnce(nextDayRequest.promise)

    const wrapper = mountPlan()
    await flushPromises()
    expect(wrapper.vm.loadedDate).toBe('2026-07-15')

    await vi.advanceTimersByTimeAsync(60 * 1000)
    await flushPromises()

    expect(httpClientMock.get).toHaveBeenNthCalledWith(2, '/daily-plan', {
      params: { date: '2026-07-16', type: 'reading' },
      timeout: 30000
    })
    expect(wrapper.vm.loadedDate).toBe('2026-07-15')
    expect(wrapper.get('[role="status"]').text()).toContain('正在加载读经计划')

    await vi.advanceTimersByTimeAsync(60 * 1000)
    expect(httpClientMock.get).toHaveBeenCalledTimes(2)

    nextDayRequest.resolve(plan('7-16', ['创世记2章']))
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBe('2026-07-16')
    expect(wrapper.text()).toContain('7月16日')
    expect(wrapper.text()).toContain('创世记2章')
  })

  test('换日失败会隐藏旧计划，并在下一分钟重试恢复', async () => {
    vi.setSystemTime(new Date('2026-07-15T15:59:30.000Z'))
    httpClientMock.get
      .mockResolvedValueOnce(plan('7-15', ['旧日计划']))
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(plan('7-16', ['恢复后的新计划']))

    const wrapper = mountPlan()
    await flushPromises()

    await vi.advanceTimersByTimeAsync(60 * 1000)
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBe('2026-07-15')
    expect(wrapper.find('.reading-plan').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('自动重试')
    expect(wrapper.text()).not.toContain('旧日计划')

    await vi.advanceTimersByTimeAsync(60 * 1000)
    await flushPromises()

    expect(httpClientMock.get).toHaveBeenCalledTimes(3)
    expect(wrapper.vm.loadedDate).toBe('2026-07-16')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('恢复后的新计划')
  })

  test('旧日期响应晚到时不得覆盖新日期结果', async () => {
    vi.setSystemTime(new Date('2026-07-15T15:59:30.000Z'))
    const oldRequest = deferred()
    const newRequest = deferred()
    httpClientMock.get
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise)

    const wrapper = mountPlan()
    await vi.advanceTimersByTimeAsync(60 * 1000)
    await flushPromises()
    expect(httpClientMock.get).toHaveBeenCalledTimes(2)

    newRequest.resolve(plan('7-16', ['新日期结果']))
    await flushPromises()
    expect(wrapper.vm.loadedDate).toBe('2026-07-16')
    expect(wrapper.text()).toContain('新日期结果')

    oldRequest.resolve(plan('7-15', ['迟到的旧结果']))
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBe('2026-07-16')
    expect(wrapper.text()).toContain('新日期结果')
    expect(wrapper.text()).not.toContain('迟到的旧结果')
  })

  test('旧日请求跨过上海午夜返回时立即丢弃旧内容并请求新业务日', async () => {
    vi.setSystemTime(new Date('2026-07-15T15:59:50.000Z'))
    const oldRequest = deferred()
    const newRequest = deferred()
    httpClientMock.get
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise)

    const wrapper = mountPlan()
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(20 * 1000)

    oldRequest.resolve(plan('7-15', ['不得短暂显示的旧日计划']))
    await flushPromises()

    expect(httpClientMock.get).toHaveBeenCalledTimes(2)
    expect(httpClientMock.get).toHaveBeenNthCalledWith(2, '/daily-plan', {
      params: { date: '2026-07-16', type: 'reading' },
      timeout: 30000
    })
    expect(wrapper.vm.loadedDate).toBeNull()
    expect(wrapper.get('[role="status"]').text()).toContain('正在加载读经计划')
    expect(wrapper.text()).not.toContain('不得短暂显示的旧日计划')

    newRequest.resolve(plan('7-16', ['午夜后的新日计划']))
    await flushPromises()

    expect(wrapper.vm.loadedDate).toBe('2026-07-16')
    expect(wrapper.text()).toContain('午夜后的新日计划')
  })

  test('按 Asia/Shanghai 跨年换日，并用请求年份解释 recurring 展示日期', async () => {
    vi.setSystemTime(new Date('2026-12-31T15:59:30.000Z'))
    httpClientMock.get
      .mockResolvedValueOnce(plan('12-31', ['年末计划']))
      .mockResolvedValueOnce(plan('1-1', ['新年计划']))

    const wrapper = mountPlan()
    await flushPromises()
    expect(wrapper.text()).toContain('❤️2026读经计划❤️')

    await vi.advanceTimersByTimeAsync(60 * 1000)
    await flushPromises()

    expect(httpClientMock.get).toHaveBeenNthCalledWith(2, '/daily-plan', {
      params: { date: '2027-01-01', type: 'reading' },
      timeout: 30000
    })
    expect(wrapper.vm.loadedDate).toBe('2027-01-01')
    expect(wrapper.text()).toContain('❤️2027读经计划❤️')
    expect(wrapper.text()).toContain('1月1日')
    expect(wrapper.text()).toContain('新年计划')
  })

  test('卸载时清理换日定时器，之后不再发起请求', async () => {
    vi.setSystemTime(new Date('2026-07-15T15:59:30.000Z'))
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    httpClientMock.get.mockResolvedValueOnce(plan('7-15'))

    const wrapper = mountPlan()
    await flushPromises()
    expect(vi.getTimerCount()).toBe(1)

    wrapper.unmount()
    wrappers.delete(wrapper)

    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(httpClientMock.get).toHaveBeenCalledTimes(1)
  })
})
