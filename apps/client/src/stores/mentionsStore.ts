import { create } from 'zustand'
import { api, inBackground } from '../lib/api'
import { refetchSoon, retryRefused } from '../lib/refetchSoon'
import type { UnreadMention } from '../lib/types'

interface MentionsState {
  // Newest first; null until asked for. `total` counts them all, whatever the limit.
  list: UnreadMention[] | null
  total: number
  load: (limit: number) => Promise<void>
  // One that just arrived (lib/notify.ts): a row at the top without a request
  add: (mention: UnreadMention) => void
  // A channel read (lib/readState.ts): its rows go
  clear: (channelId: string) => void
  // The read has reached the server: what was behind the rows that went is asked for
  refill: () => void
  // The live connection is back (hooks/useSocket.ts): a mention may have come while nothing was listening
  refresh: () => void
  reset: () => void
}

// Loads are numbered as serverStore's are (0.9.13): an answer asked for before a mention arrived or a
// channel was read here may not know it, so it is dropped and asked for again; and of two on their way (the
// card's three, the page's fifty) only the later one is drawn. `owed`: rows went with a read and the page
// behind them has not been asked for yet. `signedIn` counts sign-outs: an answer still on its way when
// someone signs out is the last person's, and must not land in the next one's list.
let asked = 0, dated = 0, lastLimit = 3, owed = false, signedIn = 0

/**
 * The unread messages that mention you across your servers (0.9.13), for
 * Home's Mentions card (three) and the Mentions page (fifty): GET
 * /api/users/me/mentions, kept right as mentions arrive and channels are
 * read. Until the list is in, the count Home says is serverStore's sum, as
 * the rail's is; then it is this list's total. This store never writes
 * serverStore.
 */
export const useMentionsStore = create<MentionsState>((set, get) => ({
  list: null,
  total: 0,
  load: async (limit) => {
    const mine = ++asked, who = signedIn
    lastLimit = limit
    const { mentions, total } = await api.get<{ mentions: UnreadMention[]; total: number }>(`/api/users/me/mentions?limit=${limit}`)
    if (who !== signedIn || mine !== asked) return
    // A read is still on its way to the server: this answer may hold its rows; refill() asks once it has landed
    if (owed) return
    if (mine <= dated) { inBackground(get().load(lastLimit)); return }
    set({ list: mentions, total })
  },
  add: (m) => {
    dated = asked
    const { list, total } = get()
    if (!list) return
    if (list.some((x) => x.messageId === m.messageId)) return
    set({ list: [m, ...list].slice(0, Math.max(lastLimit, 1)), total: total + 1 })
  },
  clear: (channelId) => {
    dated = asked
    const { list, total } = get()
    if (!list) return
    const kept = list.filter((m) => m.channelId !== channelId)
    if (kept.length === list.length) return
    // The rows were a page of the whole: what was behind them is asked for again, once the server knows of
    // the read (refill). Asked for now, the answer can be made before the read lands and bring the rows back.
    owed = true
    set({ list: kept, total: Math.max(kept.length, total - (list.length - kept.length)) })
  },
  refill: () => {
    if (!owed) return
    owed = false
    if (get().list) inBackground(get().load(lastLimit))
  },
  // (0.10.0: the first at once, then once every three seconds at most; refused for asking too often, once more after the wait)
  refresh: () => { if (get().list) refetchSoon('home:mentions', () => { if (get().list) inBackground(retryRefused(() => get().load(lastLimit))) }) },
  reset: () => { signedIn++; owed = false; set({ list: null, total: 0 }) },
}))
