import { useEffect, useMemo, useState } from 'react'
import { FULL_MEMBER_LIST_UP_TO, MEMBER_BATCH_MAX, MEMBER_PAGE_MAX, MEMBER_SEARCH_MAX } from '@slandr/shared'
import { api } from './api'
import type { Member } from './types'
import { usePeopleStore, type MemberFilter, type MemberList } from '../stores/peopleStore'
import { loadCaughtUp } from './refetchSoon'
import { usePresenceStore } from '../stores/presenceStore'
import { useServerStore } from '../stores/serverStore'

/**
 * People in a server (0.9.0), from the cache in peopleStore: one by id, a
 * set by id (fetched in batches), lists in pages, and name searches. A
 * server of FULL_MEMBER_LIST_UP_TO members or fewer is loaded whole on
 * first use and searched here; a larger one is paged and searched on the
 * server, so the app never holds everyone.
 */

const NO_IDS: string[] = []
const NO_MEMBERS: Member[] = []
const NO_MAP: Record<string, Member> = {}

// ---------------------------------------------------------------- lists

export const listKey = (serverId: string, f: MemberFilter) =>
  `${serverId}|${f.channelId ?? ''}|${f.online === undefined ? '' : f.online ? '1' : '0'}|${f.roleId ?? ''}|${f.q ?? ''}|${f.limit ?? ''}|${f.demo === undefined ? '' : f.demo ? '1' : '0'}`

function paramsOf(f: MemberFilter, after?: string | null) {
  const p = new URLSearchParams()
  if (f.channelId) p.set('channelId', f.channelId)
  if (f.online !== undefined) p.set('online', f.online ? '1' : '0')
  if (f.roleId) p.set('roleId', f.roleId)
  if (f.q !== undefined) p.set('q', f.q)
  if (f.limit) p.set('limit', String(f.limit))
  if (f.demo !== undefined) p.set('demo', f.demo ? '1' : '0')
  if (after) p.set('after', after)
  const s = p.toString()
  return s ? `?${s}` : ''
}

interface ListAnswer { members: Member[]; total: number; next: string | null }

/**
 * Load a list's first page (or the one after what it has). A first page loaded again if the server's people changed
 * while it was loading (0.10.0, lib/refetchSoon's loadCaughtUp): the change that asked for it is never lost.
 */
async function loadList(serverId: string, filter: MemberFilter, more = false) {
  const key = listKey(serverId, filter)
  if (usePeopleStore.getState().lists[key]?.loading) return
  const versionNow = () => usePeopleStore.getState().version[serverId] ?? 0
  if (more) return loadListAt(serverId, filter, true, versionNow())
  await loadCaughtUp(versionNow, (version) => loadListAt(serverId, filter, false, version))
}

async function loadListAt(serverId: string, filter: MemberFilter, more: boolean, version: number) {
  const key = listKey(serverId, filter)
  const store = usePeopleStore.getState()
  const had = store.lists[key]
  if (more && (!had?.next || had.version !== version)) return
  const requestedAt = Date.now()
  const base: MemberList = had && more ? had : { serverId, filter, ids: [], total: null, next: null, loading: false, loaded: false, failed: false, version, complete: false }
  store.setList(key, { ...base, loading: true, version })
  try {
    const { members, total, next } = await api.get<ListAnswer>(`/api/servers/${serverId}/members${paramsOf(filter, more ? had!.next : null)}`)
    usePresenceStore.getState().seed(members, requestedAt)
    const s = usePeopleStore.getState()
    s.put(serverId, members)
    const ids = members.map((m) => m.id)
    s.setList(key, {
      serverId, filter, version, total, next, loading: false, loaded: true, failed: false,
      ids: more ? [...had!.ids, ...ids.filter((id) => !had!.ids.includes(id))] : ids,
      complete: next === null && !more ? true : more ? had!.complete || next === null : false,
    })
  } catch {
    usePeopleStore.getState().patchList(key, { loading: false, loaded: true, failed: true })
  }
}

export interface ListView {
  members: Member[]
  total: number | null
  hasMore: boolean
  loading: boolean
  loaded: boolean
  failed: boolean
  complete: boolean
  loadMore: () => void
}

/**
 * A list of members, loaded when first shown (and again when the server's
 * roles or membership change), with the page after it on loadMore.
 */
export function useMemberList(serverId: string, filter: MemberFilter, enabled = true): ListView {
  const key = listKey(serverId, filter)
  const list = usePeopleStore((s) => s.lists[key])
  const map = usePeopleStore((s) => s.members[serverId]) ?? NO_MAP
  const version = usePeopleStore((s) => s.version[serverId] ?? 0)
  const stale = !list || list.version !== version
  const loading = !!list?.loading
  useEffect(() => {
    if (enabled && serverId && stale && !loading) void loadList(serverId, filter)
    // (loading among them, 0.10.0: a load that ends still stale, overtaken past loadCaughtUp's tries, loads once more)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, stale, version, loading])
  const ids = list?.ids ?? NO_IDS
  const members = useMemo(() => ids.map((id) => map[id]).filter((m): m is Member => !!m), [ids, map])
  return {
    members, total: list?.total ?? null, hasMore: !!list?.next, loading: !!list?.loading, loaded: !!list?.loaded, failed: !!list?.failed, complete: !!list?.complete,
    loadMore: () => void loadList(serverId, filter, true),
  }
}

// ---------------------------------------------------------------- by id

// Ids wanted that the cache doesn't have (or has stale), fetched together
// in batches of MEMBER_BATCH_MAX a moment later.
const queued = new Map<string, Set<string>>()
// What was asked for at which version, so someone no longer a member isn't asked for again and again
const asked = new Map<string, Map<string, number>>()
let flushing: ReturnType<typeof setTimeout> | null = null

function want(serverId: string, ids: readonly string[]) {
  if (!serverId || ids.length === 0) return
  const s = usePeopleStore.getState()
  const version = s.version[serverId] ?? 0
  const seen = s.seen[serverId] ?? {}
  const done = asked.get(serverId)
  let queue = queued.get(serverId)
  for (const id of ids) {
    if (!id || seen[id] === version || done?.get(id) === version) continue
    if (!queue) queued.set(serverId, (queue = new Set()))
    queue.add(id)
  }
  if (queue?.size && !flushing) flushing = setTimeout(flush, 0)
}

function flush() {
  flushing = null
  for (const [serverId, queue] of queued) {
    const ids = [...queue].slice(0, MEMBER_BATCH_MAX)
    for (const id of ids) queue.delete(id)
    if (queue.size === 0) queued.delete(serverId)
    const version = usePeopleStore.getState().version[serverId] ?? 0
    let done = asked.get(serverId)
    if (!done) asked.set(serverId, (done = new Map()))
    for (const id of ids) done.set(id, version)
    const requestedAt = Date.now()
    api.get<ListAnswer>(`/api/servers/${serverId}/members?ids=${ids.join(',')}`)
      .then(({ members }) => {
        usePresenceStore.getState().seed(members, requestedAt)
        usePeopleStore.getState().put(serverId, members, ids)
      })
      .catch(() => { for (const id of ids) done!.delete(id) })
  }
  if (queued.size) flushing = setTimeout(flush, 0)
}

/** One member, from the cache; fetched if unknown (undefined meanwhile, or when not a member). */
export function useMember(serverId: string, userId: string | null | undefined): Member | undefined {
  const member = usePeopleStore((s) => (userId ? s.members[serverId]?.[userId] : undefined))
  const version = usePeopleStore((s) => s.version[serverId] ?? 0)
  useEffect(() => { if (userId) want(serverId, [userId]) }, [serverId, userId, version])
  return member
}

/** Several members by id (a message list's authors, a call's people), fetched in batches as needed. */
export function useMembers(serverId: string, ids: readonly string[]): Map<string, Member> {
  const map = usePeopleStore((s) => s.members[serverId]) ?? NO_MAP
  const version = usePeopleStore((s) => s.version[serverId] ?? 0)
  const key = ids.join(',')
  useEffect(() => { want(serverId, key ? key.split(',') : []) }, [serverId, key, version])
  return useMemo(() => {
    const out = new Map<string, Member>()
    for (const id of key ? key.split(',') : []) { const m = map[id]; if (m) out.set(id, m) }
    return out
  }, [map, key])
}

// ---------------------------------------------------------------- size, search, counts

/** Whether a server is small enough to load whole (null until its summary is known). */
export function useIsSmallServer(serverId: string): boolean | null {
  return useServerStore((s) => {
    const server = s.servers.find((x) => x.id === serverId)
    return server?.memberCount === undefined ? (s.serversLoaded ? true : null) : server.memberCount <= FULL_MEMBER_LIST_UP_TO
  })
}

/** A channel's id when it's private (its viewers are a subset), else undefined. */
export function usePrivateChannelId(serverId: string, channelId: string | undefined): string | undefined {
  return useServerStore((s) => (channelId && s.channels[serverId]?.find((c) => c.id === channelId)?.isPrivate ? channelId : undefined))
}

export function useDebounced<T>(value: T, ms: number): T {
  const [slow, setSlow] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setSlow(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return slow
}

/** Someone's words that a search can start: "Jade Ostrander" matches "ja" and "os". */
export const matchesStart = (name: string, q: string) => name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q))

export interface SearchView { results: Member[]; loading: boolean }

/**
 * People in a server by the start of a word in their name, at most `limit`
 * (MEMBER_SEARCH_MAX): from the cache when the server (or the private
 * channel's viewers) is loaded whole, else from the server after a pause
 * in typing. An empty query lists the first by the panel's order.
 */
export function useMemberSearch(serverId: string, query: string, opts: { channelId?: string; exclude?: Iterable<string>; limit?: number; enabled?: boolean } = {}): SearchView {
  const { channelId, limit = MEMBER_SEARCH_MAX, enabled = true } = opts
  const q = query.trim().toLowerCase()
  const small = useIsSmallServer(serverId)
  const whole = useMemberList(serverId, channelId ? { channelId } : {}, enabled && small === true)
  const slowQ = useDebounced(q, 150)
  const remote = useMemberList(serverId, { ...(channelId && { channelId }), q: slowQ, limit }, enabled && small === false)
  const excludeKey = opts.exclude ? [...opts.exclude].join(',') : ''
  return useMemo(() => {
    const exclude = new Set(excludeKey ? excludeKey.split(',') : [])
    if (small !== false) {
      const results = whole.members.filter((m) => !exclude.has(m.id) && (!q || matchesStart(m.name, q))).sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit)
      return { results, loading: whole.loading && !whole.loaded }
    }
    return { results: remote.members.filter((m) => !exclude.has(m.id)), loading: remote.loading || slowQ !== q }
  }, [small, whole.members, whole.loading, whole.loaded, remote.members, remote.loading, q, slowQ, limit, excludeKey])
}

/** Whether someone looks online now: the latest presence, else what their list said. */
export function useOnlineNow() {
  const people = usePresenceStore((s) => s.people)
  return (m: Member) => (people[m.id]?.status ?? (m.online ? 'online' : 'offline')) !== 'offline'
}

/** How many can see a channel (everyone, for a public one), and how many of them are online: demo accounts (0.9.19) left out, as in every count. */
export function useMemberCounts(serverId: string, channelId: string | undefined): { total: number | null; online: number | null } {
  const privateId = usePrivateChannelId(serverId, channelId)
  const small = useIsSmallServer(serverId)
  const whole = useMemberList(serverId, privateId ? { channelId: privateId } : {}, small === true)
  const total = useMemberList(serverId, { ...(privateId && { channelId: privateId }), limit: 1, demo: false }, small === false)
  const online = useMemberList(serverId, { ...(privateId && { channelId: privateId }), online: true, limit: 1, demo: false }, small === false)
  const onlineNow = useOnlineNow()
  if (small !== false) {
    const counted = whole.members.filter((m) => !m.demo)
    return { total: whole.loaded ? counted.length : null, online: whole.loaded ? counted.filter(onlineNow).length : null }
  }
  return { total: total.total, online: online.total }
}

// ---------------------------------------------------------------- the panel

export interface PanelView {
  // Everyone (a small server, or a private channel's viewers), grouped by the caller
  all: Member[] | null
  // A large server: those online, then those offline in pages
  online: Member[]
  offline: Member[]
  // Demo accounts (0.9.19): their own group, first; left out of the rest and of total
  demo: Member[]
  total: number | null
  hasMore: boolean
  loading: boolean
  loadMore: () => void
}

/**
 * The members panel's people: a small server whole (grouped with offline
 * people in their roles); a large one as the people online, then an
 * Offline group of 100 at a time.
 */
export function useMemberPanel(serverId: string, channelId: string): PanelView {
  const privateId = usePrivateChannelId(serverId, channelId)
  const small = useIsSmallServer(serverId)
  const scope = privateId ? { channelId: privateId, demo: false } : { demo: false }
  const whole = useMemberList(serverId, { ...scope, limit: MEMBER_PAGE_MAX }, small === true)
  const online = useMemberList(serverId, { ...scope, online: true }, small === false)
  const offline = useMemberList(serverId, { ...scope, online: false, limit: 100 }, small === false)
  // The demo accounts (0.9.19), a server's whole cast in one page, whatever its size
  const demo = useMemberList(serverId, { ...scope, demo: true, limit: MEMBER_PAGE_MAX }, small !== null)
  const demoMembers = demo.loaded ? demo.members : NO_MEMBERS
  if (small !== false) return { all: whole.loaded ? whole.members : null, online: NO_MEMBERS, offline: NO_MEMBERS, demo: demoMembers, total: whole.loaded ? whole.members.length : null, hasMore: false, loading: whole.loading, loadMore: () => {} }
  return {
    all: null, online: online.members, offline: offline.members, demo: demoMembers,
    total: online.total === null || offline.total === null ? null : online.total + offline.total,
    hasMore: offline.hasMore, loading: online.loading || offline.loading, loadMore: offline.loadMore,
  }
}
