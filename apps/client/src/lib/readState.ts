import { create } from 'zustand'
import { api, inBackground } from './api'
import { useFollowedThreadsStore } from '../stores/followedThreadsStore'
import { useServerStore } from '../stores/serverStore'
import { useDmStore } from '../stores/dmStore'
import { useMentionsStore } from '../stores/mentionsStore'
import { channelBase } from './channelPaths'
import { hold, isHeld, release, releaseAll } from './readHold'

const WINDOW_MS = 500
// channelId → the window after a send, and whether another is owed at its end
const windows = new Map<string, { timer: ReturnType<typeof setTimeout>; again: boolean }>()

const send = (serverId: string, channelId: string) =>
  api.send(`${channelBase(serverId, channelId)}/read`).catch(() => {})

/** Signing out: drop read receipts still waiting to go (they'd fail anyway). */
export function cancelPendingReads() {
  for (const { timer } of windows.values()) clearTimeout(timer)
  windows.clear()
  releaseAll()
}

// A channel marked unread stays so while it's on screen (0.9.18): leaving it, or opening another, lets it be read.
useServerStore.subscribe((s, before) => {
  if (s.activeChannel?.channelId === before.activeChannel?.channelId) return
  if (before.activeChannel) release(before.activeChannel.channelId)
})

/**
 * You've seen this channel up to now. Clears its unread dot at once and tells
 * the server straight away (so a reload right after doesn't lose it); a burst
 * of messages after that is folded into one more request.
 */
export function markRead(serverId: string, channelId: string) {
  // Marked unread while it's on screen (0.9.18): left so until it's opened again
  if (isHeld(channelId)) return
  if (!serverId) useDmStore.getState().setUnread(channelId, false)
  useServerStore.getState().setUnread(serverId, channelId, false)
  useServerStore.getState().setMentioned(serverId, channelId, false)
  if (serverId) useMentionsStore.getState().clear(channelId)
  useServerStore.getState().setLastRead(serverId, channelId, new Date().toISOString())
  const open = windows.get(channelId)
  if (open) {
    open.again = true
    return
  }
  // Home's Mentions list asks for what was behind this channel's rows only now that the read is with the server
  void send(serverId, channelId).then(() => { if (serverId) useMentionsStore.getState().refill() })
  const entry = {
    again: false,
    timer: setTimeout(() => {
      windows.delete(channelId)
      if (entry.again) markRead(serverId, channelId)
    }, WINDOW_MS),
  }
  windows.set(channelId, entry)
}

/** The channel on screen, while the tab is visible. */
export function isWatching(serverId: string, channelId: string) {
  const active = useServerStore.getState().activeChannel
  return document.visibilityState === 'visible' && active?.serverId === serverId && active.channelId === channelId
}

/**
 * Whether what arrives there is read as it comes: it's on screen, and its reader has been to its newest
 * message (0.9.13: a channel opens at its "New" line, and isn't read before that).
 */
export function isReading(serverId: string, channelId: string) {
  return isWatching(serverId, channelId) && !useServerStore.getState().activeChannel?.behind && !isHeld(channelId)
}

/**
 * Mark unread (0.9.18): your place goes back to just before this message, here at once and then by the server's
 * answer, and every device of yours asks for its marks again (reads:changed, useSocket). While the channel stays
 * on screen nothing reads it; opening it again does. `parentId`: a reply in a thread, whose place moves instead.
 */
export async function markUnread(serverId: string, channelId: string, messageId: string, parentId: string | null = null) {
  // Held only where it's the channel on screen: elsewhere (a stage's chat) nothing reads it as it comes
  const active = useServerStore.getState().activeChannel
  if (!parentId && active?.serverId === serverId && active.channelId === channelId) hold(channelId)
  try {
    const { lastReadAt } = await api.post<{ lastReadAt: string }>(`${channelBase(serverId, channelId)}/messages/${messageId}/unread`)
    if (parentId) return
    useServerStore.getState().setLastRead(serverId, channelId, lastReadAt)
    // The open channel's "New" line moves to it now (Channel.tsx)
    useUnreadMarks.setState((s) => ({ marks: { ...s.marks, [channelId]: { at: lastReadAt, n: (s.marks[channelId]?.n ?? 0) + 1 } } }))
  } catch (err) {
    if (!parentId) release(channelId)
    throw err
  }
}

/** Each channel's latest Mark unread here (0.9.18): where its "New" line goes now, while it's open. */
export const useUnreadMarks = create<{ marks: Record<string, { at: string; n: number }> }>(() => ({ marks: {} }))

/**
 * Mark as read for a whole server (0.9.18): its dots go here at once, and a channel there marked unread is read
 * again; every device then asks again (reads:changed). Refused (a 429 among them): what was shown is asked for again,
 * and the error goes to the caller to show.
 */
export async function markServerRead(serverId: string) {
  const { setUnread, setMentioned, channels, loadChannels, loadServers } = useServerStore.getState()
  releaseServer(serverId)
  for (const c of channels[serverId] ?? []) { setUnread(serverId, c.id, false); setMentioned(serverId, c.id, false) }
  useServerStore.setState((s) => ({ servers: s.servers.map((x) => (x.id === serverId ? { ...x, unread: false, mentions: 0 } : x)) }))
  useFollowedThreadsStore.setState((s) => ({ unread: { ...s.unread, [serverId]: false } }))
  try {
    await api.post(`/api/servers/${serverId}/read`)
  } catch (err) {
    if (channels[serverId]) inBackground(loadChannels(serverId))
    inBackground(loadServers())
    inBackground(useFollowedThreadsStore.getState().load(serverId))
    throw err
  }
}

/** A server read as a whole (here or on another device): its channels marked unread here are read again. */
export function releaseServer(serverId: string) {
  for (const c of useServerStore.getState().channels[serverId] ?? []) release(c.id)
  const active = useServerStore.getState().activeChannel
  if (active?.serverId === serverId) release(active.channelId)
}
