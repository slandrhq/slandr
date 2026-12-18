import { useCallback, useEffect, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { BoneForm, Bones } from '../../components/ui/Bones'
import { Link, useSearchParams } from 'react-router-dom'
import type { ConnectedAccounts, DiscordRolesView, SessionInfo, SignInProvider } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { authClient } from '../../lib/auth-client'
import { getSocket } from '../../lib/socket'
import { timeAgo } from '../../lib/time'
import { andList, orList } from '../../lib/clock'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { CheckboxInput } from '../../components/ui/Checkbox'
import { dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { ProviderMark } from '../../components/ui/ProviderButtons'
import { ConnectDialog, NewBackupCodesDialog, TwoFactorSetupDialog } from '../../components/account/TwoFactorDialogs'
import { CommunitiesDialog } from '../../components/dialogs/CommunitiesDialog'
import { PasskeysSection } from '../../components/account/Passkeys'
import { EncryptionSection } from '../../components/e2ee/EncryptionSection'
import { PageHeader } from '../../components/layout/SettingsPage'
import { resetLinkCommand } from '../../lib/resetLinkCommand'

export function Rule({ ok, children }: { ok: boolean; children: string }) {
  const { t } = useTranslation()
  return (
    <li className={`flex items-center gap-2 text-[13px] ${ok ? 'text-accent' : 'text-muted'}`}>
      <span aria-hidden="true" className="w-4 text-center">{ok ? '✓' : '·'}</span>
      <span>{ok ? children : t('{{rule}} (not yet)', { rule: children })}</span>
    </li>
  )
}

// Turning 2FA on or off gives this browser a new session: reconnect the
// live connection with it (the old one is dropped by the server).
const reconnect = () => {
  const socket = getSocket()
  socket.disconnect()
  socket.connect()
}

const cardClass = 'rounded-14 border border-line bg-surface'
const smallButton = 'inline-flex h-11 shrink-0 items-center justify-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:h-10'

function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mb-9">
      <h2 id={id} className="mb-1 font-display text-[22px] font-semibold">{title}</h2>
      {lead && <p className="mb-3.5 text-sm leading-normal text-muted">{lead}</p>}
      {children}
    </section>
  )
}

function Notice({ kind, children }: { kind: 'ok' | 'error' | 'note'; children: ReactNode }) {
  const style = kind === 'ok' ? 'bg-accent-soft text-accent-ink' : kind === 'error' ? 'border border-danger-line bg-danger-soft text-danger-ink' : 'bg-sidebar text-ink-soft'
  return <p role={kind === 'error' ? 'alert' : 'status'} className={`mb-3 rounded-12 px-4 py-3 text-[13px] leading-normal ${style}`}>{children}</p>
}

/**
 * Security (5.13): your password, two-factor authentication, and the other
 * accounts you sign in with.
 */
export function SecuritySettings() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)
  const instance = useInstanceStore((s) => s.info)
  // (0103-first-hour-2 S3) The Creator's way back includes the command (no Admin can give them a link; without email no request is kept)
  const access = useAuthStore((s) => s.instance)
  const [info, setInfo] = useState<ConnectedAccounts | null>(null)
  // Roles that follow you from Discord (0.9.10), where this instance has a server that moved from there
  const [droles, setDroles] = useState<DiscordRolesView | null>(null)
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState<{ text: string; kind: 'ok' | 'muted' | 'danger' } | null>(null)
  useEffect(() => { api.get<DiscordRolesView>('/api/users/me/discord-roles').then(setDroles).catch(() => setDroles(null)) }, [info])
  const checkDiscordRoles = async () => {
    setChecking(true)
    setChecked(null)
    try {
      const res = await api.post<DiscordRolesView & { granted: { serverId: string; name: string; roles: string[] }[] }>('/api/users/me/discord-roles')
      setDroles(res)
      // Each server's roles ("Artist and Mod in Workshop"), the servers apart with a semicolon
      if (res.granted.length) setChecked({ kind: 'ok', text: t('Checked just now: {{roles}} came over.', { roles: res.granted.map((g) => t('{{roles}} in {{server}}', { roles: andList(g.roles), server: g.name })).join('; ') }) })
      // (not in any of them: "or", as a sentence says it)
      else if (res.servers.some((s) => s.look?.state === 'not-member')) setChecked({ kind: 'danger', text: t('Checked just now: you’re not in {{servers}} on Discord any more, so nothing changed.', { servers: orList(res.servers.filter((s) => s.look?.state === 'not-member').map((s) => s.name)) }) })
      else setChecked({ kind: 'muted', text: t('Checked just now: nothing new.') })
    } catch (err) {
      setChecked({ kind: 'danger', text: err instanceof ApiError ? err.message : t('Discord couldn’t be asked just now. Try again in a moment.') })
    } finally {
      setChecking(false)
    }
  }
  const [passwordChangedAt, setPasswordChangedAt] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  const [editingPassword, setEditingPassword] = useState(false)
  const [dialog, setDialog] = useState<'setup' | 'codes' | 'communities' | { connect: SignInProvider } | null>(params.get('communities') ? 'communities' : null)
  const [turningOff, setTurningOff] = useState(false)
  const [offPassword, setOffPassword] = useState('')
  const [offError, setOffError] = useState('')
  // A code as well (0.10.0): asked for when the server says so (CODE_NEEDED), not of a session that just signed in with one
  const [offCode, setOffCode] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(async () => {
    const [accounts, account] = await Promise.all([
      api.get<ConnectedAccounts>('/api/users/me/sign-in'),
      api.get<{ passwordChangedAt: string | null }>('/api/users/me/account').catch(() => ({ passwordChangedAt: null })),
    ])
    setInfo(accounts)
    setPasswordChangedAt(account.passwordChangedAt)
  }, [])
  useEffect(() => { void load().catch(() => undefined) }, [load])

  // Back from a provider after connecting it (or not).
  useEffect(() => {
    const connected = params.get('connected')
    const failed = params.get('connectFailed')
    if (params.get('communities')) { setParams({}, { replace: true }); return }
    if (!connected && !failed) return
    // (an effect: i18n.t, so a language change doesn't run it again)
    // (a provider no longer among the instance's: no name, so its own whole messages)
    const provider = instance?.signInProviders.find((p) => p.id === (connected ?? failed))?.name
    const error = params.get('error')
    const here = instance?.name ?? 'Slandr'
    const code = error ? error.replace(/_/g, ' ') : i18n.t('unknown')
    setNotice(connected
      ? { kind: 'ok', text: provider ? i18n.t('{{provider}} connected. It signs you in here from now on.', { provider }) : i18n.t('That account connected. It signs you in here from now on.') }
      : {
          kind: 'error',
          text: error === 'account_already_linked_to_different_user'
            ? (provider
              ? i18n.t('That {{provider}} account already signs in to another {{instance}} account, so it wasn’t connected. Accounts are never merged: to move it here, disconnect it there first (or delete that account).', { provider, instance: here })
              : i18n.t('That account already signs in to another {{instance}} account, so it wasn’t connected. Accounts are never merged: to move it here, disconnect it there first (or delete the other account).', { instance: here }))
            : error === 'access_denied'
              ? (provider
                ? i18n.t('You didn’t allow {{instance}} at {{provider}}. Nothing changed.', { instance: here, provider })
                : i18n.t('You didn’t allow {{instance}} to use that account. Nothing changed.', { instance: here }))
              : provider
                ? i18n.t('{{provider}} couldn’t be connected ({{error}}). Try again.', { provider, error: code })
                : i18n.t('That account couldn’t be connected ({{error}}). Try again.', { error: code }),
        })
    setParams({}, { replace: true })
  }, [params, setParams, instance])

  const turnOff = async (e: React.FormEvent) => {
    e.preventDefault()
    const res = await authClient.twoFactor.disable({ password: offPassword, ...(offCode && { code: offCode.replace(/\s+/g, '') }) })
    if (res.error) {
      const code = (res.error as { code?: string }).code
      if (code === 'CODE_NEEDED') setOffCode((c) => c ?? '')
      setOffError(code === 'CODE_NEEDED' || code === 'INVALID_CODE' || code === 'TOO_MANY_CODES' || code === 'TOO_MANY_PASSWORDS' ? res.error.message ?? t('That didn’t work.')
        : res.error.status === 400 ? t('That isn’t your password.') : res.error.message ?? t('That didn’t work.'))
      return
    }
    reconnect()
    setTurningOff(false)
    setOffPassword('')
    setOffCode(null)
    setNotice({ kind: 'ok', text: t('Two-factor authentication is off. Your backup codes no longer work.') })
    // Instance admin asks again, for whoever runs the instance (E5, 0.9.18)
    void useAuthStore.getState().loadInstanceAccess()
    await load()
  }

  // Turn off's two buttons: beside the password, or beside the code once one is asked for
  const offButtons = (
    <>
      <button type="button" onClick={() => setTurningOff(false)} className={secondaryButton}>{t('Cancel')}</button>
      <button type="submit" disabled={!offPassword || offCode === ''} className={dangerButton}>{t('Turn off 2FA')}</button>
    </>
  )

  const disconnect = async (p: SignInProvider & { connected: { id: string } | null }) => {
    if (!p.connected) return
    const res = await authClient.unlinkAccount({ accountId: p.connected.id })
    setDisconnecting(null)
    if (res.error) {
      setNotice({ kind: 'error', text: res.error.message ?? t('{{provider}} couldn’t be disconnected.', { provider: p.name }) })
      return
    }
    setNotice({ kind: 'ok', text: t('{{provider}} disconnected. It no longer signs you in here.', { provider: p.name }) })
    await load()
  }

  // The header is known before the answer is: it is drawn at once, so it does not move when the form comes (0.9.13)
  if (!info || !user) return (
    <>
      <PageHeader title={t('Security')} sub={t('How you sign in to {{instance}}.', { instance: instance?.name ?? 'Slandr' })} />
      <Bones label={t('Loading security')}><BoneForm fields={4} /></Bones>
    </>
  )

  const connectedCount = info.providers.filter((p) => p.connected).length
  // Your only way in: nothing else to sign in with if it went.
  const lastWay = !info.hasPassword && connectedCount === 1
  const skipsCode = info.twoFactorEnabled && connectedCount > 0
  // The account you sign in with, when there's no password
  const connectedName = info.providers.find((p) => p.connected)?.name
  // "Signing in with Discord or Google skips…"
  const skipNote = t('Signing in with {{providers}} skips your 2FA code here. Turn on 2FA there too.', { providers: orList(info.providers.filter((p) => p.connected).map((p) => p.name)) })

  return (
    <div className="flow-2">
      <PageHeader title={t('Security')} sub={t('How you sign in to {{instance}}.', { instance: instance?.name ?? 'Slandr' })} />
      {notice && <Notice kind={notice.kind}>{notice.text}</Notice>}

      <PasskeysSection hasPassword={info.hasPassword} twoFactor={info.twoFactorEnabled} />

      <Section id="sec-password" title={t('Password')}>
        {info.hasPassword ? (
          editingPassword ? (
            <div className={`${cardClass} p-5`}>
              <ChangePasswordForm onDone={() => { setEditingPassword(false); void load() }} />
            </div>
          ) : (
            <div className={`${cardClass} flex flex-wrap items-center gap-4 px-5 py-4`}>
              <div className="min-w-0 flex-1 basis-[220px]">
                <div className="text-[15px] font-semibold"><Trans t={t}>Signs in with <span className="inline-block max-w-full break-words">{{ email: user.email }}</span></Trans></div>
                <div className="text-[13px] text-muted">{passwordChangedAt ? t('Last changed {{when}}', { when: timeAgo(passwordChangedAt) }) : t('Set when you joined')}</div>
              </div>
              <button type="button" onClick={() => setEditingPassword(true)} className={smallButton}>{t('Change password')}</button>
            </div>
          )
        ) : editingPassword ? (
          <div className={`${cardClass} p-5`}>
            <SetPasswordForm onDone={() => { setEditingPassword(false); void load() }} />
          </div>
        ) : (
          <div className={`${cardClass} flex flex-wrap items-center gap-4 px-5 py-4`}>
            <div className="min-w-0 flex-1 basis-[220px]">
              <div className="text-[15px] font-semibold">{t('No password yet')}</div>
              <div className="text-[13px] leading-normal text-muted">{connectedName
                ? t('You sign in with {{provider}}. Set a password to sign in with {{email}} too.', { provider: connectedName, email: user.email })
                : t('You sign in with another account. Set a password to sign in with {{email}} too.', { email: user.email })}</div>
            </div>
            <button type="button" onClick={() => setEditingPassword(true)} className={smallButton}>{t('Set a password')}</button>
          </div>
        )}
      </Section>

      <Section id="sec-2fa" title={t('Two-factor authentication')} lead={t('A code from an authenticator app on your phone, asked for after your password.')}>
        <div className={`${cardClass} px-5 py-4`}>
          {!info.hasPassword ? (
            <p className="text-sm leading-normal text-ink-soft">
              {connectedName
                ? t('2FA guards signing in with a password, and you don’t have one. {{provider}} does its own checks when you sign in with it.', { provider: connectedName })
                : t('2FA guards signing in with a password, and you don’t have one. Your other account does its own checks when you sign in with it.')}
            </p>
          ) : !info.twoFactorEnabled ? (
            <div className="flex flex-wrap items-center gap-4">
              <div className="min-w-0 flex-1 basis-[220px]">
                <div className="text-[15px] font-semibold">{t('Off')}</div>
                <div className="text-[13px] text-muted">{t('Anyone with your password can sign in.')}</div>
              </div>
              <button type="button" onClick={() => setDialog('setup')} className={primaryButton}>{t('Turn on 2FA')}</button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1 basis-[220px]">
                  <div className="flex items-center gap-2">
                    <span className="rounded-pill bg-accent-soft px-2 py-0.5 text-xs font-bold text-accent-ink">{t('On')}</span>
                    <span className="text-[15px] font-semibold">{t('Authenticator app')}</span>
                  </div>
                  <div className="mt-1 text-[13px] text-muted">
                    {info.backupCodesLeft === null ? t('Backup codes saved')
                      : info.backupCodesLeft <= 3 ? t('{{count}} of 10 backup codes left: make new ones soon', { count: info.backupCodesLeft })
                      : t('{{count}} of 10 backup codes left', { count: info.backupCodesLeft })}
                  </div>
                </div>
                <button type="button" onClick={() => setDialog('codes')} className={smallButton}>{t('New backup codes')}</button>
                {/* Its edge the red at 60 % (0.9.18, 5d): Dark's danger line was fainter against the panel (1.61 to 1) than the gray edge it replaced (1.84) */}
                <button type="button" onClick={() => { setTurningOff(true); setOffError(''); setOffCode(null) }} className={`${smallButton} !border-danger/60 text-danger-ink`}>{t('Turn off')}</button>
              </div>
              {turningOff && (
                <form onSubmit={turnOff} className="mt-4 border-t border-line pt-4">
                  <label htmlFor="off-password" className={labelClass}>{t('Your password, to turn off 2FA')}</label>
                  <div className="flex flex-wrap gap-2">
                    <input id="off-password" type="password" autoComplete="current-password" autoFocus className={`${inputClass} h-11 min-w-[200px] flex-1`}
                      value={offPassword} onChange={(e) => { setOffPassword(e.target.value); setOffError('') }} required />
                    {offCode === null && offButtons}
                  </div>
                  {/* A code as well when the server asks for one (0.10.0), its own labelled field, the buttons beside it */}
                  {offCode !== null && (
                    <>
                      <label htmlFor="off-code" className={`${labelClass} mt-3`}>{t('Code from your authenticator app')}</label>
                      <div className="flex flex-wrap gap-2">
                        <input id="off-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" autoFocus
                          className={`${inputClass} h-11 min-w-[200px] flex-1 text-center font-mono tracking-[.2em]`}
                          value={offCode} onChange={(e) => { setOffCode(e.target.value); setOffError('') }} required />
                        {offButtons}
                      </div>
                    </>
                  )}
                  {offError ? <p role="alert" className="mt-2 text-sm text-danger">{offError}</p> : <p className="mt-2 text-[13px] text-muted">{t('Your backup codes stop working too.')}</p>}
                </form>
              )}
              <p className="mt-3 text-[13px] leading-normal text-muted">
                <Trans t={t}>Devices where you ticked “Don’t ask again” skip the code for 30 days. <Link to="/settings/sessions" className="font-semibold text-accent">Signing any device out</Link>, or a new password that signs out your other sessions, makes them all ask again.</Trans>
              </p>
            </>
          )}
        </div>
      </Section>

      <EncryptionSection />

      {info.providers.length > 0 && (
        <Section id="sec-connected" title={t('Connected accounts')} lead={instance?.name
          ? t('Sign in with these as well. The ones {{instance}}’s Admins have set up are listed.', { instance: instance.name })
          : t('Sign in with these as well. The ones this instance’s Admins have set up are listed.')}>
          {skipsCode && <Notice kind="note">{skipNote}</Notice>}
          <ul className={`${cardClass} divide-y divide-line overflow-hidden`}>
            {info.providers.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3.5 px-5 py-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-sidebar"><ProviderMark provider={p} size={20} /></span>
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-semibold">{p.name}</div>
                  <div className="text-[13px] text-muted">{p.connected ? t('Connected {{when}}', { when: timeAgo(p.connected.since) }) : t('Not connected')}</div>
                </div>
                {p.connected ? (
                  disconnecting === p.id ? (
                    <span className="flex items-center gap-2">
                      <span className="text-[13px] text-muted">{t('Disconnect {{provider}}?', { provider: p.name })}</span>
                      <button type="button" onClick={() => setDisconnecting(null)} className={smallButton}>{t('Cancel')}</button>
                      <button type="button" onClick={() => void disconnect(p)} className={`${smallButton} !border-danger-line text-danger-ink`}>{t('Disconnect')}</button>
                    </span>
                  ) : (
                    <button type="button" disabled={lastWay} aria-describedby={lastWay ? 'last-way' : undefined} onClick={() => setDisconnecting(p.id)} className={smallButton}>{t('Disconnect')}</button>
                  )
                ) : (
                  <button type="button" onClick={() => setDialog({ connect: p })} className={smallButton}>{t('Connect')}</button>
                )}
                {p.kind === 'discord' && p.connected && droles?.imported && (
                  <div className="basis-full rounded-12 border border-line bg-paper px-4 py-3.5 sm:ml-[52px]">
                    <div className="text-sm font-semibold">{t('Your roles from Discord')}</div>
                    {droles.hasScope ? (
                      <>
                        <p className="mt-1 text-[13px] leading-normal text-muted">
                          {droles.servers.length
                            ? (droles.servers.some((s) => s.look)
                              ? t('{{servers}} moved from Discord. Your roles there were last checked {{when}}. Given a role on Discord since? Check again: Discord is asked about those servers only.', { servers: andList(droles.servers.map((s) => s.name)), when: timeAgo(droles.servers.filter((s) => s.look).map((s) => s.look!.at).sort().slice(-1)[0]) })
                              : t('{{servers}} moved from Discord. Your roles there were last checked when you joined. Given a role on Discord since? Check again: Discord is asked about those servers only.', { servers: andList(droles.servers.map((s) => s.name)) }))
                            : instance?.name
                              ? t('{{instance}} has a server that moved from Discord. Join one and your roles there come with you; this is where to check again later.', { instance: instance.name })
                              : t('This instance has a server that moved from Discord. Join one and your roles there come with you; this is where to check again later.')}
                        </p>
                        <div className="mt-2.5 flex flex-wrap items-center gap-3">
                          {droles.servers.length > 0 && <button type="button" onClick={() => void checkDiscordRoles()} disabled={checking} className={smallButton}>{checking ? t('Asking Discord…') : t('Check my Discord roles again')}</button>}
                          <button type="button" onClick={() => setDialog('communities')} className={smallButton}>{t('Find my communities from Discord')}</button>
                          {checked && <span role="status" className={`text-[13px] ${checked.kind === 'ok' ? 'text-ok' : checked.kind === 'danger' ? 'text-danger' : 'text-muted'}`}>{checked.text}</span>}
                        </div>
                      </>
                    ) : (
                      <p className="mt-1 text-[13px] leading-normal text-muted">{t('Connected before roles could follow you: connect Discord again to let it share your membership of the servers that moved here.')}</p>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {lastWay && <p id="last-way" className="mt-2 text-[13px] text-muted">{t('This is your only way to sign in. Set a password or connect another account before disconnecting it.')}</p>}
        </Section>
      )}

      <p className="text-[13px] leading-normal text-muted">
        {/* The Creator's (fix 1): no Admin can give the Creator a link; the command, with their address in it, can. With
            email their Forgot? emails them a link like anyone's, so it comes first and the command is the fallback (fix 2) */}
        {access?.isCreator
          ? instance?.emailEnabled
            ? <Trans t={t} values={{ command: resetLinkCommand(user?.email) }}>Forgot your password? Sign out and choose “Forgot?” on the sign-in page, or run <code className="rounded bg-hover px-1 [overflow-wrap:anywhere]">{'{{command}}'}</code> on the server (whoever installed Slandr can run it) for a one-time reset link.</Trans>
            : <Trans t={t} values={{ command: resetLinkCommand(user?.email) }}>Forgot your password? Run <code className="rounded bg-hover px-1 [overflow-wrap:anywhere]">{'{{command}}'}</code> on the server (whoever installed Slandr can run it) for a one-time reset link.</Trans>
          : t('Forgot your password? Sign out and choose “Forgot?” on the sign-in page. Without outgoing email, an Admin can give you a one-time reset link.')}
      </p>

      {dialog === 'setup' && (
        <TwoFactorSetupDialog onClose={() => { setDialog(null); void load() }} onEnabled={() => { reconnect(); void load(); void useAuthStore.getState().loadInstanceAccess() }} />
      )}
      {dialog === 'codes' && <NewBackupCodesDialog onClose={() => { setDialog(null); void load() }} onMade={() => void load()} />}
      {dialog === 'communities' && droles && <CommunitiesDialog hasGuilds={droles.hasGuilds} backTo="/settings/security?communities=1" onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && (
        <ConnectDialog provider={dialog.connect} hasPassword={info.hasPassword} twoFactor={info.twoFactorEnabled} onClose={() => setDialog(null)} />
      )}
    </div>
  )
}

/** Change password (5.4), optionally signing out your other devices. */
function ChangePasswordForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [signOutOthers, setSignOutOthers] = useState(true)
  const [result, setResult] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const rules = {
    length: next.length >= 8 && next.length <= 128,
    different: next.length > 0 && next !== current,
    match: next.length > 0 && next === confirm,
  }
  const ready = current.length > 0 && rules.length && rules.different && rules.match

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setResult(null)
    // How many other devices this will sign out, to say so afterwards.
    const others = signOutOthers
      ? await api.get<{ sessions: SessionInfo[] }>('/api/users/me/sessions').then((r) => r.sessions.filter((s) => !s.current).length).catch(() => 0)
      : 0
    const res = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: signOutOthers })
    setBusy(false)
    if (res.error) {
      setResult({ kind: 'error', text: res.error.status === 400 ? t("That isn't your current password. Nothing was changed.") : res.error.message ?? t('Could not change your password.') })
      return
    }
    setCurrent(''); setNext(''); setConfirm('')
    setResult({
      kind: 'ok',
      text: signOutOthers && others > 0
        ? t('Password changed. Your {{count}} other sessions were signed out.', { count: others, defaultValue_one: 'Password changed. Your other session was signed out.' })
        : t('Password changed.'),
    })
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label htmlFor="current-password" className={labelClass}>{t('Current password')}</label>
        <input id="current-password" type="password" autoComplete="current-password" className={inputClass} autoFocus
          value={current} onChange={(e) => { setCurrent(e.target.value); setResult(null) }} required />
      </div>
      <div>
        <label htmlFor="new-password" className={labelClass}>{t('New password')}</label>
        <input id="new-password" type="password" autoComplete="new-password" className={inputClass} maxLength={128}
          value={next} onChange={(e) => { setNext(e.target.value); setResult(null) }} required aria-describedby="password-rules" />
      </div>
      <div>
        <label htmlFor="confirm-password" className={labelClass}>{t('Confirm new password')}</label>
        <input id="confirm-password" type="password" autoComplete="new-password" className={inputClass} maxLength={128}
          value={confirm} onChange={(e) => { setConfirm(e.target.value); setResult(null) }} required />
      </div>
      <ul id="password-rules" aria-live="polite" className="space-y-0.5">
        <Rule ok={rules.length}>{t('8 to 128 characters')}</Rule>
        <Rule ok={rules.different}>{t('Different from your current password')}</Rule>
        <Rule ok={rules.match}>{t('Both new passwords match')}</Rule>
      </ul>
      <label className="flex items-start gap-3 rounded-10 border border-line bg-surface p-3">
        <CheckboxInput className="mt-0.5" checked={signOutOthers} onChange={(e) => setSignOutOthers(e.target.checked)} />
        <span>
          <span className="block text-[15px] font-semibold">{t('Sign out of my other sessions')}</span>
          <span className="block text-[13px] text-muted">{t("Everywhere else you're signed in. This device stays signed in.")}</span>
        </span>
      </label>
      {result && (
        <p role={result.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${result.kind === 'error' ? 'text-danger' : 'text-accent-ink'}`}>
          {result.text} {result.kind === 'ok' && <Link to="/settings/sessions" className="font-semibold text-accent">{t('Review sessions')}</Link>}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButton} disabled={busy || !ready}>{busy ? t('Changing…') : t('Change password')}</button>
        <button type="button" onClick={onDone} className={secondaryButton}>{result?.kind === 'ok' ? t('Done') : t('Cancel')}</button>
      </div>
    </form>
  )
}

/** Set a password when you signed up through a provider (5.13). */
function SetPasswordForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  // Within 5 minutes of signing in through its provider (an account that runs the instance since 0.9.13, every account
  // since 0.9.18): a borrowed session can't give it a password and then Confirm it's you with it
  const runsIt = useAuthStore((s) => !!s.instance?.passwordFirst)
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Nothing left to sign in with (0.9.18): the server mails a link to choose the password instead
  const [sent, setSent] = useState('')
  const rules = { length: next.length >= 8 && next.length <= 128, match: next.length > 0 && next === confirm }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const answer = await api.post<{ code?: string; message?: string } | null>('/api/users/me/password', { newPassword: next })
      if (answer?.code === 'LINK_SENT') { setSent(answer.message ?? t('A link to choose your password was sent to your email address.')); setBusy(false); return }
      // An account that runs the instance can open Instance admin now (0.9.13)
      void useAuthStore.getState().loadInstanceAccess()
      onDone()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Your password couldn’t be set.'))
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {/* Everyone's first password needs a fresh sign-in through their provider (0.9.18; an account that runs the instance since 0.9.13) */}
      <p className="text-sm leading-normal text-muted">{runsIt
        ? t('Your role runs the instance, so its first password needs a fresh sign-in. If you signed in more than 5 minutes ago, sign out, sign in again the way you usually do, and set it within 5 minutes.')
        : t('A first password needs a fresh sign-in. If you signed in more than 5 minutes ago, sign out, sign in again the way you usually do, and set it within 5 minutes.')}</p>
      <div>
        <label htmlFor="set-password" className={labelClass}>{t('New password')}</label>
        <input id="set-password" type="password" autoComplete="new-password" autoFocus className={inputClass} maxLength={128}
          value={next} onChange={(e) => { setNext(e.target.value); setError('') }} required aria-describedby="set-rules" />
      </div>
      <div>
        <label htmlFor="set-confirm" className={labelClass}>{t('Confirm it')}</label>
        <input id="set-confirm" type="password" autoComplete="new-password" className={inputClass} maxLength={128}
          value={confirm} onChange={(e) => { setConfirm(e.target.value); setError('') }} required />
      </div>
      <ul id="set-rules" aria-live="polite" className="space-y-0.5">
        <Rule ok={rules.length}>{t('8 to 128 characters')}</Rule>
        <Rule ok={rules.match}>{t('Both match')}</Rule>
      </ul>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {sent && <p role="status" className="text-sm text-accent-ink">{sent}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButton} disabled={busy || !!sent || !rules.length || !rules.match}>{busy ? t('Setting…') : t('Set password')}</button>
        <button type="button" onClick={onDone} className={secondaryButton}>{t('Cancel')}</button>
      </div>
    </form>
  )
}
