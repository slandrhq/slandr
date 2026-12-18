import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { usePage } from '../lib/pageMotion'
import { DASHBOARD, type PublicServerCard } from '@slandr/shared'
import { FrontPageLink } from '../components/ui/FrontPageLink'
import { api, ApiError, inBackground } from '../lib/api'
import { useTitle } from '../lib/title'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { useServerStore } from '../stores/serverStore'
import { InstanceLockup, Lockup } from '../components/brand/Logo'
import { ServerTile } from '../components/layout/ServerSwitcher'
import { ServerBand } from '../components/layout/ServerBand'
import { ReportDialog } from '../components/dialogs/ReportDialog'
import { ProviderMark } from '../components/ui/ProviderButtons'
import { Bone, BoneLines, Bones } from '../components/ui/Bones'
import { primaryButton, secondaryButton } from '../components/ui/Modal'
import { withDeviceMark } from '../lib/deviceMark'
import { DemoTag } from '../components/ui/DemoTag'
import { TourPlayer } from '../components/servers/TourPlayer'
import { AgeQuestion } from '../components/channel/AgeGate'
import { tourLength } from '@slandr/shared'

/**
 * /s/:slug (0.9.10): a public server's page, by its own word or its id.
 * Signed in: Join, or Open. Signed out (where the app serves it: the dev
 * server, the desktop app): Join goes through the server's own invite,
 * where an account is made and joins in one step. On an instance behind
 * nginx a signed-out visitor gets the same page as plain HTML, which search
 * engines read.
 */
export default function PublicServerPage() {
  const { t } = useTranslation()
  const slug = useParams().slug ?? ''
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const instance = useInstanceStore((s) => s.info)
  const loadServers = useServerStore((s) => s.loadServers)
  const [server, setServer] = useState<PublicServerCard | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reporting, setReporting] = useState(false)
  const page = usePage()
  useTitle(server ? t('{{server}} on {{instance}}', { server: server.name, instance: instance?.name ?? window.location.hostname }) : t('A public server'))
  // Read again after the age question's yes (fix round 3): the whole card, with Join
  const [said, setSaid] = useState(0)
  useEffect(() => { api.get<{ server: PublicServerCard }>(`/api/public-servers/${encodeURIComponent(slug)}`).then(({ server }) => setServer(server)).catch(() => setServer(null)) }, [slug, user?.id, said])

  const join = async () => {
    if (!server) return
    setBusy(true)
    setError('')
    try {
      const joined = await api.post<{ serverId: string; channelId: string | null }>(`/api/public-servers/${server.id}/join`, await withDeviceMark())
      inBackground(loadServers())
      navigate(joined.channelId ? `/channels/${joined.serverId}/${joined.channelId}` : `/channels/${joined.serverId}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not join.'))
      setBusy(false)
    }
  }
  const discord = instance?.signInProviders.find((p) => p.kind === 'discord')

  return (
    <div className="flex min-h-screen flex-col bg-sidebar text-ink">
      <header className="flex h-[72px] shrink-0 items-center gap-4 px-4 sm:px-12">
        {user ? (
          <Link to="/home" aria-label={instance?.name ?? t(DASHBOARD)} className="flex items-end gap-2.5 no-underline">
            <span className="hidden sm:block"><InstanceLockup /></span>
            <span className="sm:hidden"><Lockup height={34} /></span>
          </Link>
        ) : (
          <FrontPageLink label={instance?.name ?? t('The front page')} className="flex items-end gap-2.5 no-underline">
            <span className="hidden sm:block"><InstanceLockup /></span>
            <span className="sm:hidden"><Lockup height={34} /></span>
          </FrontPageLink>
        )}
        <span className="flex-1" />
        {user
          ? <span className="text-sm font-semibold">{user.name}</span>
          : <Link to={`/login?next=${encodeURIComponent(`/s/${slug}`)}`} className={`${secondaryButton} h-10 text-sm no-underline`}>{t('Sign in')}</Link>}
      </header>
      <main ref={page.ref} className={`flex flex-1 items-start justify-center px-4 pb-10 pt-2 sm:pt-6 ${page.className}`} style={page.style}>
        {server === undefined && (
          <Bones label={t('Loading the server')} className="w-full max-w-[720px]">
            <div className="overflow-hidden rounded-20 border border-line bg-surface">
              <Bone className="aspect-[3/1]" style={{ borderRadius: 0 }} />
              <BoneLines className="px-5 pb-7 pt-5 sm:px-9 sm:pb-8" />
            </div>
          </Bones>
        )}
        {server === null && (
          <div className="w-full max-w-[560px] rounded-20 border border-line bg-surface p-8 text-center">
            <h1 className="font-display text-[26px] font-semibold tracking-tight">{t('That server isn’t public')}</h1>
            <p className="mt-2 text-sm text-muted">{t('It may have been taken off the list, or the link is wrong.')} {user ? <Link to="/servers/find" className="font-semibold text-accent">{t('Find a server')}</Link> : <FrontPageLink className="font-semibold text-accent">{t('The front page')}</FrontPageLink>}</p>
          </div>
        )}
        {/* An 18+ server signed out (0.10.0, S73): its name only, and Sign in, which comes back here. The server sends
            nothing else of it (no description, picture, banner, tour, member count or Join invite). Signed in without
            having said 18 or older (fix round 2): its name and description, no Join (the server sends no Join invite) */}
        {server && server.ageRestricted && (!user || !server.joinCode) && (
          <article className="w-full max-w-[720px] overflow-hidden rounded-20 border border-line bg-surface shadow-[0_20px_48px_rgba(35,33,29,.10)]">
            <div className="px-5 pb-7 pt-7 sm:px-9 sm:pb-8 sm:pt-8">
              <div className="flex items-end gap-4">
                <div className="w-fit rounded-[var(--corner-avatar,36%)] bg-surface"><ServerTile server={server} current={false} size={88} /></div>
                <div className="min-w-0 flex-1 pb-1">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <h1 className="min-w-0 truncate font-display text-[28px] font-semibold tracking-tight sm:text-[32px]">{server.name}</h1>
                    {server.demo && <DemoTag />}
                  </div>
                  <p className="text-[13px] text-muted">{t('For people 18 and older.')}</p>
                </div>
              </div>
              {server.description && <p className="mt-4 text-[16px] leading-relaxed text-ink-soft">{server.description}</p>}
              {user ? (
                <div className="mt-7 flex justify-center">
                  {/* The age question, as at an 18+ channel's door (fix round 3): a yes shows the whole card with Join */}
                  <AgeQuestion server what={server.name} prompt={t('{{server}} is marked 18 and over. Are you 18 or older?', { server: server.name })} onAnswered={(adult) => { if (adult) setSaid((n) => n + 1) }} />
                </div>
              ) : (
                <div className="mt-6">
                  <Link to={`/login?next=${encodeURIComponent(`/s/${slug}`)}`} className={`${primaryButton} flex h-12 w-full items-center justify-center rounded-12 no-underline`}>{t('Sign in')}</Link>
                  <p className="mt-2.5 text-center text-[13px] leading-normal text-muted">{t('Sign in to see more and to join.')}</p>
                </div>
              )}
            </div>
          </article>
        )}
        {server && !(server.ageRestricted && (!user || !server.joinCode)) && (
          <article className="w-full max-w-[720px] overflow-hidden rounded-20 border border-line bg-surface shadow-[0_20px_48px_rgba(35,33,29,.10)]">
            {/* Its banner, whole at 3 : 1, or its own colour (0.9.18) */}
            <ServerBand server={server} kind="page" />
            <div className="px-5 pb-7 sm:px-9 sm:pb-8">
              <div className="flex items-end gap-4">
                <div className="-mt-11 w-fit rounded-[var(--corner-avatar,36%)] border-4 border-surface bg-surface"><ServerTile server={server} current={false} size={88} /></div>
                <div className="min-w-0 flex-1 pb-1">
                  {/* A demo server's tag beside its name (0.9.19) */}
                  <div className="flex min-w-0 items-center gap-2.5">
                    <h1 className="min-w-0 truncate font-display text-[28px] font-semibold tracking-tight sm:text-[32px]">{server.name}</h1>
                    {server.demo && <DemoTag />}
                  </div>
                  <p className="text-[13px] text-muted">{server.memberCount !== null
                    ? t('Public server on {{instance}} · {{count, number}} members', { instance: instance?.name ?? window.location.hostname, count: server.memberCount, defaultValue_one: 'Public server on {{instance}} · {{count, number}} member' })
                    : t('Public server on {{instance}}', { instance: instance?.name ?? window.location.hostname })}</p>
                </div>
              </div>
              {server.description && <p className="mt-4 text-[16px] leading-relaxed text-ink-soft">{server.description}</p>}
              <div className="mt-6">
                {user ? (
                  server.member
                    ? <button type="button" onClick={() => navigate(`/channels/${server.id}`)} className={`${primaryButton} h-12 w-full rounded-12`}>{t('You’re a member · Open')}</button>
                    : <><button type="button" onClick={() => void join()} disabled={busy} className={`${primaryButton} h-12 w-full rounded-12`}>{busy ? t('Joining…') : t('Join {{server}}', { server: server.name })}</button><p className="mt-2.5 text-center text-[13px] text-muted">{t('Joining as {{name}}', { name: user.name })}</p></>
                ) : server.joinCode ? (
                  <>
                    <Link to={`/i/${server.joinCode}`} className={`${primaryButton} flex h-12 w-full items-center justify-center gap-2.5 rounded-12 no-underline`}>{discord && <ProviderMark provider={discord} size={18} />}{t('Join {{server}}', { server: server.name })}</Link>
                    <p className="mt-2.5 text-center text-[13px] leading-normal text-muted">{discord
                      ? <Trans t={t}>New here? Your account is made as you join; with Discord, your roles from there come with you. Already have one? <Link to={`/login?next=${encodeURIComponent(`/s/${slug}`)}`} className="font-semibold text-accent">Sign in</Link>.</Trans>
                      : <Trans t={t}>New here? Your account is made as you join. Already have one? <Link to={`/login?next=${encodeURIComponent(`/s/${slug}`)}`} className="font-semibold text-accent">Sign in</Link>.</Trans>}</p>
                  </>
                ) : null}
                {error && <p role="alert" className="mt-3 text-center text-sm text-danger">{error}</p>}
              </div>
              {/* Its tour video (0.9.19, board 19.24-11): under Join, nothing loaded until it's pressed */}
              {server.tour && (
                <section aria-labelledby="tour-h" className="mt-7">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <h2 id="tour-h" className="font-display text-[19px] font-semibold tracking-tight">{t('See inside first')}</h2>
                    <span className="text-[13px] text-muted">{t('A tour of its channels · {{length}}', { length: tourLength(server.tour.durationMs) })}</span>
                  </div>
                  <TourPlayer tour={server.tour} name={server.name} className="mt-2.5" />
                </section>
              )}
            </div>
          </article>
        )}
      </main>
      <footer className="flex flex-wrap gap-x-6 gap-y-1 px-4 pb-6 text-[13px] text-muted sm:px-12">
        <span>{t('Runs on Slandr, free software')}</span>
        <span className="flex-1" />
        <Link to="/about" className="font-medium text-muted">{t('Rules and terms')}</Link>
        {server && user && !server.member && <button type="button" onClick={() => setReporting(true)} className="font-medium text-muted">{t('Report this server')}</button>}
      </footer>
      {reporting && server && <ReportDialog target={{ kind: 'server', serverId: server.id, name: server.name }} onClose={() => setReporting(false)} />}
    </div>
  )
}
