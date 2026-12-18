import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { api, ApiError } from '../../lib/api'
import type { Webhook } from '../../lib/types'
import { timeAgo, useMinute } from '../../lib/time'
import { Avatar } from '../ui/Avatar'
import { BotTag } from '../ui/BotTag'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { EmptyState } from '../ui/EmptyState'
import { ImageCropDialog } from '../dialogs/ImageCropDialog'
import { PageHeader } from '../layout/SettingsPage'
import { shortDateYear } from '../../lib/clock'
import { useUnsaved } from '../../lib/leaveGuard'

const made = shortDateYear

/** A webhook's URL, with Copy: shown when it's made or reset. */
function UrlDialog({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
  const { t } = useTranslation()
  const [note, setNote] = useState('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(webhook.url ?? '')
      setNote(t('Copied.'))
    } catch {
      setNote(t('Select the URL and copy it.'))
    }
  }
  // i18n-english: a command to paste as it is
  const example = `curl -X POST -H 'Content-Type: application/json' \\
  -d '{"content": "Build **passed** on main"}' \\
  '${webhook.url ?? ''}'`
  return (
    <Modal title={t("{{name}}'s URL", { name: webhook.name })} onClose={onClose} width={560}>
      <p className="mb-4 text-sm leading-relaxed text-muted"><Trans t={t}>Anything that can POST JSON to this URL posts in the channel as {{ name: webhook.name }}. Treat it like a password: this is the only time it's shown, and <strong>Reset URL</strong> makes a new one if it leaks.</Trans></p>
      <div className="flex gap-2">
        <input aria-label={t('The webhook URL')} readOnly value={webhook.url ?? ''} onFocus={(e) => e.currentTarget.select()}
          className="h-12 min-w-0 flex-1 rounded-xl border border-edge bg-paper px-3.5 font-mono text-[13px] outline-none focus:border-accent" />
        <button onClick={() => void copy()} className={`${primaryButton} h-12 rounded-xl`}>{t('Copy')}</button>
      </div>
      {note && <p role="status" className="mt-2 text-[13px] text-muted">{note}</p>}
      <pre className="mt-5 overflow-x-auto rounded-14 border border-line bg-surface px-4 py-3.5 text-[12px] leading-relaxed text-muted">{example}</pre>
      <div className="mt-6 flex justify-end">
        <button onClick={onClose} className={primaryButton}>{t('Done')}</button>
      </div>
    </Modal>
  )
}

function NameDialog({ title, initial, action, submit, onClose }: { title: string; initial?: string; action: string; submit: (name: string) => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation()
  const [name, setName] = useState(initial ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A name typed and not saved: leaving asks first (0.9.18, 5d)
  useUnsaved(name !== (initial ?? ''))
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); setBusy(true); setError(''); submit(name.trim()).catch((err) => { setError(err instanceof ApiError ? err.message : t('Could not save.')); setBusy(false) }) }}>
        <label htmlFor="webhook-name" className={labelClass}>{t('Name')}</label>
        <input id="webhook-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required autoComplete="off" placeholder={t('Build Bot')} className={inputClass} />
        <p className="mt-1.5 text-[13px] text-muted">{t('Its messages come from this name, with a Bot tag.')}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy || !name.trim()} className={primaryButton}>{action}</button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Channel settings → Webhooks (0.8.0): the channel's incoming webhooks,
 * each a URL that posts here as its own named author. Manage channels.
 */
export function ChannelWebhooks({ serverId, channelId, channelName }: { serverId: string; channelId: string; channelName: string }) {
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const { t } = useTranslation()
  const [webhooks, setWebhooks] = useState<Webhook[] | null>(null)
  const [limit, setLimit] = useState(10)
  const [error, setError] = useState('')
  const [dialog, setDialog] = useState<
    | { kind: 'new' }
    | { kind: 'url'; webhook: Webhook }
    | { kind: 'rename'; webhook: Webhook }
    | { kind: 'avatar'; webhook: Webhook }
    | { kind: 'reset'; webhook: Webhook }
    | { kind: 'delete'; webhook: Webhook }
    | null
  >(null)
  const [busy, setBusy] = useState(false)
  const base = `/api/servers/${serverId}/channels/${channelId}/webhooks`

  const load = useCallback(() => {
    api.get<{ webhooks: Webhook[]; limit: number }>(base)
      .then((r) => { setWebhooks(r.webhooks); setLimit(r.limit) })
      .catch(() => setError(i18n.t('Could not load the webhooks.')))
  }, [base])
  useEffect(load, [load])

  const act = async (fn: () => Promise<void>, failure: string) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failure)
      setDialog(null)
    } finally {
      setBusy(false)
    }
  }

  const atLimit = !!webhooks && webhooks.length >= limit
  return (
    <>
      <PageHeader title={t('Webhooks')} sub={t('A webhook is a URL that posts in {{channel}}. Give it to a build server, a monitor or any tool that can send JSON, and its messages appear here from the name you choose, with a Bot tag. Whoever has the URL can post, so keep it to yourself and reset it if it leaks.', { channel: `#${channelName}` })} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <button onClick={() => setDialog({ kind: 'new' })} disabled={!webhooks || atLimit} className={primaryButton}>{t('New webhook')}</button>
        {webhooks && <span className="text-sm text-muted">{t('{{number}} of {{total}}', { number: webhooks.length, total: limit })}</span>}
      </div>
      {webhooks && webhooks.length === 0 && <EmptyState title={t('No webhooks here yet')} />}
      <ul className="divide-y divide-line">
        {webhooks?.map((w) => (
          <li key={w.id} aria-label={w.name} className="flex items-start gap-4 py-4">
            <button onClick={() => setDialog({ kind: 'avatar', webhook: w })} aria-label={t("Change {{name}}'s picture", { name: w.name })} className="shrink-0 rounded-avatar hover:opacity-80">
              <Avatar id={w.userId} name={w.name} image={w.image} size={44} />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold">{w.name}</span>
                <BotTag />
                <button onClick={() => setDialog({ kind: 'rename', webhook: w })} className="text-[13px] font-semibold text-accent hover:underline">{t('Rename')}</button>
              </div>
              <p className="text-[13px] text-muted">
                <code>{w.prefix}…</code> · {t('{{count}} messages', { count: w.messageCount, defaultValue_one: '{{count}} message' })} · {w.lastUsedAt ? t('last used {{time}}', { time: timeAgo(w.lastUsedAt) }) : t('never used')}
              </p>
              <p className="text-[13px] text-muted">{w.createdBy ? t('Made {{date}} by {{name}}', { date: made(w.createdAt), name: w.createdBy }) : t('Made {{date}}', { date: made(w.createdAt) })}</p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row">
              <button onClick={() => setDialog({ kind: 'reset', webhook: w })} className="h-9 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover">{t('Reset URL')}</button>
              <button onClick={() => setDialog({ kind: 'delete', webhook: w })} aria-label={t('Delete {{name}}', { name: w.name })} className="h-9 rounded-pill border border-edge px-3.5 text-[13px] font-medium text-danger hover:bg-hover">{t('Delete')}</button>
            </div>
          </li>
        ))}
      </ul>

      {dialog?.kind === 'new' && (
        <NameDialog title={t('New webhook')} action={t('Make it')} onClose={() => setDialog(null)}
          submit={async (name) => {
            const r = await api.post<{ webhook: Webhook }>(base, { name })
            load()
            setDialog({ kind: 'url', webhook: r.webhook })
          }} />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog title={t('Rename {{name}}', { name: dialog.webhook.name })} initial={dialog.webhook.name} action={t('Save')} onClose={() => setDialog(null)}
          submit={async (name) => { await api.patch(`${base}/${dialog.webhook.id}`, { name }); load(); setDialog(null) }} />
      )}
      {dialog?.kind === 'url' && <UrlDialog webhook={dialog.webhook} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'avatar' && (
        <ImageCropDialog kind="avatar" onClose={() => setDialog(null)}
          onSave={async (picked) => { await api.uploadImage(`${base}/${dialog.webhook.id}/avatar`, picked); load() }}
          onRemove={dialog.webhook.image && !dialog.webhook.image.startsWith('letter:') ? async () => { await api.delete(`${base}/${dialog.webhook.id}/avatar`); load() } : undefined} />
      )}
      {dialog?.kind === 'reset' && (
        <Modal title={t("Reset {{name}}'s URL?", { name: dialog.webhook.name })} onClose={() => setDialog(null)}>
          <p className="text-sm leading-relaxed text-muted">{t("The URL it has now stops working at once. You'll get the new one to put wherever it's used.")}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setDialog(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button disabled={busy} className={primaryButton}
              onClick={() => void act(async () => { const r = await api.post<{ webhook: Webhook }>(`${base}/${dialog.webhook.id}/reset`); load(); setDialog({ kind: 'url', webhook: r.webhook }) }, t('Could not reset it.'))}>{t('Reset it')}</button>
          </div>
        </Modal>
      )}
      {dialog?.kind === 'delete' && (
        <Modal title={t('Delete {{name}}?', { name: dialog.webhook.name })} onClose={() => setDialog(null)}>
          <p className="text-sm leading-relaxed text-muted">{t('Its URL stops working. What it posted stays, from a deleted account.')}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setDialog(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button disabled={busy} className={dangerButton}
              onClick={() => void act(async () => { await api.delete(`${base}/${dialog.webhook.id}`); load(); setDialog(null) }, t('Could not delete it.'))}>{t('Delete it')}</button>
          </div>
        </Modal>
      )}
    </>
  )
}
