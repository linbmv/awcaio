import { afterEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import StatisticsPanel from './StatisticsPanel.vue'

const { apiServiceMock } = vi.hoisted(() => ({
  apiServiceMock: {
    getStatistics: vi.fn(),
    getStatisticsPreview: vi.fn(),
  },
}))

vi.mock('../services/api', () => ({
  default: apiServiceMock,
}))

describe('StatisticsPanel', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  test('emits displayText only and never exposes machine mention text', async () => {
    vi.useFakeTimers()
    apiServiceMock.getStatisticsPreview.mockResolvedValueOnce({
      data: {
        text: '@8613800000000\nToday unread',
        displayText: '@Alice\nToday unread',
      },
    })

    const wrapper = mount(StatisticsPanel, {
      props: {
        users: [],
        activeGroupId: 'g@g.us',
      },
    })

    await vi.advanceTimersByTimeAsync(500)
    await flushPromises()

    expect(apiServiceMock.getStatisticsPreview).toHaveBeenCalledWith('g@g.us')
    expect(wrapper.emitted('update-statistics')).toEqual([['@Alice\nToday unread']])
    expect(wrapper.emitted('update-send-text')).toBeUndefined()
  })
})
