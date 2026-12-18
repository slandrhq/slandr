import { create } from 'zustand'
import { api } from '../lib/api'
import { useInstanceStore } from './instanceStore'

export interface Gif { id: string; url: string; width: number; height: number; source?: string | null; alt?: string }
export interface KlipyGif { id: string; url: string; preview: string; width: number; height: number; title: string }

interface GifState {
  // Your GIFs (0.7.7), newest first; null until loaded
  mine: Gif[] | null
  // Each server's own GIFs, and its limit
  byServer: Record<string, Gif[]>
  limit: Record<string, number>
  loadMine: () => Promise<void>
  loadServer: (serverId: string) => Promise<void>
  upload: (file: File) => Promise<void>
  // Keep a GIF from a message: one stored here (its address) or an attachment
  save: (from: { url: string } | { attachmentId: string }) => Promise<void>
  remove: (id: string) => Promise<void>
}

export const useGifStore = create<GifState>((set) => ({
  mine: null,
  byServer: {},
  limit: {},
  loadMine: async () => set({ mine: (await api.get<{ gifs: Gif[] }>('/api/gifs/mine')).gifs }),
  loadServer: async (serverId) => {
    const { gifs, limit } = await api.get<{ gifs: Gif[]; limit: number }>(`/api/servers/${serverId}/gifs`)
    set((s) => ({ byServer: { ...s.byServer, [serverId]: gifs }, limit: { ...s.limit, [serverId]: limit } }))
  },
  upload: async (file) => set({ mine: (await api.uploadForm<{ gifs: Gif[] }>('/api/gifs/mine', {}, file)).gifs }),
  save: async (from) => set({ mine: (await api.post<{ gifs: Gif[] }>('/api/gifs/mine/save', from)).gifs }),
  remove: async (id) => {
    await api.delete(`/api/gifs/mine/${id}`)
    set((s) => ({ mine: s.mine?.filter((g) => g.id !== id) ?? null }))
  },
}))

// What a message that is only a GIF's address shows as (0.7.7; Klipy's only while it's on here, 0.10.0 S96)
export { gifOf } from '../lib/gifOf'
/** Whether this instance has Klipy on (its gifSearch), which gifOf is told. */
export const useKlipyOn = () => useInstanceStore((s) => !!s.info?.gifSearch)
