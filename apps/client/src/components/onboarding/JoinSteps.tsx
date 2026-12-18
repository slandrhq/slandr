import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import type { OnboardingMe } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { useDesktop } from '../../lib/media'
import { useOnboardingStore, showsWelcome, type ServerOnboarding } from '../../stores/onboardingStore'
import { useSafetyStore } from '../../stores/safetyStore'
import { useServerStore } from '../../stores/serverStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { Checkbox } from '../ui/Checkbox'
import { Document } from '../ui/Document'
import { Scrim } from '../ui/Modal'

// Joining a server (3.52, 3.55): its welcome, rules, roles to pick and
// channels to start in, one step at a time. Steps with nothing in them are
// left out; closing it (Finish later) counts as done, and Welcome and rules
// in the server menu has it all again.

type Step = 'welcome' | 'rules' | 'roles' | 'channels'

/** Loads a server's onboarding, and shows the steps to someone who hasn't seen them. */
export function JoinStepsGate({ serverId }: { serverId: string }) {
  const value = useOnboardingStore((s) => s.byServer[serverId])
  const load = useOnboardingStore((s) => s.load)
  const adminView = useServerStore((s) => !!s.servers.find((x) => x.id === serverId)?.adminView)
  useEffect(() => { if (!adminView) inBackground(load(serverId)) }, [serverId, adminView, load])
  if (adminView || !value || !showsWelcome(value) || value.me.onboardedAt) return null
  return <JoinSteps key={serverId} serverId={serverId} value={value} />
}

export const accept = async (serverId: string, version: number) => {
  const { me } = await api.post<{ me: OnboardingMe }>(`/api/servers/${serverId}/onboarding/accept`, { version })
  useOnboardingStore.getState().setMe(serverId, me)
  await useSafetyStore.getState().loadStanding(serverId)
}

export const pickRoles = async (serverId: string, roleIds: string[]) => {
  const { me } = await api.put<{ me: OnboardingMe }>(`/api/servers/${serverId}/onboarding/roles`, { roleIds })
  useOnboardingStore.getState().setMe(serverId, me)
}

function JoinSteps({ serverId, value }: { serverId: string; value: ServerOnboarding }) {
  const { t } = useTranslation()
  const { onboarding: o, me } = value
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const desktop = useDesktop()
  const navigate = useNavigate()
  const steps = useMemo(() => ([
    o.welcome.trim() && 'welcome',
    o.rules.trim() && 'rules',
    o.roles.length && 'roles',
    o.channels.length && 'channels',
  ].filter(Boolean) as Step[]), [o])
  const [at, setAt] = useState(0)
  const [accepted, setAccepted] = useState(false)
  const [picked, setPicked] = useState<string[]>(me.pickedRoleIds)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const step = steps[at]
  const last = at === steps.length - 1
  const mustAccept = step === 'rules' && me.mustAccept
  useEffect(() => { panel.current?.querySelector<HTMLElement>('h2')?.focus() }, [at])

  const finish = async (open?: string) => {
    const res = await api.post<{ me: OnboardingMe }>(`/api/servers/${serverId}/onboarding/done`).catch(() => null)
    useOnboardingStore.getState().setMe(serverId, res?.me ?? { ...me, onboardedAt: new Date().toISOString() })
    if (open) navigate(`/channels/${serverId}/${open}`)
  }
  const next = async (skip = false) => {
    setBusy(true)
    setError('')
    try {
      if (step === 'rules' && mustAccept) await accept(serverId, o.rulesVersion)
      if (step === 'roles' && !skip && picked.slice().sort().join() !== me.pickedRoleIds.slice().sort().join()) await pickRoles(serverId, picked)
      if (last) await finish(step === 'channels' ? o.channels[0]?.id : undefined)
      else setAt(at + 1)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
      if (err instanceof ApiError && err.status === 409) inBackground(useOnboardingStore.getState().load(serverId))
    } finally {
      setBusy(false)
    }
  }
  if (!step || !server) return null

  const nextLabel = mustAccept ? t('Accept and continue') : step === 'welcome' ? t('Get started')
    : last ? (step === 'channels' ? t('Done: open {{channel}}', { channel: `#${o.channels[0].name}` }) : t('Done')) : t('Next')
  const heading = 'font-display text-[28px] font-semibold leading-tight tracking-tight outline-none md:text-[30px]'
  const body = (
    <>
      {step === 'welcome' && (
        <>
          <div className="mt-4 flex items-center gap-3.5 md:mt-5">
            <ServerTile server={server} current size={56} />
            <div>
              <div className="text-[13px] font-semibold uppercase tracking-[.06em] text-muted">{t('You joined')}</div>
              <h2 id="steps-title" tabIndex={-1} className={heading}>{server.name}</h2>
            </div>
          </div>
          <Document source={o.welcome} className="mt-4 !text-[15px] md:!text-base" />
          {server.memberCount !== undefined && <p className="text-sm text-muted">{t('{{count}} members', { count: server.memberCount, defaultValue_one: '{{count}} member' })}</p>}
        </>
      )}
      {step === 'rules' && (
        <>
          <h2 id="steps-title" tabIndex={-1} className={`${heading} mb-3 mt-4 md:mt-5`}>{t('{{server}}’s rules', { server: server.name })}</h2>
          <Document source={o.rules} className="!text-[15px] md:!text-base" />
          {mustAccept && (
            <div className="mt-2 rounded-xl border border-line bg-paper p-3.5">
              <Checkbox id="accept-rules" checked={accepted} onChange={setAccepted} hint={t('You can read {{server}} either way, but you’ll post once you accept.', { server: server.name })}>
                {t('I’ve read and accept {{server}}’s rules', { server: server.name })}
              </Checkbox>
            </div>
          )}
        </>
      )}
      {step === 'roles' && (
        <>
          <h2 id="steps-title" tabIndex={-1} className={`${heading} mb-2 mt-4 md:mt-5`}>{o.question || t('Pick your roles')}</h2>
          <p className="mb-3.5 text-[15px] leading-normal text-ink-soft"><Trans t={t}>Pick any, or none. Each one is a role in {{ server: server.name }}; change them later in <strong>Welcome and rules</strong>.</Trans></p>
          <RoleChoices roles={o.roles} picked={picked} onToggle={(id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))} />
        </>
      )}
      {step === 'channels' && (
        <>
          <h2 id="steps-title" tabIndex={-1} className={`${heading} mb-2 mt-4 md:mt-5`}>{t('Channels to start in')}</h2>
          <p className="mb-3.5 text-[15px] leading-normal text-ink-soft">{t('Every channel is in the list; these are good places to begin.')}</p>
          <StartChannels serverId={serverId} channels={o.channels} onOpen={(id) => void finish(id)} />
        </>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </>
  )
  const progress = (
    <div className="flex items-center gap-3">
      <div aria-hidden="true" className="flex gap-1.5">
        {steps.map((s, i) => <span key={s} className={`h-2 rounded-full ${i === at ? 'w-6' : 'w-2'} ${i <= at ? 'bg-accent' : 'bg-track'}`} />)}
      </div>
      <span className="flex-1" />
      <span className="text-[13px] text-muted">{t('Step {{step}} of {{total}}', { step: at + 1, total: steps.length })}</span>
      <button onClick={() => void finish()} aria-label={t('Finish later')} title={t('Finish later: Welcome and rules is in the server menu')}
        className="flex h-10 w-10 items-center justify-center rounded-pill text-muted hover:bg-hover">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
  )
  const buttons = (
    <div className="flex items-center gap-2">
      {at > 0 && <button onClick={() => setAt(at - 1)} className="h-[50px] rounded-10 border border-edge px-[18px] text-[15px] font-semibold hover:bg-hover md:h-11">{t('Back')}</button>}
      <span className="flex-1" />
      {step === 'roles' && <button onClick={() => void next(true)} disabled={busy} className="h-[50px] px-3.5 text-[15px] font-semibold text-accent md:h-11">{t('Skip')}</button>}
      <button onClick={() => void next()} disabled={busy || (mustAccept && !accepted)}
        className="h-[50px] rounded-10 bg-accent px-[22px] text-[15px] font-semibold text-on-accent hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50 md:h-11">
        {busy ? t('One moment…') : nextLabel}
      </button>
    </div>
  )

  if (!desktop) {
    return (
      // Escape does not close the steps (Finish later does): the page's layer, Tab kept inside, and nothing else (lib/overlays)
      <Scrim onClose={null} className="fixed inset-0 z-50 animate-scrim">
        <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="steps-title" className="absolute inset-0 flex flex-col bg-paper pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
          <div className="shrink-0 border-b border-line py-2.5 pl-4 pr-2">{progress}</div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{body}</div>
          <div className="shrink-0 border-t border-line px-4 pb-4 pt-3">{buttons}</div>
        </div>
      </Scrim>
    )
  }
  return (
    <Scrim onClose={null} className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 animate-scrim">
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="steps-title"
        className="flex max-h-[calc(100vh-2rem)] w-full max-w-[560px] flex-col rounded-20 bg-surface px-8 pb-6 pt-7 shadow-lift-2 animate-dialog">
        {progress}
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1">{body}</div>
        <div className="mt-5">{buttons}</div>
      </div>
    </Scrim>
  )
}

/** The roles people pick (3.52, 3.54): press one to pick it or drop it. */
export function RoleChoices({ roles, picked, onToggle, busy }: { roles: { id: string; name: string; color: string | null }[]; picked: string[]; onToggle: (id: string) => void; busy?: boolean }) {
  const { t } = useTranslation()
  return (
    <div role="group" aria-label={t('Roles to pick')} className="grid gap-2.5 sm:grid-cols-2">
      {roles.map((r) => {
        const on = picked.includes(r.id)
        return (
          <button key={r.id} aria-pressed={on} disabled={busy} onClick={() => onToggle(r.id)}
            className={`flex min-h-14 items-center gap-2.5 rounded-xl px-3.5 py-2 text-left text-[15px] font-semibold ${on ? 'border-2 border-accent bg-accent-soft' : 'border border-edge bg-surface hover:bg-hover'}`}>
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: r.color ?? 'rgb(var(--muted))' }} aria-hidden="true" />
            <span className="min-w-0 flex-1">{r.name}</span>
            {on && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="text-accent" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
          </button>
        )
      })}
    </div>
  )
}

export function StartChannels({ channels, onOpen }: { serverId: string; channels: { id: string; name: string; topic: string | null }[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation()
  return (
    <ul className="space-y-2">
      {channels.map((c, i) => (
        <li key={c.id}>
          <button onClick={() => onOpen(c.id)} className="flex min-h-[60px] w-full items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-left hover:bg-hover">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-sidebar text-lg font-bold text-ink-soft" aria-hidden="true">#</span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{c.name}</span>
              {c.topic && <span className="block truncate text-[13px] text-muted">{c.topic}</span>}
            </span>
            {i === 0 && <span className="text-[11px] font-bold uppercase tracking-[.06em] text-accent">{t('First')}</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}
