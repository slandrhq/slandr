import { create } from 'zustand'
import type { HeldMine } from '@slandr/shared'
import { api } from '../lib/api'
import { threadKey } from './messageStore'

// Messages of yours a filter or a link rule is holding for a moderator
// (0.9.12). They aren't messages yet: only you see them, in place, until a
// moderator posts them or doesn't. Kept by channel, and by thread for
// replies, like the lists they show in.

interface HeldState {
  // By channel id, or thread:<parentId>
  held: Record<string, HeldMine[]>
  load: (channelId: string) => Promise<void>
  add: (h: HeldMine) => void
  remove: (h: HeldMine) => Promise<void>
}

const keyOf = (h: { channelId: string; parentId: string | null }) => (h.parentId ? threadKey(h.parentId) : h.channelId)

export const useHeldStore = create<HeldState>((set, get) => ({
  held: {},
  load: async (channelId) => {
    const res = await api.get<{ held: HeldMine[] }>(`/api/channels/${channelId}/held`).catch(() => null)
    if (!res) return
    set((s) => {
      // What was this channel's goes; what it has now comes in, each under its list.
      const next: Record<string, HeldMine[]> = {}
      for (const [k, list] of Object.entries(s.held)) {
        const rest = list.filter((h) => h.channelId !== channelId)
        if (rest.length) next[k] = rest
      }
      for (const h of res.held) next[keyOf(h)] = [...(next[keyOf(h)] ?? []), h]
      return { held: next }
    })
  },
  add: (h) => set((s) => {
    const k = keyOf(h)
    if (s.held[k]?.some((x) => x.id === h.id)) return s
    return { held: { ...s.held, [k]: [...(s.held[k] ?? []), h] } }
  }),
  remove: async (h) => {
    await api.delete(`/api/held/${h.id}`)
    set((s) => ({ held: { ...s.held, [keyOf(h)]: (s.held[keyOf(h)] ?? []).filter((x) => x.id !== h.id) } }))
    void get().load(h.channelId)
  },
}))
