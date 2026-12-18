import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { DASHBOARD, Permissions, type ServerRemoval } from '@slandr/shared'
import { AppShell } from '../components/layout/AppShell'
import { PhoneBar, barTool } from '../components/layout/PhoneBar'
import { FitText, headName } from '../components/ui/FitText'
import { Drawer } from '../components/ui/Sheet'
import { useDrawerSwipe } from '../components/ui/useDrawerSwipe'
import { MessageBones } from '../components/ui/Bones'
import { useWide } from '../lib/media'
import { useMembersPanel } from '../lib/membersPanel'
import { HeadTools, PanelTools, useSideSlot, type HeadTool } from '../components/layout/SidePanel'
import { ChannelSidebar } from '../components/layout/ChannelSidebar'
import { MessageList } from '../components/chat/MessageList'
import { Composer } from '../components/chat/Composer'
import { VerifyBanner } from '../components/chat/VerifyBanner'
import { AdminViewBanner } from '../components/chat/AdminViewBanner'
import { LockdownBanner } from '../components/chat/LockdownBanner'
import { AgeGate } from '../components/channel/AgeGate'
import { useMustVerify } from '../lib/verification'
import { useInstanceStore } from '../stores/instanceStore'
import { MembersPanel } from '../components/chat/MembersPanel'
import { useChannelSubscription } from '../hooks/useChannelSubscription'
import { rememberChannel } from '../lib/lastChannel'
import { markRead, useUnreadMarks } from '../lib/readState'
import { useChannelCan, useIsMyServer, useServerStore } from '../stores/serverStore'
import { api, inBackground } from '../lib/api'
import NotFoundPage, { NothingHere } from './NotFound'
import { ThreadPanel } from '../components/chat/ThreadPanel'
import { PinnedPanel } from '../components/chat/PinnedPanel'
import { FollowedThreadsPanel } from '../components/chat/FollowedThreadsPanel'
import { useTitle } from '../lib/title'
import { useFollowedThreadsStore } from '../stores/followedThreadsStore'
import { JoinStepsGate } from '../components/onboarding/JoinSteps'
import { CallBanner } from '../components/voice/CallBanner'
import { ForumBody } from '../components/forum/ForumBody'
import { ForumMark, MediaIcon } from '../components/forum/parts'
import { StageView } from '../components/voice/StageView'
import type { Channel as ChannelInfo } from '../lib/types'

// A voice channel's page and a pages channel's are large, and a text channel needs neither (0.9.13): each is fetched
// when a channel of its kind is opened. Until it arrives: what the channel shows while it isn't known yet.
const VoiceChannelView = lazy(() => import('../components/voice/VoiceChannelView').then((m) => ({ default: m.VoiceChannelView })))
const PagesView = lazy(() => import('../components/pages/PagesView').then((m) => ({ default: m.PagesView })))
function ViewLoading() {
  const { t } = useTranslation()
  return <MessageBones label={t('Loading the channel')} />
}

export function useServerData(serverId: string) {
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const channels = useServerStore((s) => s.channels[serverId])
  const loadChannels = useServerStore((s) => s.loadChannels)
  const loadAccess = useServerStore((s) => s.loadAccess)
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    if (!serversLoaded) inBackground(loadServers())
  }, [serversLoaded, loadServers])
  const mine = useIsMyServer(serverId)
  useEffect(() => {
    setMissing(false)
    if (!mine) return setMissing(true)
    if (!channels) loadChannels(serverId).catch(() => setMissing(true))
  }, [serverId, channels, loadChannels, mine])
  // Not (or no longer) yours: if you were removed or banned, say so (3.7),
  // even when the live event was missed.
  const navigate = useNavigate()
  useEffect(() => {
    if (!missing) return
    let current = true
    api.get<{ removal: ServerRemoval | null }>(`/api/servers/${serverId}/my-removal`)
      .then(({ removal }) => { if (current && removal) navigate(`/removed/${serverId}`, { replace: true, state: removal }) })
      .catch(() => {})
    return () => { current = false }
  }, [missing, serverId, navigate])
  // What you can do here decides which controls show.
  useEffect(() => {
    if (mine) inBackground(loadAccess(serverId))
  }, [serverId, loadAccess, mine])

  return { channels, missing }
}

// A server with no channels (yet): nothing's wrong, there's just nowhere to go.
function NoChannels() {
  const { t } = useTranslation()
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <h1 className="font-display text-3xl font-semibold">{t('No channels yet')}</h1>
      <p className="text-muted">{t('This server has no channels yet.')}</p>
      <Link to="/home" className="font-semibold text-accent">{t('Go to {{page}}', { page: t(DASHBOARD) })}</Link>
    </main>
  )
}

/** /channels/:serverId → the server's first channel. */
export function ServerRedirect() {
  const { serverId = '' } = useParams()
  const { t } = useTranslation()
  const { channels, missing } = useServerData(serverId)
  // The first text channel (voice and pages channels come after them in the list).
  const first = channels?.find((c) => c.type === 'text') ?? channels?.find((c) => c.type !== 'category')
  if (first) return <Navigate to={`/channels/${serverId}/${first.id}`} replace />
  if (missing) return <NotFoundPage />
  return (
    <AppShell serverId={serverId}>
      {channels ? <NoChannels /> : <MessageBones label={t('Loading the server')} />}
    </AppShell>
  )
}

function ChannelView({ serverId, channelId, name, topic, lastReadAt, onOpenChannels, forum }: { serverId: string; channelId: string; name: string; topic: string | null; lastReadAt?: string; onOpenChannels: () => void; forum?: ChannelInfo }) {
  const { t } = useTranslation()
  // Where you'd left off when you opened it; the divider stays put while you
  // read, and the channel opens at it (0.9.13). A channel that appeared live
  // has no read time: all of it is new.
  const [newAfter] = useState(lastReadAt)
  // Marked unread here (0.9.18): the line moves to the message it was marked from, at once
  const marked = useUnreadMarks((s) => s.marks[channelId])
  const [line, setLine] = useState(newAfter)
  const [seenMark] = useState(marked?.n)
  useEffect(() => { if (marked && marked.n !== seenMark) setLine(marked.at) }, [marked, seenMark])
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  useTitle(`#${name}`, serverName)
  const status = useChannelSubscription(serverId, channelId, forum ? undefined : newAfter)
  // The right panel (3.2): Members, a Thread, Pinned (3.1), or closed.
  // ?thread= opens a thread (a reply's notification links there), ?pins=1
  // the pins, and ?message= brings a message into view (a search result or
  // a pin, opened), in the thread if there's one.
  const [params, setParams] = useSearchParams()
  const threadId = params.get('thread')
  const pinsOpen = params.get('pins') === '1'
  // Threads you follow in this server (3.23)
  const threadsOpen = params.get('threads') === '1'
  const focusId = params.get('message')
  // Members are a column where there's room for one, as it was last left on this device (0.9.12: it used to open
  // again at every channel); a phone opens them as a sheet, for the moment.
  const wide = useWide()
  // The panels are a column over this header's end and beside the messages (0.9.13; since 0103-first-hour they never
  // cover the messages, which re-wrap at their edge)
  const slot = useSideSlot()
  // A panel that is there when the channel opens (the members, as they were left) is simply there: nothing slides or fades
  // (the mark comes off after the first paint without a second render of the view)
  const frameRef = useRef<HTMLDivElement>(null)
  useEffect(() => { frameRef.current?.removeAttribute('data-arriving') }, [])
  // A thread you follow has new replies (0.7.0): checked when the server opens.
  const threadsUnread = useFollowedThreadsStore((s) => !!s.unread[serverId])
  useEffect(() => { if (serverId) void useFollowedThreadsStore.getState().load(serverId) }, [serverId])
  const columnOpen = useMembersPanel((s) => s.open)
  const setColumnOpen = useMembersPanel((s) => s.set)
  const [sheetOpen, setSheetOpen] = useState(false)
  const membersOpen = wide ? columnOpen : sheetOpen
  const setMembersOpen = wide ? setColumnOpen : setSheetOpen
  const [lost, setLost] = useState(false)
  const membersShown = membersOpen && !threadId && !pinsOpen && !threadsOpen
  const openThread = useCallback((parentId: string) => setParams({ thread: parentId }), [setParams])
  // A forum (0.9.11): a post opens where a thread would, in the channel's own column; ?new=1 is the form for one.
  const writing = !!forum && params.get('new') === '1'
  const writePost = useCallback(() => setParams({ new: '1' }), [setParams])
  const closeThread = useCallback(() => setParams({}), [setParams])
  const openPins = useCallback(() => setParams({ pins: '1' }), [setParams])
  const openThreads = useCallback(() => setParams({ threads: '1' }), [setParams])
  const openPinned = useCallback((messageId: string) => setParams({ pins: '1', message: messageId }), [setParams])
  const focused = useCallback((found: boolean) => {
    setLost(!found)
    setParams((p) => { const next = new URLSearchParams(p); next.delete('message'); return next }, { replace: true })
  }, [setParams])
  useEffect(() => {
    if (!lost) return
    const wait = setTimeout(() => setLost(false), 5000)
    return () => clearTimeout(wait)
  }, [lost])
  const mustVerify = useMustVerify(serverId)
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const adminView = server?.adminView ?? null
  // A channel you read but don't post in (0.9.11): what's still yours to do there
  const canPost = useChannelCan(serverId, channelId, Permissions.SEND_MESSAGES)
  const canReact = useChannelCan(serverId, channelId, Permissions.ADD_REACTIONS)
  const canThread = useChannelCan(serverId, channelId, Permissions.SEND_IN_THREADS)
  const accessKnown = useServerStore((s) => s.access[serverId] !== undefined)
  const readOnly = accessKnown && !canPost && !adminView
  const channelInfo = useServerStore((s) => s.channels[serverId]?.find((c) => c.id === channelId))
  const moderator = !!channelInfo?.moderator
  const everywhere = useInstanceStore((s) => s.info?.emailVerification === 'everywhere')

  useEffect(() => rememberChannel(serverId, channelId), [serverId, channelId])

  // On screen means read, once its newest message has been on screen (0.9.13: a channel opens at its "New"
  // line, and reading it there mustn't put out its dot): from that moment, and again whenever the tab comes
  // back into view. From then on new messages here are marked read as they arrive (see channel:activity in
  // useSocket). A forum's list is its posts: read on opening, as ever.
  const setActiveChannel = useServerStore((s) => s.setActiveChannel)
  const [caughtUp, setCaughtUp] = useState(!!forum)
  // The list says where it is before the first page is in (an empty list is "at its end"): only once that
  // page has been placed does it count. Refs, so one commit that brings both can't read a stale answer.
  const atEnd = useRef(false)
  const loaded = useRef(false)
  const onAtEnd = useCallback((at: boolean) => {
    atEnd.current = at
    if (at && loaded.current) setCaughtUp(true)
  }, [])
  useEffect(() => {
    loaded.current = status === 'ready'
    if (loaded.current && atEnd.current) setCaughtUp(true)
  }, [status])
  useEffect(() => {
    setActiveChannel({ serverId, channelId, behind: !caughtUp })
  }, [serverId, channelId, setActiveChannel, caughtUp])
  useEffect(() => () => setActiveChannel(null), [serverId, channelId, setActiveChannel])
  useEffect(() => {
    if (!caughtUp) return
    markRead(serverId, channelId)
    const onVisible = () => document.visibilityState === 'visible' && markRead(serverId, channelId)
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [serverId, channelId, caughtUp])

  // The header's buttons. A panel covers them, and has the same ones in a row under its title (SidePanel.tsx)
  // Pressing the open one closes the column: Members does not come back in its place, though it was left open,
  // and it is closed at the next channel too (it was a press that closed the column). A panel's › is the same
  // press (a thread's too: every › closes the column). Escape only puts the panel away, so Members, as it was
  // left, is there again. Where a row hasn't room for them all (0.9.20), Media, then Threads you follow, then Pinned
  // go into More (`fold`); Search and Members always show.
  const closeColumn = () => { setMembersOpen(false); closeThread() }
  const tools: HeadTool[] = [
    { title: t('Search this server'), to: `/servers/${serverId}/search`,
      icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg> },
    // The server's pictures (0.9.18): a page of its own, as Search is; on a phone it's in the server's menu
    { title: serverName ? t('Media: pictures and videos in {{server}}', { server: serverName }) : t('Media: pictures and videos in this server'), label: t('Media'), to: `/servers/${serverId}/media`, icon: <MediaIcon />, fold: 1 },
    { title: t('Threads you follow'), label: threadsUnread ? t('Threads you follow, new replies') : t('Threads you follow'), pressed: threadsOpen, mark: threadsUnread, onClick: threadsOpen ? closeColumn : openThreads, fold: 2,
      icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h12v8H8l-4 3z" /><path d="M20 9v10l-3-2.5h-6" /></svg> },
    // A forum pins posts to the top of its own list (0.9.11): it has no pinned messages
    ...(forum ? [] : [{ title: t('Pinned messages'), pressed: pinsOpen, onClick: pinsOpen ? closeColumn : openPins, fold: 3,
      icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v6" /></svg> }]),
    { title: t('Members'), pressed: membersShown, onClick: () => { if (membersShown) setMembersOpen(false); else { closeThread(); setMembersOpen(true) } },
      icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.6 4 6" /></svg> },
  ]

  return (
    <>
      <div ref={frameRef} className="chat-frame relative flex min-w-0 flex-1 flex-col" data-arriving="" data-ground="chat">
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Phones (3.1): the mark, this server and channel (the channel list opens from it), search, members and your account. An open forum post (0.9.13) puts its own header here instead. */}
        <h1 className="sr-only md:hidden">{name}</h1>
        <PhoneBar serverName={serverName} label={serverName ? t('Channels in {{server}}, current channel {{channel}}', { server: serverName, channel: name }) : t('Channels in this server, current channel {{channel}}', { channel: name })} sub={forum ? name : `# ${name}`} onOpenChannels={onOpenChannels}
          className={forum && threadId && status !== 'error' ? 'hidden' : 'flex'}>
          <Link to={`/servers/${serverId}/search`} aria-label={t('Search this server')} className={barTool}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          </Link>
          <button onClick={threadsOpen ? closeThread : openThreads} aria-label={threadsUnread ? t('Threads you follow, new replies') : t('Threads you follow')} className={`relative ${barTool}`}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h12v8H8l-4 3z" /><path d="M20 9v10l-3-2.5h-6" /></svg>
            {threadsUnread && <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full border-2 border-paper bg-accent" aria-hidden="true" />}
          </button>
          <button onClick={() => { closeThread(); setMembersOpen(true) }} aria-label={t('Members')} className={barTool}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.6 4 6" /></svg>
          </button>
        </PhoneBar>
        {/* A phone in a call (0.9.13): the banner. Not under a panel that covers this page: a thread, pins and followed threads have their own */}
        {!(threadId && !forum) && !threadsOpen && !pinsOpen && <CallBanner />}
        {adminView && server && <AdminViewBanner serverId={serverId} serverName={server.name} mode={adminView} />}
        {server && <LockdownBanner serverId={serverId} serverName={server.name} />}
        <div ref={slot.head} className="chat-head hidden h-[88px] shrink-0 items-center gap-4 border-b border-line pl-6 pr-6 md:flex md:pl-12">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="font-display text-[32px] text-muted">{forum ? <span className="inline-flex translate-y-0.5"><ForumMark gallery={forum.forumLayout === 'gallery'} size={26} /></span> : '#'}</span>
              <FitText as="h1" text={name} own steps={headName} className="font-display font-semibold tracking-tight" />
            </div>
            {(topic || moderator) && (
              <p className="truncate text-sm text-muted">
                {moderator && <span className="font-semibold text-accent">{t('You moderate this channel')}</span>}
                {moderator && topic && ' · '}
                {topic}
              </p>
            )}
          </div>
          <HeadTools tools={tools} />
        </div>
        {/* A forum's list and posts give way to a panel, as before; the chat does not */}
        <div ref={slot.body} className={`flex min-h-0 flex-1 flex-col ${forum ? 'side-clear' : ''}`}>
        {status === 'error' ? (
          <NothingHere />
        ) : (
          <>
            {lost && (
              <p role="status" className="mx-4 mt-3 rounded-10 border border-line bg-surface px-4 py-2.5 text-sm text-muted md:mx-9">
                {t("That message isn't here any more.")}
              </p>
            )}
            {forum ? (
              <ForumBody serverId={serverId} channel={forum} postId={threadId} writing={writing} onOpenPost={openThread} onWrite={writePost} onBack={closeThread}
                focusId={status === 'ready' ? focusId : null} onFocused={focused} />
            ) : (
            <>
            <MessageList serverId={serverId} channelId={channelId} channelName={name} newAfter={line} onAtEnd={onAtEnd} openThreadId={threadId} onOpenThread={openThread}
              focusId={status === 'ready' && !threadId ? focusId : null} onFocused={focused} />
            <div className="chat-clear shrink-0">
            {mustVerify && <VerifyBanner where={everywhere ? 'everywhere' : 'server'} />}
            {readOnly ? (
              <p role="note" className="mx-4 mb-5 mt-2 flex min-h-14 items-center gap-3 rounded-14 border border-line bg-panel px-[18px] py-2.5 text-sm text-ink-soft md:mx-9">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
                <span>{canReact
                  ? (canThread ? t('Only some roles post in {{channel}}. You can react, and reply in a thread.', { channel: `#${name}` }) : t('Only some roles post in {{channel}}. You can react.', { channel: `#${name}` }))
                  : (canThread ? t('Only some roles post in {{channel}}. You can add to the reactions already on a message, and reply in a thread.', { channel: `#${name}` }) : t('Only some roles post in {{channel}}. You can add to the reactions already on a message.', { channel: `#${name}` }))}</span>
              </p>
            ) : (
              <Composer serverId={serverId} channelId={channelId} channelName={name} disabled={status !== 'ready'}
                locked={adminView === 'view' ? t('Read only in admin view') : mustVerify ? t('Confirm your email to post') : undefined}
                asAdmin={adminView === 'moderate'} />
            )}
            </div>
            </>
            )}
          </>
        )}
        </div>
      </main>
      <PanelTools.Provider value={tools}>
      <div className="side-slot" style={{ top: slot.top }}>
      {threadId && !forum
        ? <ThreadPanel key={threadId} serverId={serverId} channelId={channelId} channelName={name} parentId={threadId} onClose={closeThread} onCloseColumn={closeColumn}
            focusId={focusId} onFocused={focused} />
        : threadsOpen ? <FollowedThreadsPanel serverId={serverId} onClose={closeThread} onCloseColumn={closeColumn} />
        : pinsOpen ? <PinnedPanel serverId={serverId} channelId={channelId} channelName={name} onClose={closeThread} onCloseColumn={closeColumn} onOpen={openPinned} />
        : membersOpen && <MembersPanel serverId={serverId} channelId={channelId} onClose={() => setMembersOpen(false)} sheet={!wide} />}
      </div>
      </PanelTools.Provider>
      </div>
    </>
  )
}

export default function Channel() {
  const { serverId = '', channelId = '' } = useParams()
  const { channels, missing } = useServerData(serverId)
  const channel = channels?.find((c) => c.id === channelId)
  // Whether this channel was here while you were looking: then it was just
  // deleted (or taken from you) and you move on to the first one. A link to
  // one you never had shows "Nothing here".
  const seen = useRef<string | null>(null)
  if (channel) seen.current = channel.id
  // Phones: the channel list slides in from the channel's name, or a drag from the left half of the page (0.9.14), and goes when you pick one.
  const [channelsOpen, setChannelsOpen] = useState(false)
  const openChannels = useCallback(() => setChannelsOpen(true), [])
  const swipe = useDrawerSwipe(channelsOpen, setChannelsOpen)
  const { pathname } = useLocation()
  useEffect(() => setChannelsOpen(false), [pathname])
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  const { t } = useTranslation()

  if (missing) return <NotFoundPage />
  return (
    <AppShell serverId={serverId} bare drawerSwipe>
      <ChannelSidebar serverId={serverId} />
      {/* Onboarding (0.7.3): the steps, for someone who just joined. */}
      <JoinStepsGate serverId={serverId} />
      {swipe.shown && <Drawer label={serverName ? t('Channels in {{server}}', { server: serverName }) : t('Channels in this server')} onClose={() => setChannelsOpen(false)} pull={swipe.pull}><ChannelSidebar serverId={serverId} drawer /></Drawer>}
      {channels && !channel ? (
        seen.current === channelId && channels[0] ? <Navigate to={`/channels/${serverId}`} replace />
          : channels.length === 0 ? <NoChannels /> : <NothingHere />
      ) : channel?.gated ? (
        // Age-restricted (0.9.12), and you haven't said you're 18 or older: the question, and nothing of what's inside
        <AgeGate key={channel.id} serverId={serverId} channel={channel} onOpenChannels={openChannels} />
      ) : channel?.type === 'voice' ? (
        <Suspense fallback={<ViewLoading />}><VoiceChannelView key={channel.id} serverId={serverId} channel={channel} onOpenChannels={openChannels} /></Suspense>
      ) : channel?.type === 'stage' ? (
        <StageView key={channel.id} serverId={serverId} channel={channel} onOpenChannels={openChannels} />
      ) : channel?.type === 'pages' ? (
        <Suspense fallback={<ViewLoading />}><PagesView key={channel.id} serverId={serverId} channel={channel} onOpenChannels={openChannels} /></Suspense>
      ) : channel ? (
        // key: a fresh view (and subscription) per channel
        <ChannelView key={channel.id} serverId={serverId} channelId={channel.id} name={channel.name} topic={channel.topic} lastReadAt={channel.lastReadAt ?? channel.createdAt} onOpenChannels={openChannels}
          forum={channel.type === 'forum' ? channel : undefined} />
      ) : (
        <ViewLoading />
      )}
    </AppShell>
  )
}
