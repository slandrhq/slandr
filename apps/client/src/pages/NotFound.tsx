import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { JoinInviteDialog } from '../components/dialogs/JoinInviteDialog'
import { useAuthStore } from '../stores/authStore'
import { primaryButton, secondaryButton } from '../components/ui/Modal'
import { Attribution, InstanceLockup, Lockup } from '../components/brand/Logo'
import { useTitle } from '../lib/title'
import { FrontPageLink } from '../components/ui/FrontPageLink'
import { DASHBOARD } from '@slandr/shared'

/**
 * "Nothing here" (3.6): a server or channel that doesn't exist or that you
 * can't see (the API answers both the same, 404), or an address that isn't
 * a page. Your dashboard (the front page, signed out), or an invite you've been given.
 */
export function NothingHere() {
  const { t } = useTranslation()
  const signedIn = useAuthStore((s) => !!s.user)
  // Which way back waits until it's known whether you're signed in, rather than offering one and then the other
  const known = useAuthStore((s) => s.isInitialized)
  const [joining, setJoining] = useState(false)
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-[420px] text-center">
        <div className="mx-auto mb-6 flex h-[88px] w-[88px] items-center justify-center rounded-3xl bg-selected text-muted">
          <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /><path d="M8.5 11h5" /></svg>
        </div>
        <h1 className="mb-2.5 font-display text-[30px] font-semibold tracking-tight">{t('Nothing here')}</h1>
        <p className="mb-8 text-balance text-[15px] leading-relaxed text-muted">
          {t("This channel or server doesn't exist, or you don't have access to it. If you think that's wrong, ask whoever invited you for a fresh link.")}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          {known && (signedIn
            ? <Link to="/home" className={`${primaryButton} no-underline`}>{t('Go to {{page}}', { page: t(DASHBOARD) })}</Link>
            : <FrontPageLink className={`${primaryButton} no-underline`}>{t('Go to the front page')}</FrontPageLink>)}
          {signedIn && <button className={secondaryButton} onClick={() => setJoining(true)}>{t('I have an invite')}</button>}
        </div>
      </div>
      {joining && <JoinInviteDialog onClose={() => setJoining(false)} />}
    </main>
  )
}

/** The whole page, for addresses outside any server. */
export default function NotFoundPage() {
  const { t } = useTranslation()
  useTitle(t('Nothing here'))
  const signedOut = useAuthStore((s) => s.isInitialized && !s.user)
  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex h-16 shrink-0 items-center border-b border-line px-4 sm:px-6">
        {signedOut ? (
          <FrontPageLink label={t('The front page')} className="flex items-end gap-2.5 no-underline"><HeaderLockup /></FrontPageLink>
        ) : (
          <Link to="/home" aria-label={t(DASHBOARD)} className="flex items-end gap-2.5 no-underline"><HeaderLockup /></Link>
        )}
      </header>
      <NothingHere />
      {signedOut && <footer className="px-5 pb-6"><Attribution /></footer>}
    </div>
  )
}

function HeaderLockup() {
  return (
    <>
      <span className="hidden sm:block"><InstanceLockup /></span>
      <span className="sm:hidden"><Lockup height={34} /></span>
      <span className="mb-0.5 text-[13px] text-muted sm:hidden">{window.location.hostname}</span>
    </>
  )
}
