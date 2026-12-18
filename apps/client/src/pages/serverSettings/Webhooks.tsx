import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { WebhookEvents, tk, type OutgoingWebhookView, type WebhookDeliveryView, type WebhookEventName } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { timeAgo, useMinute } from '../../lib/time'
import { useServerStore } from '../../stores/serverStore'
import { BackChevron } from '../../components/ui/BackChevron'
import { CheckboxInput } from '../../components/ui/Checkbox'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'
import { Bone, Bones, useSettle } from '../../components/ui/Bones'
import { PageHeader } from '../../components/layout/SettingsPage'
import { useUnsaved } from '../../lib/leaveGuard'
import { labelList } from '../../lib/clock'

type Hook = OutgoingWebhookView & { hiddenChannels: number }
type TestResult = { ok: boolean; status: number | null; error: string | null; ms: number }

const WEBHOOK_EVENT_LABELS: [WebhookEventName, string][] = [
  [WebhookEvents.MESSAGE_POSTED, tk('A message is posted')],
  [WebhookEvents.MESSAGE_EDITED, tk('A message is edited')],
  [WebhookEvents.MESSAGE_DELETED, tk('A message is deleted')],
  [WebhookEvents.MEMBER_JOINED, tk('A member joins')],
  [WebhookEvents.MEMBER_LEFT, tk('A member leaves')],
  [WebhookEvents.CHANNEL_CREATED, tk('A channel is made')],
  [WebhookEvents.CHANNEL_UPDATED, tk('A channel is changed')],
  [WebhookEvents.CHANNEL_DELETED, tk('A channel is deleted')],
]
const ADDRESS_EXAMPLE = 'https://example.org/hooks/slandr' // i18n-english: an address, as typed
const lock = (label: string) => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label={label} role="img"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
const pill = 'inline-flex h-5 items-center rounded-pill px-2 text-[11px] font-bold uppercase tracking-wider'
const smallButton = 'h-9 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover'
const answerOf = (d: { ok: boolean; status: number | null; error: string | null; ms: number | null }) => {
  if (d.error) return d.error
  if (!d.status) return i18n.t('Waiting to be sent')
  const status = `${d.status}${d.ok ? ' OK' : ''}` // i18n-english: HTTP's own answer, as the receiver gave it
  return d.ms != null ? i18n.t('{{status}} · {{ms}} ms', { status, ms: d.ms }) : status
}

/** The signing secret, with Copy: shown when a webhook is made or its secret reset. */
function SecretDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [note, setNote] = useState('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret)
      setNote(t('Copied.'))
    } catch {
      setNote(t('Select the secret and copy it.'))
    }
  }
  return (
    <Modal title={t('Copy the signing secret')} onClose={onClose} width={560}>
      <p className="mb-4 text-sm leading-relaxed text-muted"><Trans t={t}>Every call is signed with this secret, so your server can check it really came from here and wasn't replayed. This is the only time it's shown; <strong>Reset secret</strong> makes a new one if it leaks.</Trans></p>
      <div className="flex gap-2">
        <input aria-label={t('The signing secret')} readOnly value={secret} onFocus={(e) => e.currentTarget.select()}
          className="h-12 min-w-0 flex-1 rounded-xl border border-edge bg-paper px-3.5 font-mono text-[13px] outline-none focus:border-accent" />
        <button onClick={() => void copy()} className={`${primaryButton} h-12 rounded-xl`}>{t('Copy')}</button>
      </div>
      {note && <p role="status" className="mt-2 text-[13px] text-muted">{note}</p>}
      <p className="mt-4 text-[13px] leading-relaxed text-muted">{t('How to check a signature is in the API docs, under Webhooks.')}</p>
      <div className="mt-6 flex justify-end">
        <button onClick={onClose} className={primaryButton}>{t("I've copied it")}</button>
      </div>
    </Modal>
  )
}

/** Making a webhook, or changing one: its name, address, events and the channels its messages come from. */
function WebhookForm({ serverId, hook, onSaved, onCancel, onStale }: { serverId: string; hook?: Hook; onSaved: (hook: Hook, secret?: string) => void; onCancel: () => void; onStale?: (message: string) => void }) {
  const { t } = useTranslation('admin')
  const channels = useServerStore((s) => s.channels[serverId])
  const loadChannels = useServerStore((s) => s.loadChannels)
  useEffect(() => { if (!channels) void loadChannels(serverId) }, [channels, loadChannels, serverId])
  const [name, setName] = useState(hook?.name ?? '')
  const [url, setUrl] = useState(hook?.url ?? '')
  // (typed in, even the same address again: on one that's off, that chooses it again, fix round 4, read 3 N3)
  const [urlTyped, setUrlTyped] = useState(false)
  const [events, setEvents] = useState<WebhookEventName[]>(hook?.events ?? [WebhookEvents.MESSAGE_POSTED])
  const [channelIds, setChannelIds] = useState<string[]>(hook?.channelIds ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Changed and not saved: leaving asks first, as a save bar does (0.9.18, 5d)
  // (the events and channels as sets: ticking one off and on again puts it at the end, and that's no change)
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join()
  useUnsaved(name !== (hook?.name ?? '') || url !== (hook?.url ?? '') || !same(events, hook?.events ?? [WebhookEvents.MESSAGE_POSTED]) || !same(channelIds, hook?.channelIds ?? []))
  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item])
  const pickable = (channels ?? []).filter((c) => c.type !== 'category' && c.type !== 'pages')
  const privateTicked = pickable.filter((c) => c.isPrivate && channelIds.includes(c.id))
  const wantsMessages = events.some((e) => e.startsWith('message.'))

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const body = { name: name.trim(), url: url.trim(), events, channelIds }
      const base = `/api/servers/${serverId}/outgoing-webhooks`
      // An edit sends what changed: someone who can't see every channel it ticks may rename it, and is refused (with
      // the server's words, below) only for its address or channels (1.0.0). The address goes when it changed, or when
      // it was typed again on one that's off (when whoever gave it is gone, giving it again makes this person answer)
      const r = hook
        ? await api.patch<{ webhook: Hook; secret?: string }>(`${base}/${hook.id}`, {
          name: body.name, ...((body.url !== hook.url || (urlTyped && !hook.enabled)) && { url: body.url }), ...(!same(events, hook.events) && { events }), ...(!same(channelIds, hook.channelIds) && { channelIds }),
        })
        : await api.post<{ webhook: Hook; secret?: string }>(base, body)
      onSaved(r.webhook, r.secret)
    } catch (err) {
      // Someone else changed it meanwhile (409): the list is read again, with the server's words
      if (err instanceof ApiError && err.status === 409 && hook && onStale) return onStale(err.message)
      setError(err instanceof ApiError ? err.message : t('Could not save it.'))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void save() }} className="rounded-2xl border border-line bg-surface p-6">
      <h2 className="mb-4 text-[19px] font-semibold">{hook ? t('Edit {{name}}', { name: hook.name }) : t('New webhook')}</h2>
      <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
        <div>
          <label htmlFor="owh-name" className={labelClass}>{t('Name')}</label>
          <input id="owh-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required autoComplete="off" placeholder={t('Build dashboard')} className={inputClass} />
        </div>
        <div>
          <label htmlFor="owh-url" className={labelClass}>{t('Address to call')}</label>
          <input id="owh-url" type="url" value={url} onChange={(e) => { setUrl(e.target.value); setUrlTyped(true) }} maxLength={2048} required autoComplete="off" placeholder={ADDRESS_EXAMPLE} className={`${inputClass} font-mono text-[13px]`} />
          <p className="mt-1.5 text-[13px] text-muted">{t("HTTPS only. It can't be this machine or a private network address.")}</p>
        </div>
      </div>
      <fieldset className="mt-5">
        <legend className={labelClass}>{t('Send when')}</legend>
        <div className="grid gap-x-5 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
          {WEBHOOK_EVENT_LABELS.map(([event, label]) => (
            <label key={event} className="flex min-h-[40px] items-center gap-2.5 text-[15px]">
              <CheckboxInput checked={events.includes(event)} onChange={() => setEvents(toggle(events, event))} />
              {t(label)}
            </label>
          ))}
        </div>
      </fieldset>
      {wantsMessages && (
        <fieldset className="mt-5">
          <legend className={labelClass}>{t('Messages from')}</legend>
          {pickable.length === 0 && <p className="text-sm text-muted">{t('No channels yet.')}</p>}
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            {pickable.map((c) => (
              <label key={c.id} className="flex min-h-[40px] items-center gap-2 text-[15px]">
                <CheckboxInput checked={channelIds.includes(c.id)} onChange={() => setChannelIds(toggle(channelIds, c.id))} />
                {c.isPrivate && <span className="text-muted">{lock(t('Private'))}</span>}#{c.name}
              </label>
            ))}
          </div>
          {!!hook?.hiddenChannels && <p className="mt-1 text-[13px] text-muted">{t("Also {{count}} channels you can't see. Only someone who can see every channel it ticks can change its channels or address.", { count: hook.hiddenChannels, defaultValue_one: "Also a channel you can't see. Only someone who can see every channel it ticks can change its channels or address." })}</p>}
          {privateTicked.length > 0 && (
            <p role="note" className="mt-3 rounded-xl bg-warn/10 px-3.5 py-3 text-sm leading-relaxed">
              <strong>{t('{{channels}} are private.', { count: privateTicked.length, channels: labelList(privateTicked.map((c) => `#${c.name}`)), defaultValue_one: '{{channels}} is private.' })}</strong>{' '}
              {t("Their messages will leave this instance for the address above, where people who can't see those channels might read them.", { count: privateTicked.length, defaultValue_one: "Its messages will leave this instance for the address above, where people who can't see the channel might read them." })}
            </p>
          )}
          <p className="mt-2 text-[13px] text-muted">{t('Message text is sent only from the channels ticked here. Direct messages are never sent.')}</p>
        </fieldset>
      )}
      {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={secondaryButton}>{t('Cancel')}</button>
        <button type="submit" disabled={busy || !name.trim() || !url.trim() || events.length === 0} className={primaryButton}>{hook ? t('Save') : t('Create webhook')}</button>
      </div>
    </form>
  )
}

/** One webhook's last deliveries: when, which event, what the receiver answered. Never what was sent. */
function Deliveries({ serverId, hook, onBack, onChanged }: { serverId: string; hook: Hook; onBack: () => void; onChanged: () => void }) {
  const { t } = useTranslation('admin')
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const base = `/api/servers/${serverId}/outgoing-webhooks/${hook.id}`
  const [rows, setRows] = useState<WebhookDeliveryView[] | null>(null)
  const [test, setTest] = useState<TestResult | 'sending' | null>(null)
  const [error, setError] = useState('')
  const settling = useSettle(!!rows)
  const load = useCallback(() => {
    api.get<{ deliveries: WebhookDeliveryView[] }>(`${base}/deliveries`).then((r) => setRows(r.deliveries)).catch(() => setError(t('Could not load the deliveries.')))
  }, [base, t])
  useEffect(load, [load])
  const sendTest = async () => {
    setTest('sending')
    try {
      setTest(await api.post<TestResult>(`${base}/test`))
    } catch (err) {
      setTest(null)
      setError(err instanceof ApiError ? err.message : t('Could not send it.'))
    }
    load()
  }
  const turnOn = async () => {
    try {
      await api.patch(base, { enabled: true })
      onChanged()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not turn it on.'))
    }
  }
  return (
    <>
      <button onClick={onBack} className="-ml-1 mb-2 inline-flex h-11 items-center gap-1.5 rounded-pill pl-1 pr-3 text-sm font-semibold text-accent hover:bg-hover md:h-10">
        <BackChevron />
        {t('Webhooks')}
      </button>
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h1 className="font-display text-[34px] font-semibold tracking-tight">{hook.name}</h1>
        <span className={`${pill} ${hook.enabled ? 'bg-ok/10 text-ok' : 'bg-danger-soft text-danger-ink'}`}>{hook.enabled ? (hook.failingSince ? t('Failing') : t('Working')) : t('Turned off')}</span>
        <span className="flex-1" />
        <button onClick={() => void sendTest()} disabled={test === 'sending'} className={smallButton}>{t('Send a test call')}</button>
        {!hook.enabled && <button onClick={() => void turnOn()} className={primaryButton}>{t('Turn back on')}</button>}
      </div>
      <p className="mb-5 break-all font-mono text-[13px] text-muted">{hook.url}</p>
      {!hook.enabled && (
        <p role="note" className="mb-5 rounded-xl bg-danger-soft px-3.5 py-3 text-sm leading-relaxed text-danger-ink">
          <strong>{hook.disabledAt ? t('Turned off {{when}}.', { when: timeAgo(hook.disabledAt) }) : t('Turned off.')}</strong> {hook.disabledReason ?? t('Someone turned it off.')} {t("Events since then weren't kept.")} {hook.disabledReason && hook.failingSince ? t('Fix the address, then turn it back on.') : ''}
        </p>
      )}
      {test && test !== 'sending' && (
        <p role="status" className={`mb-5 text-sm ${test.ok ? 'text-ok' : 'text-danger'}`}>
          <strong>{test.ok ? t('The test call arrived.') : t('The test call failed.')}</strong> <span className="text-ink-soft">{answerOf(test)}</span>
        </p>
      )}
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      {rows && rows.length === 0 && <EmptyState title={t('Nothing sent yet')}>{t('Send a test call, or wait for one of its events to happen.')}</EmptyState>}
      {!rows && !error && (
        <Bones label={t('Loading deliveries')}>
          <div className="rounded-2xl border border-line bg-surface px-5">
            <div className="flex h-10 items-center gap-4"><Bone className="h-3 w-[12%]" /><Bone className="h-3 w-[10%]" /><Bone className="h-3 w-[14%]" /><Bone className="ml-auto h-3 w-[8%]" /></div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex h-12 items-center gap-4 border-t border-line"><Bone className="h-3 w-[18%]" /><Bone className="h-3 w-[22%]" /><Bone className="h-3 w-[16%]" /><Bone className="ml-auto h-3 w-[4%]" /></div>
            ))}
          </div>
        </Bones>
      )}
      {rows && rows.length > 0 && (
        <div className={`overflow-x-auto rounded-2xl border border-line bg-surface px-5${settling ? ' settle' : ''}`}>
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead>
              <tr className="text-[13px] text-muted"><th className="h-10 font-semibold">{t('When')}</th><th className="font-semibold">{t('Event')}</th><th className="font-semibold">{t('Answer')}</th><th className="text-right font-semibold">{t('Tries')}</th></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t border-line">
                  <td className="h-12 pr-4 text-muted">{timeAgo(d.createdAt)}</td>
                  <td className="pr-4 font-mono text-[13px]">{d.event}</td>
                  <td className={`pr-4 font-semibold ${d.ok ? 'text-ok' : d.tries === 0 && !d.error ? 'text-muted' : 'text-danger'}`}>{d.tries === 0 && !d.error ? t('Waiting to be sent') : answerOf(d)}</td>
                  <td className="text-right text-muted">{d.tries}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-[13px] text-muted">{t('The last 50 deliveries are kept, without the message text. A failed call is tried again after 1 minute, 5 minutes, 30 minutes, then hourly; a webhook that fails for a day is turned off.')}</p>
    </>
  )
}

/**
 * Server settings → Webhooks (0.9.2): outgoing webhooks, the addresses this
 * instance calls when something happens in the server. Manage server.
 */
export function ServerWebhooksPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const base = `/api/servers/${serverId}/outgoing-webhooks`
  const [hooks, setHooks] = useState<Hook[] | null>(null)
  const [limit, setLimit] = useState(10)
  const [error, setError] = useState('')
  const [view, setView] = useState<{ kind: 'list' } | { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'deliveries'; id: string }>({ kind: 'list' })
  const [secret, setSecret] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'delete' | 'secret'; hook: Hook } | null>(null)
  const [busy, setBusy] = useState(false)
  const settling = useSettle(!!hooks)

  const load = useCallback(() => {
    api.get<{ webhooks: Hook[]; limit: number }>(base)
      .then((r) => { setHooks(r.webhooks); setLimit(r.limit) })
      .catch(() => setError(t('Could not load the webhooks.')))
  }, [base, t])
  useEffect(load, [load])

  const act = async (fn: () => Promise<void>, failure: string) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failure)
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  const current = 'id' in view ? hooks?.find((h) => h.id === view.id) : undefined
  if (view.kind === 'deliveries' && current) {
    return <Deliveries serverId={serverId} hook={current} onBack={() => setView({ kind: 'list' })} onChanged={load} />
  }
  const atLimit = !!hooks && hooks.length >= limit
  return (
    <>
      <PageHeader title={t('Webhooks')} sub={t("This instance calls your address when something happens in {{server}}: a message, someone joining, a channel changing. To post into a channel from outside instead, use that channel's own webhooks in Channel settings.", { server: serverName })} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      {view.kind === 'new' && <WebhookForm serverId={serverId} onCancel={() => setView({ kind: 'list' })} onSaved={(_h, s) => { load(); setView({ kind: 'list' }); if (s) setSecret(s) }} />}
      {view.kind === 'edit' && current && <WebhookForm serverId={serverId} hook={current} onCancel={() => setView({ kind: 'list' })} onSaved={() => { load(); setView({ kind: 'list' }) }} onStale={(message) => { load(); setView({ kind: 'list' }); setError(message) }} />}
      {view.kind === 'list' && (
        <>
          <div className="mb-6 flex flex-wrap items-center gap-3">
            <button onClick={() => setView({ kind: 'new' })} disabled={!hooks || atLimit} className={primaryButton}>{t('New webhook')}</button>
            {hooks && <span className="text-sm text-muted">{t('{{made}} of {{limit}}', { made: hooks.length, limit })}</span>}
          </div>
          {hooks && hooks.length === 0 && <EmptyState title={t('No webhooks yet')} />}
          {!hooks && !error && (
            <Bones label={t('Loading webhooks')}>
              {[0, 1].map((i) => (
                <div key={i} className={`flex flex-wrap items-start gap-4 py-4 ${i ? 'border-t border-line' : ''}`}>
                  <div className="min-w-0 flex-1 basis-[280px]">
                    <Bone className="my-[5px] h-3.5" style={{ width: i ? '24%' : '32%' }} />
                    <Bone className="mt-[9px] h-3" style={{ width: i ? '58%' : '72%' }} />
                    <Bone className="mt-[9px] h-3" style={{ width: '46%' }} />
                    <Bone className="mt-[9px] h-3 sm:hidden" style={{ width: '30%' }} />
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5"><Bone className="h-9 w-[92px] rounded-pill" /><Bone className="h-9 w-14 rounded-pill" /><Bone className="h-9 w-[108px] rounded-pill" /><Bone className="h-9 w-[72px] rounded-pill" /></div>
                </div>
              ))}
            </Bones>
          )}
          <ul className={`divide-y divide-line${settling ? ' settle-rows' : ''}`}>
            {hooks?.map((h) => (
              <li key={h.id} aria-label={h.name} className="flex flex-wrap items-start gap-4 py-4">
                <div className="min-w-0 flex-1 basis-[280px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">{h.name}</span>
                    <span className={`${pill} ${h.enabled ? (h.failingSince ? 'bg-warn/10 text-warn' : 'bg-ok/10 text-ok') : 'bg-danger-soft text-danger-ink'}`}>{h.enabled ? (h.failingSince ? t('Failing') : t('Working')) : t('Turned off')}</span>
                  </div>
                  <p className="break-all font-mono text-[13px] text-muted">{h.url}</p>
                  <p className="text-[13px] text-muted">
                    {t('{{count}} events', { count: h.events.length, defaultValue_one: '{{count}} event' })}
                    {h.events.some((e) => e.startsWith('message.')) && ` · ${t('messages from {{count}} channels', { count: h.channelIds.length + h.hiddenChannels, defaultValue_one: 'messages from {{count}} channel' })}`}
                    {' · '}{h.lastDeliveryAt ? t('last delivered {{when}}', { when: timeAgo(h.lastDeliveryAt) }) : t('nothing delivered yet')}
                  </p>
                  {!h.enabled && h.disabledReason && <p className="text-[13px] text-danger">{h.disabledReason}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  <button onClick={() => setView({ kind: 'deliveries', id: h.id })} className={smallButton}>{t('Deliveries')}</button>
                  <button onClick={() => setView({ kind: 'edit', id: h.id })} aria-label={t('Edit {{name}}', { name: h.name })} className={smallButton}>{t('Edit')}</button>
                  <button onClick={() => setConfirm({ kind: 'secret', hook: h })} className={smallButton}>{t('Reset secret')}</button>
                  <button onClick={() => setConfirm({ kind: 'delete', hook: h })} aria-label={t('Delete {{name}}', { name: h.name })} className={`${smallButton} text-danger`}>{t('Delete')}</button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {secret && <SecretDialog secret={secret} onClose={() => setSecret(null)} />}
      {confirm?.kind === 'secret' && (
        <Modal title={t("Reset {{name}}'s secret?", { name: confirm.hook.name })} onClose={() => setConfirm(null)}>
          <p className="text-sm leading-relaxed text-muted">{t("Calls signed with the secret it has now stop verifying at once. You'll get the new one to put in your receiver.")}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setConfirm(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button disabled={busy} className={primaryButton}
              onClick={() => void act(async () => { const r = await api.post<{ secret: string }>(`${base}/${confirm.hook.id}/secret`); setSecret(r.secret) }, t('Could not reset it.'))}>{t('Reset it')}</button>
          </div>
        </Modal>
      )}
      {confirm?.kind === 'delete' && (
        <Modal title={t('Delete {{name}}?', { name: confirm.hook.name })} onClose={() => setConfirm(null)}>
          <p className="text-sm leading-relaxed text-muted">{t('This instance stops calling its address, and calls still waiting are dropped.')}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setConfirm(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button disabled={busy} className={dangerButton}
              onClick={() => void act(async () => { await api.delete(`${base}/${confirm.hook.id}`); load() }, t('Could not delete it.'))}>{t('Delete it')}</button>
          </div>
        </Modal>
      )}
    </>
  )
}
