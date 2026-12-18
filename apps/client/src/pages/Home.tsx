import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DASHBOARD, type DiscordRolesView } from '@slandr/shared'
import { AppShell } from '../components/layout/AppShell'
import { ServerRail, useWayBack } from '../components/layout/ServerRail'
import { CreateServerDialog } from '../components/dialogs/CreateServerDialog'
import { JoinInviteDialog } from '../components/dialogs/JoinInviteDialog'
import { NewMessageDialog } from '../components/dialogs/NewMessageDialog'
import { AddFriendDialog } from '../components/dialogs/AddFriendDialog'
import { CommunitiesDialog } from '../components/dialogs/CommunitiesDialog'
import { HomeVoiceBar } from '../components/voice/VoiceSidebar'
import { CallBanner } from '../components/voice/CallBanner'
import { Avatar } from '../components/ui/Avatar'
import { Mark } from '../components/brand/Logo'
import { lastChannel } from '../lib/lastChannel'
import { api, inBackground } from '../lib/api'
import { useMustVerify } from '../lib/verification'
import { VerifyBanner } from '../components/chat/VerifyBanner'
import { useAuthStore } from '../stores/authStore'
import { useDmStore, useListedDms } from '../stores/dmStore'
import { useFriendStore } from '../stores/friendStore'
import { useInstanceStore } from '../stores/instanceStore'
import { useCanOwnAnother, useServerStore } from '../stores/serverStore'
import { useTitle } from '../lib/title'
import { myAvatar } from '../lib/avatar'
import { AccountItems } from '../components/layout/ChannelSidebar'
import { Sheet } from '../components/ui/Sheet'
import { Scrim } from '../components/ui/Modal'
import { SheetAction } from '../components/layout/PhoneSettings'
import { useDesktop, useMediaQuery, useMotion } from '../lib/media'
import { dismissTip, useTip } from '../lib/tips'
import { useAboutUpdated, useAboutWritten, useMustAcceptAbout } from '../lib/about'
import { BookIcon, GuideCard, ScrollIcon, homePill as pill } from '../components/layout/GettingStarted'
import { HomeHeadline } from '../components/home/HomeHeadline'
import { AskToHostDialog, hostingRow, useMyHosting } from '../components/hosting/Hosting'
import { HouseIcon } from '../components/hosting/HouseIcon'
import { useHostingStore } from '../stores/hostingStore'
import { FirstVisit } from '../components/home/FirstVisit'
import { useHomeDialog } from '../components/home/dialogs'
import { homeCards, type HomeCard } from '../components/home/registry'
import { usePackedColumns } from '../components/home/pack'
import { useHomeOrder } from '../components/home/order'
import { usePushAway } from '../components/home/PushAway'
import { useHomeCardsStore, useLiveNowStore, useModQueueStore } from '../stores/homeStore'
import { CardSlot, openArrivals } from '../components/home/arrival'
import { CardMoves } from '../components/home/moves'
import { usePageFrom } from '../lib/pageMotion'
import '../components/home/cards'

/** / → the last channel you had open, else your first server, else Home. */
export default function RootRedirect() {
  const { t } = useTranslation()
  const servers = useServerStore((s) => s.servers)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const location = useLocation()
  useEffect(() => { inBackground(loadServers()) }, [loadServers])
  if (!serversLoaded) return <div className="loading">{t('Loading…')}</div>
  const last = lastChannel()
  if (last && servers.some((s) => s.id === last.serverId)) return <Navigate to={`/channels/${last.serverId}/${last.channelId}`} replace />
  if (servers[0]) return <Navigate to={`/channels/${servers[0].id}`} replace />
  // Setup's "Create your first server" carries the dialog along.
  return <Navigate to="/home" replace state={location.state} />
}

/** /home (15.3, 15.10): one headline, what is new since you were here, then the places you go back to, as cards. */
export function HomePage() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  useTitle(t(DASHBOARD))
  // The instance's name, or null while it isn't known (a sentence it would start then says "This instance" whole)
  const knownName = useInstanceStore((s) => s.info?.name ?? null)
  const instanceName = knownName ?? t('this instance')
  const servers = useServerStore((s) => s.servers)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const loadOwnership = useServerStore((s) => s.loadOwnership)
  const canOwn = useCanOwnAnother()
  const hosting = useMyHosting()
  const mustVerify = useMustVerify()
  const conversations = useListedDms()
  const loadDms = useDmStore((s) => s.load)
  const friends = useFriendStore((s) => s.data)
  const location = useLocation()
  const desktop = useDesktop()
  const three = useMediaQuery('(min-width: 1280px)')
  const back = useWayBack()
  const [params, setParams] = useSearchParams()
  const [accountOpen, setAccountOpen] = useState(false)
  // Before the cards first draw (they read it as they render): the ones drawn in Home's first moments arrive, from
  // the side Home's page comes from
  const from = usePageFrom()
  useState(() => openArrivals(from))
  const dialog = useHomeDialog((s) => s.dialog)
  const setDialog = useHomeDialog((s) => s.open)
  // A link to /home with state { dialog: 'create' } opens Create a server (the Guide, Setup); ?communities=1 the communities dialog.
  useEffect(() => {
    const wanted = (location.state as { dialog?: 'create' } | null)?.dialog ?? (params.get('communities') ? 'communities' : null)
    if (wanted) setDialog(wanted)
    return () => setDialog(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Did you come from Discord? (0.9.10): offered while a server here moved from Discord and yours is connected, until dismissed.
  const offer = useTip('communities')
  const [droles, setDroles] = useState<DiscordRolesView | null>(null)
  useEffect(() => {
    if (!offer.show && !params.get('communities')) return
    api.get<DiscordRolesView>('/api/users/me/discord-roles').then(setDroles).catch(() => setDroles(null))
  }, [offer.show, params])
  useEffect(() => { if (params.get('communities')) setParams({}, { replace: true }) }, [params, setParams])

  // Here at last: the pointer at Home (2.11) has done its job.
  useEffect(() => { dismissTip('home') }, [])
  // Your order of the cards (0.9.14), whether you moderate anywhere (the moderators' card is for you), and the calls
  const { order, hidden, forMe } = useHomeOrder()
  // Pushing a card away (0.9.14): its arrow, its slide out, the others closing the gap; Undo on a phone
  const grid = useRef<HTMLDivElement>(null)
  const away = usePushAway(!desktop)
  const motion = useMotion()
  // Whether each card has something to show now (0.9.14): every registered card's useShowing, in the registry's
  // order, which is fixed before Home first draws; a card for you and not pushed away also asks for what it reads
  const wanted = (c: HomeCard) => !hidden.has(c.id) && forMe(c)
  const showing = new Map(homeCards.map((c) => [c.id, c.useShowing ? c.useShowing(wanted(c)) : true]))
  useEffect(() => {
    if (!useHomeCardsStore.getState().loaded) inBackground(useHomeCardsStore.getState().load())
    inBackground(useModQueueStore.getState().load())
    // The calls going on: Live now draws them, and the Friends card shows a friend's (whether or not Live now is pushed away)
    inBackground(useLiveNowStore.getState().load())
  }, [])
  useEffect(() => {
    inBackground(loadServers())
    inBackground(loadOwnership())
    inBackground(loadDms())
    // Friends come with the live connection (hooks/useSocket.ts). Where that has not brought them in a moment,
    // Home asks: a first visit waits for them, and with no connection it would wait for good, with no way in on a phone.
    const friendsLate = setTimeout(() => { if (!useFriendStore.getState().data) inBackground(useFriendStore.getState().load()) }, 1500)
    return () => clearTimeout(friendsLate)
  }, [loadServers, loadOwnership, loadDms])
  const aboutWritten = useAboutWritten(), aboutUpdated = useAboutUpdated(), mustAccept = useMustAcceptAbout()
  const acceptedBefore = useAuthStore((s) => s.user?.aboutAcceptedVersion != null)
  // The line under the headline (0.9.19): always while the rules wait for you, whatever the cards' order; for a change
  // you haven't read only while the Front page card is pushed away or switched off (the card says it otherwise)
  const aboutNews = aboutWritten && (mustAccept || (aboutUpdated && hidden.has('front')))

  // The number of columns comes from the window alone. Only the cards that show are laid out (2026-10-15): one pushed
  // away, not for you or with nothing to show takes no room. Since 2026-10-29 by their heights, for the shortest page
  // (usePackedColumns: the first cards head the columns, the rest in your order where the page stays shortest), and
  // when one comes or goes the others move to their new places (CardMoves)
  const cols = !desktop ? 1 : three ? 3 : 2
  const drawn = order.filter((c) => wanted(c) && showing.get(c.id))
  // (a hook: before the Friends tab's redirect below)
  const columns = usePackedColumns(grid, drawn, cols)

  // Friends used to be a tab of Home (2.4): the old address still lands, on its own page now.
  if (params.get('tab') === 'friends') return <Navigate to="/friends" replace />

  const yours = servers.filter((s) => !s.adminView)
  const loaded = serversLoaded && conversations !== null && friends !== null
  // A first visit: no server, no conversation, no friend, no request either way. Until the three lists are in, or
  // one that is in says otherwise (a server, a conversation, a friend, a request), the headline's bone alone: not
  // cards that turn into the welcome.
  const nothingYet = yours.length === 0 && !conversations?.length && !(friends && (friends.friends.length > 0 || friends.incoming.length > 0 || friends.outgoing.length > 0))
  const first = loaded && nothingYet
  const undecided = !loaded && nothingYet
  const canCreate = canOwn === true && !mustVerify
  const layout = columns.map((col) => col.map((c) => c.id).join(' ')).join(' | ')
  // A User (0.9.20): the + offers what hosting does for them (Ask to host, or how far Earned is), and Earned is checked
  // as they try: met now, Create a server opens straight away
  const hostRow = canCreate ? null : hostingRow(hosting, knownName)
  const addServer = async () => {
    if (canCreate) { setDialog('add'); return }
    // Asked again as it's pressed: the ways may have changed since Home loaded; with Earned on, it's checked first
    const now = await useHostingStore.getState().loadMine(hosting?.rank === 'user' && hosting.ways.earned).catch(() => null)
    if (now?.rank === 'host') { await loadOwnership().catch(() => {}); setDialog('create'); return }
    setDialog(hostingRow(now ?? hosting, knownName) ? 'add' : 'join')
  }

  return (
    <AppShell bare home>
      {desktop && <ServerRail onAdd={() => void addServer()} canCreate={canOwn === true} />}
      <main className="min-w-0 flex-1 overflow-y-auto" data-ground="home">
        {/* A phone (10A): Home's own top bar, with the mark leading back to where you were and your account in a sheet. Drawn only there: a computer has one "Back to <server>" link, the logo's. */}
        {!desktop && (
          <header className="cast-down sticky top-0 z-20 flex h-16 items-center gap-1 bg-paper px-1.5">
            {back
              ? <Link to={back.to} aria-label={t('Back to {{server}}', { server: back.name })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl no-underline hover:bg-hover"><Mark size={32} /></Link>
              : <span className="flex h-11 w-11 shrink-0 items-center justify-center"><Mark size={32} /></span>}
            <span className="min-w-0 flex-1 truncate pl-1.5 font-display text-2xl font-semibold tracking-tight">{t(DASHBOARD)}</span>
            <button onClick={() => setAccountOpen(true)} aria-label={t('Your account: {{name}}', { name: user.name })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover">
              <Avatar id={user.id} name={user.name} image={myAvatar(user)} size={34} />
            </button>
          </header>
        )}
        {accountOpen && !desktop && <Sheet label={t('Your account')} role="menu" onClose={() => setAccountOpen(false)}><AccountItems onDone={() => setAccountOpen(false)} /></Sheet>}
        <CallBanner className="sticky top-16 z-20" />
        <HomeVoiceBar />
        <div className={`mx-auto px-4 pb-16 pt-5 md:px-8 md:pt-10 ${first ? 'max-w-[960px]' : cols === 3 ? 'max-w-[1296px]' : cols === 2 ? 'max-w-[960px]' : 'max-w-[640px]'}`}>
          <HomeHeadline first={first} firstLine={t('Welcome to {{instance}}, {{name}}', { instance: instanceName, name: user.name.trim().split(/\s+/)[0] })} desktop={desktop} />
          {first && <p className="-mt-4 mb-5 text-[15px] text-muted md:-mt-6 md:mb-7 md:text-base">{canCreate ? t('Start by joining a server, or create your own.') : hostRow?.action === 'ask' ? t('Start by joining a server, or ask to host your own.') : t('Start by joining a server.')}</p>}

          {mustVerify && canOwn === true && <div className="mb-4"><VerifyBanner where="create-server" /></div>}
          {/* The front page (About <instance> until 0.9.18) with rules to accept, or news you haven't read with its card away (2A, 19.0): a line under the headline, gone once read */}
          {aboutNews && (
            <Link to="/about" className="about-news mb-4 flex min-h-[52px] items-center gap-3 rounded-14 px-4 py-2 text-[15px] font-semibold no-underline md:px-5">
              <ScrollIcon size={18} />
              <span className="min-w-0 flex-1 truncate">{mustAccept ? (acceptedBefore ? t('The front page’s rules changed. Read them and accept to keep posting.') : t('Read the front page’s rules and accept them to post.')) : t('The front page was updated')}</span>
              <span className="shrink-0 text-sm">{t('Read it')}</span>
            </Link>
          )}
          {offer.show && droles?.connected && droles.imported && (
            <section aria-label={t('Did you come from Discord?')} className="card-lift mb-4 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-14 border border-line bg-surface px-4 py-4 md:px-5">
              <div className="min-w-0 flex-1 basis-60">
                <h2 className="font-display text-lg font-semibold tracking-tight">{t('Did you come from Discord?')}</h2>
                <p className="mt-0.5 text-sm text-muted">{knownName ? t('{{instance}} can ask Discord which of your servers moved here, and get you into them.', { instance: knownName }) : t('This instance can ask Discord which of your servers moved here, and get you into them.')}</p>
              </div>
              <div className="flex gap-2">
                <button onClick={offer.dismiss} className={`${pill} text-muted`}>{t('Not now')}</button>
                <button onClick={() => setDialog('communities')} className={pill}>{t('Find my communities')}</button>
              </div>
            </section>
          )}
          {/* The Guide's card (0.7.2): above the cards until dismissed; on a first visit it is one of the things to do */}
          {!first && !undecided && <div className="[&>section]:!mb-4"><GuideCard /></div>}

          {first ? <FirstVisit canCreate={canCreate} canAsk={hostRow?.action === 'ask'} /> : undecided ? null : (
            <div ref={grid} className="grid gap-4 md:gap-[18px]" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
              {columns.map((col, i) => (
                <div key={i} className="flex min-w-0 flex-col gap-4 md:gap-[18px]">
                  {col.map((c) => {
                    const at = drawn.indexOf(c)
                    return <CardSlot.Provider key={c.id} value={{ place: at, push: () => away.push(c, drawn[at + 1] ?? drawn[at - 1] ?? null), leaving: away.leaving === c.id }}><c.Card /></CardSlot.Provider>
                  })}
                </div>
              ))}
            </div>
          )}
          <CardMoves grid={grid} layout={layout} motion={motion} />

          {/* The Guide (7): the row at the foot, where a second row pushes nothing down; and (0.9.14) the way to
              Appearance → Dashboard's cards, where a card pushed away comes back and the order is yours. The front page
              has its own card since 0.9.19 */}
          <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-line pt-5">
            <Link to="/guide" className={pill}><BookIcon size={16} />{t('Guide')}</Link>
            <Link to="/settings/appearance#home-cards" aria-label={t("Customize {{page}}'s cards", { page: t(DASHBOARD) })} className="ml-auto inline-flex h-11 items-center gap-1 rounded-10 px-2 text-sm font-semibold text-accent-ink no-underline hover:bg-hover">
              {t('Customize')}
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
            </Link>
          </div>
          {away.live}
        </div>
      </main>
      {dialog === 'add' && (
        <AddServerChoice hostRow={hostRow} onAsk={() => setDialog('ask')} onCreate={() => setDialog('create')} onJoin={() => setDialog('join')} onClose={() => setDialog(null)} />
      )}
      {dialog === 'ask' && <AskToHostDialog onClose={() => setDialog(null)} />}
      {dialog === 'create' && <CreateServerDialog onClose={() => setDialog(null)} />}
      {dialog === 'join' && <JoinInviteDialog onClose={() => setDialog(null)} />}
      {dialog === 'message' && <NewMessageDialog onClose={() => setDialog(null)} />}
      {dialog === 'friend' && <AddFriendDialog onClose={() => setDialog(null)} />}
      {dialog === 'communities' && droles && <CommunitiesDialog hasGuilds={droles.hasGuilds} backTo="/home?communities=1" onClose={() => { setDialog(null); offer.dismiss() }} />}
    </AppShell>
  )
}

function AddServerChoice({ hostRow, onAsk, onCreate, onJoin, onClose }: { hostRow: ReturnType<typeof hostingRow>; onAsk: () => void; onCreate: () => void; onJoin: () => void; onClose: () => void }) {
  // Public servers (0.9.10), when the instance has them
  const { t } = useTranslation()
  const findable = useInstanceStore((s) => s.info?.publicServers !== false)
  const desktop = useDesktop()
  // A User's first row (0.9.20): Ask to host a server where a Host has Create a server; waiting, not pressable; or
  // how far Earned is, opening Profile
  const first = hostRow ? (
    hostRow.action === 'ask'
      ? <button onClick={onAsk} className="flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left row-bar hover:bg-hover">
        {!desktop && <span className="flex w-6 justify-center"><HouseIcon /></span>}
        <span className="min-w-0"><span className="block text-[15px] font-semibold md:text-[15px] max-md:text-base">{hostRow.label}</span><span className="block text-[13px] font-medium text-muted">{hostRow.sub}</span></span>
      </button>
      : hostRow.action === 'profile'
        ? <Link to="/settings/profile" className="flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left text-ink no-underline row-bar hover:bg-hover">
          {!desktop && <span className="flex w-6 justify-center"><HouseIcon /></span>}
          <span className="min-w-0"><span className="block text-[15px] font-semibold">{hostRow.label}</span><span className="block text-[13px] font-medium text-muted">{hostRow.sub}</span></span>
        </Link>
        : <div aria-disabled="true" className="flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left text-muted">
          {!desktop && <span className="flex w-6 justify-center"><HouseIcon /></span>}
          <span className="min-w-0"><span className="block text-[15px] font-semibold">{hostRow.label}</span><span className="block text-[13px] font-medium">{hostRow.sub}</span></span>
        </div>
  ) : null
  // Escape and a press outside are the sheet's and the dialog's own (lib/overlays)
  // A phone: a sheet like every other phone menu (handle, icons, 56 px rows).
  if (!desktop) return (
    <Sheet label={t('Add a server')} onClose={onClose}>
      {first ?? <SheetAction icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>} label={t('Create a server')} onClick={onCreate} />}
      <SheetAction icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>} label={t('Join with an invite')} onClick={onJoin} />
      {findable && (
        <Link to="/servers/find" className="flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left text-ink no-underline active:bg-hover [@media(hover:hover)]:hover:bg-hover">
          <span className="flex w-6 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg></span>
          <span className="text-base font-semibold">{t('Find a server')}</span>
        </Link>
      )}
    </Sheet>
  )
  return (
    <Scrim onClose={onClose} takeFocus className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 animate-scrim">
      <div role="dialog" aria-label={t('Add a server')} className="w-full max-w-[360px] rounded-2xl border border-edge bg-surface p-2 shadow-lift-2 animate-dialog">
        {first ?? <button onClick={onCreate} className="flex h-14 w-full items-center rounded-10 px-3 text-left text-[15px] font-semibold row-bar hover:bg-hover">{t('Create a server')}</button>}
        <button onClick={onJoin} className="flex h-14 w-full items-center rounded-10 px-3 text-left text-[15px] font-semibold row-bar hover:bg-hover">{t('Join with an invite')}</button>
        {findable && <Link to="/servers/find" className="flex h-14 w-full items-center rounded-10 px-3 text-left text-[15px] font-semibold text-ink no-underline row-bar hover:bg-hover">{t('Find a server')}</Link>}
      </div>
    </Scrim>
  )
}
