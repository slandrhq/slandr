import { create } from 'zustand'
import type { FriendRequestSetting, Presence, RingSetting } from '@slandr/shared'
import { api } from '../lib/api'
import { usePresenceStore } from './presenceStore'
import { LoadOrder, keepTouched } from '../lib/loadOrder'

export interface Friend {
  id: string
  name: string
  image: string | null
  since: string
  // A server you share now ("in Book Club with you"), if any
  sharedServer: string | null
  online: boolean
  status: Presence
  lastActiveAt: string | null
  // In a call in a DM or a group now (0.9.18), never with whom
  inCall?: boolean
}

export interface PersonAt {
  id: string
  name: string
  image: string | null
  at: string
  sharedServer?: string | null
}

export interface FriendsData {
  friends: Friend[]
  incoming: PersonAt[]
  outgoing: PersonAt[]
  blocked: PersonAt[]
  requestsFrom: FriendRequestSetting
  // Who can ring you (0.9.18, part two)
  ringFrom?: RingSetting
}

interface FriendState {
  data: FriendsData | null
  // People you've blocked (2.10): their messages collapse for you
  blocked: Set<string>
  load: () => Promise<void>
  request: (userId: string) => Promise<'sent' | 'friends'>
  accept: (userId: string) => Promise<void>
  // Cancel your request, or decline theirs
  dropRequest: (userId: string) => Promise<void>
  remove: (userId: string) => Promise<void>
  block: (userId: string) => Promise<void>
  unblock: (userId: string) => Promise<void>
  setRequestsFrom: (value: FriendRequestSetting) => Promise<void>
  setRingFrom: (value: RingSetting) => Promise<void>
  // A friend is in a call in a DM or a group now, or not (friends:call)
  inCall: (userId: string, inCall: boolean) => void
  reset: () => void
}

// Loads cross (a reconnect's "ready", friends:changed, each change here asking again): an older answer is dropped, and
// what changed since a load was asked for keeps its value here (0.9.18, 5d): a friend's call, a block or unblock, your
// two settings
const order = new LoadOrder()
const SETTINGS = 'settings', blockId = (userId: string) => `block:${userId}`

/**
 * Friends, requests and blocking (2.4–2.10). Loaded when the app starts and
 * again on friends:changed; every change reloads from the server.
 */
export const useFriendStore = create<FriendState>((set, get) => ({
  data: null,
  blocked: new Set(),

  load: async () => {
    const requestedAt = Date.now(), mine = order.ask()
    const data = await api.get<FriendsData>('/api/friends')
    usePresenceStore.getState().seed(data.friends, requestedAt)
    if (!order.take(mine)) return
    set((s) => {
      const before = s.data
      const blocked = new Set(data.blocked.map((b) => b.id))
      for (const id of new Set([...blocked, ...s.blocked])) if (order.since(mine, blockId(id))) { if (s.blocked.has(id)) blocked.add(id); else blocked.delete(id) }
      return {
        blocked,
        data: {
          ...data,
          friends: keepTouched(order, mine, data.friends, before?.friends, (f) => f.id),
          ...(before && order.since(mine, SETTINGS, 'ringFrom') && { ringFrom: before.ringFrom }),
          ...(before && order.since(mine, SETTINGS, 'requestsFrom') && { requestsFrom: before.requestsFrom }),
        },
      }
    })
  },
  request: async (userId) => {
    const { state } = await api.post<{ state: 'sent' | 'friends' }>('/api/friends/requests', { userId })
    await get().load()
    return state
  },
  accept: async (userId) => {
    await api.post(`/api/friends/requests/${userId}/accept`)
    await get().load()
  },
  dropRequest: async (userId) => {
    await api.delete(`/api/friends/requests/${userId}`)
    await get().load()
  },
  remove: async (userId) => {
    await api.delete(`/api/friends/${userId}`)
    await get().load()
  },
  // Marked blocked once the server says so (0.9.18): a block needs a link, and without one it's refused
  block: async (userId) => {
    await api.put(`/api/friends/blocks/${userId}`)
    order.touch(blockId(userId))
    set((s) => ({ blocked: new Set([...s.blocked, userId]) }))
    await get().load()
  },
  unblock: async (userId) => {
    order.touch(blockId(userId))
    set((s) => ({ blocked: new Set([...s.blocked].filter((id) => id !== userId)) }))
    await api.delete(`/api/friends/blocks/${userId}`)
    await get().load()
  },
  setRingFrom: async (ringFrom) => {
    const before = get().data
    order.touch(SETTINGS, 'ringFrom')
    if (before) set({ data: { ...before, ringFrom } })
    try {
      await api.patch('/api/friends/settings', { ringFrom })
    } catch (err) {
      if (before) set({ data: before })
      throw err
    }
  },

  inCall: (userId, inCall) => (order.touch(userId, 'inCall'), set((s) => ({ data: s.data && { ...s.data, friends: s.data.friends.map((f) => (f.id === userId ? { ...f, inCall } : f)) } }))),

  setRequestsFrom: async (requestsFrom) => {
    const before = get().data
    order.touch(SETTINGS, 'requestsFrom')
    if (before) set({ data: { ...before, requestsFrom } })
    try {
      await api.patch('/api/friends/settings', { requestsFrom })
    } catch (err) {
      if (before) set({ data: before })
      throw err
    }
  },
  reset: () => { order.reset(); set({ data: null, blocked: new Set() }) },
}))

/** Incoming friend requests, for the badge on Home's Friends tab. */
export const useIncomingCount = () => useFriendStore((s) => s.data?.incoming.length ?? 0)
