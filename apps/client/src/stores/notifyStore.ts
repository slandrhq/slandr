import { create } from 'zustand'
import { DEFAULT_NOTIFICATION_LEVEL, type ChannelNotificationSettings, type NotificationLevel, type ServerNotificationSettings } from '@slandr/shared'
import { api } from '../lib/api'
import { LoadOrder } from '../lib/loadOrder'

interface NotifyState {
  loaded: boolean
  servers: Record<string, ServerNotificationSettings>
  channels: Record<string, ChannelNotificationSettings>
  load: () => Promise<void>
  reset: () => void
  setServer: (serverId: string, patch: Partial<ServerNotificationSettings>) => Promise<void>
  setChannel: (serverId: string, channelId: string, patch: Partial<ChannelNotificationSettings>) => Promise<void>
  // From another of your devices
  applyServer: (serverId: string, settings: ServerNotificationSettings) => void
  applyChannel: (channelId: string, settings: ChannelNotificationSettings) => void
}

// A load asked for before a change here or from another device (notifications:changed) is answered after it: that
// server's or channel's settings stay as they are here, and an older answer than the one drawn is dropped (0.9.18, 5d)
const order = new LoadOrder()
/** The answer's settings, with those changed since load `n` was asked for as they are now. */
function keep<T>(n: number, kind: 's' | 'c', answer: Record<string, T>, now: Record<string, T>) {
  const out = { ...answer }
  for (const id of new Set([...Object.keys(answer), ...Object.keys(now)])) {
    if (!order.since(n, `${kind}:${id}`)) continue
    if (id in now) out[id] = now[id]
    else delete out[id]
  }
  return out
}

const plain: ServerNotificationSettings = { level: DEFAULT_NOTIFICATION_LEVEL, ignoreEveryone: false, ignoreRoles: false, mutedUntil: null }

/**
 * Your notification settings (5.6, 0.7.5): each server's level, whether
 * @everyone and role mentions count, muting, and channels set differently.
 * Kept with your account, so every device follows.
 */
export const useNotifyStore = create<NotifyState>((set, get) => ({
  loaded: false,
  servers: {},
  channels: {},
  load: async () => {
    const mine = order.ask()
    const r = await api.get<{ servers: Record<string, ServerNotificationSettings>; channels: Record<string, ChannelNotificationSettings> }>('/api/users/me/notifications')
    if (!order.take(mine)) return
    set((s) => ({ loaded: true, servers: keep(mine, 's', r.servers ?? {}, s.servers), channels: keep(mine, 'c', r.channels ?? {}, s.channels) }))
  },
  reset: () => { order.reset(); set({ loaded: false, servers: {}, channels: {} }) },
  setServer: async (serverId, patch) => {
    const before = get().servers[serverId] ?? plain
    order.touch(`s:${serverId}`)
    set((s) => ({ servers: { ...s.servers, [serverId]: { ...before, ...patch } } }))
    try {
      const saved = await api.put<ServerNotificationSettings & { serverId: string }>(`/api/users/me/notifications/${serverId}`, patch)
      set((s) => ({ servers: { ...s.servers, [serverId]: { level: saved.level, ignoreEveryone: saved.ignoreEveryone, ignoreRoles: saved.ignoreRoles, mutedUntil: saved.mutedUntil } } }))
    } catch (err) {
      set((s) => ({ servers: { ...s.servers, [serverId]: before } }))
      throw err
    }
  },
  setChannel: async (serverId, channelId, patch) => {
    const before = get().channels[channelId] ?? { level: null, mutedUntil: null }
    const next = { ...before, ...patch }
    order.touch(`c:${channelId}`)
    set((s) => ({ channels: { ...s.channels, [channelId]: next } }))
    try {
      await api.put(`/api/users/me/notifications/${serverId}/channels/${channelId}`, patch)
    } catch (err) {
      set((s) => ({ channels: { ...s.channels, [channelId]: before } }))
      throw err
    }
  },
  applyServer: (serverId, settings) => { order.touch(`s:${serverId}`); set((s) => ({ servers: { ...s.servers, [serverId]: settings } })) },
  applyChannel: (channelId, settings) => { order.touch(`c:${channelId}`); set((s) => ({ channels: { ...s.channels, [channelId]: settings } })) },
}))

export const mutedNow = (until: string | null | undefined) => !!until && new Date(until).getTime() > Date.now()

/** A server's settings (the defaults until you change them). */
export const useServerNotify = (serverId: string | undefined) => useNotifyStore((s) => (serverId && s.servers[serverId]) || plain)

/** Whether a channel is quiet for you: muted itself, or its whole server is. */
export function useChannelMuted(serverId: string, channelId: string) {
  return useNotifyStore((s) => mutedNow(s.channels[channelId]?.mutedUntil) || mutedNow(s.servers[serverId]?.mutedUntil))
}

export type Level = NotificationLevel
