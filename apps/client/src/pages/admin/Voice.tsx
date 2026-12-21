import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { radioKeys } from '../../components/ui/Choice'
import { BoneLines, Bones } from '../../components/ui/Bones'
import { CALL_CHANNEL_PEOPLE_MAX, CALL_CHANNEL_PEOPLE_MIN, CALL_LIMIT_MAX, CALL_TALKING_MAX, CAMERA_STEPS, SCREEN_SHARE_LIMITS, SCREEN_STEPS, TALK_LIMIT_MAX, TALK_LIMIT_MIN, VOICE_STEPS, gbPerHour, type CallLimits, type CallPeopleSize, type CallUsage, type InstanceInfo, type TalkingSize, type UpdateInstanceInput, type VideoStep, type VoiceStep } from '@slandr/shared'
import { WarningIcon } from '../../components/voice/icons'
import { shortDate } from '../../lib/clock'
import { decimals } from '../../components/admin/hostBits'
import { api, ApiError } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { labelClass } from '../../components/ui/Modal'
import { SaveBar } from '../../components/layout/SettingsPage'

// What calls use right now (GET /api/instance/voice, 0.9.0)
// People talking at once (0.9.18, part seven): the most in any one channel, against the number that holds there
type Talking = { used: number; limit: number; channelName: string } | null
interface Usage {
  instance: { people: CallUsage; cameras: CallUsage; screens: CallUsage; talking?: Talking }
  servers: { id: string; name: string; own: boolean; people: CallUsage; cameras: CallUsage; screens: CallUsage; talking?: Talking }[]
  talkingSize?: TalkingSize
  // People talking at once in one channel: the ceiling now
  callTalking?: number
  // People in one call (0.9.18, slice 7b): the ceiling now, what it's worked out from, the biggest call now
  channelPeopleSize?: CallPeopleSize
  callChannelPeople?: number
  biggestCall?: { used: number; channelName: string } | null
  // Whether each is an Admin's own number (else the machine's proposal)
  own?: { callTalking: boolean; callChannelPeople: boolean }
}

/** /admin/voice: call capacity (0.9.0), how many screen shares a channel may have at once, and how calls are carried (6.8). */
export default function AdminVoice() {
  const { t } = useTranslation('admin')
  const instance = useInstanceStore((s) => s.info)
  const setInstance = useInstanceStore((s) => s.set)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // The instance's name, or a stand-in: as an object ("every call on this instance"), as a subject ("what this instance
  // may carry"), and as the usage table's first row, alone
  const name = instance?.name ?? t('this instance')
  const subject = instance?.name ?? t('this instance', { context: 'subject' })
  const rowName = instance?.name ?? t('This instance')
  const shares = instance?.screenSharesPerChannel ?? 1
  const voiceOn = !!instance?.voiceEnabled
  const turn = instance?.turnDomain ?? null

  const save = async (changes: UpdateInstanceInput) => {
    setSaving(true)
    setError('')
    try {
      const { instance } = await api.patch<{ instance: InstanceInfo }>('/api/instance', changes)
      setInstance(instance)
      return true
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save.'))
      return false
    } finally {
      setSaving(false)
    }
  }

  // The two sets of call limits are typed here and saved together, from the page's bar (0.9.13).
  const stored = instance?.callLimits
  const [limits, setLimits] = useState<{ perServer: LimitText; instance: LimitText } | null>(() => (stored ? { perServer: limitText(stored.perServer), instance: limitText(stored.instance) } : null))
  const [limitsSaved, setLimitsSaved] = useState(false)
  const storedKey = stored ? JSON.stringify([stored.perServer, stored.instance]) : ''
  // What's stored arrives, or changes: the fields show it.
  useEffect(() => { if (stored) setLimits({ perServer: limitText(stored.perServer), instance: limitText(stored.instance) }) }, [storedKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const typedPer = limits && parseLimits(limits.perServer)
  const typedAll = limits && parseLimits(limits.instance)
  const perChanged = !!stored && !!typedPer && !sameLimits(typedPer, stored.perServer)
  const allChanged = !!stored && !!typedAll && !sameLimits(typedAll, stored.instance)
  // People talking at once in one channel (0.9.18, part seven): typed here and saved with the limits
  // (The ceiling now comes with what's in use, GET /api/instance/voice: it isn't in the instance's public info)
  const [storedTalking, setStoredTalking] = useState<number | undefined>()
  const [talking, setTalking] = useState(() => (storedTalking ? String(storedTalking) : ''))
  useEffect(() => { if (storedTalking) setTalking(String(storedTalking)) }, [storedTalking])
  const typedTalking = /^\d+$/.test(talking.trim()) && Number(talking) >= 1 && Number(talking) <= CALL_TALKING_MAX ? Number(talking) : null
  const talkingChanged = !!storedTalking && typedTalking !== null && typedTalking !== storedTalking
  const talkingDirty = !!storedTalking && talking !== String(storedTalking)
  // People in one call (0.9.18, slice 7b): typed and saved the same way
  const [storedPeople, setStoredPeople] = useState<number | undefined>()
  const [people, setPeople] = useState('')
  useEffect(() => { if (storedPeople) setPeople(String(storedPeople)) }, [storedPeople])
  const typedPeople = /^\d+$/.test(people.trim()) && Number(people) >= CALL_CHANNEL_PEOPLE_MIN && Number(people) <= CALL_CHANNEL_PEOPLE_MAX ? Number(people) : null
  const peopleChanged = !!storedPeople && typedPeople !== null && typedPeople !== storedPeople
  const peopleDirty = !!storedPeople && people !== String(storedPeople)
  const limitsDirty = (!!stored && !!limits && JSON.stringify(limits) !== JSON.stringify({ perServer: limitText(stored.perServer), instance: limitText(stored.instance) })) || talkingDirty || peopleDirty
  const canSave = !!typedPer && !!typedAll && typedTalking !== null && typedPeople !== null && (perChanged || allChanged || talkingChanged || peopleChanged)
  const saveLimits = async () => {
    if (!canSave || !typedPer || !typedAll) return
    setLimitsSaved(false)
    setLimitsSaved(await save({
      ...(perChanged && { callPeoplePerServer: typedPer.people, callCamerasPerServer: typedPer.cameras, callScreensPerServer: typedPer.screens }),
      ...(allChanged && { callPeople: typedAll.people, callCameras: typedAll.cameras, callScreens: typedAll.screens }),
      ...(talkingChanged && { callTalking: typedTalking! }),
      ...(peopleChanged && { callChannelPeople: typedPeople! }),
    }).then((ok) => {
      if (ok && talkingChanged) setStoredTalking(typedTalking!)
      if (ok && peopleChanged) setStoredPeople(typedPeople!)
      if (ok) loadUsage()
      return ok
    }))
  }

  // Back to the machine's own proposal (0.9.18, slice 7b): saved at once, and the field shows the number it works out
  const backToProposal = async (changes: UpdateInstanceInput) => { if (await save(changes)) loadUsage() }

  // What's in use, while the page is open
  const [usage, setUsage] = useState<Usage | null>(null)
  const loadUsage = useCallback(() => { api.get<Usage>('/api/instance/voice').then((u) => { setUsage(u); if (u.callTalking) setStoredTalking(u.callTalking); if (u.callChannelPeople) setStoredPeople(u.callChannelPeople) }).catch(() => {}) }, [])
  // (asked once with voice off too: the two ceilings' numbers come with it, and the limits save only with both there)
  useEffect(() => {
    loadUsage()
    if (!voiceOn) return
    const timer = setInterval(loadUsage, 10_000)
    return () => clearInterval(timer)
  }, [voiceOn, loadUsage])

  return (
    <AdminLayout flow title={t('Voice and video')} subtitle={t('Calls in voice channels on {{instance}}.', { instance: name })}>
      {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}

      {instance?.callLimits && limits && (
        <>
          <CallLimitsFields first heading={t('What each server\'s calls may take')} id="per-server" value={limits.perServer}
            onChange={(perServer) => { setLimitsSaved(false); setLimits({ ...limits, perServer }) }} onEnter={() => void saveLimits()}
            description={t('The limits for every server, across all its voice channels: people in calls at once, cameras on at once, screen shares at once. A server\'s own limits, set from Servers, override these. When one is reached, joining says the server\'s calls are full, and the Camera and Share buttons say what\'s in use.')}
          />
          <CallLimitsFields heading={t('What {{instance}} may carry', { instance: subject })} id="instance" value={limits.instance}
            onChange={(all) => { setLimitsSaved(false); setLimits({ ...limits, instance: all }) }} onEnter={() => void saveLimits()}
            description={t('The same three limits for all servers together: what this machine and its connection can carry. A small VPS with two cores carries about 150 people in calls; video costs bandwidth more than CPU.')}
          />
          <TalkingField name={name} value={talking} size={usage?.talkingSize} onChange={(v) => { setLimitsSaved(false); setTalking(v) }} onEnter={() => void saveLimits()}
            proposal={usage?.own?.callTalking ? usage.talkingSize?.proposed : undefined} onUseProposal={() => void backToProposal({ callTalking: null })} />
          <PeopleField name={name} value={people} talking={typedTalking ?? storedTalking} size={usage?.channelPeopleSize} carried={usage?.talkingSize?.carried} biggest={usage?.biggestCall}
            onChange={(v) => { setLimitsSaved(false); setPeople(v) }} onEnter={() => void saveLimits()}
            proposal={usage?.own?.callChannelPeople ? usage.channelPeopleSize?.proposed : undefined} onUseProposal={() => void backToProposal({ callChannelPeople: null })} />
        </>
      )}

      {instance?.videoQuality && (
        <section className="border-b border-line py-5">
          <h2 className="text-base font-semibold">{t('Video quality')}</h2>
          <p className="mt-0.5 max-w-[560px] text-sm text-muted">
            {t('How much video calls send: the top resolution, frame rate and bitrate the app publishes cameras and screen shares at, for every server (a server\'s own, from Servers, overrides it). Video is what a home\'s upload and a VPS\'s monthly transfer pay for; each step says what one viewer costs. Viewers still get only what their window needs. Reaches a call at its next join.')}
          </p>
          <QualitySlider id="camera-quality" label={t('Cameras')} steps={CAMERA_STEPS} value={instance.videoQuality.camera} saving={saving} words={stepWords} name={videoName} onChange={(id) => void save({ cameraQuality: id })} />
          <QualitySlider id="screen-quality" label={t('Screen shares')} steps={SCREEN_STEPS} value={instance.videoQuality.screen} saving={saving} words={stepWords} name={videoName} onChange={(id) => void save({ screenQuality: id })} />
        </section>
      )}

      {instance?.voiceQuality && (
        <section className="border-b border-line py-5">
          <h2 className="text-base font-semibold">{t('Voice quality')}</h2>
          <p className="mt-0.5 max-w-[560px] text-sm text-muted">
            {t('How much a microphone sends, for every server (a server’s own, from Servers, overrides it). A voice is small beside video and goes out only while someone talks, so this matters at the edges: lower for a thin connection, higher where people play music through a microphone. It reaches a call at its next join.')}
          </p>
          <QualitySlider id="voice-quality" label={t('Voices')} steps={VOICE_STEPS} value={instance.voiceQuality} saving={saving} words={voiceWords} onChange={(id) => void save({ voiceQuality: id })} />
        </section>
      )}

      {voiceOn && (
        <section className="border-b border-line py-6">
          <h2 className="text-base font-semibold">{t('In use now')}</h2>
          <p className="mt-0.5 max-w-[560px] text-sm text-muted">{t('What calls take at the moment, on the whole instance and in each server with anyone in a call or limits of its own. Updated every few seconds.')}</p>
          {usage ? (
            <div role="table" aria-label={t('Calls in use now')} tabIndex={0} className="mt-3.5 max-w-[720px] overflow-x-auto">
              <div role="row" className={`grid h-9 ${USAGE_COLS} items-center gap-3 border-b border-line text-xs font-semibold uppercase tracking-[.08em] text-muted`}>
                <div role="columnheader">{t('Where')}</div><div role="columnheader">{t('People')}</div><div role="columnheader">{t('Cameras')}</div><div role="columnheader">{t('Screens')}</div><div role="columnheader">{t('Most talking')}</div>
              </div>
              <UsageRow name={rowName} usage={usage.instance} strong />
              {usage.servers.map((s) => <UsageRow key={s.id} name={s.own ? t('{{server}} (own limits)', { server: s.name }) : s.name} usage={s} />)}
              {usage.servers.length === 0 && <p className="py-3 text-sm text-muted">{t('Nobody is in a call right now.')}</p>}
            </div>
          ) : <Bones label={t('Loading calls in use')} className="mt-3.5 max-w-[640px]"><BoneLines className="h-[120px]" /></Bones>}
        </section>
      )}

      <section className="border-b border-line py-5">
        <h2 id="shares-heading" className="text-base font-semibold">{t('Screen shares at once, in each channel')}</h2>
        <p className="mt-0.5 max-w-[560px] text-sm text-muted">
          {t('How many people can share their screen in one voice channel at the same time, within the server\'s and the instance\'s limits above. A screen share is the heaviest thing a call sends, so keep this low on a small machine.')}
        </p>
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="shares-heading" className="mt-3.5 inline-flex rounded-12 bg-selected p-[3px]">
          {SCREEN_SHARE_LIMITS.map((n) => (
            <button key={n} type="button" role="radio" aria-checked={shares === n} disabled={saving || !instance} onClick={() => shares !== n && void save({ screenSharesPerChannel: n as 1 | 2 | 3 | 5 | 10 })}
              className={`h-11 min-w-[52px] rounded-9 px-4 text-sm disabled:cursor-not-allowed md:h-10 ${shares === n ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`}>
              {n}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[13px] text-muted">
          {shares === 1
            ? t('One at a time: someone who tries while another person shares is told to wait.')
            : t('With more than one, people pick whose screen to watch. Everyone can still turn on a camera.')}
        </p>
      </section>

      <section className="border-b border-line py-6 last:border-b-0">
        <h2 className="flex items-center gap-2.5 text-base font-semibold">
          <span className={`h-2.5 w-2.5 rounded-full ${voiceOn ? 'bg-ok' : 'bg-warn'}`} aria-hidden="true" />{t('Voice server')}
        </h2>
        <p className="mt-1 max-w-[560px] text-sm text-muted">
          {voiceOn
            ? t('LiveKit carries the calls, reached on UDP 7882 and TCP 7881.')
            : <Trans t={t}>Voice is off. <code className="rounded bg-hover px-1 font-mono text-[13px]">deploy/voice.sh on</code> turns it on (see the guide, section 5).</Trans>}
        </p>
      </section>

      {voiceOn && (
        <section className="py-6">
          <h2 className="flex items-center gap-2.5 text-base font-semibold">
            <span className={`h-2.5 w-2.5 rounded-full ${turn ? 'bg-ok' : 'bg-warn'}`} aria-hidden="true" />{t('Calls through strict networks')}
          </h2>
          <p className="mt-1 max-w-[560px] text-sm text-muted">
            {turn
              ? t('On: {{host}} carries calls over port 443 for offices, schools and hotel Wi-Fi that block the voice ports.', { host: turn })
              : <Trans t={t}>Not set up. People on networks that block UDP and unusual ports (many offices, schools, hotel Wi-Fi) can’t join calls. <code className="rounded bg-hover px-1 font-mono text-[13px]">deploy/voice.sh turn on</code> sets it up (see the guide, section 5).</Trans>}
          </p>
        </section>
      )}
      <SaveBar dirty={limitsDirty} busy={saving} saved={limitsSaved} disabled={!canSave} onSave={() => void saveLimits()}
        onUndo={() => { if (stored) setLimits({ perServer: limitText(stored.perServer), instance: limitText(stored.instance) }); if (storedTalking) setTalking(String(storedTalking)); if (storedPeople) setPeople(String(storedPeople)) }} />
    </AdminLayout>
  )
}

const USAGE_COLS = 'min-w-[560px] grid-cols-[minmax(0,1.6fr)_0.8fr_0.8fr_0.8fr_minmax(0,1.6fr)]'

function UsageRow({ name, usage, strong }: { name: string; usage: { people: CallUsage; cameras: CallUsage; screens: CallUsage; talking?: Talking }; strong?: boolean }) {
  const { t } = useTranslation('admin')
  const full = (u: CallUsage) => u.limit > 0 && u.used >= u.limit
  const cell = (u: CallUsage) => <div role="cell" className={`text-sm ${full(u) ? 'font-semibold text-danger' : ''}`}>{t('{{used}} of {{limit}}', { used: u.used, limit: u.limit })}</div>
  const talk = usage.talking
  return (
    <div role="row" className={`grid min-h-10 ${USAGE_COLS} items-center gap-3 border-b border-line py-1.5`}>
      <div role="cell" className={`truncate text-sm ${strong ? 'font-semibold' : ''}`}>{name}</div>
      {cell(usage.people)}{cell(usage.cameras)}{cell(usage.screens)}
      <div role="cell" className={`truncate text-sm ${talk && talk.used >= talk.limit ? 'font-semibold text-danger' : ''}`}>{talk ? t('{{used}} of {{limit}}, {{channel}}', { used: talk.used, limit: talk.limit, channel: talk.channelName }) : '—'}</div>
    </div>
  )
}

// The load tests' rows Instance admin shows beside the number (the tests of 0.9.16 and 0.9.18)
// (each cell a phrase of its own, translated where drawn)
const TESTED = [
  { test: tk('One channel, everyone talking'), machine: tk('2 vCPUs, 4 GB'), carried: 30, cpu: tk('74%, 92% at peak') },
  { test: tk('One channel, everyone talking'), machine: tk('4 vCPUs, 8 GB'), carried: 60, cpu: tk('79%, 87% at peak') },
  { test: tk('Channels of 10, two talking in each'), machine: tk('2 vCPUs, 4 GB'), carried: 200, cpu: tk('64%, 86% joining') },
]

/** What the load test carried on this machine's size: whole sentences side by side. */
function testedWords(size: TalkingSize) {
  const t = i18n.getFixedT(null, 'admin')
  const half = size.carried === 30
    ? t('Half of {{carried}}, {{proposed}}, is the default: room for one edge case and everyone else’s calls.', { carried: size.carried, proposed: size.proposed })
    : t('Half of that, {{proposed}}, is the default: room for one edge case and everyone else’s calls.', { proposed: size.proposed })
  if (size.pi) return `${t('This machine is a Raspberry Pi. A Raspberry Pi 5 carried one channel of 30 all talking as Slandr ships.')} ${half}`
  const machine = t('This machine has {{count}} vCPUs and {{memory}} GB.', { count: size.cores, memory: size.memGb, defaultValue_one: 'This machine has {{count}} vCPU and {{memory}} GB.' })
  if (size.projected) return `${machine} ${t('No machine this size was tested: twice what 4 vCPUs carried, {{carried}}, is a projection.', { carried: size.carried })} ${half}`
  if (size.carried === 30) return `${machine} ${t('The load test carried one channel of 30 all talking on a machine of 2 vCPUs, at 74% of the processor; at 40 it reached 95% and dropped packets.')} ${half}`
  return `${machine} ${t('The load test carried one channel of {{carried}} all talking on that size.', { carried: size.carried })} ${half}`
}

/**
 * People talking at once in one channel (0.9.18, part seven; board 18.64): the ceiling for every voice channel,
 * proposed from the machine (half of what the load test's "all talking" row carried on a machine this size), what
 * that test carried, and a warning at the tested number and a stronger one past it. Saved from the page's bar.
 */
/** "Use this machine's proposal (15)", under a number an Admin set: back to what the machine works out (slice 7b). */
function ProposalButton({ proposal, onUse }: { proposal?: number; onUse: () => void }) {
  const { t } = useTranslation('admin')
  if (proposal === undefined) return null
  return <button type="button" onClick={onUse} className="mt-2 text-[13px] font-semibold text-accent hover:underline">{t('Use this machine’s proposal ({{proposal}})', { proposal })}</button>
}

function TalkingField({ name, value, size, onChange, onEnter, proposal, onUseProposal }: { name: string; value: string; size?: TalkingSize; onChange: (v: string) => void; onEnter: () => void; proposal?: number; onUseProposal: () => void }) {
  const { t } = useTranslation('admin')
  const n = Number(value)
  const warn = size && Number.isInteger(n) && n >= size.carried
  return (
    <section className="border-b border-line py-5">
      <h2 className="text-base font-semibold">{t('People talking at once in one channel')}</h2>
      <p className="mt-0.5 max-w-[560px] text-sm text-muted">
        {t('The most microphones on at once in any one voice channel, in every server, so one busy room can’t take the whole machine. Someone who unmutes past it waits for a place, in a line; moderators are never held. A server can set a lower number for a channel, from {{min}} to {{max}}. Stages keep their own speakers.', { min: TALK_LIMIT_MIN, max: TALK_LIMIT_MAX })}
      </p>
      <label htmlFor="talking" className={`${labelClass} mt-3.5`}>{t('People talking')}</label>
      <div className="flex items-center gap-3">
        <input id="talking" type="number" inputMode="numeric" min={1} max={CALL_TALKING_MAX} value={value} onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onEnter() }} aria-describedby={warn ? 'talking-warn' : undefined}
          className="box-border h-12 w-[120px] rounded-10 border border-edge bg-surface px-4 text-[15px] text-ink outline-none focus:border-accent" />
        <span className="text-sm text-muted">{t('in any one channel')}</span>
      </div>
      <ProposalButton proposal={proposal} onUse={onUseProposal} />
      {warn && (
        <p id="talking-warn" role="status" className={`mt-2 flex max-w-[640px] items-start gap-2 text-[13px] leading-snug ${n > size.carried ? 'text-danger' : 'text-warn'}`}>
          <span className="mt-px flex shrink-0"><WarningIcon size={15} /></span>
          {n > size.carried
            ? `${t('Past what the load test carried on a machine this size ({{carried}}).', { carried: size.carried })} ${size.carried === 30 && !size.pi
              ? t('At 40 the test reached 95% of the processor and the kernel dropped packets: every call on {{instance}} would break up.', { instance: name })
              : t('Past it, calls break up: every call on {{instance}} would break up.', { instance: name })}`
            : `${size.carried === 30 && !size.pi
              ? t('{{carried}} is what the load test carried on a machine this size, at 74% of the processor.', { carried: size.carried })
              : t('{{carried}} is what the load test carried on a machine this size.', { carried: size.carried })} ${t('One channel of {{carried}} all talking can slow every other call on {{instance}} while it lasts.', { carried: size.carried, instance: name })}`}
        </p>
      )}
      {size && (
        <div className="mt-4 max-w-[720px] rounded-2xl border border-line bg-surface px-4 py-4 md:px-5">
          <h3 className="text-sm font-semibold">{t('What the load test carried on a machine this size')}</h3>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">{testedWords(size)}</p>
          <div role="table" aria-label={t('What the load test carried')} tabIndex={0} className="mt-3 overflow-x-auto">
            <div role="row" className="grid min-w-[480px] grid-cols-[minmax(0,2fr)_1fr_0.8fr_1.2fr] gap-3 border-b border-line pb-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">
              <div role="columnheader">{t('Load test')}</div><div role="columnheader">{t('Machine')}</div><div role="columnheader">{t('Carried')}</div><div role="columnheader">{t('Processor')}</div>
            </div>
            {TESTED.map((row, i) => {
              const mine = i < 2 && !size.projected && row.carried === size.carried
              return (
                <div key={i} role="row" className={`grid min-w-[480px] grid-cols-[minmax(0,2fr)_1fr_0.8fr_1.2fr] items-center gap-3 border-b border-line py-2.5 text-[13px] ${mine ? '-mx-2 rounded-lg bg-selected px-2' : ''}`}>
                  <div role="cell">{t(row.test)}</div><div role="cell">{t(row.machine)}</div><div role="cell" className="font-semibold">{t('{{count}} people', { count: row.carried, defaultValue_one: '{{count}} person' })}</div><div role="cell">{t(row.cpu)}</div>
                </div>
              )
            })}
          </div>
          <p className="mt-2.5 text-[12px] leading-snug text-muted">
            {size.sized
              ? `${size.sized.cores
                ? t('Proposed by deploy/voice.sh size from this machine ({{count}} vCPUs) on {{date}}.', { count: size.sized.cores, date: shortDate(size.sized.at), defaultValue_one: 'Proposed by deploy/voice.sh size from this machine ({{count}} vCPU) on {{date}}.' })
                : t('Proposed by deploy/voice.sh size from this machine on {{date}}.', { date: shortDate(size.sized.at) })} ${t('Run it again after moving to a bigger machine.')}`
              : t('Worked out from this machine ({{count}} vCPUs) while nothing else was set. deploy/voice.sh size proposes it again after moving to a bigger machine.', { count: size.cores, defaultValue_one: 'Worked out from this machine ({{count}} vCPU) while nothing else was set. deploy/voice.sh size proposes it again after moving to a bigger machine.' })}
          </p>
        </div>
      )}
    </section>
  )
}

/**
 * People in one call (0.9.18, slice 7b): the ceiling on people in any one voice channel's call, proposed from the
 * forwarded voices the load test carried on a machine this size and the talking ceiling (budget ÷ talking + 1), with
 * how it's worked out, a warning when the two numbers together forward more than that, and the biggest call now.
 */
function PeopleField({ name, value, talking, size, carried, biggest, onChange, onEnter, proposal, onUseProposal }: {
  name: string; value: string; talking?: number; size?: CallPeopleSize; carried?: number; biggest?: { used: number; channelName: string } | null
  onChange: (v: string) => void; onEnter: () => void; proposal?: number; onUseProposal: () => void
}) {
  const { t } = useTranslation('admin')
  const n = Number(value)
  const forwarded = talking && Number.isInteger(n) && n >= CALL_CHANNEL_PEOPLE_MIN ? talking * (n - 1) : 0
  const over = !!size && forwarded > size.budget
  const fits = size && talking ? Math.max(CALL_CHANNEL_PEOPLE_MIN, Math.round((size.budget / Math.max(1, talking) + 1) / 5) * 5) : null
  return (
    <section className="border-b border-line py-5">
      <h2 className="text-base font-semibold">{t('People in one call')}</h2>
      <p className="mt-0.5 max-w-[560px] text-sm text-muted">
        {t('The most people in any one voice channel’s call, in every server, so one big call can’t take the whole machine: everyone talking is sent to everyone listening, so a call costs its talkers times its people. Joining a call at it says it’s full. Nobody passes it, moderators included, since it’s the machine’s. A server can set a lower number for a channel. A stage holds what its speakers leave room for; calls in DMs and groups aren’t counted.')}
      </p>
      <label htmlFor="channel-people" className={`${labelClass} mt-3.5`}>{t('People in one call')}</label>
      <div className="flex items-center gap-3">
        <input id="channel-people" type="number" inputMode="numeric" min={CALL_CHANNEL_PEOPLE_MIN} max={CALL_CHANNEL_PEOPLE_MAX} value={value} onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onEnter() }} aria-describedby={over ? 'channel-people-warn' : undefined}
          className="box-border h-12 w-[120px] rounded-10 border border-edge bg-surface px-4 text-[15px] text-ink outline-none focus:border-accent" />
        <span className="text-sm text-muted">{t('in any one call')}</span>
      </div>
      <ProposalButton proposal={proposal} onUse={onUseProposal} />
      {over && size && (
        <p id="channel-people-warn" role="status" className={`mt-2 flex max-w-[640px] items-start gap-2 text-[13px] leading-snug ${forwarded > size.budget * 1.5 ? 'text-danger' : 'text-warn'}`}>
          <span className="mt-px flex shrink-0"><WarningIcon size={15} /></span>
          {[
            t('With {{talking}} talking, {{people}} in one call sends up to {{forwarded, number}} voices, past the {{budget, number}} the load test carried on a machine this size.', { talking, people: n, forwarded, budget: size.budget }),
            ...(fits ? [t('{{fits}} keeps within it.', { fits })] : []),
            t('Past it, every call on {{instance}} can break up.', { instance: name }),
          ].join(' ')}
        </p>
      )}
      {size && (
        <div className="mt-4 max-w-[720px] rounded-2xl border border-line bg-surface px-4 py-4 md:px-5">
          <h3 className="text-sm font-semibold">{t('How it’s worked out')}</h3>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">
            {t('A call sends each voice to everyone else in it. One channel of {{carried}} all talking is what the load test carried on a machine this size: {{carried}} × {{others}} = {{budget, number}} voices sent. With {{talking}} talking at once, that leaves room for {{budget, number}} ÷ {{talking}} + 1 people, about {{proposed}}. On 2 vCPUs the droplet run carried 15 talking to 60 in one call cleanly, and lost a third of the sound at 150.', { carried: carried ?? '…', others: carried ? carried - 1 : '…', budget: size.budget, talking: size.talking, proposed: size.proposed })}
          </p>
          <p className="mt-2.5 text-[12px] leading-snug text-muted">{biggest ? t('The biggest call now: {{count}} people, in {{channel}}.', { count: biggest.used, channel: biggest.channelName, defaultValue_one: 'The biggest call now: {{count}} person, in {{channel}}.' }) : t('Nobody is in a call right now.')}</p>
        </div>
      )}
    </section>
  )
}

type LimitText = Record<keyof CallLimits, string>
const limitText = (l: CallLimits): LimitText => ({ people: String(l.people), cameras: String(l.cameras), screens: String(l.screens) })
const sameLimits = (a: CallLimits, b: CallLimits) => a.people === b.people && a.cameras === b.cameras && a.screens === b.screens
/** What was typed, as limits; null while a field isn't a whole number in range. */
function parseLimits(typed: LimitText): CallLimits | null {
  const one = (k: keyof CallLimits) => { const n = Number(typed[k]); return typed[k].trim() !== '' && Number.isInteger(n) && n >= 0 && n <= CALL_LIMIT_MAX ? n : null }
  const people = one('people'), cameras = one('cameras'), screens = one('screens')
  return people === null || cameras === null || screens === null ? null : { people, cameras, screens }
}

/** Three limits (0.9.0): people in calls, cameras on and screen shares at once. Saved from the page's bar. */
function CallLimitsFields({ heading, id, description, value, onChange, onEnter, first }: {
  heading: string; id: string; description: string; value: LimitText; onChange: (value: LimitText) => void; onEnter: () => void
  // The page's first section: the header's own space is above it
  first?: boolean
}) {
  const { t } = useTranslation('admin')
  const field = (k: keyof CallLimits, label: string) => (
    <div>
      <label htmlFor={`${id}-${k}`} className={labelClass}>{label}</label>
      <input id={`${id}-${k}`} type="number" inputMode="numeric" min={0} max={CALL_LIMIT_MAX} value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter') onEnter() }}
        className="box-border h-12 w-[120px] rounded-10 border border-edge bg-surface px-4 text-[15px] text-ink outline-none focus:border-accent" />
    </div>
  )
  return (
    <section className={`border-b border-line ${first ? 'pb-5' : 'py-5'}`}>
      <h2 className="text-base font-semibold">{heading}</h2>
      <p className="mt-0.5 max-w-[560px] text-sm text-muted">{description}</p>
      <div className="mt-3.5 flex flex-wrap items-end gap-3">
        {field('people', t('People in calls'))}{field('cameras', t('Cameras on'))}{field('screens', t('Screen shares'))}
      </div>
    </section>
  )
}

/** What a step says: resolution, frame rate, bitrate and what one viewer costs an hour. */
export function stepWords(step: VideoStep) {
  const mbit = step.bitrate / 1e6
  const gb = gbPerHour(step)
  return i18n.t('{{width}} × {{height}}, {{fps}} fps, up to {{mbit}} Mbit/s · about {{gb}} GB an hour per viewer', { width: step.width, height: step.height, fps: step.fps, mbit: mbit % 1 ? decimals(mbit, 1) : mbit, gb: decimals(gb, gb < 1 ? 2 : 1) })
}

/** A slider over the video steps (0.9.0), saved when let go. */
// A video step's short name: the frame rate too where two steps share a resolution
const videoName = (step: VideoStep, steps: readonly VideoStep[]) => (steps.some((s) => s.label === step.label && s.id !== step.id) ? i18n.t('{{label}} at {{fps}} fps', { label: step.label, fps: step.fps }) : step.label)

/**
 * What a voice step is and what one listener costs: megabytes an hour of someone talking (silence sends next to nothing).
 * The step's own words (`sounds`) are the shared package's (VOICE_STEPS), looked up in the catalog as they are.
 */
const voiceWords = (step: VoiceStep) =>
  i18n.t('{{sounds}}. Up to {{kbps}} kbps: about {{mb}} MB for each listener in an hour of talking, and up to as much again for the copy sent against lost packets.', { sounds: i18n.t(step.sounds), kbps: step.bitrate / 1000, mb: Math.round(gbPerHour(step) * 1000) })

function QualitySlider<S extends { id: string; label: string }>({ id, label, steps, value, saving, onChange, words, name = (s) => s.label }: {
  id: string; label: string; steps: readonly S[]; value: string; saving: boolean; onChange: (id: string) => void
  // What a step is and costs, under the slider; and its short name beside the label
  words: (step: S) => string; name?: (step: S, steps: readonly S[]) => string
}) {
  const at = Math.max(0, steps.findIndex((s) => s.id === value))
  const [pos, setPos] = useState(at)
  useEffect(() => setPos(at), [at])
  const step = steps[pos]
  const commit = () => { if (pos !== at) onChange(steps[pos].id) }
  return (
    <div className="mt-4 max-w-[560px]">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold">{label}</label>
        <span className="text-sm font-semibold">{name(step, steps)}</span>
      </div>
      <input id={id} type="range" min={0} max={steps.length - 1} step={1} value={pos} disabled={saving}
        aria-valuetext={words(step)} onChange={(e) => setPos(Number(e.target.value))}
        onMouseUp={commit} onTouchEnd={commit} onKeyUp={commit} onBlur={commit}
        className="mt-2 w-full accent-[rgb(var(--accent))]" />
      <p className="mt-1 text-[13px] text-muted">{words(step)}</p>
    </div>
  )
}
