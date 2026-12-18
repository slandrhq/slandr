import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { InstancePermissions, RAID_AGE_MINUTES, RAID_DEFAULTS, RAID_GATE_MINUTES, SPAM_DEFAULTS, TALK_LIMIT_MAX, TALK_LIMIT_MIN, type RaidRules, type SafetySettings, type SpamRules } from '@slandr/shared'
import { LimitStepper } from '../../../components/voice/MemberLimit'
import { ApiError } from '../../../lib/api'
import type { Role } from '../../../lib/types'
import { CheckboxInput } from '../../../components/ui/Checkbox'
import { Select } from '../../../components/ui/Select'
import { Switch } from '../../../components/ui/Switch'
import { labelClass } from '../../../components/ui/Modal'
import { PageHeader, SaveBar } from '../../../components/layout/SettingsPage'
import { useInstanceStore } from '../../../stores/instanceStore'
import { useInstancePermission } from '../../../lib/instanceAccess'
import { BackToSafety, RolePicker, Seg, card, spanText, timeoutOptions } from './parts'

// The new-member waits and the lockdown's lifts, in minutes (0: none); their words are drawn with the page
const WAIT_MINUTES = [0, 10, 60, 1440]
const LIFT_MINUTES = [10, 30, 60, 240, 0]

/** A whole number in a sentence, kept within its bounds when the field is left. */
function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value))
  const [was, setWas] = useState(value)
  if (was !== value) { setWas(value); setText(String(value)) }
  return (
    <input aria-label={label} inputMode="numeric" value={text}
      onChange={(e) => { const typed = e.target.value.replace(/\D/g, '').slice(0, 4); setText(typed); const n = Number(typed); if (typed && n >= min && n <= max) onChange(n) }}
      onBlur={() => { const n = Math.min(max, Math.max(min, Number(text) || min)); setText(String(n)); onChange(n) }}
      className="mx-0.5 h-10 w-16 rounded-10 border border-edge bg-panel px-2 text-center text-[15px] font-semibold text-ink outline-none focus:border-accent" />
  )
}

/**
 * Spam, raids and new members (0.9.12): the numbers a server judges by.
 * They were fixed before; now each server sets its own.
 */
export function LimitsPage({ serverName, instance, settings, roles, back, save, keptRaid = false }: {
  serverName: string; instance: string; settings: SafetySettings; roles: Role[]; back: string
  /** An instance Admin's Safety settings kept on asks for raid protection (0.9.21): the server locks down by itself whatever its box says */
  keptRaid?: boolean
  save: (changes: Record<string, unknown>) => Promise<void>
}) {
  const { t } = useTranslation('admin')
  const [on, setOn] = useState(settings.spamLimits)
  const [spam, setSpam] = useState<SpamRules>(settings.spam)
  const [raid, setRaid] = useState<RaidRules>(settings.raid)
  const [wait, setWait] = useState(settings.newMemberWaitMinutes)
  const [needsEmail, setNeedsEmail] = useState(settings.newMemberNeedsEmail)
  // The email wait holds people back only while the instance sends email (the server skips it otherwise): offered then,
  // or while it's ticked (saved or not), so it can be unticked, saying it holds nobody back now
  const emailEnabled = useInstanceStore((s) => !!s.info?.emailEnabled)
  const emailShown = emailEnabled || needsEmail || settings.newMemberNeedsEmail
  // (0103-first-hour-2 S3) Without it, a line says why there's no box, and whoever can set email up (/admin/email) is sent there
  const setsUpEmail = useInstancePermission(InstancePermissions.MANAGE_EMAIL)
  // People talking at once (0.9.18, part seven): what new voice channels start with, under the instance's ceiling
  const [talk, setTalk] = useState<number | null>(settings.talkLimitDefault)
  const talkMax = Math.min(TALK_LIMIT_MAX, settings.talkingCeiling)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const dirty = on !== settings.spamLimits || wait !== settings.newMemberWaitMinutes || needsEmail !== settings.newMemberNeedsEmail || talk !== settings.talkLimitDefault
    || JSON.stringify(spam) !== JSON.stringify(settings.spam) || JSON.stringify(raid) !== JSON.stringify(settings.raid)
  const s = (c: Partial<SpamRules>) => setSpam((now) => ({ ...now, ...c }))
  const r = (c: Partial<RaidRules>) => setRaid((now) => ({ ...now, ...c }))
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!dirty) return
    setBusy(true)
    setError('')
    setSaved(false)
    try { await save({ spamLimits: on, spam, raid, newMemberWaitMinutes: wait, newMemberNeedsEmail: needsEmail, talkLimitDefault: talk }); setSaved(true) } catch (err) { setError(err instanceof ApiError ? err.message : t('Couldn’t save.')) } finally { setBusy(false) }
  }
  const { exemptRoleIds: _skipped, ...numbers } = spam
  const { exemptRoleIds: _none, ...defaults } = SPAM_DEFAULTS
  const changed = JSON.stringify(numbers) !== JSON.stringify(defaults)
  const line = 'flex min-h-[56px] flex-wrap items-center gap-x-2 gap-y-1 border-t border-line py-2 text-[15px]'
  return (
    <form id="safety-limits" onSubmit={submit}>
      <BackToSafety to={back} />
      <PageHeader onPhone title={t('Spam, raids and new members')} sub={t('The numbers {{server}} judges by.', { server: serverName })} />
      <SaveBar form="safety-limits" dirty={dirty} busy={busy} saved={saved} error={error || undefined}
        onUndo={() => { setOn(settings.spamLimits); setSpam(settings.spam); setRaid(settings.raid); setWait(settings.newMemberWaitMinutes); setNeedsEmail(settings.newMemberNeedsEmail); setTalk(settings.talkLimitDefault); setError('') }} />

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,480px)_minmax(0,1fr)] col-wide:!grid-cols-2">
        <section className={`${card} px-5 pb-4 pt-5`}>
          <div className="mb-3 flex items-center gap-3">
            <div className="flex-1"><h2 id="spam-heading" className="text-[19px] font-semibold">{t('Spam limits')}</h2><p className="text-[13px] text-muted">{t('Someone who goes past any of these is stopped.')}</p></div>
            <Switch labelledBy="spam-heading" on={on} onChange={setOn} />
          </div>
          <fieldset disabled={!on} className={on ? '' : 'opacity-60'}>
            {/* Each line one sentence with its fields in it (<Trans>: a language puts them where its words go) */}
            <div className={line}><Trans t={t}>More than<Num label={t('Messages')} value={spam.burstMax} min={2} max={60} onChange={(burstMax) => s({ burstMax })} />messages in<Num label={t('Seconds, for a burst')} value={spam.burstSeconds} min={1} max={60} onChange={(burstSeconds) => s({ burstSeconds })} />seconds</Trans></div>
            <div className={line}><Trans t={t}>The same message<Num label={t('Times')} value={spam.repeatMax} min={1} max={20} onChange={(repeatMax) => s({ repeatMax })} />times in<Num label={t('Seconds, for a repeat')} value={spam.repeatSeconds} min={10} max={600} onChange={(repeatSeconds) => s({ repeatSeconds })} />seconds</Trans></div>
            <div className={line}><Trans t={t}><Num label={t('Mentions')} value={spam.mentions} min={2} max={50} onChange={(mentions) => s({ mentions })} />or more people mentioned in one message</Trans></div>
            <div className={line}>
              <Trans t={t}>
                Then a timeout of
                <Select label={t('How long the timeout is')} value={spam.timeoutMinutes} onChange={(m) => s({ timeoutMinutes: m })} options={timeoutOptions()} />
                <label className="flex cursor-pointer items-center gap-2 text-sm"><CheckboxInput checked={spam.report} onChange={(e) => s({ report: e.target.checked })} />and a report</label>
              </Trans>
            </div>
            <div className={`${labelClass} mt-3`}>{t('Roles the limits skip')}</div>
            <RolePicker label={t('Roles the limits skip')} roles={roles} value={spam.exemptRoleIds} onChange={(exemptRoleIds) => s({ exemptRoleIds })} />
          </fieldset>
          <p className="mt-3 text-[13px] text-muted">{t('No timeout holds the Principal, so the limits don’t count the Principal’s messages. Slow mode is separate, and set for each channel in its settings.')}</p>
          {changed && <button type="button" onClick={() => setSpam({ ...SPAM_DEFAULTS, exemptRoleIds: spam.exemptRoleIds })} className="-ml-3 mt-1 inline-flex h-11 items-center rounded-pill px-3 text-sm font-semibold text-accent hover:bg-hover md:h-10">{t('Back to the numbers Slandr starts with')}</button>}
        </section>

        <div className="space-y-5">
          <section className={`${card} px-5 pb-4 pt-5`}>
            <h2 className="text-[19px] font-semibold">{t('Raids')}</h2>
            <div className={`${line} mt-2 border-t-0`}><Trans t={t}>A raid is<Num label={t('People')} value={raid.joins} min={3} max={200} onChange={(joins) => r({ joins })} />people joining within<Num label={t('Seconds, for a raid')} value={raid.seconds} min={10} max={600} onChange={(seconds) => r({ seconds })} />seconds</Trans></div>
            <label className={`${line} gap-x-2.5`}>
              <CheckboxInput checked disabled />
              <span className="min-w-0 flex-1">{t('Tell moderators')}<span className="block text-[13px] text-muted">{t('A banner in every channel and a notice. Always on.')}</span></span>
            </label>
            <div className={`${line} gap-x-2.5`}>
              <CheckboxInput id="raid-auto" checked={raid.autoLockdown} onChange={(e) => r({ autoLockdown: e.target.checked })} />
              <label htmlFor="raid-auto" className="min-w-0 flex-1 basis-[calc(100%-30px)] cursor-pointer md:basis-0">{t('Lock down by itself')}<span className="block text-[13px] text-muted">{t('Invites and new joins pause the moment a raid is spotted.')}</span></label>
              <Select label={t('When a lockdown that started by itself lifts')} className="ml-[30px] md:ml-0" value={raid.liftMinutes} disabled={!raid.autoLockdown} onChange={(m) => r({ liftMinutes: m })}
                options={LIFT_MINUTES.map((value) => ({ value, label: value ? t('Lift after {{length}}', { length: spanText(value) }) : t('Until a moderator lifts it') }))} />
              {/* (0103-moving-day A) A community moving in at once is a raid here too; under kept raid protection the box doesn't decide */}
              <p id="raid-moving" className="ml-[30px] basis-full pb-1 text-[13px] leading-normal text-muted">{keptRaid
                ? t('An instance Admin keeps raid protection on: {{server}} locks down by itself after a raid whatever this box says, and none of it can be loosened (a bigger number, fewer seconds, a shorter lockdown or a weaker age gate). Moving a community in? Ask them first.', { server: serverName })
                : t('A post that brings a community in at once looks like a raid too: before yours moves in, set the number above to more than it can bring in a minute, or leave this off.')}</p>
            </div>
            <div className="border-t border-line pt-3">
              <div className="flex flex-wrap items-center gap-2 text-[15px]">
                <span id="age-gate">{t('Turn away accounts newer than')}</span>
                <Select label={t('How old an account must be')} value={raid.ageMinutes} disabled={raid.ageGate === 'never'} onChange={(m) => r({ ageMinutes: m })} options={RAID_AGE_MINUTES.map((m) => ({ value: m, label: spanText(m) }))} />
              </div>
              <div className="mt-2.5"><Seg labelledBy="age-gate" value={raid.ageGate} onChange={(ageGate) => r({ ageGate })} options={[['never', t('Never')], ['raid', t('For {{length}} after a raid', { length: spanText(RAID_GATE_MINUTES) })], ['always', t('Always')]]} /></div>
              <p className="mt-2 text-[13px] leading-normal text-muted">{t('An account’s age is counted on {{instance}}, from the day it was made. Someone turned away is told when they can join. While the gate holds, nobody new signs up through an invite to {{server}} either. Anyone who makes an account to join is new here.', { instance, server: serverName })}</p>
            </div>
            {JSON.stringify(raid) !== JSON.stringify(RAID_DEFAULTS) && <button type="button" onClick={() => setRaid(RAID_DEFAULTS)} className="-ml-3 mt-1 inline-flex h-11 items-center rounded-pill px-3 text-sm font-semibold text-accent hover:bg-hover md:h-10">{t('Back to how Slandr starts out')}</button>}
          </section>

          <section className={`${card} px-5 py-5`}>
            <h2 id="wait-heading" className="text-[19px] font-semibold">{t('New members')}</h2>
            <p className="mb-2.5 mt-0.5 text-[13px] text-muted">{t('People who just joined read and listen for a while before posting and talking. Raids rarely wait.')}</p>
            <Seg labelledBy="wait-heading" value={wait} onChange={setWait} options={WAIT_MINUTES.map((m) => [m, m ? spanText(m) : t('No wait')])} />
            {emailShown && (
              <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm">
                <CheckboxInput className="mt-0.5" checked={needsEmail} aria-describedby={emailEnabled ? undefined : 'email-wait-off'} onChange={(e) => setNeedsEmail(e.target.checked)} />
                <span>
                  {t('And until they’ve confirmed their email, before posting and talking in voice (when this instance sends email)')}
                  {!emailEnabled && <span id="email-wait-off" className="mt-0.5 block text-[13px] text-muted">{t('{{instance}} doesn’t send email now, so this holds nobody back.', { instance })}</span>}
                </span>
              </label>
            )}
            {!emailShown && (
              <p className="mt-3 text-[13px] leading-normal text-muted">
                {t('{{instance}} doesn’t send email, so there’s no wait for a confirmed email here.', { instance })}
                {setsUpEmail && <>{' '}<Link to="/admin/email" className="font-semibold text-accent">{t('Set up email')}</Link></>}
              </p>
            )}
          </section>

          <section className={`${card} px-5 py-5`}>
            <h2 className="text-[19px] font-semibold">{t('Voice')}</h2>
            <p className="mt-0.5 text-[13px] text-muted">{t('What a new voice channel starts with. Each channel can change it in its own settings.')}</p>
            <div className="mt-3 flex items-center justify-between gap-6 border-t border-line pt-3">
              <div>
                <div id="talk-default" className="text-[15px] font-semibold">{t('People talking at once, in new voice channels')}</div>
                <div className="mt-0.5 text-[13px] leading-snug text-muted">{t('Off: only {{instance}}’s {{ceiling}} holds. On: {{min}} to {{max}}.', { instance, ceiling: settings.talkingCeiling, min: TALK_LIMIT_MIN, max: talkMax })}</div>
              </div>
              <Switch labelledBy="talk-default" on={talk !== null} disabled={talkMax < TALK_LIMIT_MIN} onChange={(v) => setTalk(v ? Math.min(8, talkMax) : null)} />
            </div>
            {talk !== null && (
              <div className="mt-3.5 flex items-center gap-3.5 text-sm text-ink-soft">
                <LimitStepper value={Math.min(talk, talkMax)} min={TALK_LIMIT_MIN} max={talkMax} label={t('People talking at once, in new voice channels')} onChange={(n) => setTalk(Math.max(TALK_LIMIT_MIN, n))} />
                <span>{t('people talking at once')}</span>
              </div>
            )}
            <p className="mt-3 text-[13px] text-muted">{t('The voice channels {{server}} has now keep what they have; a stage keeps its own speakers.', { server: serverName })}</p>
          </section>
        </div>
      </div>
    </form>
  )
}
