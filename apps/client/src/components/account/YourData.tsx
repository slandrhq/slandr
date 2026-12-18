import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { andList, formatLocale, formattedWords, shortDate } from '../../lib/clock'
import { useE2eeStore } from '../../stores/e2eeStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { decryptConversations, encryptedConversations, forgetRun, pausedRun, type ExportConversation, type ExportResult, type ExportState } from '../../lib/e2ee/exportDecrypt'
import { inputClass } from '../ui/Modal'

interface Export { id: string; status: 'making' | 'ready' | 'failed'; size: number | null; createdAt: string; readyAt: string | null; expiresAt: string | null }

const BASE = import.meta.env.VITE_API_URL ?? ''
/**
 * A download's size in thousands (KB, MB, as the instance counts them): in another language than English (0.9.20), its
 * own units and decimal mark by Intl, as lib/uploads' fileSize does; English's as they were written (accented in the
 * pseudo-language, as every formatter's words are).
 */
const mb = (bytes: number | null) => {
  if (bytes === null) return ''
  const [value, unit, digits] = bytes < 1_000_000 ? [Math.max(1, Math.round(bytes / 1000)), 'kilobyte', 0] : [bytes / 1_000_000, 'megabyte', bytes < 10_000_000 ? 1 : 0]
  const locale = formatLocale()
  if (locale && !/^en\b/i.test(locale)) return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  return formattedWords(unit === 'kilobyte' ? `${value} KB` : `${value.toFixed(digits)} MB`)
}
const pill = 'inline-flex h-11 shrink-0 items-center rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent disabled:opacity-50 md:h-10 md:px-4 md:text-sm'
const pillEdged = 'inline-flex h-11 shrink-0 items-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10'
const LOCK = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
const DOWN = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
const NOTE = <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="mt-0.5 shrink-0"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5h.01" /></svg>

type Local =
  | { phase: 'idle' }
  | { phase: 'running'; state: ExportState | null }
  | { phase: 'paused'; done: number }
  | { phase: 'ready'; result: ExportResult; url: string }
  | { phase: 'failed'; message: string }

/**
 * Download your data (5.17): a zip of your profile and settings, your own
 * messages in servers, every DM you're in (both sides) and your files.
 * Made in the background; kept 7 days; one a day.
 *
 * Encrypted conversations (0.9.18, board 18.28) are in it only as ciphertext, so this device, which holds the keys,
 * makes a second file of them, decrypted here (lib/e2ee/exportDecrypt.ts): two files, never one zip rewritten in
 * the browser. A device without the keys says so first, with the two ways to get them.
 */
export function YourData() {
  const { t } = useTranslation()
  const [last, setLast] = useState<Export | null | undefined>(undefined)
  const [error, setError] = useState('')
  const load = useCallback(() => api.get<{ export: Export | null }>('/api/users/me/export').then((r) => setLast(r.export)).catch(() => setLast(null)), [])
  useEffect(() => { void load() }, [load])
  // While it's being made, check every few seconds.
  useEffect(() => {
    if (last?.status !== 'making') return
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [last?.status, load])

  // The encrypted conversations, and whether this device can open them
  const ready = useE2eeStore((s) => s.ready)
  const device = useE2eeStore((s) => s.device)
  // The instance's name, or null while it isn't known (a sentence it would start then says "This instance" whole)
  const knownName = useInstanceStore((s) => s.info?.name ?? null)
  const instanceName = knownName ?? t('this instance')
  const [encrypted, setEncrypted] = useState<ExportConversation[]>([])
  // (asked once this browser is known to be a device or not: one that can't open them still says they exist)
  useEffect(() => { if (ready !== null) void encryptedConversations().then(setEncrypted, () => setEncrypted([])) }, [ready])
  const keyless = !device || device.status === 'pending'
  const [withoutThem, setWithoutThem] = useState(false)
  const [local, setLocal] = useState<Local>({ phase: 'idle' })
  const stop = useRef(false)
  // A run left partway, on this device: it picks up where it stopped
  useEffect(() => { if (ready && device) void pausedRun().then((p) => { if (p) setLocal((l) => (l.phase === 'idle' ? { phase: 'paused', done: p.done } : l)) }) }, [ready, device])
  useEffect(() => () => { stop.current = true }, [])
  useEffect(() => () => { if (local.phase === 'ready') URL.revokeObjectURL(local.url) }, [local])
  const total = encrypted.reduce((sum, c) => sum + c.count, 0)
  const offerHere = encrypted.length > 0 && !keyless

  const decrypt = async () => {
    stop.current = false
    setLocal({ phase: 'running', state: null })
    try {
      const result = await decryptConversations((state) => setLocal({ phase: 'running', state }), () => stop.current, instanceName)
      if (!result) {
        const p = await pausedRun()
        setLocal(p ? { phase: 'paused', done: p.done } : { phase: 'idle' })
        return
      }
      setLocal({ phase: 'ready', result, url: URL.createObjectURL(result.blob) })
    } catch (err) {
      setLocal({ phase: 'failed', message: err instanceof ApiError ? err.message : t('It stopped partway. What’s done is kept: try again to go on.') })
    }
  }
  const make = async () => {
    setError('')
    if (offerHere) void decrypt()
    try {
      const r = await api.post<{ export: Export }>('/api/users/me/export')
      setLast(r.export)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t start. Try again.'))
    }
  }
  const save = () => {
    if (local.phase !== 'ready') return
    const a = document.createElement('a')
    a.href = local.url
    a.download = `slandr-encrypted-conversations-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const instanceReady = last?.status === 'ready' && last.expiresAt && new Date(last.expiresAt).getTime() > Date.now()
  const started = last?.status === 'making' || local.phase !== 'idle'
  return (
    <section className="mt-9 rounded-14 border border-line bg-surface p-5">
      <h2 className="mb-1 font-display text-[22px] font-semibold">{t('Download your data')}</h2>
      <p className="mb-2 text-sm text-muted">{t('A zip of what this instance keeps about you:')}</p>
      <ul className="mb-4 list-disc space-y-0.5 pl-5 text-sm leading-relaxed text-ink-soft">
        <li>{t('Your profile, settings, friends and blocked people, badges, and the servers you’re in with your profile in each')}</li>
        <li>{t('Which rules and terms you accepted, and your answer to “Are you 18 or older?”')}</li>
        <li>{t('Your own messages in every server you wrote in, with their channel and time, servers you’ve left included')}</li>
        <li>{t('Every DM and group DM you’re in, both sides, and your own messages in groups you’ve left')}</li>
        {encrypted.length > 0 && (
          <li>
            <strong className="font-semibold text-ink">{t('Encrypted conversations, decrypted on this device')}</strong>
            <span className="block text-[13px] text-muted">{knownName
              ? t('{{conversations}}. {{instance}} only has them sealed; this device opens them into a file of its own, and they never go back to the instance readable.', { conversations: andList(encrypted.map((c) => c.title)), instance: knownName })
              : t('{{conversations}}. This instance only has them sealed; this device opens them into a file of its own, and they never go back to the instance readable.', { conversations: andList(encrypted.map((c) => c.title)) })}</span>
          </li>
        )}
        <li>{t('Files you uploaded (other people’s are listed by name)')}</li>
        <li>{t('Your reactions and poll votes')}</li>
        <li>{t('How you sign in and where you’re signed in (never a password or token)')}</li>
        <li>{t('Reports you made, and your versions of shared pages')}</li>
        <li>{t('Emoji, sounds and GIFs you uploaded to servers')}</li>
        <li>{t('How you became a Host, and your requests to host')}</li>
        <li>{t('Call problems and problems you reported in the last 30 days, with what your device sent')}</li>
        <li>{t('What’s kept because of a ban, if anything (not the codes themselves)')}</li>
      </ul>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}

      {/* A device without the keys (a new browser, not approved yet): said before anything starts, in the button's place */}
      {encrypted.length > 0 && keyless && !withoutThem && !instanceReady && last?.status !== 'making' ? (
        <Keyless onWithout={() => { setWithoutThem(true); void make() }} />
      ) : (
        <>
          {encrypted.length > 0 && keyless && !withoutThem && <div className="mb-3"><Keyless /></div>}
          {last?.status === 'making' && (
            <Step busy title={t('The instance’s part')} detail={t('Being made by {{instance}}. You can leave this page; it’ll be here, and emailed when email is set up.', { instance: instanceName })} />
          )}
          {instanceReady && (local.phase === 'running' || local.phase === 'paused') && (
            <Step title={t('The instance’s part')} detail={t('Made by {{instance}} · {{size}}', { instance: instanceName, size: mb(last!.size) })} />
          )}
          {local.phase === 'running' && (
            <Step busy title={t('Decrypting on this device')} detail={local.state ? t('{{conversation}} · {{done, number}} of {{count, number}} messages', { conversation: local.state.conversation, done: local.state.doneAll, count: local.state.totalAll, defaultValue_one: '{{conversation}} · {{done, number}} of {{count, number}} message' }) : t('Getting started…')}
              progress={local.state ? local.state.doneAll / Math.max(1, local.state.totalAll) : 0}
              action={<button type="button" onClick={() => { stop.current = true }} className={pillEdged}>{t('Stop')}</button>}
              note={t('Keep this tab open: it’s this device doing the work. If it closes, it picks up where it stopped next time.')} />
          )}
          {local.phase === 'paused' && (
            <Step title={t('Decrypting on this device, paused')} detail={t('{{count, number}} messages done, kept on this device until it’s finished.', { count: local.done, defaultValue_one: '{{count, number}} message done, kept on this device until it’s finished.' })}
              action={<span className="flex gap-2"><button type="button" onClick={() => void decrypt()} className={pill}>{t('Pick up where it stopped')}</button>
                <button type="button" onClick={() => void forgetRun().then(() => setLocal({ phase: 'idle' }))} className={pillEdged}>{t('Start over')}</button></span>} />
          )}
          {local.phase === 'failed' && <p role="alert" className="mt-3 text-sm text-danger">{local.message} <button type="button" onClick={() => void decrypt()} className="font-semibold underline">{t('Try again')}</button></p>}

          {instanceReady && local.phase !== 'running' && local.phase !== 'paused' && (
            <FileCard icon={DOWN} title={t('Your data from {{instance}}', { instance: instanceName })} detail={t('{{size}} · made by the instance · until {{date}}', { size: mb(last!.size), date: shortDate(last!.expiresAt!) })}
              action={<a href={`${BASE}/api/users/me/export/download`} className={`${pill} no-underline`}>{t('Download')}</a>} />
          )}
          {local.phase === 'ready' && (
            <>
              <FileCard icon={LOCK} title={t('Encrypted conversations, decrypted here')}
                detail={local.result.read === local.result.messages
                  ? t('{{size}} · {{conversations}}, {{count, number}} messages · made on this device, not kept anywhere', { size: mb(local.result.blob.size), conversations: t('{{count}} conversations', { count: local.result.conversations, defaultValue_one: '{{count}} conversation' }), count: local.result.messages, defaultValue_one: '{{size}} · {{conversations}}, {{count, number}} message · made on this device, not kept anywhere' })
                  : t('{{size}} · {{done, number}} of {{count, number}} messages', { size: mb(local.result.blob.size), done: local.result.read, count: local.result.messages, defaultValue_one: '{{size}} · {{done, number}} of {{count, number}} message' })}
                action={<button type="button" onClick={save} className={pill}>{t('Save')}</button>} />
              {local.result.unreadable.map((u) => (
                <p key={u.title} role="note" className="mt-2.5 flex gap-2.5 rounded-12 bg-warn/10 px-4 py-3 text-sm leading-normal text-ink">
                  {NOTE}<span>{t('{{count, number}} messages in {{conversation}} were sent before this device was added, and it has no keys for them. They’re listed in the file by date as “not readable on this device”. Your recovery key brings them back.', { count: u.count, conversation: u.title, defaultValue_one: '{{count, number}} message in {{conversation}} was sent before this device was added, and it has no keys for them. They’re listed in the file by date as “not readable on this device”. Your recovery key brings them back.' })}</span>
                </p>
              ))}
              {local.result.notShown.map((u) => (
                <p key={`n-${u.title}`} role="note" className="mt-2.5 flex gap-2.5 rounded-12 bg-warn/10 px-4 py-3 text-sm leading-normal text-ink">
                  {NOTE}<span>{t('{{count, number}} messages in {{conversation}} this version of Slandr can’t show (a newer Slandr’s, or one that didn’t arrive as it was sealed). They’re listed in the file by date.', { count: u.count, conversation: u.title, defaultValue_one: '{{count, number}} message in {{conversation}} this version of Slandr can’t show (a newer Slandr’s, or one that didn’t arrive as it was sealed). They’re listed in the file by date.' })}</span>
                </p>
              ))}
              <p className="mt-2.5 text-[13px] text-muted">{t('The second file is readable by anyone who has it: keep it somewhere safe.')}</p>
            </>
          )}
          {instanceReady && offerHere && local.phase === 'idle' && (
            <FileCard icon={LOCK} title={t('Encrypted conversations, decrypted here')} detail={t('{{conversations}}, {{count, number}} messages · made on this device', { conversations: t('{{count}} conversations', { count: encrypted.length, defaultValue_one: '{{count}} conversation' }), count: total, defaultValue_one: '{{conversations}}, {{count, number}} message · made on this device' })}
              action={<button type="button" onClick={() => void decrypt()} className={pill}>{t('Make it')}</button>} />
          )}

          {!started && !instanceReady && (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => void make()} disabled={last === undefined} className={pill}>{t('Make my download')}</button>
              <span className="text-[13px] text-muted">{last?.status === 'failed' ? t('The last one didn’t finish. Try again.') : t('It’s made in the background. One a day.')}</span>
            </div>
          )}
          {instanceReady && <p className="mt-2 text-[13px] text-muted">{t('One a day: for newer messages, make another tomorrow.')}</p>}
        </>
      )}
    </section>
  )
}

/** One step of the download while it's made: a tick when done, a spinner while working */
function Step({ title, detail, busy, progress, action, note }: { title: string; detail: string; busy?: boolean; progress?: number; action?: React.ReactNode; note?: string }) {
  return (
    <div role={busy ? 'status' : undefined} className="flex items-start gap-3 border-t border-line py-3.5">
      {busy
        ? <span aria-hidden="true" className="mt-0.5 h-[22px] w-[22px] shrink-0 animate-spin rounded-full border-2 border-accent border-r-transparent motion-reduce:animate-none" />
        : <span aria-hidden="true" className="mt-0.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-ok text-white"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span>}
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-semibold">{title}</p>
        <p className="text-[13px] text-muted">{detail}</p>
        {progress !== undefined && (
          <div role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="mt-2 h-1.5 overflow-hidden rounded-pill bg-track">
            <div className="h-full rounded-pill bg-accent" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        {note && <p className="mt-2 text-[13px] leading-normal text-muted">{note}</p>}
      </div>
      {action}
    </div>
  )
}

/** A file ready: what it is, and the button that takes it */
function FileCard({ icon, title, detail, action }: { icon: React.ReactNode; title: string; detail: string; action: React.ReactNode }) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-3 rounded-14 border border-line bg-paper px-4 py-3.5">
      <span className="shrink-0 text-accent-ink">{icon}</span>
      <span className="min-w-0 flex-1 basis-48">
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className="block text-[13px] text-muted">{detail}</span>
      </span>
      {action}
    </div>
  )
}

/** This device can't open the encrypted conversations (board 18.28's fourth state): the recovery key, or the download without them */
function Keyless({ onWithout }: { onWithout?: () => void }) {
  const { t } = useTranslation()
  const recover = useE2eeStore((s) => s.recover)
  const [typing, setTyping] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [wrong, setWrong] = useState(false)
  const use = async () => {
    setBusy(true)
    setWrong(false)
    try { if (!(await recover(key))) setWrong(true) } catch { setWrong(true) } finally { setBusy(false) }
  }
  return (
    <div role="note" className="flex gap-2.5 rounded-12 bg-warn/10 px-4 py-3.5 text-sm leading-normal text-ink">
      <span className="mt-0.5 shrink-0">{LOCK}</span>
      <div className="min-w-0 flex-1">
        <p>{onWithout
          ? <Trans t={t}><strong>This device can’t open your encrypted conversations.</strong> It has no keys for them yet. Approve it from a device you’re signed in on, or use your recovery key, and they’ll be added. Otherwise the download leaves them out.</Trans>
          : <Trans t={t}><strong>This device can’t open your encrypted conversations.</strong> It has no keys for them yet. Approve it from a device you’re signed in on, or use your recovery key, and they’ll be added. The instance’s download has them only sealed.</Trans>}</p>
        {typing && (
          <form onSubmit={(e) => { e.preventDefault(); void use() }} className="mt-3 flex flex-wrap gap-2">
            <label htmlFor="export-recovery" className="sr-only">{t('Your recovery key')}</label>
            <input id="export-recovery" autoFocus autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder={t('Your recovery key')} className={`${inputClass} min-w-0 flex-1 basis-56 font-mono`} />
            <button type="submit" disabled={busy || !key.trim()} className={pill}>{busy ? t('Opening…') : t('Use it')}</button>
            {wrong && <p role="alert" className="basis-full text-danger">{t('That isn’t this account’s recovery key.')}</p>}
          </form>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {!typing && <button type="button" onClick={() => setTyping(true)} className={pill}>{t('Use my recovery key')}</button>}
          {onWithout && <button type="button" onClick={onWithout} className={pillEdged}>{t('Make it without them')}</button>}
        </div>
      </div>
    </div>
  )
}
