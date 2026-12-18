import { create } from 'zustand'
import type { AttachmentInfo, MessageFilesEvent, VideoJobUpdate, VideoQueuePlace } from '@slandr/shared'
import { api } from '../lib/api'
import { useMessageStore } from './messageStore'
import type { VideoJobSeen } from '../lib/videoQueue'

/*
 * Your videos waiting their turn (0.9.19, part twelve): the server takes each at once and prepares it when its turn comes
 * (lib/videoQueue.ts there). Its place ("2 ahead"), then preparing, then ready or failed, come by video:job
 * (hooks/useSocket.ts) and fill the tray's line; a message already sent hears the same through message:files, as
 * everyone looking at it does. After a reconnect, anything still waiting is asked about again (an event may have been
 * missed meanwhile).
 */
export type VideoJobView = VideoJobSeen
export { queueLine } from '../lib/videoQueue'

interface VideoJobsState {
  /** By attachment id */
  attachments: Record<string, VideoJobView>
  /** A tour video's, by server id (Server settings → Search and sharing asks again when it changes) */
  tours: Record<string, VideoJobView & { at: number }>
  apply: (u: VideoJobUpdate) => void
  /** Its place as the upload's answer said it */
  track: (id: string, place: VideoQueuePlace) => void
  refresh: () => Promise<void>
}

export const useVideoJobsStore = create<VideoJobsState>((set, get) => ({
  attachments: {},
  tours: {},
  apply: (u) => {
    if (u.kind === 'attachment') set((s) => ({ attachments: { ...s.attachments, [u.id]: { state: u.state, ahead: u.ahead, attachment: u.attachment ?? s.attachments[u.id]?.attachment } } }))
    else set((s) => ({ tours: { ...s.tours, [u.serverId]: { state: u.state, ahead: u.ahead, at: Date.now() } } }))
  },
  track: (id, place) => set((s) => ({ attachments: { ...s.attachments, [id]: { state: place.state, ahead: place.ahead } } })),
  refresh: async () => {
    // Every loaded message whose video was still being prepared (0.9.19, part twelve's second read): asked about again,
    // as a missed message:files would have said
    const { messages: byChannel, threadParents, applyFiles } = useMessageStore.getState()
    const loaded = [...Object.values(byChannel).flat(), ...Object.values(threadParents)]
    const preparing = [...new Set(loaded.filter((m) => m.attachments?.some((a) => a.state === 'preparing')).map((m) => m.id))]
    for (let i = 0; i < preparing.length; i += 100) {
      const r = await api.post<{ messages: MessageFilesEvent[] }>('/api/attachments/messages', { messageIds: preparing.slice(i, i + 100) }).catch(() => null)
      for (const m of r?.messages ?? []) applyFiles(m)
    }
    const waiting = Object.entries(get().attachments).filter(([, v]) => v.state === 'waiting' || v.state === 'preparing').map(([id]) => id)
    for (const id of waiting) {
      const r = await api.get<{ attachment: AttachmentInfo; queue?: VideoQueuePlace }>(`/api/attachments/${id}`).catch(() => null)
      if (!r) continue
      const a = r.attachment
      const view: VideoJobView = a.state === 'preparing'
        ? { state: r.queue?.state ?? 'waiting', ahead: r.queue?.ahead }
        : { state: a.state === 'failed' ? 'failed' : 'ready', attachment: a }
      set((s) => ({ attachments: { ...s.attachments, [id]: view } }))
    }
  },
}))
