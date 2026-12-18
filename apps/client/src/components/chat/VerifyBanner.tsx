import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { authClient } from '../../lib/auth-client'
import { useAuthStore } from '../../stores/authStore'

/**
 * Where posting needs a confirmed email (6.4): says so, and sends the link
 * (again) on request.
 */
// `where`: posting anywhere on the instance, posting in this server, or making a server (each its own sentence)
export function VerifyBanner({ where }: { where: 'everywhere' | 'server' | 'create-server' }) {
  const { t } = useTranslation()
  const email = useAuthStore((s) => s.user?.email ?? '')
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [error, setError] = useState('')

  const send = async () => {
    setState('sending')
    setError('')
    const res = await authClient.sendVerificationEmail({ email, callbackURL: `${window.location.origin}/verified` })
    if (res.error) {
      setState('idle')
      setError(res.error.status === 429 ? res.error.message ?? '' : t('Could not send the link. Try again.'))
      return
    }
    setState('sent')
  }

  return (
    <div role="status" className="mx-4 mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-14 border border-edge bg-surface px-4 py-3 md:mx-12">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3.5 7l8.5 6 8.5-6" /></svg>
      <div className="min-w-0 flex-1 text-sm">
        <span className="font-semibold">
          {where === 'everywhere' ? t('Confirm your email to post.')
            : where === 'server' ? t('Confirm your email to post in this server.')
            : t('Confirm your email to create a server.')}
        </span>{' '}
        <span className="text-muted">
          {state === 'sent'
            ? t('We sent a link to {{email}}. Open it, then come back here.', { email })
            : t("We'll send a link to {{email}}.", { email })}
        </span>
        {error && <span className="block text-danger">{error}</span>}
      </div>
      <button onClick={() => void send()} disabled={state === 'sending'}
        className="h-9 shrink-0 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover disabled:opacity-50">
        {state === 'sending' ? t('Sending…') : state === 'sent' ? t('Send it again') : t('Send link')}
      </button>
    </div>
  )
}
