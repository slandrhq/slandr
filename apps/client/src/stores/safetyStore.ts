import { create } from 'zustand'
import type { PostingLimit, RaidAlert, UserNotice } from '@slandr/shared'
import { api } from '../lib/api'

// Notices this tab has seen go (dismissed, cleared, or replaced by a newer one about the same thing): a load that set
// off before they went answers with them still waiting, and isn't let bring them back (0.9.18: the stack is loaded
// again whenever the live connection is back, which can be just as a replacing notice arrives)
const gone = new Set<string>()
// The order notices arrived in live, so a load can tell one that came while it was on its way (and isn't in its answer)
let heard = 0
const heardAt = new Map<string, number>()

// Why the composer can't post (3.48): a message the server refused (word
// filter, slow mode, spam), and your standing in a server (a timeout, the
// new-member wait), kept per place.

export const SAFETY_CODES = new Set(['TIMED_OUT', 'NEW_MEMBER', 'NEW_MEMBER_EMAIL', 'SLOW_MODE', 'WORD_FILTER', 'LINK_RULE', 'SPAM_LIMIT', 'RULES_NOT_ACCEPTED', 'LOCKDOWN', 'HELD_MEMBER', 'PAUSED'])

export interface Refusal {
  code: PostingLimit['code']
  message: string
  // When it ends, if it does (a countdown)
  until: string | null
  // What was typed, to put back in the composer
  draft: string | null
}

interface Standing {
  timedOutUntil: string | null
  newMemberUntil: string | null
  // The server's rules wait to be accepted (0.7.3), and whether you'd accepted an earlier version
  mustAcceptRules?: boolean
  acceptedRulesBefore?: boolean
  // The server asks new members to confirm their email first and yours isn't (0.9.18: a voice channel says so before you join)
  newMemberEmail?: boolean
  // Locked down after a raid alert, and you joined during it (0.9.18, part seven)
  lockdownHeld?: boolean
  // A moderator looks at your account before you post or talk here (0.9.18, part four), with no end time
  heldForModerators?: boolean
}

// `until`: when a lockdown that started by itself lifts by itself (0.9.12). `raid`: a burst of joins the moderators haven't put away.
export interface Lockdown { at: string | null; by: string | null; until?: string | null; raid?: RaidAlert | null }

interface SafetyState {
  // Lockdown per server, for moderators' banner (4.10)
  lockdowns: Record<string, Lockdown>
  loadLockdown: (serverId: string) => Promise<void>
  setLockdown: (serverId: string, lockdown: Lockdown) => void
  // Open reports: per server for its moderators, 'instance' for Instance admin
  openReports: Record<string, number>
  loadOpenReports: (where: string) => Promise<void>
  // Things to tell you once (3.50)
  notices: UserNotice[]
  // How many more wait behind the ones loaded (the server gives the oldest 20)
  noticesMore: number
  loadNotices: () => Promise<void>
  addNotice: (n: UserNotice) => void
  dismissNotice: (id: string) => void
  // Clear all (0.9.14): every notice but a held message's, which keeps the only copy of its words until its own ×
  clearNotices: () => void
  // By channel id, or thread:<parentId>
  refusals: Record<string, Refusal>
  standing: Record<string, Standing>
  refuse: (key: string, refusal: Refusal) => void
  clear: (key: string) => void
  takeDraft: (key: string) => string | null
  loadStanding: (serverId: string) => Promise<void>
  setTimedOut: (serverId: string, until: string | null) => void
}

export const useSafetyStore = create<SafetyState>((set, get) => ({
  lockdowns: {},
  loadLockdown: async (serverId) => {
    const res = await api.get<{ lockedDownAt: string | null; lockedDownBy: string | null; lockedDownUntil: string | null; raidAlert: RaidAlert | null }>(`/api/servers/${serverId}/safety`).catch(() => null)
    if (res) get().setLockdown(serverId, { at: res.lockedDownAt, by: res.lockedDownBy, until: res.lockedDownUntil, raid: res.raidAlert })
  },
  setLockdown: (serverId, lockdown) => set((s) => ({ lockdowns: { ...s.lockdowns, [serverId]: lockdown } })),
  openReports: {},
  loadOpenReports: async (where) => {
    const url = where === 'instance' ? '/api/instance/reports' : `/api/servers/${where}/reports`
    const res = await api.get<{ open: number; held?: number }>(url).catch(() => null)
    // A server's count is its open reports and the messages held for you to answer (0.9.12).
    if (res) set((s) => ({ openReports: { ...s.openReports, [where]: res.open + (res.held ?? 0) } }))
  },
  notices: [],
  noticesMore: 0,
  loadNotices: async () => {
    const since = heard
    const res = await api.get<{ notices: UserNotice[]; more?: number }>('/api/users/me/notices').catch(() => null)
    if (!res) return
    set({ noticesMore: res.more ?? 0 })
    const waiting = res.notices.filter((n) => !gone.has(n.id))
    const answered = new Set(waiting.map((n) => n.id))
    // The whole list (nothing more behind it): what it leaves out was seen meanwhile, on another device or replaced by
    // a newer notice this tab didn't hear (0.9.18: the live connection was down), unless it arrived live after asking
    if (!res.more) {
      set((s) => {
        // Kept where they were: those still waiting, and those heard live while it was on its way; new ones after, in
        // order. One that went (seen elsewhere, or replaced by a newer one this tab didn't hear) gives its place to a
        // new one of the same kind, as a replacing notice heard live takes the one it replaces (addNotice): the answer
        // doesn't say which replaced which, and the kind is what a replacement shares
        const isNew = waiting.filter((n) => !s.notices.some((x) => x.id === n.id))
        const placed = new Set<string>()
        const notices = s.notices.flatMap((n) => {
          if (answered.has(n.id)) return [waiting.find((w) => w.id === n.id)!]
          if ((heardAt.get(n.id) ?? 0) > since) return [n]
          const instead = isNew.find((w) => w.kind === n.kind && !placed.has(w.id))
          if (!instead) return []
          placed.add(instead.id)
          return [instead]
        })
        return { notices: [...notices, ...isNew.filter((n) => !placed.has(n.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))] }
      })
      return
    }
    if (waiting.length) set((s) => ({ notices: [...s.notices.filter((n) => !answered.has(n.id)), ...waiting] }))
  },
  // A notice about the same thing as ones still showing (0.9.14: a setting locked, then unlocked) takes the place of
  // the first of them, so it changes where it is instead of stacking
  addNotice: (n) => set((s) => {
    if (s.notices.some((x) => x.id === n.id)) return s
    heardAt.set(n.id, ++heard)
    const replaced = new Set(n.replaces ?? [])
    for (const id of replaced) gone.add(id)
    const at = s.notices.findIndex((x) => replaced.has(x.id))
    // Those it replaces that waited behind the loaded ones aren't waiting any more either
    const behind = Math.max(0, s.noticesMore - [...replaced].filter((id) => !s.notices.some((x) => x.id === id)).length)
    if (at < 0) return { notices: [...s.notices, n], noticesMore: behind }
    const notices = s.notices.filter((x) => !replaced.has(x.id))
    notices.splice(Math.min(at, notices.length), 0, n)
    return { notices, noticesMore: behind }
  }),
  dismissNotice: (id) => {
    gone.add(id)
    set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }))
    void api.post('/api/users/me/notices/seen', { ids: [id] }).catch(() => undefined)
  },
  clearNotices: () => {
    for (const n of get().notices) if (n.kind !== 'held') gone.add(n.id)
    set((s) => ({ notices: s.notices.filter((n) => n.kind === 'held'), noticesMore: 0 }))
    void api.post('/api/users/me/notices/seen', { all: true }).catch(() => undefined)
  },
  refusals: {},
  standing: {},
  refuse: (key, refusal) => set((s) => ({ refusals: { ...s.refusals, [key]: refusal } })),
  clear: (key) => set((s) => {
    if (!s.refusals[key]) return s
    const { [key]: _, ...rest } = s.refusals
    return { refusals: rest }
  }),
  takeDraft: (key) => {
    const r = get().refusals[key]
    if (!r?.draft) return null
    set((s) => ({ refusals: { ...s.refusals, [key]: { ...r, draft: null } } }))
    return r.draft
  },
  loadStanding: async (serverId) => {
    const standing = await api.get<Standing>(`/api/servers/${serverId}/me/limits`).catch(() => null)
    if (standing) set((s) => ({ standing: { ...s.standing, [serverId]: standing } }))
  },
  setTimedOut: (serverId, until) => set((s) => ({
    standing: { ...s.standing, [serverId]: { ...s.standing[serverId], newMemberUntil: s.standing[serverId]?.newMemberUntil ?? null, timedOutUntil: until } },
  })),
}))
