import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Attribution, InstanceLockup, Lockup } from '../components/brand/Logo'
import { Document } from '../components/ui/Document'
import { EmptyState } from '../components/ui/EmptyState'
import { usePrivacyNotice } from '../lib/about'
import { useTitle } from '../lib/title'
import { usePage } from '../lib/pageMotion'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { shape } from '../lib/clock'

const longDate = shape({ month: 'long', day: 'numeric', year: 'numeric' })

/**
 * /privacy (1.0.0): the instance's privacy notice, which its Admins write on Instance admin → Front page. Anyone can
 * read it, signed in or not, in the sign-in pages' frame as /about is; sign-up names it, and the sign-in pages' footer
 * links to it once it's written.
 */
export default function PrivacyPage() {
  const { t } = useTranslation()
  const signedIn = useAuthStore((s) => !!s.user)
  const name = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const { notice, failed } = usePrivacyNotice()
  const arriving = usePage()
  const title = t('Privacy notice')
  useTitle(title)
  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-4 sm:px-6">
        <Link to={signedIn ? '/' : '/login'} aria-label={signedIn ? t('Home') : t('Sign in')} className="flex min-w-0 items-end gap-2.5 no-underline">
          <span className="hidden sm:block"><InstanceLockup /></span>
          <span className="sm:hidden"><Lockup height={34} /></span>
          <span className="mb-0.5 min-w-0 truncate text-[13px] text-muted sm:hidden">{window.location.hostname}</span>
        </Link>
        <span className="flex-1" />
        {!signedIn && <Link to="/login" className="flex h-11 shrink-0 items-center rounded-pill border border-edge px-5 text-sm font-semibold text-ink no-underline hover:bg-hover">{t('Sign in')}</Link>}
      </header>
      <article ref={arriving.ref} className={`mx-auto w-full max-w-[760px] flex-1 px-5 pb-16 pt-8 sm:px-8 sm:pt-11 ${arriving.className}`} style={arriving.style}>
        <h1 className="font-display text-[32px] font-semibold leading-tight tracking-tight sm:text-[44px]">{title}</h1>
        {notice?.updatedAt && notice.body.trim() && (
          <p className="mt-1.5 text-sm text-muted">{t('By the Admins of {{instance}} · updated {{date}}', { instance: name, date: longDate(notice.updatedAt) })}</p>
        )}
        <div className="mt-7">
          {failed && !notice && <p className="text-muted">{t('This page didn’t load. Try again in a moment.')}</p>}
          {notice && (notice.body.trim()
            ? <Document source={notice.body} />
            : <EmptyState title={t('No privacy notice here yet')}>{t('The Admins of {{instance}} haven’t written one.', { instance: name })}</EmptyState>)}
        </div>
      </article>
      <footer className="px-5 pb-6"><Attribution /></footer>
    </div>
  )
}
