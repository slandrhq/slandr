import type { CustomStatus, MuteDuration } from '@slandr/shared'
import { useMemo } from 'react'
import { create } from 'zustand'
import { api } from '../lib/api'
import { isHeld } from '../lib/readHold'
import { LoadOrder, keepTouched } from '../lib/loadOrder'
import { mutedNow } from './notifyStore'
import { useServerStore } from './serverStore'
import { usePresenceStore } from './presenceStore'
import type { GroupEvent, Presence } from '@slandr/shared'

export interface DmPerson {
  id: string
  name: string
  image: string | null
  online: boolean
  status?: Presence
  lastActiveAt?: string | null
  // Their custom status (0.7.7), while they're seen online or away
  customStatus?: CustomStatus | null
  // A bot (0.8.0)
  bot?: boolean
}

// A group DM (2.8): its name ('' until named), who manages it, and everyone else in it.
export interface DmGroup {
  name: string
  ownerId: string | null
  people: DmPerson[]
  count: number
}

export interface DmConversation {
  channelId: string
  createdAt: string
  // One person, or a group
  person: DmPerson | null
  group: DmGroup | null
  lastEvent: GroupEvent | null
  lastContent: string | null
  // End-to-end encryption (0.9.2): the conversation's, and whether its newest message is encrypted (the server then has no preview to give)
  encryption?: 'off' | 'waiting' | 'on'
  lastEncrypted?: boolean
  /** Any encrypted message stored in it (1.0.0): leaving a group gives up its copy of them */
  hasSealed?: boolean
  lastAuthorId: string | null
  lastAt: string | null
  unread: boolean
  // Muted for you until then (0.9.18; MUTED_FOREVER: until you turn it back on). No notification, sound or push,
  // and no dot or count while it lasts.
  mutedUntil?: string | null
  // Closed by you (0.9.18): left out of the lists of conversations (Home's, the column, the Direct messages page)
  // until someone writes in it or you open it again. Still here for forwarding and the open conversation.
  closedAt?: string | null
}

interface DmState {
  // Latest first; null until loaded
  conversations: DmConversation[] | null
  // Goes up on dms:changed, so an open group reloads its people
  version: number
  changed: () => void
  load: () => Promise<void>
  setUnread: (channelId: string, unread: boolean) => void
  // Open (or start) a conversation with someone; its channel id
  open: (userId: string) => Promise<string>
  // Mute it for you (0.9.18), or unmute it (null); your other devices follow (dms:changed)
  mute: (channelId: string, duration: MuteDuration | null) => Promise<void>
  // Close it (0.9.18): off your lists until someone writes in it or you open it again. Closed while it's on screen
  // here, the conversation's page goes back to the list (closedHere)
  close: (channelId: string) => Promise<void>
  closedHere: string | null
  // You went to it on purpose (its page opened): one you closed is listed again, on every device
  reopen: (channelId: string) => Promise<void>
  setOnline: (userId: string, online: boolean) => void
  reset: () => void
}

// The list is asked for again at every message in any conversation of yours, so answers cross (0.9.18, 5d): an older
// one is dropped, and a conversation read, muted, closed or listed again here since a load was asked for keeps that
const order = new LoadOrder()

/** Your direct messages (2.3): the list on Home and beside a conversation. */
export const useDmStore = create<DmState>((set, get) => ({
  conversations: null,
  closedHere: null,
  version: 0,
  changed: () => set((s) => ({ version: s.version + 1 })),

  load: async () => {
    const requestedAt = Date.now(), mine = order.ask()
    const { conversations } = await api.get<{ conversations: DmConversation[] }>('/api/dms')
    usePresenceStore.getState().seed(conversations.flatMap((c) => c.person ? [c.person] : c.group?.people ?? []), requestedAt)
    if (!order.take(mine)) return
    // The one on screen stays read, whatever a list fetched before its read receipt says (not one marked unread here, 0.9.18).
    const active = useServerStore.getState().activeChannel
    set((s) => ({ conversations: keepTouched(order, mine, conversations, s.conversations, (c) => c.channelId)
      .map((c) => (active?.serverId === '' && active.channelId === c.channelId && !isHeld(c.channelId) ? { ...c, unread: false } : c)) }))
    muteEnds()
  },

  setUnread: (channelId, unread) => {
    order.touch(channelId, 'unread')
    set((s) => ({ conversations: s.conversations?.map((c) => (c.channelId === channelId ? { ...c, unread } : c)) ?? null }))
  },

  open: async (userId) => {
    const { channelId } = await api.post<{ channelId: string }>('/api/dms', { userId })
    if (!get().conversations?.some((c) => c.channelId === channelId)) void get().load().catch(() => {})
    else shown(channelId)
    return channelId
  },

  mute: async (channelId, duration) => {
    const { mutedUntil } = await api.put<{ mutedUntil: string | null }>(`/api/dms/${channelId}/mute`, { duration })
    order.touch(channelId, 'mutedUntil')
    set((s) => ({ conversations: s.conversations?.map((c) => (c.channelId === channelId ? { ...c, mutedUntil } : c)) ?? null }))
    muteEnds()
  },

  close: async (channelId) => {
    await api.send(`/api/dms/${channelId}/close`)
    order.touch(channelId, 'closedAt', 'unread')
    const active = useServerStore.getState().activeChannel
    set((s) => ({
      conversations: s.conversations?.map((c) => (c.channelId === channelId ? { ...c, closedAt: new Date().toISOString(), unread: false } : c)) ?? null,
      closedHere: active?.serverId === '' && active.channelId === channelId ? channelId : s.closedHere,
    }))
  },

  reopen: async (channelId) => {
    await api.send(`/api/dms/${channelId}/open`)
    shown(channelId)
  },

  setOnline: (userId, online) =>
    set((s) => ({ conversations: s.conversations?.map((c) => (c.person?.id === userId ? { ...c, person: { ...c.person, online } } : c)) ?? null })),

  reset: () => { order.reset(); set({ conversations: null, closedHere: null }) },
}))

/** Listed again here at once (the server tells the other devices). */
const shown = (channelId: string) => {
  order.touch(channelId, 'closedAt')
  useDmStore.setState((s) => ({ conversations: s.conversations?.map((c) => (c.channelId === channelId && c.closedAt ? { ...c, closedAt: null } : c)) ?? null }))
}

// When the soonest mute runs out, the list is drawn again (0.9.18): its dot and the counts come back without a reload.
let muteTimer: ReturnType<typeof setTimeout> | undefined
function muteEnds() {
  clearTimeout(muteTimer)
  const now = Date.now()
  const next = Math.min(...(useDmStore.getState().conversations ?? []).map((c) => (c.mutedUntil ? new Date(c.mutedUntil).getTime() : Infinity)).filter((t) => t > now))
  // (A mute until you turn it back on is far past what a timer holds.)
  if (!Number.isFinite(next) || next - now > 2_000_000_000) return
  muteTimer = setTimeout(() => {
    useDmStore.setState((s) => ({ conversations: s.conversations ? [...s.conversations] : null }))
    muteEnds()
  }, next - now + 50)
}

/** The conversations the lists show: not the ones you closed (0.9.18). */
export function useListedDms() {
  const all = useDmStore((s) => s.conversations)
  return useMemo(() => all?.filter((c) => !c.closedAt) ?? null, [all])
}

/** Something you haven't read that asks for you: not in a conversation you muted or closed (0.9.18). */
export const waitsForYou = (c: DmConversation) => c.unread && !mutedNow(c.mutedUntil) && !c.closedAt

/** Any conversation with something you haven't read (the Home dot). */
export const useAnyDmUnread = () => useDmStore((s) => !!s.conversations?.some(waitsForYou))

/** How many conversations wait for you, for the installed app's badge and the desktop app's tray. */
export const useDmsWaiting = () => useDmStore((s) => s.conversations?.filter(waitsForYou).length ?? 0)
