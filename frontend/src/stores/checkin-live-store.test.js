import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const { subscribeMock } = vi.hoisted(() => ({
  subscribeMock: vi.fn(),
}))

vi.mock('../services/checkin-live-sync', () => ({
  subscribeCheckinLiveEvents: (listener) => subscribeMock(listener),
}))

describe('checkin live store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    subscribeMock.mockReset().mockImplementation(() => () => {})
  })

  test('只建立一次订阅并根据事件更新版本号与连接状态', async () => {
    const { useCheckinLiveStore } = await import('./checkin-live-store')
    const store = useCheckinLiveStore()

    let listener = null
    subscribeMock.mockImplementation((fn) => {
      listener = fn
      return () => {}
    })

    store.retain()
    store.retain()

    expect(subscribeMock).toHaveBeenCalledTimes(1)

    listener({ type: 'stream_connecting' })
    expect(store.connectionStatus).toBe('connecting')

    listener({ type: 'connected' })
    expect(store.connectionStatus).toBe('connected')

    listener({ type: 'user_state_recomputed' })
    expect(store.versions.users).toBe(1)
    expect(store.versions.ledger).toBe(1)
  })
})
