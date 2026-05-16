import { getAuthHeaders } from './http-client'

const baseURL = import.meta.env.VITE_API_BASE || '/api'
const listeners = new Set()

let activeController = null
let reconnectTimer = null
let activeStreamPromise = null
let reconnectAttempts = 0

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

function scheduleReconnect(delay = 3000) {
  clearReconnectTimer()
  if (listeners.size === 0) return
  reconnectAttempts += 1
  emitToListeners({
    type: 'stream_reconnecting',
    attempts: reconnectAttempts,
    delay,
    timestamp: Date.now(),
  })
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    void ensureStream()
  }, delay)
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
    scheduleReconnect(1000)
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
