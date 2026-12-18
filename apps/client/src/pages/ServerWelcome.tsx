import { useEffect, useState } from 'react'
import { PageBones } from '../components/ui/Bones'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { AppShell } from '../components/layout/AppShell'
import { ChannelSidebar } from '../components/layout/ChannelSidebar'
import { PhoneHeader } from '../components/layout/PhoneSettings'
import { ServerTile } from '../components/layout/ServerSwitcher'
import { BackChevron } from '../components/ui/BackChevron'
import { Checkbox } from '../components/ui/Checkbox'
import { Document } from '../components/ui/Document'
import { RoleChoices, StartChannels, accept, pickRoles } from '../components/onboarding/JoinSteps'
import { api, ApiError, inBackground } from '../lib/api'
import type { DiscordRolesLook } from '@slandr/shared'
import { useTitle } from '../lib/title'
import { rulesUpdated, showsWelcome, useOnboardingStore } from '../stores/onboardingStore'
import { useServerStore } from '../stores/serverStore'
import { shortDate } from '../lib/clock'

const date = shortDate

/**
 * /servers/:serverId/welcome: Welcome and rules (3.54). The welcome, the
 * rules (accepted here when they're owed), your picked roles, and channels
 * to start in. Opening it clears the dot in the server menu.
 */
export default function ServerWelcome() {
  const { t } = useTranslation()
  const { serverId = '' } = useParams()
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const value = useOnboardingStore((s) => s.byServer[serverId])
  const load = useOnboardingStore((s) => s.load)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  useTitle(t('Welcome and rules'), server?.name)
  useEffect(() => { void load(serverId).finally(() => setLoaded(true)) }, [serverId, load])
  // News about the rules is read once this is open.
  const updated = rulesUpdated(value)
  const [news] = useState(updated)
  useEffect(() => {
    if (!updated) return
    api.post<{ me: NonNullable<typeof value>['me'] }>(`/api/servers/${serverId}/onboarding/seen`)
      .then(({ me }) => useOnboardingStore.getState().setMe(serverId, me)).catch(() => undefined)
  }, [updated, serverId])

  // Roles that followed you from Discord (0.9.10), where this server came from there
  const [band, setBand] = useState<{ imported: boolean; connected: boolean; hasScope: boolean; look: DiscordRolesLook | null } | null>(null)
  useEffect(() => { api.get<{ imported: boolean; connected: boolean; hasScope: boolean; look: DiscordRolesLook | null }>(`/api/servers/${serverId}/discord-roles`).then(setBand).catch(() => setBand(null)) }, [serverId, updated])
  if (serversLoaded && !server) return <Navigate to="/" replace />
  if (loaded && value && !showsWelcome(value) && !value.me.mustAccept) return <Navigate to={`/channels/${serverId}`} replace />
  const o = value?.onboarding
  const me = value?.me

  const doAccept = async () => {
    if (!o) return
    setBusy(true)
    setError('')
    try {
      await accept(serverId, o.rulesVersion)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
      if (err instanceof ApiError && err.status === 409) inBackground(load(serverId))
    } finally {
      setBusy(false)
    }
  }
  const toggleRole = async (id: string) => {
    if (!me) return
    setBusy(true)
    setError('')
    const next = me.pickedRoleIds.includes(id) ? me.pickedRoleIds.filter((x) => x !== id) : [...me.pickedRoleIds, id]
    await pickRoles(serverId, next).catch((err) => setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.')))
    setBusy(false)
  }

  return (
    <AppShell serverId={serverId} bare>
      <ChannelSidebar serverId={serverId} />
      <main className="min-w-0 flex-1 overflow-y-auto">
        <PhoneHeader back={{ to: `/channels/${serverId}`, label: server ? t('Back to {{server}}', { server: server.name }) : t('Back to the server') }} title={t('Welcome and rules')} sub={server?.name} />
        {!o || !me || !server ? <PageBones label={t('Loading welcome and rules')} /> : (
          <div className="mx-auto max-w-[720px] px-5 pb-16 pt-6 md:px-8 md:pt-8">
            <div className="hidden items-center gap-3.5 md:flex">
              <ServerTile server={server} current size={52} />
              <div>
                <h1 className="font-display text-[34px] font-semibold leading-tight tracking-tight">{t('Welcome and rules')}</h1>
                <div className="text-sm text-muted">{server.name}</div>
              </div>
            </div>
            {o.welcome.trim() && <Document source={o.welcome} className="mt-5" />}
            {band?.imported && (
              <section aria-labelledby="droles" className={`mt-5 rounded-12 px-4 py-3.5 ${band.look?.state === 'granted' ? 'bg-accent-soft text-accent-ink' : 'bg-warn/10'}`}>
                {band.look?.state === 'granted' ? (
                  <>
                    <h2 id="droles" className="text-[15px] font-semibold">{t('Your Discord roles came with you')}</h2>
                    <ul className="mt-2 flex flex-wrap gap-2">{band.look.roles.map((r) => <li key={r} className="rounded-pill border border-line bg-surface px-2.5 py-1 text-[13px] font-semibold text-ink">{r}</li>)}</ul>
                    <p className="mt-2 text-[13px] text-muted"><Trans t={t}>From your membership of {{ server: server?.name }} on Discord, checked when you joined. Given a new role there later? <Link to="/settings/security" className="font-semibold text-accent">Check again in Security</Link>.</Trans></p>
                  </>
                ) : band.look?.state === 'none' ? (
                  <><h2 id="droles" className="text-[15px] font-semibold">{t('No roles came over')}</h2><p className="mt-1 text-[13px] text-muted">{t('On Discord you’re in {{server}} without a role that exists here. You start as a member; a moderator can give you more.', { server: server?.name })}</p></>
                ) : band.look?.state === 'not-member' ? (
                  <><h2 id="droles" className="text-[15px] font-semibold">{t('You’re not in {{server}} on Discord any more', { server: server?.name })}</h2><p className="mt-1 text-[13px] text-muted">{t('So no roles could come over. You start as a member; ask a moderator for the ones you had.')}</p></>
                ) : !band.connected || band.look?.state === 'needs-scope' ? (
                  <><h2 id="droles" className="text-[15px] font-semibold">{t('Were you in {{server}} on Discord?', { server: server?.name })}</h2><p className="mt-1 text-[13px] text-muted">{band.connected ? t('Connect Discord again in Security and your roles there come over. Discord is asked once, about this server only.') : t('Connect Discord in Security and your roles there come over. Discord is asked once, about this server only.')} <Link to="/settings/security" className="font-semibold text-accent">{t('Security')}</Link></p></>
                ) : null}
              </section>
            )}

            {o.rules.trim() && (
              <section aria-labelledby="rules-heading" className="mt-6">
                <h2 id="rules-heading" className="mb-2.5 font-display text-2xl font-semibold tracking-tight">{t('Rules')}</h2>
                {(news || me.mustAccept) && o.rulesNewsAt && (
                  <p role="note" className="mb-4 rounded-12 border border-accent/25 bg-accent-soft px-3.5 py-2.5 text-[15px]">
                    <strong>{t('Updated {{date}}.', { date: date(o.rulesNewsAt) })}</strong>{o.rulesChangeNote ? ` ${o.rulesChangeNote}` : ''}
                  </p>
                )}
                <Document source={o.rules} headingBase={3} />
                {me.mustAccept ? (
                  <div className="mt-2 rounded-xl border border-line bg-surface p-4">
                    <Checkbox id="accept-server-rules" checked={accepted} onChange={setAccepted}
                      hint={t('You can read {{server}} either way, but you’ll post once you accept.', { server: server.name })}>
                      {t('I’ve read and accept {{server}}’s rules', { server: server.name })}
                    </Checkbox>
                    <button onClick={() => void doAccept()} disabled={!accepted || busy}
                      className="mt-3.5 h-11 rounded-10 bg-accent px-5 text-[15px] font-semibold text-on-accent hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50">
                      {busy ? t('Accepting…') : t('Accept')}
                    </button>
                  </div>
                ) : o.rulesRequired && me.rulesAcceptedVersion !== null && (
                  <p className="text-[13px] text-muted">{t('You’ve accepted these.')}</p>
                )}
              </section>
            )}

            {o.roles.length > 0 && (
              <section aria-labelledby="roles-heading" className="mt-7">
                <h2 id="roles-heading" className="mb-1 font-display text-2xl font-semibold tracking-tight">{t('Your roles')}</h2>
                <p className="mb-3 text-sm text-muted">{o.question || t('Pick any, or none.')} {t('Press one to pick it or drop it.')}</p>
                <RoleChoices roles={o.roles} picked={me.pickedRoleIds} onToggle={(id) => void toggleRole(id)} busy={busy} />
              </section>
            )}

            {o.channels.length > 0 && (
              <section aria-labelledby="start-heading" className="mt-7">
                <h2 id="start-heading" className="mb-3 font-display text-2xl font-semibold tracking-tight">{t('Channels to start in')}</h2>
                <StartChannels serverId={serverId} channels={o.channels} onOpen={(id) => navigate(`/channels/${serverId}/${id}`)} />
              </section>
            )}
            {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
            <p className="mt-8 border-t border-line pt-2.5 text-sm text-muted">
              <Link to={`/channels/${serverId}`} className="-ml-1 inline-flex h-11 items-center gap-1.5 rounded-pill pl-1 pr-3 font-semibold text-accent no-underline hover:bg-hover md:h-10">
                <BackChevron />
                {t('Back to {{server}}', { server: server.name })}
              </Link>
            </p>
          </div>
        )}
      </main>
    </AppShell>
  )
}
