import { useCallback, useEffect, useState } from 'react'
import { BoneRows, Bones } from '../../components/ui/Bones'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { oidcProviderId, tk, type SignInProviderSettings } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { ProviderMark } from '../../components/ui/ProviderButtons'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { Switch } from '../../components/ui/Switch'
import { sectionHeading, sectionLead } from '../../components/layout/SettingsPage'

type Editing = { provider: SignInProviderSettings | null } // null: adding an OIDC provider

// Where each provider's settings are made, for the dialog's first line.
const SIGN_IN_HOW: Record<string, string> = {
  google: tk('In Google Cloud, go to APIs & Services → Credentials and make an OAuth client ID (a web application).'),
  discord: tk('In the Discord Developer Portal, make an application and open its OAuth2 page. The same application can carry the bot that imports a server from Discord (Create a server → Import from Discord): add a bot to it there.'),
  github: tk('At GitHub, go to Settings → Developer settings → OAuth Apps and make a new app.'),
}

// The example name on the button before one is typed
const EXAMPLE_PROVIDER = 'Authentik' // i18n-english: a product's name

/** Connections kept from a removed OpenID Connect provider (GET /api/instance/sign-in's `removed`) */
interface Removed { id: string; issuer: string | null; connected: number; onlyWay: number }

/**
 * /admin/sign-in (6.9): ways to sign in besides email and password.
 * Google, Discord and GitHub, and OpenID Connect providers. Saving one
 * restarts Slandr (6.10), since sign-in is set up when the server starts.
 */
export default function AdminSignIn() {
  const { t } = useTranslation('admin')
  const instance = useInstanceStore((s) => s.info)
  const [providers, setProviders] = useState<SignInProviderSettings[] | null>(null)
  // Connections kept from removed OpenID Connect providers (0.9.18): added again elsewhere under the same name, they go
  const [removed, setRemoved] = useState<Removed[]>([])
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null)
  // The email-wide count of wrong passwords (0.10.0): on unless an Admin turned it off
  const [perEmail, setPerEmail] = useState<boolean | null>(null)
  const [savingPerEmail, setSavingPerEmail] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ providers: SignInProviderSettings[]; removed?: Removed[]; passwordCountPerEmail?: boolean }>('/api/instance/sign-in')
      setProviders(res.providers)
      setRemoved(res.removed ?? [])
      setPerEmail(res.passwordCountPerEmail ?? true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Couldn’t load the sign-in settings.'))
    }
  }, [t])
  useEffect(() => { void load() }, [load])

  const savePerEmail = async (on: boolean) => {
    setSavingPerEmail(true)
    setError('')
    try {
      const res = await api.patch<{ passwordCountPerEmail: boolean }>('/api/instance/sign-in', { passwordCountPerEmail: on })
      setPerEmail(res.passwordCountPerEmail)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Couldn’t save.'))
    } finally {
      setSavingPerEmail(false)
    }
  }

  const name = instance?.name ?? t('this instance')
  const builtins = providers?.filter((p) => p.kind !== 'oidc') ?? []
  // The server's own address (it can differ from this page's in development).
  const apiBase = builtins[0]?.redirectUrl.replace(/\/api\/auth\/callback\/.*$/, '') ?? window.location.origin
  const oidc = providers?.filter((p) => p.kind === 'oidc') ?? []

  const row = (p: SignInProviderSettings) => {
    const setUp = !!p.clientId
    return (
      <li key={p.id} className="flex flex-wrap items-center gap-3.5 px-5 py-3.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-sidebar"><ProviderMark provider={p} size={20} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-semibold">{p.name}</span>
            <span className={`rounded-pill px-2 py-0.5 text-xs font-bold ${setUp && p.enabled ? 'bg-accent-soft text-accent-ink' : 'bg-track text-ink-soft'}`}>
              {!setUp ? t('Not set up') : p.enabled ? t('On') : t('Off')}
            </span>
          </div>
          <div className="mt-0.5 text-[13px] text-muted">
            {!setUp
              ? (p.name === 'Google' ? t('Needs a client ID and secret from Google Cloud') : p.name === 'Discord' ? t('Needs a client ID and secret from the Discord Developer Portal') : t('Needs a client ID and secret from GitHub'))
              : [
                  p.issuer && new URL(p.issuer).host,
                  t('{{count}} people connected', { count: p.connected, defaultValue_one: '{{count}} person connected' }),
                  p.onlyWay > 0 && t('{{count}} sign in only this way', { count: p.onlyWay, defaultValue_one: '{{count}} signs in only this way' }),
                ].filter(Boolean).join(' · ')}
          </div>
        </div>
        <button type="button" onClick={() => setEditing({ provider: p })}
          className="inline-flex h-11 items-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">
          {setUp ? t('Edit') : t('Set up')}
        </button>
      </li>
    )
  }

  return (
    <AdminLayout flow title={t('Sign-in')} subtitle={t('How people sign in to {{instance}}.', { instance: name })}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}

      <h2 className={`mb-2.5 ${sectionHeading}`}>{t('Always on')}</h2>
      <div className="mb-8 flex items-center gap-3.5 rounded-14 border border-line bg-surface px-5 py-3.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-sidebar text-ink-soft">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3.5 7l8.5 6 8.5-6" /></svg>
        </span>
        <div>
          <div className="text-[15px] font-semibold">{t('Email and password')}</div>
          <div className="text-[13px] text-muted">{t('With two-factor authentication for anyone who turns it on in Security.')}</div>
        </div>
      </div>

      <div className="-mt-5 mb-8 flex items-start justify-between gap-4 rounded-14 border border-line bg-surface px-5 py-3.5">
        <div>
          <div className="text-[15px] font-semibold">{t('Limit wrong passwords for each account from all addresses')}</div>
          <p className="mt-0.5 max-w-[520px] text-[13px] text-muted">
            {t('On: after 50 wrong passwords for one account from anywhere in 15 minutes, the next are refused for a while, and a browser where its owner has used their password still gets in. Off: guesses from many addresses can’t lock an account’s sign-in, but they aren’t capped for each account. Each address still stops after 10 for one account either way, so someone sharing the owner’s address can still hold it for 15 minutes.')}
          </p>
        </div>
        <Switch label={t('Limit wrong passwords for each account from all addresses')} on={perEmail ?? true} disabled={savingPerEmail || perEmail === null}
          onChange={(on) => void savePerEmail(on)} />
      </div>

      <h2 className={`mb-1 ${sectionHeading}`}>{t('Other accounts')}</h2>
      <p className={`mb-3.5 ${sectionLead}`}>
        <Trans t={t}>People can sign up and sign in with these, and connect them from Security. Sign-up still follows <Link to="/admin/access" className="font-semibold text-accent">Access</Link>: while it’s invite-only, a new account needs an invite whichever way it signs in.</Trans>
      </p>
      {providers ? (
        <ul className="divide-y divide-line overflow-hidden rounded-14 border border-line bg-surface">{builtins.map(row)}</ul>
      ) : (
        <Bones label={t('Loading sign-in services')}><div className="divide-y divide-line overflow-hidden rounded-14 border border-line bg-surface"><BoneRows picture={36} row="min-h-[72px] items-center gap-3.5 px-5 py-3.5" /></div></Bones>
      )}

      <h2 className={`mb-1 mt-9 ${sectionHeading}`}>{t('Your own sign-in service (OpenID Connect)')}</h2>
      <p className={`mb-3.5 ${sectionLead}`}>{t('Such as Authentik, Keycloak, Authelia or Zitadel.')}</p>
      <ul className="divide-y divide-line overflow-hidden rounded-14 border border-line bg-surface">
        {oidc.map(row)}
        <li>
          <button type="button" onClick={() => setEditing({ provider: null })}
            className="flex h-14 w-full items-center gap-2.5 px-5 text-sm font-semibold text-accent row-bar hover:bg-hover">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {t('Add a provider')}
          </button>
        </li>
      </ul>

      <p className="mt-5 text-[13px] leading-normal text-muted">
        {t('A provider’s email counts as confirmed only when the provider says it has checked it. Accounts never join up on their own: someone whose email is already here is asked to sign in with their password and connect.')}
      </p>

      {editing && <ProviderDialog provider={editing.provider} removed={removed} apiBase={apiBase} onClose={() => setEditing(null)} onBack={() => { setEditing(null); void load() }} />}
    </AdminLayout>
  )
}

/** Waits for the server to come back after a restart (it answers again). */
async function backAfterRestart() {
  const until = Date.now() + 60_000
  await new Promise((r) => setTimeout(r, 2000))
  while (Date.now() < until) {
    try {
      await api.get('/api/instance')
      return true
    } catch {
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  return false
}

/**
 * Setting up or changing a provider (6.10). The redirect address to paste
 * at the provider, the client ID and secret (never shown again), and for
 * OIDC a name and the issuer's address. Saving restarts Slandr.
 */
function ProviderDialog({ provider, removed, apiBase, onClose, onBack }: { provider: SignInProviderSettings | null; removed: Removed[]; apiBase: string; onClose: () => void; onBack: () => void }) {
  const { t } = useTranslation('admin')
  const refreshInstance = useInstanceStore((s) => s.refresh)
  const isOidc = !provider || provider.kind === 'oidc'
  const setUp = !!provider?.clientId
  const [name, setName] = useState(provider?.kind === 'oidc' ? provider.name : '')
  const [issuer, setIssuer] = useState(provider?.issuer ?? '')
  const [clientId, setClientId] = useState(provider?.clientId ?? '')
  const [secret, setSecret] = useState('')
  const [enabled, setEnabled] = useState(provider ? provider.enabled || !setUp : true)
  const [phase, setPhase] = useState<'form' | 'saving' | 'restarting' | 'back' | 'slow'>('form')
  const [error, setError] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [copied, setCopied] = useState(false)
  // How many people a save disconnected (0.9.18): a provider pointed at another issuer drops the connections made with the old one
  const [disconnected, setDisconnected] = useState(0)
  // A kept secret stays with the issuer it was saved for (0.9.13): another address needs it entered again
  const sameAddress = (a: string, b: string) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '')
  const secretAgain = setUp && provider?.kind === 'oidc' && !sameAddress(issuer, provider.issuer ?? '')
  // Who is disconnected by saving (0.9.18): another issuer for a provider people connected, or a new one under a removed
  // provider's name somewhere other than where its kept connections were made
  const kept = !provider && name.trim() ? removed.find((r) => r.id === oidcProviderId(name)) : undefined
  const dropping = provider && secretAgain && provider.connected > 0 ? { connected: provider.connected, onlyWay: provider.onlyWay, name: provider.name }
    : kept && issuer.trim() && !(kept.issuer && sameAddress(issuer, kept.issuer)) ? { connected: kept.connected, onlyWay: kept.onlyWay, name: name.trim() } : null

  // A new OIDC provider's address follows its name (its id is made from it).
  const redirect = provider?.redirectUrl ?? `${apiBase}/api/auth/callback/${name.trim() ? oidcProviderId(name) : 'your-provider'}`
  const title = !provider ? t('Add a provider') : setUp ? provider.name : t('Set up {{provider}}', { provider: provider.name })

  const restart = async (request: Promise<unknown>) => {
    setPhase('saving')
    setError('')
    try {
      const answer = await request as { disconnected?: number } | undefined
      setDisconnected(answer?.disconnected ?? 0)
    } catch (err) {
      setPhase('form')
      setError(err instanceof ApiError ? (err.body.issues ? t('Check the fields: {{problems}}', { problems: Object.values((err.body.issues as { fieldErrors: Record<string, string[]> }).fieldErrors).flat().join(' ') }) : err.message) : t('Couldn’t save.'))
      return
    }
    setPhase('restarting')
    const back = await backAfterRestart()
    setPhase(back ? 'back' : 'slow')
    if (back) await refreshInstance().catch(() => undefined)
  }

  const save = (e: React.FormEvent) => {
    e.preventDefault()
    const body = isOidc
      ? { kind: 'oidc', name: name.trim(), issuer: issuer.trim(), clientId: clientId.trim(), clientSecret: secret, enabled }
      : { kind: provider!.kind, clientId: clientId.trim(), clientSecret: secret, enabled }
    void restart(provider ? api.put(`/api/instance/sign-in/${provider.id}`, body) : api.post('/api/instance/sign-in', body))
  }

  const people = provider?.onlyWay ?? 0
  const offNote = enabled
    ? people > 0
      ? t('Off hides the button. {{count}} people sign in only with {{provider}} and couldn’t sign in until it’s back or they reset their password.', { count: people, provider: provider!.name, defaultValue_one: 'Off hides the button. {{count}} person signs in only with {{provider}} and couldn’t sign in until it’s back or they reset their password.' })
      : t('Off hides the button. Connected accounts are kept for when it’s back.')
    : t('Off: the button is hidden. Connected accounts are kept for when it’s back.')

  if (phase === 'restarting' || phase === 'back' || phase === 'slow') {
    return (
      <Modal title={phase === 'back' ? t('Saved and restarted') : t('Saved')} onClose={phase === 'restarting' ? () => undefined : onBack}>
        <p role="status" className="flex items-start gap-3 rounded-12 bg-accent-soft px-4 py-3.5 text-sm leading-normal text-accent-ink">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className={`mt-px shrink-0 ${phase === 'restarting' ? 'animate-spin' : ''}`} aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 4v5h-5" /></svg>
          <span>
            {phase === 'restarting' && <Trans t={t}><strong>Slandr is restarting.</strong> This page reconnects by itself in a few seconds.</Trans>}
            {phase === 'back' && <Trans t={t}><strong>Slandr is back</strong> with the new sign-in settings.</Trans>}
            {phase === 'slow' && <Trans t={t}><strong>Slandr hasn’t come back yet.</strong> If it doesn’t, start it again from the console.</Trans>}
          </span>
        </p>
        {disconnected > 0 && (
          <p className="mt-3 text-sm leading-normal text-muted">
            {t('{{count}} people were disconnected from {{provider}}: they connected it at another issuer address. Each was told, and can connect it again from Security.', { count: disconnected, provider: provider?.name ?? name.trim(), defaultValue_one: '{{count}} person was disconnected from {{provider}}: they connected it at another issuer address. Each was told, and can connect it again from Security.' })}
          </p>
        )}
        {phase !== 'restarting' && <div className="mt-5 flex justify-end"><button type="button" onClick={onBack} className={primaryButton}>{t('Done')}</button></div>}
      </Modal>
    )
  }

  if (confirmRemove && provider) {
    return (
      <Modal title={t('Remove {{provider}}?', { provider: provider.name })} onClose={() => setConfirmRemove(false)}>
        <p className="mb-3 text-sm leading-normal text-muted">
          {/* Whole sentences side by side, joined with a space */}
          {[
            t('Its button goes away. The {{count}} people who connected it keep the connection, for if you add it back with the same name and issuer address.', { count: provider.connected, defaultValue_one: 'Its button goes away. The {{count}} person who connected it keeps the connection, for if you add it back with the same name and issuer address.' }),
            provider.kind === 'oidc' && provider.connected > 0 && t('Added back at another address, they are disconnected.'),
            people > 0 && t('{{count}} people sign in only this way and will need a password reset.', { count: people, defaultValue_one: '{{count}} person signs in only this way and will need a password reset.' }),
          ].filter(Boolean).join(' ')}
        </p>
        <p className="mb-5 text-[13px] text-muted">{t('Slandr restarts to apply this. Everyone reconnects within a few seconds.')}</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setConfirmRemove(false)} className={secondaryButton}>{t('Cancel')}</button>
          <button type="button" onClick={() => void restart(api.delete(`/api/instance/sign-in/${provider.id}`))}
            className={dangerButton}>{t('Remove and restart')}</button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={title} onClose={onClose} width={560}>
      <form onSubmit={save} className="space-y-3.5">
        <div className="-mt-1 flex items-start gap-3">
          {provider && <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sidebar"><ProviderMark provider={provider} size={22} /></span>}
          <p className="text-sm leading-normal text-muted">
            {isOidc
              ? t('An OpenID Connect provider. Make an application (a confidential client) for this instance there, paste this redirect address into it, then copy its client ID and secret here.')
              : t('{{how}} Paste this redirect address there, then copy its client ID and secret here.', { how: t(SIGN_IN_HOW[provider!.kind]) })}
          </p>
        </div>
        <div>
          <div className={labelClass}>{t('Redirect address, to paste there')}</div>
          <div className="flex gap-2">
            <input readOnly aria-label={t('Redirect address')} value={redirect} className={`${inputClass} h-[42px] flex-1 !bg-sidebar font-mono text-xs`} onFocus={(e) => e.target.select()} />
            <button type="button" onClick={() => void navigator.clipboard.writeText(redirect).then(() => setCopied(true))}
              className="inline-flex h-[42px] items-center rounded-10 border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover">{copied ? t('Copied') : t('Copy')}</button>
          </div>
        </div>
        {isOidc && (
          <>
            <div>
              <label htmlFor="pv-name" className={labelClass}>{t('Name on the button')}</label>
              <input id="pv-name" className={`${inputClass} h-[42px]`} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} required disabled={!!provider} />
              <p className="mt-1 text-xs text-muted">{provider ? t('People see “Continue with {{name}}”. It can’t change once added.', { name: name.trim() || EXAMPLE_PROVIDER }) : t('People see “Continue with {{name}}”.', { name: name.trim() || EXAMPLE_PROVIDER })}</p>
            </div>
            <div>
              <label htmlFor="pv-issuer" className={labelClass}>{t('Issuer address')}</label>
              <input id="pv-issuer" type="url" className={`${inputClass} h-[42px]`} placeholder="https://auth.example.com/application/o/slandr/" value={issuer} onChange={(e) => setIssuer(e.target.value)} required
                aria-describedby={dropping ? 'pv-issuer-warning' : undefined} />
              <p className="mt-1 text-xs text-muted">{t('Slandr reads the rest from its /.well-known/openid-configuration, and checks it answers before saving.')}</p>
              {/* Another issuer drops the connections made with this one (0.9.18): a new address could otherwise sign in as any of them */}
              {dropping && (
                <p id="pv-issuer-warning" className="mt-2 rounded-10 bg-warn/15 px-3 py-2.5 text-[13px] leading-normal text-ink">
                  <strong>{provider
                    ? t('Saving disconnects the {{count}} people who connected {{provider}}.', { count: dropping.connected, provider: dropping.name, defaultValue_one: 'Saving disconnects the person who connected {{provider}}.' })
                    : t('Saving disconnects the {{count}} people who connected {{provider}} before it was removed.', { count: dropping.connected, provider: dropping.name, defaultValue_one: 'Saving disconnects the person who connected {{provider}} before it was removed.' })}</strong>{' '}
                  {dropping.onlyWay > 0
                    ? t('Another issuer could sign in as any of them, so their connections go, and {{count}} of them sign in only this way and will need a password reset. Each is told, and can connect it again from Security.', { count: dropping.onlyWay, defaultValue_one: 'Another issuer could sign in as any of them, so their connections go, and one of them signs in only this way and will need a password reset. Each is told, and can connect it again from Security.' })
                    : t('Another issuer could sign in as any of them, so their connections go. Each is told, and can connect it again from Security.')}
                </p>
              )}
            </div>
          </>
        )}
        <div>
          <label htmlFor="pv-id" className={labelClass}>{t('Client ID')}</label>
          <input id="pv-id" className={`${inputClass} h-[42px]`} autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} required />
        </div>
        <div>
          <label htmlFor="pv-secret" className={labelClass}>{t('Client secret')}</label>
          <input id="pv-secret" type="password" className={`${inputClass} h-[42px]`} autoComplete="off" placeholder={setUp && !secretAgain ? '••••••••••••' : ''}
            value={secret} onChange={(e) => setSecret(e.target.value)} required={!setUp || secretAgain} />
          <p className="mt-1 text-xs text-muted">{secretAgain ? t('Enter it again: the issuer’s address changed.') : setUp ? t('Saved. It’s never shown again; type a new one to replace it.') : t('Kept on the server, encrypted, and never shown again after you save.')}</p>
        </div>
        {setUp && (
          <div className="flex items-center justify-between gap-4 border-t border-line pt-3">
            <div>
              <div className="text-sm font-semibold">{t('Turned on')}</div>
              <div className="text-xs leading-normal text-muted">{offNote}</div>
            </div>
            <Switch on={enabled} onChange={setEnabled} label={t('Turned on')} />
          </div>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <p className="text-xs leading-normal text-muted">{t('Slandr restarts to apply this. Everyone reconnects within a few seconds, and calls keep going. If it doesn’t come back, start it again from the console.')}</p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {provider && setUp && (
            <button type="button" onClick={() => setConfirmRemove(true)} className="inline-flex h-11 items-center rounded-pill border border-danger-line px-4 text-sm font-semibold text-danger-ink hover:bg-danger-soft">{t('Remove…')}</button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={phase === 'saving'} className={primaryButton}>
            {phase === 'saving' ? (isOidc ? t('Checking…') : t('Saving…')) : setUp ? t('Save and restart') : t('Turn on and restart')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
