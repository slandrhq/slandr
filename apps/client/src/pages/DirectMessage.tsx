import { liveStatus, tk } from '@slandr/shared'
import { StatusLine } from '../components/people/CustomStatus'
import { PollCard } from '../components/chat/Poll'
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, ApiError, inBackground } from '../lib/api'
import { markRead, markUnread } from '../lib/readState'
import { fitHeight } from '../lib/autoGrow'
import { EditBar, NO_FILES, NotSaved, afterOrder, saveFiles, useEditPictures } from '../components/chat/EditPictures'
import type { ChatMessage, ShownReaction } from '../lib/types'
import { AppShell } from '../components/layout/AppShell'
import { DmSidebar, GroupAvatar } from '../components/chat/DmList'
import { PanelClose, useSidePanel, useSideSlot } from '../components/layout/SidePanel'
import { usePeopleWidth } from '../components/layout/Resizable'
import { CallBanner } from '../components/voice/CallBanner'
import { VoiceInviteCard } from '../components/voice/VoiceInviteCard'
import { Composer } from '../components/chat/Composer'
import { NewMessageDialog } from '../components/dialogs/NewMessageDialog'
import { Avatar } from '../components/ui/Avatar'
import { BackChevron } from '../components/ui/BackChevron'
import { FitText, type FitStep } from '../components/ui/FitText'
import { Modal, dangerButton, reachPill, reachPillEdged, reachSmallEdged, secondaryButton } from '../components/ui/Modal'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { useChannelSubscription } from '../hooks/useChannelSubscription'
import { useAuthStore } from '../stores/authStore'
import { useDmStore, type DmPerson } from '../stores/dmStore'
import { useFriendStore } from '../stores/friendStore'
import { eventText, groupTitle } from '../lib/groups'
import { presenceLine, usePresence, usePresenceStore } from '../stores/presenceStore'
import { DASHBOARD, GROUP_MAX } from '@slandr/shared'
import { drawnIn, useMessageStore } from '../stores/messageStore'
import { useDmSendGate } from '../lib/e2ee/sendGate'
import { rangeKey } from '../lib/e2ee/gaps'
import { useMessageWindow } from '../lib/messageWindow'
import { useDesktop, useTouch } from '../lib/media'
import { Sheet } from '../components/ui/Sheet'
import { SheetAction } from '../components/layout/PhoneSettings'
import { MESSAGE_ICONS, toolsAfterEdit } from '../components/chat/MessageList'
import { ContextMenu, atPointer, useContextMenu, type MenuAt } from '../components/ui/ContextMenu'
import { ReactionPickerAt, messageMenu, type MessageActions } from '../components/chat/messageMenu'
import { PersonMenu, type PersonTarget } from '../components/people/PersonMenu'
import { RenameGroupDialog } from '../components/chat/RenameGroupDialog'
import { BoneRows, Bones } from '../components/ui/Bones'
import { RichText } from '../components/chat/RichText'
import { Reactions } from '../components/chat/Reactions'
import { MessageTools, TOOL_ICONS } from '../components/chat/MessageTools'
import { focusMessage, useMessageKeys } from '../lib/messageKeys'
import { Attachments } from '../components/chat/Attachments'
import { LinkPreviews } from '../components/chat/LinkPreviews'
import { EmojiPicker } from '../components/chat/EmojiPicker'
import { gifOf, useKlipyOn } from '../stores/gifStore'
import { MessageGif } from '../components/chat/MessageGif'
import { markdownToPlain } from '@slandr/shared'
import type { Member } from '../lib/types'
import { clockTime, dateTimeWords, dayOf, shortDate, useTimeZone, useToday } from '../lib/clock'
import { DayDivider } from '../components/chat/DayDivider'
import { MessageTime } from '../components/chat/MessageTime'

// The quick reactions on a message (3.17)
const QUICK: [string, string][] = [['👍', tk('thumbs up')], ['❤️', tk('red heart')], ['😂', tk('face with tears of joy')], ['🎉', tk('party popper')]]

// Direct messages have no member list to name mentions from.
const NO_MEMBERS = new Map<string, Member>()
// The conversation's name in its header (0.9.16): 22 px, 20, the bar compact at 20 (a phone's), then 18, then the ellipsis
const dmName: FitStep[] = [{ size: 22 }, { size: 20 }, { size: 20, compact: true }, { size: 18, compact: true }]
import { useServerStore } from '../stores/serverStore'
import NotFoundPage from './NotFound'
import { useTitle } from '../lib/title'
import { ReportDialog } from '../components/dialogs/ReportDialog'
import { ForwardBlock, ForwardDialog } from '../components/chat/Forwarded'
import { SealedAttachments } from '../components/e2ee/SealedAttachments'
import { sealedUploads, type SealedFile } from '../lib/e2ee/files'
import { EncryptionControl } from '../components/e2ee/EncryptionControl'
import { useProblemReport } from '../components/ProblemReportDialog'
import { plainKey, useE2eeStore, type SealedPoll } from '../stores/e2eeStore'
import { SealedPollCard } from '../components/e2ee/SealedPoll'
import { NotShown, SealedPlaceholder } from '../components/e2ee/NotShown'
import { CallBar, CallButtons, CallLineRow, callRefusal } from '../components/chat/DmCall'

const EMPTY: ChatMessage[] = []
const time = clockTime
// A new day's line in a conversation (components/chat/DayDivider): the bubbles' own spacing around it
const DAY_LINE = 'px-1 py-2'

/** /dms/:channelId (2.3): your conversations on the left, this one on the right. */
export default function DirectMessage() {
  const { t } = useTranslation()
  const { channelId = '' } = useParams()
  // Drawn again when the time zone moves, and at midnight for the days' names (lib/clock)
  useToday()
  const me = useAuthStore((s) => s.user)!
  const loadDms = useDmStore((s) => s.load)
  const [person, setPerson] = useState<DmPerson | null>(null)
  // A group (2.8): everyone in it, you included
  const [group, setGroup] = useState<GroupInfo | null>(null)
  const [peopleOpen, setPeopleOpen] = useState(false)
  const slot = useSideSlot()
  const version = useDmStore((s) => s.version)
  const navigate = useNavigate()
  const [missing, setMissing] = useState(false)
  // In a DM, whether they take calls from you (0.9.18): null when they do, else why the call buttons are off
  const [ring, setRing] = useState<'friends' | 'nobody' | 'blocked' | null>(null)
  const status = useChannelSubscription('', channelId)
  const setActiveChannel = useServerStore((s) => s.setActiveChannel)
  // Their presence as the list knows it (live).
  const listed = useDmStore((s) => s.conversations?.find((c) => c.channelId === channelId)?.person)

  useEffect(() => { inBackground(loadDms()) }, [loadDms])
  useEffect(() => {
    setPerson(null)
    setGroup(null)
    setMissing(false)
  }, [channelId])
  // Again when a group changes (renamed, people added or removed). Taken out
  // of it, or it's gone: back Home.
  useEffect(() => {
    api.get<{ person: DmPerson | null; group: GroupInfo | null; ring?: 'friends' | 'nobody' | 'blocked' | null }>(`/api/dms/${channelId}`)
      .then((r) => { setPerson(r.person); setGroup(r.group); setRing(r.ring ?? null) })
      .catch(() => { if (version > 0) navigate('/home', { replace: true }); else setMissing(true) })
  }, [channelId, version, navigate])
  // On screen means read, as in a channel.
  useEffect(() => {
    setActiveChannel({ serverId: '', channelId })
    markRead('', channelId)
    const onVisible = () => document.visibilityState === 'visible' && markRead('', channelId)
    document.addEventListener('visibilitychange', onVisible)
    return () => { document.removeEventListener('visibilitychange', onVisible); setActiveChannel(null) }
  }, [channelId, setActiveChannel])
  // Opened on purpose (0.9.18): one you closed is listed again. Asked as the page opens, not when it comes back into
  // view (a tab left on it mustn't undo a close made on the phone), and only when the list says it's closed or isn't in yet.
  useEffect(() => {
    const list = useDmStore.getState().conversations
    if (!list || list.find((c) => c.channelId === channelId)?.closedAt) inBackground(useDmStore.getState().reopen(channelId))
  }, [channelId])
  // Closed here while on screen (0.9.18): back to the list of conversations, where it no longer is.
  const closedHere = useDmStore((s) => s.closedHere === channelId)
  useEffect(() => {
    if (!closedHere) return
    useDmStore.setState({ closedHere: null })
    navigate('/dms', { replace: true })
  }, [closedHere, navigate])

  const who = listed ?? person
  // Encryption (0.9.2): what the list says, then what this device finds for itself.
  const listedEncryption = useDmStore((s) => s.conversations?.find((c) => c.channelId === channelId)?.encryption)
  const conversation = useE2eeStore((s) => s.conversations[channelId])
  const encrypted = (conversation?.encryption ?? listedEncryption) === 'on'
  // What is typed here and not sent (lib/drafts.ts) is written to this device only once the conversation is known not
  // to be encrypted. In an encrypted one, or one waiting to be, it is remembered for this visit only: storage would
  // hold it in the clear. Until the list or this device has said which it is, it waits in memory.
  const encryptionNow = conversation?.encryption ?? listedEncryption
  // (0.10.0 E3-4 fix round 5: the box's lock, and where a draft is kept, come from the send gate, lib/e2ee/sendGate.ts, which
  // every path that sends here asks: held until this tab has had the instance's answer about the conversation, and then by
  // its state, with the reasons the box gave before)
  const { locked: composerLock, draftIn } = useDmSendGate(channelId)
  const presence = usePresence(who?.id, who ?? undefined)
  const others = group?.people.filter((p) => p.id !== me.id) ?? []
  const title = group ? groupTitle({ name: group.name, people: others }) : who?.name
  const onlineCount = usePresenceCount(group?.people ?? [])
  useTitle(title, group ? t('Group') : t('Direct message'))
  // The other person's menu on the conversation's head (0.9.18, board 18.30)
  const heads = useContextMenu<PersonTarget>()
  // Its people by id, for the call's bar (0.9.18)
  const callPeople = useMemo(() => new Map([...(group?.people ?? (who ? [who] : [])), { id: me.id, name: me.name, image: me.image ?? null }].map((p) => [p.id, p])), [group, who, me])
  if (missing) return <NotFoundPage />

  return (
    <AppShell bare>
      <DmSidebar me={me.id} />
      <div className="chat-frame relative flex min-w-0 flex-1 flex-col" data-ground="chat" data-bubbles="">
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* The name shrinks before it's cut (0.9.16): 22 px, 20, then on a phone the bar compacts (its buttons 40 px wide, the gaps halved), then 18, then the ellipsis */}
        <div ref={slot.head} className="chat-head fit-bar cast-down-phone flex h-16 shrink-0 items-center gap-2 px-1 compact:gap-1 md:h-[88px] md:gap-3.5 md:border-b md:border-line md:px-6">
          <Link to="/home" aria-label={t('Back to {{page}}', { page: t(DASHBOARD) })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink hover:bg-hover compact:w-10 md:hidden">
            <BackChevron size={22} />
          </Link>
          {group ? <GroupAvatar group={{ ...group, people: others, count: group.people.length }} size={44} />
            : who && (
              // Their picture opens their menu: a click, a right click, or Shift+F10 with the keyboard on it (0.9.18)
              <button type="button" aria-label={t('{{name}}: menu', { name: who.name })} aria-haspopup="menu" className="flex shrink-0 rounded-avatar"
                onClick={(e) => heads.open({ id: who.id, name: who.name, image: who.image }, atPointer(e))} {...heads.bind({ id: who.id, name: who.name, image: who.image })}>
                <Avatar id={who.id} name={who.name} image={who.image} size={40} online={who.online} />
              </button>
            )}
          <div className="min-w-0 flex-1" {...(!group && who ? heads.bind({ id: who.id, name: who.name, image: who.image }) : {})}>
            <div className="flex items-center gap-1">
              <FitText as="h1" text={title ?? '…'} own={!!title} steps={dmName} className="font-display font-semibold tracking-tight" />
              {group && group.ownerId === me.id && <RenameGroup channelId={channelId} name={group.name} />}
            </div>
            <p className="fit-sub truncate text-[13px] text-muted compact:text-[12px]">{group ? t('{{people}} people · {{online}} online', { people: group.people.length, online: onlineCount }) : who ? presenceLine(presence) : ''}
              {!group && who && presence.status !== 'offline' && liveStatus((who as DmPerson).customStatus) && <> · <StatusLine status={(who as DmPerson).customStatus} className="inline" /></>}</p>
          </div>
          <div className="head-tools flex shrink-0 items-center gap-2 compact:gap-1 md:gap-3.5">
            {/* Start a call and Start a video call (0.9.18, board 18.21), before the Encrypted chip; off with the reason when they don't take calls from you (18.23) */}
            {title && (group || who) && (
              <span className="flex items-center compact:gap-0 md:gap-1">
                <CallButtons channelId={channelId} reason={callRefusal({ ring: group ? null : ring, name: who?.name ?? '', bot: !group && !!(who as { bot?: boolean } | null)?.bot, encryption: encryptionNow, locked: composerLock })} />
              </span>
            )}
            <Link to={`/dms/${channelId}/search`} aria-label={t('Search this conversation')} title={t('Search this conversation')}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink hover:bg-hover compact:w-10">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            </Link>
            {group && (
              <button aria-label={t('People in this group')} aria-pressed={peopleOpen} onClick={() => setPeopleOpen(!peopleOpen)}
                className={`flex h-11 shrink-0 items-center gap-2 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover compact:px-2.5 ${peopleOpen ? 'bg-selected' : ''}`}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.6 4 6" /></svg>
                {group.people.length}
              </button>
            )}
          </div>
        </div>
        {/* A call here (0.9.18, board 18.21): Join while it runs, Calling… while it rings, Open the call while you're in it */}
        {title && <CallBar channelId={channelId} title={title} group={!!group} people={callPeople} />}
        <CallBanner />
        <div ref={slot.body} className="flex min-h-0 flex-1 flex-col">
        <Bubbles channelId={channelId} me={me.id} person={group ? null : who} group={group} ready={status === 'ready'} />
        <div className="chat-clear shrink-0">
        <SealedError channelId={channelId} />
        <KeyNote channelId={channelId} />
        <StuckNote channelId={channelId} />
        {/* key: a new box for each conversation, as each channel has its own (Channel.tsx keys its view). Without it
            the box was the same one from person to person, and what was typed to one stood in the next one's box. */}
        {/* An encrypted conversation (1.0.0): encrypted messages aren't in this version, so its notice stands in the box's place.
            In a group its starter continues it, or anyone in it once the starter isn't (gone, deactivated, left; fix round 1, S-1) */}
        {title && (group || who) && encrypted && <EncryptionControl channelId={channelId} name={title} group={!!group} mayFlip={!group || group.ownerId === me.id || !group.people.some((p) => p.id === group.ownerId)}
          starter={group ? group.people.find((p) => p.id === group.ownerId)?.name : undefined} />}
        {title && (group || who) && !encrypted && <Composer key={channelId} serverId="" channelId={channelId} channelName={title} disabled={status !== 'ready'} dmName={title} locked={composerLock} textOnly={encrypted} draftIn={draftIn}
          dmPeople={group ? Object.fromEntries(group.people.map((p) => [p.id, p.name])) : undefined} />}
        </div>
        </div>
      </main>
      {heads.menu && <PersonMenu person={heads.menu.target} serverId={null} at={heads.menu.at} sheet={heads.menu.sheet} onClose={heads.close} />}
      <div className="side-slot" style={{ top: slot.top }}>
      {group && peopleOpen && <GroupPeople channelId={channelId} group={group} me={me.id} onClose={() => setPeopleOpen(false)} />}
      </div>
      </div>
    </AppShell>
  )
}

type Opened = ChatMessage & { locked?: boolean | 'refused'; sealedFiles?: SealedFile[]; notShown?: 'newer' | 'broken'; sealedPollOf?: SealedPoll }
/** Nothing of it to act on: no key for it here, or (0.9.18) it can't be shown */
const unreadable = (m: Opened) => !!m.locked || !!m.notShown

/** A message's reactions with the sealed ones counted in (0.9.18): what the server holds from before, and what the devices count. */
type PersonOf = (id: string) => { id: string; name: string; image?: string | null } | undefined
function withSealed(server: ShownReaction[] | undefined, sealed: Map<string, Set<string>> | undefined, me: string, personOf: PersonOf, gone: string): ShownReaction[] | undefined {
  if (!sealed?.size) return server
  const out = (server ?? []).map((r) => ({ ...r }))
  for (const [emoji, who] of sealed) {
    if (!who.size) continue
    const at = out.findIndex((r) => r.emoji === emoji)
    const sealedWho = [...who].map((id) => { const p = personOf(id); return { id, name: p?.name ?? gone, image: p?.image ?? null } })
    if (at === -1) out.push({ emoji, count: who.size, me: who.has(me), sealedWho })
    else out[at] = { ...out[at], count: out[at].count + who.size, me: out[at].me || who.has(me), sealedWho, serverCount: out[at].count }
  }
  return out
}
const reactionsKey = (r: ShownReaction[] | undefined) => (r ?? []).map((x) => `${x.emoji}:${x.count}:${x.me ? 1 : 0}:${x.sealedWho?.map((p) => `${p.id}/${p.name}`).join(',') ?? ''}`).join('|')

/**
 * Messages with the encrypted ones opened: their text once this device has read it, `locked` when it has no key for one.
 * Each opened message is made once for what it was opened with (0.9.18): opening a new one leaves the others the same
 * objects, so their bubbles aren't drawn again for it (an encrypted conversation drew every bubble for each message).
 * With 0.9.18's format: a sealed poll, a message this version can't show (`notShown`), and the sealed reactions the
 * devices count, put with the server's.
 */
function useOpened(messages: ChatMessage[], channelId: string, me: string, personOf: PersonOf): Opened[] {
  // Someone who reacted and is no longer here: named by the app, in its language
  const { t } = useTranslation()
  const gone = t('Someone no longer here')
  const whose = useRef(personOf)
  whose.current = personOf
  const plain = useE2eeStore((s) => s.plain)
  const files = useE2eeStore((s) => s.files)
  const notShown = useE2eeStore((s) => s.notShown)
  const polls = useE2eeStore((s) => s.polls)
  const tally = useE2eeStore((s) => s.tallies[channelId])
  const keysVersion = useE2eeStore((s) => s.keysVersion)
  // Epochs whose saved key didn't open as this conversation's (0.10.0 E2-4): their messages say so
  const refused = useE2eeStore((s) => s.conversations[channelId]?.refused)
  const open = useE2eeStore((s) => s.open)
  useEffect(() => { open(messages) }, [messages, keysVersion, open])
  // The sealed events from the oldest message loaded on: a reaction or a vote is always newer than what it's about
  const encryptedHere = useE2eeStore((s) => s.conversations[channelId]?.encryption)
  const oldest = messages.find((m) => !m.pending)?.createdAt
  const anySealed = messages.some((m) => m.e2eeEpoch)
  useEffect(() => {
    if (oldest && (encryptedHere === 'on' || anySealed)) void useE2eeStore.getState().loadSealed(channelId, oldest)
  }, [channelId, oldest, encryptedHere, anySealed, keysVersion])
  type Made = { text: string | null | undefined; files: SealedFile[] | undefined; reactions: string; poll: SealedPoll | undefined; notShown: string | undefined; locked: Opened['locked']; opened: Opened }
  const made = useRef(new Map<ChatMessage, Made>())
  return useMemo(() => {
    const next = new Map<ChatMessage, Made>()
    const out = messages.map((m): Opened => {
      const reactions = withSealed(m.reactions, tally?.reactions.get(m.id), me, whose.current, gone)
      const rKey = reactionsKey(reactions)
      if (!m.e2eeEpoch) {
        // On its way out: the files this device just sealed are shown as what they are; a poll being sealed, as the poll.
        const mine = m.attachments?.some((a) => a.encrypted) ? m.attachments.flatMap((a) => sealedUploads.get(a.id) ?? []) : []
        if (!mine.length && reactions === m.reactions && !m.sealedPoll) return m
        const was = made.current.get(m)
        const opened = was && was.reactions === rKey ? was.opened : { ...m, reactions, ...(mine.length && { sealedFiles: mine }), ...(m.sealedPoll && { sealedPollOf: m.sealedPoll }) }
        next.set(m, { text: undefined, files: undefined, reactions: rKey, poll: m.sealedPoll, notShown: undefined, locked: undefined, opened })
        return opened
      }
      const key = plainKey(m)
      // (an older edit than one this device has shown: the server handing an edit back, not shown, 0.9.18)
      const text = plain[key], sealed = files[key], poll = polls[m.id], why = notShown[key] ?? (useE2eeStore.getState().rolledBack(m) ? 'broken' : undefined)
      const locked = text !== null ? undefined : refused?.includes(m.e2eeEpoch) ? 'refused' as const : true
      const was = made.current.get(m)
      const opened = was && was.text === text && was.files === sealed && was.reactions === rKey && was.poll === poll && was.notShown === why && was.locked === locked ? was.opened
        : why ? { ...m, content: '', notShown: why, reactions }
        : text === undefined ? { ...m, content: '', reactions } : text === null ? { ...m, content: '', locked, reactions }
        : { ...m, content: text, sealedFiles: sealed, reactions, ...(poll && { sealedPollOf: poll }) }
      next.set(m, { text, files: sealed, reactions: rKey, poll, notShown: why, locked, opened })
      return opened
    })
    made.current = next
    return out
  }, [messages, plain, files, notShown, polls, tally, me, gone, refused])
}

/** What a bubble does, from the conversation it's in: one object for the conversation's life, its contents the latest (memo'd bubbles keep it) */
interface BubbleActs {
  setEditing: (e: { id: string; text: string } | null) => void
  setForwarding: (m: ChatMessage) => void
  setReporting: (m: ChatMessage) => void
  setDeleting: (m: ChatMessage) => void
  setActing: (m: Opened) => void
  copyLink: (id: string) => void
  retry: (key: string, nonce: string) => void
  // Written under the lock and not sendable sealed now (0.10.0): its sender's choice
  sendUnsealed: (key: string, nonce: string) => void
  discard: (key: string, nonce: string) => void
  edit: (serverId: string, channelId: string, id: string, content: string) => Promise<boolean>
  menuBind: (m: Opened) => Record<string, unknown>
  personBind: (p: PersonTarget) => Record<string, unknown>
  // Someone in the conversation by id (0.9.18: a sealed poll's voters and maker)
  personOf: PersonOf
}

/**
 * One bubble and its row (0.9.18): drawn again only when what it shows changes (its message, its place in a run, its edit,
 * its flash), not for every message that arrives in the conversation.
 */
/**
 * A message's Edit in a conversation: its words, and (0.10.2) a plain conversation's pictures, their alt text and order,
 * as a channel's Edit has them. A touch screen's Cancel and Save sit where the reply box was (board 18.50).
 */
function DmEdit({ m, channelId, text, setText, edit, touch, encryptedHere, done }: {
  m: Opened; channelId: string; text: string; setText: (text: string) => void
  edit: (serverId: string, channelId: string, id: string, content: string) => Promise<boolean>; touch: boolean
  // The conversation is encrypted, or waiting to be, or not yet known not to be
  encryptedHere: boolean; done: () => void
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A sealed message's files are sealed: nothing of theirs is changed here. Nor in an encrypted conversation, its plain
  // messages from before included (board 18.53: no strip, no alt text; the server refuses their order, fix round 1, S1)
  const files = encryptedHere || m.e2eeEpoch || m.sealedFiles ? NO_FILES : m.attachments ?? NO_FILES
  const cancel = () => { const back = toolsAfterEdit(); done(); back() }
  const pics = useEditPictures({ files, sensitive: m.sensitive, gallery: false, touch, busy, onEnter: () => void save(), onEscape: cancel, onChange: () => setError('') })
  const save = async () => {
    const words = text.trim()
    if (busy || (!words && m.content)) return
    const { alts, order } = pics.changes()
    const back = toolsAfterEdit()
    // Only the words, as before
    if (!order && !Object.keys(alts).length) { if (await edit('', channelId, m.id, words)) { done(); back() } return }
    setBusy(true)
    try {
      const it = { id: m.id, channelId, parentId: m.parentId ?? null, sensitive: m.sensitive }
      if (order) await saveFiles(it, order, {})
      let declined = false
      await afterOrder(!!order, async () => {
        // (Not sent unsealed, as asked: the words stay in the box; with the order saved, the alert says so)
        if (words !== m.content && !(await edit('', channelId, m.id, words))) { declined = true; if (order) throw new Error('declined'); return }
        await saveFiles(it, null, alts)
      })
      if (declined) { setBusy(false); return }
      done(); back()
    } catch (err) {
      setError(err instanceof NotSaved ? err.message : t('Could not save the edit.'))
      pics.refused(err)
      setBusy(false)
    }
  }
  const errorLine = error && <p role="alert" className="px-2 pt-1 text-[13px] text-danger">{error}</p>
  return (
    <form data-edit-box="" onSubmit={(e) => { e.preventDefault(); void save() }}
      // The accent edge only while the keyboard is in it (0.9.18, 5d), as the channel's edit box has it; the edge otherwise
      className="rounded-18 border border-edge bg-surface p-2 focus-within:border-accent focus-within:outline focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-accent">
      <textarea aria-label={t('Edit message')} autoFocus rows={2} value={text} disabled={busy} onChange={(e) => { setText(e.target.value); setError('') }}
        ref={(el) => { if (el) fitHeight(el) }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() } if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }}
        className="block max-h-[min(50vh,26rem)] w-full resize-none bg-transparent px-2 text-[15px] outline-none" />
      {pics.view && <div className="px-1 pb-1">{pics.view}</div>}
      {touch ? <EditBar where={{ channelId, parentId: null }} busy={busy} error={errorLine} moveBar={pics.moveBar} onCancel={cancel} onSave={() => void save()} /> : (
        <>
          {errorLine}
          <div className="mt-1 flex justify-end gap-2 text-[13px]">
            <button type="button" onClick={cancel} className="rounded-pill px-3 py-1 hover:bg-hover">{t('Cancel')}</button>
            <button type="submit" disabled={busy || (!text.trim() && !!m.content)} className="rounded-pill bg-accent px-3 py-1 font-semibold text-on-accent">{busy ? t('Saving…') : t('Save')}</button>
          </div>
        </>
      )}
    </form>
  )
}

const Bubble = memo(function Bubble({ m, me, channelId, group, person, sender, newDay, lastOfRun, firstOfRun, posinset, setsize, editing, flash, copied, touch, encryptedHere, act }: {
  m: Opened; me: string; channelId: string; group: boolean; person: DmPerson | null; sender: { id: string; name: string; image?: string | null } | null | undefined
  newDay: boolean; lastOfRun: boolean; firstOfRun: boolean; posinset: number; setsize: number
  // Its edit's words while it's being edited
  editing: string | null
  flash: boolean; copied: boolean; touch: boolean; encryptedHere: boolean
  // (whether the page is a computer's: a menu's bind differs, so the bubble is drawn again with it)
  desktop: boolean
  // (today's number and the time zone: its day line and its time are drawn again at midnight and when the zone moves)
  today: number
  zone: string
  act: RefObject<BubbleActs>
}) {
  const { t } = useTranslation()
  const klipyOn = useKlipyOn()
  const a = act.current!
  const mine = m.authorId === me
  const { setEditing, setForwarding, setReporting, setDeleting, setActing, copyLink, retry, sendUnsealed, discard, edit } = a
  return (
            <div id={`message-${m.id}`} data-row={m.id}>
              {newDay && <DayDivider when={m.createdAt} className={DAY_LINE} />}
              {/* Its place among what's loaded (0.9.18), and -1 for the size while there's more to load: only some are drawn */}
              <div data-message={m.id} tabIndex={-1} role="article" aria-label={mine ? t('You') : m.author?.name ?? t('Deleted User')} aria-describedby={`says-${m.id}`}
                aria-posinset={posinset} aria-setsize={setsize}
                {...(!m.pending && !m.failed && !m.voiceInvite && editing === null ? a.menuBind(m) : {})} className={`chat-bubbles group relative flex gap-3 rounded-20 ${mine ? 'justify-end' : 'justify-start'} ${lastOfRun ? 'mb-3.5' : 'mb-1'}`}>
                {!mine && (
                  <span className={`w-8 shrink-0 ${lastOfRun ? 'self-end mb-5' : ''}`}>
                    {lastOfRun && sender && <span className="flex" {...a.personBind({ id: sender.id, name: sender.name, image: sender.image ?? null })}><Avatar id={sender.id} name={sender.name} image={sender.image} size={32} /></span>}
                  </span>
                )}
                <div id={`says-${m.id}`} onClick={touch && !m.pending && !m.failed && editing === null ? () => setActing(m) : undefined}
                  className={`chat-bubble ${mine ? '' : 'chat-bubble-theirs'} relative max-w-[78%] shrink-0 rounded-20 md:max-w-[70%] transition-shadow duration-700 ${m.pending ? 'opacity-60' : ''} ${flash ? 'shadow-[0_0_0_4px_rgb(var(--mark))]' : ''}`}>
                  {group && !mine && firstOfRun && <div className="mb-1 ml-1 text-[13px] font-semibold text-ink-soft" {...(m.author && m.authorId ? a.personBind({ id: m.authorId, name: m.author.name, image: m.author.image ?? null }) : {})}>{m.author?.name ?? t('Deleted User')}</div>}
                  {editing !== null ? (
                    <DmEdit m={m} channelId={channelId} text={editing} setText={(text) => setEditing({ id: m.id, text })} edit={edit} touch={touch} encryptedHere={encryptedHere} done={() => setEditing(null)} />
                  ) : m.voiceInvite ? (
                    <VoiceInviteCard invite={m.voiceInvite} title={mine ? (person?.name ? t('You invited {{name}} to voice', { name: person.name }) : t('You invited them to voice')) : m.author?.name ? t('{{name}} invited you to voice', { name: m.author.name }) : t('Someone invited you to voice')} />
                  ) : m.poll ? (
                    <div className={`flex min-w-0 ${mine ? 'justify-end' : ''}`}><PollCard poll={m.poll} canVote={!m.pending} /></div>
                  ) : m.sealedPollOf ? (
                    // A sealed poll (0.9.18): counted on each device, its maker's result once it ends
                    <div className={`flex min-w-0 ${mine ? 'justify-end' : ''}`}><SealedPollCard channelId={channelId} messageId={m.id} createdAt={m.createdAt} poll={m.sealedPollOf} pending={!!m.pending} personOf={a.personOf} /></div>
                  ) : m.notShown ? (
                    <NotShown why={m.notShown} />
                  ) : m.locked ? (
                    // An encrypted message (1.0.0): this version opens nothing sealed
                    <SealedPlaceholder />
                  ) : !m.content ? null : gifOf(m.content, klipyOn) ? (
                    <div className={`flex min-w-0 ${mine ? 'justify-end' : ''}`}><MessageGif {...gifOf(m.content, klipyOn)!} /></div>
                  ) : (
                    <div className={`chat-bubble-words min-w-0 px-4 py-3 text-[15px] ${mine
                      ? 'rounded-[18px_18px_4px_18px] bg-accent text-on-accent'
                      : 'rounded-[18px_18px_18px_4px] border border-line bg-surface text-ink'}`}>
                      <RichText content={m.content} refs={m.mentions} members={NO_MEMBERS} me={me} onAccent={mine}
                        trailing={m.editedAt && <span className={`ml-1.5 text-xs ${mine ? 'opacity-75' : 'text-muted'}`} title={t('Edited {{when}}', { when: dateTimeWords(m.editedAt) })}>{t('(edited)')}</span>} />
                    </div>
                  )}
                  {m.forward && <div className={`flex min-w-0 max-w-full ${mine ? 'justify-end' : ''}`}><div className="w-full max-w-[520px] text-left"><ForwardBlock message={m} serverId="" /></div></div>}
                  {m.e2eeEpoch || m.sealedFiles ? (m.sealedFiles?.length ? <div className={`flex min-w-0 max-w-full ${mine ? 'justify-end' : ''}`}><SealedAttachments files={m.sealedFiles} stored={m.attachments} caption={`${m.author?.name ?? t('Deleted User')} · ${time(m.createdAt)}`} /></div> : null) : m.attachments?.length && !m.forward ? <div className={`flex min-w-0 max-w-full ${mine ? 'justify-end' : ''}`}><Attachments files={m.attachments} caption={`${m.author?.name ?? t('Deleted User')} · ${time(m.createdAt)}`} messageId={m.id} sensitive={m.sensitive} by={m.author?.name ?? t('Someone')} mine={mine} /></div> : null}
                  {/* No previews of an encrypted message's links: asking for one would tell the instance the link. */}
                  {!m.e2eeEpoch && !encryptedHere && <div className={`flex min-w-0 max-w-full ${mine ? 'justify-end' : ''}`}><div className="w-full max-w-[520px]"><LinkPreviews message={m} /></div></div>}
                  <Reactions message={m} canReact align={mine ? 'end' : 'start'} />
                  {lastOfRun && !m.failed && <div className={`mt-1 text-xs text-muted ${mine ? 'text-right' : ''}`}><MessageTime when={m.createdAt}>{time(m.createdAt)}</MessageTime></div>}
                  {m.failed && (m.notSealed ? (
                    // The conversation isn't encrypted now, and this device didn't turn it off (0.10.0): not sent
                    // unencrypted without its sender saying so
                    <p className="mt-1 text-right text-[13px] text-danger" data-not-sealed="">
                      {t('Not sent: this conversation isn’t encrypted any more.')}{' '}
                      <button onClick={() => m.nonce && sendUnsealed(channelId, m.nonce)} className="font-semibold underline">{t('Send unencrypted')}</button>
                      {' · '}
                      <button onClick={() => m.nonce && discard(channelId, m.nonce)} className="font-semibold underline">{t('Delete')}</button>
                    </p>
                  ) : (
                    <p className="mt-1 text-right text-[13px] text-danger" {...(m.heldWhy && { 'data-held': '' })}>
                      {m.heldWhy ?? t('Not sent.')} <button onClick={() => m.nonce && retry(channelId, m.nonce)} className="font-semibold underline">{t('Retry')}</button>
                    </p>
                  ))}
                </div>
                {/* The toolbar in one step (0.9.13): a small bar beside the bubble, level with its first line, on the empty
                    side of the row. It takes no room: where the row is too narrow for both, it slides over the bubble's far end.
                    While a panel is open beside the chat it goes above the bubble instead (.chat-bubble-tools, index.css). */}
                {!touch && !m.pending && !m.failed && !m.voiceInvite && editing === null && (
                  <div className={`chat-bubble-tools ${group && !mine && firstOfRun ? 'chat-bubble-tools-named ' : ''}flex h-0 min-w-0 self-start ${mine ? 'order-first justify-start' : 'justify-end'}`}>
                    <MessageTools className={`relative shrink-0 ${group && !mine && firstOfRun ? 'mt-[31px]' : 'mt-[7px]'}`} message={m} canReact
                      label={mine ? t('Actions for your message') : m.author?.name ? t('Actions for the message from {{name}}', { name: m.author.name }) : t('Actions for the message from them')}
                      more={[
                        mine && !unreadable(m) && !m.sealedPollOf && { label: t('Edit'), name: t('Edit message'), icon: TOOL_ICONS.edit, run: () => setEditing({ id: m.id, text: m.content }) },
                        !unreadable(m) && !m.event && !m.sealedPollOf && { label: t('Forward'), name: t('Forward this message'), icon: TOOL_ICONS.forward, run: () => setForwarding(m) },
                        { label: copied ? t('Copied') : t('Copy link'), name: t('Copy a link to this message'), icon: TOOL_ICONS.link, run: () => copyLink(m.id), stay: true },
                        !m.event && { label: t('Mark unread'), name: t('Mark unread from this message'), icon: TOOL_ICONS.unread, run: () => void markUnread('', channelId, m.id).catch(() => {}) },
                        // An encrypted message is reported by a device that can read it: it sends what it read.
                        !mine && !!m.authorId && !m.event && !unreadable(m) && { label: t('Report'), name: m.author?.name ? t('Report message from {{name}}', { name: m.author.name }) : t('Report message from them'), icon: TOOL_ICONS.report, run: () => setReporting(m) },
                        mine && { label: t('Delete'), name: t('Delete message'), icon: TOOL_ICONS.trash, run: () => setDeleting(m), danger: true },
                      ]} />
                  </div>
                )}
              </div>
            </div>
  )
})

/** The conversation as chat bubbles (2.3): yours on the right, day dividers, the time under each run. */
export function Bubbles({ channelId, me, person, group, ready }: { channelId: string; me: string; person: DmPerson | null; group: GroupInfo | null; ready: boolean }) {
  const { t } = useTranslation()
  const people = new Map((group?.people ?? []).map((p) => [p.id, p]))
  // Someone you've blocked (2.10): their bubbles collapse in a group.
  const blocked = useFriendStore((s) => s.blocked)
  const [shown, setShown] = useState<Set<string>>(new Set())
  const sealedMessages = useMessageStore((s) => s.messages[channelId] ?? EMPTY)
  // Encrypted messages (0.9.2) are opened on this device; one it has no key for shows as locked.
  const myself = useAuthStore((s) => s.user)
  const personOf: PersonOf = (id) => people.get(id) ?? (person?.id === id ? person : myself?.id === id ? { id, name: myself.name, image: myself.image ?? null } : undefined)
  const messages = useOpened(sealedMessages, channelId, me, personOf)
  const gaps = useGaps(channelId, sealedMessages)
  // Also what this device is sending right now, before the server's copy says it's encrypted. No link previews in a
  // conversation that is encrypted, or not yet known not to be (0.9.18: the instance never learns a link was shared
  // there), the plain messages from before it was encrypted included. One waiting to be is plain in this version (1.0.0
  // fix round 1, N6): its messages go to the instance readable, so it has cards as an unencrypted one does.
  const encryptionHere = useE2eeStore((st) => st.conversations[channelId]?.encryption)
  const listedHere = useDmStore((st) => st.conversations?.find((c) => c.channelId === channelId)?.encryption)
  const knownHere = encryptionHere ?? listedHere
  const encryptedHere = knownHere !== 'off' && knownHere !== 'waiting'
  const hasMore = useMessageStore((s) => s.hasMore[channelId] ?? false)
  const loadOlder = useMessageStore((s) => s.loadOlder)
  const loadingOlder = useMessageStore((s) => s.loadingOlder[channelId] ?? false)
  // Newer messages not loaded (opened at a search result, or let go of by the store as older ones loaded, 0.9.18): they
  // load as the reader comes to the end
  const hasNewer = useMessageStore((s) => s.hasNewer[channelId] ?? false)
  const loadNewer = useMessageStore((s) => s.loadNewer)
  const cut = useMessageStore((s) => s.cut[channelId])
  const retry = useMessageStore((s) => s.retry)
  const sendUnsealed = useMessageStore((s) => s.sendUnsealed)
  const discard = useMessageStore((s) => s.discard)
  const edit = useMessageStore((s) => s.edit)
  const remove = useMessageStore((s) => s.remove)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [deleting, setDeleting] = useState<ChatMessage | null>(null)
  // Copy link (0.7.4): opens the message where it was.
  const [copied, setCopied] = useState<string | null>(null)
  const copyLink = (id: string) => {
    void navigator.clipboard?.writeText(`${location.origin}/dms/${channelId}?message=${id}`).then(() => {
      setCopied(id)
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000)
    })
  }
  const [reporting, setReporting] = useState<ChatMessage | null>(null)
  // Forwarding (0.9.11); out of an encrypted conversation this device sends the text itself
  const [forwarding, setForwarding] = useState<ChatMessage | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // The bubbles drawn (0.9.18, 5e; lib/messageWindow.ts): about 150 around the reader, as a channel's list draws its rows
  const win = useMessageWindow(messages, scroller, {
    key: channelId,
    onStart: cut?.older && hasMore && !loadingOlder ? () => void loadOlder('', channelId).catch(() => {}) : undefined,
    onEnd: hasNewer && !loadingOlder ? () => void loadNewer('', channelId).catch(() => {}) : undefined,
  })
  const winNow = useRef(win)
  winNow.current = win
  useEffect(() => { if (win.hi > win.lo) drawnIn.set(channelId, { from: messages[win.lo].id, to: messages[win.hi - 1].id }) })
  useEffect(() => () => { drawnIn.delete(channelId) }, [channelId])
  const atBottom = useRef(true)
  // How wide the list was when its watcher last ran: a scroll that comes with another width is People opening or
  // closing (keepPlace in SidePanel.tsx puts the reader's line back), not the reader
  const wide = useRef(0)
  // The list's height and offset when its watcher or the last scroll saw them (0.9.18, 5d): see onScroll
  const seen = useRef({ box: 0, top: 0 })
  // ?message= (an opened search result): page back to it, bring it into view, flash it.
  const [params, setParams] = useSearchParams()
  const focusId = params.get('message')
  const reveal = useMessageStore((s) => s.reveal)
  const [flash, setFlash] = useState<string | null>(null)
  // Touch screens: tap a bubble for its actions.
  const touch = useTouch()
  const [acting, setActing] = useState<Opened | null>(null)
  // The keyboard moves from bubble to bubble (0.9.13, lib/messageKeys.ts); Enter on one with no toolbar (touch) opens its sheet
  useMessageKeys(scroller, (id) => { const m = messages.find((x) => x.id === id); if (m && !m.pending && !m.failed && editing?.id !== m.id && (touch || !m.voiceInvite)) setActing(m) })
  const [picking, setPicking] = useState<ChatMessage | null>(null)
  const react = useMessageStore((s) => s.react)
  // Right click (0.9.18, board 18.29's seventh state): a bubble's menu, as a channel's message has it (DMs have no pins or threads)
  const menu = useContextMenu<Opened>()
  const personMenu = useContextMenu<PersonTarget>()
  const [pickerAt, setPickerAt] = useState<{ message: ChatMessage; at: MenuAt } | null>(null)
  const go = useNavigate()
  // What each bubble does (Bubble, memo'd): the latest, through one object
  const desktop = useDesktop()
  const today = useToday(), zone = useTimeZone()
  const acts = useRef<BubbleActs | null>(null)
  acts.current = { setEditing, setForwarding, setReporting, setDeleting, setActing, copyLink, retry, sendUnsealed, discard, edit, menuBind: (m) => menu.bind(m, { longPress: false }), personBind: (p) => personMenu.bind(p),
    personOf }
  const actionsFor = (m: Opened, at: MenuAt): MessageActions => {
    const mine = m.authorId === me
    return {
      react: !unreadable(m) ? { onReact: (e) => void react(m, e, true).catch(() => {}), onMore: () => setPickerAt({ message: m, at }) } : null,
      edit: mine && !unreadable(m) && !m.poll && !m.sealedPollOf ? () => setEditing({ id: m.id, text: m.content }) : null,
      forward: !unreadable(m) && !m.event && !m.voiceInvite && !m.sealedPollOf ? () => setForwarding(m) : null,
      copyText: !unreadable(m) && (m.content || m.forward?.content) ? markdownToPlain(m.content || m.forward?.content || '') : null,
      copyLink: () => copyLink(m.id),
      markUnread: !m.event ? () => void markUnread('', channelId, m.id).catch(() => {}) : null,
      // An encrypted message is reported by a device that can read it: it sends what it read.
      report: !mine && !!m.authorId && !m.event && !unreadable(m) ? () => setReporting(m) : null,
      remove: mine ? () => setDeleting(m) : null,
      go: (path) => go(path),
    }
  }
  useEffect(() => {
    if (!focusId || !ready) return
    let live = true
    void (async () => {
      const found = await reveal('', channelId, focusId)
      await new Promise((r) => requestAnimationFrame(r))
      if (!live) return
      // Loaded but not drawn: the bubbles around it are drawn first (and the list isn't held at its end meanwhile)
      atBottom.current = false
      winNow.current.around(focusId)
      let el = document.getElementById(`message-${focusId}`)
      for (let tries = 0; !el && found && tries < 30 && live; tries++) {
        await new Promise((r) => requestAnimationFrame(r))
        el = document.getElementById(`message-${focusId}`)
      }
      if (!live) return
      if (el) {
        el.scrollIntoView({ block: 'center' })
        atBottom.current = false
        if (scroller.current) winNow.current.noted(scroller.current)
        setFlash(focusId)
        if (!(document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement)) focusMessage(focusId, scroller.current)
        setTimeout(() => setFlash((f) => (f === focusId ? null : f)), 2400)
      }
      setParams({}, { replace: true })
    })()
    return () => { live = false }
  }, [focusId, ready, channelId, reveal, setParams])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const last = messages[messages.length - 1]
    if (atBottom.current || (last?.authorId === me && last.pending)) {
      // Your own message, sent while reading further up than the bubbles drawn: the newest are drawn, then gone to
      if (!win.atEnd) { atBottom.current = true; win.toEnd() }
      el.scrollTop = el.scrollHeight
    } else {
      // Bubbles drawn or let go above the reader (a page loaded, the window moved): the line they're on stays (0.9.18)
      win.keep(el)
    }
    seen.current = { box: el.clientHeight, top: el.scrollTop }
    win.noted(el)
  }, [messages, me, win.version]) // eslint-disable-line react-hooks/exhaustive-deps
  // The list gets shorter as the message box grows: stay at the bottom if that's where you were. And (0.9.18) a picture
  // growing as it loads: at the bottom, still there; further up, the line being read stays (WebKit doesn't hold it itself)
  useEffect(() => {
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => {
      wide.current = el.clientWidth
      if (atBottom.current) el.scrollTop = el.scrollHeight
      else winNow.current.keep(el)
      seen.current = { box: el.clientHeight, top: el.scrollTop }
      winNow.current.noted(el)
    })
    watch.observe(el)
    if (el.firstElementChild) watch.observe(el.firstElementChild)
    return () => watch.disconnect()
  }, [])

  return (
    <div ref={scroller} onScroll={(e) => {
      const el = e.currentTarget
      win.noted(el)
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight
      // The list just got shorter (the message box grew: a locked box's reason over several lines) and the watcher
      // hasn't run yet: a move that isn't upward is the browser's, never the reader leaving the end (as MessageList.tsx)
      if (seen.current.box && el.clientHeight < seen.current.box && el.scrollTop >= seen.current.top) { if (gap < 80 && win.atEnd) atBottom.current = true; return }
      seen.current = { box: el.clientHeight, top: el.scrollTop }
      // (the end of the bubbles drawn is the list's end only when they reach the newest loaded)
      if (!wide.current || el.clientWidth === wide.current) atBottom.current = gap < 80 && win.atEnd && !hasNewer
    }}
      id="messages" tabIndex={-1} className="chat-scroll min-h-0 flex-1 overflow-y-auto py-4 [overflow-anchor:none] outline-none" role="region" aria-busy={loadingOlder ? true : undefined} aria-label={t('Messages')}>
      <div className="chat-measure flex min-h-full flex-col justify-end px-4 md:px-9">
        {hasMore && win.atStart && (
          <div className="flex justify-center pb-4">
            <button onClick={() => void loadOlder('', channelId)} disabled={loadingOlder}
              className="chat-shows h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:opacity-60 md:h-10">
              {loadingOlder ? t('Loading…') : t('Load earlier messages')}
            </button>
          </div>
        )}
        {!ready && messages.length === 0 && (
          <Bones label={t('Loading messages')}>
            <BoneRows rows={4} picture={40} row="mt-2 gap-4 px-3 py-2" />
          </Bones>
        )}
        {ready && !hasMore && group && messages.length === 0 && (
          <p className="pb-6 text-center text-sm text-muted">{t('This is the start of the group.')}</p>
        )}
        {ready && !hasMore && person && messages.length === 0 && (
          <p className="pb-6 text-center text-sm text-muted">{t('This is the start of your conversation with {{name}}.', { name: person.name })}</p>
        )}
        {win.lo === 0 && (gaps.get('') ?? []).map((by) => (
          <p key={`gap-${by}`} role="status" data-gap={by} className="my-1.5 text-center text-[13px] text-muted">{t('A message from {{name}} may be missing here.', { name: personOf(by)?.name ?? '' })}</p>
        ))}
        {messages.slice(win.lo, win.hi).map((m, j) => {
          // Its place in what's loaded; the bubbles drawn are a window of it (lib/messageWindow.ts). Its day line, name, time
          // and picture are judged by what's loaded, not what's drawn, so drawing more beside it never changes its height.
          const i = j + win.lo
          const prev = messages[i - 1], next = messages[i + 1]
          const newDay = !prev || dayOf(prev.createdAt) !== dayOf(m.createdAt)
          const lastOfRun = !next || !!next.event || next.authorId !== m.authorId || dayOf(next.createdAt) !== dayOf(m.createdAt)
          const firstOfRun = !prev || !!prev.event || prev.authorId !== m.authorId || newDay
          const sender = group && m.authorId ? people.get(m.authorId) ?? m.author : person
          // A call's line (0.9.18): its own words as you see them, with Call back on a missed one
          if (m.event?.kind === 'call') {
            return <CallLineRow key={m.id} id={m.id} channelId={channelId} event={m.event} author={m.author ? { id: m.author.id, name: m.author.name } : null} me={me}
              people={people} other={group ? undefined : person?.name} createdAt={m.createdAt} newDay={newDay} dayClass={DAY_LINE} />
          }
          if (m.event) {
            return (
              <div key={m.id} id={`message-${m.id}`} data-row={m.id}>
                {newDay && <DayDivider when={m.createdAt} className={DAY_LINE} />}
                <p className="my-2 text-center text-[13px] text-muted">{eventText(m.event, m.author, me, people)}</p>
              </div>
            )
          }
          if (group && m.authorId && m.authorId !== me && blocked.has(m.authorId) && !shown.has(m.id)) {
            return (
              <div key={m.nonce ?? m.id} id={`message-${m.id}`} data-row={m.id}>
                {newDay && <DayDivider when={m.createdAt} className={DAY_LINE} />}
                <button onClick={() => setShown(new Set([...shown, m.id]))} className="mb-1.5 ml-11 flex h-9 items-center gap-2 rounded-10 px-2.5 text-sm text-muted hover:bg-hover">
                  <Trans t={t}>Blocked message <span className="font-semibold underline">Show</span></Trans>
                </button>
              </div>
            )
          }
          // (0.10.0 E3-5 slice 5, decision E-D5: a message from this one's author may be missing after it, by its counter)
          const gapBy = gaps.get(m.id)
          const bubble = (
            <Bubble key={m.nonce ?? m.id} m={m} me={me} channelId={channelId} group={!!group} person={person} sender={sender} newDay={newDay} lastOfRun={lastOfRun} firstOfRun={firstOfRun}
              posinset={i + 1} setsize={hasMore || hasNewer ? -1 : messages.length} editing={editing?.id === m.id ? editing.text : null} flash={flash === m.id} copied={copied === m.id}
              touch={touch} encryptedHere={encryptedHere} desktop={desktop} today={today} zone={zone} act={acts} />
          )
          if (!gapBy) return bubble
          // (fix round 1, N3: one line for each author with a message that may be missing here)
          return (
            <Fragment key={m.nonce ?? m.id}>
              {bubble}
              {gapBy.map((by) => (
                <p key={`gap-${by}`} role="status" data-gap={by} className="my-1.5 text-center text-[13px] text-muted">{t('A message from {{name}} may be missing here.', { name: personOf(by)?.name ?? '' })}</p>
              ))}
            </Fragment>
          )
        })}
      </div>
      {acting && (
        <Sheet role="menu" label={t('Message actions')} onClose={() => setActing(null)}>
          <p className="line-clamp-2 px-4 pb-2 text-sm text-muted">{markdownToPlain(acting.content)}</p>
          <div role="group" aria-label={t('React')} className="flex justify-between px-4 pb-3">
            {[...QUICK, ['👀', tk('eyes')]].map(([e, label]) => (
              <button key={e} role="menuitem" aria-label={t('React with {{emoji}}', { emoji: t(label) })} onClick={() => { const m = acting; setActing(null); void react(m, e, true).catch(() => {}) }}
                className="h-[46px] w-[46px] rounded-pill bg-hover text-[22px]">{e}</button>
            ))}
            <button role="menuitem" aria-label={t('More reactions')} onClick={() => { setPicking(acting); setActing(null) }}
              className="flex h-[46px] w-[46px] items-center justify-center rounded-pill bg-hover text-ink-soft">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="12" r="8" /><path d="M8 14s1.2 1.6 3 1.6 3-1.6 3-1.6M8.5 9.5h.01M13.5 9.5h.01M19 3v5M16.5 5.5h5" /></svg>
            </button>
          </div>
          {[
            ...(unreadable(acting) ? [] : [{ label: t('Copy text'), icon: MESSAGE_ICONS.copy, run: () => void navigator.clipboard?.writeText(acting.content || acting.forward?.content || '').catch(() => {}) }]),
            { label: t('Copy link'), icon: MESSAGE_ICONS.link, run: () => copyLink(acting.id) },
            ...(acting.event ? [] : [{ label: t('Mark unread'), icon: MESSAGE_ICONS.unread, run: () => void markUnread('', channelId, acting.id).catch(() => {}) }]),
            ...(unreadable(acting) || acting.sealedPollOf || acting.event || acting.voiceInvite || acting.pending || acting.failed ? [] : [{ label: t('Forward'), icon: MESSAGE_ICONS.forward, run: () => setForwarding(acting) }]),
            ...(acting.authorId === me ? [
              ...(unreadable(acting) || acting.sealedPollOf ? [] : [{ label: t('Edit message'), icon: MESSAGE_ICONS.edit, run: () => setEditing({ id: acting.id, text: acting.content }) }]),
              { label: t('Delete message'), icon: MESSAGE_ICONS.trash, run: () => setDeleting(acting), danger: true },
            ] : acting.authorId && !acting.event && !unreadable(acting) ? [
              { label: t('Report message'), icon: MESSAGE_ICONS.report, run: () => setReporting(acting) },
            ] : []),
          ].map((a) => (
            <SheetAction key={a.label} role="menuitem" icon={a.icon} label={a.label} danger={'danger' in a} onClick={() => { setActing(null); a.run() }} />
          ))}
        </Sheet>
      )}
      {menu.menu && (
        <ContextMenu label={menu.menu.target.authorId === me ? t('Message from you') : menu.menu.target.author?.name ? t('Message from {{name}}', { name: menu.menu.target.author.name }) : t('Message from someone')} at={menu.menu.at} sheet={menu.menu.sheet} onClose={menu.close}
          items={messageMenu(actionsFor(menu.menu.target, menu.menu.at), menu.menu.extra)} />
      )}
      {pickerAt && <ReactionPickerAt message={pickerAt.message} at={pickerAt.at} onClose={() => setPickerAt(null)} />}
      {personMenu.menu && <PersonMenu person={personMenu.menu.target} serverId={null} at={personMenu.menu.at} sheet={personMenu.menu.sheet} onClose={personMenu.close} />}
      {picking && (
        <Sheet label={t('Add a reaction')} onClose={() => setPicking(null)}>
          <EmojiPicker label={t('Add a reaction')} className="!w-full !max-w-none rounded-none border-0 !shadow-none"
            onPick={(e) => { const m = picking; setPicking(null); void react(m, e, true).catch(() => {}) }} />
        </Sheet>
      )}
      {forwarding && (
        <ForwardDialog message={forwarding} serverId="" onClose={() => setForwarding(null)}
          where={forwarding.e2eeEpoch ? t('your encrypted conversation') : t('this conversation')} />
      )}
      {reporting && (
        <ReportDialog onClose={() => setReporting(null)} target={{
          kind: 'message', messageId: reporting.id, authorName: reporting.author?.name ?? t('Someone'),
          excerpt: markdownToPlain(reporting.content), where: t('in this conversation'), inServer: false,
        }} />
      )}
      {deleting && (
        <Modal title={t('Delete message?')} onClose={() => setDeleting(null)}>
          <blockquote className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-10 border border-line bg-surface px-4 py-3 text-[15px]">{deleting.content}</blockquote>
          <p className="mt-3 text-sm text-muted">{group ? t('It will be removed for everyone in the group.') : t('It will be removed for both of you.')}</p>
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={() => setDeleting(null)}>{t('Cancel')}</button>
            <button className={dangerButton}
              onClick={() => {
                const at = messages.findIndex((x) => x.id === deleting.id)
                const next = messages[at + 1]?.id ?? messages[at - 1]?.id
                void remove('', channelId, deleting.id).then(() => { setDeleting(null); focusMessage(next, scroller.current) })
              }}>{t('Delete')}</button>
          </div>
        </Modal>
      )}
    </div>
  )
}

/** A group as GET /api/dms/:channelId gives it (2.8): everyone in it, you included, longest-standing first. */
export interface GroupInfo {
  name: string
  ownerId: string | null
  people: (DmPerson & { joinedAt: string })[]
}

/**
 * (0.10.0 E3-5 slice 5, decision E-D5) After which of the loaded messages a message from an author may be missing
 * (e2eeStore gapsIn, lib/e2ee/gaps.ts), by the message's id: each such author (fix round 1, N3: two senders' gaps after
 * one message are two lines). The instance is asked about deleted messages only for a skip the listing doesn't explain,
 * each range once a tab; nothing is compared across a break in the list (messageStore's `breaks`, fix round 1, S1)
 */
function useGaps(channelId: string, messages: ChatMessage[]) {
  // (loaded back to the conversation's start: a counter that starts above 1 says something's missing before it too)
  const fromStart = useMessageStore((s) => s.hasMore[channelId] === false)
  const breaks = useMessageStore((s) => s.breaks[channelId])
  const plain = useE2eeStore((s) => s.plain)
  const notShown = useE2eeStore((s) => s.notShown)
  const deletedIn = useE2eeStore((s) => s.deletedIn)
  // (what gapsIn reads from the store: looked at again whenever it changes)
  const found = useMemo(() => useE2eeStore.getState().gapsIn(messages, fromStart, breaks?.length ? new Set(breaks) : undefined), [messages, fromStart, breaks, plain, notShown, deletedIn]) // eslint-disable-line react-hooks/exhaustive-deps
  const asks = found.asks.map(rangeKey).join(',')
  useEffect(() => { if (found.asks.length) useE2eeStore.getState().askDeleted(channelId, found.asks) }, [channelId, asks]) // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    const by = new Map<string, string[]>()
    for (const g of found.gaps) by.set(g.afterId, [...(by.get(g.afterId) ?? []).filter((x) => x !== g.authorId), g.authorId])
    return by
  }, [found])
}

/** How many of these people are online or Away right now. */
function usePresenceCount(people: DmPerson[]) {
  const known = usePresenceStore((s) => s.people)
  return people.filter((p) => (known[p.id]?.status ?? (p.online ? 'online' : 'offline')) !== 'offline').length
}

/** Rename (the group's manager): the pencil beside its name. */
function RenameGroup({ channelId, name }: { channelId: string; name: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button aria-label={t('Rename the group')} title={t('Rename')} onClick={() => setOpen(true)}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover hover:text-ink">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
      </button>
      {open && <RenameGroupDialog channelId={channelId} name={name} onClose={() => setOpen(false)} />}
    </>
  )
}

/**
 * A group's People panel (2.8): everyone in it, Remove for its manager,
 * Add people for anyone, and Leave group. A column on a desktop, the whole
 * screen on a phone.
 */
function GroupPeople({ channelId, group, me, onClose }: { channelId: string; group: GroupInfo; me: string; onClose: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [adding, setAdding] = useState(false)
  const [leaving, setLeaving] = useState(false)
  // (the server's word that an encrypted message is stored here, or one among those loaded: fix round 1, S1. Not the
  // conversation's switch: a group `waiting` never had one, and one turned off in 0.10.x may have them further back)
  const listedSealed = useDmStore((s) => !!s.conversations?.find((x) => x.channelId === channelId)?.hasSealed)
  const loadedSealed = useMessageStore((s) => !!s.messages[channelId]?.some((m) => m.e2eeEpoch))
  const sealedHere = listedSealed || loadedSealed
  // 340 px, a column beside the conversation from md up (0.9.13); a full page on a phone, as it was. Narrower (to 280)
  // where the message box would lose its row: at 768–849 px with the list column at its narrowest
  const width = usePeopleWidth(340, 280)
  const side = useSidePanel(width, 'md')
  const [error, setError] = useState('')
  // Escape closes it, as it does a thread (0.9.18, 5d); not while a dialog of its own is up (Add people, Leave), which
  // Escape closes first, nor an Escape something else used (cancelling an edit in the conversation)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[aria-modal="true"]')) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  const manager = group.ownerId === me
  const full = group.people.length >= GROUP_MAX
  const next = group.people.find((p) => p.id !== me)
  const managerName = group.people.find((p) => p.id === group.ownerId)?.name
  const remove = async (userId: string) => {
    setError('')
    try { await api.delete(`/api/dms/${channelId}/members/${userId}`) } catch (err) { setError(err instanceof ApiError ? err.message : t('Could not remove them.')) }
  }
  const leave = async () => {
    try {
      await api.delete(`/api/dms/${channelId}/members/me`)
      navigate('/home', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not leave.'))
      setLeaving(false)
    }
  }
  return (
    <aside ref={side.ref} tabIndex={-1} aria-label={t('People in this group')} className={`texture-column fixed inset-0 z-40 flex flex-col bg-aside md:absolute md:inset-y-0 md:left-auto md:right-0 md:z-auto md:w-[var(--people-w)] md:max-w-full md:border-l md:border-line md:outline-none ${side.floating ? 'side-float animate-side' : ''}`} style={{ '--people-w': `${width}px` } as CSSProperties}>
      <div className="side-head flex h-16 shrink-0 items-center border-b border-line pl-5 pr-2 md:h-[88px] md:pl-6">
        <h2 className="flex-1 font-display text-2xl font-semibold">{t('People')}</h2>
        <PanelClose label={t('Close panel')} floating={side.floating} onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="px-2 pb-2 pt-1.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('{{number}} of {{total}} people', { number: group.people.length, total: GROUP_MAX })}</div>
        {error && <p role="alert" className="px-2 pb-2 text-sm text-danger">{error}</p>}
        <ul>
          {group.people.map((p) => (
            <li key={p.id} className="flex h-14 items-center gap-3 rounded-10 px-2">
              <Avatar id={p.id} name={p.name} image={p.image} size={36} online={p.online} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{p.name}</span>
                <span className="block text-xs text-muted">
                  {[p.id === me && t('You'), p.id === group.ownerId && t('Manages the group'), p.id !== group.ownerId && t('Joined {{date}}', { date: shortDate(p.joinedAt) })].filter(Boolean).join(' · ')}
                </span>
              </span>
              {manager && p.id !== me && (
                <button onClick={() => void remove(p.id)} className={`${reachSmallEdged} h-8 rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover`}>{t('Remove')}</button>
              )}
            </li>
          ))}
        </ul>
        <button onClick={() => setAdding(true)} disabled={full}
          className="mt-1.5 flex h-[52px] w-full items-center gap-3 rounded-10 px-2 text-left row-bar hover:bg-hover disabled:opacity-50">
          <span className="flex h-9 w-9 items-center justify-center rounded-pill border border-dashed border-faint text-muted">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </span>
          <span>
            <span className="block text-[15px] font-semibold">{t('Add people')}</span>
            <span className="block text-xs text-muted">{full ? t('The group is full ({{count}} people)', { count: GROUP_MAX }) : t('Friends or people in your servers · {{count}} more can join', { count: GROUP_MAX - group.people.length })}</span>
          </span>
        </button>
      </div>
      <div className="shrink-0 border-t border-line px-6 pb-6 pt-4">
        {!leaving ? (
          <button onClick={() => setLeaving(true)} className="flex h-11 items-center gap-2.5 text-[15px] font-semibold text-danger">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9" /></svg>
            {t('Leave group')}
          </button>
        ) : (
          <div className="rounded-xl bg-danger-soft p-3.5">
            <p className="text-[13px] text-danger-ink">{t('Leave the group? You can be added again later.')}</p>
            {/* (1.0.0: its encrypted messages wait for a later version; whoever leaves gives up their copy, and the last one out deletes them) */}
            {sealedHere && <p data-leave-encrypted="" className="mt-1.5 text-[13px] text-danger-ink">{group.people.length <= 1
              ? t('You’re the last one here: leaving deletes the group and its encrypted messages for good.')
              : t('You give up your copy of its encrypted messages for when they come back. When the last person leaves, the group and its messages are deleted.')}</p>}
            <div className="mt-2.5 flex justify-end gap-2">
              <button onClick={() => setLeaving(false)} className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover`}>{t('Cancel')}</button>
              <button onClick={() => void leave()} className={`${reachPill} h-9 rounded-pill bg-danger px-3.5 text-[13px] font-semibold text-on-danger`}>{t('Leave')}</button>
            </div>
          </div>
        )}
        <p className="mt-1 text-[13px] leading-snug text-muted">
          {manager
            ? next ? t('When you leave, {{name}} takes over managing it (longest in the group).', { name: next.name }) : t('You’re the only one here.')
            : managerName ? t('{{name}} manages the group.', { name: managerName }) : t('Someone manages the group.')}
        </p>
      </div>
      {adding && <NewMessageDialog onClose={() => setAdding(false)} group={{ channelId, memberIds: group.people.map((p) => p.id), count: group.people.length }} />}
    </aside>
  )
}

/**
 * A saved copy of one of this conversation's keys differed from this device's own (0.10.0 E2-4): said once, over the
 * message box, until put away. Nothing else changes: this device keeps using its own.
 */
function KeyNote({ channelId }: { channelId: string }) {
  const shown = useE2eeStore((s) => !!s.keyNotes[channelId])
  const clear = useE2eeStore((s) => s.clearKeyNote)
  const { t } = useTranslation()
  if (!shown) return null
  return (
    <div role="status" className="mx-2.5 mb-1.5 flex items-center gap-3 rounded-12 border border-line bg-surface px-4 py-2.5 text-sm text-ink roomy:mx-12">
      <span className="min-w-0 flex-1">{t('Your account’s saved key for an earlier part of this conversation didn’t match this device’s. This device uses its own.')}</span>
      <button type="button" onClick={() => clear(channelId)} className="shrink-0 font-semibold underline">{t('OK')}</button>
    </div>
  )
}

/**
 * A state this device can't leave on its own in an encrypted conversation, said over the message box while it lasts, in
 * KeyNote's place and look (0.10.0 E3-2's refused change; E3-3, decision E33-D3, its five states): which one, and
 * Restart encryption here (a new group for the conversation, behind its own dialog). Report a problem stays where the
 * instance's Admins can look into it: a change that didn't check out, and one of this device's the instance keeps
 * refusing (its reason goes with the report). Never a standing menu item: shown only in these states.
 */
function StuckNote({ channelId }: { channelId: string }) {
  const conversation = useE2eeStore((s) => s.conversations[channelId])
  const restart = useE2eeStore((s) => s.restart)
  const [asking, setAsking] = useState(false)
  const { t } = useTranslation()
  const stuck = conversation?.stuck ?? (conversation?.refusedChange ? 'refused' : undefined)
  if (!stuck) return null
  const said = {
    refused: t('A change to this conversation’s keys didn’t check out, so this device didn’t take it and can’t send here for now. The instance’s Admins can look into it.'),
    rolledBack: t('This conversation’s keys on the instance went back to an earlier point (a restore?), so this device won’t send here.'),
    removed: t('This device was taken out of this conversation’s encryption and hasn’t been added back, so it can’t send or read new messages here.'),
    welcome: t('This device couldn’t join this conversation’s encryption, so it can’t send or read new messages here.'),
    ownRefused: t('This instance keeps refusing a change this device makes to this conversation’s keys, so it can’t send here for now. The instance’s Admins can look into it.'),
  }[stuck]
  const report = stuck === 'refused' || stuck === 'ownRefused'
  return (
    <div role="status" data-refused-change={stuck === 'refused' ? '' : undefined} data-stuck={stuck} className="mx-2.5 mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-12 border border-line bg-surface px-4 py-2.5 text-sm text-ink roomy:mx-12">
      <span className="min-w-0 flex-1 basis-60">{said}</span>
      <span className="flex shrink-0 gap-3">
        <button type="button" onClick={() => setAsking(true)} className="font-semibold underline">{t('Restart encryption here')}</button>
        {report && <button type="button" onClick={() => useProblemReport.getState().show()} className="font-semibold underline">{t('Report a problem')}</button>}
      </span>
      {asking && (
        <ConfirmDialog
          title={t('Restart this conversation’s encryption?')}
          body={t('Everyone’s devices here make new keys from now on, and each device joins again the next time this conversation is open there. Messages already here stay as they are. The instance puts a line in the conversation saying you restarted it.')}
          action={t('Restart')}
          run={() => restart(channelId)}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  )
}

/**
 * Why a reaction or a vote here didn't go (0.9.18): the server's words, over the message box, until put away or a few
 * seconds pass. One waiting on its sender (0.10.0: the conversation stopped being encrypted) stays until answered: OK leaves it unsent.
 */
function SealedError({ channelId }: { channelId: string }) {
  const error = useE2eeStore((s) => s.sealedError)
  const asking = useE2eeStore((s) => s.unsealedAsk?.channelId === channelId)
  const answer = useE2eeStore((s) => s.answerUnsealed)
  const clear = useE2eeStore((s) => s.clearSealedError)
  const { t } = useTranslation()
  useEffect(() => {
    if (!error || asking) return
    const wait = setTimeout(clear, 8000)
    return () => clearTimeout(wait)
  }, [error, asking, clear])
  // Asked about one conversation, and gone to another: not answered, so not sent
  useEffect(() => clear, [channelId, clear])
  if (!error) return null
  return (
    <div role="alert" {...(asking && { 'data-not-sealed': '' })} className="mx-2.5 mb-1.5 flex items-center gap-3 rounded-12 bg-danger-soft px-4 py-2.5 text-sm text-danger-ink roomy:mx-12">
      <span className="min-w-0 flex-1">{error}</span>
      {asking && <button type="button" onClick={() => answer(true)} className="shrink-0 font-semibold underline">{t('Send unencrypted')}</button>}
      <button type="button" onClick={clear} className="shrink-0 font-semibold underline">{t('OK')}</button>
    </div>
  )
}
