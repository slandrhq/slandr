import i18n from 'i18next'
import type { GroupEvent, Poll } from '@slandr/shared'
import { create } from 'zustand'
import { v4 as uuidv4 } from 'uuid'
import { SocketEvents, normalizeEmoji, type AttachmentInfo, type MessageFilesEvent, type ReactionEvent } from '@slandr/shared'
import { recordAction } from '../lib/actionTrail'
import { api, ApiError } from '../lib/api'
import { getSocket } from '../lib/socket'
import { channelBase } from '../lib/channelPaths'
import { useAuthStore } from './authStore'
import type { ChatMessage, PinUpdate, PublicUser, ShownReaction } from '../lib/types'
import { SAFETY_CODES, useSafetyStore, type Refusal } from './safetyStore'
import { useHeldStore } from './heldStore'
import type { HeldMine } from '@slandr/shared'
import { useFollowedThreadsStore } from './followedThreadsStore'
import { useServerStore } from './serverStore'
import { plainKey, useE2eeStore, type Opening, type SealedPoll } from './e2eeStore'
import type { ReplayFields } from '@slandr/shared'
import { sealedUploads } from '../lib/e2ee/files'
import { gate } from '../lib/e2ee/sendGate'
import { reactionRefusal, SAID } from '../lib/reactionRefused'
import { followAfterReply } from '../lib/threadFollow'
import { useVoiceStore } from './voiceStore'

/** Whether this channel is in a server you're in through the Moderator view (6.3). */
function moderatingChannel(channelId: string) {
  const { channels, servers } = useServerStore.getState()
  const serverId = Object.keys(channels).find((id) => channels[id].some((c) => c.id === channelId))
  return !!serverId && servers.find((x) => x.id === serverId)?.adminView === 'moderate'
}

interface Page {
  messages: ChatMessage[]
  hasMore: boolean
  // after= and around= only: whether there are newer messages still to load
  hasNewer?: boolean
}

// A thread's replies are kept like a channel's messages, under this key.
export const threadKey = (parentId: string) => `thread:${parentId}`

/*
 * What's kept of a channel or a conversation (0.9.18, 5e): at most KEEP messages. Past that, the ones furthest from
 * where its list is drawn are let go (the oldest when newer ones come in, the newest when older ones are loaded),
 * never within MARGIN of the rows drawn; the list then has more to load at that end, by its cursor, as before, and
 * asks for it as its reader comes back there (cut). A channel read back through 100,000 messages holds about as much
 * as one of 1,000. What happens meanwhile to a message let go of (an edit, a delete, a reaction) finds nothing to
 * change and is dropped; the page fetched again has it as it is. A thread's replies are kept whole.
 */
export const KEEP = 1000
const MARGIN = 100
// The first and last message each list draws, by its key, set as it draws (read only here, so nothing redraws for it)
export const drawnIn = new Map<string, { from: string; to: string }>()

/** The list with `side` let go of past KEEP, or null when nothing goes. */
function trim(key: string, list: ChatMessage[], side: 'older' | 'newer'): ChatMessage[] | null {
  // What's still being sent is at the end (merge), and always stays
  let sent = list.length
  while (sent > 0 && (list[sent - 1].pending || list[sent - 1].failed)) sent--
  let cut = sent - KEEP
  if (cut <= 0) return null
  const drawn = drawnIn.get(key)
  if (side === 'older') {
    const at = drawn ? list.findIndex((m) => m.id === drawn.from) : -1
    if (at !== -1) cut = Math.min(cut, at - MARGIN)
    return cut > 0 ? list.slice(cut) : null
  }
  const at = drawn ? list.findIndex((m) => m.id === drawn.to) : -1
  if (at !== -1) cut = Math.min(cut, sent - 1 - at - MARGIN)
  return cut > 0 ? [...list.slice(0, sent - cut), ...list.slice(sent)] : null
}

/**
 * A page that brings a list to the present, with what was set aside meanwhile (0.9.18): those of them from the page's
 * first message on go in (the page's own copies win, being the server's latest); older ones would leave a gap unseen.
 */
function withAside(list: ChatMessage[], page: ChatMessage[], aside: ChatMessage[] | undefined, from = page[0]?.createdAt) {
  const late = from ? (aside ?? []).filter((m) => m.createdAt >= from) : []
  return merge(late.length ? merge(list, late) : list, page)
}
const keyOf = (m: { channelId: string; parentId?: string | null }) => (m.parentId ? threadKey(m.parentId) : m.channelId)

export interface ThreadUpdate {
  channelId: string
  parentId: string
  replyCount: number
  lastReplyAt: string | null
  lastAuthorId: string | null
  participantIds: string[]
}

interface MessageState {
  // Per channel (and per thread, under threadKey), oldest → newest
  messages: Record<string, ChatMessage[]>
  // The message each loaded thread hangs off
  threadParents: Record<string, ChatMessage>
  // How many of a thread's replies aren't loaded, before the first one that is (0.10.2): a gallery's viewer loads only the
  // newest replies. 0 once the whole thread is (the post page and the thread panel load all of it, and show none of it
  // until then, so the viewer's part never reads as the whole); absent for a thread not loaded
  threadEarlier: Record<string, number>
  // Whether you follow each open thread (3.23), and why: you chose to, or took part
  threadFollow: Record<string, { following: boolean; why: 'chose' | 'took part' | null }>
  follow: (serverId: string, channelId: string, parentId: string, following: boolean) => Promise<void>
  // The thread open in the side panel: its new replies count as seen
  openThread: { serverId: string; channelId: string; parentId: string } | null
  setOpenThread: (open: { serverId: string; channelId: string; parentId: string } | null) => void
  hasMore: Record<string, boolean>
  // Which ends of a channel's list had messages let go of (KEEP, 0.9.18): its list fetches them again as its reader comes back
  cut: Record<string, { older?: boolean; newer?: boolean }>
  // New messages that arrived while the list was in the past (hasNewer) and so weren't added (0.9.18): set aside, counted
  // for the way back, and put in once the list catches up, so one arriving while the last page is on its way isn't lost
  aside: Record<string, ChatMessage[]>
  // (0.10.0 E3-5 fix round 1, S1) The messages before which a channel's list isn't known to run on from the one before:
  // one that came over the socket while the newest page was on its way, or a page joined to what was kept that couldn't
  // be shown to meet it. A newest page that meets them takes them away. The gap line compares nothing across one
  breaks: Record<string, string[]>
  loadingOlder: Record<string, boolean>
  // Opened somewhere in the past (a search result, 0.7.0): newer messages
  // aren't loaded yet, so new ones wait until you catch up or jump back.
  hasNewer: Record<string, boolean>
  loadNewer: (serverId: string, channelId: string) => Promise<void>
  jumpToPresent: (serverId: string, channelId: string) => Promise<void>

  // How many times each channel has been opened here (0.9.13): its list places itself once for each
  opens: Record<string, number>
  // open: the load that opens the channel, not a reconnect's; `since` is where you'd read up to, and `stale`
  // says the page has gone elsewhere meanwhile (its answer is then dropped)
  loadLatest: (serverId: string, channelId: string, open?: { since?: string; stale?: () => boolean }) => Promise<void>
  loadOlder: (serverId: string, channelId: string) => Promise<void>
  receive: (message: ChatMessage) => void
  // parentId: a reply in that message's thread. Each picture's alt text rides on it (altText); sensitive (0.9.18): its pictures blurred until Show
  // `sealedPoll` (0.9.18): a poll sealed for an encrypted conversation, sent as a message whose words are its question
  send: (channelId: string, content: string, author: PublicUser, parentId?: string, attachments?: AttachmentInfo[], options?: { sensitive?: boolean; sealedPoll?: SealedPoll; underLock?: boolean }) => void
  // key: the channel id, or threadKey(parentId) for a reply
  retry: (key: string, nonce: string) => void
  // A message written under the lock that couldn't go sealed (0.10.0): sent unencrypted because its sender says so, or let go
  sendUnsealed: (key: string, nonce: string) => void
  discard: (key: string, nonce: string) => void
  // Live message:edited / message:deleted, and our own edits and deletes
  applyEdit: (edit: { id: string; channelId: string; parentId?: string | null; content: string; editedAt: string | null; e2eeEpoch?: number | null; event?: GroupEvent }) => void
  // message:files (0.9.18): a message's pictures as they are now (their alt text), and whether it's Sensitive
  applyFiles: (event: MessageFilesEvent) => void
  // A poll as you see it now (0.7.5), wherever its message is
  setPoll: (poll: Poll) => void
  refreshPoll: (pollId: string) => Promise<void>
  applyDelete: (channelId: string, id: string, parentId?: string | null) => void
  /** False: not saved, and the words stay in the box */
  edit: (serverId: string, channelId: string, id: string, content: string) => Promise<boolean>
  remove: (serverId: string, channelId: string, id: string, parentId?: string | null) => Promise<void>
  // Threads (3.2)
  /** The thread: all its replies, or with `newest` only the newest that many (0.10.2, a gallery's viewer) */
  loadThread: (serverId: string, channelId: string, parentId: string, newest?: number) => Promise<void>
  /** Up to `count` more of a thread's replies, the ones just before the earliest loaded (0.10.2) */
  loadEarlierReplies: (serverId: string, channelId: string, parentId: string, count: number) => Promise<void>
  applyThread: (update: ThreadUpdate, me: string | undefined, openThreadId: string | null) => void
  markThreadSeen: (serverId: string, channelId: string, parentId: string) => void
  // Pins (3.1): message:pinned, or our own pin; pinsVersion changes with every
  // change to a channel's pins (the Pinned panel reloads on it).
  applyPin: (update: PinUpdate) => void
  // A reaction added or taken away (3.17), from the server
  applyReaction: (event: ReactionEvent, me: string | undefined) => void
  // Its sender took its link previews away (3.21)
  hidePreviews: (message: { id: string; channelId: string; parentId?: string | null }) => void
  // React, or take yours away: shown at once, then sent
  react: (message: { id: string; channelId: string; parentId?: string | null }, emoji: string, add: boolean) => Promise<void>
  pinsVersion: Record<string, number>
  bumpPins: (channelId: string) => void
  // A call emptied: its invitations' cards say so (3.13)
  endVoiceInvites: (voiceChannelId: string, endedAt: string) => void
  // Load older pages until this message is in the list (a search result or
  // a pin, opened), up to a limit; whether it is.
  reveal: (serverId: string, channelId: string, messageId: string) => Promise<boolean>
  reset: () => void
}

// serverId '' for a direct message (see channelBase)
const historyUrl = (serverId: string, channelId: string, cursor?: { before?: string; after?: string; around?: string; since?: string }) => {
  const [key, id] = Object.entries(cursor ?? {}).find(([, v]) => v) ?? []
  return `${channelBase(serverId, channelId)}/messages?limit=50${key ? `&${key}=${id}` : ''}`
}

/** The server a channel is in ('' for a DM or one not loaded). */
function serverOf(channelId: string) {
  const { channels } = useServerStore.getState()
  return Object.keys(channels).find((id) => channels[id].some((c) => c.id === channelId)) ?? ''
}

/** Whether a message comes before another in the history's order (its time, then its id) */
const isBefore = (m: { createdAt: string; id: string }, than: { createdAt: string; id: string }) => m.createdAt < than.createdAt || (m.createdAt === than.createdAt && m.id < than.id)
/** How many pages back from a newest page that doesn't meet what's kept are loaded before what was loaded replaces it */
const FILL_PAGES = 10
/** The channels whose newest page is on its way (counted: a reconnect's may start before the last has answered) */
const unsure = new Map<string, number>()
/**
 * (0.10.0 E3-5 fix round 3, R3-S3) The channels whose newest page failed: the next message from the socket there isn't
 * known to follow what's kept either (a break before it), until a newest page loads. useChannelSubscription asks again
 */
const unjoined = new Set<string>()

// Merge a page into what we have, dropping duplicates by id. Pending
// (unconfirmed) messages stay at the end.
/** A thread's answer: with `?replies=`, `earlier` is how many replies come before the first it carries (0.10.2) */
type ThreadAnswer = { parent: ChatMessage; replies: ChatMessage[]; earlier?: number; following: boolean; followWhy: 'chose' | 'took part' | null }

function merge(existing: ChatMessage[], incoming: ChatMessage[]) {
  const seen = new Set(incoming.map((m) => m.id))
  const kept = existing.filter((m) => !seen.has(m.id))
  const confirmed = [...incoming, ...kept.filter((m) => !m.pending && !m.failed)]
  confirmed.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  return [...confirmed, ...kept.filter((m) => m.pending || m.failed)]
}

export const useMessageStore = create<MessageState>((set, get) => {
  const update = (channelId: string, fn: (list: ChatMessage[]) => ChatMessage[]) =>
    set((s) => ({ messages: { ...s.messages, [channelId]: fn(s.messages[channelId] ?? []) } }))
  // What a channel set aside while in the past changes too (an edit, a delete, a reaction), when there is any
  /**
   * (0.10.0 E3-5 fix round 1, S1) A newest page that doesn't meet what's kept of a channel: more came while its list wasn't
   * joined (a visit elsewhere in the app, a dropped connection), and loadOlder fills only from the oldest kept message back,
   * so the messages between would never have loaded (in the tests: a DM left, 70 sent, opened again: 50 of 70 shown). The
   * stretch between is loaded, up to FILL_PAGES pages (`filled`); past that what was loaded replaces the list (`replace`).
   * It meets when the page has a kept message as its first, or there's nothing kept before it, or nothing older at all. A
   * fill that fails joins what it has as it is (`joined`: a break at its first message).
   * Fix round 2 (R2-N4): loaded back from the page rather than forward from what's kept, so what came is kept whichever
   * way it ends: past FILL_PAGES the page and the 500 before it are the list (a fresh open's newest page, and 10 pages of
   * older ones), where round 1 dropped the 500 and kept the page alone; one that fails keeps what came before it failed.
   * Fix round 4 (Codex's round 4 S2): only what's kept before the list's first break counts as met
   */
  const meetKept = async (serverId: string, channelId: string, page: Page): Promise<{ filled: ChatMessage[]; replace: boolean; joined: boolean }> => {
    const first = page.messages[0]
    const all = (get().messages[channelId] ?? []).filter((m) => !m.pending && !m.failed)
    // (fix round 4, Codex's round 4 S2: what's kept from a break on isn't known to follow what's before it, so a page meets
    // only what's kept before the first break. Before, a retry that loaded after enough live messages (all kept, after
    // the break a failed page left) met them, filled nothing, and the messages missed before the break never loaded)
    const cut = get().breaks[channelId] ?? []
    const at = cut.length ? all.findIndex((m) => cut.includes(m.id)) : -1
    const kept = at > 0 ? all.slice(0, at) : all
    const older = first ? kept.filter((m) => isBefore(m, first)) : []
    if (!page.hasMore || !first || !older.length || kept.some((m) => m.id === first.id)) return { filled: [], replace: false, joined: false }
    const filled: ChatMessage[] = []
    const newestKept = older[older.length - 1]
    let from = first
    try {
      for (let i = 0; i < FILL_PAGES; i++) {
        const prev = await api.get<Page>(historyUrl(serverId, channelId, { before: from.id }))
        filled.unshift(...prev.messages)
        // (met: back to the newest kept message before the page, or to the conversation's start)
        if (!prev.messages.length || !prev.hasMore || prev.messages.some((m) => !isBefore(newestKept, m))) return { filled, replace: false, joined: false }
        from = prev.messages[0]
      }
    } catch {
      return { filled, replace: false, joined: true }
    }
    return { filled, replace: true, joined: false }
  }
  const setAside = (channelId: string, fn: (list: ChatMessage[]) => ChatMessage[]) => {
    if (get().aside[channelId]?.length) set((s) => ({ aside: { ...s.aside, [channelId]: fn(s.aside[channelId] ?? []) } }))
  }

  // `underLock` (0.10.0, S13): written while this device had the conversation as encrypted. What was sealed once is
  // never sent again in the clear because the server now says the conversation isn't encrypted (the server alone can
  // say so): it stays here unsent, and its sender chooses (`plainChosen`: Send unencrypted).
  const emitSend = async (channelId: string, nonce: string, content: string, parentId?: string | null, attachments?: AttachmentInfo[], again = false, sensitive = false, sealedPoll?: SealedPoll, underLock = false, plainChosen = false): Promise<void> => {
    const key = parentId ? threadKey(parentId) : channelId
    // An encrypted conversation (0.9.2): the text is sealed on this device, and only that leaves it.
    const sealedFiles = attachments?.flatMap((a) => sealedUploads.get(a.id) ?? [])
    // (0.10.0 E3-4 fix round 5: the send gate first, lib/e2ee/sendGate.ts. Held (not checked yet, or a state this device
    // can't send in), it's marked failed with the reason and Retry; asked, it waits as one written under the lock does)
    const answer = await gate(channelId, 'message')
    if (answer.go === 'hold') return update(key, (list) => list.map((m) => (m.nonce === nonce ? { ...m, pending: false, failed: true, heldWhy: answer.words } : m)))
    if (answer.go === 'ask') underLock = true
    let sealed: { content: string; epoch: number; opening?: Opening; replay: ReplayFields } | null = null
    try {
      // (0.10.0 E3-5: by its nonce, so a resend or Retry keeps the counter it took)
      sealed = await useE2eeStore.getState().encryptFor(channelId, content, sealedFiles, sealedPoll && { question: sealedPoll.question, answers: sealedPoll.answers, multiple: sealedPoll.multiple, endsAt: sealedPoll.endsAt, n: sealedPoll.n }, undefined, nonce)
      // A sealed poll goes only sealed: never as words in the clear
      if (sealedPoll && !sealed) throw new Error('not encrypted') // i18n-english: never shown: the send is marked failed
      // (fix round 5: the gate said sealed: never in the clear, whatever changed since)
      if (answer.go === 'sealed' && !sealed) throw new Error('not sealed') // i18n-english: never shown: the send is marked failed
    } catch {
      return update(key, (list) => list.map((m) => (m.nonce === nonce ? { ...m, pending: false, failed: true } : m)))
    }
    if (underLock && !sealed && !plainChosen) {
      const off = useE2eeStore.getState().conversations[channelId]?.encryption !== 'on'
      return update(key, (list) => list.map((m) => (m.nonce === nonce ? { ...m, pending: false, failed: true, underLock: true, notSealed: off } : m)))
    }
    getSocket().emit(
      SocketEvents.MESSAGE_SEND,
      {
        nonce, channelId, content: sealed?.content ?? content, ...(sealed && { e2ee: { epoch: sealed.epoch } }), ...(parentId && { parentId }), ...(attachments?.length && { attachmentIds: attachments.map((a) => a.id) }),
        // Alt text and Sensitive (0.9.18): a sealed file's words would be readable by the server, so it has none
        ...(!sealed && attachments?.some((a) => a.altText) && { alts: Object.fromEntries(attachments.filter((a) => a.altText).map((a) => [a.id, a.altText])) }),
        ...(sensitive && attachments?.length && { sensitive: true }),
      },
      (ack: { success: boolean; messageId?: string; createdAt?: string; error?: string; code?: string; limit?: { until?: string }; held?: HeldMine }) => {
        // Held for a moderator (0.9.12): it isn't a message yet. It leaves the list and shows as waiting, to you alone.
        if (ack.success && ack.held) {
          update(key, (list) => list.filter((m) => m.nonce !== nonce))
          useHeldStore.getState().add(ack.held)
          return
        }
        // Refused for safety (3.48): the message goes, its text back to the composer, and why.
        if (!ack.success && ack.code && SAFETY_CODES.has(ack.code)) {
          update(key, (list) => list.filter((m) => m.nonce !== nonce))
          useSafetyStore.getState().refuse(key, { code: ack.code as Refusal['code'], message: ack.error ?? i18n.t('You can’t post here right now.'), until: ack.limit?.until ?? null, draft: content })
          const serverId = Object.entries(useServerStore.getState().channels).find(([, list]) => list.some((c) => c.id === channelId))?.[0]
          // A filter or a link rule that also timed you out (0.9.12) says until when, like the spam limits do.
          if (serverId && (ack.code === 'TIMED_OUT' || ack.code === 'SPAM_LIMIT' || ((ack.code === 'WORD_FILTER' || ack.code === 'LINK_RULE') && ack.limit?.until))) useSafetyStore.getState().setTimedOut(serverId, ack.limit?.until ?? null)
          // The rules changed meanwhile (0.7.3): the composer locks and says so.
          if (serverId && ack.code === 'RULES_NOT_ACCEPTED') void useSafetyStore.getState().loadStanding(serverId)
          return
        }
        // The conversation's keys moved on as this was sent (a device was added or removed): caught up, sealed again, sent once more.
        // The same when the conversation's encryption was switched as this was sent.
        // (0.9.18: or its encrypted format changed, a device in it having said it reads the newer one)
        // (0.10.0 E3-4: or a device left the conversation and its group still holds it, ROSTER_CHANGED: the sync commits
        // its removal. Refused again, the message is marked failed with the instance's words)
        if (!ack.success && (ack.code === 'STALE_EPOCH' || ack.code === 'ENCRYPTED_ONLY' || ack.code === 'NOT_ENCRYPTED' || ack.code === 'FORMAT_CHANGED' || ack.code === 'ROSTER_CHANGED') && !again) {
          return void useE2eeStore.getState().syncConversation(channelId).then(() => emitSend(channelId, nonce, content, parentId, attachments, true, sensitive, sealedPoll, underLock || !!sealed, plainChosen))
        }
        // What was just written is known here: its own message needn't be opened again (nor its opening, 0.9.18, for a report).
        if (sealed && ack.success && ack.messageId) void useE2eeStore.getState().remember(ack.messageId, null, content, sealedFiles, sealed.opening, sealedPoll, { ...sealed.replay, channelId, createdAt: ack.createdAt })
        // (0.10.0 E3-5: taken, so this device's next message here takes the number after this one's counter)
        if (sealed && ack.success) void useE2eeStore.getState().sentSealed(channelId, nonce)
        update(key, (list) =>
          list.map((m) =>
            m.nonce !== nonce ? m
              : ack.success && ack.messageId ? { ...m, id: ack.messageId, pending: false, failed: false }
              : { ...m, pending: false, failed: true }
          )
        )
      }
    )
  }

  /** A reaction the instance holds, put on or taken off; refused ENCRYPTED_ONLY (fix round 5), synced and sealed once */
  async function plainReaction(message: { id: string; channelId: string; parentId?: string | null }, emoji: string, me: string | undefined, before: ShownReaction | undefined, add: boolean): Promise<void> {
      if (!!before?.me === add) return
      const apply = (on: boolean, count: number) => get().applyReaction({ messageId: message.id, channelId: message.channelId, parentId: message.parentId ?? null, emoji, userId: me ?? '', added: on, count }, me)
      apply(add, (before?.count ?? 0) + (add ? 1 : -1))
      const url = `/api/messages/${message.id}/reactions/${encodeURIComponent(emoji)}`
      try {
        await (add ? api.put(url) : api.delete(url))
      } catch (err) {
        // Put it back as it was.
        apply(!add, before?.count ?? 0)
        // (fix round 5: the instance refuses a plain reaction where it's encrypted at format 2: caught up, and sealed once)
        if (add && err instanceof ApiError && err.status === 409 && err.body.code === 'ENCRYPTED_ONLY') {
          // (a sync that doesn't answer leaves it refused ENCRYPTED_ONLY: the toast says encryption isn't ready here)
          await useE2eeStore.getState().syncConversation(message.channelId).catch(() => {})
          if ((await gate(message.channelId, 'react')).go === 'sealed') return useE2eeStore.getState().reactSealed(message.channelId, message.id, emoji, true)
        }
        throw err
      }
  }

  /** A reaction put on or taken off: plain where the instance holds it, sealed where the send gate says so */
  async function reactOnce(message: { id: string; channelId: string; parentId?: string | null }, picked: string, add: boolean): Promise<void> {
    // A server's own emoji (0.7.7) is "custom:<id>", kept as it is (digits count as emoji to normalizeEmoji).
    const emoji = picked.startsWith('custom:') ? picked : normalizeEmoji(picked)
    const me = useAuthStore.getState().user?.id
    const find = (): ChatMessage | undefined =>
      (get().messages[message.parentId ? threadKey(message.parentId) : message.channelId] ?? []).find((m) => m.id === message.id) ?? get().threadParents[message.id]
    const shown = (m?: ChatMessage) => m?.reactions?.find((r) => r.emoji === emoji)
    const before = shown(find())
    // An encrypted conversation that writes the newer format (0.9.18): the reaction is sealed, and its devices count it
    // (the send gate says so since fix round 5). One of yours from before, which the server holds, still comes off the
    // way it went on.
    // A sealed one of yours comes off sealed, even while the conversation is held to the older format
    if (!add && me && useE2eeStore.getState().tallies[message.channelId]?.reactions.get(message.id)?.get(emoji)?.has(me)) return useE2eeStore.getState().reactSealed(message.channelId, message.id, emoji, false)
    // Taking one of yours off that the instance holds says nothing new: as it went on, with no gate
    if (!add && before?.me) return plainReaction(message, emoji, me, before, false)
    if (!add) return
    // (0.10.0 E3-4 fix round 5: the send gate, lib/e2ee/sendGate.ts: sealed where this device seals reactions; held until
    // this tab has checked the conversation (it used to go plain, by the list, before the first sync); asked where the
    // lock holds it, as a message is)
    const answer = await gate(message.channelId, 'react')
    // (held: the box says why, and nothing was shown, so nothing is put back and no toast is added)
    if (answer.go === 'hold') throw Object.assign(new Error(answer.words), { [SAID]: true })
    if (answer.go === 'sealed') {
      if (before?.me) return
      return useE2eeStore.getState().reactSealed(message.channelId, message.id, emoji, true)
    }
    const e2ee = useE2eeStore.getState()
    if (answer.go === 'ask' && !(await e2ee.askUnsealed(message.channelId))) return
    return plainReaction(message, emoji, me, before, true)
  }

  return {
    messages: {},
    threadParents: {},
    threadEarlier: {},
    threadFollow: {},
    openThread: null,
    setOpenThread: (openThread) => set({ openThread }),
    hasMore: {},
    cut: {},
    aside: {},
    breaks: {},
    loadingOlder: {},
    hasNewer: {},
    opens: {},

    loadNewer: async (serverId, channelId) => {
      const { messages, loadingOlder } = get()
      const newest = [...(messages[channelId] ?? [])].reverse().find((m) => !m.pending && !m.failed)
      if (!newest || loadingOlder[channelId]) return
      set((s) => ({ loadingOlder: { ...s.loadingOlder, [channelId]: true } }))
      try {
        const page = await api.get<Page>(historyUrl(serverId, channelId, { after: newest.id }))
        // The list went elsewhere meanwhile (a jump to a message, back to the present): this isn't its next page any more
        if ([...(get().messages[channelId] ?? [])].reverse().find((m) => !m.pending && !m.failed)?.id !== newest.id) return
        set((s) => {
          // Caught up: what arrived meanwhile goes in; not yet: what this page brought is no longer aside
          const list = page.hasNewer ? merge(s.messages[channelId] ?? [], page.messages) : withAside(s.messages[channelId] ?? [], page.messages, s.aside[channelId], newest.createdAt)
          const kept = trim(channelId, list, 'older')
          const there = new Set(list.map((m) => m.id))
          return {
            messages: { ...s.messages, [channelId]: kept ?? list },
            hasNewer: { ...s.hasNewer, [channelId]: !!page.hasNewer },
            aside: { ...s.aside, [channelId]: page.hasNewer ? (s.aside[channelId] ?? []).filter((m) => !there.has(m.id)) : [] },
            ...(kept && { hasMore: { ...s.hasMore, [channelId]: true }, cut: { ...s.cut, [channelId]: { ...s.cut[channelId], older: true } } }),
          }
        })
      } finally {
        set((s) => ({ loadingOlder: { ...s.loadingOlder, [channelId]: false } }))
      }
    },

    // Back to the newest messages, leaving the past you'd opened.
    jumpToPresent: async (serverId, channelId) => {
      const page = await api.get<Page>(historyUrl(serverId, channelId))
      set((s) => ({
        messages: { ...s.messages, [channelId]: withAside((s.messages[channelId] ?? []).filter((m) => m.pending || m.failed), page.messages, s.aside[channelId]) },
        hasMore: { ...s.hasMore, [channelId]: page.hasMore },
        hasNewer: { ...s.hasNewer, [channelId]: false },
        cut: { ...s.cut, [channelId]: {} },
        aside: { ...s.aside, [channelId]: [] },
        breaks: { ...s.breaks, [channelId]: [] },
      }))
    },

    // Newest page. Called after joining the channel's room, so anything sent
    // meanwhile arrives over the socket and is de-duplicated by id.
    // Opening a channel (0.9.13): with where you'd read up to, the page is the one around your first unread
    // message, however far back; and a past left open on an earlier visit is let go.
    loadLatest: async (serverId, channelId, open) => {
      // Looking at the past (a reconnect): what's newer loads as they catch up.
      if (!open && get().hasNewer[channelId]) return
      unsure.set(channelId, (unsure.get(channelId) ?? 0) + 1)
      try {
        const since = open?.since && !Number.isNaN(Date.parse(open.since)) ? new Date(open.since).toISOString() : undefined
        const page = await api.get<Page>(historyUrl(serverId, channelId, { since }))
        // Left for another channel and back meanwhile: the visit that asked is over, and its page (a window in
        // the past, perhaps) must not take the place of what the new visit loaded.
        if (open?.stale?.()) return
        const met = !!open && (!!page.hasNewer || !!get().hasNewer[channelId]) ? { filled: [], replace: false, joined: false } : await meetKept(serverId, channelId, page)
        if (open?.stale?.()) return
        set((s) => {
          const kept = s.messages[channelId] ?? []
          // A page from the past, or one that takes a past's place: only what's still being sent stays with it. So too a
          // newest page that couldn't be filled to meet what's kept (fix round 1, S1: meetKept)
          const apart = !!open && (!!page.hasNewer || !!s.hasNewer[channelId])
          const anew = apart || met.replace
          const base = anew ? kept.filter((m) => m.pending || m.failed) : kept
          const brought = [...met.filled, ...page.messages]
          // (opened at the present: anything set aside while its earlier visit was in the past goes in with it)
          const list = open && !page.hasNewer ? withAside(base, brought, s.aside[channelId], brought[0]?.createdAt) : merge(base, brought)
          const trimmed = trim(channelId, list, 'older')
          // (what the page and the fill brought runs on, and so does what came over the socket after it, the room joined
          // before the page was asked for: no break there. One joined without meeting (the fill failed) starts at the page)
          const from = brought[0]
          const breaks = anew || !from ? [] : [...(s.breaks[channelId] ?? []).filter((id) => { const m = list.find((x) => x.id === id); return !!m && isBefore(m, from) }), ...(met.joined ? [from.id] : [])]
          return {
            messages: { ...s.messages, [channelId]: trimmed ?? list },
            // (a page from the past, or one that takes a past's place, is all there is: nothing of it was let go)
            hasMore: { ...s.hasMore, [channelId]: page.hasMore || (!anew && (!!trimmed || !!s.cut[channelId]?.older)) },
            ...((anew || trimmed) && { cut: { ...s.cut, [channelId]: anew ? {} : { ...s.cut[channelId], older: true } } }),
            breaks: { ...s.breaks, [channelId]: breaks },
            ...(open && { hasNewer: { ...s.hasNewer, [channelId]: !!page.hasNewer }, opens: { ...s.opens, [channelId]: (s.opens[channelId] ?? 0) + 1 }, aside: { ...s.aside, [channelId]: [] } }),
          }
        })
        unjoined.delete(channelId)
      } catch (err) {
        unjoined.add(channelId)
        throw err
      } finally {
        const n = (unsure.get(channelId) ?? 1) - 1
        if (n > 0) unsure.set(channelId, n)
        else unsure.delete(channelId)
      }
    },

    loadOlder: async (serverId, channelId) => {
      const { messages, loadingOlder } = get()
      const oldest = (messages[channelId] ?? []).find((m) => !m.pending && !m.failed)
      if (!oldest || loadingOlder[channelId]) return
      set((s) => ({ loadingOlder: { ...s.loadingOlder, [channelId]: true } }))
      try {
        const page = await api.get<Page>(historyUrl(serverId, channelId, { before: oldest.id }))
        set((s) => {
          const list = merge(s.messages[channelId] ?? [], page.messages)
          const kept = trim(channelId, list, 'newer')
          return {
            messages: { ...s.messages, [channelId]: kept ?? list },
            hasMore: { ...s.hasMore, [channelId]: page.hasMore },
            ...(kept && { hasNewer: { ...s.hasNewer, [channelId]: true }, cut: { ...s.cut, [channelId]: { ...s.cut[channelId], newer: true } } }),
          }
        })
      } finally {
        set((s) => ({ loadingOlder: { ...s.loadingOlder, [channelId]: false } }))
      }
    },

    // message:new. Our own message arrives here too: replace the optimistic
    // copy (matched by nonce) instead of showing it twice.
    receive: (message) => set((s) => {
      const key = keyOf(message)
      const list = s.messages[key] ?? []
      if (list.some((m) => m.id === message.id)) return {}
      // Looking at the past (0.7.0): it arrives when you catch up, unless it's your own. Set aside meanwhile (0.9.18)
      if (!message.parentId && s.hasNewer[message.channelId] && !(message.nonce && list.some((m) => m.nonce === message.nonce))) {
        const aside = s.aside[key] ?? []
        return aside.some((m) => m.id === message.id) ? {} : { aside: { ...s.aside, [key]: [...aside, message].slice(-KEEP) } }
      }
      // (fix round 1, S1: while the newest page is on its way, a message from the socket isn't known to follow what's kept)
      // (fix round 3, R3-S3: …nor after a newest page that failed: the first that comes then starts after a break, and those after it follow it)
      const breakHere = !message.parentId && (unsure.has(key) || unjoined.has(key)) && list.some((m) => !m.pending && !m.failed) ? { breaks: { ...s.breaks, [key]: [...(s.breaks[key] ?? []), message.id] } } : {}
      if (breakHere.breaks && !unsure.has(key)) unjoined.delete(key)
      const mine = message.nonce ? list.findIndex((m) => m.nonce === message.nonce) : -1
      if (mine !== -1) return { messages: { ...s.messages, [key]: list.map((m, i) => (i === mine ? { ...message, pending: false } : m)) }, ...breakHere }
      const next = merge(list, [message])
      // A channel that's had a lot said in it while open: the oldest go (a thread is kept whole)
      const kept = message.parentId ? null : trim(key, next, 'older')
      return {
        messages: { ...s.messages, [key]: kept ?? next },
        ...(kept && { hasMore: { ...s.hasMore, [key]: true }, cut: { ...s.cut, [key]: { ...s.cut[key], older: true } } }),
        ...breakHere,
      }
    }),

    send: (channelId, content, author, parentId, attachments, options) => {
      // Send pressed, for Report a problem's trail (0.9.19, part eleven): that it was, never what
      recordAction('send')
      const sensitive = !!options?.sensitive && !!attachments?.length
      const nonce = uuidv4()
      // Sealed or not at all (0.10.0): an encrypted conversation as this device has it, words typed while it was
      // (the box says), or one whose encryption went without this device's doing and hasn't been accepted here
      const e2ee = useE2eeStore.getState()
      const underLock = !!options?.underLock || e2ee.conversations[channelId]?.encryption === 'on' || e2ee.lockHeld(channelId)
      // Writing while looking at the past: back to the present, where it'll show.
      if (!parentId && get().hasNewer[channelId]) void get().jumpToPresent(serverOf(channelId), channelId)
      update(parentId ? threadKey(parentId) : channelId, (list) => [
        ...list,
        {
          id: nonce,
          nonce,
          channelId,
          parentId: parentId ?? null,
          authorId: author.id,
          author,
          content,
          createdAt: new Date().toISOString(),
          editedAt: null,
          attachments: attachments ?? [],
          sensitive,
          reactions: [],
          // Posted from the Moderator view: red at once, not after the server answers (0.7.0).
          viaAdmin: moderatingChannel(channelId),
          pending: true,
          ...(options?.sealedPoll && { sealedPoll: options.sealedPoll }),
          ...(underLock && { underLock }),
        },
      ])
      void emitSend(channelId, nonce, content, parentId, attachments, false, sensitive, options?.sealedPoll, underLock)
    },

    // Same nonce, so the server's de-duplication stops a double post if the
    // first attempt actually went through.
    retry: (key, nonce) => {
      const failed = (get().messages[key] ?? []).find((m) => m.nonce === nonce)
      if (!failed) return
      update(key, (list) => list.map((m) => (m.nonce === nonce ? { ...m, pending: true, failed: false, notSealed: false } : m)))
      void emitSend(failed.channelId, nonce, failed.content, failed.parentId, failed.attachments, false, !!failed.sensitive, failed.sealedPoll, !!failed.underLock)
    },
    sendUnsealed: (key, nonce) => {
      const failed = (get().messages[key] ?? []).find((m) => m.nonce === nonce)
      if (!failed) return
      // Once, for the conversation: its sender has seen that it isn't encrypted, and what they write next goes as usual
      useE2eeStore.getState().acceptLockDropped(failed.channelId)
      // (fix round 1, N4: it goes unencrypted, so the counter it held is given back)
      useE2eeStore.getState().letSeqGo(failed.channelId, nonce)
      update(key, (list) => list.map((m) => (m.nonce === nonce ? { ...m, pending: true, failed: false, notSealed: false } : m)))
      void emitSend(failed.channelId, nonce, failed.content, failed.parentId, failed.attachments, false, !!failed.sensitive, failed.sealedPoll, true, true)
    },
    discard: (key, nonce) => {
      const failed = (get().messages[key] ?? []).find((m) => m.nonce === nonce && m.failed)
      // (fix round 1, N4: a failed one deleted gives its counter back)
      if (failed) useE2eeStore.getState().letSeqGo(failed.channelId, nonce)
      update(key, (list) => list.filter((m) => m.nonce !== nonce || !m.failed))
    },

    setPoll: (poll) => set((s) => {
      const messages: typeof s.messages = {}
      for (const [key, list] of Object.entries(s.messages)) {
        messages[key] = list.some((m) => m.id === poll.messageId) ? list.map((m) => (m.id === poll.messageId ? { ...m, poll } : m)) : list
      }
      const parent = s.threadParents[poll.messageId]
      return { messages, ...(parent && { threadParents: { ...s.threadParents, [poll.messageId]: { ...parent, poll } } }) }
    }),
    refreshPoll: async (pollId) => {
      const { poll } = await api.get<{ poll: Poll }>(`/api/polls/${pollId}`)
      if (poll) get().setPoll(poll)
    },

    applyEdit: ({ id, channelId, parentId, content, editedAt, e2eeEpoch, event }) => {
      update(keyOf({ channelId, parentId }), (list) => list.map((m) => (m.id === id ? { ...m, content, editedAt, ...(e2eeEpoch !== undefined && { e2eeEpoch }), ...(event && { event }) } : m)))
      setAside(channelId, (list) => list.map((m) => (m.id === id ? { ...m, content, editedAt, ...(e2eeEpoch !== undefined && { e2eeEpoch }) } : m)))
      if (!parentId) get().bumpPins(channelId)
      const parent = get().threadParents[id]
      if (parent) set((s) => ({ threadParents: { ...s.threadParents, [id]: { ...parent, content, editedAt } } }))
    },

    applyFiles: ({ id, channelId, parentId, attachments, sensitive }) => {
      update(keyOf({ channelId, parentId }), (list) => list.map((m) => (m.id === id ? { ...m, attachments, sensitive } : m)))
      const parent = get().threadParents[id]
      if (parent) set((s) => ({ threadParents: { ...s.threadParents, [id]: { ...parent, attachments, sensitive } } }))
    },

    // A message with replies stays as a placeholder ("This message was
    // deleted"), in the channel and atop its thread.
    applyDelete: (channelId, id, parentId) => {
      // It may have been pinned (and not loaded here): the Pinned panel rechecks.
      if (!parentId) get().bumpPins(channelId)
      // (0.10.0 E3-5 fix round 2, Codex's round 2: a break before a message that goes from the list moves to the message
      // after it, so the hole it marks isn't read as messages that run on)
      if (!parentId && get().breaks[channelId]?.includes(id)) {
        const list = get().messages[channelId] ?? [], at = list.findIndex((m) => m.id === id)
        if (at >= 0 && !((list[at].replyCount ?? 0) > 0)) {
          const next = list.slice(at + 1).find((m) => !m.pending && !m.failed)
          set((s) => ({ breaks: { ...s.breaks, [channelId]: [...(s.breaks[channelId] ?? []).filter((b) => b !== id), ...(next ? [next.id] : [])] } }))
        }
      }
      update(keyOf({ channelId, parentId }), (list) => list.flatMap((m) =>
        m.id !== id ? [m] : (m.replyCount ?? 0) > 0 ? [{ ...m, deleted: true, content: '' }] : []))
      setAside(channelId, (list) => list.filter((m) => m.id !== id))
      const parent = get().threadParents[id]
      if (parent) set((s) => ({ threadParents: { ...s.threadParents, [id]: { ...parent, deleted: true, content: '' } } }))
    },

    edit: async (serverId, channelId, id, content) => {
      // An encrypted message is edited encrypted (0.9.2).
      const was = (get().messages[channelId] ?? []).find((m) => m.id === id)
      // Its files stay with it: their names and keys are in what's sealed.
      const files = was?.e2eeEpoch ? useE2eeStore.getState().files[plainKey(was)] : undefined
      // New words on an older plain message, after a conversation stopped being encrypted (0.10.0): asked like any message,
      // and false leaves them in the box
      const e2ee = useE2eeStore.getState()
      // (0.10.0 E3-4 fix round 5: the send gate first: held until this tab has checked the conversation; an edit keeps its
      // message's kind, as before)
      if (!was?.e2eeEpoch) {
        const answer = await gate(channelId, 'edit', { sealedMessage: false })
        if (answer.go === 'hold') throw new Error(answer.words)
        if (answer.go === 'ask' && !(await e2ee.askUnsealed(channelId))) return false
      }
      const seal = async () => {
        const sealed: { content: string; epoch: number; opening?: Opening; replay: ReplayFields } | null = was?.e2eeEpoch ? await useE2eeStore.getState().encryptFor(channelId, content, files, undefined, { of: id }) : null
        if (was?.e2eeEpoch && !sealed) throw new Error(i18n.t('This device can’t edit in this conversation right now.'))
        return sealed
      }
      const save = (sealed: { content: string; epoch: number } | null) => api.patch<{ message: { id: string; channelId: string; content: string; editedAt: string | null; e2eeEpoch?: number | null } }>(
        `${channelBase(serverId, channelId)}/messages/${id}`, sealed ? { content: sealed.content, e2ee: { epoch: sealed.epoch } } : { content })
      let sealed = await seal()
      const { message } = await save(sealed).catch(async (err) => {
        // The conversation's keys moved on meanwhile: caught up, sealed again, saved once more.
        if (!(err instanceof ApiError && err.status === 409 && sealed)) throw err
        await useE2eeStore.getState().syncConversation(channelId)
        sealed = await seal()
        return save(sealed)
      })
      // (fix round 1, C3: an encrypted edit is drawn once this device's replay memory has kept it)
      if (sealed) await useE2eeStore.getState().remember(message.id, message.editedAt, content, files, sealed.opening, undefined, { ...sealed.replay, channelId })
      get().applyEdit(message)
      return true
    },

    remove: async (serverId, channelId, id, parentId) => {
      await api.delete(`${channelBase(serverId, channelId)}/messages/${id}`)
      get().applyDelete(channelId, id, parentId)
    },

    loadThread: async (serverId, channelId, parentId, newest) => {
      const { parent, replies, earlier, following, followWhy } = await api.get<ThreadAnswer>(
        `/api/servers/${serverId}/channels/${channelId}/messages/${parentId}/thread${newest ? `?replies=${newest}` : ''}`)
      // A part of it never undoes a whole one loaded already (or on its way back first)
      set((s) => ({
        threadParents: { ...s.threadParents, [parentId]: parent }, threadFollow: { ...s.threadFollow, [parentId]: { following, why: followWhy } },
        threadEarlier: { ...s.threadEarlier, [parentId]: !newest ? 0 : s.threadEarlier[parentId] === 0 ? 0 : earlier ?? 0 },
      }))
      update(threadKey(parentId), (list) => merge(list, replies))
    },

    loadEarlierReplies: async (serverId, channelId, parentId, count) => {
      const first = (get().messages[threadKey(parentId)] ?? []).find((m) => !m.pending && !m.failed)
      if (!get().threadEarlier[parentId] || !first) return
      const { parent, replies, earlier } = await api.get<ThreadAnswer>(
        `/api/servers/${serverId}/channels/${channelId}/messages/${parentId}/thread?replies=${count}&before=${first.id}`)
      set((s) => ({ threadParents: { ...s.threadParents, [parentId]: parent }, threadEarlier: { ...s.threadEarlier, [parentId]: s.threadEarlier[parentId] === 0 ? 0 : earlier ?? 0 } }))
      update(threadKey(parentId), (list) => merge(list, replies))
    },

    follow: async (serverId, channelId, parentId, following) => {
      const before = get().threadFollow[parentId]
      set((s) => ({ threadFollow: { ...s.threadFollow, [parentId]: { following, why: following ? 'chose' : null } } }))
      try {
        await api.put(`/api/servers/${serverId}/channels/${channelId}/messages/${parentId}/thread/follow`, { following })
      } catch (err) {
        set((s) => ({ threadFollow: { ...s.threadFollow, [parentId]: before } }))
        throw err
      }
    },

    // thread:updated: the count and latest reply on the parent, and the
    // unseen dot for those taking part (unless it's open, or it was you).
    applyThread: ({ channelId, parentId, replyCount, lastReplyAt, lastAuthorId, participantIds }, me, openThreadId) => {
      const unseen = !!me && participantIds.includes(me) && lastAuthorId !== null && lastAuthorId !== me && openThreadId !== parentId
      update(channelId, (list) => list.flatMap((m) => {
        if (m.id !== parentId) return [m]
        // A deleted parent whose last reply went: gone for good.
        if (m.deleted && replyCount === 0) return []
        return [{ ...m, replyCount, lastReplyAt, threadUnread: unseen || (m.threadUnread && openThreadId !== parentId) }]
      }))
      const held = get().threadFollow[parentId]
      const next = followAfterReply(held, lastAuthorId, participantIds, me)
      if (next !== held && next) set((s) => ({ threadFollow: { ...s.threadFollow, [parentId]: next } }))
    },

    markThreadSeen: (serverId, channelId, parentId) => {
      update(channelId, (list) => list.map((m) => (m.id === parentId ? { ...m, threadUnread: false } : m)))
      void api.post(`/api/servers/${serverId}/channels/${channelId}/messages/${parentId}/thread/read`)
        .then(() => { useFollowedThreadsStore.getState().refreshHome(); useFollowedThreadsStore.getState().loadSoon(serverId) }).catch(() => {})
    },

    applyPin: ({ id, channelId, pinnedAt, repliesLocked }) => {
      update(channelId, (list) => list.map((m) => (m.id === id ? { ...m, pinnedAt, repliesLocked } : m)))
      const parent = get().threadParents[id]
      if (parent) set((s) => ({ threadParents: { ...s.threadParents, [id]: { ...parent, pinnedAt, repliesLocked } } }))
      get().bumpPins(channelId)
    },

    applyReaction: ({ messageId, channelId, parentId, emoji, userId, added, count }, me) => {
      const change = (m: ChatMessage): ChatMessage => {
        if (m.id !== messageId) return m
        const list = m.reactions ?? []
        const at = list.findIndex((r) => r.emoji === emoji)
        const was = at === -1 ? { emoji, count: 0, me: false } : list[at]
        const next = { emoji, count, me: userId === me ? added : was.me }
        const reactions = count === 0 ? list.filter((r) => r.emoji !== emoji) : at === -1 ? [...list, next] : list.map((r, i) => (i === at ? next : r))
        return { ...m, reactions }
      }
      update(parentId ? threadKey(parentId) : channelId, (list) => list.map(change))
      if (!parentId) setAside(channelId, (list) => list.map(change))
      const parent = get().threadParents[messageId]
      if (parent) set((s) => ({ threadParents: { ...s.threadParents, [messageId]: change(parent) } }))
    },

    hidePreviews: ({ id, channelId, parentId }) => {
      update(parentId ? threadKey(parentId) : channelId, (list) => list.map((m) => (m.id === id ? { ...m, previewsHidden: true } : m)))
      const parent = get().threadParents[id]
      if (parent) set((s) => ({ threadParents: { ...s.threadParents, [id]: { ...parent, previewsHidden: true } } }))
    },

    react: async (message, picked, add) => {
      recordAction('react')
      // A refused reaction is put back, and says why (0.10.0 react-toast): here, once, whichever way it went (plain or
      // sealed, on or off, the ENCRYPTED_ONLY retry included), as a toast; the call sites keep letting it go
      try {
        await reactOnce(message, picked, add)
      } catch (err) {
        const words = reactionRefusal(err, add)
        if (words) useVoiceStore.getState().say(words, { refused: true })
        throw err
      }
    },

    endVoiceInvites: (voiceChannelId, endedAt) => set((s) => {
      const messages = { ...s.messages }
      for (const [id, list] of Object.entries(messages)) {
        if (!list.some((m) => m.voiceInvite?.channelId === voiceChannelId && !m.voiceInvite.endedAt)) continue
        messages[id] = list.map((m) => (m.voiceInvite?.channelId === voiceChannelId && !m.voiceInvite.endedAt ? { ...m, voiceInvite: { ...m.voiceInvite, endedAt } } : m))
      }
      return { messages }
    }),

    pinsVersion: {},
    bumpPins: (channelId) => set((s) => ({ pinsVersion: { ...s.pinsVersion, [channelId]: (s.pinsVersion[channelId] ?? 0) + 1 } })),

    // A message to show (a search result or a pin, 0.7.0): if it isn't
    // loaded, the messages around it replace what's shown, however old.
    reveal: async (serverId, channelId, messageId) => {
      if ((get().messages[channelId] ?? []).some((m) => m.id === messageId)) return true
      const page = await api.get<Page>(historyUrl(serverId, channelId, { around: messageId })).catch(() => null)
      if (!page || !page.messages.some((m) => m.id === messageId)) return false
      set((s) => ({
        // (at the present already: what was set aside goes in; in the past, it comes again with the pages after it)
        messages: { ...s.messages, [channelId]: page.hasNewer ? page.messages : withAside([], page.messages, s.aside[channelId]) },
        hasMore: { ...s.hasMore, [channelId]: page.hasMore },
        hasNewer: { ...s.hasNewer, [channelId]: !!page.hasNewer },
        cut: { ...s.cut, [channelId]: {} },
        aside: { ...s.aside, [channelId]: [] },
      }))
      return true
    },

    reset: () => { drawnIn.clear(); set({ messages: {}, threadParents: {}, threadEarlier: {}, openThread: null, hasMore: {}, cut: {}, aside: {}, breaks: {}, loadingOlder: {}, hasNewer: {}, pinsVersion: {} }) },
  }
})
