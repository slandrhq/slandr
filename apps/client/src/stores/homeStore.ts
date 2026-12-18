import { create } from 'zustand'
import type { HealthRow, HomeCards, HomeEvent, HomeHeld, HomeVoice } from '@slandr/shared'
import { api, inBackground } from '../lib/api'
import { refetchSoon, retryRefused } from '../lib/refetchSoon'
import { useAuthStore } from './authStore'
import { useVoiceStore } from './voiceStore'

// What Home's four new cards read (0.9.14), across all your servers at once, each from one request of
// routes/home or routes/instance: the calls going on (who is in them stays voiceStore's), the events coming up,
// what waits for you as a moderator, and what needs an instance admin; and your order of the cards. Each is
// null until asked for, and asked again on socket:ready and when the server says it changed (hooks/useSocket.ts).

/** An answer that arrives after a sign-out (or a sign-in as someone else) is the last person's: dropped. */
const asker = () => { const me = useAuthStore.getState().user?.id; return () => !!me && useAuthStore.getState().user?.id === me }

// ---------------------------------------------------------------- your order of the cards

interface HomeCardsState {
  // null: Slandr's order with nothing hidden; `loaded` once the account's answer is in
  prefs: HomeCards | null
  loaded: boolean
  load: () => Promise<void>
  /** Saved to the account; on screen at once, and put back if the save fails (false then) */
  save: (prefs: HomeCards) => Promise<boolean>
  /** Another of your devices changed them (home:cards) */
  heard: (prefs: HomeCards | null) => void
  reset: () => void
}

export const useHomeCardsStore = create<HomeCardsState>((set, get) => ({
  prefs: null,
  loaded: false,
  load: async () => {
    const still = asker()
    const res = await api.get<{ homeCards: HomeCards | null }>('/api/users/me/home-cards')
    if (still()) set({ prefs: res.homeCards, loaded: true })
  },
  save: async (prefs) => {
    const before = get().prefs
    const next = prefs.order.length || prefs.hidden.length ? prefs : null
    set({ prefs: next })
    try {
      const res = await api.put<{ homeCards: HomeCards | null }>('/api/users/me/home-cards', prefs)
      set({ prefs: res.homeCards })
      return true
    } catch {
      set({ prefs: before })
      return false
    }
  },
  heard: (prefs) => set({ prefs, loaded: true }),
  reset: () => set({ prefs: null, loaded: false }),
}))

// ---------------------------------------------------------------- Live now

export interface CallPlace { serverId: string; name: string; type: 'voice' | 'stage' }

/** ?serverId= for one server's part of a list (0.9.14): a change in one server is read again for that server only. */
const only = (serverId?: string) => (serverId ? `?serverId=${serverId}` : '')

interface LiveNowState {
  // The call channels Home knows by name, from GET /api/users/me/voice; null until asked
  places: Record<string, CallPlace> | null
  /** All of them, or one server's (the rest kept) */
  load: (serverId?: string) => Promise<void>
  /**
   * Someone joined a call or a stage went live in a channel Home doesn't know: asked again (that server's, when
   * it's known), once for a burst. A channel the answer still leaves out isn't yours to see (age-restricted, or a
   * server an Admin looks into): it's remembered and not asked about again until who sees what changes.
   */
  heard: (channelId: string, serverId?: string | null) => void
  /** Who sees which channels changed: channels left out before may be yours now */
  forgetUnseen: () => void
  reset: () => void
}

let again: ReturnType<typeof setTimeout> | null = null
// Heard and waiting for the next ask (channel → its server, when known); asked and still left out
const heardOf = new Map<string, string | null>()
const unseen = new Set<string>()
export const useLiveNowStore = create<LiveNowState>((set, get) => ({
  places: null,
  load: async (serverId) => {
    const still = asker()
    const res = await api.get<HomeVoice>(`/api/users/me/voice${only(serverId)}`)
    if (!still()) return
    const before = get().places ?? {}
    const places: Record<string, CallPlace> = {}
    if (serverId) for (const [id, p] of Object.entries(before)) if (p.serverId !== serverId) places[id] = p
    for (const s of res.servers) for (const [id, c] of Object.entries(s.names)) places[id] = { serverId: s.serverId, ...c }
    // Who is in them is voiceStore's, which the channel list and the call read too: every server's at once
    useVoiceStore.getState().seed(res.servers, Object.keys(before).filter((id) => !serverId || before[id].serverId === serverId))
    set({ places })
  },
  heard: (channelId, serverId) => {
    const { places } = get()
    if (!places || places[channelId] || unseen.has(channelId)) return
    heardOf.set(channelId, serverId ?? null)
    if (again) return
    again = setTimeout(() => {
      again = null
      const asked = new Map(heardOf)
      heardOf.clear()
      const servers = new Set(asked.values())
      const done = servers.has(null) ? get().load() : Promise.all([...servers].map((id) => get().load(id!)))
      inBackground(done.then(() => { for (const id of asked.keys()) if (!get().places?.[id]) unseen.add(id) }))
    }, 300)
  },
  forgetUnseen: () => unseen.clear(),
  reset: () => { unseen.clear(); heardOf.clear(); set({ places: null }) },
}))

// ---------------------------------------------------------------- Coming up

interface ComingUpState {
  events: HomeEvent[] | null
  /** All of them, or one server's (the rest kept) */
  load: (serverId?: string) => Promise<void>
  /** Interested, or not: on the card at once, then saved (and put back if that fails) */
  interest: (event: HomeEvent, on: boolean) => Promise<void>
  /** Someone's Interested changed an event's count (events:changed with the count): set in place */
  interestHeard: (eventId: string, interested: number) => void
  reset: () => void
}

// Live first, then the soonest; as many as the route gives
const EVENTS_MOST = 50
const inOrder = (events: HomeEvent[]) =>
  [...events].sort((a, b) => Number(b.live) - Number(a.live) || a.startsAt.localeCompare(b.startsAt)).slice(0, EVENTS_MOST)

export const useComingUpStore = create<ComingUpState>((set) => ({
  events: null,
  load: async (serverId) => {
    const still = asker()
    const res = await api.get<{ events: HomeEvent[] }>(`/api/users/me/events${only(serverId)}`)
    if (!still()) return
    set((s) => ({ events: serverId ? inOrder([...(s.events ?? []).filter((e) => e.serverId !== serverId), ...res.events]) : res.events }))
  },
  interest: async (event, on) => {
    const put = (e: Partial<HomeEvent>) => set((s) => ({ events: s.events?.map((x) => (x.id === event.id ? { ...x, ...e } : x)) ?? null }))
    put({ mine: on, interested: Math.max(0, event.interested + (on === event.mine ? 0 : on ? 1 : -1)) })
    try {
      // The answer is the event as it is now: nothing else is read again
      const res = await api.put<{ event: HomeEvent }>(`/api/servers/${event.serverId}/events/${event.id}/interest`, { interested: on })
      put({ mine: res.event.mine, interested: res.event.interested })
    } catch {
      put({ mine: event.mine, interested: event.interested })
    }
  },
  interestHeard: (eventId, interested) => set((s) => ({ events: s.events?.map((e) => (e.id === eventId ? { ...e, interested } : e)) ?? null })),
  reset: () => set({ events: null }),
}))

// ---------------------------------------------------------------- Waiting for moderators

interface ModQueueState {
  servers: HomeHeld[] | null
  // Whether any server's Reports page is yours (the card is for you)
  moderates: boolean
  /** All of them, or one server's (the rest kept) */
  load: (serverId?: string) => Promise<void>
  reset: () => void
}

export const useModQueueStore = create<ModQueueState>((set, get) => ({
  servers: null,
  moderates: false,
  load: async (serverId) => {
    const still = asker()
    const res = await api.get<{ servers: HomeHeld[]; moderates: boolean }>(`/api/users/me/held${only(serverId)}`)
    if (!still()) return
    // Not a moderator there any more: whether you still are anywhere is the whole list's to say
    if (serverId && !res.moderates && get().moderates) return get().load()
    set((s) => {
      if (!serverId) return { servers: res.servers, moderates: res.moderates }
      // In its place in the list; a server new to it at the end
      const list = s.servers ?? [], row = res.servers[0]
      const servers = list.some((x) => x.serverId === serverId)
        ? list.flatMap((x) => (x.serverId !== serverId ? [x] : row ? [row] : []))
        : [...list, ...res.servers]
      return { servers, moderates: s.moderates || res.moderates }
    })
  },
  reset: () => set({ servers: null, moderates: false }),
}))

// ---------------------------------------------------------------- Instance health

interface HealthState {
  rows: HealthRow[] | null
  load: () => Promise<void>
  reset: () => void
}

export const useHealthStore = create<HealthState>((set) => ({
  rows: null,
  load: async () => {
    const still = asker()
    const res = await api.get<{ rows: HealthRow[] }>('/api/instance/health')
    if (still()) set({ rows: res.rows })
  },
  reset: () => set({ rows: null }),
}))

/**
 * One of Home's lists asked again after a change heard live (0.10.0): its calls, its events or what waits for moderators,
 * one server's or all of them, the first at once, then once every three seconds at most for each, and once more after
 * the wait when refused for asking too often. Only once Home has asked for it.
 */
export function homeSoon(list: 'voice' | 'events' | 'held', serverId?: string | null) {
  const store = list === 'voice' ? useLiveNowStore : list === 'events' ? useComingUpStore : useModQueueStore
  const asked = list === 'voice' ? () => !!useLiveNowStore.getState().places : list === 'events' ? () => !!useComingUpStore.getState().events : () => !!useModQueueStore.getState().servers
  if (!asked()) return
  refetchSoon(`home:${list}:${serverId ?? '*'}`, () => { if (asked()) inBackground(retryRefused(() => store.getState().load(serverId ?? undefined))) })
}

/** Home's stores, asked again (the live connection is back): only those Home has asked for. */
export function refreshHome() {
  useLiveNowStore.getState().forgetUnseen()
  if (useLiveNowStore.getState().places) inBackground(useLiveNowStore.getState().load())
  if (useComingUpStore.getState().events) inBackground(useComingUpStore.getState().load())
  if (useModQueueStore.getState().servers) inBackground(useModQueueStore.getState().load())
  if (useHealthStore.getState().rows) inBackground(useHealthStore.getState().load())
  if (useHomeCardsStore.getState().loaded) inBackground(useHomeCardsStore.getState().load())
}

/** Signed out: nothing of the last person's stays. */
export function resetHome() {
  useHomeCardsStore.getState().reset()
  useLiveNowStore.getState().reset()
  useComingUpStore.getState().reset()
  useModQueueStore.getState().reset()
  useHealthStore.getState().reset()
}
