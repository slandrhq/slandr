import i18n from 'i18next'
import { create } from 'zustand'
import type { Presence } from '@slandr/shared'
import { timeAgo } from '../lib/time'

export interface PresenceInfo {
  status: Presence
  // While Away: when they were last active (2.9)
  lastActiveAt: string | null
}

/** What a list said about someone ({ online, status?, lastActiveAt? }). */
export interface Listed {
  id: string
  online: boolean
  status?: Presence
  lastActiveAt?: string | null
}

interface PresenceState {
  // The latest we know for each person, and when we learned it
  people: Record<string, PresenceInfo & { at: number }>
  // From a list fetched at requestedAt; a presence event since then wins
  seed: (list: Listed[], requestedAt: number) => void
  set: (userId: string, status: Presence, lastActiveAt: string | null) => void
}

/**
 * Everyone's Online, Away or offline (5.11), from lists as they load and
 * presence:update events. Avatars read it for their dot.
 */
export const usePresenceStore = create<PresenceState>((set) => ({
  people: {},
  seed: (list, requestedAt) =>
    set((s) => {
      const people = { ...s.people }
      for (const p of list) {
        if ((people[p.id]?.at ?? 0) > requestedAt) continue
        people[p.id] = { status: p.status ?? (p.online ? 'online' : 'offline'), lastActiveAt: p.lastActiveAt ?? null, at: requestedAt }
      }
      return { people }
    }),
  set: (userId, status, lastActiveAt) =>
    set((s) => ({ people: { ...s.people, [userId]: { status, lastActiveAt, at: Date.now() } } })),
}))

/** Someone's presence: the latest known, else what the caller's list said. */
export function usePresence(id: string | null | undefined, listed?: { online: boolean; status?: Presence; lastActiveAt?: string | null }): PresenceInfo {
  const known = usePresenceStore((s) => (id ? s.people[id] : undefined))
  if (known) return known
  return { status: listed?.status ?? (listed?.online ? 'online' : 'offline'), lastActiveAt: listed?.lastActiveAt ?? null }
}

/** "Online", "Away · active 25 minutes ago", "Offline". */
export function presenceLine({ status, lastActiveAt }: PresenceInfo) {
  if (status === 'online') return i18n.t('Online')
  if (status === 'away') return lastActiveAt ? i18n.t('Away · active {{ago}}', { ago: timeAgo(lastActiveAt) }) : i18n.t('Away')
  return i18n.t('Offline')
}
