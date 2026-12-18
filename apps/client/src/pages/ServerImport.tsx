import { useCallback, useEffect, useRef, useState } from 'react'
import { Bone, BoneLines, Bones } from '../components/ui/Bones'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { DASHBOARD, InstancePermissions, RAID_DEFAULTS, hasInstanceAccess, tk, type LockValues, type SafetySettings, type ServerArchiveView } from '@slandr/shared'
import { api, ApiError, inBackground } from '../lib/api'
import { useAuthStore } from '../stores/authStore'
import { useServerStore } from '../stores/serverStore'
import { useInstanceStore } from '../stores/instanceStore'
import { InstanceLockup, Lockup } from '../components/brand/Logo'
import { BackChevron } from '../components/ui/BackChevron'
import { CheckboxInput } from '../components/ui/Checkbox'
import { inputClass, primaryButton, secondaryButton } from '../components/ui/Modal'
import { ProviderMark } from '../components/ui/ProviderButtons'
import { Textarea } from '../components/ui/Textarea'
import { useTitle } from '../lib/title'
import { usePage } from '../lib/pageMotion'
import { andList, dateMedium, formatNumber } from '../lib/clock'
import { storageSize } from '../lib/bytes'
import { known } from '../lib/known'

const BASE = import.meta.env.VITE_API_URL ?? ''
interface State {
  import: ServerArchiveView | null
  allowed: boolean
  slots: { free: boolean; limit: number | null; owned: number }
  maxBytes: number
  /** The link that adds a bot to a Discord server, from the application this instance signs in with (0.9.10) */
  discord: { botInvite: string | null }
}
const DISCORD = { kind: 'discord', name: 'Discord' } as const
/**
 * What the owner posts on Discord once the server is here (12.1), in the app's language (they edit it as they like).
 * Roles follow people only through the instance's own Sign in with Discord: without it, each makes an account.
 */
const announcement = (name: string, discordSignIn: boolean) => discordSignIn
  ? i18n.t('{{server}} has moved to {{host}}. Go to {{address}} and sign in with Discord: your roles come with you. This Discord server stays as the archive; new posts go there.', { server: name, host: window.location.hostname, address: window.location.origin })
  : i18n.t('{{server}} has moved to {{host}}. Go to {{address}} and make an account. This Discord server stays as the archive; new posts go there.', { server: name, host: window.location.hostname, address: window.location.origin })
// The import's steps (marked for the catalog, translated where they're drawn)
const IMPORT_STEP = { structure: tk('Channels, roles and emoji'), messages: tk('Messages'), files: tk('Files'), finishing: tk('Finishing') } as const
const TICK = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>

/** Upload with progress: fetch can't report how much of a body has gone. */
function send(file: File, onProgress: (fraction: number) => void) {
  return new Promise<ServerArchiveView>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const form = new FormData()
    form.append('file', file, file.name)
    xhr.open('POST', `${BASE}/api/server-imports`)
    xhr.withCredentials = true
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    xhr.onerror = () => reject(new Error(i18n.t('The upload was cut off. Check your connection and try again.')))
    xhr.onload = () => {
      let body: { import?: ServerArchiveView; message?: string } = {}
      try { body = JSON.parse(xhr.responseText) } catch { /* not JSON: a proxy's own error page */ }
      if (xhr.status === 201 && body.import) resolve(body.import)
      else reject(new Error(body.message ?? (xhr.status === 413 ? i18n.t('That archive is larger than this instance takes.') : i18n.t('The archive couldn’t be uploaded.'))))
    }
    xhr.send(form)
  })
}

/**
 * /import (0.9.2): a server brought in from an archive, as a new server
 * of your own. Choose the archive, read what it says it holds, confirm,
 * then watch it arrive. With ?from=discord (0.9.10): the owner's bot reads
 * their Discord server instead, and only its setup comes.
 */
export default function ServerImport() {
  const { t } = useTranslation()
  useTitle(t('Import a server'))
  const page = usePage()
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const fromDiscord = search.get('from') === 'discord'
  const [token, setToken] = useState('')
  const [guilds, setGuilds] = useState<{ id: string; name: string }[] | null>(null)
  const [guildId, setGuildId] = useState('')
  const [copied, setCopied] = useState(false)
  const loadServers = useServerStore((s) => s.loadServers)
  const [state, setState] = useState<State | null>(null)
  // The application the instance signs in with is its Admins' to open (Control panel → Sign-in);
  // anyone else given Import servers brings a bot of their own, and the token decides either way.
  const keepsSignIn = useAuthStore((s) => hasInstanceAccess(s.instance, InstancePermissions.MANAGE_ACCESS))
  // (0103-moving-day A, fix 1) Whoever can lock server settings is pointed to the locks, not told to ask an Admin (fix 2:
  // and can see the servers, since Control panel → Servers lists them, and a server's own lock is on its ⋯, only with View servers)
  const keepsLocks = useAuthStore((s) => hasInstanceAccess(s.instance, InstancePermissions.LOCK_SETTINGS) && hasInstanceAccess(s.instance, InstancePermissions.VIEW_SERVERS))
  const instanceBot = keepsSignIn ? state?.discord.botInvite ?? null : null
  // Whether people can sign in here with Discord (the public instance info): only then do their Discord roles follow
  // them onto the imported server. Without it, the page says so before the token, and "Tell your members" doesn't
  // promise it (an archive's import never asks)
  const discordSignIn = useInstanceStore((s) => !!s.info?.signInProviders.some((p) => p.kind === 'discord'))
  // (0103-moving-day A) What the server's link can make while registration is invite-only (Access): no accounts, or so many
  // each, said before the post; null while it makes as many as people need
  const linkAccounts = useInstanceStore((s) => !s.info || s.info.openRegistration ? null : !s.info.serverInvitesCreateAccounts ? 0 : s.info.serverInviteSignUps)
  const [uploading, setUploading] = useState<number | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The look whose Discord icon couldn't be shown: its letter instead
  const [iconFailed, setIconFailed] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const load = useCallback(() => api.get<State>('/api/server-imports').then(setState).catch(() => setError(t('Could not load this page.'))), [t])
  useEffect(() => { void load() }, [load])
  const job = state?.import ?? null
  const working = job?.status === 'working'
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => void load(), 2000)
    return () => clearInterval(timer)
  }, [working, load])
  // When it's done, the new server is in the list.
  const done = job?.status === 'ready'
  useEffect(() => { if (done) inBackground(loadServers()) }, [done, loadServers])
  // (0103-moving-day A, fix 1) The new server's own raid numbers, and whether an instance Admin keeps raid protection on
  // there (Safety settings kept on, read as Server settings → Safety reads it): the report's moving-day words follow
  // them. Defaults if either can't be read.
  const [raidHere, setRaidHere] = useState<{ serverId: string; joins: number; seconds: number; kept: boolean } | null>(null)
  const reportServer = done && job?.source === 'discord' ? job.serverId ?? null : null
  useEffect(() => {
    if (!reportServer) return
    let live = true
    void Promise.all([
      api.get<SafetySettings>(`/api/servers/${reportServer}/safety`).then((s) => s.raid, () => RAID_DEFAULTS),
      api.get<{ locks?: { safety?: { value: unknown } } }>(`/api/servers/${reportServer}/me`).then((a) => !!(a.locks?.safety?.value as LockValues['safety'] | undefined)?.raid, () => false),
    ]).then(([raid, kept]) => { if (live) setRaidHere({ serverId: reportServer, joins: raid.joins, seconds: raid.seconds, kept }) })
    return () => { live = false }
  }, [reportServer])

  const choose = async (file: File | undefined) => {
    if (!file || !state) return
    setError('')
    if (file.size > state.maxBytes) return setError(t('That archive is larger than the {{size}} an import takes. Export it without files.', { size: storageSize(state.maxBytes) }))
    setUploading(0)
    try {
      const uploaded = await send(file, setUploading)
      setConfirmed(false)
      setState({ ...state, import: uploaded })
    } catch (err) {
      setError(err instanceof Error ? err.message : t('The archive couldn’t be uploaded.'))
    } finally {
      setUploading(null)
      if (input.current) input.current.value = ''
    }
  }
  const act = async (fn: () => Promise<unknown>, failure: string) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failure)
    } finally {
      setBusy(false)
    }
  }
  const start = () => act(() => api.post(`/api/server-imports/${job!.id}/start`, { confirm: true }), t('Could not start the import.'))
  const clear = () => act(() => api.delete(`/api/server-imports/${job!.id}`), t('Could not do that.'))
  /** Try the bot token: the server it sees is described, or several are listed to choose from. */
  const lookAtDiscord = () => act(async () => {
    const res = await api.post<{ import?: ServerArchiveView; guilds?: { id: string; name: string }[] }>('/api/server-imports/discord', { token: token.trim(), ...(guildId ? { guildId } : {}) })
    if (res.guilds) { setGuilds(res.guilds); setGuildId(res.guilds[0]?.id ?? '') }
    else setGuilds(null)
    setConfirmed(false)
  }, t('Could not reach Discord.'))
  const copyAnnouncement = async () => {
    try { await navigator.clipboard.writeText(announcement(pv?.name ?? t('The server'), discordSignIn)); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* no clipboard: the text is there to select */ }
  }

  const p = job?.progress
  const pv = job?.preview
  // One bar for the whole import (0.9.19): its first step (channels, roles and emoji, counted as they're made) is all of
  // it for a Discord import or an archive without messages, a tenth before an archive's messages, which fill the rest
  const share = (pv?.messages ?? 0) > 0 ? 0.1 : 1
  const fraction = p && p.total > 0 ? Math.min(1, p.done / p.total) : 0
  const percent = !p ? 0 : Math.round(100 * (p.step === 'structure' ? fraction * share : p.step === 'messages' ? share + fraction * (1 - share) : p.step === 'finishing' ? 1 : fraction))
  const choosing = !job || job.status === 'failed' || job.status === 'cancelled'
  const discordJob = job?.source === 'discord' || pv?.source === 'discord'
  // (the moving-day paragraph waits for the server's own raid numbers, so it never says the wrong ones first)
  const raid = raidHere && raidHere.serverId === job?.serverId ? raidHere : null
  // The word under a number in what the archive or the bot says it holds (the number drawn above it)
  const countedWord = (what: 'channels' | 'roles' | 'emoji' | 'messages' | 'sounds' | 'events', count: number) => {
    switch (what) {
      case 'channels': return t('channels', { count })
      case 'roles': return t('roles', { count })
      case 'emoji': return t('emoji', { count })
      case 'messages': return t('messages', { count })
      case 'sounds': return t('sounds', { count })
      case 'events': return t('events to come', { count, defaultValue_one: 'event to come' })
    }
  }
  // Where a running import is: its step, the channel it's in, and how far through the messages
  const progressLine = (at: NonNullable<ServerArchiveView['progress']>) => {
    if (at.step === 'messages' && at.total > 0) {
      return at.label
        ? t('Messages in {{place}}: {{done}} of {{total}}', { place: at.label, done: formatNumber(at.done), total: formatNumber(at.total) })
        : t('Messages: {{done}} of {{total}}', { done: formatNumber(at.done), total: formatNumber(at.total) })
    }
    // (the server names a place only for the messages step)
    if (at.step === 'messages' && at.label) return t('Messages in {{place}}', { place: at.label })
    return t(known<string>(IMPORT_STEP, at.step, tk('Working')))
  }
  // What came in, once it's done: the things counted, joined as the language lists them, then what's next
  const reportLine = (r: NonNullable<ServerArchiveView['report']>, discord: boolean) => {
    const extra = [
      ...(r.sounds ? [t('{{count}} sounds', { count: r.sounds, defaultValue_one: '{{count}} sound' })] : []),
      ...(r.events ? [t('{{count}} events', { count: r.events, defaultValue_one: '{{count}} event' })] : []),
    ]
    if (discord) {
      const list = andList([t('{{count}} channels', { count: r.channels }), t('{{count}} roles', { count: r.roles }), ...extra, t('{{count}} emoji', { count: r.emoji })])
      return `${t('{{list}} are in.', { list })} ${t('Invite your members when you’re ready, or make the server public so they find it.')}`
    }
    // (the import's own "files": English said "files" for any number, where an attachment's count says "a file")
    const list = andList([t('{{messages}} messages in {{channels}} channels', { messages: formatNumber(r.messages), channels: r.channels }), t('{{count}} roles', { count: r.roles }), t('{{count}} emoji', { count: r.emoji }), ...extra, t('{{count}} files', { count: r.files, context: 'imported' })])
    const preparing = r.videos?.preparing
      ? ` ${t('{{count, number}} videos are still waiting its turn to be prepared: they fill in by themselves.', { count: r.videos.preparing, defaultValue_one: 'One video is still waiting its turn to be prepared: it fills in by itself.' })}`
      : ''
    const failed = r.videos?.failed
      ? ` ${t('{{count, number}} videos couldn’t be prepared.', { count: r.videos.failed, defaultValue_one: 'One video couldn’t be prepared.' })}`
      : ''
    return `${t('{{list}} are in, with their original dates.', { list })}${preparing}${failed} ${t('Invite your members when you’re ready.')}`
  }
  const title = working ? t('Importing {{server}}…', { server: pv?.name ?? t('your server') }) : done ? t('{{server}} is here', { server: pv?.name ?? t('Your server') }) : fromDiscord || discordJob ? (pv && job?.status === 'uploaded' ? t('{{server}}, as the bot sees it', { server: pv.name }) : t('Import from Discord')) : t('Import from an archive')

  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <header className="flex h-16 shrink-0 items-center border-b border-line px-4 sm:px-6">
        <Link to="/home" aria-label={t(DASHBOARD)} className="flex items-end gap-2.5 no-underline">
          <span className="hidden sm:block"><InstanceLockup /></span>
          <span className="sm:hidden"><Lockup height={34} /></span>
          <span className="mb-0.5 text-[13px] text-muted sm:hidden">{window.location.hostname}</span>
        </Link>
      </header>
      <main ref={page.ref} className={`flex flex-1 items-start justify-center px-4 pb-10 pt-2 sm:pt-6 ${page.className}`} style={page.style}>
        <div className="w-full max-w-[640px] rounded-2xl border border-line bg-surface p-6 md:p-9">
          <Link to="/home" state={{ dialog: 'create' }} className="-mt-3 flex h-11 w-fit items-center gap-1.5 text-sm font-medium text-ink no-underline"><BackChevron />{t('Create a server')}</Link>
          <h1 className="mt-0 font-display text-[30px] font-semibold tracking-tight">{title}</h1>
          {!state && !error && (
            <Bones label={t('Loading the import')} className="mt-3">
              <BoneLines lines={2} className="[&>span]:h-3.5 [&>span+span]:mt-2.5" />
              <Bone className="mt-5 h-[150px] w-full rounded-2xl" />
              <Bone className="mt-3 h-3" style={{ width: '58%' }} />
            </Bones>
          )}

          {state && !state.allowed && (
            <p className="mt-3 text-[15px] leading-relaxed text-ink-soft"><Trans t={t}>Importing a server is for people an Admin of this instance has allowed, since one import can write a great deal at once. Ask an Admin for the <strong>Import servers</strong> permission.</Trans></p>
          )}

          {state?.allowed && choosing && fromDiscord && (
            <>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-soft">{discordSignIn
                ? t('Your Discord server’s channels, roles and emoji become a new server here, with you as its Principal. Messages stay on Discord, and nobody’s account comes along: people sign in themselves, and their roles follow them.')
                : t('Your Discord server’s channels, roles and emoji become a new server here, with you as its Principal. Messages stay on Discord, and nobody’s account comes along.')}</p>
              <p className="mt-2 text-[13px] text-muted">{t('Bans don’t come across: the bans list stays on Discord. Ban here again anyone you need to.')}</p>
              {/* (0103-first-hour-2 S3) Discord's other guards don't come either: where their counterparts are here */}
              <p className="mt-2 text-[13px] text-muted"><Trans t={t}>AutoMod, the verification level and the rules screen don’t come across either. Here they’re <a href="https://docs.slandr.dev/moderators/safety" target="_blank" rel="noreferrer" className="font-semibold text-accent">Safety</a> (filters, links, spam limits, a wait for new members, and a minimum account age once your members are in) and <a href="https://docs.slandr.dev/moderators/onboarding" target="_blank" rel="noreferrer" className="font-semibold text-accent">Onboarding</a> (rules people accept before they post): set them up once the server is here.</Trans></p>
              <p className="mt-2 text-[13px] text-muted"><Trans t={t}>The whole evening, step by step: <a href="https://docs.slandr.dev/moderators/moving-from-discord" target="_blank" rel="noreferrer" className="font-semibold text-accent">Moving from Discord</a>.</Trans></p>
              {!discordSignIn && (
                <p role="note" className="mt-4 rounded-xl bg-warn/10 px-3.5 py-3 text-sm leading-relaxed">
                  {t('Sign in with Discord is off on {{host}}. Without it, your members’ roles don’t follow them: each signs up on their own, and you give roles here.', { host: window.location.hostname })}{' '}
                  {keepsSignIn
                    ? <Trans t={t}>You can turn it on in <Link to="/admin/sign-in" className="font-semibold text-accent">Control panel → Sign-in</Link> before you tell your members.</Trans>
                    : t('Ask an Admin of {{host}} to turn it on before you tell your members.', { host: window.location.hostname })}
                </p>
              )}
              {job?.status === 'failed' && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-sm leading-relaxed text-danger-ink"><strong>{t('The last import didn’t finish.')}</strong> {job.error} {t('Nothing was kept.')}</p>}
              {job?.status === 'cancelled' && <p role="status" className="mt-4 text-sm text-muted">{t('The last import was stopped, and what it had made was removed.')}</p>}
              {state.slots.free ? (
                <ol className="mt-4 divide-y divide-line">
                  <li className="flex gap-3.5 py-3.5"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-[13px] font-bold text-accent-ink">1</span><div className="min-w-0"><div className="text-[15px] font-semibold">{instanceBot ? t('Open the application {{host}} signs in with in Discord’s developer portal', { host: window.location.hostname }) : t('Open an application of yours in Discord’s developer portal')}</div><p className="mt-0.5 text-[13px] leading-normal text-muted"><Trans t={t}>Under <strong>Bot</strong>, choose <strong>Reset token</strong> and copy it. No intents are needed.</Trans> {instanceBot ? t('An application of your own works as well.') : t('Any application will do: New application, then Bot.')}</p></div></li>
                  <li className="flex gap-3.5 py-3.5"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-[13px] font-bold text-accent-ink">2</span><div className="min-w-0"><div className="text-[15px] font-semibold">{t('Add its bot to your Discord server')}</div><p className="mt-0.5 text-[13px] leading-normal text-muted">{t('It only needs to see channels. You can remove it as soon as the import is done.')}</p>{instanceBot && <a href={instanceBot} target="_blank" rel="noreferrer" className={`${secondaryButton} mt-2.5 inline-flex h-10 gap-2 text-sm`}><ProviderMark provider={DISCORD} size={16} />{t('Add the bot to a server')}</a>}<p className={`${instanceBot ? 'mt-2.5' : 'mt-1.5'} text-[13px] leading-normal text-muted`}>{instanceBot
                    ? <Trans t={t}>For an application of your own, in the portal: OAuth2 → URL generator, scope <code className="rounded bg-paper px-1">bot</code>, permission <strong>View Channels</strong>; open the link it makes.</Trans>
                    : <Trans t={t}>In the portal: OAuth2 → URL generator, scope <code className="rounded bg-paper px-1">bot</code>, permission <strong>View Channels</strong>; open the link it makes.</Trans>}</p></div></li>
                  <li className="flex gap-3.5 py-3.5"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-[13px] font-bold text-accent-ink">3</span><div className="min-w-0 flex-1"><label htmlFor="bot-token" className="text-[15px] font-semibold">{t('Paste the bot token')}</label><input id="bot-token" type="password" autoComplete="off" spellCheck={false} className={`${inputClass} mt-2.5 font-mono`} value={token} onChange={(e) => { setToken(e.target.value); setGuilds(null) }} aria-describedby="bot-token-help" />
                    <p id="bot-token-help" className="mt-2 text-[13px] text-muted">{t('Kept encrypted while the import runs, then deleted.')}</p>
                    {guilds && (
                      <fieldset className="mt-3"><legend className="text-[13px] font-semibold">{t('The bot is in {{count}} servers. Which one?', { count: guilds.length })}</legend>
                        {guilds.map((g) => <label key={g.id} className="mt-1.5 flex items-center gap-2.5 text-[15px]"><input type="radio" name="guild" value={g.id} checked={guildId === g.id} onChange={() => setGuildId(g.id)} className="h-4 w-4 accent-accent" />{g.name}</label>)}
                      </fieldset>
                    )}
                  </div></li>
                </ol>
              ) : (
                <p role="note" className="mt-5 rounded-xl bg-warn/10 px-3.5 py-3 text-sm leading-relaxed">{state.slots.limit !== null
                  ? t('An import makes a new server, and you have no server slot free ({{owned}} of {{limit}} in use).', { owned: state.slots.owned, limit: state.slots.limit })
                  : t('An import makes a new server, and you have no server slot free.')}</p>
              )}
              {state.slots.free && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[13px] text-muted">{state.slots.limit !== null
                    ? t('Uses one of your server slots: {{free}} of {{limit}} free.', { free: state.slots.limit - state.slots.owned, limit: state.slots.limit })
                    : t('Uses one of your server slots.')}</span>
                  <button onClick={() => void lookAtDiscord()} disabled={busy || token.trim().length < 10} className={primaryButton}>{guilds ? t('Use this server') : t('Look at the server')}</button>
                </div>
              )}
            </>
          )}

          {state?.allowed && choosing && !fromDiscord && (
            <>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-soft">{t('Bring a server over from another Slandr instance. It becomes a new server here, with you as its Principal.')}</p>
              {job?.status === 'failed' && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-sm leading-relaxed text-danger-ink"><strong>{t('The last import didn’t finish.')}</strong> {job.error} {t('Nothing was kept.')}</p>}
              {job?.status === 'cancelled' && <p role="status" className="mt-4 text-sm text-muted">{t('The last import was stopped, and what it had made was removed.')}</p>}
              {state.slots.free ? (
                <label htmlFor="import-file"
                  onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void choose(e.dataTransfer.files[0]) }}
                  className="mt-5 flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-faint bg-paper px-5 py-9 text-center focus-within:border-accent">
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-muted"><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></svg>
                  {uploading === null
                    ? <><span className="text-base font-semibold">{t('Drop an archive here, or choose a file')}</span><span className="text-[13px] text-muted">{t('A .zip made by Server settings → Export, up to {{size}}', { size: storageSize(state.maxBytes) })}</span></>
                    : <><span className="text-base font-semibold">{t('Uploading… {{percent}}%', { percent: Math.round(uploading * 100) })}</span>
                      <span role="progressbar" aria-label={t('Upload progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(uploading * 100)} className="mt-1 block h-2 w-full max-w-[320px] overflow-hidden rounded-full bg-track"><span className="block h-full bg-accent" style={{ width: `${uploading * 100}%` }} /></span></>}
                  <input ref={input} id="import-file" type="file" accept=".zip,application/zip" disabled={uploading !== null} onChange={(e) => void choose(e.target.files?.[0])} className="sr-only" />
                </label>
              ) : (
                <p role="note" className="mt-5 rounded-xl bg-warn/10 px-3.5 py-3 text-sm leading-relaxed">{state.slots.limit !== null
                  ? t('An import makes a new server, and you have no server slot free ({{owned}} of {{limit}} used).', { owned: state.slots.owned, limit: state.slots.limit })
                  : t('An import makes a new server, and you have no server slot free.')} {t('Delete or hand over a server, or ask an Admin for another slot.')}</p>
              )}
              <p className="mt-3 text-[13px] text-muted">{t('Uses one of your server slots. The upload is checked before anything is made.')}</p>
            </>
          )}

          {state?.allowed && job?.status === 'uploaded' && pv && pv.source === 'discord' && pv.discord && (
            <>
              <div className="mt-5 flex items-center gap-3 rounded-14 border border-line bg-paper p-3.5">
                {/* Its icon (0.9.19), fetched through this instance, never from Discord's CDN; the letter while there's none */}
                {pv.discord.icon && iconFailed !== job.id
                  ? <img src={`${BASE}/api/server-imports/${job.id}/icon`} alt="" width={44} height={44} onError={() => setIconFailed(job.id)} className="h-11 w-11 shrink-0 rounded-14 object-cover" />
                  : <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-14 bg-accent font-display text-2xl font-semibold text-on-accent">{pv.name.charAt(0).toUpperCase()}</span>}
                <div className="min-w-0">
                  <div className="truncate text-base font-semibold">{pv.name}</div>
                  <div className="text-[13px] text-muted">{pv.discord.members !== null
                    ? t('On Discord since {{year}} · {{count, number}} members · the bot can see it', { year: new Date(pv.discord.since).getFullYear(), count: pv.discord.members })
                    : t('On Discord since {{year}} · the bot can see it', { year: new Date(pv.discord.since).getFullYear() })}</div>
                </div>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
                {([['channels', pv.channels], ['roles', pv.roles], ['emoji', pv.emoji], ...(pv.sounds ? [['sounds', pv.sounds] as const] : []), ...(pv.events ? [['events', pv.events] as const] : [])] as const).map(([what, n]) => (
                  <div key={what}><dd className="text-[22px] font-semibold">{formatNumber(n)}</dd><dt className="text-[13px] text-muted">{countedWord(what, n)}</dt></div>
                ))}
                <div><dd className="text-[22px] font-semibold text-muted">—</dd><dt className="text-[13px] text-muted">{t('messages stay')}</dt></div>
              </dl>
              <p className="mt-4 text-[15px] leading-relaxed text-ink-soft">{discordSignIn
                ? <Trans t={t}><strong>What comes:</strong> categories and channels with their topics and permissions (forums, media channels and stages among them), roles in Discord’s order, custom emoji, the soundboard’s sounds and the events still to come. <strong>What stays:</strong> messages, forum posts, pins, threads, files, bans and the member list. Each person’s roles are granted when they sign in with Discord.</Trans>
                : <Trans t={t}><strong>What comes:</strong> categories and channels with their topics and permissions (forums, media channels and stages among them), roles in Discord’s order, custom emoji, the soundboard’s sounds and the events still to come. <strong>What stays:</strong> messages, forum posts, pins, threads, files, bans and the member list. You give people their roles here once they’ve joined.</Trans>}</p>
              {(pv.discord.stages > 0 || pv.discord.forums > 0) && (
                <p role="note" className="mt-3 rounded-xl bg-selected px-3.5 py-3 text-sm leading-relaxed">
                  {pv.discord.forums > 0 && <>{t('Its {{count}} forums come as forums, with their tags, guidelines and order, and no posts: posts are messages, and messages stay on Discord.', { count: pv.discord.forums, defaultValue_one: 'Its forum comes as a forum, with its tags, guidelines and order, and no posts: posts are messages, and messages stay on Discord.' })}{' '}</>}
                  {/* Media channels (0.9.18): galleries here */}
                  {!!pv.discord.media && <>{t('Its {{count}} media channels, {{channels}}, come as galleries: forums with the Gallery layout, with their tags.', { count: pv.discord.media, channels: andList((pv.discord.mediaNames ?? []).map((n) => `#${n}`)), defaultValue_one: 'Its media channel, {{channels}}, comes as a gallery: a forum with the Gallery layout, with its tags.' })}{' '}</>}
                  {pv.discord.stages > 0 && <>{t('Its {{count}} stage channels come as stages.', { count: pv.discord.stages, defaultValue_one: 'Its stage channel comes as a stage.' })}</>}
                </p>
              )}
              <label className="mt-4 flex items-start gap-2.5 text-[15px] leading-relaxed">
                <CheckboxInput checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-1" />
                {t('I run this community on Discord and may set it up again on {{host}}.', { host: window.location.hostname })}
              </label>
              <div className="mt-6 flex flex-wrap justify-end gap-2">
                <button onClick={() => void clear()} disabled={busy} className={secondaryButton}>{t('Use another token')}</button>
                <button onClick={() => void start()} disabled={busy || !confirmed} className={primaryButton}>{t('Import as a new server')}</button>
              </div>
            </>
          )}

          {state?.allowed && job?.status === 'uploaded' && pv && pv.source !== 'discord' && (
            <>
              <div className="mt-5 flex items-center gap-3 rounded-14 border border-line bg-paper p-3.5">
                <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-14 bg-accent font-display text-2xl font-semibold text-on-accent">{pv.name.charAt(0).toUpperCase()}</span>
                <div className="min-w-0">
                  <div className="truncate text-base font-semibold">{pv.name}</div>
                  <div className="text-[13px] text-muted">{pv.includesFiles
                    ? t('Exported {{date}} from {{host}} · with files · the archive checks out', { date: dateMedium(pv.exportedAt), host: pv.instance.replace(/^https?:\/\//, '') })
                    : t('Exported {{date}} from {{host}} · without files · the archive checks out', { date: dateMedium(pv.exportedAt), host: pv.instance.replace(/^https?:\/\//, '') })}</div>
                </div>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
                {([['channels', pv.channels], ['roles', pv.roles], ['emoji', pv.emoji], ['messages', pv.messages], ...(pv.sounds ? [['sounds', pv.sounds] as const] : []), ...(pv.events ? [['events', pv.events] as const] : [])] as const).map(([what, n]) => (
                  <div key={what}><dd className="text-[22px] font-semibold">{formatNumber(n)}</dd><dt className="text-[13px] text-muted">{countedWord(what, n)}</dt></div>
                ))}
              </dl>
              <p className="mt-4 text-[15px] leading-relaxed text-ink-soft"><Trans t={t}><strong>People aren’t moved.</strong> Messages keep their authors’ names, marked Imported. Members join again by invite; nobody’s account or email address comes along, and roles are given again here.</Trans></p>
              <label className="mt-4 flex items-start gap-2.5 text-[15px] leading-relaxed">
                <CheckboxInput checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-1" />
                {t('I run this community and may move what its members wrote to {{host}}.', { host: window.location.hostname })}
              </label>
              <div className="mt-6 flex flex-wrap justify-end gap-2">
                <button onClick={() => void clear()} disabled={busy} className={secondaryButton}>{t('Choose another')}</button>
                <button onClick={() => void start()} disabled={busy || !confirmed} className={primaryButton}>{t('Import as a new server')}</button>
              </div>
            </>
          )}

          {working && (
            <div aria-live="polite">
              <div role="progressbar" aria-label={t('Import progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-5 h-2 overflow-hidden rounded-full bg-track">
                <div className="h-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
              </div>
              <p className="mt-3 text-[15px] font-semibold">{p ? progressLine(p) : t('Starting…')}</p>
              <p className="mt-2 text-[13px] text-muted">{discordJob ? `${t('A few minutes at most: Discord sets the pace.')} ` : ''}{t('You can leave this page. You’ll get a notice when it’s done, and the server appears in your list then.')}</p>
              <div className="mt-6 flex justify-end">
                <button onClick={() => void clear()} disabled={busy} className={secondaryButton}>{t('Stop and remove what was imported')}</button>
              </div>
            </div>
          )}

          {done && job?.report && (
            <>
              <p className="mt-3 flex items-start gap-2.5 text-[15px] leading-relaxed text-ink-soft"><span className="mt-0.5 text-ok">{TICK}</span><span>{reportLine(job.report, discordJob)}</span></p>
              {!!job.report.changed?.length && (
                <>
                  <h2 className="mt-5 text-sm font-semibold">{t('Came along as something else')}</h2>
                  <ul className="mt-1.5 list-disc pl-5 text-[15px] leading-relaxed text-ink-soft">
                    {job.report.changed.map((s) => <li key={s.what}><strong className="font-semibold text-ink">{s.what}.</strong> {s.why}</li>)}
                  </ul>
                </>
              )}
              {job.report.skipped.length > 0 && (
                <>
                  <h2 className="mt-5 text-sm font-semibold">{t('What couldn’t come along')}</h2>
                  <ul className="mt-1.5 list-disc pl-5 text-[15px] leading-relaxed text-ink-soft">
                    {job.report.skipped.map((s) => <li key={s.what}><strong className="font-semibold text-ink">{s.what}.</strong> {s.why}</li>)}
                  </ul>
                </>
              )}
              {discordJob && (
                <p className="mt-6 text-[15px] leading-relaxed text-ink-soft"><Trans t={t}>Before you tell your members: set up <Link to={`/servers/${job.serverId}/settings/safety`} className="font-semibold text-accent">Safety</Link> and <Link to={`/servers/${job.serverId}/settings/onboarding`} className="font-semibold text-accent">Onboarding</Link>, which didn’t come from Discord.</Trans></p>
              )}
              {/* (0103-moving-day A) Moving day: the post brings everyone at once, which is a raid here, and every account they
                  make is new; with the server's own numbers, and where an instance Admin keeps raid protection on, what that
                  changes (fix 1: raising the number is refused then, and the box doesn't decide) */}
              {discordJob && raid && (
                <div className="mt-3 text-[15px] leading-relaxed text-ink-soft">
                  {!raid.kept
                    ? <p><Trans t={t}>Until your members are in, leave <strong className="font-semibold text-ink">Turn away accounts newer than</strong> on Never, and raise the number that makes a raid above what your post can bring in a minute (or turn <strong className="font-semibold text-ink">Lock down by itself</strong> off): every account your members make on {{ host: window.location.hostname }} is new, and {{ joins: raid.joins }} people joining within {{ seconds: raid.seconds }} seconds is a raid here. <Link to={`/servers/${job.serverId}/settings/safety?page=limits`} className="font-semibold text-accent">Spam, raids and new members</Link></Trans></p>
                    : keepsLocks
                      ? <p><Trans t={t}>Until your members are in, leave <strong className="font-semibold text-ink">Turn away accounts newer than</strong> on Never. An instance Admin keeps raid protection on here: the server locks down by itself when {{ joins: raid.joins }} people join within {{ seconds: raid.seconds }} seconds, whatever its own <strong className="font-semibold text-ink">Lock down by itself</strong> says, and that can’t be loosened while the lock holds. Turn the lock off in <Link to="/admin/servers" className="font-semibold text-accent">Control panel → Servers</Link> before you post, then raise the number that makes a raid. <Link to={`/servers/${job.serverId}/settings/safety?page=limits`} className="font-semibold text-accent">Spam, raids and new members</Link></Trans></p>
                      : <p><Trans t={t}>Until your members are in, leave <strong className="font-semibold text-ink">Turn away accounts newer than</strong> on Never. An instance Admin keeps raid protection on here: the server locks down by itself when {{ joins: raid.joins }} people join within {{ seconds: raid.seconds }} seconds, whatever its own <strong className="font-semibold text-ink">Lock down by itself</strong> says, and that can’t be loosened while the lock holds. Ask an Admin of {{ host: window.location.hostname }} before you post. <Link to={`/servers/${job.serverId}/settings/safety?page=limits`} className="font-semibold text-accent">Spam, raids and new members</Link></Trans></p>}
                  {linkAccounts !== null && (
                    <p className="mt-2">
                      {linkAccounts === 0
                        ? t('On {{host}}, a server’s invite makes no accounts: only people who already have one here can join with your link.', { host: window.location.hostname })
                        : t('On {{host}}, each of your server’s links makes {{count}} accounts at most; after that, only people who already have one here can join with it.', { host: window.location.hostname, count: linkAccounts, defaultValue_one: 'On {{host}}, each of your server’s links makes one account at most; after that, only people who already have one here can join with it.' })}{' '}
                      {keepsSignIn
                        ? <Trans t={t}>Change it before you post in <Link to="/admin/access" className="font-semibold text-accent">Control panel → Access</Link>.</Trans>
                        : t('Ask an Admin of {{host}} before you post.', { host: window.location.hostname })}
                    </p>
                  )}
                </div>
              )}
              {discordJob && (
                <section aria-labelledby="tell" className="mt-6 rounded-14 border border-line bg-paper p-4">
                  <h2 id="tell" className="text-sm font-semibold">{t('Tell your members')}</h2>
                  <p className="mt-0.5 text-[13px] text-muted">{t('Post this on Discord, edited as you like. {{host}} never posts there itself.', { host: window.location.hostname })}</p>
                  <Textarea readOnly rows={4} aria-label={t('What to post')} value={announcement(pv?.name ?? t('The server'), discordSignIn)} className="mt-2.5 box-border w-full rounded-10 border border-edge bg-surface px-3.5 py-2.5 text-[14px] leading-relaxed text-ink outline-none focus:border-accent" onFocus={(e) => e.currentTarget.select()} />
                  <div className="mt-2 flex items-center gap-3"><button type="button" onClick={() => void copyAnnouncement()} className={`${secondaryButton} h-9 text-sm`}>{copied ? t('Copied') : t('Copy')}</button></div>
                  <h3 className="mt-4 text-[13px] font-semibold">{t('On Discord, after you post')}</h3>
                  <ul className="mt-1 list-disc pl-5 text-[14px] leading-relaxed text-ink-soft">
                    <li>{t('Pin it in your announcements channel')}</li>
                    <li>{t('Set the old channels read-only, so the history stays where it is')}</li>
                    <li>{t('Remove the bot from the Discord server; its token is already deleted here')}</li>
                    <li>{t('Give the server its own link in Server settings → Invites, and put that in the post')}</li>
                  </ul>
                  <h3 className="mt-4 text-[13px] font-semibold">{t('Here, while they arrive')}</h3>
                  <p className="mt-1 text-[14px] leading-relaxed text-ink-soft">{t('If a raid alert comes while they arrive, it’s most likely your members: See who joined shows each account’s age and the invite it used. Leave it up while they arrive (it holds nobody unless the server locks down, or Turn away accounts newer than is set to after a raid: set that to Never for moving day, since Not a raid lets them in only until the alert comes back) and press Not a raid once they’re in. While people keep arriving fast, it can come back.')}</p>
                </section>
              )}
              <div className="mt-6 flex flex-wrap justify-end gap-2">
                <button onClick={() => void clear()} disabled={busy} className={secondaryButton}>{t('Import another')}</button>
                <button onClick={() => navigate(`/channels/${job.serverId}`)} className={primaryButton}>{pv ? t('Open {{server}}', { server: pv.name }) : t('Open the server')}</button>
              </div>
            </>
          )}
          {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
        </div>
      </main>
    </div>
  )
}
