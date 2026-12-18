import i18n from 'i18next'
import { refreshServerThemes } from '../lib/serverThemes'
import { useOnboardingStore } from '../stores/onboardingStore'
import type { ChannelNotificationSettings, OnboardingMe, PageLock, PageSummary, ServerNotificationSettings, CustomStatus } from '@slandr/shared'
import { useNotifyStore } from '../stores/notifyStore'
import { useEmojiStore } from '../stores/emojiStore'
import { useGifStore } from '../stores/gifStore'
import { usePagesStore } from '../stores/pagesStore'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { DEMO_AVATAR, SocketEvents, type BadgesChanged, type HomeCards, type ReadsChanged, type UserNotice, type InstanceInfo, type Presence, type ReactionEvent, type ServerRemoval, type VoiceCapacity, type VoiceInviteToast, type VoiceVideoLimit, type VoiceModerated, type StageUpdated, type VoiceParticipant, type VoiceSound, type VoiceWatchers, type VoiceTalkState, type VoiceFull, type VoiceHeld, type VoiceWaitOver} from '@slandr/shared'
import { getSocket, tryNow } from '../lib/socket'
import { useMessageStore, type ThreadUpdate } from '../stores/messageStore'
import { useServerStore } from '../stores/serverStore'
import { usePeopleStore } from '../stores/peopleStore'
import { useTypingStore } from '../stores/typingStore'
import { useTransferStore } from '../stores/transferStore'
import { useAuthStore } from '../stores/authStore'
import { useSafetyStore } from '../stores/safetyStore'
import { useHeldStore } from '../stores/heldStore'
import type { MessageFilesEvent, RaidAlert, VideoJobUpdate } from '@slandr/shared'
import { useInstanceStore } from '../stores/instanceStore'
import { dmPersonName } from '../lib/callPlace'
import { useDmCallStore } from '../stores/dmCallStore'
import type { DmCallRing, DmCallRingEnded, DmCallState, FriendCall, GroupEvent } from '@slandr/shared'
import { useDmStore } from '../stores/dmStore'
import { useMentionsStore } from '../stores/mentionsStore'
import { usePresenceStore } from '../stores/presenceStore'
import { trackActivity } from '../lib/idle'
import { useFriendStore } from '../stores/friendStore'
import { tellServer, useVoiceStore } from '../stores/voiceStore'
import { isReading, isWatching, markRead, releaseServer } from '../lib/readState'
import { handleNotification, type IncomingNotification } from '../lib/notify'
import { readingToo, say, speaksMessages, spokenText } from '../lib/spoken'
import type { Channel, ChatMessage, Member, PinUpdate, ServerSummary, Transfer, ServerProfile } from '../lib/types'
import { useFollowedThreadsStore } from '../stores/followedThreadsStore'
import { inBackground } from '../lib/api'
import { refetchSoon } from '../lib/refetchSoon'
import { refreshOfferedThemes } from '../lib/themePick'
import { useEventStore } from '../stores/eventStore'
import { homeSoon, refreshHome, useComingUpStore, useHealthStore, useHomeCardsStore, useLiveNowStore } from '../stores/homeStore'
import { useSoundStore } from '../stores/soundStore'
import { useCallReportsStore } from '../stores/callReportsStore'
import { useProblemReportsStore } from '../stores/problemReportsStore'
import { useHostingStore } from '../stores/hostingStore'
import { useVideoJobsStore } from '../stores/videoJobsStore'
import { soundPlayed } from '../lib/soundboard'
import { withoutAsking } from '../lib/leaveGuard'
import { badgesChanged } from '../lib/badges'

/**
 * App-wide socket listeners: messages (new, edited, deleted), presence,
 * membership, channel list changes, unread activity, roles and typing.
 *
 * How the app keeps what it shows up to date: each kind of thing has a
 * store (stores/), filled over HTTP (lib/api.ts) when a page needs it. The
 * one socket (lib/socket.ts) then says what changed, and the listeners here,
 * mounted once for the whole app, pass it to the stores; pages only read
 * stores. Small changes arrive whole and are applied; for larger ones the
 * event only says "this changed" and the store fetches it again, so the
 * server's answer (already filtered for what you may see) is the only
 * version there is.
 *
 * Events missed while disconnected aren't replayed. When the server says
 * the connection is ready (again), everything loaded is fetched afresh
 * (onReady below), and open channels rejoin and catch up by themselves.
 *
 * Your own message is the one thing shown before the server has it: it
 * appears at once as pending, under a nonce, and the server's copy replaces
 * it when it arrives (stores/messageStore.ts).
 */
export function useSocket() {
  const receive = useMessageStore((s) => s.receive)
  const navigate = useNavigate()

  // Idle and active again, for Away (5.11).
  useEffect(() => trackActivity(getSocket()), [])

  // Keeping servers safe (0.6.0): your timeout, a server's lockdown or
  // new-member wait, the report queues, and notices for you.
  useEffect(() => {
    const socket = getSocket()
    const onSafety = (e: { serverId: string; timedOutUntil?: string | null; lockedDownAt?: string | null; lockedDownBy?: string | null; lockedDownUntil?: string | null; raidAlert?: RaidAlert | null; newMemberWaitMinutes?: number }) => {
      const safety = useSafetyStore.getState()
      if ('timedOutUntil' in e) safety.setTimedOut(e.serverId, e.timedOutUntil ?? null)
      if ('lockedDownAt' in e) safety.setLockdown(e.serverId, { at: e.lockedDownAt ?? null, by: e.lockedDownBy ?? null, until: e.lockedDownUntil ?? null, raid: e.raidAlert ?? null })
      if ('newMemberWaitMinutes' in e) void safety.loadStanding(e.serverId)
      // Home's Instance health (0.9.14): a lockdown or raid alert came or went
      if ('lockedDownAt' in e && useHealthStore.getState().rows) inBackground(useHealthStore.getState().load())
      // …and Home's Waiting for moderators, which counts a raid alert as one thing waiting (0.9.18, part seven)
      if ('lockedDownAt' in e) homeSoon('held', e.serverId)
    }
    const onReports = ({ serverId }: { serverId: string | null }) => {
      void useSafetyStore.getState().loadOpenReports(serverId ?? 'instance')
      // Home's Waiting for moderators (0.9.14): a report or a held message came or was answered
      if (serverId) homeSoon('held', serverId)
    }
    // Something Instance health shows changed somewhere (0.9.14): no details, so it asks what's yours to see
    const onHealth = () => { if (useHealthStore.getState().rows) inBackground(useHealthStore.getState().load()) }
    const onNotice = (n: UserNotice) => useSafetyStore.getState().addNotice(n)
    // A message of yours is held, or one was answered (0.9.12): what waits in that channel is fetched again.
    const onHeld = ({ channelId }: { channelId: string }) => void useHeldStore.getState().load(channelId)
    // A server's onboarding changed (0.7.3), or your standing with it: what's loaded catches up.
    const onOnboarding = ({ serverId, me }: { serverId: string; me?: OnboardingMe }) => {
      const onboarding = useOnboardingStore.getState()
      if (me) onboarding.setMe(serverId, me)
      else if (onboarding.byServer[serverId]) void onboarding.load(serverId)
      if (useSafetyStore.getState().standing[serverId]) void useSafetyStore.getState().loadStanding(serverId)
    }
    socket.on(SocketEvents.SERVER_ONBOARDING, onOnboarding)
    socket.on(SocketEvents.SERVER_SAFETY, onSafety)
    socket.on(SocketEvents.REPORTS_CHANGED, onReports)
    socket.on(SocketEvents.USER_NOTICE, onNotice)
    socket.on(SocketEvents.HELD_CHANGED, onHeld)
    socket.on(SocketEvents.INSTANCE_HEALTH, onHealth)
    // A call problem was reported, read or deleted (0.9.16): the count beside Call reports, and the page if it's loaded
    const onCallReports = () => inBackground(useCallReportsStore.getState().refresh())
    socket.on(SocketEvents.CALL_REPORTS_CHANGED, onCallReports)
    // …and a problem (0.9.19, part eleven): the count beside Problem reports, and the page if it's loaded
    const onProblemReports = () => inBackground(useProblemReportsStore.getState().refresh())
    socket.on(SocketEvents.PROBLEM_REPORTS_CHANGED, onProblemReports)
    // Hosting (0.9.20): a request to host came or was answered (the count beside Hosting, the page if it's open); your own
    // side changed (your request answered, Host earned, a host invite counted: Home's line, Profile and the + ask again)
    const onHosting = ({ open }: { open: number }) => inBackground(useHostingStore.getState().refresh(open))
    const onHostingMine = () => inBackground(useHostingStore.getState().refreshMine())
    socket.on(SocketEvents.HOSTING_CHANGED, onHosting)
    socket.on(SocketEvents.HOSTING_MINE, onHostingMine)
    // Badges (0.9.19, part nine): whose, or which list, changed; what's shown of them is fetched again (lib/badges)
    const onBadges = (change: BadgesChanged) => badgesChanged(change)
    socket.on(SocketEvents.BADGES_CHANGED, onBadges)
    // Your videos waiting their turn (0.9.19, part twelve): their place, then preparing, ready or failed, for the tray
    // and Search and sharing (a sent one's message hears it through message:files); asked again after a reconnect
    const onVideoJob = (u: VideoJobUpdate) => useVideoJobsStore.getState().apply(u)
    const onVideosBack = () => inBackground(useVideoJobsStore.getState().refresh())
    socket.on(SocketEvents.VIDEO_JOB, onVideoJob)
    socket.on('connect', onVideosBack)
    return () => {
      socket.off(SocketEvents.VIDEO_JOB, onVideoJob)
      socket.off('connect', onVideosBack)
      socket.off(SocketEvents.BADGES_CHANGED, onBadges)
      socket.off(SocketEvents.INSTANCE_HEALTH, onHealth)
      socket.off(SocketEvents.CALL_REPORTS_CHANGED, onCallReports)
      socket.off(SocketEvents.PROBLEM_REPORTS_CHANGED, onProblemReports)
      socket.off(SocketEvents.HOSTING_CHANGED, onHosting)
      socket.off(SocketEvents.HOSTING_MINE, onHostingMine)
      socket.off(SocketEvents.SERVER_ONBOARDING, onOnboarding)
      socket.off(SocketEvents.SERVER_SAFETY, onSafety)
      socket.off(SocketEvents.REPORTS_CHANGED, onReports)
      socket.off(SocketEvents.USER_NOTICE, onNotice)
      socket.off(SocketEvents.HELD_CHANGED, onHeld)
    }
  }, [])

  // The connection comes back by itself, whatever took it. What the network
  // breaks, the library retries (lib/socket.ts). What it leaves alone is a
  // connection the server ended or refused: a session that ended (signed out
  // from elsewhere, or replaced: turning 2FA on or off gives this browser a
  // new one), or one the server couldn't read just then. So those ask whether
  // this page is still signed in. Yes: connect again with the session it has.
  // No: the sign-in page (checkSession). No answer: ask again, after 1, 2,
  // 4… seconds (30 at most). Until 0.9.13 a question that got no answer was
  // the last one, and a refusal was never asked about.
  useEffect(() => {
    const socket = getSocket()
    let timer: ReturnType<typeof setTimeout> | undefined
    let wait = 1000
    const signedIn = () => !!useAuthStore.getState().user && !useAuthStore.getState().user?.deactivatedAt
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void recover(), wait)
      wait = Math.min(wait * 2, 30_000)
    }
    const recover = async () => {
      if (socket.connected || !signedIn()) return
      const session = await useAuthStore.getState().checkSession()
      if (socket.connected || !signedIn()) return
      // Refused again (onRefused) waits before it asks again.
      if (session === 'in') socket.connect()
      else later()
    }
    const onDrop = (reason: string) => { if (reason === 'io server disconnect') void recover() }
    // active: an attempt the network failed, which the library repeats itself.
    // The server's refusal of a sign-in cookie sent twice (0.10.0, K1) is the page TwoCookies (App.tsx) says, at once:
    // asking again changes nothing (the copy it saw goes only with the connection, so the session check says signed in),
    // and until then the app tried again quietly for as long as it was open
    const onRefused = (err: Error) => {
      if (socket.active || !signedIn()) return
      if (err.message === 'Duplicate session cookie') { clearTimeout(timer); useAuthStore.setState({ duplicateCookie: true }); return }
      later()
    }
    const onConnect = () => { clearTimeout(timer); wait = 1000 }
    // The network is back or the window is in front again: an attempt now.
    const onFront = () => { if (document.visibilityState === 'visible') tryNow() }
    // A page left open for days makes no request by which its session could
    // be renewed (the socket's own traffic doesn't count): ask now and then.
    const renew = setInterval(() => { if (useAuthStore.getState().user) void useAuthStore.getState().checkSession() }, 6 * 60 * 60 * 1000)
    socket.on('disconnect', onDrop)
    socket.on('connect_error', onRefused)
    socket.on('connect', onConnect)
    window.addEventListener('online', tryNow)
    window.addEventListener('focus', onFront)
    document.addEventListener('visibilitychange', onFront)
    return () => {
      clearTimeout(timer)
      clearInterval(renew)
      socket.off('disconnect', onDrop)
      socket.off('connect_error', onRefused)
      socket.off('connect', onConnect)
      window.removeEventListener('online', tryNow)
      window.removeEventListener('focus', onFront)
      document.removeEventListener('visibilitychange', onFront)
    }
  }, [])

  useEffect(() => {
    const socket = getSocket()
    const onMessage = (message: ChatMessage) => {
      receive(message)
      // Said aloud (lib/spoken.tsx): someone else's message in the channel or conversation on screen, in a stage's chat
      // that is showing beside its stage (not the active channel: its list says it is read), or their reply in the
      // thread that is open (a thread, a forum post, a page's discussion), unless Spoken updates is off. Not what the list
      // does not show as words: a blocked person's message (it is collapsed), a group's event, a call's invitation (an
      // alert of its own). An encrypted message is opened by its page, not here: only that it came is said.
      const active = useServerStore.getState().activeChannel
      // (Not while the list is in the past, after a jump to an old message: it doesn't draw what arrives, 0.9.18, 5d)
      const reading = message.parentId ? useMessageStore.getState().openThread?.parentId === message.parentId
        : (active?.channelId === message.channelId || readingToo(message.channelId)) && !useMessageStore.getState().hasNewer[message.channelId]
      if (reading && message.authorId !== useAuthStore.getState().user?.id && !message.event && !message.voiceInvite && !(message.authorId && useFriendStore.getState().blocked.has(message.authorId)) && document.visibilityState === 'visible' && speaksMessages()) {
        const name = message.author?.name ?? message.importedAuthor ?? i18n.t('Someone')
        say(message.e2eeEpoch ? i18n.t('{{name}}: an encrypted message', { name }) : i18n.t('{{name}}: {{text}}', { name, text: spokenText(message) }))
      }
      // A poll arrives as anyone sees it; fetch your own view (0.7.5).
      if (message.poll) void useMessageStore.getState().refreshPoll(message.poll.id).catch(() => {})
      if (message.authorId) useTypingStore.getState().setTyping(message.channelId, message.authorId, false)
    }
    const onPresence = ({ userId, status, lastActiveAt }: { userId: string; status: Presence; lastActiveAt?: string | null }) => {
      useDmStore.getState().setOnline(userId, status !== 'offline')
      usePresenceStore.getState().set(userId, status, lastActiveAt ?? null)
    }
    const onFriends = () => inBackground(useFriendStore.getState().load())
    // A group started, renamed, joined or left (2.8).
    const onDmsChanged = () => {
      useDmStore.getState().changed()
      inBackground(useDmStore.getState().load())
    }
    const onJoined = ({ serverId, member }: { serverId: string; member: Member }) => usePeopleStore.getState().added(serverId, member)
    const onLeft = ({ serverId, userId }: { serverId: string; userId: string }) => usePeopleStore.getState().removed(serverId, userId)
    // The socket only hears presence events once it's in its server rooms.
    // Anything that happened before that (page load, a reconnect) was missed,
    // so refresh the member lists we're showing.
    // Unread state may be stale the same way.
    const onReady = () => {
      const { channels, loadChannels, loadServers } = useServerStore.getState()
      // The people cache (0.9.0): what's on screen reloads itself
      usePeopleStore.getState().invalidateAll()
      for (const serverId of Object.keys(channels)) inBackground(loadChannels(serverId))
      // Replies in threads you follow while this connection wasn't listening (0.7.0).
      const followed = useFollowedThreadsStore.getState()
      for (const serverId of Object.keys(followed.unread)) followed.loadSoon(serverId)
      // Home's two lists (0.9.13), once Home has asked for them: a mention or a reply that came while this
      // wasn't listening never becomes a row by itself, and the server list's count would say one more than the card.
      useMentionsStore.getState().refresh()
      followed.refreshHome()
      // What your servers wear (0.9.18, part ten), once asked: a change while this wasn't listening
      refreshServerThemes()
      // Home's new cards (0.9.14), once asked for: the calls, the events, the queues, the instance, your order of them
      refreshHome()
      // Call reports (0.9.16), once Instance admin has asked: reported while this wasn't listening
      inBackground(useCallReportsStore.getState().refresh())
      inBackground(useProblemReportsStore.getState().refresh())
      // Badges (0.9.19): given, taken or changed while this wasn't listening
      badgesChanged()
      // Notices for you (0.9.18): one made while this connection wasn't in its room yet (just after a page load, or
      // while reconnecting) went to nobody, and the stack loads only once (browser-notices beside its other engines)
      if (useAuthStore.getState().user) inBackground(useSafetyStore.getState().loadNotices())
      // Changes announced before this connection was subscribed (while
      // reconnecting, or since the page loaded): your email (confirmed or
      // changed), the instance's settings, each server's.
      inBackground(useAuthStore.getState().refresh())
      inBackground(useInstanceStore.getState().refresh())
      // The instance's themes (0.9.14), if Appearance or Home's Themes card has them: one installed, or the order changed
      refreshOfferedThemes()
      inBackground(loadServers())
      // Friends, requests and blocks (2.4): also the blocked list that
      // collapses messages.
      inBackground(useFriendStore.getState().load())
      // Conversations started or changed while this wasn't listening (2.8).
      if (useDmStore.getState().conversations) inBackground(useDmStore.getState().load())
      useDmStore.getState().changed()
      // Muting and levels changed on another device (0.7.5).
      if (useNotifyStore.getState().loaded) inBackground(useNotifyStore.getState().load())
      // Who is in voice, and your own mute and deafen for the others.
      for (const serverId of Object.keys(useVoiceStore.getState().loaded)) inBackground(useVoiceStore.getState().loadServer(serverId))
      tellServer()
      // A call here that another tab or device of yours took while this one was away lets go (0.9.16)
      inBackground(useVoiceStore.getState().checkTab())
      inBackground(useVoiceStore.getState().loadInvites())
      // Calls in your conversations, and what rings for you now (0.9.18): one that started or rang out meanwhile
      inBackground(useDmCallStore.getState().load())
    }
    // Voice (0.2.0): someone joined or left a voice channel, or muted. Someone else coming to or going from your own call is said aloud
    const inCall = (p: VoiceParticipant, what: 'joined' | 'left') => {
      const c = useVoiceStore.getState().connection
      if (!c || c.channelId !== p.channelId || p.userId === useAuthStore.getState().user?.id) return
      // Their name, from the people the call has drawn; someone not drawn yet is given a moment to be
      // In a DM or a group's call (0.9.18), as the conversation names them
      const name = () => (c.serverId ? usePeopleStore.getState().members[c.serverId]?.[p.userId]?.name : dmPersonName(c.channelId, p.userId))
      // Joined or left, by name or as someone not known: each a whole sentence
      const tell = () => {
        const who = name()
        say(what === 'joined' ? (who ? i18n.t('{{name}} joined the call', { name: who }) : i18n.t('Someone joined the call')) : who ? i18n.t('{{name}} left the call', { name: who }) : i18n.t('Someone left the call'))
      }
      if (name()) tell(); else setTimeout(tell, 800)
    }
    // A call in a channel Home's Live now doesn't know yet (0.9.14) has it asked again, for the channel's name: that
    // server's part only, when a loaded channel list says whose channel it is
    const serverOf = (channelId: string) => Object.entries(useServerStore.getState().channels).find(([, list]) => list.some((c) => c.id === channelId))?.[0] ?? null
    // A call in a DM or a group (0.9.18) is no server's: Home's Live now has it from the conversation's call
    const onVoiceJoin = (p: VoiceParticipant) => {
      useVoiceStore.getState().joined(p)
      inCall(p, 'joined')
      if (!useDmCallStore.getState().calls[p.channelId]) useLiveNowStore.getState().heard(p.channelId, serverOf(p.channelId))
    }
    // Calls in DMs and groups (0.9.18): one started, changed or ended in a conversation of yours; one rings you, or stopped
    const onDmCall = (e: DmCallState) => useDmCallStore.getState().stateHeard(e)
    const onDmRing = (ring: DmCallRing) => useDmCallStore.getState().ringHeard(ring)
    const onDmRingEnded = (e: DmCallRingEnded) => useDmCallStore.getState().ringEnded(e)
    // A friend is in a call in a DM or a group now, or not: their Friends card line says "In a call", never with whom
    const onFriendCall = (e: FriendCall) => useFriendStore.getState().inCall(e.userId, e.inCall)
    // A stage went live, ended or changed (0.9.11)
    const onStage = (e: StageUpdated) => { useVoiceStore.getState().stageChanged(e); if (e.stage.live) useLiveNowStore.getState().heard(e.channelId, e.serverId) }
    // A server's events changed (0.9.11); a stage going live or ending can change which is live too. Only someone's
    // Interested (0.9.14): the new count comes with it, and nothing is read again
    const onEvents = (e: { serverId: string; eventId?: string; interested?: number }) => {
      if (e.eventId && typeof e.interested === 'number') {
        useEventStore.getState().interestHeard(e.serverId, e.eventId, e.interested)
        useComingUpStore.getState().interestHeard(e.eventId, e.interested)
        return
      }
      useEventStore.getState().changed(e.serverId)
      homeSoon('events', e.serverId)
    }
    // Your order of Home's cards changed on another device (0.9.14)
    const onHomeCards = (e: { homeCards: HomeCards | null }) => useHomeCardsStore.getState().heard(e.homeCards)
    const onVoiceLeave = (p: VoiceParticipant) => { useVoiceStore.getState().left(p); inCall(p, 'left') }
    const onVoiceState = (p: VoiceParticipant) => useVoiceStore.getState().stateChanged(p)
    const onVoiceCapacity = (c: VoiceCapacity) => useVoiceStore.getState().setCapacity(c)
    // Settings locked by an instance Admin (0.9.0): the access carries the locks
    const onServerLocks = ({ serverId }: { serverId: string | null }) => {
      const { access, loadAccess } = useServerStore.getState()
      for (const id of serverId ? [serverId] : Object.keys(access)) if (access[id]) inBackground(loadAccess(id))
    }
    // The server took down your camera or screen share past the call's limits, or took you out for it (0.10.0, K7)
    const onVideoLimit = (e: VoiceVideoLimit) => useVoiceStore.getState().videoLimit(e)
    // A moderator acted on you, or you lost access to your call (3.12).
    const onVoiceModerated = (e: VoiceModerated) => {
      useVoiceStore.getState().moderated(e)
      // Moved while looking at the old channel: follow.
      if (e.action === 'move' && e.toChannelId && window.location.pathname.endsWith(e.channelId)) navigate(`/channels/${e.serverId}/${e.toChannelId}`)
    }
    // Invitations (3.14): a toast; and cards that end when their call empties.
    const onVoiceInvite = (invite: VoiceInviteToast) => useVoiceStore.getState().invited(invite)
    // Another tab or device of yours asked to join a call (0.9.16): a call in this one lets go
    const onVoiceTab = ({ tab }: { tab: string }) => useVoiceStore.getState().tabJoined(tab)
    // People talking at once and the new-member wait in calls (0.9.18, part seven)
    const onVoiceTalk = (t: VoiceTalkState) => useVoiceStore.getState().setTalk(t)
    const onVoiceHeld = (e: VoiceHeld) => useVoiceStore.getState().held(e)
    const onVoiceFull = (e: VoiceFull) => useVoiceStore.getState().callFull(e)
    const onVoiceWaitOver = (e: VoiceWaitOver) => useVoiceStore.getState().waitEnded(e)
    const onVoiceWaits = (e: { channelId: string; waiting: Record<string, string | null> }) => useVoiceStore.getState().setWaiting(e)
    const onInvitesEnded = ({ channelId, endedAt }: { channelId: string; endedAt: string }) => {
      useMessageStore.getState().endVoiceInvites(channelId, endedAt)
      useVoiceStore.getState().invitesEnded(channelId)
    }
    // Your call ends with the server (deleted, or you're out of it).
    const endCallIn = (serverId: string) => { if (useVoiceStore.getState().connection?.serverId === serverId) void useVoiceStore.getState().leave() }

    // A call's line changes once, with its event, when the call ends (0.9.18)
    const onEdited = (edit: { id: string; channelId: string; parentId?: string | null; content: string; editedAt: string | null; event?: GroupEvent }) =>
      useMessageStore.getState().applyEdit(edit)
    const onDeleted = ({ id, channelId, parentId }: { id: string; channelId: string; parentId?: string | null }) =>
      useMessageStore.getState().applyDelete(channelId, id, parentId)
    // A thread's replies changed (3.2). The open one is being read as it goes.
    const onThread = (update: ThreadUpdate) => {
      const { openThread, applyThread, markThreadSeen } = useMessageStore.getState()
      const openId = openThread?.parentId ?? null
      applyThread(update, useAuthStore.getState().user?.id, openId)
      if (openThread && openId === update.parentId) markThreadSeen(openThread.serverId, openThread.channelId, openId)
    }
    socket.on(SocketEvents.THREAD_UPDATED, onThread)
    // A reply in a thread you follow elsewhere in a server: the Threads button's dot.
    const onThreadActivity = ({ serverId, parentId }: { serverId: string; parentId: string }) => {
      if (useMessageStore.getState().openThread?.parentId !== parentId) useFollowedThreadsStore.getState().mark(serverId)
    }
    socket.on(SocketEvents.THREAD_ACTIVITY, onThreadActivity)
    // Pages (0.7.4): saved, deleted, reordered, or someone started or stopped editing.
    const onPageUpdated = ({ channelId, page }: { channelId: string; page: PageSummary }) => usePagesStore.getState().onUpdated(channelId, page)
    const onPageDeleted = ({ channelId, pageId }: { channelId: string; pageId: string }) => usePagesStore.getState().onDeleted(channelId, pageId)
    const onPagesReordered = ({ channelId, pageIds }: { channelId: string; pageIds: string[] }) => usePagesStore.getState().onReordered(channelId, pageIds)
    const onPageLock = ({ channelId, pageId, lock }: { channelId: string; pageId: string; lock: PageLock | null }) => usePagesStore.getState().onLock(channelId, pageId, lock)
    socket.on(SocketEvents.PAGE_UPDATED, onPageUpdated)
    socket.on(SocketEvents.PAGE_DELETED, onPageDeleted)
    socket.on(SocketEvents.PAGES_REORDERED, onPagesReordered)
    socket.on(SocketEvents.PAGE_LOCK, onPageLock)
    // A category folded on another of your devices (0.7.5).
    const onFolded = ({ serverId, categoryId, folded }: { serverId: string; categoryId: string; folded: boolean }) => useServerStore.getState().setFolded(serverId, categoryId, folded)
    socket.on(SocketEvents.CATEGORY_FOLDED, onFolded)
    // A voice channel's people as avatars, or a list, on another of your devices (0.7.7).
    const onCompact = ({ serverId, channelId, compact }: { serverId: string; channelId: string; compact: boolean }) => useServerStore.getState().setCompact(serverId, channelId, compact)
    socket.on(SocketEvents.VOICE_COMPACT, onCompact)
    // Your servers reordered on another device (0.7.7).
    const onServerOrder = ({ serverIds }: { serverIds: string[] }) => useServerStore.getState().orderServers(serverIds)
    socket.on(SocketEvents.SERVERS_ORDER, onServerOrder)
    // Someone's nickname, avatar, banner or About in a server (0.7.7).
    const onMemberProfile = ({ serverId, profile }: { serverId: string; profile: ServerProfile }) => usePeopleStore.getState().updateHere(serverId, profile)
    socket.on(SocketEvents.MEMBER_PROFILE, onMemberProfile)
    // A server's emoji changed (0.7.7): fetch its list again, if it's loaded.
    const onEmoji = ({ serverId, gifs, sounds }: { serverId: string; gifs?: boolean; sounds?: boolean }) => {
      // …or its soundboard's sounds (0.9.11)
      if (sounds) { if (useSoundStore.getState().byServer[serverId]) inBackground(useSoundStore.getState().load(serverId)) }
      else if (gifs) { if (useGifStore.getState().byServer[serverId]) inBackground(useGifStore.getState().loadServer(serverId)) }
      else if (useEmojiStore.getState().byServer[serverId]) inBackground(useEmojiStore.getState().load(serverId))
    }
    socket.on(SocketEvents.EMOJI_CHANGED, onEmoji)
    // Your notification settings (0.7.5), loaded by AppShell: kept in step with your other devices.
    const onNotifyChanged = (e: { serverId: string; channelId?: string; settings: ServerNotificationSettings | ChannelNotificationSettings }) => {
      if (e.channelId) useNotifyStore.getState().applyChannel(e.channelId, e.settings as ChannelNotificationSettings)
      else useNotifyStore.getState().applyServer(e.serverId, e.settings as ServerNotificationSettings)
    }
    socket.on(SocketEvents.NOTIFICATIONS_CHANGED, onNotifyChanged)
    // Where you've read to moved on purpose, here or on another of your devices (0.9.18): a message marked unread,
    // a whole server marked as read. Its marks and counts, again, from the server.
    const onReadsChanged = ({ kind, serverId, threads }: ReadsChanged) => {
      if (!serverId) { inBackground(useDmStore.getState().load()); return }
      // Read as a whole: a channel there marked unread on this device is read again
      if (kind === 'read') releaseServer(serverId)
      const { channels, loadChannels, loadServers } = useServerStore.getState()
      if (channels[serverId]) inBackground(loadChannels(serverId))
      inBackground(loadServers())
      useMentionsStore.getState().refresh()
      if (threads) {
        const followed = useFollowedThreadsStore.getState()
        if (serverId in followed.unread) followed.loadSoon(serverId)
        followed.refreshHome()
      }
    }
    socket.on(SocketEvents.READS_CHANGED, onReadsChanged)
    // A poll's votes changed or it ended (0.7.5): your view, again.
    const onPoll = ({ pollId }: { pollId: string }) => void useMessageStore.getState().refreshPoll(pollId).catch(() => {})
    socket.on(SocketEvents.POLL_UPDATED, onPoll)
    const onChannel = ({ channel }: { channel: Channel }) => useServerStore.getState().upsertChannel(channel)
    const onChannelDeleted = ({ serverId, channelId }: { serverId: string; channelId: string }) =>
      useServerStore.getState().removeChannel(serverId, channelId)
    // Someone posted somewhere in a server you're in: unread, unless it was
    // you or you're looking at that channel right now.
    const onActivity = ({ serverId, channelId, authorId }: { serverId: string | null; channelId: string; authorId: string }) => {
      // A direct message (2.3): the list's preview and order change either way.
      if (!serverId) {
        const mine = authorId === useAuthStore.getState().user?.id
        void useDmStore.getState().load().then(() => {
          if (mine) return
          if (isWatching('', channelId)) markRead('', channelId)
        }).catch(() => {})
        return
      }
      if (authorId === useAuthStore.getState().user?.id) return
      // On screen but still at its "New" line (0.9.13): not read yet, like any other channel
      if (isReading(serverId, channelId)) markRead(serverId, channelId)
      else {
        useServerStore.getState().setUnread(serverId, channelId, true)
        useServerStore.getState().noteNews(serverId)
      }
    }
    // Permissions, rank or role colors may have changed: refresh what we
    // show for that server.
    // (each coalesced, 0.10.0: lib/refetchSoon, at once and then at most every three seconds; the people lists once for
    // roles and members changing alike)
    const onRoles = ({ serverId }: { serverId: string }) => {
      refetchSoon(`roles:${serverId}`, () => {
        const { access, channels, loadAccess, loadChannels } = useServerStore.getState()
        if (access[serverId]) inBackground(loadAccess(serverId))
        if (channels[serverId]) inBackground(loadChannels(serverId))
      })
      refetchSoon(`people:${serverId}`, () => usePeopleStore.getState().invalidate(serverId))
    }
    // Someone changed their name or avatar.
    const onUserUpdated = ({ user }: { user: { id: string; name: string; image: string | null; accent?: string | null; customStatus?: CustomStatus | null } }) => {
      usePeopleStore.getState().updateEverywhere(user)
      // Your own photo from another tab (a letter avatar is edited here, in Profile).
      if (user.id === useAuthStore.getState().user?.id) {
        useAuthStore.getState().updateUser(user.image && !user.image.startsWith('letter:') && user.image !== DEMO_AVATAR ? { name: user.name, image: user.image } : { name: user.name })
        // Your status from another device (0.7.7); not while Invisible, when it's withheld.
        if (user.customStatus) useAuthStore.getState().updateUser({ statusEmoji: user.customStatus.emoji, statusText: user.customStatus.text, statusExpiresAt: user.customStatus.expiresAt })
      }
    }
    // Something the server thinks you'd want to know about (5.6).
    const onNotification = (n: IncomingNotification) => handleNotification(n, (path) => navigate(path))
    // Someone was deactivated or came back: refetch that member list.
    const onMembersChanged = ({ serverId }: { serverId: string }) => refetchSoon(`people:${serverId}`, () => usePeopleStore.getState().invalidate(serverId))
    // An ownership transfer you're part of moved on.
    const onTransfer = ({ serverId, transfer }: { serverId: string; transfer: Transfer }) => {
      const me = useAuthStore.getState().user?.id
      if (!me) return
      useTransferStore.getState().apply(transfer, me)
      if (transfer.status === 'accepted') {
        const { loadOwnership, loadAccess, access } = useServerStore.getState()
        inBackground(loadOwnership())
        if (access[serverId]) inBackground(loadAccess(serverId))
      }
    }
    const onServerUpdated = ({ server }: { server: ServerSummary }) => useServerStore.getState().updateServer(server)
    // Removed or banned (3.7). If you're looking at it, the removed screen says why.
    const onRemoved = (removal: ServerRemoval) => {
      endCallIn(removal.serverId)
      const viewing = window.location.pathname.includes(removal.serverId)
      useServerStore.getState().removeServer(removal.serverId)
      // Its settings may be open with something unsaved: the page goes without the question
      if (viewing) withoutAsking(() => navigate(`/removed/${removal.serverId}`, { replace: true, state: removal }))
    }
    // Deleted by its owner. If you're looking at it, go home.
    const onServerDeleted = ({ serverId }: { serverId: string }) => {
      endCallIn(serverId)
      const viewing = window.location.pathname.includes(serverId)
      useServerStore.getState().removeServer(serverId)
      if (viewing) withoutAsking(() => navigate('/', { replace: true }))
    }
    const onTyping = ({ channelId, userId, typing }: { channelId: string; userId: string; typing: boolean }) =>
      useTypingStore.getState().setTyping(channelId, userId, typing)

    const onResetRequests = ({ open }: { open: number }) => useInstanceStore.getState().setResetRequests(open)
    const onInstance = ({ instance }: { instance: InstanceInfo }) => {
      const before = useInstanceStore.getState().info?.callLimits
      useInstanceStore.getState().set(instance)
      // Home's Instance health (0.9.14): email may have been turned on or off
      if (useHealthStore.getState().rows) inBackground(useHealthStore.getState().load())
      // New call limits (0.9.0): every loaded server's capacity is read again.
      if (JSON.stringify(before) !== JSON.stringify(instance.callLimits)) {
        for (const id of Object.keys(useVoiceStore.getState().loaded)) inBackground(useVoiceStore.getState().loadServer(id))
      }
    }
    // Confirmed, or changed to a new confirmed address
    // Who can see which channels changed: refetch that server's list.
    const onChannelsChanged = ({ serverId }: { serverId: string | null }) => {
      const { channels, loadChannels } = useServerStore.getState()
      // No server named (0.9.12): your answer to the 18-or-older question changed, so every list you have loaded is fetched again.
      for (const id of serverId ? [serverId] : Object.keys(channels)) {
        if (channels[id]) inBackground(loadChannels(id))
        if (useVoiceStore.getState().loaded[id]) inBackground(useVoiceStore.getState().loadServer(id))
      }
      // Home's calls and events are only those in channels you can see (0.9.14): that server's part again (every
      // server's when none is named)
      useLiveNowStore.getState().forgetUnseen()
      homeSoon('voice', serverId)
      homeSoon('events', serverId)
    }
    socket.on(SocketEvents.CHANNELS_CHANGED, onChannelsChanged)
    socket.on(SocketEvents.VOICE_JOIN, onVoiceJoin)
    socket.on(SocketEvents.DM_CALL, onDmCall)
    socket.on(SocketEvents.DM_CALL_RING, onDmRing)
    socket.on(SocketEvents.DM_CALL_RING_ENDED, onDmRingEnded)
    socket.on(SocketEvents.FRIEND_CALL, onFriendCall)
    socket.on(SocketEvents.STAGE_UPDATED, onStage)
    socket.on(SocketEvents.EVENTS_CHANGED, onEvents)
    socket.on(SocketEvents.HOME_CARDS, onHomeCards)
    // The themes the instance offers changed (0.9.14): installed, on or off, removed or reordered
    socket.on(SocketEvents.THEMES_CHANGED, refreshOfferedThemes)
    // A server's own theme (0.9.18, part ten): one of yours changed, your switches did elsewhere, or the instance's themes
    socket.on(SocketEvents.THEMES_CHANGED, refreshServerThemes)
    socket.on(SocketEvents.SERVER_THEME, refreshServerThemes)
    socket.on(SocketEvents.SERVER_THEMES_MINE, refreshServerThemes)
    socket.on(SocketEvents.VOICE_LEAVE, onVoiceLeave)
    socket.on(SocketEvents.VOICE_STATE_UPDATE, onVoiceState)
    socket.on(SocketEvents.VOICE_CAPACITY, onVoiceCapacity)
    // Who is watching your share (told to you alone)
    const onVoiceWatchers = (e: VoiceWatchers) => useVoiceStore.getState().watchersChanged(e)
    socket.on(SocketEvents.VOICE_WATCHERS, onVoiceWatchers)
    // Someone played a soundboard sound in your call (0.9.11): this device plays it
    const onVoiceSound = (e: VoiceSound) => soundPlayed(e)
    socket.on(SocketEvents.VOICE_SOUND, onVoiceSound)
    socket.on(SocketEvents.SERVER_LOCKS, onServerLocks)
    socket.on(SocketEvents.VOICE_MODERATED, onVoiceModerated)
    socket.on(SocketEvents.VOICE_VIDEO_LIMIT, onVideoLimit)
    socket.on(SocketEvents.VOICE_INVITE, onVoiceInvite)
    socket.on(SocketEvents.VOICE_INVITES_ENDED, onInvitesEnded)
    socket.on(SocketEvents.VOICE_TAB, onVoiceTab)
    socket.on(SocketEvents.VOICE_TALK, onVoiceTalk)
    socket.on(SocketEvents.VOICE_HELD, onVoiceHeld)
    socket.on(SocketEvents.VOICE_FULL, onVoiceFull)
    socket.on(SocketEvents.VOICE_WAIT_OVER, onVoiceWaitOver)
    socket.on(SocketEvents.VOICE_WAITS, onVoiceWaits)
    // Your role or its permissions changed.
    const onAccess = () => void useAuthStore.getState().loadInstanceAccess()
    socket.on(SocketEvents.INSTANCE_ACCESS_CHANGED, onAccess)
    const onVerified = ({ email }: { email: string }) => useAuthStore.getState().updateUser({ emailVerified: true, email })
    socket.on(SocketEvents.INSTANCE_UPDATED, onInstance)
    // The language chosen on another tab or device (0.9.20): this one changes to it (lib/appLanguage follows the account)
    const onLanguage = ({ language }: { language: string | null }) => useAuthStore.getState().updateUser({ language })
    socket.on(SocketEvents.LANGUAGE_MINE, onLanguage)
    // You read or accepted About <instance> elsewhere (0.7.2)
    const onAboutRead = (mine: { aboutAcceptedVersion: number | null; aboutSeenAt: string }) => useAuthStore.getState().updateUser(mine)
    socket.on(SocketEvents.ABOUT_READ, onAboutRead)
    socket.on(SocketEvents.EMAIL_VERIFIED, onVerified)
    socket.on(SocketEvents.MESSAGE_NEW, onMessage)
    socket.on(SocketEvents.RESET_REQUESTS_CHANGED, onResetRequests)
    socket.on(SocketEvents.MESSAGE_EDITED, onEdited)
    socket.on(SocketEvents.MESSAGE_DELETED, onDeleted)
    // Many of one channel's at once (0.9.21: an account deleted with everything it posted)
    const onManyDeleted = ({ channelId, messages }: { channelId: string; messages: { id: string; parentId: string | null }[] }) => {
      for (const m of messages) useMessageStore.getState().applyDelete(channelId, m.id, m.parentId)
    }
    socket.on(SocketEvents.MESSAGES_DELETED, onManyDeleted)
    // Pinned, unpinned, or replies turned on or off (3.1)
    const onPinned = (update: PinUpdate) => useMessageStore.getState().applyPin(update)
    socket.on(SocketEvents.MESSAGE_PINNED, onPinned)
    // Reactions added or taken away (3.17)
    const onReaction = (event: ReactionEvent) => useMessageStore.getState().applyReaction(event, useAuthStore.getState().user?.id)
    socket.on(SocketEvents.MESSAGE_REACTION, onReaction)
    const onPreviewsHidden = (m: { id: string; channelId: string; parentId: string | null }) => useMessageStore.getState().hidePreviews(m)
    socket.on(SocketEvents.MESSAGE_PREVIEWS_HIDDEN, onPreviewsHidden)
    // A message's pictures changed (0.9.18): their alt text, or Sensitive
    const onFiles = (e: MessageFilesEvent) => useMessageStore.getState().applyFiles(e)
    socket.on(SocketEvents.MESSAGE_FILES, onFiles)
    socket.on(SocketEvents.CHANNEL_CREATED, onChannel)
    socket.on(SocketEvents.CHANNEL_UPDATED, onChannel)
    socket.on(SocketEvents.CHANNEL_DELETED, onChannelDeleted)
    socket.on(SocketEvents.CHANNEL_ACTIVITY, onActivity)
    socket.on(SocketEvents.ROLES_UPDATED, onRoles)
    socket.on(SocketEvents.SERVER_UPDATED, onServerUpdated)
    socket.on(SocketEvents.TRANSFER_UPDATED, onTransfer)
    socket.on(SocketEvents.MEMBERS_CHANGED, onMembersChanged)
    socket.on(SocketEvents.NOTIFICATION, onNotification)
    socket.on(SocketEvents.USER_UPDATED, onUserUpdated)
    socket.on(SocketEvents.SERVER_DELETED, onServerDeleted)
    socket.on(SocketEvents.SERVER_REMOVED, onRemoved)
    socket.on(SocketEvents.TYPING_UPDATE, onTyping)
    socket.on(SocketEvents.PRESENCE_UPDATE, onPresence)
    socket.on(SocketEvents.FRIENDS_CHANGED, onFriends)
    socket.on(SocketEvents.DMS_CHANGED, onDmsChanged)
    socket.on(SocketEvents.MEMBER_JOINED, onJoined)
    socket.on(SocketEvents.MEMBER_LEFT, onLeft)
    socket.on(SocketEvents.SOCKET_READY, onReady)
    return () => {
      socket.off(SocketEvents.MESSAGE_EDITED, onEdited)
      socket.off(SocketEvents.THREAD_UPDATED, onThread)
      socket.off(SocketEvents.THREAD_ACTIVITY, onThreadActivity)
      socket.off(SocketEvents.PAGE_UPDATED, onPageUpdated)
      socket.off(SocketEvents.PAGE_DELETED, onPageDeleted)
      socket.off(SocketEvents.PAGES_REORDERED, onPagesReordered)
      socket.off(SocketEvents.PAGE_LOCK, onPageLock)
      socket.off(SocketEvents.CATEGORY_FOLDED, onFolded)
      socket.off(SocketEvents.VOICE_COMPACT, onCompact)
      socket.off(SocketEvents.SERVERS_ORDER, onServerOrder)
      socket.off(SocketEvents.MEMBER_PROFILE, onMemberProfile)
      socket.off(SocketEvents.EMOJI_CHANGED, onEmoji)
      socket.off(SocketEvents.NOTIFICATIONS_CHANGED, onNotifyChanged)
      socket.off(SocketEvents.READS_CHANGED, onReadsChanged)
      socket.off(SocketEvents.POLL_UPDATED, onPoll)
      socket.off(SocketEvents.RESET_REQUESTS_CHANGED, onResetRequests)
      socket.off(SocketEvents.INSTANCE_UPDATED, onInstance)
      socket.off(SocketEvents.ABOUT_READ, onAboutRead)
      socket.off(SocketEvents.EMAIL_VERIFIED, onVerified)
      socket.off(SocketEvents.INSTANCE_ACCESS_CHANGED, onAccess)
      socket.off(SocketEvents.CHANNELS_CHANGED, onChannelsChanged)
      socket.off(SocketEvents.VOICE_JOIN, onVoiceJoin)
      socket.off(SocketEvents.DM_CALL, onDmCall)
      socket.off(SocketEvents.DM_CALL_RING, onDmRing)
      socket.off(SocketEvents.DM_CALL_RING_ENDED, onDmRingEnded)
      socket.off(SocketEvents.FRIEND_CALL, onFriendCall)
      socket.off(SocketEvents.STAGE_UPDATED, onStage)
      socket.off(SocketEvents.EVENTS_CHANGED, onEvents)
      socket.off(SocketEvents.HOME_CARDS, onHomeCards)
      socket.off(SocketEvents.THEMES_CHANGED, refreshOfferedThemes)
      socket.off(SocketEvents.THEMES_CHANGED, refreshServerThemes)
      socket.off(SocketEvents.SERVER_THEME, refreshServerThemes)
      socket.off(SocketEvents.SERVER_THEMES_MINE, refreshServerThemes)
      socket.off(SocketEvents.LANGUAGE_MINE, onLanguage)
      socket.off(SocketEvents.VOICE_LEAVE, onVoiceLeave)
      socket.off(SocketEvents.VOICE_STATE_UPDATE, onVoiceState)
      socket.off(SocketEvents.VOICE_CAPACITY, onVoiceCapacity)
      socket.off(SocketEvents.VOICE_WATCHERS, onVoiceWatchers)
      socket.off(SocketEvents.VOICE_SOUND, onVoiceSound)
      socket.off(SocketEvents.SERVER_LOCKS, onServerLocks)
      socket.off(SocketEvents.VOICE_MODERATED, onVoiceModerated)
      socket.off(SocketEvents.VOICE_VIDEO_LIMIT, onVideoLimit)
      socket.off(SocketEvents.VOICE_INVITE, onVoiceInvite)
      socket.off(SocketEvents.VOICE_INVITES_ENDED, onInvitesEnded)
      socket.off(SocketEvents.VOICE_TAB, onVoiceTab)
      socket.off(SocketEvents.VOICE_TALK, onVoiceTalk)
      socket.off(SocketEvents.VOICE_HELD, onVoiceHeld)
      socket.off(SocketEvents.VOICE_FULL, onVoiceFull)
      socket.off(SocketEvents.VOICE_WAIT_OVER, onVoiceWaitOver)
      socket.off(SocketEvents.VOICE_WAITS, onVoiceWaits)
      socket.off(SocketEvents.MESSAGE_DELETED, onDeleted)
      socket.off(SocketEvents.MESSAGES_DELETED, onManyDeleted)
      socket.off(SocketEvents.MESSAGE_PINNED, onPinned)
      socket.off(SocketEvents.MESSAGE_REACTION, onReaction)
      socket.off(SocketEvents.MESSAGE_PREVIEWS_HIDDEN, onPreviewsHidden)
      socket.off(SocketEvents.MESSAGE_FILES, onFiles)
      socket.off(SocketEvents.CHANNEL_CREATED, onChannel)
      socket.off(SocketEvents.CHANNEL_UPDATED, onChannel)
      socket.off(SocketEvents.CHANNEL_DELETED, onChannelDeleted)
      socket.off(SocketEvents.CHANNEL_ACTIVITY, onActivity)
      socket.off(SocketEvents.ROLES_UPDATED, onRoles)
      socket.off(SocketEvents.SERVER_UPDATED, onServerUpdated)
      socket.off(SocketEvents.TRANSFER_UPDATED, onTransfer)
      socket.off(SocketEvents.MEMBERS_CHANGED, onMembersChanged)
      socket.off(SocketEvents.NOTIFICATION, onNotification)
      socket.off(SocketEvents.USER_UPDATED, onUserUpdated)
      socket.off(SocketEvents.SERVER_DELETED, onServerDeleted)
      socket.off(SocketEvents.SERVER_REMOVED, onRemoved)
      socket.off(SocketEvents.TYPING_UPDATE, onTyping)
      socket.off(SocketEvents.SOCKET_READY, onReady)
      socket.off(SocketEvents.MESSAGE_NEW, onMessage)
      socket.off(SocketEvents.PRESENCE_UPDATE, onPresence)
      socket.off(SocketEvents.FRIENDS_CHANGED, onFriends)
      socket.off(SocketEvents.DMS_CHANGED, onDmsChanged)
      socket.off(SocketEvents.MEMBER_JOINED, onJoined)
      socket.off(SocketEvents.MEMBER_LEFT, onLeft)
    }
  }, [receive, navigate])
}
