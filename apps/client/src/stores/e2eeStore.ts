import { create } from 'zustand'
import type { DeviceView, DmEncryption, E2eeAccount, E2eeHeld, ReplayFields, SealedPollBody, SealedSeqField, SealedTally } from '@slandr/shared'
import { api } from '../lib/api'
import { forgetAll, heldHere } from '../lib/e2ee/store'
import type { SealedFile } from '../lib/e2ee/files'
import type { GapRange } from '../lib/e2ee/gaps'
import { useDmStore } from './dmStore'

/*
 * Encrypted conversations in this version (1.0.0): a stand-in.
 *
 * Encrypted messages aren't in this version of Slandr. The screens and stores that asked the encryption's state keep
 * asking the same names here, and get the answers of a device that holds no keys and opens nothing:
 * - a conversation's encryption is what the instance's list of conversations says (dmStore), nothing more;
 * - every conversation counts as checked, so nothing typed waits for a check (the send gate, lib/e2ee/sendGate.ts);
 * - nothing is sealed, opened, counted or synced, and no request goes to /api/e2ee but GET /api/e2ee/held;
 * - the lock an earlier version kept in this browser (slandr.e2ee.lock.<account>) is never read or written here: it
 *   holds nothing, asks nothing, and stays stored as it was for the version that brings encrypted messages back.
 * What an earlier version kept on this device stays as it is (lib/e2ee/store.ts) unless its person removes it signing out.
 */

/** What a message's opening was, for a report (0.9.18): none in this version */
export interface Opening { key: string; body: string }
/** A sealed poll (0.9.18) */
export type SealedPoll = SealedPollBody

/** A conversation's encryption as the screens read it (the shape the earlier engine answered; only `encryption` is set) */
export interface ConversationState {
  encryption: DmEncryption
  epoch: number
  canSend: boolean
  waitingToJoin: boolean
  format: number
  refused?: number[]
  keyMismatch?: boolean
  refusedChange?: boolean
  held?: boolean
  stuck?: 'refused' | 'rolledBack' | 'removed' | 'welcome' | 'ownRefused'
  rosterBehind?: boolean
  removing?: boolean
  stuckWhy?: string
  noDevice?: boolean
  turnOff?: 'counts'
  offWhy?: 'instance' | 'before' | 'unchecked'
  newestSealed?: boolean
  recheckIn?: number
}

/** A message as the plain-text cache names it: an edit is a different text. */
export const plainKey = (m: { id: string; editedAt: string | null }) => `${m.id}:${m.editedAt ?? ''}`

interface E2eeState {
  /** null until looked up for the person signed in; then true */
  ready: boolean | null
  /** GET /api/e2ee's account (0.9.2 to 0.10.2): never asked in this version, always null */
  account: E2eeAccount | null
  /** This browser's device as the instance listed it: never asked in this version, always null */
  device: DeviceView | null
  /** Whether this device holds the backup key: never known in this version, false */
  holdsKey: boolean
  /** What the instance keeps for the account (GET /api/e2ee/held): whether it has a backup, and so a recovery key; null until asked */
  held: E2eeHeld | null
  /** Whether this browser keeps an earlier version's keys for the account, and an unsaved recovery key among them (lib/e2ee/store.ts) */
  here: { device: boolean; recovery: boolean }
  /** Look the account up: what the instance keeps, and what this browser does */
  init: (userId: string) => Promise<void>
  initAgain: () => void
  refresh: () => Promise<void>
  /** Signing out with "Also remove this device's encryption keys": this browser's records for the account deleted */
  leaveHere: (userId: string) => Promise<void>
  reset: () => void

  /** Each conversation's state as the earlier engine kept it: always empty here, so the screens read the instance's list */
  conversations: Record<string, ConversationState>
  keysVersion: number
  /** The instance's list of conversations again (an encryption may have changed: Continue without encryption), and the state */
  syncConversation: (channelId: string, ask?: boolean, opts?: { rekey?: boolean; stamp?: string; pace?: number }) => Promise<ConversationState | null>
  want: (ids: string[], opts?: { now?: boolean; network?: boolean; epoch?: number }) => Promise<void>
  /** An announcement heard (`e2ee:conversation`): the list of conversations again */
  heard: (channelId: string, epoch: number) => Promise<void>
  /** Every conversation counts as checked in this version: nothing typed waits for a check (critic M4) */
  checked: Record<string, true> | null
  lookAgain: (open?: string | null, opts?: { reconnect?: boolean }) => Promise<void>
  restart: (channelId: string) => Promise<void>
  lockDropped: Record<string, true>
  keyNotes: Record<string, true>
  clearKeyNote: (channelId: string) => void
  acceptLockDropped: (channelId: string) => void
  /** The lock holds nothing in this version (critic M4) */
  lockHeld: (channelId: string) => boolean
  lockAsks: (channelId: string) => boolean
  askUnsealed: (channelId: string) => Promise<boolean>
  unsealedAsk: { channelId: string; answer: (yes: boolean) => void } | null
  answerUnsealed: (yes: boolean) => void
  /** Nothing is sealed in this version: null, so what's sent goes as it is (where the send gate lets it) */
  encryptFor: (channelId: string, text: string, files?: SealedFile[], poll?: Omit<SealedPollBody, 'k' | 'from' | 'n' | 'e' | 'of'> & Partial<ReplayFields>, edit?: { of: string }, nonce?: string) => Promise<{ content: string; epoch: number; opening?: Opening; replay: ReplayFields & SealedSeqField } | null>
  letSeqGo: (channelId: string, nonce: string) => void
  sentSealed: (channelId: string, nonce: string) => Promise<void>
  /** A message's text by plainKey: null for every encrypted message, which this version doesn't open */
  plain: Record<string, string | null>
  files: Record<string, SealedFile[]>
  notShown: Record<string, 'newer' | 'broken'>
  polls: Record<string, SealedPoll>
  /** Encrypted messages among these are marked as not opened (null in `plain`), so the screens show their placeholder */
  open: (messages: { id: string; channelId: string; content: string; editedAt: string | null; e2eeEpoch?: number | null; authorId?: string | null; createdAt?: string }[]) => void
  remember: (id: string, editedAt: string | null, text: string, files?: SealedFile[], opening?: Opening, poll?: SealedPoll, replay?: ReplayFields & SealedSeqField & { channelId: string; createdAt?: string }) => Promise<void>
  rolledBack: (m: { id: string; editedAt: string | null }) => boolean
  gapsIn: (messages: { id: string; authorId?: string | null; editedAt: string | null; e2eeEpoch?: number | null; pending?: boolean; failed?: boolean }[], fromStart?: boolean, breaks?: ReadonlySet<string>) => { gaps: { afterId: string; authorId: string }[]; asks: GapRange[] }
  deletedIn: Record<string, Record<string, number>>
  askDeleted: (channelId: string, ranges: GapRange[]) => void
  openingOf: (m: { id: string; editedAt: string | null }) => Opening | undefined
  sealedError: string | null
  clearSealedError: () => void
  tallies: Record<string, SealedTally>
  loadSealed: (channelId: string, since: string) => Promise<void>
  /** Never called in this version (the send gate never says sealed): refused */
  reactSealed: (channelId: string, messageId: string, emoji: string, on: boolean) => Promise<void>
  /** Kept for Your data's form, which this version never shows: no key opens anything here */
  recover: (typed: string) => Promise<boolean>
}

/** Every conversation answers checked (a read of any id is true), and nothing is ever written into it */
const ALL_CHECKED: Record<string, true> = new Proxy({} as Record<string, true>, { get: (_t, key) => (typeof key === 'string' ? true : undefined) })

const NONE: Record<string, never> = {}
const NO_GAPS = { gaps: [], asks: [] }
const sealedOff = () => Promise.reject(new Error('Encrypted messages aren’t in this version of Slandr.')) // i18n-english: never shown: the send gate never says sealed

/** One reload of the list of conversations at a time, and one more after it when asked meanwhile */
let listing: Promise<void> | null = null, listAgain = false
function reloadList(): Promise<void> {
  if (listing) { listAgain = true; return listing }
  listing = useDmStore.getState().load().catch(() => {}).finally(() => {
    listing = null
    if (listAgain) { listAgain = false; void reloadList() }
  })
  return listing
}

let userId: string | null = null
const lookUp = async (id: string) => {
  // (the account's recovery key's date first: a key kept here from before it opens nothing, so it isn't warned of)
  const held = await api.get<E2eeHeld>('/api/e2ee/held').catch(() => null)
  const here = await heldHere(id, held ? held.recoveryCreatedAt : undefined)
  if (userId !== id) return
  useE2eeStore.setState({ held, here })
}

export const useE2eeStore = create<E2eeState>((set) => ({
  ready: null,
  account: null,
  device: null,
  holdsKey: false,
  held: null,
  here: { device: false, recovery: false },
  init: async (id) => {
    userId = id
    set({ ready: true })
    await lookUp(id)
  },
  initAgain: () => {},
  refresh: async () => { if (userId) await lookUp(userId) },
  leaveHere: async (id) => {
    await forgetAll(id)
    if (userId === id) set({ here: { device: false, recovery: false } })
  },
  reset: () => {
    userId = null
    set({ ready: null, held: null, here: { device: false, recovery: false }, plain: {} })
  },

  conversations: NONE,
  keysVersion: 0,
  syncConversation: async () => { await reloadList(); return null },
  want: async () => {},
  heard: async () => { await reloadList() },
  checked: ALL_CHECKED,
  lookAgain: async () => {},
  restart: sealedOff,
  lockDropped: NONE,
  keyNotes: NONE,
  clearKeyNote: () => {},
  acceptLockDropped: () => {},
  lockHeld: () => false,
  lockAsks: () => false,
  askUnsealed: async () => false,
  unsealedAsk: null,
  answerUnsealed: () => {},
  encryptFor: async () => null,
  letSeqGo: () => {},
  sentSealed: async () => {},
  plain: {},
  files: NONE,
  notShown: NONE,
  polls: NONE,
  open: (messages) => set((s) => {
    const fresh = messages.filter((m) => m.e2eeEpoch && s.plain[plainKey(m)] !== null)
    if (!fresh.length) return s
    return { plain: { ...s.plain, ...Object.fromEntries(fresh.map((m) => [plainKey(m), null])) } }
  }),
  remember: async () => {},
  rolledBack: () => false,
  gapsIn: () => NO_GAPS,
  deletedIn: NONE,
  askDeleted: () => {},
  openingOf: () => undefined,
  sealedError: null,
  clearSealedError: () => {},
  tallies: NONE,
  loadSealed: async () => {},
  reactSealed: sealedOff,
  recover: async () => false,
}))
// (the browser suites' handle on the store, in development only, as before 1.0.0)
if (import.meta.env.DEV) (window as unknown as { slandrE2ee?: typeof useE2eeStore }).slandrE2ee = useE2eeStore
