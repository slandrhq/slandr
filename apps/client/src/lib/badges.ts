import { useEffect } from 'react'
import { create } from 'zustand'
import type { BadgesChanged, HeldBadge } from '@slandr/shared'
import { api, ApiError } from './api'
import { useAuthStore } from '../stores/authStore'

/**
 * Badges (0.9.19, part nine), as the app keeps them: the badges a card shows for someone (the instance's, and in a
 * server that server's after them), and your own with the hidden ones marked (Profile → Your badges, the card
 * preview). Fetched when first shown and kept; `badges:changed` (hooks/useSocket.ts) says whose list or which list
 * changed, never what's in it, and what's kept for them is dropped and fetched again by whatever shows it. Lists that
 * aren't kept here (Instance admin → Badges, Server settings → Badges, a badge's page, Users' rows) load again when
 * `rev` moves.
 */
interface BadgeState {
  /** Moves on every change: a page holding a list of its own loads it again */
  rev: number
  /** Someone's badges as a card shows them, by `${serverId ?? '-'}:${userId}`; your own (hidden ones marked) by `me:${serverId ?? '-'}` */
  held: Record<string, HeldBadge[] | undefined>
}
export const useBadgeStore = create<BadgeState>(() => ({ rev: 0, held: {} }))

const cardKey = (userId: string, serverId: string | null) => `${serverId ?? '-'}:${userId}`
const myKey = (serverId: string | null) => `me:${serverId ?? '-'}`
const asking = new Map<string, Promise<void>>()
// Each key's generation: an answer to a fetch made before the key was dropped is thrown away and asked again, so a
// list from before a change never lands after it and stays
const generation = new Map<string, number>()
const paths = new Map<string, string>()
const put = (key: string, list: HeldBadge[] | undefined) => useBadgeStore.setState((s) => ({ held: { ...s.held, [key]: list } }))

function fetchInto(key: string, path: string) {
  paths.set(key, path)
  if (asking.has(key)) return
  const gen = generation.get(key) ?? 0
  const current = () => (generation.get(key) ?? 0) === gen
  const p = api.get<{ badges: HeldBadge[] }>(path)
    .then((r) => { if (current()) put(key, r.badges) })
    .catch((err) => {
      if (!current()) return
      // A card that can't have them (a stranger, someone who left) shows none, kept until something changes; a failure
      // that may pass (offline, the server restarting) shows none for now and is asked again in a little while
      put(key, [])
      if (!(err instanceof ApiError && (err.status === 403 || err.status === 404))) {
        setTimeout(() => { if (current()) put(key, undefined) }, 15_000)
      }
    })
    .finally(() => {
      asking.delete(key)
      // Dropped while it was out: ask again for whoever still shows it
      if (!current() && useBadgeStore.getState().held[key] === undefined && watched(key)) fetchInto(key, paths.get(key) ?? path)
    })
  asking.set(key, p)
}

// How many mounted lists show a key (useHeldBadges, useMyBadges): a key nobody shows isn't asked again
const watchers = new Map<string, number>()
const watched = (key: string) => (watchers.get(key) ?? 0) > 0
function useWatch(key: string, on: boolean) {
  useEffect(() => {
    if (!on) return
    watchers.set(key, (watchers.get(key) ?? 0) + 1)
    return () => { watchers.set(key, (watchers.get(key) ?? 1) - 1) }
  }, [key, on])
}

/** A page that wants to know exactly what changed (Users refreshes only the rows named): undefined is everything */
const listeners = new Set<(change: BadgesChanged | undefined) => void>()
export function onBadgesChanged(fn: (change: BadgesChanged | undefined) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/**
 * What changed (badges:changed, or nothing said: everything, as after reconnecting). A change to the instance's
 * badges touches every card of the people named (theirs show in every server); a server's, only cards in it.
 */
export function badgesChanged(change?: BadgesChanged) {
  for (const fn of listeners) fn(change)
  const me = useAuthStore.getState().user?.id
  useBadgeStore.setState((s) => {
    const held: BadgeState['held'] = {}
    for (const [key, list] of Object.entries(s.held)) {
      const [where, who] = key.split(':')
      const userId = where === 'me' ? me : who
      const serverId = where === 'me' ? (who === '-' ? null : who) : where === '-' ? null : where
      const touched = !change || ((change.serverId === null || change.serverId === serverId) && (!change.userIds || (!!userId && change.userIds.includes(userId))))
      if (!touched) held[key] = list
      else generation.set(key, (generation.get(key) ?? 0) + 1)
    }
    return { rev: s.rev + 1, held }
  })
}

/**
 * Someone's badges as their card shows them: inside a server the instance's and that server's, elsewhere the
 * instance's. Hidden and switched-off ones never come. null while they load; `skip` for those who hold none (a bot,
 * a demo account), which asks nothing.
 */
export function useHeldBadges(userId: string, serverId: string | null, skip = false): HeldBadge[] | null {
  const key = cardKey(userId, serverId)
  const list = useBadgeStore((s) => s.held[key])
  useWatch(key, !skip)
  useEffect(() => {
    if (skip || list !== undefined) return
    fetchInto(key, serverId ? `/api/servers/${serverId}/badges/members/${userId}` : `/api/users/${userId}/badges`)
  }, [key, list, skip, serverId, userId])
  return skip ? [] : list ?? null
}

/** Your own badges, hidden ones marked: the instance's (null), or a server's you're in (the instance's come first in that list too). */
export function useMyBadges(serverId: string | null): HeldBadge[] | null {
  const key = myKey(serverId)
  const list = useBadgeStore((s) => s.held[key])
  useWatch(key, true)
  useEffect(() => {
    if (list !== undefined) return
    fetchInto(key, `/api/users/me/badges${serverId ? `?server=${serverId}` : ''}`)
  }, [key, list, serverId])
  return list ?? null
}

/** Keep one of your badges off your card, or show it again: shown at once, put back if the server says no. */
export async function setBadgeHidden(badgeId: string, hidden: boolean) {
  const flip = (to: boolean) => useBadgeStore.setState((s) => {
    const held = { ...s.held }
    for (const key of Object.keys(held)) if (key.startsWith('me:')) held[key] = held[key]?.map((b) => (b.id === badgeId ? { ...b, hidden: to } : b))
    return { held }
  })
  flip(hidden)
  try {
    await api.put(`/api/users/me/badges/${badgeId}/hidden`, { hidden })
  } catch (err) {
    flip(!hidden)
    throw err
  }
}

/** Moves whenever any badge changes: for a page that holds a list of its own */
export const useBadgeRev = () => useBadgeStore((s) => s.rev)

/** "slandr.app’s", "Quillmoor Esports Club’s" */
export const possessive = (name: string) => `${name}’s`
