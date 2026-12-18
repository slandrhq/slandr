import i18n from 'i18next'
import { create } from 'zustand'
import type { DmCall, DmCallRing, DmCallRingEnded, DmCallState, VoiceParticipant } from '@slandr/shared'
import { api, inBackground } from '../lib/api'
import { desktop } from '../lib/desktop'
import { playSound } from '../lib/soundSets'
import { say } from '../lib/spoken'
import { useAuthStore } from './authStore'
import { newerThan, useVoiceStore, voiceAsked } from './voiceStore'

/**
 * Calls in DMs and groups (0.9.18, part two): the calls running in your
 * conversations, what rings for you now, and the notes around them. The call
 * itself is the voice store's (serverId null, the conversation's id as its
 * channel), so its page, its bar and the bad-network handling are a server
 * call's. Here: dmcall:state, dmcall:ring and dmcall:ring_ended as they come,
 * the ring's sound, and the desktop app's window brought forward.
 */

// "Answered on your phone": where it was ringing, for a moment
export interface CallNotice { channelId: string; title: string; body: string }

interface DmCallStoreState {
  // The calls running in your conversations, by conversation
  calls: Record<string, DmCall>
  // What rings for you now, the newest last
  rings: DmCallRing[]
  notice: CallNotice | null
  // Your call that nobody answered: "Mara didn't answer", with Call again, until it's closed
  unanswered: Record<string, true>
  // Answering on this device (its own ring_ended says nothing here)
  answering: string | null
  loaded: boolean
  load: () => Promise<void>
  stateHeard: (e: DmCallState) => void
  ringHeard: (ring: DmCallRing) => void
  ringEnded: (e: DmCallRingEnded) => void
  // Start a call here (it rings), or join the one running. `listenOnly`: without a microphone (the browser won't give one)
  call: (channelId: string, options?: { video?: boolean; listenOnly?: boolean }) => Promise<void>
  // `answerToken`: from a push notification's Answer (the call's page passes it on)
  answer: (channelId: string, options?: { video?: boolean; listenOnly?: boolean; answerToken?: string }) => Promise<void>
  // Hang up your call from outside it, before anyone answered (your app couldn't get into it)
  cancel: (channelId: string) => Promise<void>
  decline: (channelId: string) => Promise<void>
  ringAgain: (channelId: string, userId: string) => Promise<void>
  closeUnanswered: (channelId: string) => void
  dismissNotice: () => void
  reset: () => void
}

// The conversations whose people the voice store holds for a call, so a load can clear the ones that ended meanwhile
const seeded = new Set<string>()
let noticeTimer: ReturnType<typeof setTimeout> | undefined
const device = () => (/Android|iPhone|iPad|iPod/.test(navigator.userAgent) ? 'phone' : 'computer')

export const useDmCallStore = create<DmCallStoreState>((set, get) => ({
  calls: {},
  rings: [],
  notice: null,
  unanswered: {},
  answering: null,
  loaded: false,

  load: async () => {
    const asked = voiceAsked()
    const res = await api.get<{ calls: DmCall[]; participants: Record<string, VoiceParticipant[]>; rings: DmCallRing[] }>('/api/dms/calls')
    const calls = Object.fromEntries(res.calls.map((c) => [c.channelId, c]))
    useVoiceStore.setState((s) => {
      const participants = { ...s.participants }
      for (const id of seeded) if (!res.participants[id]) delete participants[id]
      // Whatever was heard of them since this was asked for is newer than the answer
      for (const id of new Set([...seeded, ...Object.keys(res.participants)])) {
        const list = newerThan(asked, id, res.participants[id])
        if (list.length) participants[id] = list
        else delete participants[id]
      }
      return { participants }
    })
    seeded.clear()
    for (const id of Object.keys(res.participants)) seeded.add(id)
    // What rings now, without one that stopped while this wasn't listening
    const rings = res.rings.filter((r) => get().answering !== r.channelId)
    set({ calls, loaded: true, rings })
    for (const r of rings) ringStops(r)
  },

  stateHeard: ({ channelId, call, unanswered }) => {
    const me = useAuthStore.getState().user?.id
    const was = get().calls[channelId]
    set((s) => {
      const calls = { ...s.calls }
      if (call) calls[channelId] = call
      else delete calls[channelId]
      // Nobody answered your call: the bar says so, with Call again
      const mine = was?.startedBy === me || useVoiceStore.getState().connection?.channelId === channelId
      return { calls, ...(unanswered && mine && { unanswered: { ...s.unanswered, [channelId]: true as const } }), ...(call && s.unanswered[channelId] && { unanswered: without(s.unanswered, channelId) }) }
    })
    if (!call) {
      // The call ended: its people are nobody, and if you were in it, you're not (taken out of LiveKit's room too)
      seeded.delete(channelId)
      useVoiceStore.setState((s) => { const participants = { ...s.participants }; delete participants[channelId]; return { participants } })
      if (useVoiceStore.getState().connection?.channelId === channelId) void useVoiceStore.getState().leave()
      if (unanswered && was?.startedBy === me) say(i18n.t('Nobody answered'))
    }
  },

  ringHeard: (ring) => {
    if (get().answering === ring.channelId || useVoiceStore.getState().connection?.channelId === ring.channelId) return
    set((s) => ({ rings: [...s.rings.filter((r) => r.channelId !== ring.channelId), ring] }))
    say(ring.video ? i18n.t('{{name}} is calling, a video call', { name: ring.from.name }) : i18n.t('{{name}} is calling', { name: ring.from.name }))
    ringStops(ring)
  },

  ringEnded: ({ channelId, why, device: where }) => {
    const ring = get().rings.find((r) => r.channelId === channelId)
    set((s) => ({ rings: s.rings.filter((r) => r.channelId !== channelId) }))
    // Answered on another of your devices: a short note here, then it goes
    if (why === 'answered' && ring && get().answering !== channelId) {
      // Each device's sentences whole (a phone, a computer, or one this app doesn't know of yet: "your other device")
      const t = i18n.t.bind(i18n)
      const on = where === 'phone' || where === 'computer' ? where : 'other'
      const here = device()
      const who = ring.group ? ring.group.name || t('the group') : ring.from.name
      const title = on === 'phone' ? t('Answered on your phone') : on === 'computer' ? t('Answered on your computer') : t('Answered on your other device')
      const body = here === 'phone' ? t('Ringing stopped on this phone.')
        : on === 'phone' ? t('The call with {{who}} is on your phone. Ringing stopped here.', { who })
          : on === 'computer' ? t('The call with {{who}} is on your computer. Ringing stopped here.', { who })
            : t('The call with {{who}} is on your other device. Ringing stopped here.', { who })
      clearTimeout(noticeTimer)
      set({ notice: { channelId, title, body } })
      say(title)
      noticeTimer = setTimeout(() => get().dismissNotice(), 6000)
    }
  },

  call: async (channelId, options = {}) => {
    // A call running there is joined (answered, if it rang you here)
    set((s) => ({ unanswered: without(s.unanswered, channelId), answering: channelId, rings: s.rings.filter((r) => r.channelId !== channelId) }))
    try {
      await useVoiceStore.getState().join(null, channelId, { start: true, video: !!options.video, listenOnly: !!options.listenOnly })
    } finally {
      set((s) => (s.answering === channelId ? { answering: null } : {}))
    }
  },

  answer: async (channelId, options = {}) => {
    set((s) => ({ answering: channelId, rings: s.rings.filter((r) => r.channelId !== channelId) }))
    try {
      await useVoiceStore.getState().join(null, channelId, { video: !!options.video, listenOnly: !!options.listenOnly, answerToken: options.answerToken })
    } finally {
      set((s) => (s.answering === channelId ? { answering: null } : {}))
    }
  },

  cancel: async (channelId) => {
    useVoiceStore.getState().clearProblem()
    await api.send(`/api/dms/${channelId}/call/cancel`).catch(() => {})
  },

  decline: async (channelId) => {
    set((s) => ({ rings: s.rings.filter((r) => r.channelId !== channelId) }))
    await api.send(`/api/dms/${channelId}/call/decline`).catch(() => {})
  },

  ringAgain: async (channelId, userId) => { await api.post(`/api/dms/${channelId}/call/ring`, { userId }) },

  closeUnanswered: (channelId) => set((s) => ({ unanswered: without(s.unanswered, channelId) })),

  dismissNotice: () => { clearTimeout(noticeTimer); set({ notice: null }) },

  reset: () => { seeded.clear(); set({ calls: {}, rings: [], notice: null, unanswered: {}, answering: null, loaded: false }) },
}))

const without = <T,>(record: Record<string, T>, key: string) => { const next = { ...record }; delete next[key]; return next }

// A ring stops by itself at its time, whatever else is heard (the server says so too: this is for a missed message)
const stopTimers = new Map<string, ReturnType<typeof setTimeout>>()
function ringStops(ring: DmCallRing) {
  clearTimeout(stopTimers.get(ring.channelId))
  stopTimers.set(ring.channelId, setTimeout(() => {
    stopTimers.delete(ring.channelId)
    useDmCallStore.setState((s) => ({ rings: s.rings.filter((r) => !(r.channelId === ring.channelId && r.until === ring.until)) }))
  }, Math.max(0, new Date(ring.until).getTime() - Date.now()) + 1500))
}

// ------------------------------------------------------------------ the ring's sound, and the desktop app
// Your sound set's ring (lib/soundSets.ts), again and again while it rings; nothing for a muted conversation, whose
// card shows quietly. The desktop app brings its window forward without taking the keyboard, flashes its taskbar
// button and changes its tray icon (apps/desktop/src/tray.js) for as long as it rings.
const RING_EVERY_MS = 2600
let ringing: ReturnType<typeof setInterval> | null = null
useDmCallStore.subscribe((s, before) => {
  if (s.rings === before.rings) return
  const top = s.rings[s.rings.length - 1]
  // The loudest ring wins: any that isn't from a muted conversation rings aloud
  const loud = s.rings.some((r) => !r.silent)
  if (loud && !ringing) {
    playSound('ring')
    ringing = setInterval(() => playSound('ring'), RING_EVERY_MS)
  } else if (!loud && ringing) {
    clearInterval(ringing)
    ringing = null
  }
  // Answered here: the window stays; otherwise one brought up for the ring goes back where it was
  desktop?.state.ring?.(top ? { from: top.group ? top.group.name || top.from.name : top.from.name, video: top.video } : null, !top && s.answering ? 'answered' : 'other')
})

// Signed out: nothing of theirs rings or is kept
useAuthStore.subscribe((s, before) => { if (!s.user && before.user) useDmCallStore.getState().reset() })

/** Load the calls when the app starts (the socket's ready does it again on every reconnect). */
export const loadDmCalls = () => inBackground(useDmCallStore.getState().load())

// Development only: the browser tests look at what rings
if (import.meta.env.DEV) (window as unknown as { slandrCalls?: typeof useDmCallStore }).slandrCalls = useDmCallStore
