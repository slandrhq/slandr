import { create } from 'zustand'
import type { Page, PageLock, PageSummary, PageVersion, PageVersionSummary } from '@slandr/shared'
import { api } from '../lib/api'
import { useAuthStore } from './authStore'
import { useServerStore } from './serverStore'

interface ChannelPages {
  pages: PageSummary[]
  canEdit: boolean
}

interface PagesState {
  // channelId → its pages, in order
  byChannel: Record<string, ChannelPages>
  // pageId → the page, opened
  open: Record<string, Page>
  load: (channelId: string) => Promise<void>
  openPage: (channelId: string, pageId: string) => Promise<Page>
  create: (channelId: string, title: string) => Promise<Page>
  save: (channelId: string, pageId: string, body: { title: string; content: string; baseVersion: number; note?: string }) => Promise<Page>
  remove: (channelId: string, pageId: string) => Promise<void>
  reorder: (channelId: string, pageIds: string[]) => Promise<void>
  versions: (channelId: string, pageId: string) => Promise<{ versions: PageVersionSummary[]; canEdit: boolean }>
  version: (channelId: string, pageId: string, version: number) => Promise<PageVersion>
  restore: (channelId: string, pageId: string, version: number) => Promise<Page>
  // Live (useSocket)
  onUpdated: (channelId: string, page: PageSummary) => void
  onDeleted: (channelId: string, pageId: string) => void
  onReordered: (channelId: string, pageIds: string[]) => void
  onLock: (channelId: string, pageId: string, lock: PageLock | null) => void
}

const base = (channelId: string) => `/api/channels/${channelId}/pages`
const summaryOf = ({ content: _c, createdAt: _a, replyCount: _r, ...s }: Page): PageSummary => s

/** Put a page (or its summary) in the list, keeping the order. */
function withPage(list: PageSummary[], page: PageSummary) {
  const at = list.findIndex((p) => p.id === page.id)
  const next = at < 0 ? [...list, page] : list.map((p, i) => (i === at ? page : p))
  return next.sort((a, b) => a.position - b.position)
}

/**
 * Pages channels (0.7.4): each channel's pages and the ones opened. The
 * channel's dot in the sidebar follows the pages' "Updated" marks.
 */
export const usePagesStore = create<PagesState>((set, get) => ({
  byChannel: {},
  open: {},

  load: async (channelId) => {
    const res = await api.get<ChannelPages>(base(channelId))
    set((s) => ({ byChannel: { ...s.byChannel, [channelId]: res } }))
  },

  openPage: async (channelId, pageId) => {
    const { page, canEdit } = await api.get<{ page: Page; canEdit: boolean }>(`${base(channelId)}/${pageId}`)
    set((s) => {
      const ch = s.byChannel[channelId]
      return {
        open: { ...s.open, [pageId]: page },
        byChannel: ch ? { ...s.byChannel, [channelId]: { canEdit, pages: withPage(ch.pages, summaryOf(page)) } } : s.byChannel,
      }
    })
    return page
  },

  create: async (channelId, title) => {
    const { page } = await api.post<{ page: Page }>(base(channelId), { title })
    set((s) => {
      const ch = s.byChannel[channelId]
      return {
        open: { ...s.open, [page.id]: page },
        byChannel: ch ? { ...s.byChannel, [channelId]: { ...ch, pages: withPage(ch.pages, summaryOf(page)) } } : s.byChannel,
      }
    })
    return page
  },

  save: async (channelId, pageId, body) => {
    const { page } = await api.put<{ page: Page }>(`${base(channelId)}/${pageId}`, body)
    get().onUpdated(channelId, summaryOf(page))
    set((s) => ({ open: { ...s.open, [pageId]: page } }))
    return page
  },

  remove: async (channelId, pageId) => {
    await api.delete(`${base(channelId)}/${pageId}`)
    get().onDeleted(channelId, pageId)
  },

  reorder: async (channelId, pageIds) => {
    get().onReordered(channelId, pageIds)
    try {
      await api.put(`${base(channelId)}/order`, { pageIds })
    } catch (err) {
      await get().load(channelId)
      throw err
    }
  },

  versions: (channelId, pageId) => api.get(`${base(channelId)}/${pageId}/versions`),
  version: async (channelId, pageId, version) =>
    (await api.get<{ version: PageVersion }>(`${base(channelId)}/${pageId}/versions/${version}`)).version,

  restore: async (channelId, pageId, version) => {
    const { page } = await api.post<{ page: Page }>(`${base(channelId)}/${pageId}/versions/${version}/restore`)
    get().onUpdated(channelId, summaryOf(page))
    set((s) => ({ open: { ...s.open, [pageId]: page } }))
    return page
  },

  onUpdated: (channelId, page) => {
    const me = useAuthStore.getState().user?.id
    // Someone else's save is news to you, until you read it.
    const mine = page.updatedBy?.id === me
    set((s) => {
      const ch = s.byChannel[channelId]
      // A save that moved it on (not just a lock or a rename echo of your own).
      const old = ch?.pages.find((p) => p.id === page.id)
      const updated = mine ? false : !old || old.version !== page.version || old.updated
      const open = s.open[page.id]
      return {
        byChannel: ch ? { ...s.byChannel, [channelId]: { ...ch, pages: withPage(ch.pages, { ...page, updated }) } } : s.byChannel,
        // The opened copy keeps its text until it's fetched again.
        open: open ? { ...s.open, [page.id]: { ...open, lock: page.lock, title: page.title } } : s.open,
      }
    })
    if (!mine) syncChannelDot(channelId)
  },

  onDeleted: (channelId, pageId) => {
    set((s) => {
      const ch = s.byChannel[channelId]
      const { [pageId]: _gone, ...open } = s.open
      return { open, byChannel: ch ? { ...s.byChannel, [channelId]: { ...ch, pages: ch.pages.filter((p) => p.id !== pageId) } } : s.byChannel }
    })
    syncChannelDot(channelId)
  },

  onReordered: (channelId, pageIds) => set((s) => {
    const ch = s.byChannel[channelId]
    if (!ch) return s
    const pos = new Map(pageIds.map((id, i) => [id, i]))
    const pages = ch.pages.map((p) => ({ ...p, position: pos.get(p.id) ?? p.position })).sort((a, b) => a.position - b.position)
    return { byChannel: { ...s.byChannel, [channelId]: { ...ch, pages } } }
  }),

  onLock: (channelId, pageId, lock) => set((s) => {
    const ch = s.byChannel[channelId]
    const open = s.open[pageId]
    return {
      byChannel: ch ? { ...s.byChannel, [channelId]: { ...ch, pages: ch.pages.map((p) => (p.id === pageId ? { ...p, lock } : p)) } } : s.byChannel,
      open: open ? { ...s.open, [pageId]: { ...open, lock } } : s.open,
    }
  }),
}))

/** Reading a page clears its mark here (the server noted it when it was opened). */
export function markPageRead(channelId: string, pageId: string) {
  usePagesStore.setState((s) => {
    const ch = s.byChannel[channelId]
    if (!ch?.pages.some((p) => p.id === pageId && p.updated)) return s
    return { byChannel: { ...s.byChannel, [channelId]: { ...ch, pages: ch.pages.map((p) => (p.id === pageId ? { ...p, updated: false } : p)) } } }
  })
  syncChannelDot(channelId)
}

/** The channel's dot: lit while any page there has changed since you read it. */
export function syncChannelDot(channelId: string) {
  const ch = usePagesStore.getState().byChannel[channelId]
  const servers = useServerStore.getState()
  const serverId = Object.keys(servers.channels).find((id) => servers.channels[id]?.some((c) => c.id === channelId))
  if (!serverId) return
  const active = servers.activeChannel?.channelId === channelId
  servers.setUnread(serverId, channelId, !active && !!ch?.pages.some((p) => p.updated))
}

/** A lock that ran out no longer holds anyone up. */
export const liveLock = (lock: PageLock | null | undefined) => (lock && new Date(lock.until).getTime() > Date.now() ? lock : null)
