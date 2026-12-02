// Singleton client for the server's notification socket (`/notifications`).
//
// Contract: while the client is running there is always exactly one open
// connection to `/notifications` — no more, no less.
//   - `ensureNotificationsSocket()` is idempotent: concurrent or repeated
//     calls reuse the OPEN/CONNECTING socket instead of opening another.
//   - The socket auto-reconnects (backoff) so a drop returns to one.
//   - State lives on `globalThis` so Vite HMR re-evals of this module still
//     share the same socket instead of opening a second one.
//   - A 25s `ping` keeps the connection alive; the server answers `pong`.
import { API_BASE, getToken } from './api'

export type NotificationListener = (frame: unknown) => void

interface SingletonState {
  ws: WebSocket | null
  started: boolean
  connecting: Promise<void> | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  pingTimer: ReturnType<typeof setInterval> | null
  backoffMs: number
  listeners: Set<NotificationListener>
  netListenersAttached: boolean
}

const GLOBAL_KEY = '__casinoNotificationsState'

function state(): SingletonState {
  const g = globalThis as unknown as Record<string, SingletonState | undefined>
  let s = g[GLOBAL_KEY]
  if (!s) {
    s = {
      ws: null,
      started: false,
      connecting: null,
      reconnectTimer: null,
      pingTimer: null,
      backoffMs: 1000,
      listeners: new Set(),
      netListenersAttached: false,
    }
    g[GLOBAL_KEY] = s
  }
  return s
}

const MAX_BACKOFF_MS = 15_000
const PING_MS = 25_000

function socketUrl(token: string): string {
  const wsBase = API_BASE.replace(/^http/, 'ws')
  return `${wsBase}/notifications?token=${encodeURIComponent(token)}`
}

function clearReconnect(s: SingletonState): void {
  if (s.reconnectTimer !== null) {
    clearTimeout(s.reconnectTimer)
    s.reconnectTimer = null
  }
}

function scheduleReconnect(s: SingletonState): void {
  if (!s.started || s.reconnectTimer !== null) return
  const delay = s.backoffMs
  s.backoffMs = Math.min(s.backoffMs * 2, MAX_BACKOFF_MS)
  s.reconnectTimer = setTimeout(() => {
    s.reconnectTimer = null
    void connect(s)
  }, delay)
}

function startHeartbeat(s: SingletonState): void {
  if (s.pingTimer !== null) return
  s.pingTimer = setInterval(() => {
    if (s.ws?.readyState === WebSocket.OPEN) {
      try {
        s.ws.send(JSON.stringify({ type: 'ping' }))
      } catch {
        // Send failure surfaces as close/error; the reconnect loop heals it.
      }
    }
  }, PING_MS)
}

function attachNetListeners(s: SingletonState): void {
  if (s.netListenersAttached || typeof window === 'undefined') return
  s.netListenersAttached = true
  // Offline -> the socket will drop; online/visible -> heal back to one now
  // instead of waiting for the next backoff tick.
  window.addEventListener('online', () => {
    if (s.started && !s.ws && !s.connecting) void connect(s)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && s.started && !s.ws && !s.connecting) {
      void connect(s)
    }
  })
}

async function connect(s: SingletonState): Promise<void> {
  // Singleton guard: an OPEN or CONNECTING socket is already "the one".
  if (s.ws && (s.ws.readyState === WebSocket.OPEN || s.ws.readyState === WebSocket.CONNECTING)) {
    return
  }
  if (s.connecting) return s.connecting
  s.connecting = (async () => {
    let token: string
    try {
      token = await getToken()
    } catch {
      scheduleReconnect(s)
      return
    }
    // Re-check after the await: a parallel connect() may have won the race.
    if (s.ws && (s.ws.readyState === WebSocket.OPEN || s.ws.readyState === WebSocket.CONNECTING)) {
      return
    }
    const ws = new WebSocket(socketUrl(token))
    s.ws = ws
    ws.onopen = () => {
      s.backoffMs = 1000
    }
    ws.onmessage = (ev) => {
      let frame: unknown = ev.data
      if (typeof ev.data === 'string') {
        try {
          frame = JSON.parse(ev.data)
        } catch {
          frame = ev.data
        }
      }
      for (const fn of s.listeners) {
        try {
          fn(frame)
        } catch {
          // A listener must never break dispatch to the others.
        }
      }
    }
    ws.onerror = () => {
      // Browsers follow error with close; the close handler reconnects.
      // If close never comes, nudge the socket shut so we heal to one.
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close()
        } catch {
          // Close failure still ends in reconnect via the close handler.
        }
      }
    }
    ws.onclose = () => {
      if (s.ws === ws) s.ws = null
      scheduleReconnect(s)
    }
  })().finally(() => {
    s.connecting = null
  })
  return s.connecting
}

/**
 * Start (or reuse) the single notification-socket connection. Safe to call
 * from every component that needs notifications — only one socket exists.
 */
export function ensureNotificationsSocket(): void {
  const s = state()
  attachNetListeners(s)
  startHeartbeat(s)
  if (s.started) {
    // Already running: heal in case the socket died without a timer pending.
    if (!s.ws && !s.connecting && s.reconnectTimer === null) void connect(s)
    return
  }
  s.started = true
  clearReconnect(s)
  void connect(s)
}

/** Current state of the single socket: useful for status dots and tests. */
export function getNotificationsStatus(): 'open' | 'connecting' | 'closed' {
  const s = state()
  if (s.ws) return s.ws.readyState === WebSocket.OPEN ? 'open' : 'connecting'
  return s.connecting ? 'connecting' : 'closed'
}

/** Test seam: fully stop the socket and timers (page teardown / tests). */
export function stopNotificationsSocket(): void {
  const s = state()
  s.started = false
  clearReconnect(s)
  if (s.pingTimer !== null) {
    clearInterval(s.pingTimer)
    s.pingTimer = null
  }
  s.connecting = null
  s.backoffMs = 1000
  if (s.ws) {
    const ws = s.ws
    s.ws = null
    ws.onclose = null
    try {
      ws.close()
    } catch {
      // Already gone — nothing to heal while stopped.
    }
  }
}

/** Subscribe to decoded frames from the single socket. Returns an unsubscribe fn. */
export function onNotificationFrame(fn: NotificationListener): () => void {
  const s = state()
  s.listeners.add(fn)
  return () => {
    s.listeners.delete(fn)
  }
}
