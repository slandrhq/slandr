import { PollCard } from './Poll'
import { ScrollingName } from './ScrollingName'
import { BotTag } from '../ui/BotTag'
import { Fragment, useMemo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useFriendStore } from '../../stores/friendStore'
import { Permissions, tk, type AttachmentInfo } from '@slandr/shared'
import type { ChatMessage, Member, MentionRef, PinUpdate } from '../../lib/types'
import { segments, plainText, toEditable, toStored } from '../../lib/mentions'
import { emojiToTokens, tokensToEmoji, useServerEmoji } from '../../stores/emojiStore'
import { gifOf, useKlipyOn } from '../../stores/gifStore'
import { MessageGif } from './MessageGif'
import { RichText } from './RichText'
import { useAutoGrow } from '../../lib/autoGrow'
import { Attachments } from './Attachments'
import { LinkPreviews } from './LinkPreviews'
import { Reactions } from './Reactions'
import { MessageTools, TOOL_ICONS } from './MessageTools'
import { EmojiPicker } from './EmojiPicker'
import { useMentionPicker } from './MentionPicker'
import { drawnIn, threadKey, useMessageStore } from '../../stores/messageStore'
import { STEP, useMessageWindow } from '../../lib/messageWindow'
import { useAuthStore } from '../../stores/authStore'
import { useAdminView, useCan, useChannelCan, useLooksOnly, useServerStore } from '../../stores/serverStore'
import { useMembers } from '../../lib/people'
import { Avatar } from '../ui/Avatar'
import { Modal, dangerButton, secondaryButton } from '../ui/Modal'
import { roleTextColor } from '../../lib/roleColor'
import { useAppearance, useResolvedTheme } from '../../lib/appearance'
import { api } from '../../lib/api'
import { useTouch } from '../../lib/media'
import { Sheet } from '../ui/Sheet'
import { SheetAction } from '../layout/PhoneSettings'
import { ReportDialog } from '../dialogs/ReportDialog'
import { ForwardBlock, ForwardDialog, ForwardIcon } from './Forwarded'
import { HeldMessages } from './HeldMessages'
import { NewestButton } from './NewestButton'
import { focusMessage, useMessageKeys } from '../../lib/messageKeys'
import { readHere } from '../../lib/spoken'
import { markUnread } from '../../lib/readState'
import { ContextMenu, useContextMenu, type MenuAt } from '../ui/ContextMenu'
import { ReactionPickerAt, messageMenu, type MessageActions } from './messageMenu'
import { PersonMenu, type PersonTarget } from '../people/PersonMenu'
import { openInApp } from '../../lib/pwa'
import { clockTime, dateTimeWords, dayName, dayOf, stamp, useToday } from '../../lib/clock'
import { DayDivider } from './DayDivider'
import { MessageTime } from './MessageTime'
import { ownerTitle, useOwnerTitle } from '../../lib/ownerTitle'
import { useEditAsk } from '../../lib/editing'
import { inStrip, useMayRearrange } from './PictureOrder'
import { EditBar, NO_FILES, NotSaved, afterOrder, saveFiles, useEditPictures } from './EditPictures'

const GROUP_WINDOW_MS = 5 * 60 * 1000
const EMPTY: ChatMessage[] = []

// One formatter for every row (0.9.13, lib/clock): toLocaleTimeString makes its own on each call, and with a few hundred
// messages drawn that was half the work of every message that arrived
const time = clockTime

// The quick reactions in a message's sheet on a phone (3.17); the toolbar's own two are in MessageTools
const QUICK: [string, string][] = [['👍', tk('thumbs up')], ['❤️', tk('red heart')], ['😂', tk('face with tears of joy')], ['🎉', tk('party popper')]]

// The message sheet's icons on a phone: the toolbar's glyphs at the sheet's 20 px (the DM page's sheet uses them too).
const sheetIcon = (d: string) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
export const MESSAGE_ICONS = {
  reply: sheetIcon('M4 5h16v11H9l-5 4z'),
  copy: sheetIcon('M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2'),
  link: sheetIcon('M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'),
  forward: <ForwardIcon size={20} />,
  pin: sheetIcon('M9 4h6l-1 6 4 4H6l4-4zM12 14v6'),
  edit: sheetIcon('M4 20h4L19 9l-4-4L4 16z'),
  report: sheetIcon('M5 21V4h11l-1.5 4L16 12H5'),
  trash: sheetIcon('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'),
  unread: sheetIcon('M4 6h16v12H4zM4 7l8 6 8-6'),
  // Sensitive (0.9.18): an eye struck through
  sensitive: sheetIcon('M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2'),
}


/** Marks a message's pictures Sensitive, or not (0.9.18): Manage threads or Manage messages, afterwards. */
export async function setSensitive(serverId: string, channelId: string, messageId: string, sensitive: boolean) {
  await api.put(`/api/servers/${serverId}/channels/${channelId}/messages/${messageId}/sensitive`, { sensitive })
}

/** The gold "Pinned" tag (3.1), and whether its replies are off. */
function PinnedTag({ locked }: { locked?: boolean }) {
  const { t } = useTranslation()
  return (
    <span className="whitespace-nowrap text-xs font-semibold text-[rgb(var(--pin))]">
      {locked ? <Trans t={t}>Pinned<span className="font-medium"> · Replies off</span></Trans> : t('Pinned')}
    </span>
  )
}

/** Pin or unpin a message (3.1); what comes back is applied at once (the event follows). */
export async function setPinned(serverId: string, channelId: string, messageId: string, pin: boolean, allowReplies = true) {
  const base = `/api/servers/${serverId}/channels/${channelId}/messages/${messageId}/pin`
  if (pin) {
    const { pin: update } = await api.put<{ pin: PinUpdate }>(base, { allowReplies })
    useMessageStore.getState().applyPin(update)
  } else {
    await api.delete(base)
    useMessageStore.getState().applyPin({ id: messageId, channelId, pinnedAt: null, pinnedBy: null, repliesLocked: false })
  }
}

/** LastReply's two lines: the catalog's words around {{when}} (split there, as the translation places it), each whole. */
function StackedLastReply({ at }: { at: string }) {
  const { t } = useTranslation()
  const SLOT = '\uE000' // a private-use character no translation contains: marks where {{when}} lands
  const [before = '', after = ''] = t('Last reply {{when}}', { when: SLOT }).split(SLOT)
  const date = stamp(at).split(/(?<=,) /).map((piece, i) => <Fragment key={i}>{i ? ' ' : ''}<span className="whitespace-nowrap">{piece}</span></Fragment>)
  return (
    <>
      {before.trim() && <span className="whitespace-nowrap">{before.trimEnd()}</span>}
      {/* the words after the date: on its line where words came before it, else a line of their own under it */}
      {before.trim()
        ? <span>{date}{after.trim() && <span className="whitespace-pre">{after.trimEnd()}</span>}</span>
        : <><span>{date}</span>{after.trim() && <span className="whitespace-nowrap">{after.trim()}</span>}</>}
    </>
  )
}

/**
 * "Last reply Oct 29, 4:31 PM" under a message with replies (0.10.2): kept on one line. When it's wider than the whole
 * line by itself (a monospace theme at 320 px, a long language), the words go on a line of their own above the date: the
 * same catalog string, split where its {{when}} falls, so a language that puts the date first keeps its order. It comes
 * back to one line when the line is wide enough again. The full words are always measured from a hidden copy, so a new
 * reply, a theme, a font or a language change is measured afresh. The date, where even it is wider than the line (large
 * text, zoom, a very narrow column), wraps after its commas rather than running past the message. Stacked, it takes the
 * whole line (basis-full), so it always sits under the count, never beside it with the count centred on two lines.
 */
function LastReply({ at }: { at: string }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLSpanElement>(null)
  const probe = useRef<HTMLSpanElement>(null)
  const [short, setShort] = useState(false)
  const words = t('Last reply {{when}}', { when: stamp(at) })
  useLayoutEffect(() => {
    const el = probe.current, line = ref.current?.parentElement?.parentElement
    if (!el || !line) return
    const fit = () => setShort(el.getBoundingClientRect().width > line.clientWidth)
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(fit)
    watch.observe(line)
    watch.observe(el)
    return () => watch.disconnect()
  }, [words])
  return (
    <span ref={ref} className={`${short ? 'flex basis-full flex-col ' : 'whitespace-nowrap '}relative min-w-0 font-normal text-muted`}>
      {short ? <StackedLastReply at={at} /> : words}
      <span aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden">
        <span ref={probe} className="inline-block whitespace-nowrap">{words}</span>
      </span>
    </span>
  )
}

/**
 * Where you'd left off: everything below it is new since you last read the channel. When it falls where a new day
 * starts (0.9.15), the day's name stands in its middle and the two are one line, not two stacked (DayDivider).
 */
function NewDivider({ day }: { day?: string }) {
  const { t } = useTranslation()
  return (
    <div role="separator" aria-label={day ? t('New messages, {{day}}', { day }) : t('New messages')} className="chat-shows flex items-center gap-2.5 px-3 pb-1 pt-3">
      <div className="h-px flex-1 bg-accent" />
      {day && <>
        <span data-day className="whitespace-nowrap text-[11px] font-bold uppercase tracking-[.06em] text-muted">{day}</span>
        <div className="h-px flex-1 bg-accent" />
      </>}
      <span data-new-label className="text-[11px] font-bold uppercase tracking-[.06em] text-accent">{t('New')}</span>
    </div>
  )
}

// Room kept above the "New" label when the list's top edge would cut it
const NEW_CLEAR = 8

/**
 * To the newest message. The list's top edge cuts whatever falls there; when that is the "New" label, stop
 * short by the few pixels that show it whole: never more than the list's own bottom padding, so no message is
 * covered. A label that's out of sight above stays there.
 */
function toBottom(el: HTMLElement) {
  el.scrollTop = el.scrollHeight
  const label = el.querySelector('[data-new-label]')
  if (!label) return
  const edge = el.getBoundingClientRect().top
  const { top, bottom } = label.getBoundingClientRect()
  if (bottom <= edge || top >= edge + NEW_CLEAR) return
  el.scrollTop -= Math.min(edge + NEW_CLEAR - top, parseFloat(getComputedStyle(el).paddingBottom) || 0)
}

// How far under the list's top edge the "New" line sits when a channel opens at it: the end of what you'd read shows above
const NEW_LEAD = 96

/**
 * To the "New" line (0.9.13): a channel with unread messages opens there, not at its newest message. Whether
 * there was a line to go to. A list can't scroll past its end, so a few new messages still open at the bottom.
 */
function toNew(el: HTMLElement) {
  const line = el.querySelector('[data-new-label]')?.parentElement
  if (!line) return false
  el.scrollTop += line.getBoundingClientRect().top - el.getBoundingClientRect().top - NEW_LEAD
  return true
}

// How much of the list is under what shows
const fromEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight

/** The ids a message list needs people for: every author, everyone mentioned, and you. */
export function peopleIn(messages: { authorId: string | null; mentions?: MentionRef[] }[], me?: string): string[] {
  const ids = new Set<string>()
  if (me) ids.add(me)
  for (const m of messages) {
    if (m.authorId) ids.add(m.authorId)
    for (const r of m.mentions ?? []) if (!r.kind && !r.deleted) ids.add(r.id)
  }
  return [...ids]
}

/** Edit a message in place: Enter saves, Shift+Enter adds a line, Escape cancels. */
/**
 * After an edit is saved or dropped from the keyboard, the keyboard goes to the message's More button, where it was
 * (K05): the box it was in is gone. Called while the box still has the keyboard (it reads which row that is); what it
 * gives back is called once the edit is over. Something else that has taken the keyboard by then keeps it.
 */
export function toolsAfterEdit() {
  const from = document.activeElement
  // Ended with the pointer (Cancel or Save pressed): the keyboard is not in use, and the bar is not shown for it
  const row = from?.matches(':focus-visible') ? from.closest<HTMLElement>('.group') : null
  return () => {
    // The bar is drawn again a moment after the box goes (the save is not a key press: React draws it when it next can)
    let tries = 20
    const go = () => {
      const at = document.activeElement
      if (!row?.isConnected) return
      // The box is still drawn (Firefox gets here before React has taken it away): next frame
      if (at === from && at?.isConnected) { if (tries-- > 0) requestAnimationFrame(go); return }
      if (at && at !== document.body && at.isConnected && !(at as HTMLTextAreaElement).disabled) return
      const more = row.querySelector<HTMLElement>('[role="toolbar"] [aria-haspopup="menu"]')
      const bar = more?.closest<HTMLElement>('[role="toolbar"]')
      if (!more || !bar) { if (tries-- > 0) requestAnimationFrame(go); return }
      // The bar is hidden until the keyboard is in it, and a hidden control cannot take the keyboard: held up until it holds
      // itself up (MessageTools knows the keyboard is in it a draw later). focusVisible: Firefox takes a script's focus for
      // the pointer's unless told, and the bar would not know the keyboard had come.
      bar.style.visibility = 'visible'
      more.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
      let held = 20
      const letGo = () => { if (bar.classList.contains('visible') || held-- <= 0) bar.style.visibility = ''; else requestAnimationFrame(letGo) }
      requestAnimationFrame(letGo)
    }
    requestAnimationFrame(go)
  }
}

function EditBox({ initial, refs, memberMap, me, serverName, serverId, files = NO_FILES, sensitive, gallery = false, where, startAt, onSave, onCancel }: {
  serverId?: string
  initial: string
  refs: MentionRef[] | undefined
  memberMap: Map<string, Member>
  me: string | undefined
  // (undefined while it isn't known: the mention picker says "this server" in whole sentences of its own)
  serverName?: string
  // Its files as they are now (0.9.18: its pictures' alt text is changed here too; 0.10.2: and their order)
  files?: AttachmentInfo[]
  sensitive?: boolean
  // A gallery's post (0.10.2): its first picture is its picture in the gallery, and the words say so
  gallery?: boolean
  // Where it is (a touch screen's Cancel and Save take the reply box's place there)
  where: { channelId: string; parentId: string | null }
  // Opened at its pictures (the post's ⋯ and the viewer's Rearrange pictures): the keyboard on the first one's handle
  startAt?: 'pictures'
  // The words when they changed (null when they didn't), each picture's alt text that changed, and the message's whole
  // list of files when their order changed (null when it didn't)
  onSave: (content: string | null, alts: Record<string, string>, order: string[] | null) => Promise<void>
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const touch = useTouch()
  // The server's emoji show as :name: while editing (0.7.7), and go back to tokens on save.
  const [start] = useState(() => { const e = toEditable(initial, refs, memberMap); return { ...e, text: tokensToEmoji(e.text) } })
  const serverEmoji = useServerEmoji(serverId)
  const [text, setText] = useState(start.text)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(input, text)
  const mentions = useMentionPicker({ input, text, setText, serverId, me, serverName })
  useEffect(() => { mentions.setPicked(start.picked) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const pics = useEditPictures({ files, sensitive, gallery, touch, busy, onEnter: () => void save(), onEscape: onCancel, onChange: () => setError('') })
  // Opened at its pictures: a frame later (the list is still being drawn, and the viewer it may have come from is
  // still giving the keyboard back)
  useEffect(() => {
    if (startAt !== 'pictures' || !pics.rearranging) return
    const frame = requestAnimationFrame(pics.focusFirst)
    return () => cancelAnimationFrame(frame)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (busy) return
    const content = emojiToTokens(toStored(text, mentions.picked), serverEmoji).trim()
    // A message of pictures alone keeps having no words
    if (!content && !(files.length && !initial)) return setError(t("A message can't be empty. Delete it instead."))
    const { alts, order } = pics.changes()
    if (content === initial && !Object.keys(alts).length && !order) return onCancel()
    setBusy(true)
    try {
      await onSave(content === initial ? null : content, alts, order)
    } catch (err) {
      // An alt text or an order that wasn't taken says why (a filter's words among them)
      setError(err instanceof NotSaved ? err.message : t('Could not save the edit.'))
      pics.refused(err)
      setBusy(false)
    }
  }
  const errorLine = error && <p role="alert" className="text-[13px] text-danger">{error}</p>
  return (
    <div data-edit-box="" className="relative mt-1">
      {mentions.popup}
      <label htmlFor="edit-message" className="sr-only">{t('Edit message')}</label>
      <textarea
        id="edit-message"
        ref={input}
        autoFocus={startAt !== 'pictures' || !pics.rearranging}
        rows={1}
        value={text}
        maxLength={4000}
        disabled={busy}
        {...mentions.comboboxProps}
        onChange={(e) => { setText(e.target.value); setError(''); mentions.track() }}
        onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
        onKeyDown={(e) => {
          if (mentions.onKeyDown(e)) return
          if (e.key === 'Escape') { e.preventDefault(); onCancel() }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void save() }
        }}
        className="block max-h-[min(50vh,26rem)] w-full resize-none rounded-10 border border-edge bg-surface px-3.5 py-2.5 text-base leading-relaxed text-ink outline-none focus:border-accent focus:outline focus:outline-2 focus:-outline-offset-1 focus:outline-accent"
      />
      {pics.view}
      {touch ? <EditBar where={where} busy={busy} error={errorLine} moveBar={pics.moveBar} onCancel={onCancel} onSave={() => void save()} /> : (
        <>
          <p className="mt-1 text-[13px] text-muted">
            <Trans t={t}>Escape to <button onClick={onCancel} className="font-semibold text-accent">cancel</button> · Enter to <button onClick={() => void save()} className="font-semibold text-accent">save</button></Trans>
          </p>
          {errorLine}
        </>
      )}
    </div>
  )
}

// Same author within a few minutes → no repeated avatar and name. A new day always starts a new run (0.9.15): its
// line stands between them, and the name and picture show again under it.
function continues(prev: ChatMessage | undefined, m: ChatMessage) {
  // Imported messages (0.9.2) have no account: they run together by the name they carry.
  const same = m.authorId ? prev?.authorId === m.authorId : !!m.importedAuthor && !prev?.authorId && prev?.importedAuthor === m.importedAuthor
  return !!prev && same && !prev.failed && !!prev.viaAdmin === !!m.viaAdmin &&
    new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < GROUP_WINDOW_MS && dayOf(m.createdAt) === dayOf(prev.createdAt)
}

export function MessageList({ serverId, channelId, channelName, newAfter, onAtEnd, threadId, openThreadId, onOpenThread, focusId, onFocused, hideParent, readHere: read }: {
  serverId: string
  channelId: string
  channelName: string
  // This list is read where it stands though its channel is not the one on screen (a stage's chat, beside its stage):
  // a message arriving in it is spoken as one in the channel being read is (lib/spoken.tsx)
  readHere?: boolean
  // Where you'd read up to when you opened the channel ("New" divider)
  newAfter?: string
  // Told whenever the list moves or changes: whether its newest message is on screen (at its end, with nothing
  // newer still to load). A channel is read from then on (0.9.13). It must keep its identity (useCallback).
  onAtEnd?: (atEnd: boolean) => void
  // Thread mode (3.2): this message's thread, parent first, then its replies
  threadId?: string
  // A page's discussion (0.7.4): its root message is the page, not shown here
  hideParent?: boolean
  // Channel mode: the thread open beside the list, and opening one
  openThreadId?: string | null
  onOpenThread?: (parentId: string) => void
  // A message to bring into view and flash (an opened search result or pin),
  // loading older pages if need be; then onFocused says whether it was found.
  focusId?: string | null
  onFocused?: (found: boolean) => void
}) {
  const { t } = useTranslation()
  // Drawn again when the browser's time zone has moved, and at midnight for the days' names (lib/clock)
  useToday()
  const klipyOn = useKlipyOn()
  // The owner's role beside their name: the server's own title for them (0.9.20)
  const masterTitle = ownerTitle(useOwnerTitle(serverId))
  const listKey = threadId ? threadKey(threadId) : channelId
  const threadParent = useMessageStore((s) => (threadId ? s.threadParents[threadId] : undefined))
  const listed = useMessageStore((s) => s.messages[listKey] ?? EMPTY)
  const messages = useMemo(() => (threadParent ? [threadParent, ...listed] : listed), [threadParent, listed])
  const hasMore = useMessageStore((s) => (threadId ? false : s.hasMore[channelId] ?? false))
  const loadingOlder = useMessageStore((s) => s.loadingOlder[channelId] ?? false)
  const loadOlder = useMessageStore((s) => s.loadOlder)
  // Opened in the past (a search result, 0.7.0): newer ones load from the bottom.
  const hasNewer = useMessageStore((s) => (threadId ? false : s.hasNewer[channelId] ?? false))
  const loadNewer = useMessageStore((s) => s.loadNewer)
  const jumpToPresent = useMessageStore((s) => s.jumpToPresent)
  const retry = useMessageStore((s) => s.retry)
  const editMessage = useMessageStore((s) => s.edit)
  const removeMessage = useMessageStore((s) => s.remove)
  const me = useAuthStore((s) => s.user?.id)
  // Manage messages, or moderating this channel (4.1).
  const moderatesHere = useServerStore((s) => !!s.channels[serverId]?.find((c) => c.id === channelId)?.moderator)
  const canModerate = useCan(serverId, Permissions.MANAGE_MESSAGES) || moderatesHere
  const canPin = useCan(serverId, Permissions.PIN_MESSAGES) || moderatesHere
  const managesThreads = useChannelCan(serverId, channelId, Permissions.MANAGE_THREADS), managesMessages = useChannelCan(serverId, channelId, Permissions.MANAGE_MESSAGES)
  const canMarkSensitive = managesThreads || managesMessages
  // A new emoji on a message takes Add reactions here (0.9.11; it was Send messages); adding to one that's there, nothing more than reading.
  const canReact = useChannelCan(serverId, channelId, Permissions.ADD_REACTIONS)
  // An instance Admin looking in read-only (6.3): nothing here is theirs to change, what they wrote earlier included
  const looksOnly = useLooksOnly(serverId)
  // Rearranging (0.10.2) is offered where the instance takes it (fix round 1, S5)
  const rearranges = useMayRearrange()
  // An instance Admin looking in (6.3) has no place of their own to mark unread
  const adminView = !!useAdminView(serverId)
  const react = useMessageStore((s) => s.react)
  const [picking, setPicking] = useState<ChatMessage | null>(null)
  const reveal = useMessageStore((s) => s.reveal)
  useResolvedTheme() // role colors are lightened on the dark theme
  const compact = useAppearance().density === 'compact'
  const serverNameKnown = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  const serverName = serverNameKnown ?? t('this server')
  const [editing, setEditing] = useState<string | null>(null)
  // Edit opened at its pictures (0.10.2: the viewer's, the post's ⋯ Rearrange pictures)
  const [editAt, setEditAt] = useState<'pictures' | undefined>(undefined)
  const rearrange = (id: string) => { setEditAt('pictures'); setEditing(id) }
  const startEdit = (id: string) => { setEditAt(undefined); setEditing(id) }
  const gallery = useServerStore((s) => !!serverId && s.channels[serverId]?.find((c) => c.id === channelId)?.forumLayout === 'gallery')
  // …or asked for from outside the list (the post's ⋯, the gallery's viewer): opened here once its message is drawn
  const ask = useEditAsk((s) => s.ask)
  useEffect(() => {
    if (!ask || !me || looksOnly) return
    const m = messages.find((x) => x.id === ask.id)
    if (m && m.authorId === me && !m.deleted && useEditAsk.getState().take(ask.id)) rearrange(ask.id)
  }, [ask, messages, me, looksOnly])
  // Someone you've blocked (2.10): their messages collapse until you show one.
  const blocked = useFriendStore((s) => s.blocked)
  const [shown, setShown] = useState<Set<string>>(new Set())
  const toggleShown = (id: string) => setShown((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  // The owner's tag pressed open ("· Owns <server>" beside it, 0103-first-hour-2), by message
  const [ownsShown, setOwnsShown] = useState<Set<string>>(new Set())
  const toggleOwns = (id: string) => setOwnsShown((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const [deleting, setDeleting] = useState<ChatMessage | null>(null)
  const [deleteError, setDeleteError] = useState('')
  // Reporting someone else's message (3.47).
  const [reporting, setReporting] = useState<ChatMessage | null>(null)
  const canReport = (m: ChatMessage) => !!me && !!m.authorId && m.authorId !== me && !m.deleted && !m.event && !looksOnly
  // Forwarding (0.9.11): anything you can read that is a message, once it's been sent
  const [forwarding, setForwarding] = useState<ChatMessage | null>(null)
  const canForward = (m: ChatMessage) => !m.deleted && !m.event && !m.pending && !m.failed && !m.voiceInvite && !(m as { locked?: boolean }).locked
  const [flash, setFlash] = useState<string | null>(null)
  // Copy link (0.7.4): where the message opens, in its thread if it's a reply.
  const [copied, setCopied] = useState<string | null>(null)
  const copyLink = (m: ChatMessage) => {
    const where = serverId ? `/channels/${serverId}/${channelId}` : `/dms/${channelId}`
    const thread = m.parentId ? `thread=${m.parentId}&` : ''
    void navigator.clipboard?.writeText(`${location.origin}${where}?${thread}message=${m.id}`).then(() => {
      setCopied(m.id)
      setTimeout(() => setCopied((c) => (c === m.id ? null : c)), 2000)
    })
  }
  // Touch screens: tap a message for its actions (nothing hovers there); the same sheet opens on Enter there (K02)
  const confirmedFor = (m: ChatMessage) => !m.pending && !m.failed && !m.deleted && editing !== m.id
  const touch = useTouch()
  const [acting, setActing] = useState<ChatMessage | null>(null)
  // Right click (0.9.18, board 18.29): a message's menu; its More reactions opens the picker where the menu was
  const menu = useContextMenu<ChatMessage>()
  const [pickerAt, setPickerAt] = useState<{ message: ChatMessage; at: MenuAt } | null>(null)
  // …and someone's (18.30): on a message's name or picture, or on a mention of them
  const people = useContextMenu<PersonTarget>()
  // What a message's menu (and its toolbar's list) may do with it
  const actionsFor = (m: ChatMessage, at: MenuAt | null): MessageActions => {
    const mine = !!me && m.authorId === me
    return {
      react: canReact ? { onReact: (e) => void react(m, e, true).catch(() => {}), onMore: () => at && setPickerAt({ message: m, at }) } : null,
      thread: !threadId && onOpenThread && !m.repliesLocked ? { open: (m.replyCount ?? 0) > 0, run: () => onOpenThread(m.id) } : null,
      edit: mine && !looksOnly && !m.poll ? () => startEdit(m.id) : null,
      forward: canForward(m) ? () => setForwarding(m) : null,
      copyText: m.content || m.forward?.content ? plainText(m.content || m.forward?.content || '', m.mentions, memberById) : null,
      copyLink: () => copyLink(m),
      pin: canPin && !threadId && !m.parentId ? { pinned: !!m.pinnedAt, run: () => void setPinned(serverId, channelId, m.id, !m.pinnedAt).catch(() => {}) } : null,
      markUnread: unreadable(m) ? () => void markUnread(serverId, channelId, m.id, m.parentId ?? null).catch(() => {}) : null,
      sensitive: sensitiveable(m) ? { on: !!m.sensitive, run: () => void setSensitive(serverId, channelId, m.id, !m.sensitive).catch(() => {}) } : null,
      report: canReport(m) ? () => setReporting(m) : null,
      remove: (mine && !looksOnly) || canModerate ? () => { setDeleteError(''); setDeleting(m) } : null,
      go: openInApp,
    }
  }
  // Sensitive (0.9.18): a message with pictures, marked or cleared afterwards by Manage threads or Manage messages
  const sensitiveable = (m: ChatMessage) => !!serverId && canMarkSensitive && !looksOnly && !m.pending && !m.failed && !m.deleted && !!m.attachments?.some((a) => a.image && !a.removed)
  // Mark unread (0.9.18): a channel's messages and a thread's replies, yours too (the boards); not a line the app wrote, nor
  // in a stage's chat, which has no unread mark
  const unreadable = (m: ChatMessage) => !m.event && !m.voiceInvite && !read && !m.pending && !m.failed && !adminView

  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => (read && scroller.current ? readHere(scroller.current, channelId) : undefined), [read, channelId])
  // The first message someone else posted since you'd last read the channel.
  const firstNewId = newAfter
    ? messages.find((m) => !m.pending && !m.failed && m.authorId !== me && new Date(m.createdAt) > new Date(newAfter))?.id
    : undefined
  // Opening (0.9.13): each load that opens the channel places the list once, at the "New" line when what's
  // unread runs past the screen, and it's held there (an image loading, the message box growing) until the
  // reader scrolls.
  const opens = useMessageStore((s) => (threadId ? 0 : s.opens[channelId] ?? 0))
  // The rows drawn (0.9.18, 5e; lib/messageWindow.ts): about 150 around the reader, wherever they are in what's loaded.
  // A page the store let go of (KEEP) comes back as the reader nears that end. Older messages never loaded come the
  // same way (0.9.20: someone who scrolls to the top wants what's above it):
  // near the top, the page above is asked for, and Load earlier messages stays for the keyboard and a failed page. A
  // page that failed isn't asked for again by scrolling, only by the button, so a server that's down isn't asked in a loop.
  const cut = useMessageStore((s) => (threadId ? undefined : s.cut[channelId]))
  const [olderFailed, setOlderFailed] = useState(false)
  useEffect(() => setOlderFailed(false), [channelId])
  const olderByHand = () => { setOlderFailed(false); void loadOlder(serverId, channelId).catch(() => setOlderFailed(true)) }
  const win = useMessageWindow(messages, scroller, {
    key: listKey, open: threadId ? undefined : opens, openAt: firstNewId,
    onStart: hasMore && !loadingOlder && !olderFailed ? () => void loadOlder(serverId, channelId).catch(() => setOlderFailed(true)) : undefined,
    onEnd: cut?.newer && hasNewer && !loadingOlder ? () => void loadNewer(serverId, channelId).catch(() => {}) : undefined,
    // End with newer messages than any loaded (0.10.0): what Jump to present does, the keyboard then on the newest
    onNewest: threadId ? undefined : () => (hasNewer ? new Promise<string | null>((resolve) => { landed.current?.(null); landed.current = resolve; toNewest() }) : null),
  })
  // A list too short to scroll has no top to scroll to: while what's loaded doesn't fill it, the page above comes by itself
  useEffect(() => {
    const el = scroller.current
    if (!el || threadId || !hasMore || loadingOlder || olderFailed || !win.atStart) return
    if (el.scrollHeight <= el.clientHeight + 1) void loadOlder(serverId, channelId).catch(() => setOlderFailed(true))
  }, [messages.length, hasMore, loadingOlder, olderFailed, win.atStart]) // eslint-disable-line react-hooks/exhaustive-deps
  const drawn = messages.slice(win.lo, win.hi)
  // For the store's trim, which keeps what's drawn and a margin around it
  useEffect(() => { if (drawn.length) drawnIn.set(listKey, { from: drawn[0].id, to: drawn[drawn.length - 1].id }) })
  useEffect(() => () => { drawnIn.delete(listKey) }, [listKey])
  // The window's latest, for the watcher below (set up once)
  const winNow = useRef(win)
  winNow.current = win
  // New messages the list wasn't given because it's in the past (set aside by the store), counted on the way back: those
  // it would show (not yours, not someone's you've blocked); fewer as the pages that bring them load
  const aside = useMessageStore((s) => (threadId ? undefined : s.aside[channelId]))
  const blockedNow = useFriendStore((s) => s.blocked)
  const missed = aside?.filter((m) => m.authorId !== me && !(m.authorId && blockedNow.has(m.authorId))).length ?? 0
  // Names show in their highest colored role, with their role beside them:
  // the authors and the people mentioned, from the people cache (0.9.0); for the rows drawn and the next ones either side.
  const near = messages.slice(Math.max(0, win.lo - STEP), win.hi + STEP)
  const peopleIds = useMemo(() => peopleIn(near, me), [messages, me, win.lo, win.hi]) // eslint-disable-line react-hooks/exhaustive-deps
  const memberById = useMembers(serverId, peopleIds)
  // Your roles (0.7.5): a mention of one mentions you.
  const myRoles = new Set(me ? memberById.get(me)?.roleIds ?? [] : [])
  // While the rows are drawn: the id of the name at the head of the run being drawn
  const runBy = useRef('')
  // A thread that closes with the keyboard in it gives it back to what opened it (SidePanel.tsx). When that was one of
  // the message's tools, hidden again by then, nothing can take it: the message does, and the list stays where it is (K05)
  const wasThread = useRef(openThreadId)
  useEffect(() => {
    const was = wasThread.current
    wasThread.current = openThreadId
    if (!was || openThreadId) return
    const id = setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) focusMessage(was, scroller.current, true) }, 0)
    return () => clearTimeout(id)
  }, [openThreadId])
  // The keyboard moves from message to message (0.9.13, lib/messageKeys.ts); Enter on a message with no toolbar (touch) opens its sheet
  useMessageKeys(scroller, (id) => { const m = messages.find((x) => x.id === id); if (m && confirmedFor(m)) setActing(m) })
  const atBottom = useRef(true)
  const before = useRef({ firstId: '', height: 0, top: 0 })
  // How tall the list itself was when it was last settled (the message box under it grows and shrinks)
  const box = useRef(0)
  // …and how wide, as the watcher below last saw it (a panel coming or going moves its right edge)
  const wide = useRef(0)
  const opened = useRef(-1)
  const atNew = useRef(false)
  // The way back to the newest message: it shows while the reader is more than a screen up, and counts what
  // arrived meanwhile. Pressed in the past, the list lands at its end once the newest messages are in.
  const [away, setAway] = useState(false)
  const [fresh, setFresh] = useState(0)
  const landing = useRef(false)
  // …and told, for End from the keyboard (0.10.0): the newest message's id once landed, null when they didn't come
  const landed = useRef<((id: string | null) => void) | null>(null)
  const tail = useRef('')
  const past = useRef(false)
  // Opened in the past on a tall screen: the page around the "New" line has less under it than the screen
  // holds, so the next one is brought in and the line placed again (until it is, the list is held there)
  const filling = useRef(false)
  // …once: a page that fails to come isn't asked for again until the channel is opened again
  const unfilled = useRef(false)
  // …and unseen meanwhile, so the list is seen placed once, not moving (400 ms at most)
  const veil = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (veil.current) clearTimeout(veil.current) }, [])

  // Keep the reader's place: when older messages are prepended, hold the
  // view still; when new ones arrive, follow them only if already at the
  // bottom (or it's your own message).
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const first = messages[0]?.id ?? ''
    const last = messages[messages.length - 1]
    const opening = opened.current !== opens
    opened.current = opens
    // Catching up from the past brings pages in, not news
    const live = !past.current && !hasNewer
    past.current = hasNewer
    // The page asked for to fill the screen under the line has come, or the reader let go meanwhile: they
    // stay where they went (the end they may have been at is a page further on now)
    const filled = filling.current
    filling.current = false
    if (filled && !atNew.current) atBottom.current = false
    if ((opening || (filled && atNew.current)) && toNew(el)) {
      // Just opened with unread messages: at the "New" line, unless they all fit under it. In the past, what
      // is under it is only as much as the page holds: when the list runs out first, the next page comes.
      if (opening) unfilled.current = false
      filling.current = hasNewer && fromEnd(el) < 1 && !unfilled.current
      // One page at a time: while one is loading, its end runs this again
      if (filling.current && !loadingOlder) void loadNewer(serverId, channelId).catch(() => { unfilled.current = true })
      // (rows under the window's end aren't drawn: the end of what's drawn isn't the list's end then)
      atNew.current = filling.current || fromEnd(el) >= 80 || !win.atEnd
      atBottom.current = !atNew.current
      if (atBottom.current) toBottom(el)
    } else if (landing.current && !hasNewer) {
      landing.current = false
      atBottom.current = true
      win.toEnd()
      toBottom(el)
      landed.current?.(last?.id ?? null)
      landed.current = null
    } else if ((atBottom.current && !atNew.current) || (last && last.authorId === me && last.pending)) {
      atNew.current = false
      // Your own message, sent while reading further up than the rows drawn: the newest are drawn, then gone to
      if (!win.atEnd) { atBottom.current = true; win.toEnd() }
      toBottom(el)
    } else {
      // Rows drawn or let go above the reader (a page loaded, the window moved): the line they're on stays where it
      // was (0.9.18; it was the list's height, which a window letting rows go under it would get wrong)
      win.keep(el)
      // Held at the "New" line: put back there; a line that's gone (its message was deleted) holds nothing
      if (atNew.current && !toNew(el)) atNew.current = false
      // New ones arrived under a reader who is further up: counted for the way back
      const at = live && last && tail.current && last.id !== tail.current ? messages.findIndex((m) => m.id === tail.current) : -1
      const arrived = at === -1 ? 0 : messages.slice(at + 1).filter((m) => m.authorId !== me).length
      if (arrived) setFresh((n) => n + arrived)
    }
    if (filling.current && !veil.current) {
      el.style.visibility = 'hidden'
      veil.current = setTimeout(() => { el.style.visibility = '' }, 400)
    } else if (!filling.current && veil.current) {
      clearTimeout(veil.current)
      veil.current = null
      el.style.visibility = ''
    }
    tail.current = last?.id ?? ''
    before.current = { firstId: first, height: el.scrollHeight, top: el.scrollTop }
    box.current = el.clientHeight
    setAway(fromEnd(el) > el.clientHeight)
    onAtEnd?.(atBottom.current && !hasNewer && win.atEnd)
    win.noted(el)
  }, [messages, me, opens, hasNewer, onAtEnd, loadNewer, loadingOlder, serverId, channelId, win.version]) // eslint-disable-line react-hooks/exhaustive-deps

  // Content that grows after it's drawn (a GIF or image loading, a link
  // preview), or the list getting shorter as the message box grows: stay at
  // the bottom if that's where you were.
  useEffect(() => {
    const el = scroller.current
    const content = el?.firstElementChild
    if (!el || !content || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => {
      // Held at the "New" line: put back there. Once what's under it fits (the window grew, the message box
      // shrank) or the line is gone, the list is at its end like any other.
      if (atNew.current && (!toNew(el) || (!filling.current && fromEnd(el) < 80))) {
        atNew.current = false
        atBottom.current = fromEnd(el) < 80 && winNow.current.atEnd
      }
      if (!atNew.current && atBottom.current) {
        toBottom(el)
        setFresh(0)
      } else if (!atNew.current) {
        // A picture or a preview above the reader grew: WebKit doesn't hold the line the reader is on (Chromium and Firefox do)
        winNow.current.keep(el)
      }
      before.current = { ...before.current, height: el.scrollHeight, top: el.scrollTop }
      box.current = el.clientHeight
      wide.current = el.clientWidth
      setAway(fromEnd(el) > el.clientHeight)
      // past.current is hasNewer as the list last drew it
      onAtEnd?.(atBottom.current && !past.current && winNow.current.atEnd)
      winNow.current.noted(el)
    })
    watch.observe(content)
    watch.observe(el)
    return () => watch.disconnect()
  }, [onAtEnd])

  // Bring focusId into view: in a channel, page back until it's loaded; in a
  // thread, wait for the thread to load. Once per id.
  const focused = useRef<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const inList = !!focusId && messages.some((m) => m.id === focusId)
  useEffect(() => {
    if (!focusId) { focused.current = null; return }
    if (focused.current === focusId || (threadId && !inList)) return
    focused.current = focusId
    atNew.current = false
    // Paging in older messages re-runs this effect: the first run carries on.
    void (async () => {
      const found = threadId ? true : await reveal(serverId, channelId, focusId)
      await new Promise((r) => requestAnimationFrame(r))
      if (!mounted.current) return
      // Loaded but not drawn (further than the window reaches): the rows around it are drawn first, and the list
      // isn't held at its end meanwhile (it would draw the newest again)
      atBottom.current = false
      winNow.current.around(focusId)
      let el = document.getElementById(`message-${focusId}`)
      for (let tries = 0; !el && found && tries < 30 && mounted.current; tries++) {
        await new Promise((r) => requestAnimationFrame(r))
        el = document.getElementById(`message-${focusId}`)
      }
      if (!mounted.current) return
      if (el) {
        el.scrollIntoView({ block: 'center' })
        atBottom.current = false
        if (scroller.current) winNow.current.noted(scroller.current)
        setFlash(focusId)
        // Opened by a link to it: the keyboard goes to it (not while something is being typed)
        if (!(document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement)) focusMessage(focusId, el.closest<HTMLElement>('.chat-scroll'))
        setTimeout(() => setFlash((f) => (f === focusId ? null : f)), 2400)
      }
      onFocused?.(found && !!el)
    })()
  }, [focusId, inList, threadId, serverId, channelId, reveal]) // eslint-disable-line react-hooks/exhaustive-deps

  // Already at the very top, scrolling up moves nothing and so says nothing: the wheel's own turn upward asks instead
  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.deltaY < 0 && e.currentTarget.scrollTop <= 0 && !threadId && win.atStart && hasMore && !loadingOlder && !olderFailed) {
      void loadOlder(serverId, channelId).catch(() => setOlderFailed(true))
    }
  }
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    win.noted(el)
    // The list just got shorter (the message box grew) and the watcher above hasn't run yet: Chromium puts back an
    // older, larger offset then, short of the end, which would read as the reader having scrolled up and lose the
    // list its place at the bottom. A move further down as the list shrinks is the browser's: it can say the list
    // is at its end, never that the reader left it. The watcher settles the rest.
    if (el.clientHeight < box.current && el.scrollTop > before.current.top) {
      if (!atNew.current && fromEnd(el) < 80) atBottom.current = true
      return
    }
    // The list's edge just moved (a panel came or went) and the watcher hasn't run yet: this move is the reader's line
    // being put back where it was (keepPlace in SidePanel.tsx), not the reader leaving the end or coming to it.
    if (wide.current && el.clientWidth !== wide.current) return
    // The list's own moves are in before.top already: anything else is the reader, who lets go of the "New" line
    if (atNew.current && Math.abs(el.scrollTop - before.current.top) > 1) atNew.current = false
    // (the end of the rows drawn is the list's end only when they reach the newest loaded)
    atBottom.current = !atNew.current && fromEnd(el) < 80 && win.atEnd
    before.current = { ...before.current, height: el.scrollHeight, top: el.scrollTop }
    setAway(fromEnd(el) > el.clientHeight)
    if (atBottom.current) setFresh(0)
    onAtEnd?.(atBottom.current && !hasNewer)
  }

  // The message's menu, named by its author (someone no longer known: a whole message of its own)
  const messageFrom = (name: string | undefined) => (name ? t('Message from {{name}}', { name }) : t('Message from someone'))
  // To the newest message, at once (the list is never animated); from the past, they load first
  const toNewest = () => {
    const el = scroller.current
    atNew.current = false
    setFresh(0)
    if (hasNewer) {
      landing.current = true
      // (the window moves when the newest have come: landing, in the layout effect; the rows meanwhile stay as they are)
      void jumpToPresent(serverId, channelId).catch(() => { landing.current = false; landed.current?.(null); landed.current = null })
      return
    }
    if (!el) return
    atBottom.current = true
    // Not drawn as far as the newest: they're drawn, and the list goes to its end as they are (the layout effect)
    if (!win.atEnd) return win.toEnd()
    toBottom(el)
    before.current = { ...before.current, height: el.scrollHeight, top: el.scrollTop }
    setAway(false)
    onAtEnd?.(true)
  }

  return (
    <>
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div ref={scroller} onScroll={onScroll} onWheel={onWheel} id={threadId ? undefined : 'messages'} tabIndex={-1} className="chat-scroll min-h-0 flex-1 overflow-y-auto py-4 [overflow-anchor:none] outline-none" role="region" aria-busy={loadingOlder && !threadId ? true : undefined} aria-label={threadId ? t('Thread messages') : t('Messages')}>
      <div className={`chat-measure flex min-h-full flex-col px-4 md:px-9 ${threadId ? '' : 'justify-end'}`}>
        {!win.atStart ? null : hasMore ? (
          <div className="flex justify-center pb-4">
            <button
              onClick={olderByHand}
              disabled={loadingOlder}
              className="chat-shows h-10 rounded-pill border border-edge px-4 text-sm font-semibold text-ink hover:bg-hover disabled:opacity-60"
            >
              {loadingOlder ? t('Loading…') : t('Load earlier messages')}
            </button>
          </div>
        ) : !threadId && (
          <div className="grow px-3 pb-6 pt-10">
            <h2 className="font-display text-3xl font-semibold"><Trans t={t}>Welcome to <span className="inline-block max-w-full break-words">{{ channel: `#${channelName}` }}</span></Trans></h2>
            <p className="mt-1 text-muted">{t('This is the start of the channel.')}</p>
          </div>
        )}

        {drawn.map((m, j) => {
          // Its place in what's loaded; the rows drawn are a window of it (lib/messageWindow.ts)
          const i = j + win.lo
          // (the name a run of messages carries is drawn on its first: the others borrow it for a screen reader)
          if (j === 0) runBy.current = ''
          if (hideParent && threadId && i === 0) {
            return listed.length ? null : (
              <p key={m.id} data-row={m.id} className="px-3 pb-3 pt-6 text-[15px] text-muted">{t('No replies yet. Ask a question about the page, or suggest a change.')}</p>
            )
          }
          // A new day (0.9.15): a line with its name above the day's first message, and above the first one loaded. A
          // page's discussion starts at its first reply (the page is the thread's first message and isn't drawn).
          // (Judged by what's loaded, not what's drawn: a row looks the same whether or not the one above it is drawn, so
          // drawing more above it never changes its height.)
          const prev = hideParent && threadId && i === 1 ? undefined : messages[i - 1]
          const newDay = !prev || dayOf(prev.createdAt) !== dayOf(m.createdAt)
          const lines = m.id === firstNewId ? <NewDivider day={newDay ? dayName(m.createdAt) : undefined} /> : newDay && <DayDivider when={m.createdAt} />
          const hidden = !!m.authorId && blocked.has(m.authorId) && m.authorId !== me
          if (hidden && !shown.has(m.id)) {
            return (
              <div key={m.nonce ?? m.id} data-row={m.id}>
                {lines}
                <div className="px-3">
                  <button onClick={() => toggleShown(m.id)} className="flex h-10 items-center gap-2.5 rounded-10 px-2.5 text-sm text-muted hover:bg-hover">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M6.5 6.5l11 11" /></svg>
                    <Trans t={t}>Blocked message <span className="font-semibold underline">Show</span></Trans>
                  </button>
                </div>
              </div>
            )
          }
          const grouped = !compact && !(threadId && i === 1) && continues(messages[i - 1], m)
          const member = m.authorId ? memberById.get(m.authorId) : undefined
          // Their name here: a nickname follows them live (0.7.7).
          const name = member?.name ?? m.author?.name ?? m.importedAuthor ?? t('Deleted User')
          // What a screen reader says when the keyboard reaches the message: who, when and what, read from the row itself
          if (!grouped) runBy.current = `by-${m.id}`
          const says = `says-${m.id}`
          // (the first row drawn in the middle of a run has its run's name not drawn above it: it names itself)
          const named = compact || (grouped && !runBy.current) ? { 'aria-label': name, 'aria-describedby': says } : { 'aria-labelledby': grouped ? `${runBy.current} ${says}` : says }
          // Where it is among the messages (0.9.18, 5e): only some of the list is drawn, so a screen reader is told its place
          // among those loaded, and that there are more (-1, how many isn't known) while some are still to load. A
          // page's discussion doesn't count the page, which it doesn't show.
          const unshown = hideParent && threadId ? 1 : 0
          const place = { 'aria-posinset': i + 1 - unshown, 'aria-setsize': hasMore || hasNewer ? -1 : messages.length - unshown }
          const mine = !!me && m.authorId === me
          const roleLabel = member?.isOwner ? masterTitle : member?.role?.name
          // Written by an instance Admin from outside the server (6.3): unmistakable.
          const admin = !!m.viaAdmin
          const adminTint = admin ? 'bg-danger-soft shadow-[inset_3px_0_0_rgb(var(--danger))]' : ''
          const confirmed = !m.pending && !m.failed
          const segs = segments(m.content, m.mentions, memberById, me, myRoles)
          const mentionsMe = segs.some((seg) => 'mention' in seg && seg.mention.me)
          const replies = m.replyCount ?? 0
          const body = (
            <>
              {m.deleted ? (
                <p className="italic text-muted">{t('This message was deleted.')}</p>
              ) : editing === m.id ? (
                <EditBox serverId={serverId}
                  initial={m.content}
                  refs={m.mentions}
                  memberMap={memberById}
                  me={me}
                  serverName={serverNameKnown}
                  onCancel={() => { const back = toolsAfterEdit(); setEditing(null); setEditAt(undefined); back() }}
                  files={m.attachments}
                  sensitive={m.sensitive}
                  gallery={gallery && m.id === threadId}
                  where={{ channelId, parentId: threadId ?? null }}
                  startAt={editAt}
                  onSave={async (content, alts, order) => {
                    const back = toolsAfterEdit()
                    // The order first (0.10.2), then the words, then each picture's alt text (0.9.18), its author's to change
                    const it = { id: m.id, channelId, parentId: m.parentId, sensitive: m.sensitive }
                    if (order) await saveFiles(it, order, {})
                    await afterOrder(!!order, async () => {
                      if (content !== null) await editMessage(serverId, channelId, m.id, content)
                      await saveFiles(it, null, alts)
                    })
                    setEditing(null); setEditAt(undefined); back()
                  }}
                />
              ) : (
                <>
                  {m.poll ? <PollCard poll={m.poll} canVote={confirmed && !looksOnly} /> : gifOf(m.content, klipyOn) ? <MessageGif {...gifOf(m.content, klipyOn)!} /> : m.content && (
                    <RichText content={m.content} refs={m.mentions} members={memberById} me={me} myRoles={myRoles} mentionMenu={serverId ? (id, nm) => people.bind({ id, name: nm, image: memberById.get(id)?.image ?? null }) : undefined} className={`chat-words ${compact ? 'text-[15px]' : 'text-base'}`}
                      trailing={m.editedAt && <span className="ml-1.5 text-xs text-muted" title={t('Edited {{when}}', { when: dateTimeWords(m.editedAt) })}>{t('(edited)')}</span>} />
                  )}
                  {/* A forward (0.9.11): what it carries, with the files inside it, under the line its sender wrote */}
                  {m.forward ? <ForwardBlock message={m} serverId={serverId} compact={compact} /> : <Attachments files={m.attachments} caption={`${name} · ${time(m.createdAt)}`} messageId={m.id} sensitive={m.sensitive} by={name} mine={mine}
                    menu={{ copyLink: () => copyLink(m), copied: copied === m.id, report: canReport(m) ? () => setReporting(m) : undefined, message: true,
                      // (0.10.2, board 18.52) its author's, with two or more pictures or videos: the viewer closes and Edit opens
                      rearrange: rearranges && mine && !looksOnly && !m.poll && (m.attachments ?? []).filter(inStrip).length >= 2 ? () => rearrange(m.id) : undefined }} />}
                  <LinkPreviews message={m} />
                </>
              )}
              {m.pinnedAt && (compact || grouped) && <PinnedTag locked={m.repliesLocked} />}
              {m.failed && (
                <p className="mt-0.5 text-[13px] text-danger">
                  {t('Not sent.')}{' '}
                  <button onClick={() => m.nonce && retry(listKey, m.nonce)} className="font-semibold underline">{t('Retry')}</button>
                </p>
              )}
              {/* "3 replies", pressed, holds the keyboard in every engine (0.9.18, 5d): WebKit gives a pressed button none, so
                  where the keyboard went back to after the thread differed by browser */}
              {!threadId && replies > 0 && onOpenThread && (
                <button onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onOpenThread(m.id) }} aria-label={m.threadUnread ? t('{{count}} replies, new', { count: replies, defaultValue_one: '{{count}} reply, new' }) : t('{{count}} replies', { count: replies, defaultValue_one: '{{count}} reply' })}
                  className="mt-1 flex min-h-8 max-w-full flex-wrap items-center gap-x-2 py-1.5 text-left text-sm font-semibold text-accent hover:underline">
                  {/* Each label stays whole (0.10.2): when both don't fit on one line (a monospace theme on a phone) the date
                      wraps under the count (LastReply shortens it when it's wider than a whole line by itself); a label wider than
                      a whole line by itself (zoom, large text) wraps at its spaces instead of running past the message */}
                  <span className="min-w-0">{t('{{count}} replies', { count: replies, defaultValue_one: '{{count}} reply' })}</span>
                  {m.threadUnread && <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
                  {m.lastReplyAt && <LastReply at={m.lastReplyAt} />}
                </button>
              )}
              <Reactions message={m} canReact={canReact} />
            </>
          )
          const canReply = !threadId && !!onOpenThread && !m.repliesLocked
          const pinHere = canPin && !threadId && !m.parentId
          // The toolbar in one step (0.9.13): resting on a message brings
          // a small bar into the gap above it, at the right, clear of the name, the
          // time and the words. The tall box around it lets the bar stay under the
          // list's top edge instead of being cut by it, for as long as the message
          // shows (-top-3: sticking counts from inside the list's 16 px of padding).
          // Under the "New" line it stands left of the word, which sits where the bar would.
          // A panel at the chat's right never covers the messages (0103-first-hour, option B): the list stops at its edge,
          // so the bar is left of it with the rest (--panel-over, .chat-shows and .chat-words, from 0.9.13's panel over the
          // lines' ends, now read 0).
          // This box has no layer of its own: the bar's (MessageTools) is weighed against the
          // round button to the newest message, which wins by pointer and loses to the keyboard.
          const tools = !touch && confirmed && editing !== m.id && !m.deleted && (
            <div className={`pointer-events-none absolute bottom-0 ${m.id === firstNewId ? 'right-[calc(52px+var(--panel-over,0px))]' : 'right-[calc(0.75rem+var(--panel-over,0px))]'} ${compact || grouped ? '-top-[26px]' : '-top-[22px]'}`}>
              <MessageTools className="sticky -top-3" label={t('Actions for the message from {{name}}', { name })} message={m} canReact={canReact}
                onReply={canReply ? () => onOpenThread!(m.id) : undefined}
                more={[
                  pinHere && { label: m.pinnedAt ? t('Unpin') : t('Pin'), name: m.pinnedAt ? t('Unpin message from {{name}}', { name }) : t('Pin message from {{name}}', { name }), icon: TOOL_ICONS.pin, run: () => void setPinned(serverId, channelId, m.id, !m.pinnedAt).catch(() => {}) },
                  mine && !looksOnly && { label: t('Edit'), name: t('Edit message'), icon: TOOL_ICONS.edit, run: () => startEdit(m.id) },
                  canForward(m) && { label: t('Forward'), name: t('Forward the message from {{name}}', { name }), icon: TOOL_ICONS.forward, run: () => setForwarding(m) },
                  { label: copied === m.id ? t('Copied') : t('Copy link'), name: t('Copy a link to the message from {{name}}', { name }), icon: TOOL_ICONS.link, run: () => copyLink(m), stay: true },
                  // Mark unread (0.9.18): a channel's own messages, yours too (the boards), not a line the app wrote; not in a
                  // stage's chat, which has no unread mark
                  unreadable(m) && { label: t('Mark unread'), name: t('Mark unread from the message from {{name}}', { name }), icon: TOOL_ICONS.unread, run: () => void markUnread(serverId, channelId, m.id, m.parentId ?? null).catch(() => {}) },
                  sensitiveable(m) && { label: m.sensitive ? t('Not sensitive') : t('Mark sensitive'), name: m.sensitive ? t('Take Sensitive off the pictures from {{name}}', { name }) : t('Mark the pictures from {{name}} sensitive', { name }), icon: TOOL_ICONS.sensitive, run: () => void setSensitive(serverId, channelId, m.id, !m.sensitive).catch(() => {}) },
                  canReport(m) && { label: t('Report'), name: t('Report message from {{name}}', { name }), icon: TOOL_ICONS.report, run: () => setReporting(m) },
                  ((mine && !looksOnly) || canModerate) && { label: t('Delete'), name: t('Delete message'), icon: TOOL_ICONS.trash, run: () => { setDeleteError(''); setDeleting(m) }, danger: true },
                ]} />
            </div>
          )
          const openHere = !threadId && openThreadId === m.id ? 'bg-selected/70' : ''
          const flashing = flash === m.id ? 'bg-[rgb(var(--mark)/.55)] transition-colors duration-700' : ''
          const anchor = threadId && i === 0 ? undefined : `message-${m.id}`
          // A right click (or Shift+F10 on the message) opens its menu; a finger has the sheet from a tap
          const menuable = confirmed && !m.deleted && editing !== m.id
          const onTap = touch && confirmed && !m.deleted && editing !== m.id
            ? (e: React.MouseEvent) => { if (!(e.target as HTMLElement).closest('button, a, textarea, input, [data-no-tap]')) setActing(m) }
            : undefined
          return (
            <div key={m.nonce ?? m.id} data-row={m.id} className={hidden ? 'opacity-70' : undefined}>
            {lines}
            {hidden && (
              <button onClick={() => toggleShown(m.id)} className="ml-3 mt-1 flex h-7 items-center gap-2 px-2.5 text-[13px] text-muted hover:text-ink">
                <Trans t={t}>Blocked message <span className="font-semibold underline">Hide</span></Trans>
              </button>
            )}
            {compact ? (
              // Compact: one line per message, like a chat log.
              // The name column narrows with the window (0.7.4), so a phone keeps most of the row for the message.
              // The time column is as wide as "12:59" in its own digits (every row the same), not a fixed width.
              <article id={anchor} data-message={m.id} tabIndex={-1} {...named} {...place} onClick={onTap} {...(menuable ? menu.bind(m, { longPress: false }) : {})} className={`group relative grid grid-cols-[auto_minmax(0,clamp(56px,10vw,120px))_minmax(0,1fr)] gap-x-2 rounded-lg px-2 py-0.5 md:grid-cols-[auto_minmax(0,clamp(64px,9vw,120px))_minmax(0,1fr)] md:gap-x-2.5 md:px-3 text-[15px] leading-relaxed hover:bg-hover/60 focus-visible:bg-hover/60 has-[:focus-visible]:bg-hover/60 ${m.pending ? 'opacity-60' : ''} ${editing === m.id ? 'bg-hover/60' : ''} ${mentionsMe ? 'bg-accent-soft/70 shadow-[inset_3px_0_0_rgb(var(--accent))]' : ''} ${adminTint} ${openHere} ${flashing}`}>
                <MessageTime when={m.createdAt} className="w-[5ch] whitespace-nowrap pt-0.5 text-right text-xs tabular-nums leading-[22px] text-muted">{time(m.createdAt).replace(/\s?[AP]M$/i, '')}</MessageTime>
                <ScrollingName name={name} className={`font-semibold ${m.author ? '' : 'text-muted'}`} style={{ color: roleTextColor(member?.color) }}
                  title={m.author?.bot ? t('{{name}} · Bot', { name }) : admin ? t('{{name}} · Admin', { name }) : roleLabel ? `${name} · ${roleLabel}` : name} />
                <div id={says} className="chat-shows min-w-0">{m.author?.bot && <BotTag className="mr-1.5" />}{body}</div>
                {tools}
              </article>
            ) : (
              <article
                id={anchor}
                data-message={m.id}
                tabIndex={-1}
                {...named}
                {...place}
                onClick={onTap}
                {...(menuable ? menu.bind(m, { longPress: false }) : {})}
                className={`group relative flex gap-4 rounded-xl px-3 hover:bg-hover/60 focus-visible:bg-hover/60 has-[:focus-visible]:bg-hover/60 ${grouped ? 'py-0.5' : 'mt-2 py-2'} ${m.pending ? 'opacity-60' : ''} ${editing === m.id ? 'bg-hover/60' : ''} ${mentionsMe ? 'bg-accent-soft/70 shadow-[inset_3px_0_0_rgb(var(--accent))]' : ''} ${adminTint} ${openHere} ${flashing}`}
              >
                <div className="w-10 shrink-0">
                  {/* The member list has their current avatar; the message has the one they had when it loaded. */}
                  {!grouped && <span className="flex" {...(m.authorId && m.author ? people.bind({ id: m.authorId, name, image: member?.image ?? m.author.image ?? null }) : {})}>
                    <Avatar id={m.authorId ?? (m.importedAuthor ? `imported:${m.importedAuthor}` : null)} name={m.author || m.importedAuthor ? name : '?'} image={member ? member.image : m.author?.image} />
                  </span>}
                </div>
                <div id={says} className="chat-shows min-w-0 flex-1">
                  {!grouped && (
                    <div className="chat-words flex flex-wrap items-baseline gap-x-2.5">
                      <span id={`by-${m.id}`} className={`text-[15px] font-semibold ${m.author || m.importedAuthor ? '' : 'text-muted'}`}
                        style={{ color: roleTextColor(member?.color) }} {...(m.authorId && m.author ? people.bind({ id: m.authorId, name, image: member?.image ?? m.author.image ?? null }) : {})}>{name}</span>
                      {m.author?.bot && <BotTag />}
                      {!m.author && m.importedAuthor && <span title={t('Brought in with an import; no account here is behind this name')} className="text-[13px] font-medium text-muted">{t('Imported')}</span>}
                      {admin
                        ? <span className="whitespace-nowrap rounded bg-danger px-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-on-danger">{t('Admin')}</span>
                        // (the owner's tag says what it means: a member reading "Principal" or a title learns it's whose server this is.
                        // 0103-first-hour-2: a button, so a finger or the keyboard gets it too: its name says it whole, a press shows
                        // "· Owns <server>" beside it; the press is the tag's alone, so a tap opens no message actions)
                        : roleLabel && (member?.isOwner && serverNameKnown
                          // (fix 1: a finger gets 24 px or more of it, without moving the line (relative: its padding is drawn, and
                          // so pressed, over the top of the message's first line, which would take a press there otherwise); the opened words are the button's
                          // name already, so a screen reader doesn't hear them twice, and a tap on them opens no message actions;
                          // Escape from anywhere in the message still comes back to it while they show: data-owner-tag, messageKeys)
                          ? <span data-no-tap="" className="inline-flex flex-wrap items-baseline gap-x-1">
                              <button type="button" data-owner-tag="" aria-label={t('{{title}}, owns {{server}}', { title: roleLabel, server: serverNameKnown })} aria-expanded={ownsShown.has(m.id)}
                                onClick={(e) => { e.stopPropagation(); toggleOwns(m.id) }}
                                className="relative -my-1 rounded py-1 text-[13px] font-medium text-muted">{roleLabel}</button>
                              {ownsShown.has(m.id) && <span aria-hidden="true" className="text-[13px] text-muted">· {t('Owns {{server}}', { server: serverNameKnown })}</span>}
                            </span>
                          : <span className="text-[13px] font-medium text-muted">{roleLabel}</span>)}
                      {mentionsMe && <span className="whitespace-nowrap rounded bg-accent px-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-on-accent">{t('Mentions you')}</span>}
                      {m.author?.deactivated && <span className="rounded bg-track px-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-muted">{t('Deactivated')}</span>}
                      {/* The time and what follows it move to a second line together when the row is full */}
                      <span className="flex flex-wrap items-baseline gap-x-2.5">
                        <MessageTime when={m.createdAt} className="whitespace-nowrap text-[13px] text-muted">{time(m.createdAt)}</MessageTime>
                        {m.heldSentAt && <span className="text-[13px] text-muted" title={t('Sent {{when}}', { when: dateTimeWords(m.heldSentAt) })}>{t('sent {{when}}, held for review', { when: stamp(m.heldSentAt) })}</span>}
                        {m.pinnedAt && <PinnedTag locked={m.repliesLocked} />}
                      </span>
                    </div>
                  )}
                  {body}
                </div>
                {tools}
              </article>
            )}
            {threadId && i === 0 && (
              <div className="flex items-center gap-3 px-3 pb-2 pt-3" role="separator">
                <span className="text-xs font-semibold uppercase tracking-[.08em] text-muted">
                  {t('{{count}} replies', { count: listed.length, defaultValue_one: '{{count}} reply' })}
                </span>
                <span className="h-px flex-1 bg-line" />
              </div>
            )}
            </div>
          )
        })}
        {!hasNewer && win.atEnd && <HeldMessages serverId={serverId} serverName={serverName} channelId={channelId} threadId={threadId} />}
        {hasNewer && win.atEnd && (
          <div className="flex justify-center pt-4">
            <button onClick={() => { atBottom.current = false; void loadNewer(serverId, channelId) }} disabled={loadingOlder}
              className="chat-shows h-10 rounded-pill border border-edge px-4 text-sm font-semibold text-ink hover:bg-hover disabled:opacity-60">
              {loadingOlder ? t('Loading…') : t('Load newer messages')}
            </button>
          </div>
        )}
      </div>
    </div>
    {/* A text channel's (and a stage chat's) only: that is where it was asked for. For threads and forum posts too, drop "!threadId &&" and pass composer={threadId ? 'thread-composer' : 'composer'} */}
    {!threadId && (hasNewer || away || fresh + missed > 0 || !win.atEnd) && <NewestButton count={fresh + missed} composer="composer" onClick={toNewest} />}
    </div>
      {acting && (() => {
        const m = acting
        const mine = !!me && m.authorId === me
        const close = () => setActing(null)
        return (
          <Sheet role="menu" label={t('Message actions')} onClose={close}>
            <div className="px-4 pb-2">
              <div className="text-sm font-semibold">{m.author?.name ?? m.importedAuthor ?? t('Deleted User')}</div>
              <p className="line-clamp-2 text-sm text-muted">{plainText(m.content, m.mentions, memberById)}</p>
            </div>
            {canReact && (
              <div role="group" aria-label={t('React')} className="flex justify-between px-4 pb-3">
                {[...QUICK, ['👀', tk('eyes')]].map(([e, label]) => (
                  <button key={e} role="menuitem" aria-label={t('React with {{emoji}}', { emoji: t(label) })} onClick={() => { close(); void react(m, e, true).catch(() => {}) }}
                    className="h-[46px] w-[46px] rounded-pill bg-hover text-[22px]">{e}</button>
                ))}
                <button role="menuitem" aria-label={t('More reactions')} onClick={() => { close(); setPicking(m) }}
                  className="flex h-[46px] w-[46px] items-center justify-center rounded-pill bg-hover text-ink-soft">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="12" r="8" /><path d="M8 14s1.2 1.6 3 1.6 3-1.6 3-1.6M8.5 9.5h.01M13.5 9.5h.01M19 3v5M16.5 5.5h5" /></svg>
                </button>
              </div>
            )}
            {!threadId && onOpenThread && !m.repliesLocked && (
              <SheetAction role="menuitem" icon={MESSAGE_ICONS.reply} label={t('Reply in a thread')} onClick={() => { close(); onOpenThread(m.id) }} />
            )}
            <SheetAction role="menuitem" icon={MESSAGE_ICONS.copy} label={t('Copy text')} onClick={() => { close(); void navigator.clipboard?.writeText(m.content || m.forward?.content || '').catch(() => {}) }} />
            <SheetAction role="menuitem" icon={MESSAGE_ICONS.link} label={t('Copy link')} onClick={() => { close(); copyLink(m) }} />
            {canForward(m) && <SheetAction role="menuitem" icon={MESSAGE_ICONS.forward} label={t('Forward')} onClick={() => { close(); setForwarding(m) }} />}
            {canPin && !threadId && !m.parentId && (
              <SheetAction role="menuitem" icon={MESSAGE_ICONS.pin} label={m.pinnedAt ? t('Unpin message') : t('Pin message')} onClick={() => { close(); void setPinned(serverId, channelId, m.id, !m.pinnedAt).catch(() => {}) }} />
            )}
            {unreadable(m) && <SheetAction role="menuitem" icon={MESSAGE_ICONS.unread} label={t('Mark unread')} onClick={() => { close(); void markUnread(serverId, channelId, m.id, m.parentId ?? null).catch(() => {}) }} />}
            {sensitiveable(m) && <SheetAction role="menuitem" icon={MESSAGE_ICONS.sensitive} label={m.sensitive ? t('Not sensitive') : t('Mark sensitive')} onClick={() => { close(); void setSensitive(serverId, channelId, m.id, !m.sensitive).catch(() => {}) }} />}
            {mine && !looksOnly && <SheetAction role="menuitem" icon={MESSAGE_ICONS.edit} label={t('Edit message')} onClick={() => { close(); startEdit(m.id) }} />}
            {canReport(m) && <SheetAction role="menuitem" icon={MESSAGE_ICONS.report} label={t('Report message')} onClick={() => { close(); setReporting(m) }} />}
            {((mine && !looksOnly) || canModerate) && (
              <SheetAction role="menuitem" icon={MESSAGE_ICONS.trash} label={t('Delete message')} danger onClick={() => { close(); setDeleteError(''); setDeleting(m) }} />
            )}
          </Sheet>
        )
      })()}
      {menu.menu && (
        <ContextMenu label={messageFrom(memberById.get(menu.menu.target.authorId ?? '')?.name ?? menu.menu.target.author?.name)} at={menu.menu.at} sheet={menu.menu.sheet} onClose={menu.close}
          items={messageMenu(actionsFor(menu.menu.target, menu.menu.at), menu.menu.extra)} />
      )}
      {pickerAt && <ReactionPickerAt message={pickerAt.message} at={pickerAt.at} onClose={() => setPickerAt(null)} />}
      {people.menu && (
        <PersonMenu person={people.menu.target} serverId={serverId || null} member={memberById.get(people.menu.target.id)} at={people.menu.at} sheet={people.menu.sheet}
          mentionIn={serverId ? channelId : null} mentionThread={threadId ?? null} onClose={people.close} />
      )}
      {picking && (
        <Sheet label={t('Add a reaction')} onClose={() => setPicking(null)}>
          <EmojiPicker label={t('Add a reaction')} className="!w-full !max-w-none rounded-none border-0 !shadow-none"
            onPick={(e) => { const m = picking; setPicking(null); void react(m, e, true).catch(() => {}) }} />
        </Sheet>
      )}
      {forwarding && (
        <ForwardDialog message={forwarding} serverId={serverId} onClose={() => setForwarding(null)}
          where={serverId ? `#${channelName}` : forwarding.e2eeEpoch ? t('your encrypted conversation') : t('this conversation')} />
      )}
      {reporting && (
        <ReportDialog serverName={serverName} onClose={() => setReporting(null)} target={{
          kind: 'message', messageId: reporting.id, authorName: reporting.author?.name ?? t('Someone'),
          excerpt: plainText(reporting.content, reporting.mentions, memberById),
          where: serverId ? t('in {{channel}}', { channel: `#${channelName}` }) : t('in this conversation'), inServer: !!serverId,
        }} />
      )}
      {deleting && (
        <Modal title={t('Delete message?')} onClose={() => setDeleting(null)}>
          <blockquote className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-10 border border-line bg-surface px-4 py-3 text-[15px]">
            {deleting.content || deleting.forward?.content}
          </blockquote>
          <p className="mt-3 text-sm text-muted">
            {deleting.authorId === me ? t('It will be removed for everyone.') : deleting.author?.name ? t("This is {{name}}'s message. It will be removed for everyone.", { name: deleting.author.name }) : t("This is a deleted user's message. It will be removed for everyone.")}
          </p>
          {deleteError && <p role="alert" className="mt-2 text-sm text-danger">{deleteError}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={() => setDeleting(null)}>{t('Cancel')}</button>
            <button
              className={dangerButton}
              onClick={() => {
                const at = messages.findIndex((x) => x.id === deleting.id)
                const next = messages[at + 1]?.id ?? messages[at - 1]?.id
                removeMessage(serverId, channelId, deleting.id, deleting.parentId)
                  .then(() => { setDeleting(null); focusMessage(next, scroller.current) })
                  .catch(() => setDeleteError(t('Could not delete the message.')))
              }}
            >
              {t('Delete')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
