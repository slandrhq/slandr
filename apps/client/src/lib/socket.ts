import { io, type Socket } from 'socket.io-client'
import { SocketEvents } from '@slandr/shared'

let socket: Socket | null = null
// Meant to be connected: signed in, and not deactivated.
let wanted = false
// Connected since connectSocket(): every connection after that one is a return (onReturn).
let connectedOnce = false
const returns = new Set<() => void>()
let triedAt = 0

/**
 * The page's one socket, the same object from the first call on. Signing
 * out disconnects it and signing in connects it again, so listeners put on
 * once for the whole app stay on. A new object each time left some behind
 * after signing out and in without a page load: Away, notices for you,
 * held messages, a server's safety and onboarding, and coming back after
 * the server ends a connection (useSocket).
 *
 * It keeps trying for as long as it's down. Until 0.9.13 it gave up after
 * ten attempts (about three minutes) and stayed down until the page was
 * loaded again, which the desktop app in the tray never is.
 */
export function getSocket(): Socket {
  if (!socket) {
    socket = io(import.meta.env.VITE_API_URL ?? '', {
      withCredentials: true,
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
    })
    socket.on('connect', () => {
      const back = connectedOnce
      connectedOnce = true
      if (back) for (const fn of [...returns]) fn()
    })
  }
  return socket
}

/**
 * Sent only while connected (0.10.2): what's stale once it's old (typing, Away's idle and active) isn't kept for the
 * return. socket.io-client keeps every emit made while it's down and sends them all at once when it's back: ten minutes
 * of typing on a train was 200 typing signals in one burst, ahead of the message. Away says itself again as it
 * connects (lib/idle.ts).
 */
export function emitWhileConnected(socket: Socket, event: string, ...args: unknown[]) {
  if (socket.connected) socket.emit(event, ...args)
}

export function connectSocket() {
  wanted = true
  const s = getSocket()
  // Connected, or on its way (0.9.18, 5d): asked again before the server had answered the first (the app's start runs
  // twice in development), connect() sent the server a second "connect", which it answered by closing the connection.
  // It came back a second later, in about four page loads of ten, and "ready" asked for everything again.
  if (s.connected || s.active) return
  s.connect()
}

export function disconnectSocket() {
  wanted = false
  connectedOnce = false
  if (!socket) return
  socket.disconnect()
  // Nothing written while it was down is sent by whoever signs in next.
  socket.sendBuffer = []
  socket.receiveBuffer = []
}

/**
 * The connection is back after being lost, however it came back: the
 * library's own attempts, or a connect() after the server ended or refused
 * it (useSocket). What was missed meanwhile isn't replayed, so whoever shows
 * a channel or a thread joins and loads again. Returns a function that stops
 * listening.
 */
export function onReturn(fn: () => void) {
  returns.add(fn)
  return () => { returns.delete(fn) }
}

/**
 * An attempt now rather than when the wait between attempts ends (up to 45
 * seconds): the network is back, or the window is in front again. At most
 * one every five seconds, so an attempt on its way isn't cut off by the next.
 */
export function tryNow() {
  if (!socket || !wanted || socket.connected || Date.now() - triedAt < 5000) return
  triedAt = Date.now()
  socket.disconnect().connect()
}

type Ack = { success: boolean; error?: string }

/**
 * Subscribe this socket to a channel's messages and typing. The server checks
 * access; a socket that hasn't joined receives nothing from the channel.
 */
export async function joinChannel(channelId: string): Promise<boolean> {
  const s = getSocket()
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!s.connected) await new Promise<void>((resolve) => s.once('connect', () => resolve()))
    try {
      const ack = (await s.timeout(5000).emitWithAck(SocketEvents.CHANNEL_JOIN, { channelId })) as Ack
      return ack.success
    } catch {
      // No answer (the connection dropped mid-join, or the server is slow)
      // isn't a refusal: try again once connected.
    }
  }
  return false
}

export function leaveChannel(channelId: string) {
  const s = getSocket()
  if (s.connected) s.emit(SocketEvents.CHANNEL_LEAVE, { channelId })
}
