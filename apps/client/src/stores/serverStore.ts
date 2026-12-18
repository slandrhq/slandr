import { create } from 'zustand'
import { usePeopleStore } from './peopleStore'
import { api, inBackground } from '../lib/api'
import { isHeld } from '../lib/readHold'
import { LoadOrder, keepTouched } from '../lib/loadOrder'
import { Permissions, hasPermission, lockedBits, type Permission } from '@slandr/shared'
import type { Channel, Ownership, ServerAccess, ServerSummary } from '../lib/types'

interface ServerState {
  servers: ServerSummary[]
  serversLoaded: boolean
  channels: Record<string, Channel[]>
  // Members live in peopleStore (0.9.0), by id and in pages, never all at once.
  // Your permissions per server (GET /me), refreshed when roles change
  access: Record<string, ServerAccess>
  // The channel on screen, so activity there counts as read. behind (0.9.13): it opened at its "New" line and
  // its reader hasn't been to its newest message yet, so it isn't read and what arrives there isn't either.
  activeChannel: { serverId: string; channelId: string; behind?: boolean } | null
  // How many servers you may own and do (null until loaded)
  ownership: Ownership | null

  loadServers: () => Promise<ServerSummary[]>
  loadChannels: (serverId: string) => Promise<Channel[]>
  addServer: (server: ServerSummary) => void
  updateServer: (server: ServerSummary) => void
  // Left, deleted, or removed from: forget everything about it
  removeServer: (serverId: string) => void
  // Your servers in your order (0.7.7): here at once, and saved for every device
  orderServers: (serverIds: string[], save?: boolean) => void
  loadAccess: (serverId: string) => Promise<void>
  upsertChannel: (channel: Channel) => void
  // Put a server's channels in this order, top to bottom (saved, then shown)
  // parents: channels moved into (or out of) a category (0.7.5); syncPermissions: whether they follow it
  reorderChannels: (serverId: string, channelIds: string[], move?: { parents: Record<string, string | null>; syncPermissions: boolean }) => Promise<void>
  setFolded: (serverId: string, categoryId: string, folded: boolean) => void
  // A voice channel's people as avatars only (0.7.7): here at once, then saved for every device
  setCompact: (serverId: string, channelId: string, compact: boolean, save?: boolean) => void
  removeChannel: (serverId: string, channelId: string) => void
  setUnread: (serverId: string, channelId: string, unread: boolean) => void
  // You've read a channel up to now (keeps the "New" divider honest without a reload)
  setLastRead: (serverId: string, channelId: string, at: string) => void
  // Someone mentioned you in a channel you're not looking at (the "@")
  setMentioned: (serverId: string, channelId: string, mentioned: boolean) => void
  // Something new in a server, as it happens: its unread mark, and one more mention when it was one (Home's rail)
  noteNews: (serverId: string, mention?: boolean) => void
  setActiveChannel: (active: { serverId: string; channelId: string; behind?: boolean } | null) => void
  loadOwnership: () => Promise<void>
  reset: () => void
}

const empty = {
  servers: [], serversLoaded: false, channels: {}, access: {}, activeChannel: null,
  ownership: null,
}

const byPosition = (a: Channel, b: Channel) => a.position - b.position || a.id.localeCompare(b.id)

// Your servers are asked for more than once (Home, a connection made again) and answered in any order, while
// news reaches this device (0.9.13). Each load is numbered as it's asked for: an answer older than the one
// shown is dropped, and so is one asked for before you were mentioned or chose an order here (`dated`), since
// it may have been made before that; whoever dates the list asks for it again.
let asked = 0, shown = 0, dated = 0
// The last load asked for before a sign-out: an answer to it or an older one is the last person's
let signedOutAt = 0
// Per server, the newest load asked for when something new was last noted there: an answer no newer keeps the mark.
const newsAt = new Map<string, number>()
// Loads not answered yet, and when the last answer came
let flying = 0, landed = 0
// What changed here since a load was asked for (0.9.18, 5d: lib/loadOrder.ts): a server added or changed live stays as
// it is, and one you left or were removed from doesn't come back with an answer asked for before. Its numbers are `asked`'s.
const serverOrder = new LoadOrder()
// Each server's channel list, ordered the same way: a stale answer after channel:activity lost another channel's
// unread dot or its @, and one asked for before a channel was deleted, moved or renamed put it back as it was
const channelOrders = new Map<string, LoadOrder>()
const channelOrder = (serverId: string) => {
  let order = channelOrders.get(serverId)
  if (!order) channelOrders.set(serverId, (order = new LoadOrder()))
  return order
}

export const useServerStore = create<ServerState>((set, get) => ({
  ...empty,

  loadServers: async () => {
    const mine = (asked = serverOrder.ask())
    flying++
    const { servers } = await api.get<{ servers: ServerSummary[] }>('/api/servers').finally(() => { flying--; landed = Date.now() })
    // (The first answer is shown whatever its age: a newer one is on its way.)
    if (mine <= signedOutAt || (get().serversLoaded && (mine < shown || mine <= dated))) return servers
    shown = Math.max(shown, mine)
    const kept = keepTouched(serverOrder, mine, servers, get().servers, (s) => s.id)
    serverOrder.take(mine)
    set({ servers: kept.map((s) => ((newsAt.get(s.id) ?? 0) >= mine ? { ...s, unread: true } : s)), serversLoaded: true })
    return servers
  },

  loadChannels: async (serverId) => {
    const order = channelOrder(serverId), mine = order.ask()
    const { channels } = await api.get<{ channels: Channel[] }>(`/api/servers/${serverId}/channels`)
    // A newer answer is drawn already, or the server was left meanwhile (0.9.18, 5d)
    if (!order.take(mine)) return get().channels[serverId] ?? channels
    // The channel on screen is read, whatever this (possibly older) answer
    // says: it may have been fetched before our read reached the server.
    // Not one marked unread here (0.9.18): that's the answer that counts.
    set((s) => ({
      channels: {
        ...s.channels,
        [serverId]: keepTouched(order, mine, channels, s.channels[serverId], (c) => c.id).sort(byPosition).map((c) =>
          s.activeChannel?.serverId === serverId && s.activeChannel.channelId === c.id && !s.activeChannel.behind && !isHeld(c.id) ? { ...c, unread: false, mentioned: false } : c),
      },
    }))
    return get().channels[serverId] ?? channels
  },

  addServer: (server) => { serverOrder.touch(server.id); set((s) => ({ servers: [...s.servers.filter((x) => x.id !== server.id), server] })) },

  updateServer: (server) => {
    if (get().servers.some((x) => x.id === server.id)) serverOrder.touch(server.id)
    set((s) => ({ servers: s.servers.map((x) => (x.id === server.id ? { ...x, ...server } : x)) }))
  },

  orderServers: (serverIds, save = false) => {
    const before = get().servers
    const rank = new Map(serverIds.map((id, i) => [id, i]))
    // Servers you're only looking into as an Admin (6.3) stay at the end.
    const at = (s: ServerSummary) => (s.adminView ? Infinity : rank.get(s.id) ?? serverIds.length)
    set({ servers: before.map((s, i) => ({ s, i })).sort((a, b) => at(a.s) - at(b.s) || a.i - b.i).map(({ s }) => s) })
    // A list on its way was made before this order and would put the old one back. Asked for again once the
    // order is saved: every device of yours hears of it then, this one too.
    dated = asked
    if (save) api.put('/api/users/me/servers/order', { serverIds }).catch(() => set({ servers: before }))
    else inBackground(get().loadServers())
  },
  removeServer: (serverId) =>
    (usePeopleStore.getState().forget(serverId), serverOrder.removed(serverId), channelOrder(serverId).reset(), set((s) => {
      const drop = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== serverId))
      return {
        servers: s.servers.filter((x) => x.id !== serverId),
        channels: drop(s.channels),
        access: drop(s.access),
        activeChannel: s.activeChannel?.serverId === serverId ? null : s.activeChannel,
      }
    })),

  loadAccess: async (serverId) => {
    const access = await api.get<ServerAccess>(`/api/servers/${serverId}/me`)
    set((s) => ({ access: { ...s.access, [serverId]: access } }))
  },

  // Shown in the new order at once; if saving fails, the list is reloaded
  // as the server has it.
  reorderChannels: async (serverId, channelIds, move) => {
    for (const id of channelIds) channelOrder(serverId).touch(id, 'position', 'parentId', 'permissionsSynced')
    set((s) => {
      const list = s.channels[serverId]
      if (!list) return s
      const next = channelIds.map((id, position) => {
        const c = list.find((x) => x.id === id)!
        return move && id in move.parents ? { ...c, position, parentId: move.parents[id], permissionsSynced: move.syncPermissions } : { ...c, position }
      })
      return { channels: { ...s.channels, [serverId]: next } }
    })
    try {
      await api.put(`/api/servers/${serverId}/channels/order`, { channelIds, ...move })
    } catch (err) {
      await get().loadChannels(serverId).catch(() => {})
      throw err
    }
  },

  // Created or updated channels, from our own requests or live events. Lists
  // not loaded yet are left alone; they load fresh when opened.
  upsertChannel: (channel) =>
    set((s) => {
      const list = s.channels[channel.serverId]
      if (!list) return s
      channelOrder(channel.serverId).touch(channel.id)
      const old = list.find((c) => c.id === channel.id)
      const next = [...list.filter((c) => c.id !== channel.id), {
        ...channel,
        unread: channel.unread ?? old?.unread ?? false,
        mentioned: channel.mentioned ?? old?.mentioned ?? false,
        lastReadAt: channel.lastReadAt ?? old?.lastReadAt,
      }]
      return { channels: { ...s.channels, [channel.serverId]: next.sort(byPosition) } }
    }),

  setFolded: (serverId, categoryId, folded) => set((s) => {
    channelOrder(serverId).touch(categoryId, 'folded')
    const list = s.channels[serverId]
    if (!list) return s
    return { channels: { ...s.channels, [serverId]: list.map((c) => (c.id === categoryId ? { ...c, folded } : c)) } }
  }),
  setCompact: (serverId, channelId, compact, save = false) => {
    const flip = (on: boolean) => set((s) => {
      channelOrder(serverId).touch(channelId, 'compact')
      const list = s.channels[serverId]
      if (!list) return s
      return { channels: { ...s.channels, [serverId]: list.map((c) => (c.id === channelId ? { ...c, compact: on } : c)) } }
    })
    flip(compact)
    if (save) api.put(`/api/servers/${serverId}/channels/${channelId}/compact`, { compact }).catch(() => flip(!compact))
  },
  removeChannel: (serverId, channelId) =>
    (channelOrder(serverId).removed(channelId), set((s) => (s.channels[serverId]
      ? { channels: { ...s.channels, [serverId]: s.channels[serverId].filter((c) => c.id !== channelId) } }
      : s))),

  setUnread: (serverId, channelId, unread) =>
    set((s) => {
      channelOrder(serverId).touch(channelId, 'unread')
      const list = s.channels[serverId]
      if (!list?.some((c) => c.id === channelId && !!c.unread !== unread)) return s
      return { channels: { ...s.channels, [serverId]: list.map((c) => (c.id === channelId ? { ...c, unread } : c)) } }
    }),

  setLastRead: (serverId, channelId, at) =>
    (channelOrder(serverId).touch(channelId, 'lastReadAt'), set((s) => (s.channels[serverId]
      ? { channels: { ...s.channels, [serverId]: s.channels[serverId].map((c) => (c.id === channelId ? { ...c, lastReadAt: at } : c)) } }
      : s))),

  noteNews: (serverId, mention = false) => {
    newsAt.set(serverId, asked)
    // A mention is one more, unless a list is on its way or came a moment ago: that one may have been made
    // before the mention, or have counted it already (you're told a moment after the message is stored), so
    // adding one here would be right in some orders only. The server counts again then (0.9.13).
    const recount = mention && (flying > 0 || Date.now() - landed < 5000)
    set((s) => {
      const server = s.servers.find((x) => x.id === serverId)
      if (!server || (server.unread && (!mention || recount))) return s
      return { servers: s.servers.map((x) => (x.id === serverId ? { ...x, unread: true, mentions: (x.mentions ?? 0) + (mention && !recount ? 1 : 0) } : x)) }
    })
    if (recount) { dated = asked; inBackground(get().loadServers()) }
  },
  setMentioned: (serverId, channelId, mentioned) =>
    set((s) => {
      channelOrder(serverId).touch(channelId, 'mentioned')
      const list = s.channels[serverId]
      if (!list?.some((c) => c.id === channelId && !!c.mentioned !== mentioned)) return s
      return { channels: { ...s.channels, [serverId]: list.map((c) => (c.id === channelId ? { ...c, mentioned } : c)) } }
    }),

  setActiveChannel: (activeChannel) => set({ activeChannel }),

  loadOwnership: async () => {
    const ownership = await api.get<Ownership>('/api/users/me/ownership')
    set({ ownership })
  },

  reset: () => {
    usePeopleStore.getState().reset()
    // Signed out: an answer still on its way is the last person's, and never lands
    serverOrder.reset(); signedOutAt = asked = shown = dated = serverOrder.ask(); newsAt.clear()
    for (const order of channelOrders.values()) order.reset()
    set(empty)
  },
}))

/**
 * Still one of your servers, as far as we know. False once you've left it or
 * it was deleted, so nothing refetches its data in the moment before the
 * page moves on.
 */
export function useIsMyServer(serverId: string) {
  return useServerStore((s) => !s.serversLoaded || s.servers.some((x) => x.id === serverId))
}

/** Whether you could own one more server (null until known). */
export function useCanOwnAnother() {
  return useServerStore((s) => (s.ownership ? s.ownership.limit === null || s.ownership.owned < s.ownership.limit : null))
}

/**
 * Whether, and how, you're looking into a server as an instance Admin (6.3).
 * What a member does just by being one (an event's Interested) isn't an
 * Admin's looking in, in either mode.
 */
export function useAdminView(serverId?: string | null) {
  return useServerStore((s) => (serverId ? s.servers.find((x) => x.id === serverId)?.adminView ?? null : null))
}

/**
 * Looking in read-only: the server refuses whatever would change something
 * there, so nothing that would is offered: a vote, a reaction, Follow,
 * Report, Edit and Delete on what you wrote there earlier.
 */
export function useLooksOnly(serverId?: string | null) {
  return useAdminView(serverId) === 'view'
}

/** Whether you hold a permission in a server (false until it's loaded). */
export function useCan(serverId: string, permission: Permission) {
  return useServerStore((s) => {
    const access = s.access[serverId]
    return !!access && !lockedAway(access, permission) && (access.isOwner || hasPermission(access.permissions, permission))
  })
}

/**
 * Whether an instance Admin's locks withhold the whole of a permission here (0.9.21): from the Principal and
 * Administrator too, as the server answers (lib/access.ts can()); an Admin looking in isn't held by them.
 */
function lockedAway(access: ServerAccess, permission: Permission) {
  return !access.adminView && !!access.locks && (permission & ~lockedBits(access.locks)) === 0n
}

/**
 * Whether you hold a permission in one channel (0.9.11): the channel's own
 * permissions on top of your roles', as the channel list says. Before the
 * list has it, your server-wide answer.
 */
export function useChannelCan(serverId: string, channelId: string, permission: Permission) {
  return useServerStore((s) => {
    const access = s.access[serverId]
    if (!access) return false
    // Posting paused by an instance Admin (0.9.21): reactions aren't offered, but to an Admin looking in
    if (permission === Permissions.ADD_REACTIONS && access.locks?.posting && !access.adminView) return false
    if (lockedAway(access, permission)) return false
    const here = s.channels[serverId]?.find((c) => c.id === channelId)?.permissions
    return here !== undefined ? hasPermission(here, permission) : access.isOwner || hasPermission(access.permissions, permission)
  })
}
