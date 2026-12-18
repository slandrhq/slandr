import { useCallback, useEffect, useState } from 'react'
import { radioKeys } from '../../components/ui/Choice'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { InstancePermissions, SERVER_INVITE_SIGN_UPS, tk, type EmailVerificationMode, type InstanceInfo } from '@slandr/shared'
import { useInstancePermission } from '../../lib/instanceAccess'
import { api, ApiError } from '../../lib/api'
import type { InstanceInvite } from '../../lib/types'
import { useInstanceStore } from '../../stores/instanceStore'
import { useAuthStore } from '../../stores/authStore'
import { primaryButton, reachPillEdged, secondaryButton } from '../../components/ui/Modal'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Switch } from '../../components/ui/Switch'
import { ChoiceDot, choiceGroup, choiceOption } from '../../components/ui/Choice'
import { EmptyState } from '../../components/ui/EmptyState'
import { InviteLinkDialog } from '../../components/dialogs/InviteDialog'
import { SignUpCheckSection, type SignUpCheckState } from './SignUpCheckSection'
import { shortDate } from '../../lib/clock'

const VERIFICATION_MODES: { id: EmailVerificationMode; label: string; hint: string }[] = [
  { id: 'off', label: tk('Off'), hint: tk('Nobody has to confirm their email.') },
  { id: 'servers', label: tk('Servers may require it'), hint: tk('Each server chooses, in its Overview settings: "Require a verified email to post here".') },
  { id: 'everywhere', label: tk('Required everywhere'), hint: tk('Posting anywhere, and creating a server, needs a confirmed email.') },
]

// The sign-up check (0.10.0 k4c4, board A5): Off or Built in (an outside provider is k4d's)
/** An invite's line: who made it, when it ends, its uses, each a phrase of its own (a list, the way Health's lines are) */
function inviteMeta(t: TFunction, i: InstanceInvite) {
  const parts = [t('Created by {{name}}', { name: i.creator.name })]
  if (i.expired) parts.push(t('expired'))
  else if (i.expiresAt) parts.push(t('expires {{date}}', { date: shortDate(i.expiresAt) }))
  else parts.push(t('no expiry'))
  const count = i.useCount
  parts.push(i.maxUses === null
    ? (i.usedUp ? t('{{count}} uses, used up', { count, defaultValue_one: '{{count}} use, used up' }) : t('{{count}} uses', { count, defaultValue_one: '{{count}} use' }))
    : (i.usedUp ? t('{{used}} of {{max}} uses, used up', { used: count, max: i.maxUses }) : t('{{used}} of {{max}} uses', { used: count, max: i.maxUses })))
  if (i.grantsHost) parts.push(t('makes a Host'))
  if (i.forGroup) parts.push(t('for a group'))
  return parts.join(' · ')
}

/** /admin/access: who can join the instance, and how (6.4). */
export default function AdminAccess() {
  const { t } = useTranslation('admin')
  const instance = useInstanceStore((s) => s.info)
  const setInstance = useInstanceStore((s) => s.set)
  const [invites, setInvites] = useState<InstanceInvite[] | null>(null)
  const [dialog, setDialog] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmEverywhere, setConfirmEverywhere] = useState(false)
  // Invites that have expired or been used up fold under one line (0.9.13)
  const [oldOpen, setOldOpen] = useState(false)
  const canHostInvites = useInstancePermission(InstancePermissions.HOST_INVITES)
  const me = useAuthStore((s) => s.user)

  const loadInvites = useCallback(() => {
    api.get<{ invites: InstanceInvite[] }>('/api/instance/invites')
      .then(({ invites }) => setInvites(invites))
      .catch(() => setError(t('Could not load instance invites.')))
  }, [t])
  useEffect(loadInvites, [loadInvites])

  const verification = instance?.emailVerification ?? 'off'
  const hint = VERIFICATION_MODES.find((v) => v.id === verification)?.hint
  const chooseVerification = (mode: EmailVerificationMode) => {
    if (mode === verification) return
    if (mode === 'everywhere') { setConfirmEverywhere(true); return }
    setConfirmEverywhere(false)
    void saveSettings({ emailVerification: mode })
  }

  const saveSettings = async (changes: { name?: string; openRegistration?: boolean; serverInvitesCreateAccounts?: boolean; serverInviteSignUps?: number | null; serverGroupInvites?: boolean; defaultServerSlots?: number; emailVerification?: EmailVerificationMode; botsPerAccount?: number; signUpCheck?: 'off' | 'altcha' }) => {
    setSaving(true)
    setError('')
    try {
      const { instance } = await api.patch<{ instance: InstanceInfo }>('/api/instance', changes)
      setInstance(instance)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save.'))
    } finally {
      setSaving(false)
    }
  }
  const setOpenRegistration = (on: boolean) => saveSettings({ openRegistration: on })
  // (Open registration's warning while it's off: Built in and hCaptcha (k4d) are on; an instance this page is newer than has no field)
  const checkKind = instance?.signUpCheck?.kind === 'altcha' || instance?.signUpCheck?.kind === 'hcaptcha' ? instance.signUpCheck.kind : 'off'
  // (hCaptcha's published test keys pass every sign-up: the warning stays, in its own words; read round 1, N5)
  const [testKeys, setTestKeys] = useState(false)
  const onCheckState = useCallback((st: SignUpCheckState | null) => setTestKeys(!!st?.testKeys && st.asking === 'hcaptcha'), [])
  // Open registration's warnings (board A6, B5): in warning ink while it's on; muted while it's off, since an invite's
  // sign-up is checked too but a stranger needs an invite first
  const warnInk = instance?.openRegistration ? 'text-danger-ink' : 'text-muted'
  const warnMark = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-0.5 shrink-0" aria-hidden="true"><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4.5M12 17.5h.01" /></svg>
  const slots = instance?.defaultServerSlots ?? 1
  const botsPer = instance?.botsPerAccount ?? 5

  const revoke = async (invite: InstanceInvite) => {
    setError('')
    try {
      await api.delete(`/api/instance/invites/${invite.id}`)
      setInvites((list) => list?.filter((i) => i.id !== invite.id) ?? null)
    } catch {
      setError(t('Could not revoke that invite.'))
    }
  }

  const name = instance?.name ?? t('this instance')
  const live = invites?.filter((i) => !i.expired && !i.usedUp) ?? []
  const old = invites?.filter((i) => i.expired || i.usedUp) ?? []
  const inviteRow = (i: InstanceInvite) => (
    <li key={i.id} className={`flex min-h-16 items-center gap-3.5 border-b border-line py-2 ${i.expired || i.usedUp ? 'opacity-60' : ''}`}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8" /></svg>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold">{window.location.host}/i/{i.code}</div>
        <div className="text-[13px] text-muted">{inviteMeta(t, i)}</div>
      </div>
      <button onClick={() => void revoke(i)} aria-label={t('Revoke invite {{code}}', { code: i.code })} className={`${reachPillEdged} h-9 shrink-0 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover`}>
        {t('Revoke')}
      </button>
    </li>
  )
  return (
    <AdminLayout flow title={t('Access')} subtitle={t('Who can join {{instance}}, and how.', { instance: name })}>
      {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}

      {/* The name is the domain, so an instance can't present itself as another. */}
      <section className="border-b border-line pb-5">
        <h2 className="text-base font-semibold">{t('Instance name')}</h2>
        <p className="mt-0.5 max-w-[520px] text-sm text-muted">{t("Shown on the sign-in page, in emails and around the app. It's this instance's domain, so it changes only if the instance moves to a new address.")}</p>
        <p className="mt-3 flex h-12 max-w-[560px] items-center rounded-10 border border-edge bg-sidebar px-4 text-[15px] text-muted">{instance?.name ?? '…'}</p>
      </section>

      <section className="flex items-center justify-between gap-6 border-b border-line py-5">
        <div>
          <h2 className="text-base font-semibold">{t('Open registration')}</h2>
          <p className="mt-0.5 max-w-[520px] text-sm text-muted">{t('Anyone with the instance address can create an account without an invite.')}</p>
          {instance && !instance.emailEnabled && (
            <p className={`mt-2 flex max-w-[520px] gap-2 text-[13px] leading-normal ${warnInk}`} data-warning="email">
              {warnMark}
              <span><Trans t={t}>Without email, new accounts can’t be asked to confirm their address, so anyone can make throwaway accounts. <Link to="/admin/email" className="font-semibold text-accent">Set up email</Link></Trans></span>
            </p>
          )}
          {instance && checkKind === 'off' && (
            <p className={`mt-2 flex max-w-[520px] gap-2 text-[13px] leading-normal ${warnInk}`} data-warning="check">
              {warnMark}
              <span>{t('Without the sign-up check, a script can make accounts as fast as the limits allow. Turn it on below.')}</span>
            </p>
          )}
          {instance && checkKind === 'hcaptcha' && testKeys && (
            <p className={`mt-2 flex max-w-[520px] gap-2 text-[13px] leading-normal ${warnInk}`} data-warning="check">
              {warnMark}
              <span>{t('With hCaptcha’s test keys every sign-up passes the check, so a script can make accounts as fast as the limits allow. Replace them below.')}</span>
            </p>
          )}
        </div>
        <Switch label={t('Open registration')} on={!!instance?.openRegistration} disabled={saving || !instance} onChange={setOpenRegistration} />
      </section>

      {/* The sign-up check (0.10.0 k4c4, board A5, B3; k4d, B-1): right after Open registration, since it covers every sign-up */}
      <SignUpCheckSection instance={instance} saving={saving} saveSettings={saveSettings} onState={onCheckState} />

      <section className="border-b border-line py-5">
        <h2 id="verification-heading" className="text-base font-semibold">{t('Email verification')}</h2>
        <p className="mt-0.5 max-w-[560px] text-sm text-muted">{t('Who must confirm their email address before posting. Everyone can still sign in, join servers and read.')}</p>
        {!instance?.emailEnabled && <p className="mt-1.5 text-sm text-muted"><Trans t={t}>Needs outgoing email first. <Link to="/admin/email" className="font-semibold text-accent">Set up email</Link></Trans></p>}
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="verification-heading" className={`mt-3 max-w-[560px] ${choiceGroup}`}>
          {VERIFICATION_MODES.map((v) => (
            <button type="button" key={v.id} role="radio" aria-checked={verification === v.id} disabled={!instance?.emailEnabled || saving}
              onClick={() => chooseVerification(v.id)}
              className={`${choiceOption(verification === v.id)} disabled:cursor-not-allowed disabled:opacity-60 md:flex-1 md:px-3`}>
              <ChoiceDot on={verification === v.id} />{t(v.label)}
            </button>
          ))}
        </div>
        <p className="mt-1.5 max-w-[560px] text-[13px] text-muted">{hint && t(hint)}</p>
        {confirmEverywhere && (
          <div role="alert" className="mt-4 max-w-[560px] rounded-14 border border-edge bg-surface p-4">
            <p className="text-[15px] font-semibold">{t('Require it everywhere?')}</p>
            <p className="mt-1 text-sm text-muted">
              {me && !me.emailVerified
                ? t("Everyone must confirm their email before posting anywhere or creating a server, you and the other Admins included. People who haven't yet see a banner asking them to; nobody is emailed in bulk. Your own link goes to {{email}} now.", { email: me.email })
                : t("Everyone must confirm their email before posting anywhere or creating a server, you and the other Admins included. People who haven't yet see a banner asking them to; nobody is emailed in bulk.")}
            </p>
            <div className="mt-3 flex gap-2">
              <button className={primaryButton} disabled={saving} onClick={() => { setConfirmEverywhere(false); void saveSettings({ emailVerification: 'everywhere' }) }}>{t('Require everywhere')}</button>
              <button className={secondaryButton} onClick={() => setConfirmEverywhere(false)}>{t('Cancel')}</button>
            </div>
          </div>
        )}
      </section>

      {/* While registration is invite-only (0.10.0): which invites can make an account, and how many each server invite may */}
      <section className="border-b border-line py-5">
        <div className="flex items-center justify-between gap-6">
          <div>
            <h2 className="text-base font-semibold">{t('Server invites can create accounts')}</h2>
            <p className="mt-0.5 max-w-[520px] text-sm text-muted">
              {t('While registration is invite-only, an account can be made with an instance invite or a host invite, and, while this is on, with any server’s invite or a public server’s Join link, which any member who can invite hands out. Off, those only bring in people who already have an account here. With Open registration on, neither this nor the limit below applies.')}
            </p>
          </div>
          <Switch label={t('Server invites can create accounts')} on={instance?.serverInvitesCreateAccounts ?? true} disabled={saving || !instance}
            onChange={(on) => void saveSettings({ serverInvitesCreateAccounts: on })} />
        </div>
        {(instance?.serverInvitesCreateAccounts ?? true) && (
          <>
            <h3 id="sign-ups-heading" className="mt-4 text-sm font-semibold">{t('Accounts each server invite can create')}</h3>
            <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="sign-ups-heading" className={`mt-2 max-w-[560px] ${choiceGroup}`}>
              {[null, ...SERVER_INVITE_SIGN_UPS].map((n) => {
                const on = (instance?.serverInviteSignUps ?? null) === n
                return (
                  <button type="button" key={n ?? 'none'} role="radio" aria-checked={on} disabled={saving || !instance}
                    onClick={() => { if (!on) void saveSettings({ serverInviteSignUps: n }) }}
                    className={`${choiceOption(on)} disabled:cursor-not-allowed disabled:opacity-60 md:flex-1 md:px-3`}>
                    <ChoiceDot on={on} />{n === null ? t('No limit') : n}
                  </button>
                )
              })}
            </div>
            <p className="mt-1.5 max-w-[560px] text-[13px] text-muted">{t('Counted for each server invite, Join link and host invite since the update to 0.10.0. Past it, the invite still lets people who have an account join.')}</p>
            {/* Group invites from servers (0.10.0 k4c5, board A7, B8): hidden with the limit while server invites make no accounts */}
            <div className="mt-5 flex items-center justify-between gap-6 border-t border-line pt-4">
              <div>
                <h3 className="text-sm font-semibold">{t('Servers can make group invites')}</h3>
                <p className="mt-0.5 max-w-[520px] text-[13px] leading-normal text-muted">{t('Someone with Manage server in a server can tick an invite “for a group”, so many people can sign up from one network in an hour: every Host, anyone a Host gives it to, and the Hosts a Host invites. Each one still counts under the limit above, which doesn’t apply while Open registration is on.')}</p>
              </div>
              <Switch label={t('Servers can make group invites')} on={!!instance?.serverGroupInvites} disabled={saving || !instance}
                onChange={(on) => void saveSettings({ serverGroupInvites: on })} />
            </div>
          </>
        )}
      </section>

      <section className="pt-5">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold">{t('Instance invites')}</h2>
          <button onClick={() => setDialog(true)} className="flex h-11 items-center gap-2 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {t('New invite')}
          </button>
        </div>
        <p className="mb-3 mt-0.5 text-sm text-muted">{t("Invites let someone create an account without open registration. They don't join any server.")}</p>
        {invites?.length === 0 && <EmptyState compact title={t('No instance invites yet')} />}
        {!!invites?.length && live.length === 0 && <p className="border-b border-line py-3 text-sm text-muted">{t('None that work right now.')}</p>}
        {live.length > 0 && <ul aria-label={t('Invites that work')}>{live.map(inviteRow)}</ul>}
        {old.length > 0 && (
          <>
            <button type="button" aria-expanded={oldOpen} onClick={() => setOldOpen(!oldOpen)}
              className="relative -mx-3 flex min-h-14 w-[calc(100%+24px)] items-center gap-2.5 rounded-10 px-3 py-2 text-left text-sm font-semibold hover:bg-hover after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-line after:content-['']">
              <span className="min-w-0 flex-1">{t('{{count}} expired or used-up invites', { count: old.length, defaultValue_one: '{{count}} expired or used-up invite' })}</span>
              <span className="text-[13px] font-medium text-muted">{oldOpen ? t('Hide') : t('Show')}</span>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 text-muted ${oldOpen ? 'rotate-180' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
            </button>
            {oldOpen && <ul aria-label={t('Expired or used-up invites')}>{old.map(inviteRow)}</ul>}
          </>
        )}
      </section>

      <section className="pb-4 pt-8">
        <h2 className="text-base font-semibold">{t('Server slots')}</h2>
        <p className="mb-3 mt-0.5 max-w-[520px] text-sm text-muted">
          {t("The default number of servers a Host or Admin can own, unless they've been given their own number. Users can't own servers; only the Creator has no limit.")}
        </p>
        <div className="flex items-center gap-2.5">
          <button aria-label={t('Decrease default server slots')} disabled={saving || slots <= 0} onClick={() => void saveSettings({ defaultServerSlots: slots - 1 })}
            className="flex h-11 w-11 items-center justify-center rounded-10 border border-edge hover:bg-hover disabled:opacity-40 md:h-9 md:w-9">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
          </button>
          <span aria-live="polite" aria-label={t('Default server slots: {{slots}}', { slots })} className="min-w-10 text-center text-base font-semibold">{slots}</span>
          <button aria-label={t('Increase default server slots')} disabled={saving || slots >= 100} onClick={() => void saveSettings({ defaultServerSlots: slots + 1 })}
            className="flex h-11 w-11 items-center justify-center rounded-10 border border-edge hover:bg-hover disabled:opacity-40 md:h-9 md:w-9">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
        </div>
      </section>

      <section className="pb-4 pt-8">
        <h2 className="text-base font-semibold">{t('Bots')}</h2>
        <p className="mb-3 mt-0.5 max-w-[520px] text-sm text-muted">
          {t('How many bots each account may make (Your account → Bots). A bot connects with a token and does what its roles in a server allow; whoever made it answers for it. 0 stops new ones without touching those that exist.')}
        </p>
        <div className="flex items-center gap-2.5">
          <button aria-label={t('Decrease bots per account')} disabled={saving || botsPer <= 0} onClick={() => void saveSettings({ botsPerAccount: botsPer - 1 })}
            className="flex h-11 w-11 items-center justify-center rounded-10 border border-edge hover:bg-hover disabled:opacity-40 md:h-9 md:w-9">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
          </button>
          <span aria-live="polite" aria-label={t('Bots per account: {{bots}}', { bots: botsPer })} className="min-w-10 text-center text-base font-semibold">{botsPer}</span>
          <button aria-label={t('Increase bots per account')} disabled={saving || botsPer >= 50} onClick={() => void saveSettings({ botsPerAccount: botsPer + 1 })}
            className="flex h-11 w-11 items-center justify-center rounded-10 border border-edge hover:bg-hover disabled:opacity-40 md:h-9 md:w-9">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
        </div>
      </section>

      {dialog && (
        <InviteLinkDialog
          title={t('Invite someone to {{instance}}', { instance: name })}
          endpoint="/api/instance/invites"
          note={t("Anyone with this link can create an account. It doesn't join them to any server.")}
          allowGroup
          groupHint={t('Lets this many people sign up from one network (a lecture, an office) within the hour. Without it, one network makes 10 accounts an hour.')}
          groupNote={(count) => t('Anyone with this link can create an account, up to {{count, number}} people from one network in an hour. It doesn’t join them to any server.', { count, defaultValue_one: 'Anyone with this link can create an account, up to {{count, number}} person from one network in an hour. It doesn’t join them to any server.' })}
          forbidden={t("You can't make instance invites.")}
          allowHost={canHostInvites}
          onCreated={loadInvites}
          onClose={() => setDialog(false)}
        />
      )}
    </AdminLayout>
  )
}
