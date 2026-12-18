import { create } from 'zustand'
import type { CustomStatus } from '@slandr/shared'
import type { Member, ServerProfile } from '../lib/types'

/**
 * The people cache (0.9.0): the members the app has seen, by server and by
 * id, and the lists (the members panel's pages, searches, the Members
 * page) as ids into it. Nothing here loads everyone: lib/people.ts fetches
 * what's on screen, in pages or in batches by id.
 */
export interface MemberFilter {
  // Only who can see this (private) channel
  channelId?: string
  // Only those online now (true), or only those not (false)
  online?: boolean
  // Holders of a role, 'none' or 'master'
  roleId?: string
  // By the start of a word in their name here
  q?: string
  limit?: number
  // Demo accounts (0.9.19): only them (true), or everyone but them (false, the panel and its counts)
  demo?: boolean
}

export interface MemberList {
  serverId: string
  filter: MemberFilter
  ids: string[]
  // How many match in all (null until known)
  total: number | null
  // The cursor for the next page, null at the end
  next: string | null
  loading: boolean
  loaded: boolean
  failed: boolean
  // The server's version this was loaded at; older lists reload when shown
  version: number
  // Everyone matching is here (one page held them all)
  complete: boolean
}

interface PeopleState {
  // serverId → userId → the member as the list route shapes them
  members: Record<string, Record<string, Member>>
  // serverId → userId → the server's version when last answered for (older entries are refetched when read): a member,
  // or someone asked for by id whom the answer left out (not a member, members has none)
  seen: Record<string, Record<string, number>>
  // Bumped when roles or memberships change: everything known about the server is stale
  version: Record<string, number>
  lists: Record<string, MemberList>

  // `asked`: the ids this answer was for, by id; those it left out are known not to be members
  put: (serverId: string, members: Member[], asked?: readonly string[]) => void
  setList: (key: string, list: MemberList) => void
  patchList: (key: string, patch: Partial<MemberList>) => void
  invalidate: (serverId: string) => void
  invalidateAll: () => void
  // Someone joined: in the cache, and on the lists they'd be on
  added: (serverId: string, member: Member) => void
  // Someone left (or was removed): gone from the cache and every list
  removed: (serverId: string, userId: string) => void
  // Their account's name, avatar, accent or status changed: every server they're cached in
  updateEverywhere: (profile: { id: string; name: string; image: string | null; accent?: string | null; customStatus?: CustomStatus | null }) => void
  // Their profile in one server changed (0.7.7)
  updateHere: (serverId: string, profile: ServerProfile) => void
  forget: (serverId: string) => void
  reset: () => void
}

const empty = { members: {}, seen: {}, version: {}, lists: {} }

export const usePeopleStore = create<PeopleState>((set) => ({
  ...empty,

  put: (serverId, members, asked = []) =>
    set((s) => {
      const answered = new Set(members.map((m) => m.id))
      const absent = asked.filter((id) => !answered.has(id) && !s.members[serverId]?.[id])
      if (members.length === 0 && absent.length === 0) return s
      const v = s.version[serverId] ?? 0
      const have = { ...(s.members[serverId] ?? {}) }
      const seen = { ...(s.seen[serverId] ?? {}) }
      for (const m of members) { have[m.id] = m; seen[m.id] = v }
      for (const id of absent) seen[id] = v
      return { members: { ...s.members, [serverId]: have }, seen: { ...s.seen, [serverId]: seen } }
    }),

  setList: (key, list) => set((s) => ({ lists: { ...s.lists, [key]: list } })),
  patchList: (key, patch) => set((s) => (s.lists[key] ? { lists: { ...s.lists, [key]: { ...s.lists[key], ...patch } } } : s)),

  invalidate: (serverId) => set((s) => ({ version: { ...s.version, [serverId]: (s.version[serverId] ?? 0) + 1 } })),
  invalidateAll: () =>
    set((s) => ({ version: Object.fromEntries(Object.keys(s.members).map((id) => [id, (s.version[id] ?? 0) + 1])) })),

  added: (serverId, member) =>
    set((s) => {
      const v = s.version[serverId] ?? 0
      const lists = { ...s.lists }
      for (const [key, list] of Object.entries(s.lists)) {
        if (list.serverId !== serverId || !list.loaded || list.ids.includes(member.id)) continue
        const f = list.filter
        // Only lists that would list them, and that hold everyone they could
        // (a private channel's: not known here; a page with more after it: they'd come later)
        if (f.q || f.roleId || f.channelId || !list.complete) continue
        if (f.online !== undefined && f.online !== member.online) continue
        // Demo accounts (0.9.19) in their own list; everyone else in the counted ones
        if (f.demo !== undefined && f.demo !== !!member.demo) continue
        lists[key] = { ...list, ids: [...list.ids, member.id], total: list.total === null ? null : list.total + 1 }
      }
      return {
        members: { ...s.members, [serverId]: { ...(s.members[serverId] ?? {}), [member.id]: member } },
        seen: { ...s.seen, [serverId]: { ...(s.seen[serverId] ?? {}), [member.id]: v } },
        lists,
      }
    }),

  removed: (serverId, userId) =>
    set((s) => {
      const { [userId]: _gone, ...rest } = s.members[serverId] ?? {}
      const lists = { ...s.lists }
      for (const [key, list] of Object.entries(s.lists)) {
        if (list.serverId !== serverId || !list.ids.includes(userId)) continue
        lists[key] = { ...list, ids: list.ids.filter((id) => id !== userId), total: list.total === null ? null : list.total - 1 }
      }
      return { members: { ...s.members, [serverId]: rest }, lists }
    }),

  updateEverywhere: (profile) =>
    set((s) => {
      const members = { ...s.members }
      let changed = false
      for (const [serverId, map] of Object.entries(s.members)) {
        const m = map[profile.id]
        if (!m) continue
        changed = true
        members[serverId] = {
          ...map,
          [profile.id]: {
            ...m,
            // Their name here is their nickname when they have one
            name: m.nickname ? m.name : profile.name,
            accountName: profile.name,
            image: profile.image,
            accent: profile.accent ?? m.accent,
            ...('customStatus' in profile && { customStatus: profile.customStatus }),
          },
        }
      }
      return changed ? { members } : s
    }),

  updateHere: (serverId, profile) =>
    set((s) => {
      const map = s.members[serverId]
      const m = map?.[profile.id]
      if (!m) return s
      return {
        members: {
          ...s.members,
          [serverId]: {
            ...map,
            [profile.id]: {
              ...m, name: profile.name, image: profile.image, bio: profile.bio, banner: profile.banner, bannerColor: profile.bannerColor, bannerDesign: profile.bannerDesign,
              accountName: profile.accountName, nickname: profile.name === profile.accountName ? null : profile.name,
            },
          },
        },
      }
    }),

  forget: (serverId) =>
    set((s) => {
      const drop = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== serverId))
      return {
        members: drop(s.members), seen: drop(s.seen), version: drop(s.version),
        lists: Object.fromEntries(Object.entries(s.lists).filter(([, l]) => l.serverId !== serverId)),
      }
    }),

  reset: () => set(empty),
}))
