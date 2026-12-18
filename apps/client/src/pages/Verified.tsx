import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuthStore } from '../stores/authStore'
import { AuthCard } from '../components/ui/AuthCard'
import { primaryButton } from '../components/ui/Modal'

/** Where a confirmation link lands (6.4), after Better Auth has checked it. */
export default function Verified() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const error = params.get('error')
  const changed = params.has('changed')
  const initialize = useAuthStore((s) => s.initialize)
  const user = useAuthStore((s) => s.user)

  // Refresh your session with the confirmed email, if this browser is
  // signed in. (The link itself signs nobody in.)
  useEffect(() => { if (!error) void initialize() }, [error, initialize])

  if (error) {
    return (
      <AuthCard title={t("This link doesn't work")}>
        <p role="alert" className="mb-6 text-center text-sm text-muted">
          {error === 'TOKEN_EXPIRED' || error === 'token_expired'
            ? t('Confirmation links work for an hour, and this one has expired.')
            : error === 'LINK_USED'
              ? t('This confirmation link has been used already. Each works once.')
              : t("This confirmation link isn't valid.")}{' '}
          {t('Sign in and use "Send it again" where it asks you to confirm your email.')}
        </p>
        <Link to="/" className={`${primaryButton} flex w-full items-center justify-center rounded-10`}>{t('Go to Slandr')}</Link>
      </AuthCard>
    )
  }

  return (
    <AuthCard title={changed ? t('Email changed') : t('Email confirmed')}>
      <p role="status" className="mb-6 text-center text-sm text-muted">
        {changed
          ? user ? t('You now sign in with {{email}}.', { email: user.email }) : t('You now sign in with your new address.')
          : user ? t('Thanks, {{name}}. You can post now.', { name: user.name }) : t('Thanks. You can post now.')}
      </p>
      <Link to={user ? '/' : '/login'} className={`${primaryButton} flex w-full items-center justify-center rounded-10`}>{user ? t('Go to Slandr') : t('Sign in')}</Link>
    </AuthCard>
  )
}
