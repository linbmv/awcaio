import { getAuthHeaders } from './http-client'

const baseURL = import.meta.env.VITE_API_BASE || '/api'
const listeners = new Set()

// 重连退避：固定 3s 会在服务端持续 5xx 或未登录时形成高频空转。
// 采用指数退避（3s→6s→12s→24s，上限 30s）；未登录（无 token）时用更长的基准，
// 避免登出后仍每秒重连。真正的重连终止依赖 listeners 清空后调用 stopStream。
const RECONNECT_BASE_MS = 3000
const RECONNECT_MAX_MS = 30000
const NO_AUTH_RECONNECT_MS = 15000

let activeController = null
let reconnectTimer = null
let activeStreamPromise = null
let reconnectAttempts = 0

function computeBackoffDelay(attempts) {
  const exp = RECONNECT_BASE_MS * Math.pow(2, Math.max(0, attempts - 1))
  return Math.min(exp, RECONNECT_MAX_MS)
}

function emitToListeners(payload) {
  listeners.forEach(listener => {
    try {
      listener(payload)
    } catch (error) {
      console.error('[checkin-live-sync] listener failed:', error)
    }
  })
}

function clearReconnectTimer() {
  if (!reconnectTimer) return
  clearTimeout(reconnectTimer)
  reconnectTimer = null
}

function stopStream() {
  clearReconnectTimer()
  if (activeController) {
    activeController.abort()
    activeController = null
  }
  activeStreamPromise = null
  reconnectAttempts = 0
}

function scheduleReconnect(delay = null) {
  clearReconnectTimer()
  if (listeners.size === 0) return
  reconnectAttempts += 1
  const effectiveDelay = delay ?? computeBackoffDelay(reconnectAttempts)
  emitToListeners({
    type: 'stream_reconnecting',
    attempts: reconnectAttempts,
    delay: effectiveDelay,
    timestamp: Date.now(),
  })
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    void ensureStream()
  }, effectiveDelay)
}

function normalizeStreamError(error) {
  if (!error) return 'stream_error'
  if (error.name === 'AbortError') return 'stream_aborted'
  return error.message || 'stream_error'
}

function parseStreamFrame(frame = '') {
  const lines = String(frame || '').split(/\r?\n/)
  let eventName = 'message'
  const dataLines = []

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim() || 'message'
      continue
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }

  if (dataLines.length === 0) return null

  const serialized = dataLines.join('\n')
  try {
    const parsed = JSON.parse(serialized)
    return {
      ...parsed,
      __eventName: eventName,
    }
  } catch {
    return {
      type: 'raw',
      raw: serialized,
      __eventName: eventName,
    }
  }
}

async function consumeStream(reader, signal) {
  const decoder = new TextDecoder()
  let buffer = ''

  while (!signal.aborted && listeners.size > 0) {
    const { done, value } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    let boundary = buffer.indexOf('\n\n')

    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const parsed = parseStreamFrame(frame)
      if (parsed) {
        emitToListeners(parsed)
      }
      boundary = buffer.indexOf('\n\n')
    }
  }

  if (buffer.trim()) {
    const parsed = parseStreamFrame(buffer)
    if (parsed) {
      emitToListeners(parsed)
    }
  }
}

async function openStream() {
  const authHeaders = getAuthHeaders()
  if (!authHeaders.Authorization) {
    scheduleReconnect(NO_AUTH_RECONNECT_MS)
    return
  }

  emitToListeners({
    type: reconnectAttempts > 0 ? 'stream_reconnecting' : 'stream_connecting',
    attempts: reconnectAttempts,
    timestamp: Date.now(),
  })

  const controller = new AbortController()
  activeController = controller

  try {
    const response = await fetch(`${baseURL}/whatsapp/auto-checkin/stream`, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        ...authHeaders,
      },
      cache: 'no-store',
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    if (!response.body?.getReader) {
      throw new Error('stream_reader_unavailable')
    }

    await consumeStream(response.body.getReader(), controller.signal)
    reconnectAttempts = 0
  } catch (error) {
    if (!controller.signal.aborted) {
      emitToListeners({
        type: 'stream_error',
        reason: normalizeStreamError(error),
        timestamp: Date.now(),
      })
    }
  } finally {
    if (activeController === controller) {
      activeController = null
    }
    activeStreamPromise = null
    if (!controller.signal.aborted && listeners.size > 0) {
      scheduleReconnect()
    }
  }
}

function ensureStream() {
  if (activeStreamPromise || listeners.size === 0) {
    return activeStreamPromise
  }

  activeStreamPromise = openStream()
  return activeStreamPromise
}

export function subscribeCheckinLiveEvents(listener) {
  if (typeof listener !== 'function') {
    return () => {}
  }

  listeners.add(listener)
  void ensureStream()

  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopStream()
    }
  }
}

export function __resetCheckinLiveSyncForTests() {
  listeners.clear()
  stopStream()
}

export const __checkinLiveSyncInternals = {
  parseStreamFrame,
}
