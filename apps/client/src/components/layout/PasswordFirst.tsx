import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { rankName } from '../../lib/instanceAccess'
import { useTitle } from '../../lib/title'
import { primaryButton, secondaryButton } from '../ui/Modal'

/**
 * Instance admin for an account that runs the instance but has no password (0.9.13): one page that says why it is
 * closed and where to set one. Nothing else about the account changes.
 */
export function PasswordFirst() {
  const { t } = useTranslation()
  useTitle(t('Control panel'))
  const access = useAuthStore((s) => s.instance)
  const instance = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  // Who runs it, then why a password: one sentence each way (it was put together from its two halves)
  const why = access?.isCreator
    ? t('As the Creator you run {{instance}}, and an account that runs it needs a password: it is what Confirm it’s you asks for before the mail server or anything like it changes. Set one under Your account → Security. Until then everything else works as it did.', { instance })
    : t('Your role, {{rank}}, runs {{instance}}, and an account that runs it needs a password: it is what Confirm it’s you asks for before the mail server or anything like it changes. Set one under Your account → Security. Until then everything else works as it did.', { rank: rankName(access), instance })
  return (
    <main className="flex min-h-screen items-center justify-center bg-paper px-4 py-10">
      <section aria-labelledby="password-first" className="w-full max-w-[520px] rounded-14 border border-line bg-surface p-6">
        <h1 id="password-first" className="font-display text-[26px] font-semibold leading-tight">{t('Set a password to use the Control panel')}</h1>
        <p className="mt-3 text-[15px] leading-normal text-muted">{why}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link to="/settings/security" className={primaryButton}>{t('Go to Security')}</Link>
          <Link to="/" className={secondaryButton}>{t('Back to chat')}</Link>
        </div>
      </section>
    </main>
  )
}
