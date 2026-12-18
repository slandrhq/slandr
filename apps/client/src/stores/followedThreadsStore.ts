import { create } from 'zustand'
import { api, inBackground } from '../lib/api'
import { refetchSoon, retryRefused } from '../lib/refetchSoon'
import type { FollowedThread } from '../lib/types'

/**
 * Whether a thread you follow in each server has replies you haven't seen:
 * the dot on the Threads button (0.7.0). Loaded when a server opens, set by
 * thread:activity, and checked again when you read a thread.
 *
 * And (0.9.13) the threads you follow across every server, for Home's card
 * (three, those with news first) and the Threads you follow page (fifty):
 * GET /api/users/me/threads, asked for again when a reply arrives in one or
 * you read one, once Home has loaded it.
 */
interface FollowedThreadsState {
  unread: Record<string, boolean>
  // Goes up for a server whenever something may have changed among its threads you follow (a reply arrived, one was
  // read, a check landed): the Threads you follow panel reads its list again on it (0.9.18, 5d)
  seen: Record<string, number>
  load: (serverId: string) => Promise<void>
  // The same after a change (a reply read, the connection back): the first at once, then once every three seconds at most
  loadSoon: (serverId: string) => void
  mark: (serverId: string) => void
  home: { threads: FollowedThread[]; total: number; unread: number } | null
  loadHome: (limit: number) => Promise<void>
  // Something changed in a thread you follow: Home's list is asked for again (a burst is one request)
  refreshHome: () => void
  reset: () => void
}

// When each server was last marked, so a check that started before a new
// reply arrived can't put its dot out.
const markedAt: Record<string, number> = {}
let anyMarkedAt = 0, homeLimit = 3
// Home's list: of two requests on their way (the card's three, the page's fifty) only the later one is drawn; and
// `signedIn` counts sign-outs, so an answer still on its way when someone signs out never lands for the next person.
let homeAsked = 0, signedIn = 0

export const useFollowedThreadsStore = create<FollowedThreadsState>((set, get) => ({
  unread: {},
  seen: {},
  home: null,
  load: async (serverId) => {
    const started = Date.now(), who = signedIn
    const res = await api.get<{ threads: { unread: boolean }[] }>(`/api/servers/${serverId}/threads`).catch((err: unknown) => {
      // (refused for asking too often: loadSoon's to ask again; anything else leaves the dot as it is)
      if ((err as { status?: number })?.status === 429) throw err
      return null
    })
    if (!res || who !== signedIn) return
    const unread = res.threads.some((t) => t.unread) || (markedAt[serverId] ?? 0) >= started
    set((s) => ({ unread: { ...s.unread, [serverId]: unread }, seen: { ...s.seen, [serverId]: (s.seen[serverId] ?? 0) + 1 } }))
  },
  loadSoon: (serverId) => refetchSoon(`followed:${serverId}`, () => inBackground(retryRefused(() => get().load(serverId)))),
  mark: (serverId) => {
    markedAt[serverId] = anyMarkedAt = Date.now()
    set((s) => ({ unread: { ...s.unread, [serverId]: true }, seen: { ...s.seen, [serverId]: (s.seen[serverId] ?? 0) + 1 } }))
    get().refreshHome()
  },
  loadHome: async (limit) => {
    homeLimit = limit
    const started = Date.now(), mine = ++homeAsked, who = signedIn
    const res = await api.get<{ threads: FollowedThread[]; total: number; unread: number }>(`/api/users/me/threads?limit=${limit}`)
    if (who !== signedIn || mine !== homeAsked) return
    set({ home: res })
    // A reply that arrived while this was on its way: asked for once more.
    if (anyMarkedAt >= started) get().refreshHome()
  },
  // (0.10.0: the first at once, then once every three seconds at most, the last change never missed; it was 300 ms after
  // each, about once a second in every tab while a followed thread was busy, past Home's limit with two tabs)
  refreshHome: () => {
    if (!get().home) return
    const who = signedIn
    refetchSoon('home:threads', () => { if (get().home && who === signedIn) inBackground(retryRefused(() => get().loadHome(homeLimit))) })
  },
  reset: () => {
    signedIn++
    set({ unread: {}, seen: {}, home: null })
  },
}))
