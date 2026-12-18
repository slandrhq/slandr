import { IDLE_AFTER_MS, SocketEvents } from '@slandr/shared'
import type { Socket } from 'socket.io-client'
import { emitWhileConnected } from './socket'

// While someone is active, tell the server at most this often.
const ACTIVE_EVERY_MS = 60_000
const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'] as const

/**
 * This tab's part in Away (5.11): after IDLE_AFTER_MS without input it
 * tells the server it's idle, and when input comes back, that it's active
 * (then at most once a minute, for "Active 25 min ago"). The server shows an
 * Online person as Away once every one of their tabs is idle. Returns a stop
 * function.
 */
export function trackActivity(socket: Socket) {
  let idle = false
  let lastSent = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const goIdle = () => {
    idle = true
    // (while it's down, nothing: onConnect says it as it's back)
    emitWhileConnected(socket, SocketEvents.PRESENCE_IDLE)
  }
  const onActivity = () => {
    clearTimeout(timer)
    timer = setTimeout(goIdle, IDLE_AFTER_MS)
    const now = Date.now()
    if (idle || now - lastSent >= ACTIVE_EVERY_MS) {
      idle = false
      lastSent = now
      emitWhileConnected(socket, SocketEvents.PRESENCE_ACTIVE)
    }
  }
  // A new connection starts active on the server; say so again if this tab
  // was idle when it reconnected.
  const onConnect = () => {
    lastSent = Date.now()
    if (idle) socket.emit(SocketEvents.PRESENCE_IDLE)
  }
  for (const type of ACTIVITY) window.addEventListener(type, onActivity, { passive: true, capture: true })
  socket.on('connect', onConnect)
  timer = setTimeout(goIdle, IDLE_AFTER_MS)
  return () => {
    clearTimeout(timer)
    for (const type of ACTIVITY) window.removeEventListener(type, onActivity, { capture: true })
    socket.off('connect', onConnect)
  }
}
