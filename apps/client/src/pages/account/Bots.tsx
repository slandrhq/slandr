import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { CONFIRM_WHY, withConfirm } from '../../components/account/ConfirmFirst'
import type { Bot } from '../../lib/types'
import { timeAgo, useMinute } from '../../lib/time'
import { Avatar } from '../../components/ui/Avatar'
import { Switch } from '../../components/ui/Switch'
import { BotTag } from '../../components/ui/BotTag'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'
import { ImageCropDialog } from '../../components/dialogs/ImageCropDialog'
import { PageHeader } from '../../components/layout/SettingsPage'
import { shortDateYear } from '../../lib/clock'

const made = shortDateYear
// What a program sends, as it sends it (code, never translated)
const BEARER = 'Authorization: Bearer …' // i18n-english: a header a program sends, as written
const SOCKET_AUTH = 'auth: { token }' // i18n-english: the socket's option, as written in code

/** A token, shown the one time it exists in the clear, with how to use it. */
function TokenDialog({ bot, token, onClose }: { bot: string; token: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [note, setNote] = useState('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token)
      setNote(t('Copied.'))
    } catch {
      setNote(t('Select the token and copy it.'))
    }
  }
  return (
    <Modal title={t('A token for {{bot}}', { bot })} onClose={onClose} width={560}>
      <p className="mb-4 text-sm text-muted">{t("This is the only time it's shown. Keep it where your program can read it and nobody else can; anyone holding it is {{bot}}.", { bot })}</p>
      <div className="flex gap-2">
        <input aria-label={t('The token')} readOnly value={token} onFocus={(e) => e.currentTarget.select()}
          className="h-12 min-w-0 flex-1 rounded-xl border border-edge bg-paper px-3.5 font-mono text-[14px] outline-none focus:border-accent" />
        <button onClick={() => void copy()} className={`${primaryButton} h-12 rounded-xl`}>{t('Copy')}</button>
      </div>
      {note && <p role="status" className="mt-2 text-[13px] text-muted">{note}</p>}
      <div className="mt-5 rounded-14 border border-line bg-surface px-4 py-3.5 text-[13px] leading-relaxed text-muted">
        <p className="mb-1.5 font-semibold text-ink">{t('Connecting')}</p>
        <p><Trans t={t}>Send it as <code className="rounded bg-paper px-1">{{ header: BEARER }}</code> on requests to <code className="rounded bg-paper px-1">{{ address: `${window.location.origin}/api/…` }}</code>, and as <code className="rounded bg-paper px-1">{{ auth: SOCKET_AUTH }}</code> when connecting the socket. The bot hears what the app hears and posts through the same routes.</Trans></p>
      </div>
      <div className="mt-6 flex justify-end">
        <button onClick={onClose} className={primaryButton}>{t('Done')}</button>
      </div>
    </Modal>
  )
}

/** Name and About, for a new bot or an edit. */
function BotForm({ title, initial, submit, onClose, onDone }: {
  title: string
  initial?: { name: string; bio: string }
  submit: (values: { name: string; bio: string }) => Promise<void>
  onClose: () => void
  onDone: string
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(initial?.name ?? '')
  const [bio, setBio] = useState(initial?.bio ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await submit({ name: name.trim(), bio: bio.trim() })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save.'))
      setBusy(false)
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        <label htmlFor="bot-name" className={labelClass}>{t('Name')}</label>
        <input id="bot-name" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={64} required autoComplete="off" className={inputClass} />
        <label htmlFor="bot-bio" className={`${labelClass} mt-4`}>{t('About')}</label>
        <textarea id="bot-bio" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={190} rows={3} placeholder={t('What it does, and what it sends where.')}
          className={`${inputClass} h-auto resize-none py-3 leading-relaxed`} />
        <p className="mt-1.5 text-[13px] text-muted">{t('Shown on its card, and to whoever adds it to a server. Say what leaves the instance, if anything does.')}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy || name.trim().length < 2} className={primaryButton}>{onDone}</button>
        </div>
      </form>
    </Modal>
  )
}

function ConfirmDialog({ title, body, action, onConfirm, onClose }: { title: string; body: string; action: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-sm leading-relaxed text-muted">{body}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button disabled={busy} className={dangerButton}
          onClick={async () => { setBusy(true); setError(''); try { await onConfirm() } catch (err) { setError(err instanceof ApiError ? err.message : t('Could not do that.')); setBusy(false) } }}>
          {action}
        </button>
      </div>
    </Modal>
  )
}

/**
 * Your account → Bots (0.8.0): the bots you've made, their tokens, and
 * their add links. A bot is an account for a program: it connects with a
 * token instead of signing in and does what its roles in each server allow.
 */
export function BotsSettings() {
  const { t } = useTranslation()
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const [bots, setBots] = useState<Bot[] | null>(null)
  const [limit, setLimit] = useState(0)
  // Make bots (0.9.0): an instance permission. Without it you keep and manage
  // the bots you have, and this page says why there's no New bot.
  const [allowed, setAllowed] = useState(true)
  const [error, setError] = useState('')
  const [dialog, setDialog] = useState<
    | { kind: 'new' }
    | { kind: 'edit'; bot: Bot }
    | { kind: 'token'; bot: string; token: string }
    | { kind: 'avatar'; bot: Bot }
    | { kind: 'delete'; bot: Bot }
    | { kind: 'revoke'; bot: Bot; tokenId: string; prefix: string }
    | null
  >(null)
  const [note, setNote] = useState<{ id: string; text: string } | null>(null)

  const load = useCallback(() => {
    api.get<{ bots: Bot[]; limit: number; allowed: boolean }>('/api/bots/mine')
      .then((r) => { setBots(r.bots); setLimit(r.limit); setAllowed(r.allowed) })
      .catch(() => setError(i18n.t('Could not load your bots.')))
  }, [])
  useEffect(load, [load])

  const copyLink = async (bot: Bot) => {
    try {
      await navigator.clipboard.writeText(bot.addLink)
      setNote({ id: bot.id, text: bot.public ? t('Link copied. Whoever runs a server can open it to add the bot.') : t('Link copied. It isn’t public yet, so only you can use it to add the bot.') })
    } catch {
      setNote({ id: bot.id, text: t('Select the link and copy it.') })
    }
  }
  // Public (0.10.0): off, the bot goes only where you or an instance Admin put it
  const setPublic = async (bot: Bot, on: boolean) => {
    setError('')
    try {
      await api.patch(`/api/bots/${bot.id}`, { public: on })
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save that.'))
    }
  }
  const newToken = async (bot: Bot) => {
    setError('')
    try {
      const r = await withConfirm(CONFIRM_WHY.bot, () => api.post<{ token: string }>(`/api/bots/${bot.id}/tokens`))
      setDialog({ kind: 'token', bot: bot.name, token: r.token })
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not make a token.'))
    }
  }

  const atLimit = !!bots && bots.length >= limit
  return (
    <>
      <PageHeader title={t('Bots')} sub={t('A bot is an account for a program. It connects with a token instead of signing in, and in each server it does only what its roles allow. You add it to your servers from its link, and once it’s public, so can anyone who runs a server; you answer for what it does.')} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      <div className="mb-6 flex flex-wrap items-center gap-3">
        {allowed && <button onClick={() => setDialog({ kind: 'new' })} disabled={!bots || atLimit} className={primaryButton}>{t('New bot')}</button>}
        {bots && (!allowed
          ? <span className="text-sm text-muted">{t("Your rank on this instance doesn't let you make bots.")}{' '}{bots.length > 0 ? t('The ones you have keep working.') : t('An Admin can give your role Make bots.')}</span>
          : limit === 0
            ? <span className="text-sm text-muted">{t("This instance doesn't let people make bots.")}</span>
            : <span className="text-sm text-muted">{atLimit ? t('{{number}} of {{total}} · delete one to make another', { number: bots.length, total: limit }) : t('{{number}} of {{total}}', { number: bots.length, total: limit })}</span>)}
      </div>

      {bots && bots.length === 0 && allowed && limit > 0 && (
        <EmptyState title={t('No bots yet')}>{t('Make one, then give its token to the program that will run it.')}</EmptyState>
      )}
      <ul className="space-y-4">
        {bots?.map((bot) => (
          <li key={bot.id} aria-label={bot.name} className={`rounded-14 border border-line bg-surface p-4 ${bot.deactivatedAt ? 'opacity-70' : ''}`}>
            <div className="flex items-start gap-4">
              <button onClick={() => setDialog({ kind: 'avatar', bot })} aria-label={t("Change {{name}}'s picture", { name: bot.name })} className="shrink-0 rounded-avatar hover:opacity-80">
                <Avatar id={bot.id} name={bot.name} image={bot.image} size={56} />
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[17px] font-semibold">{bot.name}</span>
                  <BotTag />
                  {bot.deactivatedAt && <span className="rounded bg-track px-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-muted">{t('Deactivated')}</span>}
                  <button onClick={() => setDialog({ kind: 'edit', bot })} className="text-[13px] font-semibold text-accent hover:underline">{t('Edit')}</button>
                </div>
                <p className="mt-0.5 text-sm text-muted">{bot.bio || t('No About yet.')}</p>
                <p className="mt-1 text-[13px] text-muted">{t('Made {{date}} · in {{count}} servers', { date: made(bot.createdAt), count: bot.servers, defaultValue_one: 'Made {{date}} · in {{count}} server' })}</p>
              </div>
            </div>

            <div className="mt-4 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p id={`public-${bot.id}`} className="text-[15px] font-semibold">{t('Public')}</p>
                <p className="mt-0.5 text-[13px] text-muted">{t('Anyone who manages a server can add it. Off, only you can, or an instance Admin.')}</p>
              </div>
              <Switch labelledBy={`public-${bot.id}`} on={bot.public} onChange={(on) => void setPublic(bot, on)} />
            </div>

            <div className="mt-4">
              <label htmlFor={`add-link-${bot.id}`} className={labelClass}>{t('Add link')}</label>
              <div className="flex gap-2">
                <input id={`add-link-${bot.id}`} readOnly value={bot.addLink} onFocus={(e) => e.currentTarget.select()}
                  className="h-11 min-w-0 flex-1 rounded-xl border border-edge bg-paper px-3.5 text-[14px] outline-none focus:border-accent" />
                <button onClick={() => void copyLink(bot)} className={`${secondaryButton} h-11 rounded-xl`}>{t('Copy')}</button>
              </div>
              {note?.id === bot.id && <p role="status" className="mt-1.5 text-[13px] text-muted">{note.text}</p>}
            </div>

            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <h3 className="text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Tokens')}</h3>
                <button onClick={() => void newToken(bot)} disabled={bot.tokens.length >= 5} className="text-[13px] font-semibold text-accent hover:underline disabled:opacity-50">{t('New token')}</button>
              </div>
              {bot.tokens.length === 0 && <p className="text-sm text-muted">{t("No tokens: the bot can't connect. Make one.")}</p>}
              <ul className="divide-y divide-line">
                {bot.tokens.map((token) => (
                  <li key={token.id} className="flex items-center gap-3 py-2">
                    <code className="text-[14px]">{token.prefix}…</code>
                    <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{token.lastUsedAt
                      ? t('Made {{date}} · last used {{when}}', { date: made(token.createdAt), when: timeAgo(token.lastUsedAt) })
                      : t('Made {{date}} · never used', { date: made(token.createdAt) })}</span>
                    <button onClick={() => setDialog({ kind: 'revoke', bot, tokenId: token.id, prefix: token.prefix })} aria-label={t('Revoke the token {{prefix}}', { prefix: token.prefix })}
                      className="h-8 shrink-0 rounded-pill border border-edge px-3 text-[13px] font-medium hover:bg-hover">{t('Revoke')}</button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="mt-4 flex justify-end">
              <button onClick={() => setDialog({ kind: 'delete', bot })} className="text-[13px] font-semibold text-danger hover:underline">{t('Delete {{name}}…', { name: bot.name })}</button>
            </div>
          </li>
        ))}
      </ul>

      {dialog?.kind === 'new' && (
        <BotForm title={t('New bot')} onDone={t('Make it')} onClose={() => setDialog(null)}
          submit={async (values) => {
            const r = await withConfirm(CONFIRM_WHY.bot, () => api.post<{ bot: Bot; token: string }>('/api/bots', { name: values.name, ...(values.bio && { bio: values.bio }) }))
            load()
            setDialog({ kind: 'token', bot: r.bot.name, token: r.token })
          }} />
      )}
      {dialog?.kind === 'edit' && (
        <BotForm title={t('Edit {{name}}', { name: dialog.bot.name })} onDone={t('Save')} initial={{ name: dialog.bot.name, bio: dialog.bot.bio ?? '' }} onClose={() => setDialog(null)}
          submit={async (values) => {
            await api.patch(`/api/bots/${dialog.bot.id}`, { name: values.name, bio: values.bio || null })
            load()
            setDialog(null)
          }} />
      )}
      {dialog?.kind === 'token' && <TokenDialog bot={dialog.bot} token={dialog.token} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'avatar' && (
        <ImageCropDialog kind="avatar" onClose={() => setDialog(null)}
          onSave={async (picked) => { await api.uploadImage(`/api/bots/${dialog.bot.id}/avatar`, picked); load() }}
          onRemove={dialog.bot.image && !dialog.bot.image.startsWith('letter:') ? async () => { await api.delete(`/api/bots/${dialog.bot.id}/avatar`); load() } : undefined} />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog title={t('Delete {{name}}?', { name: dialog.bot.name })} action={t('Delete the bot')} onClose={() => setDialog(null)}
          body={t("It leaves every server it's in and its tokens stop working. What it posted stays, from a deleted account.")}
          onConfirm={async () => { await api.delete(`/api/bots/${dialog.bot.id}`); load(); setDialog(null) }} />
      )}
      {dialog?.kind === 'revoke' && (
        <ConfirmDialog title={t('Revoke {{prefix}}…?', { prefix: dialog.prefix })} action={t('Revoke it')} onClose={() => setDialog(null)}
          body={`${t("Anything connected with this token is disconnected at once, and it can't connect again.")} ${dialog.bot.tokens.length === 1 ? t('{{name}} will have no token until you make one.', { name: dialog.bot.name }) : ''}`}
          onConfirm={async () => { await api.delete(`/api/bots/${dialog.bot.id}/tokens/${dialog.tokenId}`); load(); setDialog(null) }} />
      )}
    </>
  )
}
