import { create } from 'zustand'
import type { ServerEvent } from '@slandr/shared'
import { api } from '../lib/api'

/**
 * A server's scheduled events (0.9.11), for the Events row in its channel
 * list and the Events page: what's coming up, happening, or just over.
 * Read again whenever the server says they changed.
 */
interface EventState {
  events: Record<string, ServerEvent[]>
  canCreate: Record<string, boolean>
  load: (serverId: string) => Promise<void>
  /** The server said its events changed: read them again if they were ever read */
  changed: (serverId: string) => void
  /** Only an event's Interested count changed (0.9.14): set in place, nothing read again */
  interestHeard: (serverId: string, eventId: string, interested: number) => void
}

export const useEventStore = create<EventState>((set, get) => ({
  events: {},
  canCreate: {},
  load: async (serverId) => {
    const res = await api.get<{ events: ServerEvent[]; canCreate: boolean }>(`/api/servers/${serverId}/events`)
    set((s) => ({ events: { ...s.events, [serverId]: res.events }, canCreate: { ...s.canCreate, [serverId]: res.canCreate } }))
  },
  changed: (serverId) => { if (get().events[serverId]) void get().load(serverId).catch(() => {}) },
  interestHeard: (serverId, eventId, interested) => set((s) => {
    const list = s.events[serverId]
    return list ? { events: { ...s.events, [serverId]: list.map((e) => (e.id === eventId ? { ...e, interested } : e)) } } : {}
  }),
}))
