import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { ATTACHMENT_LIMITS_MB, GifRatings, PREVIEW_SITES, tk, type GifRating, type InstanceInfo } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Switch } from '../../components/ui/Switch'
import { ChoiceDot, choiceGroup, choiceOption, radioKeys } from '../../components/ui/Choice'
import { PREVIEW_MARKS } from '../../lib/previewSites'
import { storageSize } from '../../lib/bytes'

/** One list's sites, as chips; a list that's off has its names in the quieter text color (not faded, which read below 4.5 to 1). */
function SiteChips({ list, label, dim }: { list: 'trusted' | 'looser'; label: string; dim: boolean }) {
  const { t } = useTranslation('admin')
  return (
    <ul aria-label={label} className="mt-3.5 flex flex-wrap gap-2">
      {PREVIEW_SITES.filter((s) => s.list === list).map((s) => (
        <li key={s.provider} className={`flex h-[30px] items-center gap-2 rounded-pill border border-line bg-surface pl-1.5 pr-3 text-[13px] font-semibold ${dim ? 'text-muted' : ''}`}>
          <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-5 px-0.5 text-[10px] font-bold text-white" style={{ background: PREVIEW_MARKS[s.provider].color }} aria-hidden="true">{PREVIEW_MARKS[s.provider].glyph}</span>
          {t(s.name)}
        </li>
      ))}
    </ul>
  )
}

/** /admin/messages: link previews and the largest file people can attach (6.7). */
export default function AdminMessages() {
  const { t } = useTranslation('admin')
  const instance = useInstanceStore((s) => s.info)
  const setInstance = useInstanceStore((s) => s.set)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const name = instance?.name ?? t('this instance')
  const previews = instance?.linkPreviews ?? true
  const looser = !!instance?.loosePreviews
  const limit = instance?.attachmentLimitMb ?? 25

  const save = async (changes: { linkPreviews?: boolean; loosePreviews?: boolean; attachmentLimitMb?: number }) => {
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

  return (
    <AdminLayout flow title={t('Messages')} subtitle={t('What people can share in messages on {{instance}}.', { instance: name })}>
      {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}

      <section className="border-b border-line pb-5">
        <div className="flex items-start justify-between gap-6">
          <div>
            <h2 className="text-base font-semibold">{t('Link previews')}</h2>
            <p className="mt-0.5 max-w-[560px] text-sm text-muted">
              {t('A preview for links to a short list of trusted sites. Slandr fetches each preview and its image itself, so nobody’s browser contacts those sites until they press play.')}
            </p>
          </div>
          <Switch label={t('Link previews')} on={previews} disabled={saving || !instance} onChange={(on) => void save({ linkPreviews: on })} />
        </div>
        <SiteChips list="trusted" label={t('Sites with previews')} dim={!previews} />
        <p className="mt-3 text-[13px] text-muted">
          {previews ? t('Links to other sites stay plain links. Everyone can also turn previews off for themselves in Appearance. Twitch needs the app below.') : t('Off: every link is a plain link, for everyone.')}
        </p>

        {/* The looser list (0.9.15): off until an Admin turns it on */}
        <div className="mt-6 flex items-start justify-between gap-6">
          <div>
            <h3 id="looser-heading" className="text-sm font-semibold">{t('More sites, pictures held back')}</h3>
            <p className="mt-0.5 max-w-[560px] text-sm text-muted">
              <Trans t={t}>Posts from these sites are anyone’s, so their cards show the title, who posted it and the post’s words, and any picture or player waits until someone presses <strong className="text-ink">Show picture</strong>. In a channel marked 18 and over it shows at once.</Trans>
            </p>
          </div>
          <Switch labelledBy="looser-heading" on={looser && previews} disabled={saving || !instance || !previews} onChange={(on) => void save({ loosePreviews: on })} />
        </div>
        <SiteChips list="looser" label={t('More sites, pictures held back')} dim={!previews || !looser} />
        <p className="mt-3 text-[13px] text-muted">
          {!previews ? t('Off with link previews.') : looser ? t('On: links to these sites get a card too.') : t('Off: links to these sites stay plain links.')}
        </p>
      </section>

      <TwitchSection />

      <section className="border-b border-line py-6">
        <h2 id="limit-heading" className="text-base font-semibold">{t('Largest file people can attach')}</h2>
        <p className="mt-0.5 max-w-[560px] text-sm text-muted">{t('For each file. People can attach files in servers where their roles include Attach files, and in direct messages.')}</p>
        {/* Phones: a stack of radio cards, so "25 MB" is never broken over two lines (0.9.13) */}
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="limit-heading" className={`mt-3.5 ${choiceGroup} md:inline-flex`}>
          {ATTACHMENT_LIMITS_MB.map((mb) => (
            <button key={mb} type="button" role="radio" aria-checked={limit === mb} disabled={saving || !instance} onClick={() => limit !== mb && void save({ attachmentLimitMb: mb })}
              className={`${choiceOption(limit === mb)} disabled:cursor-not-allowed md:px-[18px]`}>
              <ChoiceDot on={limit === mb} />{storageSize(mb * 1024 ** 2)}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[13px] text-muted">
          {limit >= 50
            ? t('Large files fill a small disk quickly. Profile photos and server icons stay at {{size}}. Files sent in messages are kept until the message is deleted.', { size: storageSize(8 * 1024 ** 2) })
            : t('Profile photos and server icons stay at {{size}}. Files sent in messages are kept until the message is deleted.', { size: storageSize(8 * 1024 ** 2) })}
        </p>
      </section>

      <KlipySection />

      <section className="py-6">
        <h2 className="text-base font-semibold">{t('Where files are kept')}</h2>
        <p className="mt-0.5 max-w-[560px] text-sm text-muted">
          <Trans t={t}>In the uploads storage set up for this instance: this machine’s disk by default, or an S3-compatible bucket with <code className="rounded bg-hover px-1 font-mono text-[13px]">STORAGE_DRIVER=s3</code> in deploy/.env (see the guide). Backups include them.</Trans>
        </p>
      </section>
    </AdminLayout>
  )
}

/**
 * Twitch previews (0.9.15), optional: Twitch answers only an app's own
 * requests, so it takes the Admin's free Twitch app. Slandr checks the pair
 * with Twitch before keeping it; the secret is sealed and never shown again.
 * A saved pair Twitch later refuses (a new secret made at dev.twitch.tv) is
 * said here, in place of On.
 */
function TwitchSection() {
  const { t } = useTranslation('admin')
  const [on, setOn] = useState<boolean | null>(null)
  const [refused, setRefused] = useState(false)
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api.get<{ twitch: boolean; refused?: boolean }>('/api/instance/twitch').then((r) => { setOn(r.twitch); setRefused(!!r.refused) }).catch(() => setStatus({ ok: false, text: t('Whether Twitch is set up didn’t load.') }))
  }, [t])
  const save = async (off: boolean) => {
    setBusy(true); setStatus(null)
    try {
      const r = await api.put<{ twitch: boolean }>('/api/instance/twitch', off ? { clientId: null } : { clientId: clientId.trim(), clientSecret: secret.trim() })
      setOn(r.twitch); setRefused(false); setClientId(''); setSecret('')
      setStatus({ ok: true, text: r.twitch ? t('Working. Twitch links get previews.') : t('Twitch links are plain links again.') })
    } catch (err) {
      setStatus({ ok: false, text: err instanceof ApiError ? err.message : t('That didn’t save.') })
    } finally { setBusy(false) }
  }
  return (
    <section aria-labelledby="twitch-heading" className="border-b border-line py-6">
      <div className="flex items-center gap-2">
        <h2 id="twitch-heading" className="text-base font-semibold">{t('Twitch previews')}</h2>
        <span className="rounded-pill bg-accent-soft px-2 py-0.5 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('Optional')}</span>
      </div>
      <p className="mt-1 max-w-[600px] text-sm text-muted">
        <Trans t={t}>Twitch only answers its registered apps. Register one for free at dev.twitch.tv (any name; the OAuth redirect can be <code className="rounded bg-hover px-1 font-mono text-[13px]">http://localhost</code>), then paste its Client ID and a new Client Secret here. Without them, Twitch links stay plain links.</Trans>
      </p>
      <div className="mt-4 grid max-w-[600px] gap-3 md:grid-cols-2">
        <label className="min-w-0">
          <span className="mb-1.5 block text-sm font-semibold">{t('Client ID')}</span>
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} placeholder={on ? t('Saved; paste a new one to replace it') : t('From your app at dev.twitch.tv')}
            className="h-11 w-full rounded-10 border border-edge bg-surface px-3.5 font-mono text-sm outline-none focus:border-accent" />
        </label>
        <label className="min-w-0">
          <span className="mb-1.5 block text-sm font-semibold">{t('Client Secret')}</span>
          <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" spellCheck={false} placeholder={on ? t('•••••••••••• (saved)') : t('Press New Secret there')}
            className="h-11 w-full rounded-10 border border-edge bg-surface px-3.5 font-mono text-sm outline-none focus:border-accent" />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-3">
        <button type="button" disabled={busy || !clientId.trim() || !secret.trim()} onClick={() => void save(false)} className="h-11 rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent disabled:opacity-50">{t('Save')}</button>
        {on && <button type="button" disabled={busy} onClick={() => void save(true)} className="h-11 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Turn off')}</button>}
      </div>
      {on && refused && !status && (
        <p role="alert" className="mt-3 max-w-[600px] text-sm text-danger">{t('Not working: Twitch refused the saved app, so Twitch links are plain links. Its secret may have been replaced at dev.twitch.tv: paste the Client ID and a new Client Secret, then Save.')}</p>
      )}
      {on !== null && !refused && !status && <p className="mt-3 text-[13px] text-muted">{on ? t('On: Twitch channels, clips and past broadcasts get previews, and play here when someone presses play.') : t('Off: Twitch links are plain links.')}</p>}
      {status && <p role={status.ok ? 'status' : 'alert'} className={`mt-3 text-sm ${status.ok ? 'text-ok' : 'text-danger'}`}>{status.text}</p>}
    </section>
  )
}

// GIF ratings (0.9.14), as Klipy's content filter sorts them
const RATING_NAMES: Record<GifRating, string> = { g: 'G', pg: 'PG', 'pg-13': 'PG-13', r: 'R' }
const GIF_RATING_WORDS: Record<GifRating, string> = {
  g: tk('For everyone: no swearing, violence, kisses or nudity.'),
  pg: tk('Mild swearing, cartoon violence, kisses and partial nudity.'),
  'pg-13': tk('Strong swearing, realistic violence and suggestive GIFs. Slandr’s choice unless you make one.'),
  r: tk('Graphic violence and strong sexual content too.'),
}

/**
 * GIF search through Klipy (0.7.7), optional: with a key, the GIF picker gets
 * a Search tab. Searches go through this server with nothing about people;
 * by Klipy's terms its GIFs aren't kept here, so they load from Klipy. Its
 * GIF ratings (0.9.14) set how far search may go.
 */
function KlipySection() {
  const { t } = useTranslation('admin')
  const on = useInstanceStore((s) => !!s.info?.gifSearch)
  const refresh = useInstanceStore((s) => s.refresh)
  const [key, setKey] = useState('')
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async (next: string | null) => {
    setBusy(true); setStatus(null)
    try {
      await api.put('/api/instance/klipy', { key: next })
      await refresh()
      setKey('')
      setStatus(next ? { ok: true, text: t('Working. The Search tab is on for everyone.') } : { ok: true, text: t('Search is off.') })
    } catch (err) {
      setStatus({ ok: false, text: err instanceof ApiError ? err.message : t('That didn’t save.') })
    } finally { setBusy(false) }
  }
  return (
    <section aria-labelledby="klipy-heading" className="border-b border-line py-6">
      <div className="flex items-center gap-2">
        <h2 id="klipy-heading" className="text-base font-semibold">{t('Searching GIFs with Klipy')}</h2>
        <span className="rounded-pill bg-accent-soft px-2 py-0.5 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('Optional')}</span>
      </div>
      <p className="mt-1 max-w-[600px] text-sm text-muted">
        <Trans t={t}>Everyone can save GIFs and use their servers’ GIFs without this. With a Klipy API key (free at klipy.com, one for this instance), the GIF picker also gets a <strong className="text-ink">Search</strong> tab.</Trans>
      </p>
      <ul className="mt-3 max-w-[600px] list-disc space-y-1 pl-5 text-sm text-ink-soft">
        <li>{t('Searches go through this server, so Klipy sees the instance, never who’s searching. Nothing about people is sent.')}</li>
        <li>{t('By Klipy’s terms, its GIFs aren’t kept here: a GIF someone picks loads from Klipy for the people who see it, and can’t be saved to Your GIFs.')}</li>
        <li>{t('The picker shows Klipy’s name, as its terms ask. No ads.')}</li>
      </ul>
      <div className="mt-4 flex max-w-[600px] flex-wrap items-end gap-3">
        <label className="min-w-[240px] flex-1">
          <span className="mb-1.5 block text-sm font-semibold">{t('Klipy API key')}</span>
          <input value={key} onChange={(e) => setKey(e.target.value)} placeholder={on ? t('•••••••••••• (saved; paste a new one to replace it)') : t('Paste the key from klipy.com')}
            className="h-11 w-full rounded-10 border border-edge bg-surface px-3.5 font-mono text-sm outline-none focus:border-accent" />
        </label>
        <button type="button" disabled={busy || !key.trim()} onClick={() => void save(key.trim())} className="h-11 rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent disabled:opacity-50">{t('Save key')}</button>
        {on && <button type="button" disabled={busy} onClick={() => void save(null)} className="h-11 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Turn off')}</button>}
      </div>
      {status && <p role={status.ok ? 'status' : 'alert'} className={`mt-3 text-sm ${status.ok ? 'text-ok' : 'text-danger'}`}>{status.text}</p>}
      <GifRatingChoice />
    </section>
  )
}

/** GIF ratings (0.9.14): how far Klipy's search may go, as films are rated. */
function GifRatingChoice() {
  const { t } = useTranslation('admin')
  const [rating, setRating] = useState<GifRating | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api.get<{ rating: GifRating }>('/api/instance/klipy').then((r) => setRating(r.rating)).catch(() => setError(t('The GIF ratings didn’t load.')))
  }, [t])
  const choose = async (next: GifRating) => {
    const before = rating
    setRating(next); setBusy(true); setError('')
    try { await api.put('/api/instance/klipy/rating', { rating: next }) }
    catch (err) { setRating(before); setError(err instanceof ApiError ? err.message : t('That didn’t save.')) }
    finally { setBusy(false) }
  }
  return (
    <div className="mt-6">
      <h3 id="gif-rating-heading" className="text-sm font-semibold">{t('GIF ratings')}</h3>
      <p className="mt-0.5 max-w-[600px] text-sm text-muted">{t('How far search may go, as films are rated. In a channel marked 18 and over, people who have said they’re 18 or older get R.')}</p>
      <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="gif-rating-heading" className={`mt-3 ${choiceGroup} md:inline-flex`}>
        {GifRatings.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={rating === r} disabled={busy || !rating} onClick={() => rating !== r && void choose(r)}
            className={`${choiceOption(rating === r)} disabled:cursor-not-allowed md:px-[18px]`}>
            <ChoiceDot on={rating === r} />{RATING_NAMES[r]}
          </button>
        ))}
      </div>
      {rating && <p className="mt-3 max-w-[600px] text-[13px] text-muted">{t(GIF_RATING_WORDS[rating])}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </div>
  )
}
