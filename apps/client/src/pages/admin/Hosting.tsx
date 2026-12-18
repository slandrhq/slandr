import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import {
  EARNED_CONDITION_KEYS, HOST_REPLY_MAX, tk, type AskWho, type EarnedConditionKey, type EarnedConditions, type HostRequestView, type HostingAdminView, type HostingPreview,
} from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Switch } from '../../components/ui/Switch'
import { CheckboxInput } from '../../components/ui/Checkbox'
import { choiceGroup, choiceOption, ChoiceDot, radioKeys } from '../../components/ui/Choice'
import { Modal, primaryButton, reachPill, reachPillEdged, secondaryButton } from '../../components/ui/Modal'
import { Avatar } from '../../components/ui/Avatar'
import { EmptyState } from '../../components/ui/EmptyState'
import { Textarea } from '../../components/ui/Textarea'
import { showUndo } from '../../components/badges/UndoToast'
import { api, ApiError } from '../../lib/api'
import { useDesktop } from '../../lib/media'
import { andList, labelList } from '../../lib/clock'
import { timeAgo, useMinute } from '../../lib/time'
import { conditionLabel, conditionsInWords, dayWord, factLines } from '../../lib/hosting'
import { useHostingStore } from '../../stores/hostingStore'
import { useInstanceStore } from '../../stores/instanceStore'

const tabClass = (on: boolean) => `flex h-11 shrink-0 items-center gap-2 border-b-2 px-3.5 text-[15px] font-semibold ${on ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`
const stepButton = 'flex h-11 w-11 items-center justify-center rounded-10 border border-edge hover:bg-hover disabled:opacity-40 md:h-9 md:w-9'
const box = 'mt-3.5 rounded-14 border border-line bg-surface px-4 py-1'
const setRow = 'flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-2 last:border-b-0'

const MinusIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
const PlusIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
const Tick = ({ ok }: { ok: boolean }) => ok
  ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-ok"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="shrink-0 text-muted"><circle cx="12" cy="12" r="8.5" /></svg>

/** Two 36 px squares around a number (as Access's server slots). */
function Stepper({ label, value, min, max, unit, disabled, onChange }: { label: string; value: number; min: number; max: number; unit?: string; disabled?: boolean; onChange: (n: number) => void }) {
  const { t } = useTranslation('admin')
  return (
    <div className="flex items-center gap-2.5">
      <button type="button" aria-label={t('Fewer: {{setting}}', { setting: label })} disabled={disabled || value <= min} onClick={() => onChange(value - 1)} className={stepButton}><MinusIcon /></button>
      <span aria-live="polite" aria-label={t('{{setting}}: {{value}}', { setting: label, value })} className="min-w-8 text-center text-base font-semibold">{value}</span>
      <button type="button" aria-label={t('More: {{setting}}', { setting: label })} disabled={disabled || value >= max} onClick={() => onChange(value + 1)} className={stepButton}><PlusIcon /></button>
      {unit && <span className="text-sm text-muted">{unit}</span>}
    </div>
  )
}

/** A number of days typed into the line it belongs to; saved when it's left or Enter is pressed. */
function DaysField({ label, value, disabled, onSave }: { label: string; value: number; disabled?: boolean; onSave: (n: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const save = () => {
    const n = Math.round(Number(text))
    if (!Number.isFinite(n) || n < 1 || n > 3650) { setText(String(value)); return }
    if (n !== value) onSave(n)
  }
  return (
    <input type="number" inputMode="numeric" min={1} max={3650} aria-label={label} value={text} disabled={disabled}
      onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      className="mx-1 box-border inline-block h-11 w-[68px] rounded-10 border border-edge bg-surface px-2 text-center text-[15px] font-semibold text-ink outline-none focus:border-accent disabled:opacity-60 md:h-9 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" />
  )
}

/** One of the four ways: its name and what it does, the switch, and its settings under it while it's on. */
function Way({ title, body, on, dim, disabled, onToggle, children }: { title: string; body: ReactNode; on: boolean; dim?: boolean; disabled?: boolean; onToggle: (on: boolean) => void; children?: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="border-b border-line py-5 last-of-type:border-b-0">
      <div className={`flex items-start gap-6 ${dim ? 'opacity-55' : ''}`}>
        <div className="min-w-0 flex-1">
          <h2 id={id} className="text-base font-semibold">{title}</h2>
          <p className="mt-0.5 max-w-[600px] text-sm leading-normal text-muted">{body}</p>
        </div>
        <Switch labelledBy={id} on={on} disabled={disabled} onChange={onToggle} />
      </div>
      {on && children && <div className={dim ? 'opacity-55' : ''}>{children}</div>}
    </section>
  )
}

const HOSTING_NO_CONDITION: Record<EarnedConditionKey, string | null> = { age: null, email: null, twoStep: null, clean: tk('In any server, or by an instance Admin.'), member: null }

/**
 * The conditions a way checks, each ticked or not with its number of days in the line (Earned automatically's, and
 * who may ask to host when that's "only people who meet conditions": the same kinds, each its own list and values).
 */
function ConditionsEditor({ conditions, heading, emailEnabled, name, disabled, onChange, children }: {
  conditions: EarnedConditions; heading: string; emailEnabled: boolean; name: string; disabled: boolean
  onChange: (key: EarnedConditionKey, change: Partial<EarnedConditions[EarnedConditionKey]>) => void; children?: ReactNode
}) {
  const { t } = useTranslation('admin')
  return (
    <>
      <p className="mb-0.5 mt-2.5 text-[13px] font-semibold text-muted">{heading}</p>
      {EARNED_CONDITION_KEYS.filter((k) => k !== 'email' || emailEnabled).map((key) => {
        const c = conditions[key]
        const days = 'days' in c ? c.days : null
        const label = conditionLabel(key, days)
        const save = (n: number) => onChange(key, { days: n } as never)
        return (
          <div key={key} className="flex min-h-[52px] items-start gap-3 border-b border-line py-2.5 last:border-b-0">
            <CheckboxInput aria-label={label} checked={c.on} disabled={disabled} onChange={(e) => onChange(key, { on: e.target.checked })} className="mt-[13px] md:mt-2" />
            <div className="min-w-0 flex-1 text-[15px] leading-[2.4]">
              {/* The number of days typed in its place in the sentence: each condition's whole sentence, the field inside it
                  (conditionLabel's words, which say "days" for any number: English one form, the translations their own) */}
              {days === null ? label
                : key === 'age' ? <Trans t={t} count={days}>Account at least <DaysField label={label} value={days} disabled={disabled} onSave={save} /> days old</Trans>
                : key === 'clean' ? <Trans t={t} count={days}>No ban, timeout or held message removed in the last <DaysField label={label} value={days} disabled={disabled} onSave={save} /> days</Trans>
                : key === 'member' ? <Trans t={t} count={days}>A member of a server for at least <DaysField label={label} value={days} disabled={disabled} onSave={save} /> days</Trans>
                // A condition newer than this app: its words, then the field
                : <>{label}<DaysField label={label} value={days} disabled={disabled} onSave={save} /></>}
              {HOSTING_NO_CONDITION[key] && <span className="block text-[13px] leading-snug text-muted">{t(HOSTING_NO_CONDITION[key])}</span>}
              {key === 'member' && <span className="block text-[13px] leading-snug text-muted">{t('Any server on {{instance}}.', { instance: name })}</span>}
            </div>
          </div>
        )
      })}
      {children}
    </>
  )
}

/** The four ways (How people become Hosts; Ways on a phone). */
function Ways({ view, name }: { view: HostingAdminView; name: string }) {
  const { t } = useTranslation('admin')
  const save = useHostingStore((s) => s.save)
  const desktop = useDesktop()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Turning Earned on, saving looser conditions while it's on, or turning New accounts on: who it reaches now, first
  const [confirm, setConfirm] = useState<null | { way: 'earned' | 'everyone'; preview: HostingPreview; conditions?: EarnedConditions }>(null)
  // A typed number put back when its confirm is cancelled
  const [earnedKey, setEarnedKey] = useState(0)
  // Who can ask with conditions: how many Users meet them now
  const [askCount, setAskCount] = useState<number | null>(null)
  const [conditionsOpen, setConditionsOpen] = useState(false)
  const s = view.settings
  const can = view.canChangeWays
  const run = async (changes: Parameters<typeof save>[0]) => {
    setBusy(true)
    setError('')
    try {
      return await save(changes)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save.'))
      return null
    } finally {
      setBusy(false)
    }
  }
  // Turning Earned or New accounts on says first who it reaches now
  const ask = async (way: 'earned' | 'everyone') => {
    setError('')
    try {
      const preview = await api.post<HostingPreview>('/api/instance/hosting/preview', way === 'earned' ? { way, conditions: s.earned.conditions } : { way })
      setConfirm({ way, preview })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not ask who it reaches.'))
    }
  }
  // While Earned is on, conditions that would make anyone a Host now (looser ones) say who first, as turning it on does
  const setCondition = async (key: EarnedConditionKey, change: Partial<EarnedConditions[EarnedConditionKey]>) => {
    const conditions = { ...s.earned.conditions, [key]: { ...s.earned.conditions[key], ...change } } as EarnedConditions
    if (!s.earned.on) { void run({ earned: { conditions } }); return }
    setError('')
    try {
      const preview = await api.post<HostingPreview>('/api/instance/hosting/preview', { way: 'earned', conditions })
      if (preview.count > 0) setConfirm({ way: 'earned', preview, conditions })
      else void run({ earned: { conditions } })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not ask who it reaches.'))
    }
  }
  const askWho = s.ask.who
  const askConditionsKey = JSON.stringify(s.ask.conditions)
  useEffect(() => {
    if (!s.ask.on || askWho !== 'conditions' || !can) { setAskCount(null); return }
    let live = true
    api.post<HostingPreview>('/api/instance/hosting/preview', { way: 'ask', conditions: JSON.parse(askConditionsKey) as EarnedConditions })
      .then((p) => { if (live) setAskCount(p.count) }).catch(() => { if (live) setAskCount(null) })
    return () => { live = false }
  }, [s.ask.on, askWho, askConditionsKey, can])
  const setAskCondition = (key: EarnedConditionKey, change: Partial<EarnedConditions[EarnedConditionKey]>) =>
    void run({ ask: { conditions: { ...s.ask.conditions, [key]: { ...s.ask.conditions[key], ...change } } as EarnedConditions } })
  const whoOption = (value: AskWho, title: string) => (
    <button key={value} type="button" role="radio" aria-checked={askWho === value} disabled={!can || busy} onClick={() => { if (askWho !== value) void run({ ask: { who: value } }) }}
      className={`${choiceOption(askWho === value)} md:px-4 disabled:opacity-60`}>
      <ChoiceDot on={askWho === value} />{title}
    </button>
  )
  const ticked = EARNED_CONDITION_KEYS.filter((k) => s.earned.conditions[k].on && (k !== 'email' || view.emailEnabled)).length
  const b = view.byHow
  const byAdmin = b.admin + b.adminInvite
  // How many Hosts, and how they became Hosts: each way's count a phrase of its own, listed as the language lists them.
  // (English said "Hosts" for any number in the list's sentence, "1 Hosts on …": now "1 Host on …")
  const summary = s.everyone.on || view.hosts === byAdmin
    ? (view.hosts && view.hosts === byAdmin
      ? t('{{count}} Hosts on {{instance}}, every one made by an Admin: with a host invite, or by changing their rank on Users.', { count: view.hosts, instance: name, defaultValue_one: '{{count}} Host on {{instance}}, made by an Admin: with a host invite, or by changing their rank on Users.' })
      : t('{{count}} Hosts on {{instance}}.', { count: view.hosts, instance: name, defaultValue_one: '{{count}} Host on {{instance}}.' }))
    : t('{{count}} Hosts on {{instance}}: {{ways}}. Each shows how on Users.', {
      count: view.hosts, instance: name, defaultValue_one: '{{count}} Host on {{instance}}: {{ways}}. Each shows how on Users.',
      ways: labelList([
        byAdmin && t('{{count}} made by an Admin', { count: byAdmin }), b.earned && t('{{count}} earned', { count: b.earned }),
        b.hostInvite && t('{{count}} by a Host’s invite', { count: b.hostInvite }), b.request && t('{{count}} by asking', { count: b.request }),
        b.newAccount && t('{{count}} at sign-up', { count: b.newAccount }),
      ].filter(Boolean) as string[]),
    })

  return (
    <>
      <p className="mt-4 text-sm leading-normal text-ink-soft">{summary}</p>
      {!can && <p className="mt-2 text-sm text-muted">{t('Changing these needs Manage access.')}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {s.everyone.on && (
        <div className="mt-3.5 flex gap-2.5 rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-ink">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="mt-px shrink-0 text-accent-ink"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.01" /></svg>
          <span><Trans t={t} count={view.users} tOptions={{ defaultValue_one: '<0>New accounts start as Hosts is on.</0> Everyone who signs up from now on can host servers, so the three ways above it only matter for the {{count}} User who signed up before. They stay as they were set, for the day you turn it off.' }}><strong className="font-semibold">New accounts start as Hosts is on.</strong> Everyone who signs up from now on can host servers, so the three ways above it only matter for the {{ count: view.users }} Users who signed up before. They stay as they were set, for the day you turn it off.</Trans></span>
        </div>
      )}
      <div className="mt-1">
        <Way title={t('Ask to host')} on={s.ask.on} dim={s.everyone.on} disabled={!can || busy} onToggle={(on) => void run({ ask: { on } })}
          body={desktop ? t('Users get “Ask to host a server” where they would make one, and in Profile, with a short note. You approve or decline from Requests, with a reply if you like; they’re told either way.') : t('Users ask, with a note; you answer from Requests.')}>
          <div className={box}>
            <div className={setRow}>
              <div className="min-w-0 flex-1 basis-56">
                <div className="text-[15px] font-semibold">{desktop ? t('After a decline, they can ask again in') : t('Wait after a decline')}</div>
                {desktop && <div className="text-[13px] leading-snug text-muted">{t('One open request per person. Withdrawing one doesn’t make them wait.')}</div>}
              </div>
              {/* (English said "1 days" beside the number: now "1 day") */}
              <Stepper label={t('Days to wait after a decline')} value={s.ask.waitDays} min={0} max={365} unit={t('days', { count: s.ask.waitDays, defaultValue_one: 'day' })} disabled={!can || busy} onChange={(waitDays) => void run({ ask: { waitDays } })} />
            </div>
            {/* Who can ask (changed after the build, 2026-10-27): anyone, or only people who meet conditions you pick */}
            <div className={`${setRow} py-3`}>
              <div className="min-w-0 flex-1 basis-56">
                <div id="hosting-ask-who" className="text-[15px] font-semibold">{t('Who can ask')}</div>
                {desktop && <div className="text-[13px] leading-snug text-muted">{t('Anyone, or only people who meet conditions you pick: their own, so asking can open before Earned would.')}</div>}
              </div>
              <div role="radiogroup" aria-labelledby="hosting-ask-who" onKeyDown={radioKeys} className={`${choiceGroup} md:inline-flex`}>
                {whoOption('anyone', t('Anyone'))}
                {whoOption('conditions', t('Who meets conditions'))}
              </div>
            </div>
            {askWho === 'conditions' && (
              <div className="border-b border-line">
                <ConditionsEditor conditions={s.ask.conditions} heading={t('A User can ask once every ticked one holds')} emailEnabled={view.emailEnabled} name={name} disabled={!can || busy} onChange={setAskCondition}>
                  <p className="border-t border-line py-2.5 text-[13px] leading-normal text-muted">
                    {/* Whole sentences side by side */}
                    {[
                      t('Someone who doesn’t meet them yet sees what’s left in Profile, where the button would be.'),
                      askCount !== null && t('{{count}} Users meet them now.', { count: askCount, defaultValue_one: '{{count}} User meets them now.' }),
                      t('An Admin still answers every request.'),
                    ].filter(Boolean).join(' ')}
                  </p>
                </ConditionsEditor>
              </div>
            )}
            {desktop && <div className={setRow}>
              <div className="min-w-0 flex-1 basis-56">
                <div className="text-[15px] font-semibold">{t('Who answers')}</div>
                <div className="text-[13px] leading-snug text-muted">{t('Anyone with Manage users: {{count}} people on {{instance}}. Each answer is in the Audit log.', { count: view.answerers, instance: name, defaultValue_one: 'Anyone with Manage users: {{count}} person on {{instance}}. Each answer is in the Audit log.' })}</div>
              </div>
              <Link to="/admin/hosting?tab=requests" className="inline-flex h-11 items-center text-sm font-semibold text-accent no-underline md:h-auto">{t('Requests')}</Link>
            </div>}
          </div>
        </Way>
        <Way title={t('Hosts invite Hosts')} on={s.invite.on} dim={s.everyone.on} disabled={!can || busy} onToggle={(on) => void run({ invite: { on } })}
          body={desktop ? t('Hosts get “Let them host servers” when they invite people, up to a number each month. Admins with Make host invites aren’t limited.') : t('Hosts can make host invites, up to a number each month.')}>
          <div className={box}>
            <div className={setRow}>
              <div className="min-w-0 flex-1 basis-56">
                <div className="text-[15px] font-semibold">{desktop ? t('Host invites each month, for each Host') : t('Each month')}</div>
                {desktop && <div className="text-[13px] leading-snug text-muted">{t('Each host invite is for one person and counts when it’s made; one that expires, is revoked or goes with its server unused is given back. The count starts again on the 1st.')}</div>}
              </div>
              <Stepper label={t('Host invites each month')} value={s.invite.perMonth} min={1} max={50} disabled={!can || busy} onChange={(perMonth) => void run({ invite: { perMonth } })} />
            </div>
            <label className={`${setRow} cursor-pointer items-start py-3`}>
              <CheckboxInput checked={s.invite.oneGeneration} disabled={!can || busy} onChange={(e) => void run({ invite: { oneGeneration: e.target.checked } })} className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold">{t('One generation only')}</span>
                {desktop && <span className="block text-[13px] leading-snug text-muted">{t('A Host made by another Host’s invite can’t make host invites. Hosts made by an Admin, by asking or earned can.')}</span>}
              </span>
            </label>
          </div>
        </Way>
        <Way title={t('Earned automatically')} on={s.earned.on} dim={s.everyone.on} disabled={!can || busy}
          onToggle={(on) => { if (on) void ask('earned'); else void run({ earned: { on: false } }) }}
          body={desktop || conditionsOpen ? t('A User becomes a Host by themselves once they meet the conditions you pick, and is told. Users see what’s left in Profile.')
            : <Trans t={t} count={ticked} tOptions={{ defaultValue_one: 'Users become Hosts by themselves once they meet {{count}} condition. <3>Change</3>' }}>Users become Hosts by themselves once they meet {{ count: ticked }} conditions. <button type="button" onClick={() => setConditionsOpen(true)} className="font-semibold text-accent">Change</button></Trans>}>
          {(desktop || conditionsOpen) && (
            <div className={box}>
              <ConditionsEditor key={earnedKey} conditions={s.earned.conditions} heading={t('A User becomes a Host once every ticked one holds')} emailEnabled={view.emailEnabled} name={name} disabled={!can || busy}
                onChange={(key, change) => void setCondition(key, change)} />
              <p className="border-t border-line py-2.5 text-[13px] leading-normal text-muted">
                {/* Whole sentences side by side. (English said "1 person has become Hosts this way": now "become a Host") */}
                {[
                  t('Checked once a day, and when someone tries to make a server.'),
                  view.earnedCount > 0 && t('{{count}} people have become Hosts this way.', { count: view.earnedCount, defaultValue_one: '{{count}} person has become a Host this way.' }),
                  t('Once a Host, they stay one until an Admin changes it.'),
                ].filter(Boolean).join(' ')}
              </p>
            </div>
          )}
        </Way>
        <Way title={t('New accounts start as Hosts')} on={s.everyone.on} disabled={!can || busy}
          onToggle={(on) => { if (on) void ask('everyone'); else void run({ everyone: { on: false } }) }}
          body={t('For a small instance of friends: everyone who signs up can host servers at once. With this on, the three ways above have nobody new to reach.')} />
      </div>
      <p className="mt-1 text-[13px] text-muted"><Trans t={t}>Every Host gets the default server slots ({{ slots: view.defaultServerSlots }}), set on <Link to="/admin/access" className="font-semibold text-accent-ink">Access</Link>, unless they’re given their own number on Users.</Trans></p>
      {confirm?.way === 'earned' && (
        <EarnedConfirm preview={confirm.preview} conditions={confirm.conditions ?? s.earned.conditions} emailEnabled={view.emailEnabled} busy={busy} changing={!!confirm.conditions}
          onClose={() => { setConfirm(null); setEarnedKey((k) => k + 1) }}
          onConfirm={async () => {
            const done = await run(confirm.conditions ? { earned: { conditions: confirm.conditions } } : { earned: { on: true } })
            setConfirm(null)
            if (done?.madeHosts) showUndo(t('{{count}} people are Hosts now. Each has been told.', { count: done.madeHosts, defaultValue_one: '{{count}} person is a Host now. Each has been told.' }))
          }} />
      )}
      {confirm?.way === 'everyone' && (
        <EveryoneConfirm preview={confirm.preview} name={name} slots={view.defaultServerSlots} busy={busy} onClose={() => setConfirm(null)}
          onConfirm={async (makeUsersHosts) => {
            const done = await run({ everyone: { on: true }, makeUsersHosts })
            setConfirm(null)
            if (done?.madeHosts) showUndo(t('{{count}} Users are Hosts now.', { count: done.madeHosts, defaultValue_one: '{{count}} User is a Host now.' }))
          }} />
      )}
    </>
  )
}

/** "Fen, Cato, Jules and 33 more": the names listed as the language lists them, or a few and how many more */
const someNames = (t: ReturnType<typeof useTranslation>['t'], people: HostingPreview['people'], count: number, shown = 3) => {
  const first = people.slice(0, shown).map((p) => p.name.trim().split(/\s+/)[0])
  if (count <= shown) return andList(first)
  // (English "and 33 more" for any number: one form, the translations their own)
  return t('{{names}} and {{count}} more', { names: labelList(first), count: count - shown })
}

/** Turning Earned on, or (`changing`) saving conditions while it's on that some Users meet now: who becomes a Host at once. */
function EarnedConfirm({ preview, conditions, emailEnabled, busy, changing = false, onConfirm, onClose }: { preview: HostingPreview; conditions: EarnedConditions; emailEnabled: boolean; busy: boolean; changing?: boolean; onConfirm: () => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [all, setAll] = useState(false)
  const n = preview.count
  return (
    <Modal title={changing ? t('Save these conditions?') : t('Turn on Earned automatically?')} onClose={onClose} width={560}>
      <p className="text-[15px] leading-relaxed text-ink-soft">
        {n === 0 ? t('Nobody meets the conditions today ({{conditions}}). From now on it’s checked once a day.', { conditions: conditionsInWords(conditions, emailEnabled) })
          : changing ? t('{{count}} people meet these conditions now. They become Hosts as soon as you save, each is told on their Dashboard, and each is written in the Audit log as the instance’s own doing.', { count: n, defaultValue_one: '{{count}} person meets these conditions now. They become Hosts as soon as you save, each is told on their Dashboard, and each is written in the Audit log as the instance’s own doing.' })
          : t('{{count}} people meet the conditions today. They become Hosts as soon as you turn it on, each is told on their Dashboard, and each is written in the Audit log as the instance’s own doing.', { count: n, defaultValue_one: '{{count}} person meets the conditions today. They become Hosts as soon as you turn it on, each is told on their Dashboard, and each is written in the Audit log as the instance’s own doing.' })}
      </p>
      {n > 0 && (
        <div className="mt-4 flex gap-2.5 rounded-12 bg-selected px-4 py-3 text-sm leading-normal">
          <span>{n > 3 && !all
            ? <Trans t={t}>Among them: {{ names: someNames(t, preview.people, n) }}. <button type="button" onClick={() => setAll(true)} className="font-semibold text-accent">See all {{ total: n }}</button></Trans>
            : t('Among them: {{names}}.', { names: someNames(t, preview.people, n) })}</span>
        </div>
      )}
      {all && <ul className="mt-2 max-h-48 overflow-y-auto rounded-12 border border-line px-4 py-2 text-sm">{preview.people.map((p) => <li key={p.id} className="py-0.5">{p.name}</li>)}{n > preview.people.length && <li className="py-0.5 text-muted">{t('and {{count}} more', { count: n - preview.people.length })}</li>}</ul>}
      {n > 0 && !changing && <p className="mt-4 text-sm text-ink-soft">{t('After today it’s checked once a day.')}</p>}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" disabled={busy} onClick={() => void onConfirm()} className={primaryButton}>{n
          ? (changing ? t('Save and make {{count}} Hosts', { count: n, defaultValue_one: 'Save and make {{count}} Host' }) : t('Turn on and make {{count}} Hosts', { count: n, defaultValue_one: 'Turn on and make {{count}} Host' }))
          : changing ? t('Save') : t('Turn on')}</button>
      </div>
    </Modal>
  )
}

function EveryoneConfirm({ preview, name, slots, busy, onConfirm, onClose }: { preview: HostingPreview; name: string; slots: number; busy: boolean; onConfirm: (makeUsersHosts: boolean) => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [also, setAlso] = useState(preview.count > 0)
  const n = preview.count
  return (
    <Modal title={t('Start new accounts as Hosts?')} onClose={onClose} width={560}>
      <p className="text-[15px] leading-relaxed text-ink-soft">{t('Everyone who signs up on {{instance}} from now on can host servers, up to the default server slots ({{slots}}).', { instance: name, slots })}</p>
      {n > 0 && (
        <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-14 border border-edge px-4 py-3">
          <CheckboxInput checked={also} onChange={(e) => setAlso(e.target.checked)} className="mt-0.5" />
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold">{t('Also make the {{count}} Users here Hosts', { count: n, defaultValue_one: 'Also make the {{count}} User here Hosts' })}</span>
            <span className="block text-[13px] text-muted">{t('{{names}}. Each is written in the Audit log.', { names: someNames(t, preview.people, n, 5) })}</span>
          </span>
        </label>
      )}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" disabled={busy} onClick={() => void onConfirm(also)} className={primaryButton}>{t('Turn on')}</button>
      </div>
    </Modal>
  )
}

/** One request: who, the note, the facts, and the answer with its reply. */
function Request({ r, name, canAnswer }: { r: HostRequestView; name: string; canAnswer: boolean }) {
  const { t } = useTranslation('admin')
  const answer = useHostingStore((s) => s.answer)
  const desktop = useDesktop()
  const [replying, setReplying] = useState<null | 'approve' | 'decline'>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const first = r.user.name.trim().split(/\s+/)[0]
  const lines = factLines(r.facts)
  const go = async () => {
    if (!replying) return
    setBusy(true)
    setError('')
    try {
      await answer(r.id, replying, reply.trim())
      showUndo(replying === 'approve' ? t('{{name}} is a Host now. They’ve been told.', { name: first }) : t('{{name}}’s request declined. They’ve been told.', { name: first }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
      setBusy(false)
    }
  }
  const answers = canAnswer && !replying && (
    <div className="flex w-full gap-2.5 md:w-auto">
      <button type="button" onClick={() => setReplying('decline')} aria-label={t('Decline {{name}}’s request', { name: r.user.name })} className={`${reachPillEdged} h-9 flex-1 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover md:flex-none`}>{t('Decline')}</button>
      <button type="button" onClick={() => setReplying('approve')} aria-label={t('Approve {{name}}’s request', { name: r.user.name })} className={`${reachPill} h-9 flex-1 rounded-pill bg-accent px-3.5 text-[13px] font-semibold text-on-accent hover:opacity-90 md:flex-none`}>{t('Approve')}</button>
    </div>
  )
  const indent = desktop ? 'ml-[54px]' : ''
  return (
    <li className="border-b border-line py-4">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
        <Avatar id={r.user.id} name={r.user.name} image={r.user.image} size={40} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{r.user.name}</div>
          <div className="break-words text-[13px] text-muted">{desktop && r.user.email ? t('{{email}} · asked {{when}}', { email: r.user.email, when: timeAgo(r.createdAt) }) : t('asked {{when}}', { when: timeAgo(r.createdAt) })}</div>
        </div>
        {desktop && answers}
      </div>
      {r.note && <div className={`${indent} mt-2.5 whitespace-pre-wrap break-words rounded-r-10 border-l-[3px] border-edge bg-surface px-3.5 py-2.5 text-[15px] leading-normal`}>{r.note}</div>}
      <ul aria-label={t('What Earned automatically would check')} className={`${indent} mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1.5 text-[13px] text-ink-soft`}>
        {lines.map((l, i) => <li key={i} className="inline-flex items-center gap-1.5"><Tick ok={l.ok} /><span className="sr-only">{l.ok ? t('Holds:') : t('Doesn’t hold:')}{' '}</span>{l.text}</li>)}
      </ul>
      {!desktop && answers && <div className="mt-3.5">{answers}</div>}
      {replying && (
        <div className={`${indent} mt-3 rounded-14 border border-edge bg-surface p-3.5`}>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`reply-${r.id}`} className="text-[13px] font-semibold text-muted">{replying === 'approve' ? t('Approve with a reply') : t('Decline with a reply')}</label>
            <span className="text-[13px] text-muted">{t('optional · {{used, number}} of {{max, number}}', { used: reply.length, max: HOST_REPLY_MAX })}</span>
          </div>
          <Textarea id={`reply-${r.id}`} rows={2} maxLength={HOST_REPLY_MAX} value={reply} onChange={(e) => setReply(e.target.value)} className="mt-1.5 box-border w-full rounded-10 border border-edge bg-surface px-4 py-2.5 text-[15px] text-ink outline-none focus:border-accent" />
          <p className="mt-1.5 text-[13px] text-muted">{replying === 'decline'
            ? t('{{name}} sees it on their Dashboard and in Profile, from {{instance}}’s Admins.', { name: first, instance: name })
            : t('{{name}} sees it on their Dashboard, from {{instance}}’s Admins.', { name: first, instance: name })}</p>
          {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
          <div className="mt-3 flex flex-wrap justify-end gap-2.5">
            <button type="button" onClick={() => { setReplying(null); setReply('') }} className={`${reachPillEdged} h-9 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover`}>{t('Cancel')}</button>
            <button type="button" disabled={busy} onClick={() => void go()} className={`${reachPill} h-9 rounded-pill bg-accent px-3.5 text-[13px] font-semibold text-on-accent hover:opacity-90 disabled:opacity-50`}>{replying === 'approve' ? t('Approve: make {{name}} a Host', { name: first }) : t('Decline')}</button>
          </div>
        </div>
      )}
    </li>
  )
}

/**
 * A request that closed by itself while open: why, and when ("Closed: became a Host another way, earned, 2 days ago").
 * Each way a whole message (madeByWords' words, as it says them with nobody named).
 */
function closedWords(t: ReturnType<typeof useTranslation>['t'], r: HostRequestView) {
  const when = r.answeredAt ? timeAgo(r.answeredAt) : ''
  switch (r.closedReason) {
    case 'not-a-user': return t('Closed: their rank changed, so they’re no longer a User, {{when}}', { when })
    case null: return t('Closed: became a Host another way, before an answer, {{when}}', { when })
    case 'invite': return t('Closed: became a Host another way, by a host invite, {{when}}', { when })
    case 'request': return t('Closed: became a Host another way, by asking, {{when}}', { when })
    case 'earned': return t('Closed: became a Host another way, earned, {{when}}', { when })
    case 'new-account': return t('Closed: became a Host another way, at sign-up, {{when}}', { when })
    case 'admin': return t('Closed: became a Host another way, by an Admin, {{when}}', { when })
    // A way newer than this app: that it closed, and when
    default: return t('Closed: became a Host another way, {{when}}', { when })
  }
}

/** An answered request: who answered and when, a whole message for each answer, with the answerer's first name or without */
function answeredWords(t: ReturnType<typeof useTranslation>['t'], r: HostRequestView) {
  const when = r.answeredAt ? timeAgo(r.answeredAt) : ''
  const by = r.answeredBy?.name.trim().split(/\s+/)[0]
  if (r.status === 'approved') return by ? t('Approved by {{name}}, {{when}}', { name: by, when }) : t('Approved, {{when}}', { when })
  return by ? t('Declined by {{name}}, {{when}}', { name: by, when }) : t('Declined, {{when}}', { when })
}

function Requests({ view, name }: { view: HostingAdminView; name: string }) {
  const { t } = useTranslation('admin')
  useMinute()
  const requests = useHostingStore((s) => s.requests)
  // Whether loading failed; its words drawn here, in today's language
  const [failed, setFailed] = useState(false)
  const [shown, setShown] = useState(false)
  useEffect(() => { useHostingStore.getState().loadRequests().catch(() => setFailed(true)) }, [])
  if (!requests) return failed ? <p role="alert" className="mt-4 text-sm text-danger">{t('Could not load the requests.')}</p> : null
  const answered = requests.answered
  return (
    <>
      {!view.canAnswer && <p className="mt-4 text-sm text-muted">{t('Answering needs Manage users.')}</p>}
      {!view.settings.ask.on && <p className="mt-4 text-sm text-muted">{t('Ask to host is off, so nobody new can ask.')}</p>}
      {requests.open.length === 0
        ? <EmptyState title={t('No open requests')}>{t('A request waits here until someone with Manage users answers it.')}</EmptyState>
        : <>
          <p className="mt-4 text-sm text-muted">{t('Oldest first. Under each note, what Earned automatically would check, to help you decide.')}</p>
          <ul aria-label={t('Open requests')}>{requests.open.map((r) => <Request key={r.id} r={r} name={name} canAnswer={view.canAnswer} />)}</ul>
        </>}
      {answered.length > 0 && (
        <>
          <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}
            className="relative -mx-3 mt-5 flex min-h-[52px] w-[calc(100%+24px)] items-center gap-2.5 rounded-10 px-3 py-2 text-left text-sm font-semibold hover:bg-hover after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-line after:content-['']">
            <span className="min-w-0 flex-1">{t('{{count}} answered requests', { count: answered.length, defaultValue_one: '{{count}} answered request' })}</span>
            <span className="text-[13px] font-medium text-muted">{shown ? t('Hide') : t('Show')}</span>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 text-muted ${shown ? 'rotate-180' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
          </button>
          {shown && (
            <ul aria-label={t('Answered requests')}>
              {answered.map((r) => (
                <li key={r.id} className="flex min-h-16 items-center gap-3.5 border-b border-line py-2">
                  <Avatar id={r.user.id} name={r.user.name} image={r.user.image} size={36} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">{r.user.name}
                      <span className={`rounded-pill px-2 py-0.5 text-[12px] font-semibold ${r.status === 'approved' ? 'bg-accent-soft text-accent-ink' : 'bg-selected text-ink-soft'}`}>{r.status === 'approved' ? t('Approved') : r.status === 'closed' ? t('Closed') : t('Declined')}</span>
                    </div>
                    <div className="text-[13px] text-muted">
                      {r.status === 'closed' ? closedWords(t, r) : <>{answeredWords(t, r)}{r.againAt ? ` · ${t('can ask again {{day}}', { day: dayWord(r.againAt) })}` : ''}</>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  )
}

/** /admin/hosting (0.9.20): how people become Hosts without an Admin making each one, and the requests to host. */
export default function AdminHosting() {
  const view = useHostingStore((s) => s.admin)
  const open = useHostingStore((s) => s.open)
  const { t } = useTranslation('admin')
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const desktop = useDesktop()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'requests' ? 'requests' : 'ways'
  const [failed, setFailed] = useState(false)
  useEffect(() => { useHostingStore.getState().loadAdmin().catch(() => setFailed(true)) }, [])
  const count = open ?? view?.open ?? 0
  return (
    <AdminLayout title={t('Hosting')} subtitle={t('Who can host servers on {{instance}}, and how people become Hosts without an Admin making each one.', { instance: name })}>
      {failed && <p role="alert" className="mb-2 text-sm text-danger">{t('Could not load Hosting.')}</p>}
      <div role="tablist" aria-label={t('Hosting')} className="flex items-end gap-1 border-b border-line">
        <button role="tab" aria-selected={tab === 'ways'} onClick={() => setParams({}, { replace: true })} className={tabClass(tab === 'ways')}>{desktop ? t('How people become Hosts') : t('Ways')}</button>
        <button role="tab" aria-selected={tab === 'requests'} onClick={() => setParams({ tab: 'requests' }, { replace: true })} className={tabClass(tab === 'requests')}>
          {t('Requests')}{count > 0 && <span className="font-medium text-muted">{count}</span>}
        </button>
      </div>
      {view && (tab === 'ways' ? <Ways view={view} name={name} /> : <Requests view={view} name={name} />)}
    </AdminLayout>
  )
}
