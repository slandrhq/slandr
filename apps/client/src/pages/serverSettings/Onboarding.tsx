import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { BoneForm, Bones } from '../../components/ui/Bones'

import { Link } from 'react-router-dom'
import { RULES_MAX_LENGTH, START_CHANNELS_MAX, WELCOME_MAX_LENGTH, canBePicked, type Onboarding, type OnboardingMe } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { useOnboardingStore } from '../../stores/onboardingStore'
import { useServerStore } from '../../stores/serverStore'
import { Checkbox } from '../../components/ui/Checkbox'
import { Document } from '../../components/ui/Document'
import { inputClass } from '../../components/ui/Modal'
import { PageHeader, SaveBar } from '../../components/layout/SettingsPage'
import { Select } from '../../components/ui/Select'
import { Switch } from '../../components/ui/Switch'
import { Textarea } from '../../components/ui/Textarea'

interface RoleRow { id: string; name: string; color: string | null; permissions: string; position: number; pickable: boolean; isEveryone: boolean }
interface Draft { enabled: boolean; welcome: string; rules: string; rulesRequired: boolean; question: string; startChannelIds: string[] }

const draftOf = (o: Onboarding): Draft => ({ enabled: o.enabled, welcome: o.welcome, rules: o.rules, rulesRequired: o.rulesRequired, question: o.question, startChannelIds: o.startChannelIds })
const area = 'w-full resize-none rounded-xl border border-edge bg-surface p-3.5 font-mono text-[13.5px] leading-relaxed text-ink outline-none focus:border-accent'

/**
 * Onboarding (4.11, 4.12): what people see when they join. With Manage
 * server. Which roles people can pick is each role's own setting, switched
 * here too.
 */
export function ServerOnboardingPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const [saved, setSaved] = useState<Onboarding | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [roles, setRoles] = useState<RoleRow[]>([])
  const [tell, setTell] = useState(false)
  const [again, setAgain] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [roleError, setRoleError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const channels = useServerStore((s) => s.channels[serverId])
  const loadChannels = useServerStore((s) => s.loadChannels)
  useEffect(() => { if (!channels) inBackground(loadChannels(serverId)) }, [channels, serverId, loadChannels])

  const loadRoles = useCallback(() => {
    api.get<{ roles: RoleRow[] }>(`/api/servers/${serverId}/roles`).then((r) => setRoles(r.roles.filter((x) => !x.isEveryone))).catch(() => undefined)
  }, [serverId])
  useEffect(() => {
    api.get<{ onboarding: Onboarding }>(`/api/servers/${serverId}/onboarding`)
      .then(({ onboarding }) => { setSaved(onboarding); setDraft(draftOf(onboarding)) })
      .catch(() => setError(t('Couldn’t load onboarding.')))
    loadRoles()
  }, [serverId, loadRoles, t])

  // The header is known before the answer is: drawn at once, it does not move when the form comes (0.9.13).
  // Under 768 px a server with onboarding on gains its link under the sentence then (56 px): whether it is on is the answer.
  if (!saved || !draft) return error ? <p className="text-sm text-muted">{error}</p> : (
    <div>
      <PageHeader title={t('Onboarding')} sub={t('What people see when they join {{server}}: a welcome, the rules, roles to pick and channels to start in.', { server: serverName })} />
      <Bones label={t('Loading onboarding')}><BoneForm /></Bones>
    </div>
  )
  const change = (c: Partial<Draft>) => { setDraft({ ...draft, ...c }); setDone(false) }
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(saved))
  const rulesChanged = draft.rules !== saved.rules
  const canAskAgain = draft.rulesRequired && !!draft.rules.trim()

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await api.put<{ onboarding: Onboarding; me: OnboardingMe }>(`/api/servers/${serverId}/onboarding`, {
        ...draft, letEveryoneKnow: tell || again, acceptAgain: again && canAskAgain, ...((tell || again) && note.trim() && { changeNote: note.trim() }),
      })
      setSaved(res.onboarding)
      setDraft(draftOf(res.onboarding))
      useOnboardingStore.getState().set(serverId, res)
      setTell(false); setAgain(false); setNote(''); setDone(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Couldn’t save.'))
    } finally {
      setBusy(false)
    }
  }
  const setPickable = async (role: RoleRow, pickable: boolean) => {
    setRoleError('')
    setRoles((rs) => rs.map((r) => (r.id === role.id ? { ...r, pickable } : r)))
    try {
      await api.patch(`/api/servers/${serverId}/roles/${role.id}`, { pickable })
    } catch (err) {
      setRoleError(err instanceof ApiError ? err.message : t('Couldn’t change that role.'))
      loadRoles()
    }
  }

  const textChannels = (channels ?? []).filter((c) => c.type === 'text')
  const chosen = draft.startChannelIds.map((id) => textChannels.find((c) => c.id === id)).filter((c) => !!c)
  const addable = textChannels.filter((c) => !draft.startChannelIds.includes(c.id))
  const move = (i: number, by: number) => {
    const ids = [...draft.startChannelIds]
    ;[ids[i], ids[i + by]] = [ids[i + by], ids[i]]
    change({ startChannelIds: ids })
  }

  return (
    <div className="flow-2">
      <PageHeader title={t('Onboarding')} sub={t('What people see when they join {{server}}: a welcome, the rules, roles to pick and channels to start in.', { server: serverName })}
        action={saved.enabled && <Link to={`/servers/${serverId}/welcome`} className="inline-flex h-11 items-center rounded-pill border border-edge px-4 text-sm font-semibold text-ink no-underline hover:bg-hover">{t('See Welcome and rules')}</Link>} />

      <section className="mb-7 flex items-center gap-4 rounded-14 border border-line bg-surface px-5 py-4">
        <div className="flex-1">
          <h2 id="onb-enabled" className="text-base font-semibold">{t('Show it to people who join')}</h2>
          <p className="mt-0.5 text-sm text-muted"><Trans t={t}>Steps with nothing set up are left out. Everyone can open it again from the server menu: <strong>Welcome and rules</strong>.</Trans></p>
        </div>
        <Switch labelledBy="onb-enabled" on={draft.enabled} onChange={(enabled) => change({ enabled })} />
      </section>

      <section className="mb-7">
        <label htmlFor="onb-welcome" className="mb-1 block font-display text-[22px] font-semibold">{t('Welcome')}</label>
        <p className="mb-2.5 text-sm text-muted">{t('A few lines at the start. Markdown works.')}</p>
        <Textarea id="onb-welcome" rows={3} value={draft.welcome} maxLength={WELCOME_MAX_LENGTH} onChange={(e) => change({ welcome: e.target.value })}
          placeholder={t('Welcome to **{{server}}**!', { server: serverName })} className={`${area} max-h-[min(50vh,26rem)]`} />
      </section>

      <section className="mb-7">
        <label htmlFor="onb-rules" className="mb-1 block font-display text-[22px] font-semibold">{t('Rules')}</label>
        <p className="mb-2.5 text-sm text-muted">{t('Shown as a step on joining, and in Welcome and rules.')}</p>
        <div className="grid gap-4 md:grid-cols-2">
          <textarea id="onb-rules" rows={8} value={draft.rules} maxLength={RULES_MAX_LENGTH} onChange={(e) => change({ rules: e.target.value })}
            placeholder={t('1. **Be kind.**\n2. Credit other people’s work.')} className={area} />
          <div aria-label={t('Preview of the rules')} className="max-h-[260px] min-h-[120px] overflow-y-auto rounded-xl border border-line bg-surface px-4 py-3">
            {draft.rules.trim() ? <Document source={draft.rules} headingBase={3} className="!text-[15px]" /> : <p className="text-sm text-muted">{t('The rules show here as everyone will see them.')}</p>}
          </div>
        </div>
        <div className="mt-4 flex items-center gap-4 rounded-14 border border-line bg-surface px-5 py-3.5">
          <div className="flex-1">
            <h3 id="onb-required" className="text-[15px] font-semibold">{t('New members accept the rules')}</h3>
            <p className="mt-0.5 text-[13px] text-muted">{t('Until they do, they can read but not post, react or attach files in {{server}}. Members already here when you turn it on aren’t asked.', { server: serverName })}</p>
          </div>
          <Switch labelledBy="onb-required" on={draft.rulesRequired} onChange={(rulesRequired) => change({ rulesRequired })} />
        </div>
      </section>

      <section className="mb-7">
        <h2 className="mb-1 font-display text-[22px] font-semibold">{t('Roles people pick')}</h2>
        <p className="mb-3 text-sm text-muted">{t('People pick any of these when they join, and change them later in Welcome and rules. A role with moderation or management permissions can’t be picked.')}</p>
        <label htmlFor="onb-question" className="mb-1.5 block text-[13px] font-semibold text-ink-soft">{t('The question they’re asked')}</label>
        <input id="onb-question" value={draft.question} maxLength={100} onChange={(e) => change({ question: e.target.value })} placeholder={t('What do you work with?')} className={`${inputClass} mb-3.5`} />
        {roles.length === 0 ? <p className="text-sm text-muted"><Trans t={t}>No roles yet. Make some in <strong>Roles</strong>.</Trans></p> : (
          <ul className="overflow-hidden rounded-14 border border-line bg-surface">
            {roles.map((r, i) => {
              const allowed = canBePicked(r.permissions)
              return (
                <li key={r.id} className={`flex items-center gap-3.5 px-4 py-3 ${i ? 'border-t border-line' : ''}`}>
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: r.color ?? 'rgb(var(--muted))' }} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span id={`pick-${r.id}`} className={`block break-words text-[15px] font-semibold ${allowed ? '' : 'text-muted'}`}>{r.name}</span>
                    {!allowed && <span className="block text-[13px] text-muted">{t('Can’t be picked: it moderates or manages.')}</span>}
                  </span>
                  <Switch labelledBy={`pick-${r.id}`} on={r.pickable && allowed} disabled={!allowed} onChange={(on) => void setPickable(r, on)} />
                </li>
              )
            })}
          </ul>
        )}
        {roleError && <p role="alert" className="mt-2 text-sm text-danger">{roleError}</p>}
      </section>

      <section className="mb-7">
        <h2 className="mb-1 font-display text-[22px] font-semibold">{t('Channels to start in')}</h2>
        <p className="mb-3 text-sm text-muted">{t('Suggested in the last step, in this order. The first opens when they’re done. Up to {{max}}.', { max: START_CHANNELS_MAX })}</p>
        {chosen.length > 0 && (
          <ul className="mb-3 overflow-hidden rounded-14 border border-line bg-surface">
            {chosen.map((c, i) => (
              <li key={c.id} className={`flex items-center gap-2 py-2.5 pl-4 pr-2 ${i ? 'border-t border-line' : ''}`}>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold"># {c.name}{i === 0 && <span className="ml-2 text-[11px] font-bold uppercase tracking-[.06em] text-accent">{t('opens first')}</span>}</span>
                  {c.topic && <span className="block truncate text-[13px] text-muted">{c.topic}</span>}
                </span>
                <button aria-label={t('Move {{channel}} up', { channel: `#${c.name}` })} disabled={i === 0} onClick={() => move(i, -1)} className="flex h-9 w-9 items-center justify-center rounded-pill text-muted hover:bg-hover disabled:opacity-30">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
                </button>
                <button aria-label={t('Move {{channel}} down', { channel: `#${c.name}` })} disabled={i === chosen.length - 1} onClick={() => move(i, 1)} className="flex h-9 w-9 items-center justify-center rounded-pill text-muted hover:bg-hover disabled:opacity-30">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                </button>
                <button aria-label={t('Remove {{name}}', { name: `#${c.name}` })} onClick={() => change({ startChannelIds: draft.startChannelIds.filter((id) => id !== c.id) })} className="flex h-9 w-9 items-center justify-center rounded-pill text-muted hover:bg-hover">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              </li>
            ))}
          </ul>
        )}
        {draft.startChannelIds.length < START_CHANNELS_MAX && addable.length > 0 && (
          <Select label={t('Add a channel to start in')} placeholder={t('Add a channel…')} value="" onChange={(id) => change({ startChannelIds: [...draft.startChannelIds, id] })}
            options={addable.map((c) => ({ value: c.id, label: `#${c.name}` }))} />
        )}
        <p className="mt-2 text-[13px] text-muted">{t('Each channel’s description comes from its settings.')}</p>
      </section>

      <SaveBar dirty={changed} busy={busy} saved={done} error={error || undefined} onSave={() => void save()}
        onUndo={() => { setDraft(draftOf(saved)); setTell(false); setAgain(false); setError('') }}>
        {rulesChanged && saved.rules.trim() && (
          <div className="flex flex-col gap-2.5">
            <div className="text-[13px] font-semibold text-ink-soft">{t('You changed the rules')}</div>
            <Checkbox id="onb-tell" checked={tell || again} disabled={again} onChange={setTell} hint={t('A dot on {{server}} and on Welcome and rules until members have read them.', { server: serverName })}>
              <strong>{t('Let everyone know')}</strong>
            </Checkbox>
            {canAskAgain && (
              <Checkbox id="onb-again" checked={again} onChange={setAgain} hint={t('Until they accept, members can read but not post here.')}>
                <strong>{t('Ask everyone to accept them again')}</strong>
              </Checkbox>
            )}
            {(tell || again) && <input aria-label={t('What changed')} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder={t('What changed, in a line')} className="box-border h-11 w-full rounded-10 border border-edge bg-surface px-4 text-[15px] text-ink outline-none focus:border-accent" />}
          </div>
        )}
      </SaveBar>
    </div>
  )
}
