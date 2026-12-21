import { emojiToTokens, useServerEmoji } from '../../stores/emojiStore'
import { useEditBarHere } from './EditPictures'
import { useEmojiAutocomplete } from './EmojiAutocomplete'
import { GifPicker } from './GifPicker'
import { PollDialog, PollIcon } from './Poll'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useMentionPicker, type MentionableRole } from './MentionPicker'
import { FormattingHelp } from './FormattingHelp'
import { UploadTray, useFileDrop, useUploads } from './UploadTray'
import { EmojiPicker } from './EmojiPicker'
import { useMenu } from '../layout/useMenu'
import { useChatRoom } from '../layout/Resizable'
import { toStored } from '../../lib/mentions'
import { composerOpen, onMentionAsk } from '../../lib/composerInsert'
import { draftOf, keepDraft } from '../../lib/drafts'
import { MAX_ATTACHMENTS_PER_MESSAGE, Permissions, SocketEvents, linksIn } from '@slandr/shared'
import { useE2eeStore } from '../../stores/e2eeStore'
import { emitWhileConnected, getSocket } from '../../lib/socket'
import { api } from '../../lib/api'
import { useAuthStore } from '../../stores/authStore'
import { useMessageStore } from '../../stores/messageStore'
import { useSafetyStore } from '../../stores/safetyStore'
import { useLock } from '../../lib/locks'
import { useCan, useServerStore } from '../../stores/serverStore'
import { useTypingStore } from '../../stores/typingStore'
import { useMemberCounts, useMembers, usePrivateChannelId } from '../../lib/people'
import { Link } from 'react-router-dom'
import { useMustAcceptAbout } from '../../lib/about'
import { useInstanceStore } from '../../stores/instanceStore'
import { myAvatar } from '../../lib/avatar'
import { useDesktop } from '../../lib/media'
import { fitHeight, useAutoGrow } from '../../lib/autoGrow'
import { useKeptInside } from '../../lib/keepInside'
import { reach } from '../ui/Modal'
import { clockTime, shortDate } from '../../lib/clock'

const MAX = 4000
// While typing, tell the channel again this often; receivers forget a typist
// after 6 seconds without one.
const TYPING_REFRESH_MS = 3000
const NO_ONE: Record<string, number> = {}
// A tool in the message box on a computer: small enough that all of them fit a thread's box.
const tool = 'flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-9 disabled:opacity-50'
const toolIdle = 'text-muted hover:bg-hover hover:text-ink'
// i18n-english: a name, the same in every language
const GIF_NAME = 'GIF'

/**
 * Where the tools go. They sit beside the text while it fits on one line
 * there. Once it doesn't, or in a box too narrow to hold both, or with files
 * waiting, they take the row below and the text has the box's whole width:
 * the form gets `data-below`, which the classes read. It's measured as one
 * row every time, so the text has to fit beside the tools again before they
 * come back up, and nothing flips back and forth at the edge.
 */
function placeTools(el: HTMLTextAreaElement, tools: HTMLElement, files: boolean) {
  const form = el.form, cell = el.parentElement, around = form?.parentElement
  if (!form || !cell || !around) return
  const was = form.hasAttribute('data-below')
  // What's around the box keeps its height while it's measured, as in fitHeight: the list above would lose its place.
  around.style.height = `${around.offsetHeight}px`
  const height = el.style.height
  form.removeAttribute('data-below')
  el.style.height = 'auto'
  const style = getComputedStyle(el)
  const oneLine = parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
  // Past one line (what's written: an empty box is one row whatever its placeholder), or the row has wrapped by itself: the tools start under the text.
  const below = files || (!!el.value && el.scrollHeight > oneLine + 1) || tools.offsetTop >= cell.offsetTop + cell.offsetHeight
  form.toggleAttribute('data-below', below)
  // The text's width and padding just changed: fit it again.
  if (below === was) el.style.height = height
  else fitHeight(el)
  around.style.height = ''
}

/** Places the tools as the text changes, and again when the box's width or the tools' does. */
function useToolsBelow(input: RefObject<HTMLTextAreaElement>, tools: RefObject<HTMLElement>, text: string, files: boolean) {
  const withFiles = useRef(files)
  withFiles.current = files
  useLayoutEffect(() => { if (input.current && tools.current) placeTools(input.current, tools.current, files) }, [input, tools, text, files])
  useEffect(() => {
    const el = input.current, row = tools.current, form = el?.form
    if (!el || !row || !form || typeof ResizeObserver === 'undefined') return
    const sizes = () => `${form.clientWidth} ${row.clientWidth}`
    let last = sizes()
    let frame = 0
    const watch = new ResizeObserver(() => {
      if (sizes() === last) return
      last = sizes()
      // On the next frame, as in useAutoGrow.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { placeTools(el, row, withFiles.current); fitHeight(el); last = sizes() })
    })
    watch.observe(form)
    watch.observe(row)
    return () => { cancelAnimationFrame(frame); watch.disconnect() }
  }, [input, tools])
}

/** Tells the channel while you're typing, and stops when you send or clear it. */
function useTypingSignal(channelId: string) {
  const lastSent = useRef(0)
  const stop = () => {
    if (!lastSent.current) return
    lastSent.current = 0
    emitWhileConnected(getSocket(), SocketEvents.TYPING_STOP, { channelId })
  }
  const typed = (text: string) => {
    if (!text.trim()) return stop()
    if (Date.now() - lastSent.current < TYPING_REFRESH_MS) return
    lastSent.current = Date.now()
    emitWhileConnected(getSocket(), SocketEvents.TYPING_START, { channelId })
  }
  // Leaving the channel stops it too.
  useEffect(() => stop, [channelId]) // eslint-disable-line react-hooks/exhaustive-deps
  return { typed, stop }
}

/** "Alice is typing…" for everyone but you. */
function TypingLine({ serverId, channelId, dmName, dmPeople }: { serverId: string; channelId: string; dmName?: string; dmPeople?: Record<string, string> }) {
  const { t } = useTranslation()
  const typing = useTypingStore((s) => s.typing[channelId] ?? NO_ONE)
  const prune = useTypingStore((s) => s.prune)
  const me = useAuthStore((s) => s.user?.id)
  const typingIds = useMemo(() => Object.keys(typing).filter((id) => id !== me), [typing, me])
  const members = useMembers(serverId, typingIds)

  useEffect(() => {
    const timer = setInterval(prune, 1000)
    return () => clearInterval(timer)
  }, [prune])

  // (no name: "Someone", a whole sentence of its own, 0.9.20)
  const names = typingIds
    .map((id) => members.get(id)?.name ?? dmPeople?.[id] ?? (dmPeople ? undefined : dmName))
  const [first, second] = names
  const text =
    names.length === 0 ? '' :
    names.length === 1 ? (first ? t('{{name}} is typing…', { name: first }) : t('Someone is typing…')) :
    names.length === 2 ? (first && second ? t('{{first}} and {{second}} are typing…', { first, second })
      : second ? t('Someone and {{second}} are typing…', { second })
      : first ? t('{{first}} and someone else are typing…', { first })
      : t('Two people are typing…')) :
    t('Several people are typing…')
  return <p aria-live="polite" className="h-5 truncate px-1 pt-1 text-[13px] text-muted">{text}</p>
}

/**
 * The GIF button (0.7.7): your GIFs, the server's, Klipy search. Picking one
 * sends it. The picker opens above the button and inside the message box's
 * width: the button is at the chat's left edge on a computer, where opening
 * leftward put the picker over the channel list, and far enough left on a
 * phone that it ran off the screen.
 */
function GifButton({ disabled, serverId, channelId, onPick }: { disabled: boolean; serverId?: string; channelId: string; onPick: (url: string) => void }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const popup = useKeptInside<HTMLDivElement>(open, () => ref.current?.closest('form'))
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={t('Add a GIF')} title={GIF_NAME} aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}
        className={`${tool} ${open ? 'bg-selected text-ink' : toolIdle}`}>
        <svg width="24" height="18" viewBox="0 0 24 18" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="15" rx="4" fill="none" stroke="currentColor" strokeWidth="1.8" /><text x="12" y="12.4" textAnchor="middle" fontSize="7.6" fontWeight="700" fill="currentColor" fontFamily="inherit">{GIF_NAME}</text></svg>
      </button>
      {open && (
        <div ref={popup} data-leave className="absolute bottom-[calc(100%+8px)] right-0 z-40">
          <div className="animate-from-bottom"><GifPicker serverId={serverId} channelId={channelId} onPick={(url) => { setOpen(false); onPick(url) }} /></div>
        </div>
      )}
    </div>
  )
}

const moreItem = 'flex h-12 w-full items-center gap-3 rounded-10 px-3 text-left text-[15px] font-medium text-ink row-bar hover:bg-hover'

/**
 * On a phone, everything that adds to a message is behind one +: files,
 * emoji, GIFs and a poll. Four buttons beside the field left it about 96 px
 * to write in, and a phone's keyboard has emoji (and often GIFs) of its own.
 * The pickers open from the menu, in its place.
 */
function PhoneAdd({ disabled, serverId, channelId, onFiles, onEmoji, onGif, onPoll }: {
  disabled: boolean; serverId?: string; channelId: string; onFiles?: () => void; onEmoji: (emoji: string) => void; onGif: (url: string) => void; onPoll?: () => void
}) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const [picker, setPicker] = useState<'emoji' | 'gif' | null>(null)
  const popup = useKeptInside<HTMLDivElement>(open && !!picker, () => ref.current?.closest('form'))
  const leave = (then?: () => void) => { setOpen(false); then?.() }
  // The + (and Send, further down) is 44 px with rounded corners: `reach` gives a tap the corners too, the whole square.
  return (
    <div ref={ref} className="relative pb-1 pl-1 pt-1 group-data-[below]/box:pt-0.5">
      <button type="button" aria-label={t('Add to your message')} aria-haspopup="menu" aria-expanded={open} disabled={disabled}
        onClick={() => { setPicker(null); setOpen(!open) }}
        className={`flex h-11 w-11 items-center justify-center rounded-11 disabled:opacity-50 ${reach} before:inset-0 ${open ? 'bg-selected text-ink' : toolIdle}`}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"
          className={`transition-transform duration-150 ${open ? 'rotate-45' : ''}`}><path d="M12 5v14M5 12h14" /></svg>
      </button>
      {open && !picker && (
        <div role="menu" aria-label={t('Add to your message')} className="absolute bottom-[calc(100%+8px)] left-0 z-40 w-56 rounded-2xl border border-edge bg-surface p-1.5 shadow-lift-1 animate-from-bottom">
          {onFiles && (
            <button type="button" role="menuitem" className={moreItem} onClick={() => leave(onFiles)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3l7.5-7.5" /></svg>
              {t('Files')}
            </button>
          )}
          <button type="button" role="menuitem" className={moreItem} onClick={() => setPicker('emoji')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-muted" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" /></svg>
            {t('Emoji')}
          </button>
          <button type="button" role="menuitem" className={moreItem} onClick={() => setPicker('gif')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M10.5 9.5v5l4-2.5z" /></svg>
            {GIF_NAME}
          </button>
          {onPoll && (
            <button type="button" role="menuitem" className={moreItem} onClick={() => leave(onPoll)}>
              <span className="flex w-5 justify-center text-muted"><PollIcon size={19} /></span>
              {t('Poll')}
            </button>
          )}
        </div>
      )}
      {open && picker && (
        <div ref={popup} data-leave className="absolute bottom-[calc(100%+8px)] left-0 z-40">
          <div className="animate-from-bottom">
            {picker === 'emoji'
              ? <EmojiPicker onPick={onEmoji} serverId={serverId} onPickCustom={serverId ? (e) => onEmoji(`:${e.name}: `) : undefined} />
              : <GifPicker serverId={serverId} channelId={channelId} onPick={(url) => leave(() => onGif(url))} />}
          </div>
        </div>
      )}
    </div>
  )
}

/** The composer's emoji button (3.16): the picker, above it and kept on screen the same way; stays open to add several. */
function EmojiButton({ disabled, onPick, serverId }: { disabled: boolean; onPick: (emoji: string) => void; serverId?: string }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const popup = useKeptInside<HTMLDivElement>(open, () => ref.current?.closest('form'))
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={t('Add an emoji')} aria-expanded={open} title={t('Emoji')} disabled={disabled} onClick={() => setOpen(!open)}
        className={`${tool} ${open ? 'bg-selected text-ink' : toolIdle}`}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" /></svg>
      </button>
      {open && (
        <div ref={popup} data-leave className="absolute bottom-[calc(100%+8px)] left-0 z-30">
          <div className="animate-from-bottom"><EmojiPicker onPick={onPick} serverId={serverId} onPickCustom={serverId ? (e) => onPick(`:${e.name}: `) : undefined} /></div>
        </div>
      )}
    </div>
  )
}

/** Seconds until then, ticking every second (0 once it's passed). */
function useSecondsUntil(until: string | null | undefined) {
  const [now, setNow] = useState(Date.now())
  const left = until ? Math.max(0, Math.ceil((new Date(until).getTime() - now) / 1000)) : 0
  useEffect(() => {
    if (!left) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [left > 0]) // eslint-disable-line react-hooks/exhaustive-deps
  return left
}

const clock = (t: TFunction, seconds: number) => seconds >= 3600
  ? t('{{hours}}h {{minutes}}m', { hours: Math.floor(seconds / 3600), minutes: Math.ceil((seconds % 3600) / 60) })
  : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
const timeOf = clockTime

/** A line above the composer saying why it can't post (3.48). */
function PostingNotice({ tone, pause, children }: { tone: 'note' | 'error'; pause?: boolean; children: React.ReactNode }) {
  return (
    <p role="status" className={`mb-2 flex items-start gap-2.5 rounded-12 px-3.5 py-2.5 text-sm leading-normal ${tone === 'error' ? 'border border-danger-line bg-danger-soft text-danger-ink' : 'bg-sidebar text-ink-soft'}`}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0" aria-hidden="true">
        {/* (a pause sign for posting paused by an instance Admin, 0.9.21) */}
        {pause ? <><circle cx="12" cy="12" r="9" /><path d="M10 9v6M14 9v6" /></> : tone === 'error' ? <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5h.01" /></> : <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>}
      </svg>
      <span>{children}</span>
    </p>
  )
}

/** Posting waits on accepting About <instance> (3.51): reading still works. */
function AcceptAboutNotice() {
  const { t } = useTranslation()
  // (no name yet: "This instance", each sentence whole, 0.9.20)
  const name = useInstanceStore((s) => s.info?.name)
  const newsAt = useInstanceStore((s) => s.info?.about.newsAt)
  const acceptedBefore = useAuthStore((s) => s.user?.aboutAcceptedVersion != null)
  const date = newsAt ? shortDate(newsAt) : null
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-12 border border-accent/25 bg-accent-soft px-3.5 py-2.5 text-sm leading-normal roomy:flex-nowrap">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-hidden="true"><path d="M7 4h11v13a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1h11v1a3 3 0 0 0 3 3" /><path d="M7 4a2 2 0 0 0-2 2v10M10 8h5M10 11.5h5" /></svg>
      <span className="min-w-0 flex-1">
        {acceptedBefore
          ? name
            ? date
              ? <Trans t={t}><strong>{{ name }}’s rules changed on {{ date }}.</strong> Read the change and accept it to post again. You can still read everything.</Trans>
              : <Trans t={t}><strong>{{ name }}’s rules changed.</strong> Read the change and accept it to post again. You can still read everything.</Trans>
            : date
              ? <Trans t={t}><strong>This instance’s rules changed on {{ date }}.</strong> Read the change and accept it to post again. You can still read everything.</Trans>
              : <Trans t={t}><strong>This instance’s rules changed.</strong> Read the change and accept it to post again. You can still read everything.</Trans>
          : name
            ? <Trans t={t}><strong>Accept {{ name }}’s rules to post.</strong> You can still read everything.</Trans>
            : <Trans t={t}><strong>Accept this instance’s rules to post.</strong> You can still read everything.</Trans>}
      </span>
      <Link to="/about" className="flex h-10 shrink-0 items-center rounded-10 bg-accent px-4 text-sm font-semibold text-on-accent no-underline hover:bg-accent-dark w-full justify-center roomy:w-auto roomy:justify-start">{t('Read and accept')}</Link>
    </div>
  )
}

/** Posting here waits on accepting the server's rules (3.53): reading still works. */
function ServerRulesNotice({ serverId, changed }: { serverId: string; changed: boolean }) {
  const { t } = useTranslation()
  // (no name: "This server", each sentence whole, 0.9.20)
  const name = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-12 border border-accent/25 bg-accent-soft px-3.5 py-2.5 text-sm leading-normal roomy:flex-nowrap">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-hidden="true"><path d="M7 4h11v13a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1h11v1a3 3 0 0 0 3 3" /><path d="M7 4a2 2 0 0 0-2 2v10M10 8h5M10 11.5h5" /></svg>
      <span className="min-w-0 flex-1">
        {changed
          ? name
            ? <Trans t={t}><strong>{{ name }}’s rules changed.</strong> Read the change and accept it to post again. You can still read everything.</Trans>
            : <Trans t={t}><strong>This server’s rules changed.</strong> Read the change and accept it to post again. You can still read everything.</Trans>
          : name
            ? <Trans t={t}><strong>Accept {{ name }}’s rules to post here.</strong> You can read everything until then.</Trans>
            : <Trans t={t}><strong>Accept this server’s rules to post here.</strong> You can read everything until then.</Trans>}
      </span>
      <Link to={`/servers/${serverId}/welcome`} className="flex h-10 shrink-0 items-center rounded-10 bg-accent px-4 text-sm font-semibold text-on-accent no-underline hover:bg-accent-dark w-full justify-center roomy:w-auto roomy:justify-start">{t('Read and accept')}</Link>
    </div>
  )
}

/** Enter sends, Shift+Enter adds a new line; the box grows with what's in it. */
export function Composer({ serverId, channelId, channelName, disabled: connecting, locked, asAdmin, parentId, dmName, dmPeople, placeholder, textOnly, draftIn = 'device' }: {
  serverId: string; channelId: string; channelName: string; disabled: boolean; locked?: string; asAdmin?: boolean; parentId?: string
  // An encrypted conversation (0.9.2): files sealed on this device, no alt text; from 0.9.18 polls sealed too, once
  // every device in it reads the newer format, and a line under the box when a link is typed
  textOnly?: boolean
  // Where what is typed here and not sent is remembered (lib/drafts.ts): on the device, or for this visit only in an
  // encrypted conversation ('memory') and in one that has not yet said whether it is encrypted ('unknown')
  draftIn?: 'device' | 'memory' | 'unknown'
  // Instead of the default (a forum post: "Reply to this post")
  placeholder?: string
  // A direct message with this person (2.3): no mentions
  dmName?: string
  // A group (2.8): who's who, for the typing line
  dmPeople?: Record<string, string>
}) {
  const { t } = useTranslation()
  // Your standing in this server (3.48): timed out, or still a new member.
  const inServer = !!serverId && !dmName && !dmPeople
  const standing = useSafetyStore((s) => (inServer ? s.standing[serverId] : undefined))
  const loadStanding = useSafetyStore((s) => s.loadStanding)
  useEffect(() => { if (inServer) void loadStanding(serverId) }, [inServer, serverId, loadStanding])
  const timedOutLeft = useSecondsUntil(standing?.timedOutUntil)
  const newMemberLeft = useSecondsUntil(standing?.newMemberUntil)
  // A message the server just refused here, and why.
  const refusalKey = parentId ? `thread:${parentId}` : channelId
  const refusal = useSafetyStore((s) => s.refusals[refusalKey])
  const clearRefusal = useSafetyStore((s) => s.clear)
  const refusalLeft = useSecondsUntil(refusal?.until)
  useEffect(() => {
    if (refusal?.until && refusalLeft === 0 && refusal.code !== 'WORD_FILTER' && refusal.code !== 'LINK_RULE') clearRefusal(refusalKey)
  }, [refusal, refusalLeft, refusalKey, clearRefusal])

  // Posting paused by an instance Admin (0.9.21): for everyone in the server, its Principal and staff included; an
  // instance Admin looking in can still post, to explain. From the server's locks, which change live (server:locks).
  const pauseLock = useLock(serverId, 'posting')
  const paused = inServer ? pauseLock : undefined
  // Locked: you can't post here yet, and why (shown as the placeholder).
  const standingLock = paused && !asAdmin ? t('Posting is paused by an instance Admin')
    : timedOutLeft > 0
    ? t('You’re timed out here until {{time}}. You can still read.', { time: timeOf(standing!.timedOutUntil!) })
    // A moderator looks at your account first (0.9.18, part four): no time to promise, so before the wait's
    : standing?.heldForModerators ? t('A moderator looks at your account before you post here. You can read meanwhile.')
    : newMemberLeft > 0 ? t('New members read for a while first. You can post in {{wait}}.', { wait: clock(t, newMemberLeft) })
    // Locked down after a raid alert, and you joined during it (0.9.18, part seven): said before anything is sent
    : standing?.lockdownHeld ? t('This server is locked down after a burst of new members. You can post when it lifts.') : undefined
  // About <instance> changed in a way that matters, or was never accepted (0.7.2).
  const mustAccept = useMustAcceptAbout()
  // This server's rules wait to be accepted (0.7.3).
  const owesRules = inServer && !!standing?.mustAcceptRules
  const lockedWhy = locked ?? (mustAccept || owesRules ? t('Accept the rules to post') : undefined) ?? standingLock
  const disabled = connecting || !!lockedWhy
  const slowFor = refusal?.code === 'SLOW_MODE' ? refusalLeft : 0
  // What was typed here and not sent is in the box again (lib/drafts.ts): read once, as the box is made. Every place
  // has a box of its own, so this is that place's draft and no other's.
  const [draft] = useState(() => draftOf(useAuthStore.getState().user?.id, refusalKey))
  const [text, setText] = useState(draft?.text ?? '')
  const takeDraft = useSafetyStore((s) => s.takeDraft)
  // Put a refused message's text back to edit.
  useEffect(() => {
    if (!refusal?.draft) return
    const draft = takeDraft(refusalKey)
    if (draft) setText((was) => was || draft)
  }, [refusal, refusalKey, takeDraft])
  const user = useAuthStore((s) => s.user)
  const send = useMessageStore((s) => s.send)
  const typing = useTypingSignal(channelId)
  // In a private channel, only people who can see it can be mentioned (0.9.0:
  // the picker searches the people cache, or the server for a large server).
  const privateId = usePrivateChannelId(serverId, channelId)
  const counts = useMemberCounts(serverId, inServer ? channelId : undefined)
  // (unknown: "this server", given to the pickers as their sentences need it, 0.9.20)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  const uploads = useUploads(channelId)
  const input = useRef<HTMLTextAreaElement>(null)
  const tools = useRef<HTMLDivElement>(null)
  // The page's own box (not a thread's) tells the columns beside it how much room it has to spare (0.9.18)
  useChatRoom(tools, !parentId)
  // A box that opens on a draft. Its caret is after the last word, where writing goes on, for whenever the keyboard
  // comes to it (the box is not focused here); set before the box is fitted, which then shows the end of a long
  // draft. And the list above it placed itself a moment ago, in this same drawing, over a box one line tall: where
  // it stood at its end is noted here, and given back below once the box has its height, so the newest message is
  // not left under the box (a list held at its "New" line is not at its end: it keeps its own place).
  const listAbove = useRef<{ list: HTMLElement; tall: number } | null>(null)
  useLayoutEffect(() => {
    const el = input.current
    if (!el || !draft?.text) return
    el.setSelectionRange(el.value.length, el.value.length)
    let list: HTMLElement | null = null
    for (let up = el.parentElement; up && !list; up = up.parentElement) list = up.querySelector<HTMLElement>('.chat-scroll')
    if (list && list.scrollHeight - list.scrollTop - list.clientHeight < 80) listAbove.current = { list, tall: list.clientHeight }
  }, [draft])
  // The tools take the row below once the text passes one line. Before the box is fitted: it changes how wide the text is.
  useToolsBelow(input, tools, text, uploads.uploads.length > 0)
  // The box grows upward with what's written, to about half the window; then it scrolls.
  useAutoGrow(input, text)
  // A locked box says why in its placeholder, which can run past one line and arrives after the box was fitted: fit it again.
  useLayoutEffect(() => { if (input.current) fitHeight(input.current) }, [lockedWhy, connecting])
  // The box that opened on a draft has its height now: the list it took the room from is back at its end, before
  // anything is painted (the list's own watcher would do it a frame late, and its scroll handler would first read
  // the gap as the reader having scrolled up).
  useLayoutEffect(() => {
    const was = listAbove.current
    listAbove.current = null
    if (was && was.list.clientHeight < was.tall) was.list.scrollTop += was.tall - was.list.clientHeight
  }, [draft])
  // @everyone, @here and roles (0.7.5): every role with Mention everyone, mentionable ones otherwise.
  const mentionsAll = useCan(serverId, Permissions.MENTION_EVERYONE) && !dmName && !dmPeople
  const [roles, setRoles] = useState<MentionableRole[]>([])
  useEffect(() => {
    if (!inServer) return
    let live = true
    api.get<{ roles: (MentionableRole & { isEveryone: boolean })[] }>(`/api/servers/${serverId}/roles`)
      .then(({ roles }) => live && setRoles(roles.filter((r) => !r.isEveryone))).catch(() => {})
    return () => { live = false }
  }, [serverId, inServer])
  const mentions = useMentionPicker({
    input, text, serverId: inServer ? serverId : undefined, channelId: privateId, me: user?.id, serverName, everyone: mentionsAll, roles: inServer ? roles : [], channelName,
    online: counts.online ?? 0, count: counts.total ?? 0,
    setText: (next) => { setText(next); typing.typed(next) },
    picked: draft?.picked,
  })
  // The draft follows the box: kept as it changes, forgotten when the box is empty (sent, or emptied by hand). Memory
  // at every change, the device's storage a moment later (lib/drafts.ts); nothing is drawn again for it.
  const myId = user?.id
  const pickedNow = mentions.picked
  // Typed in an encrypted conversation (0.10.0): marked as it's typed, not as it's sent. The conversation may stop being
  // encrypted before Send, and then these words go nowhere unencrypted, in the app or in storage, without being asked.
  const underLock = useRef(!!draft?.underLock)
  useEffect(() => {
    if (!text.trim()) underLock.current = false
    // (a stage's chat is text only too, in a server, where nothing is ever encrypted: marked, it would never be sent)
    else if (textOnly && !inServer) underLock.current = true
    keepDraft(myId, refusalKey, text, pickedNow, draftIn, underLock.current)
  }, [myId, refusalKey, text, pickedNow, draftIn, textOnly, inServer])

  // Mention from someone's menu (0.9.18): offered while this box can be written in; "@Name " where the cursor is, picked
  // as the list would pick it
  useEffect(() => (inServer && !disabled ? composerOpen(channelId, parentId ?? null) : undefined), [inServer, disabled, channelId, parentId])
  useEffect(() => {
    if (!inServer) return
    return onMentionAsk((ask) => {
      if (ask.channelId !== channelId || ask.parentId !== (parentId ?? null)) return
      const el = input.current
      const at = el ? el.selectionStart : text.length
      const end = el ? el.selectionEnd : text.length
      const words = `@${ask.name} `
      const next = text.slice(0, at) + words + text.slice(end)
      if (next.length > MAX) return
      setText(next)
      typing.typed(next)
      mentions.setPicked((was) => [...was, { id: ask.id, name: ask.name }])
      requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + words.length, at + words.length) })
    })
  })

  // An emoji from the picker goes in where the cursor is.
  const insert = (emoji: string) => {
    const el = input.current
    const at = el ? el.selectionStart : text.length
    const end = el ? el.selectionEnd : text.length
    const next = text.slice(0, at) + emoji + text.slice(end)
    if (next.length > MAX) return
    setText(next)
    typing.typed(next)
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + emoji.length, at + emoji.length) })
  }

  // Files (3.18): a direct message takes them; in a server it's a permission.
  const attachAllowed = useCan(serverId, Permissions.ATTACH_FILES)
  const canAttach = !disabled && (!!dmName || attachAllowed)
  const picker = useRef<HTMLInputElement>(null)
  // The channel's composer takes files dropped anywhere on the page; a thread's, on itself.
  const dropping = useFileDrop(canAttach && !parentId, uploads.add)

  // Polls (0.7.5): Create polls in a server; anyone in a direct message.
  const pollsAllowed = useCan(serverId, Permissions.CREATE_POLLS)
  // In an encrypted conversation (0.9.18), sealed, once every device in it reads the format that carries a poll
  const sealing = useE2eeStore((s) => s.conversations[channelId])
  // …and none while a conversation that stopped being encrypted hasn't been answered for (0.10.0): nothing goes plain unasked
  const lockHeld = useE2eeStore((s) => s.lockHeld(channelId))
  const canPoll = textOnly || lockHeld ? !!sealing && sealing.encryption === 'on' && sealing.format >= 2 && sealing.canSend : (!!dmName || !!dmPeople || pollsAllowed)
  const instanceName = useInstanceStore((s) => s.info?.name)
  // A link typed in an encrypted conversation (0.9.18): nothing asks for a preview of it, and the line under the box says why
  const typedLink = useMemo(() => !!textOnly && text.includes('.') && linksIn(text).length > 0, [textOnly, text])
  const [polling, setPolling] = useState(false)
  // On phones the buttons sit beside the field, which is narrow: a short placeholder, so it doesn't wrap.
  const desktop = useDesktop()
  const serverEmoji = useServerEmoji(dmName || dmPeople ? undefined : serverId)
  // :sa offers emoji by name as you type (0.7.7).
  const emojiAuto = useEmojiAutocomplete({ input, text, setText, serverEmoji, serverName: serverName ?? t('this server') })

  // A direct message has no server's emoji or GIFs to offer.
  const pickerServer = dmName || dmPeople ? undefined : serverId
  // A GIF is sent as soon as it's picked.
  const sendGif = (url: string) => { if (user) send(channelId, url, { id: user.id, name: user.name, image: myAvatar(user) }, parentId) }

  const submit = () => {
    // :name: for the server's own emoji becomes its token (0.7.7).
    const content = emojiToTokens(toStored(text, mentions.picked), serverEmoji).trim()
    if ((!content && !uploads.ready) || !user || disabled || slowFor > 0 || uploads.busy || uploads.blocked) return
    clearRefusal(refusalKey)
    typing.stop()
    const sensitive = uploads.sensitive
    send(channelId, content, { id: user.id, name: user.name, image: myAvatar(user) }, parentId, uploads.take(), { sensitive, underLock: underLock.current })
    setText('')
    mentions.setPicked([])
  }
  // Nothing to send, or not yet: Send is an outline until there is.
  const cantSend = disabled || slowFor > 0 || (!text.trim() && !uploads.ready) || uploads.busy || uploads.blocked
  // It tightens once as that changes (0.9.13, board 15.6), and only after it has been without: a message box that
  // opens on a draft (what was left unsent, or a refused message put back) is simply drawn. Waiting for the channel to load is not being
  // without, or Send would tighten as soon as it had loaded. Every place has a box of its own (a channel's view,
  // a thread, a post and a conversation's box are each keyed by what they are), so this starts over with the place.
  const [loosened, setLoosened] = useState(false)
  useEffect(() => { if (cantSend && !connecting) setLoosened(true) }, [cantSend, connecting])
  // A touch screen's edit here (0.10.2, board 18.50): its Cancel and Save take this box's place until it ends; what's
  // typed here stays, out of sight
  const editBar = useEditBarHere(channelId, parentId ?? null)

  return (
    <>
    {editBar.slot}
    <div className={`shrink-0 ${editBar.here ? 'hidden' : ''}`}>
      {/* Its margins go by its own width, not the window's: a narrow column
          (a thread, a squeezed chat) gets the tight ones. The container
          traps fixed children, so the dialog and drop target sit outside it. */}
      {polling && <PollDialog channelId={channelId} parentId={parentId} where={dmName ? t('in your messages with {{name}}', { name: dmName }) : parentId ? t('in this thread') : t('in {{channel}}', { channel: `#${channelName}` })} onClose={() => setPolling(false)} />}
      <div className="composer-room relative z-20">
      <div className="composer-pad px-2.5 pb-2.5 max-md:pt-2 roomy:px-12 roomy:pb-3">
      {mustAccept && <AcceptAboutNotice />}
      {!mustAccept && owesRules && <ServerRulesNotice serverId={serverId} changed={!!standing?.acceptedRulesBefore} />}
      {/* A filter's or (0.9.12) a link rule's refusal brings its own sentence: which word, whose rule, a timeout if there was one */}
      {refusal && (refusal.code === 'WORD_FILTER' || refusal.code === 'LINK_RULE') && <PostingNotice tone="error">{refusal.message}</PostingNotice>}
      {refusal && refusal.code === 'SPAM_LIMIT' && <PostingNotice tone="error">{refusal.message}</PostingNotice>}
      {refusal && (refusal.code === 'NEW_MEMBER_EMAIL' || refusal.code === 'LOCKDOWN' || (refusal.code === 'HELD_MEMBER' && !standing?.heldForModerators) || (refusal.code === 'PAUSED' && !paused)) && <PostingNotice tone="note" pause={refusal.code === 'PAUSED'}>{refusal.message}</PostingNotice>}
      {paused && (asAdmin
        ? <PostingNotice tone="note" pause>{serverName
          ? <Trans t={t}><strong>Posting is paused for everyone else in {{ server: serverName }}.</strong> You’re looking in as an instance Admin, so you can post here to explain.</Trans>
          : <Trans t={t}><strong>Posting is paused for everyone else in this server.</strong> You’re looking in as an instance Admin, so you can post here to explain.</Trans>}</PostingNotice>
        : <PostingNotice tone="note" pause>{paused.reason
          ? <Trans t={t}><strong>Posting is paused by an instance Admin:</strong> {{ reason: paused.reason.replace(/\.+$/, '') }}. You can still read here, and voice channels stay open.</Trans>
          : <Trans t={t}><strong>Posting is paused by an instance Admin.</strong> You can still read here, and voice channels stay open.</Trans>}</PostingNotice>)}
      {slowFor > 0 && <PostingNotice tone="note"><Trans t={t}><strong>Slow mode is on.</strong> You can send again in {{ wait: clock(t, slowFor) }}.</Trans></PostingNotice>}
      {!paused && timedOutLeft > 0 && <PostingNotice tone="note"><Trans t={t}><strong>You’re timed out here until {{ time: timeOf(standing!.timedOutUntil!) }}.</strong> You can still read, but not post, react or join calls.</Trans></PostingNotice>}
      {!paused && !timedOutLeft && standing?.heldForModerators && <PostingNotice tone="note"><Trans t={t}><strong>A moderator looks at your account first.</strong> You can read here meanwhile, and post once they let you in.</Trans></PostingNotice>}
      {!paused && !timedOutLeft && !newMemberLeft && !standing?.heldForModerators && standing?.lockdownHeld && refusal?.code !== 'LOCKDOWN' && <PostingNotice tone="note"><Trans t={t}><strong>This server is locked down after a burst of new members.</strong> You joined during it, so your messages wait until the lockdown lifts.</Trans></PostingNotice>}
      {!paused && !timedOutLeft && !standing?.heldForModerators && newMemberLeft > 0 && <PostingNotice tone="note"><Trans t={t}><strong>Welcome.</strong> New members read for a while before posting. You can post in {{ wait: clock(t, newMemberLeft) }}.</Trans></PostingNotice>}
      <form
        onSubmit={(e) => { e.preventDefault(); submit() }}
        className={`group/box relative flex flex-wrap items-end rounded-14 border bg-surface focus-within:outline focus-within:outline-2 focus-within:-outline-offset-1 ${asAdmin ? 'border-danger focus-within:border-danger focus-within:outline-danger' : 'border-edge focus-within:border-accent focus-within:outline-accent'}`}
      >
        {mentions.popup}
        {emojiAuto.popup}
        <input ref={picker} type="file" multiple hidden onChange={(e) => { uploads.add([...(e.target.files ?? [])]); e.target.value = '' }} />
        {!desktop && (
          <PhoneAdd disabled={disabled} serverId={pickerServer} channelId={channelId} onFiles={canAttach ? () => picker.current?.click() : undefined}
            onEmoji={insert} onGif={sendGif} onPoll={canPoll ? () => setPolling(true) : undefined} />
        )}
        <div className={`min-w-0 group-data-[below]/box:basis-full ${desktop ? 'flex-[999_1_240px]' : 'flex-[999_1_150px] group-data-[below]/box:order-first'}`}>
        <UploadTray uploads={uploads.uploads} onRemove={uploads.remove} onRelease={uploads.release} {...(!textOnly && { onAlt: uploads.setAlt, sensitive: uploads.sensitive, onSensitive: uploads.setSensitive })} />
        <label htmlFor={parentId ? 'thread-composer' : 'composer'} className="sr-only">{dmName ? t('Message {{name}}', { name: dmName, context: 'box' }) : parentId ? t('Reply in thread') : t('Message {{channel}}', { channel: `#${channelName}` })}</label>
        <textarea
          id={parentId ? 'thread-composer' : 'composer'}
          ref={input}
          rows={1}
          // (a box that is locked says why in its placeholder, which words in it would hide: a draft waits unseen until it opens)
          value={lockedWhy ? '' : text}
          maxLength={MAX}
          disabled={disabled}
          // Locked for good, not connecting: where the keyboard lands on arrival waits a second for it, not five (Arrive.tsx)
          data-locked={lockedWhy ? '' : undefined}
          placeholder={lockedWhy ?? (connecting ? t('Connecting…') : placeholder ? placeholder : dmName ? t('Message {{name}}', { name: dmName, context: 'box' }) : parentId ? t('Reply', { context: 'box' })
            : asAdmin ? t('Write to {{channel}} as an instance Admin', { channel: `#${channelName}` }) : desktop ? t('Write to {{channel}}', { channel: `#${channelName}` }) : t('Write…'))}
          {...mentions.comboboxProps}
          onSelect={() => { mentions.track(); emojiAuto.track() }}
          onClick={() => { mentions.track(); emojiAuto.track() }}
          onChange={(e) => { setText(e.target.value); typing.typed(e.target.value); mentions.track(); emojiAuto.track(); if (refusal?.code === 'WORD_FILTER' || refusal?.code === 'LINK_RULE') clearRefusal(refusalKey) }}
          onPaste={(e) => {
            // A pasted image (a screenshot) is a file for the message.
            const files = [...e.clipboardData.files]
            if (!files.length || !canAttach) return
            e.preventDefault()
            uploads.add(files)
          }}
          onDragOver={(e) => { if (canAttach && parentId && e.dataTransfer.types.includes('Files')) e.preventDefault() }}
          onDrop={(e) => { if (canAttach && parentId && e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); uploads.add([...e.dataTransfer.files]) } }}
          onBlur={typing.stop}
          onKeyDown={(e) => {
            if (mentions.onKeyDown(e)) return
            if (emojiAuto.onKeyDown(e)) return
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
          className={`block w-full min-w-0 resize-none bg-transparent text-base text-ink outline-none placeholder:text-muted ${desktop
            ? 'max-h-[min(45vh,24rem)] px-[18px] py-[15px] group-data-[below]/box:pb-[3px] group-data-[below]/box:pt-[13px]'
            : 'max-h-48 py-3.5 pl-1.5 pr-3.5 group-data-[below]/box:pb-0.5 group-data-[below]/box:pl-3.5 group-data-[below]/box:pt-3'}`}
        />
        </div>
        <div ref={tools} className={`flex min-w-0 flex-[1_1_auto] items-center ${desktop ? 'px-2 py-[9px] group-data-[below]/box:pb-2 group-data-[below]/box:pt-[5px]' : 'p-1 group-data-[below]/box:pl-0 group-data-[below]/box:pt-0.5'}`}>
          {desktop && canAttach && (
            <button type="button" aria-label={t('Attach files')} title={t('Attach files')} onClick={() => picker.current?.click()} className={`${tool} ${toolIdle}`}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
          )}
          {desktop && <EmojiButton disabled={disabled} onPick={insert} serverId={pickerServer} />}
          {desktop && <GifButton disabled={disabled} serverId={pickerServer} channelId={channelId} onPick={sendGif} />}
          {desktop && canPoll && (
            <button type="button" aria-label={t('Create a poll')} title={t('Poll')} disabled={disabled} onClick={() => setPolling(true)} className={`${tool} ${toolIdle}`}>
              <PollIcon size={20} />
            </button>
          )}
          {desktop && <FormattingHelp disabled={disabled} />}
          {/* What's left of the row, so Send is at its right end; near the limit it says how much room is left. */}
          <div className="min-w-0 flex-1 truncate text-right text-xs text-muted">{text.length > MAX - 200 && t('{{count}} left', { count: MAX - text.length })}</div>
          {desktop && !dmName && <button type="button" aria-label={t('Mention someone')} title={t('Mention someone')} disabled={disabled} onClick={mentions.startMention} className={`${tool} ${toolIdle}`}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" /></svg>
          </button>}
          <button
            type="submit"
            disabled={cantSend}
            title={uploads.blocked ? t('Remove the files that can’t be sent') : uploads.busy ? t('Sends when the uploads finish') : undefined}
            aria-label={t('Send')}
            className={`flex shrink-0 items-center justify-center whitespace-nowrap border text-[15px] font-semibold tabular-nums transition-[color,background-color,border-color,box-shadow] ${cantSend ? 'cursor-not-allowed border-faint text-muted' : `border-accent bg-accent text-on-accent hover:border-accent-dark hover:bg-accent-dark ${loosened ? 'send-tighten' : ''}`} ${desktop ? 'ml-1.5 h-9 rounded-10 px-4' : `ml-1 h-11 rounded-11 px-[18px] ${reach} before:-inset-px`}`}
          >
            {slowFor > 0 ? clock(t, slowFor) : t('Send')}
          </button>
        </div>
      </form>
      {typedLink && (
        <p className="mt-1.5 flex items-start gap-1.5 px-1.5 text-xs leading-snug text-muted">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-px shrink-0"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          <span>{instanceName
            ? t('No preview: links aren’t previewed in an encrypted conversation, so {{instance}} never learns one was shared.', { instance: instanceName })
            : t('No preview: links aren’t previewed in an encrypted conversation, so this instance never learns one was shared.')}</span>
        </p>
      )}
      <TypingLine serverId={serverId} channelId={channelId} dmName={dmName} dmPeople={dmPeople} />
      </div>
      </div>
      {dropping && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-3 z-50 flex flex-col items-center justify-center gap-3 rounded-20 border-2 border-dashed border-accent bg-accent-soft/95 text-accent-ink animate-fade md:inset-6">
          <span className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-accent text-on-accent">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M5 20h14" /></svg>
          </span>
          <span className="px-6 text-center font-display text-[28px] font-semibold">{dmName ? t('Drop to attach to your message to {{name}}', { name: dmName }) : t('Drop to attach to your message in {{channel}}', { channel: `#${channelName}` })}</span>
          <span className="px-6 text-center text-[15px] text-ink-soft">{t('Up to {{max}} files at a time, {{mb}} MB each. Images show in the message; other files as a download.', { max: MAX_ATTACHMENTS_PER_MESSAGE, mb: uploads.limitMb })}</span>
        </div>
      )}
    </div>
    </>
  )
}
