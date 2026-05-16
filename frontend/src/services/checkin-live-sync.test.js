import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { getAuthHeadersMock } = vi.hoisted(() => ({
  getAuthHeadersMock: vi.fn(() => ({ Authorization: 'Bearer test-token' })),
}))

vi.mock('./http-client', () => ({
  getAuthHeaders: () => getAuthHeadersMock(),
}))

const {
  __resetCheckinLiveSyncForTests,
  subscribeCheckinLiveEvents,
} = await import('./checkin-live-sync')

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function createReaderFromChunks(chunks = []) {
  const encoder = new TextEncoder()
  let index = 0
  return {
    async read() {
      if (index >= chunks.length) {
        return { done: true, value: undefined }
      }
      const value = encoder.encode(chunks[index])
      index += 1
      return { done: false, value }
    },
  }
}

describe('checkin live sync client', () => {
  beforeEach(() => {
    __resetCheckinLiveSyncForTests()
    getAuthHeadersMock.mockClear()
  })

  afterEach(() => {
    __resetCheckinLiveSyncForTests()
    vi.unstubAllGlobals()
  })

  test('建立流后会解析服务端事件并通知订阅者', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      body: {
        getReader() {
          return createReaderFromChunks([
            'event: checkin-sync\n',
            'data: {"type":"connected","reason":"stream_connected"}\n\n',
            'event: checkin-sync\n',
            'data: {"type":"checkin_detected","groupId":"group@g.us","reason":"message_processed"}\n\n',
          ])
        },
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const events = []
    const unsubscribe = subscribeCheckinLiveEvents((event) => {
      events.push(event)
    })

    await flushPromises()
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'stream_connecting',
      }),
      expect.objectContaining({
        type: 'connected',
        reason: 'stream_connected',
        __eventName: 'checkin-sync',
      }),
      expect.objectContaining({
        type: 'checkin_detected',
        groupId: 'group@g.us',
        reason: 'message_processed',
        __eventName: 'checkin-sync',
      }),
      expect.objectContaining({
        type: 'stream_reconnecting',
      }),
    ]))

    unsubscribe()
  })
})
