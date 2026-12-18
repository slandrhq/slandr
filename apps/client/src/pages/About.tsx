import { useEffect, useRef, useState } from 'react'
import { PageBones } from '../components/ui/Bones'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { WhoRuns } from '../components/ui/WhoRuns'
import { DASHBOARD, InstancePermissions, type AboutPage as Page, type PublicServerCard as Server } from '@slandr/shared'
import { AppShell } from '../components/layout/AppShell'
import { PhoneHeader } from '../components/layout/PhoneSettings'
import { Attribution, InstanceLockup, Lockup } from '../components/brand/Logo'
import { BackChevron } from '../components/ui/BackChevron'
import { EmptyState } from '../components/ui/EmptyState'
import { primaryButton } from '../components/ui/Modal'
import { Document } from '../components/ui/Document'
import { api, ApiError } from '../lib/api'
import { PublicServerCard, useJoinPublicServer } from '../components/servers/PublicServerCard'
import { acceptAbout, markAboutSeen, useAboutPage, useAboutTitle, useAboutUpdated, useMustAcceptAbout } from '../lib/about'
import { useInstancePermission } from '../lib/instanceAccess'
import { useTitle } from '../lib/title'
import { usePage } from '../lib/pageMotion'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { formatNumber, shape, shortDate } from '../lib/clock'

const longDate = shape({ month: 'long', day: 'numeric', year: 'numeric' })

/**
 * /about: the front page's words (About <instance> until 0.9.18; 1.13 before signing in, 2.14 after). Anyone can
 * read it. Opening it stops the Front page card saying Updated; after a change that
 * matters, the bar at the bottom accepts it.
 */
export default function AboutPage() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)
  const isInitialized = useAuthStore((s) => s.isInitialized)
  const title = useAboutTitle()
  useTitle(title)
  if (!isInitialized) return <PageBones label={t('Loading the front page')} />
  return user && !user.deactivatedAt ? <SignedIn title={title} /> : <SignedOut title={title} />
}

function SignedOut({ title }: { title: string }) {
  const { t } = useTranslation()
  const open = useInstanceStore((s) => !!s.info?.openRegistration)
  const { page, failed } = useAboutPage()
  const arriving = usePage()
  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-4 sm:px-6">
        <Link to="/login" aria-label={t('Sign in')} className="flex min-w-0 items-end gap-2.5 no-underline">
          <span className="hidden sm:block"><InstanceLockup /></span>
          <span className="sm:hidden"><Lockup height={34} /></span>
          <span className="mb-0.5 min-w-0 truncate text-[13px] text-muted sm:hidden">{window.location.hostname}</span>
        </Link>
        <span className="flex-1" />
        {open && <Link to="/register" className="hidden h-11 items-center rounded-pill px-4 text-sm font-semibold text-accent no-underline hover:bg-hover sm:flex">{t('Create an account')}</Link>}
        <Link to="/login" className="flex h-11 shrink-0 items-center rounded-pill border border-edge px-5 text-sm font-semibold text-ink no-underline hover:bg-hover">{t('Sign in')}</Link>
      </header>
      <article ref={arriving.ref} className={`mx-auto w-full max-w-[760px] flex-1 px-5 pb-16 pt-8 sm:px-8 sm:pt-11 ${arriving.className}`} style={arriving.style}>
        <AboutBody title={title} page={page} failed={failed} banner={false} />
        <p className="mt-8 border-t border-line pt-5 text-[15px] leading-relaxed text-muted">
          {open
            ? <Trans t={t}>New here? <Link to="/register" className="font-semibold text-accent">Create an account</Link>. Already have one? <Link to="/login" className="font-semibold text-accent">Sign in</Link>.</Trans>
            : <Trans t={t}>Got an invite link? Open it to create your account. Already have one? <Link to="/login" className="font-semibold text-accent">Sign in</Link>.</Trans>}
        </p>
        <WhoRuns className="mt-5 text-[13px] leading-relaxed text-muted" />
      </article>
      <footer className="px-5 pb-6"><Attribution /></footer>
    </div>
  )
}

function SignedIn({ title }: { title: string }) {
  const { t } = useTranslation()
  const mustAccept = useMustAcceptAbout()
  const updated = useAboutUpdated()
  // What changed shows while it's news to you: when you opened the page, or until you accept.
  const [news] = useState(updated)
  const { page, failed } = useAboutPage()
  useEffect(() => { if (page && updated) markAboutSeen() }, [page, updated])
  return (
    <AppShell bare>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <PhoneHeader back={{ to: '/home', label: t('Back to {{page}}', { page: t(DASHBOARD) }) }} title={title}
          sub={page?.updatedAt ? t('Updated {{date}}', { date: shortDate(page.updatedAt) }) : undefined} />
        <article className="mx-auto max-w-[760px] px-5 pb-40 pt-6 sm:px-8 md:pt-7">
          <Link to="/home" className="mb-3 hidden h-10 items-center gap-1.5 text-sm font-medium text-ink no-underline md:inline-flex">
            <BackChevron />
            {t(DASHBOARD)}
          </Link>
          <AboutBody title={title} page={page} failed={failed} banner={news || mustAccept} />
          {!!page?.publicServers && <ServersToJoin count={page.publicServers} />}
          <p className="mt-8 border-t border-line pt-5 text-[15px] text-muted">
            <Trans t={t}>New here? <Link to="/guide" className="font-semibold text-accent">The Guide</Link> shows how everything works.</Trans>
          </p>
          <WhoRuns signedIn className="mt-5 text-[13px] leading-relaxed text-muted" />
        </article>
      </main>
      {mustAccept && page && <AcceptBar version={page.version} revision={page.revision ?? null} />}
    </AppShell>
  )
}

/**
 * Signed in, the public servers too (0.9.19, option b of board 19.3): the visitor's front page lists them under the
 * same words, so /about means the same thing signed in or out. Find a server's cards, in the visitor's order (the
 * newest public first), saying "You're in it" with Open for yours, else Join. Shown whenever there's one to list,
 * whether or not the front page is shown to visitors, as Find a server does.
 */
function ServersToJoin({ count }: { count: number }) {
  const { t } = useTranslation()
  const [list, setList] = useState<Server[] | null>(null)
  const { join, busy, error, setError } = useJoinPublicServer()
  useEffect(() => {
    let live = true
    api.get<{ servers: Server[] }>('/api/public-servers')
      .then(({ servers }) => { if (live) setList(servers) })
      .catch(() => { if (live) setError(t('The servers didn’t load. Try again in a moment.')) })
    return () => { live = false }
  }, [count, setError, t])
  // The count is the page's (it has no cap); the list stops at the server's 200. One that came back empty (they went
  // private meanwhile) shows nothing, not "0 public servers" over no cards
  if (list && list.length === 0) return null
  return (
    <section aria-labelledby="about-servers" className="mt-9 border-t border-line pt-7">
      <div className="flex items-baseline gap-3">
        <h2 id="about-servers" className="min-w-0 flex-1 font-display text-2xl font-semibold tracking-tight">{t('Servers you can join')}</h2>
        <span className="shrink-0 text-[13px] text-muted">{t('{{count, number}} public servers', { count, defaultValue_one: '{{count, number}} public server' })}</span>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {list && (
        <ul className="mt-4 grid gap-4 sm:grid-cols-2">
          {list.map((s) => <PublicServerCard key={s.id} server={s} heading="h3" inIt joining={busy === s.id} onJoin={() => void join(s)} />)}
        </ul>
      )}
      {list && list.length < count && (
        <p className="mt-4 text-sm text-muted"><Trans t={t}>Showing {{ shown: formatNumber(list.length) }} of {{ total: formatNumber(count) }}. <Link to="/servers/find" className="font-semibold text-accent">Find a server</Link> searches them all.</Trans></p>
      )}
    </section>
  )
}

/** The title, when it was last changed, what changed, and the page. */
function AboutBody({ title, page, failed, banner }: { title: string; page: Page | null; failed: boolean; banner: boolean }) {
  const { t } = useTranslation()
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const canEdit = useInstancePermission(InstancePermissions.EDIT_ABOUT)
  const signedIn = useAuthStore((s) => !!s.user)
  return (
    <>
      <h1 className="hidden font-display text-[36px] font-semibold leading-tight tracking-tight sm:text-[44px] md:block">{title}</h1>
      {/* Signed out, phones have no header title: the page's own. */}
      {!signedIn && <h1 className="font-display text-[32px] font-semibold leading-tight tracking-tight md:hidden">{title}</h1>}
      {page?.updatedAt && (
        <p className="mt-1.5 text-sm text-muted">{t('By the Admins of {{instance}} · updated {{date}}', { instance: instanceName, date: longDate(page.updatedAt) })}</p>
      )}
      {banner && page?.newsAt && (
        <div role="note" className="mt-6 flex items-start gap-3 rounded-14 border border-accent/25 bg-accent-soft px-4 py-3.5 text-[15px] leading-normal">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-accent" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.5h.01" /></svg>
          <span><strong>{page.newsBy ? t('Updated {{date}} by {{name}}.', { date: shortDate(page.newsAt), name: page.newsBy }) : t('Updated {{date}}.', { date: shortDate(page.newsAt) })}</strong>{page.changeNote ? ` ${page.changeNote}` : ''}</span>
        </div>
      )}
      <div className="mt-7">
        {failed && !page && <p className="text-muted">{t('This page didn’t load. Try again in a moment.')}</p>}
        {page && (page.body.trim()
          ? <Document source={page.body} />
          : <EmptyState title={t('Nothing here yet')} action={canEdit && <Link to="/admin/about" className={`${primaryButton} no-underline`}>{t('Write it')}</Link>}>
              {canEdit && t('The rules, terms and news for everyone here.')}
            </EmptyState>)}
      </div>
    </>
  )
}

/** After a change that matters (2.14): accept it to post again. */
function AcceptBar({ version, revision }: { version: number; revision: number | null }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const accept = async () => {
    setBusy(true)
    setError('')
    try {
      // The version and (1.0.0) the revision this page shows: a quiet save made while it was read is refused too
      await acceptAbout(version, revision)
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? err.message : t('That didn’t work. Try again.'))
      // It changed: the page reloads with the new version (the instance info says so).
      if (err instanceof ApiError && err.status === 409) await useInstanceStore.getState().refresh().catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div role="region" aria-label={t('Accept the change')} className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4 shadow-[0_-12px_28px_rgba(35,33,29,.08)] md:px-12 md:py-[18px]">
      <div className="mx-auto flex max-w-[760px] flex-col gap-3 md:flex-row md:items-center md:gap-6">
        <p className="flex-1 text-sm leading-normal md:text-[15px]">
          <Trans t={t}><strong>These changed since you accepted them.</strong> Accept to keep posting. You can read everything until then.</Trans>
          {error && <span role="alert" className="mt-1 block text-danger">{error}</span>}
        </p>
        <button ref={button} onClick={() => void accept()} disabled={busy}
          className="h-[52px] shrink-0 rounded-xl bg-accent px-6 text-base font-semibold text-on-accent hover:bg-accent-dark disabled:opacity-60 md:h-12 md:rounded-10">
          {busy ? t('Accepting…') : t('I accept')}
        </button>
      </div>
    </div>
  )
}
