import i18n from 'i18next'
import { create } from 'zustand'
import type { ServerSound } from '@slandr/shared'
import { api } from '../lib/api'

interface SoundState {
  // Each server's soundboard sounds (0.9.11), oldest first, and its limit
  byServer: Record<string, ServerSound[]>
  limit: Record<string, number>
  load: (serverId: string) => Promise<void>
}

export const useSoundStore = create<SoundState>((set) => ({
  byServer: {},
  limit: {},
  load: async (serverId) => {
    const { sounds, limit } = await api.get<{ sounds: ServerSound[]; limit: number }>(`/api/servers/${serverId}/sounds`)
    set((s) => ({ byServer: { ...s.byServer, [serverId]: sounds }, limit: { ...s.limit, [serverId]: limit } }))
  },
}))

/** "2 s" on a soundboard button; "2.0 s" where there's room. */
export const soundLength = (ms: number, exact = false) => (exact ? i18n.t('{{seconds}} s', { seconds: (ms / 1000).toFixed(1) }) : i18n.t('{{seconds}} s', { seconds: Math.max(1, Math.round(ms / 1000)) }))
