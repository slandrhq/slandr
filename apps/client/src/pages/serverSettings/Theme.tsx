import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { SocketEvents, THEME_PROPERTIES, THEME_TOKEN_NAMES, themeKind, tk, type ServerThemeRef, type ServerThemeSettings, type ServerThemeUpload, type ThemeBase, type ThemeFile, type WornServerTheme } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { getSocket } from '../../lib/socket'
import { canDrawTheme, placeProperties, useAppearance } from '../../lib/appearance'
import { useLock } from '../../lib/locks'
import { andList, clockTime, longDate } from '../../lib/clock'
import { fileSize } from '../../lib/uploads'
import type { ServerSummary } from '../../lib/types'
import type { IconSource } from '../../lib/serverIcon'
import { useInstanceStore } from '../../stores/instanceStore'
import { useServerStore } from '../../stores/serverStore'
import { PageHeader, SaveBar, sectionHeading, sectionLead } from '../../components/layout/SettingsPage'
import { ThemeDrawing, builtInLook, fileLook, useCardFonts, type Look } from '../../components/account/ThemeDrawing'
import { ServerTile } from '../../components/layout/ServerSwitcher'
import { newBadge } from '../../components/admin/SearchSharing'
import { LockIcon, LockedNote } from '../../components/ui/LockedNote'
import { Modal, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { Switch } from '../../components/ui/Switch'
import { PageBones } from '../../components/ui/Bones'

type Draft = { wears: ServerThemeRef | null; partner: ServerThemeRef | null }
type Checked = { name: string | null; checks: { ok: boolean; text: string; warning?: boolean }[]; bytes: number; fileName: string; contrast?: boolean }
const TICK = 'M5 12.5l4.5 4.5L19 7.5', CROSS = 'M6 6l12 12M18 6L6 18', WARN = 'M12 4.5 21 20H3zM12 10.5v4.5M12 17.6v.1'
const SUN = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
const MOON = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>
const icon = (d: string, cls: string) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`mt-0.5 shrink-0 ${cls}`}><path d={d} /></svg>
const BUILT_INS: ThemeBase[] = ['light', 'dark', 'midnight']
// The built-in themes' names, as Appearance and lib/serverThemes' ownThemeName keep them
const NAMES: Record<ThemeBase, string> = { light: 'Light', dark: 'Dark', midnight: 'Midnight' } // i18n-english: theme names

/**
 * "Dark, with its own font (Press Start 2P), square corners and a grid that moves": what a theme brings, in a few words.
 * A sentence per kind (light or dark), the things it brings each a phrase of their own, joined as the language lists them.
 */
function brings(file: ThemeFile | null, base: ThemeBase): string {
  const t = i18n.t.bind(i18n)
  const light = themeKind(base) === 'light'
  if (!file) return light ? t('Light for everyone who sees it.') : t('Dark for everyone who sees it.')
  const family = file.fonts?.[0]?.family ?? (file.tokens['font-display'] ? file.tokens['font-display'].split(',')[0].replace(/['"]/g, '').trim() : null)
  const layers = file.backdrop?.layers ?? []
  const moves = layers.some((l) => 'motion' in l && l.motion)
  const bits = [
    file.fonts?.length && family ? t('its own font ({{font}})', { font: family }) : family ? t('{{font}} headings', { font: family }) : null,
    file.corners?.control === 0 ? t('square corners') : file.corners ? t('its own corner shapes') : null,
    layers.some((l) => l.type === 'grid') ? (moves ? t('a grid that moves') : t('a grid')) : layers.some((l) => l.type === 'lines') ? t('ruled lines') : layers.length ? (moves ? t('a backdrop that moves') : t('a backdrop')) : null,
    file.texture ? t('a texture') : null,
    file.glow ? t('a glow') : null,
  ].filter((b): b is string => !!b)
  if (!bits.length) return light ? t('Light, colors only.') : t('Dark, colors only.')
  return light ? t('Light, with {{things}}.', { things: andList(bits) }) : t('Dark, with {{things}}.', { things: andList(bits) })
}

const lookOf = (t: Pick<WornServerTheme, 'base' | 'file'> | null, accent: Parameters<typeof builtInLook>[1]): Look | null =>
  !t ? null : t.file ? fileLook(t.file, accent) : builtInLook(t.base, accent)

/** POST a package with its progress; the answer's body either way. */
function upload(serverId: string, file: File, replace: string | null, onProgress: (done: number) => void, signal: AbortSignal): Promise<{ status: number; body: (ServerThemeSettings & Partial<Checked> & { message?: string; uploaded?: string }) | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${import.meta.env.VITE_API_URL ?? ''}/api/servers/${serverId}/themes${replace ? `?replace=${replace}` : ''}`)
    xhr.withCredentials = true
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded) }
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.response })
    xhr.onerror = () => reject(new Error('network'))
    xhr.onabort = () => reject(new Error('cancelled'))
    signal.addEventListener('abort', () => xhr.abort())
    const form = new FormData()
    form.append('file', file, file.name)
    xhr.send(form)
  })
}

/**
 * Server settings → Theme (0.9.18, part ten; boards 18.69–18.71, 18.82): how a server looks while people are in it.
 * Each member's own (the instance's default), one of the instance's themes (Light, Dark, Midnight, and those its Admins
 * installed), or one uploaded for this server alone; a partner of the other kind for members on that kind (asks 4).
 * Picking previews at once beside the list, and the Save bar applies it for everyone (asks 12). A theme that fails a
 * contrast check can't be picked (asks 11). An upload is checked as an Admin's install is, at a server's limits.
 */
export function ServerThemePage({ server }: { server: ServerSummary }) {
  const { t } = useTranslation('admin')
  // The instance's name; until it's known, "this instance" stands in for it
  const instance = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  // A sentence that starts with the instance has its own whole message while the name isn't known ("This instance’s …")
  const instanceKnown = useInstanceStore((s) => !!s.info?.name)
  const appearance = useAppearance()
  const lock = useLock(server.id, 'theme')
  const [settings, setSettings] = useState<ServerThemeSettings | null>(null)
  const [draft, setDraft] = useState<Draft>({ wears: null, partner: null })
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [error, setError] = useState('')
  const [refused, setRefused] = useState<Checked | null>(null)
  const [uploading, setUploading] = useState<{ name: string; size: number; done: number; abort: AbortController } | null>(null)
  const [removing, setRemoving] = useState<ServerThemeUpload | null>(null)
  const [choosingPartner, setChoosingPartner] = useState(false)
  const replaceFor = useRef<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const take = useCallback((s: ServerThemeSettings, keepDraft = false) => {
    setSettings(s)
    if (!keepDraft) setDraft({ wears: s.wears, partner: s.partner })
  }, [])
  const load = useCallback((keepDraft = false) => {
    api.get<ServerThemeSettings>(`/api/servers/${server.id}/theme`).then((s) => take(s, keepDraft), () => setLoadError(t('Could not load the theme.')))
  }, [server.id, take, t])
  useEffect(() => load(), [load])
  // The preview names the server's own channels
  const channelsKnown = useServerStore((s) => !!s.channels[server.id])
  useEffect(() => { if (!channelsKnown) void useServerStore.getState().loadChannels(server.id).catch(() => {}) }, [channelsKnown, server.id])
  // Another moderator saved or uploaded, or an Admin removed one: the page follows, keeping what's picked here
  useEffect(() => {
    const socket = getSocket()
    const onTheme = (e: { serverId: string | null }) => { if (!e.serverId || e.serverId === server.id) load(true) }
    socket.on(SocketEvents.SERVER_THEME, onTheme)
    socket.on(SocketEvents.THEMES_CHANGED, onTheme)
    return () => { socket.off(SocketEvents.SERVER_THEME, onTheme); socket.off(SocketEvents.THEMES_CHANGED, onTheme) }
  }, [server.id, load])

  // Every theme the page can show, by its reference
  const all = new Map<string, WornServerTheme & { author?: string | null; upload?: ServerThemeUpload }>()
  for (const b of BUILT_INS) all.set(b, { ref: b, name: NAMES[b], base: b, kind: 'built-in', file: null, fails: [] })
  for (const t of settings?.instance ?? []) all.set(t.ref, t)
  for (const u of settings?.uploads ?? []) all.set(`server:${u.id}`, { ref: `server:${u.id}`, name: u.name, base: u.theme.base, kind: 'server', file: u.theme, fails: u.fails, upload: u })
  // What it wears now may be one no longer offered (turned off, or failing since): it still shows at the top
  if (settings?.worn) all.set(settings.worn.ref, { ...settings.worn, ...all.get(settings.worn.ref) })
  useCardFonts([...all.values()].map((t) => t.file))

  if (loadError) return <p role="alert" className="text-sm text-danger">{loadError}</p>
  if (!settings) return <PageBones label={t('Loading the theme')} />

  const picked = draft.wears ? all.get(draft.wears) ?? null : null
  const partner = draft.partner ? all.get(draft.partner) ?? null : null
  const dirty = draft.wears !== settings.wears || draft.partner !== settings.partner
  const locked = !!lock
  const wornFails = !dirty && settings.worn && settings.worn.fails.length ? settings.worn : null
  const otherKind = picked ? (themeKind(picked.base) === 'light' ? 'dark' : 'light') : null
  const installedAuthor = settings.instance.length && settings.instance.every((t) => t.author === settings.instance[0].author) ? settings.instance[0].author : null

  const pick = (ref: ServerThemeRef | null) => {
    if (locked) return
    setSaved(false); setSaveError('')
    setDraft((d) => {
      const next = ref ? all.get(ref) : null
      // A partner stays only beside a theme of the other kind
      const keep = next && d.partner && all.get(d.partner) && themeKind(all.get(d.partner)!.base) !== themeKind(next.base) ? d.partner : null
      return { wears: ref, partner: keep }
    })
  }
  const save = async () => {
    setBusy(true); setSaveError('')
    try {
      take(await api.put<ServerThemeSettings>(`/api/servers/${server.id}/theme`, draft))
      setSaved(true)
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally { setBusy(false) }
  }
  const choose = async (file: File | undefined) => {
    if (input.current) input.current.value = ''
    if (!file) return
    setError('')
    const replace = replaceFor.current
    replaceFor.current = null
    const abort = new AbortController()
    setUploading({ name: file.name, size: file.size, done: 0, abort })
    try {
      const { status, body } = await upload(server.id, file, replace, (done) => setUploading((u) => (u ? { ...u, done } : u)), abort.signal)
      if (status === 201 && body) {
        take(body, true)
        // What was replaced is worn as the new one already; a new one is picked, to save for everyone
        if (!replace && body.uploaded) pick(`server:${body.uploaded}`)
        else if (body.uploaded) {
          // What was picked as the old one, as the theme or its partner, is the new one now
          const from = `server:${replace}`, to = `server:${body.uploaded}` as ServerThemeRef
          setDraft((d) => ({ wears: d.wears === from ? to : d.wears, partner: d.partner === from ? to : d.partner }))
        }
      } else if (body && Array.isArray(body.checks)) setRefused({ name: body.name ?? null, checks: body.checks, bytes: body.bytes ?? file.size, fileName: body.fileName ?? file.name, contrast: body.contrast === true })
      else setError(body?.message ?? (status === 413 ? t('That package is too large.') : t('The theme couldn’t be uploaded. Try again.')))
    } catch (err) {
      if ((err as Error).message !== 'cancelled') setError(t('The theme couldn’t be uploaded. Check your connection and try again.'))
    } finally { setUploading(null) }
  }
  const remove = async (u: ServerThemeUpload) => {
    setRemoving(null); setError('')
    try {
      take(await api.delete<ServerThemeSettings>(`/api/servers/${server.id}/themes/${u.id}`), true)
      setDraft((d) => ({ wears: d.wears === `server:${u.id}` ? null : d.wears, partner: d.partner === `server:${u.id}` ? null : d.partner }))
    } catch (err) { setError(err instanceof ApiError ? err.message : t('Could not remove it.')) }
  }
  const startUpload = (replace: string | null) => { replaceFor.current = replace; input.current?.click() }

  // The Save bar's line: what saving will do, for how many
  const message = !picked ? t('{{server}} will go back to each member’s own theme.', { server: server.name })
    : partner ? (themeKind(partner.base) === 'light'
      ? t('{{server}} will wear {{theme}}, and {{partner}} for members on a light theme.', { server: server.name, theme: picked.name, partner: partner.name })
      : t('{{server}} will wear {{theme}}, and {{partner}} for members on a dark theme.', { server: server.name, theme: picked.name, partner: partner.name }))
    : t('{{server}} will wear {{theme}} for its {{count}} members, unless they keep their own.', { server: server.name, theme: picked.name, count: settings.members, defaultValue_one: '{{server}} will wear {{theme}} for its {{count}} member, unless they keep their own.' })

  const card = (theme: (WornServerTheme & { upload?: ServerThemeUpload }) | null, sub?: string) => {
    const ref = theme?.ref ?? null
    const on = draft.wears === ref
    const fails = !!theme?.fails.length
    const tooNew = !!theme?.file && !canDrawTheme(theme.file)
    const off = locked || fails || tooNew
    // (the server's own check sentences, as it wrote them, one after another)
    return <ThemeCard key={ref ?? 'own'} label={theme?.name ?? t('Members’ own')} sub={sub ?? (theme ? undefined : t('The default'))} kind={theme ? themeKind(theme.base) : null}
      look={lookOf(theme, appearance.accent)} on={on} disabled={off} onPick={() => pick(ref)}
      why={fails ? t('It fails {{count}} contrast checks: {{fails}}. Every theme a server wears passes the checks Candr’s packs pass.', { count: theme!.fails.length, fails: theme!.fails.map((f) => f.replace(/\.$/, '')).join('; '), defaultValue_one: 'It fails a contrast check: {{fails}}. Every theme a server wears passes the checks Candr’s packs pass.' })
        : tooNew ? t('{{theme}} needs a newer version of Slandr than this page has loaded. Reload the page.', { theme: theme!.name }) : null}
      name={theme?.name ?? t('Members’ own')} />
  }

  const preview = (
    <section aria-label={t('Preview')} className="min-w-0">
      <div className="mb-2.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{wornFails ? t('What members see now') : t('Preview')}</div>
      <ThemePreview server={server} theme={wornFails ? null : picked} tag={wornFails ? t('Their own') : picked ? picked.name : t('Each member’s own')} />
      <p className="mt-2.5 text-[13px] leading-relaxed text-muted">
        {wornFails ? t('Each member’s own theme: yours here.') : !picked ? t('As each member has Slandr: yours here. Someone on Midnight sees it in Midnight.')
          : dirty ? t('As members see it once it’s saved. Members who keep their own see their own.') : t('{{server}} in {{theme}}. Members who keep their own see their own.', { server: server.name, theme: picked.name })}
      </p>
      {partner && picked && (
        <div className="mt-4">
          <div className="mb-2.5 text-xs font-semibold uppercase tracking-[.08em] text-muted">{themeKind(partner.base) === 'light' ? t('For members on a light theme') : t('For members on a dark theme')}</div>
          <ThemePreview server={server} theme={partner} tag={partner.name} short />
        </div>
      )}
    </section>
  )

  return (
    <>
      <PageHeader title={<span className="inline-flex items-center">{t('Theme')}{newBadge}</span>}
        sub={t('How {{server}} looks while people are in it: its channels, chat, calls and pages. Each member can keep their own instead, in Appearance.', { server: server.name })} />
      <LockedNote lock={lock} className="mb-4" />
      {settings.removed && (
        <div role="note" className="mb-5 rounded-14 border border-danger-line bg-danger-soft px-4 py-3 text-sm leading-relaxed text-danger-ink">
          {settings.removed.reason
            ? <Trans t={t}><strong>An Admin of {{ instance }} removed {{ theme: settings.removed.name }}</strong> on {{ date: longDate(settings.removed.at) }}: “{{ reason: settings.removed.reason }}” {{ server: server.name }} went back to each member’s own theme. Pick another below, or upload one that passes.</Trans>
            : <Trans t={t}><strong>An Admin of {{ instance }} removed {{ theme: settings.removed.name }}</strong> on {{ date: longDate(settings.removed.at) }}. {{ server: server.name }} went back to each member’s own theme. Pick another below, or upload one that passes.</Trans>}
        </div>
      )}
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      <div className="col-panes:grid col-panes:grid-cols-[minmax(0,1fr)_minmax(360px,440px)] col-panes:items-start col-panes:gap-10">
        <div className="min-w-0">
          <h2 className="mb-1.5 text-[13px] font-semibold text-ink-soft">{t('{{server}} wears', { server: server.name })}</h2>
          <Wears theme={picked} look={lookOf(picked, appearance.accent)} instance={instance} instanceKnown={instanceKnown} />
          {wornFails && (
            <div role="note" className="mt-3 flex gap-3 rounded-14 border border-edge bg-surface px-4 py-3.5 text-sm leading-relaxed">
              {icon(WARN, 'text-warn')}
              <div>
                <p><strong>{t('Members see their own theme here until this is fixed.')}</strong> {t('{{theme}} fails {{count}} of the contrast checks Slandr runs on every theme:', { theme: wornFails.name, count: wornFails.fails.length, defaultValue_one: '{{theme}} fails a contrast check Slandr runs on every theme:' })}</p>
                {wornFails.fails.map((f) => <p key={f} className="mt-1.5 text-ink-soft">{f}</p>)}
                <p className="mt-1.5">{locked ? t('The setting is locked: ask an Admin of {{instance}} for another theme or a fixed {{theme}}.', { instance, theme: wornFails.name })
                  : wornFails.kind === 'instance' ? t('Pick another theme below, or ask an Admin of {{instance}} for a fixed {{theme}}.', { instance, theme: wornFails.name })
                    : wornFails.kind === 'server' ? t('Pick another theme below, or upload a fixed one.') : t('Pick another theme below.')}</p>
              </div>
            </div>
          )}
          {picked && otherKind && !picked.fails.length && (
            <PartnerRow picked={picked} partner={partner} otherKind={otherKind} disabled={locked} accent={appearance.accent}
              onChange={() => setChoosingPartner(true)} onOff={() => setDraft((d) => ({ ...d, partner: null }))} />
          )}
          {/* The preview under what it wears, until the column has room beside the list (a portrait screen, a phone) */}
          <div className="mt-6 col-panes:hidden">{preview}</div>

          <section className="mt-7 border-t border-line pt-7">
            <h2 className={sectionHeading}>{instanceKnown ? t('{{instance}}’s themes', { instance }) : t('This instance’s themes')}</h2>
            <p className={`mt-1 ${sectionLead}`}>{settings.instance.length
              ? t('Slandr’s own, and the {{count}} {{instance}}’s Admins installed. The tag says whether a theme is light or dark for everyone who sees it.', { count: settings.instance.length, instance })
              : t('Slandr’s own. The tag says whether a theme is light or dark for everyone who sees it.')}</p>
            <h3 id="own-themes" className="mb-2.5 mt-5 text-sm font-semibold">{t('Slandr’s own')}</h3>
            <div role="radiogroup" aria-labelledby="own-themes" className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {card(null)}
              {BUILT_INS.map((b) => card(all.get(b)!))}
            </div>
            {settings.instance.length > 0 && (
              <>
                <h3 id="installed-themes" className="mb-2.5 mt-6 text-sm font-semibold">{t('Installed on {{instance}}', { instance })}{installedAuthor && <span className="ml-2 font-normal text-muted">{t('by {{name}}', { name: installedAuthor })}</span>}</h3>
                <div role="radiogroup" aria-labelledby="installed-themes" className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  {settings.instance.map((one) => card(one, installedAuthor ? undefined : one.author ? t('By {{name}}', { name: one.author }) : undefined))}
                </div>
              </>
            )}
          </section>

          <section className="mt-7 border-t border-line pt-7">
            <h2 className={sectionHeading}>{t('This server’s own')}</h2>
            <p className={`mt-1 ${sectionLead}`}>{t('A theme package made for {{server}}. It’s checked as an Admin’s install is (values only, no code, its fonts re-checked, the contrast checks), used here and nowhere else, and counted in {{instance}}’s storage.', { server: server.name, instance })}</p>
            <input ref={input} type="file" accept=".zip,.json,.slandrtheme,application/zip,application/json" aria-label={t('Theme package')} className="sr-only" onChange={(e) => void choose(e.target.files?.[0])} />
            {settings.uploads.length > 0 && (
              <ul className="mt-4 space-y-4">
                {settings.uploads.map((u) => (
                  <li key={u.id} aria-label={u.name} className="flex flex-col gap-3 sm:flex-row sm:items-start">
                    <div className="w-full shrink-0 sm:w-[160px]" role="radiogroup" aria-label={t('{{theme}}, this server’s own', { theme: u.name })}>{card(all.get(`server:${u.id}`)!, u.uploadedBy ? t('Uploaded by {{name}}', { name: u.uploadedBy.name }) : t('This server’s own'))}</div>
                    <div className="min-w-0 flex-1">
                      <p className="break-all font-mono text-[13px] text-muted">{u.fileName ?? t('theme', { context: 'file' })} · {fileSize(u.bytes)} · {t('format {{format}}', { format: u.format })}{u.fonts ? ` · ${t('{{count}} fonts', { count: u.fonts, defaultValue_one: '{{count}} font' })}` : ''}</p>
                      <p className="mt-1 text-sm leading-relaxed text-ink-soft">{u.uploadedBy
                        ? t('Uploaded by {{name}} on {{date}}. Only {{server}} can wear it: it never shows in anyone’s Appearance or in another server’s list.', { name: u.uploadedBy.name, date: longDate(u.createdAt), server: server.name })
                        : t('Uploaded on {{date}}. Only {{server}} can wear it: it never shows in anyone’s Appearance or in another server’s list.', { date: longDate(u.createdAt), server: server.name })}</p>
                      {!locked && (
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {settings.uploadsAllowed && <button onClick={() => startUpload(u.id)} disabled={!!uploading} aria-label={t('Replace {{theme}}', { theme: u.name })} className={`${secondaryButton} !h-9 !px-3.5 !text-sm`}>{t('Replace…')}</button>}
                          <button onClick={() => setRemoving(u)} aria-label={t('Remove {{name}}', { name: u.name })} className={`${secondaryButton} !h-9 !px-3.5 !text-sm text-danger`}>{t('Remove')}</button>
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {uploading ? (
              <div className="mt-4 rounded-14 border border-edge bg-surface px-4 py-3.5" aria-live="polite">
                <div className="flex items-center gap-3">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted"><path d="M12 15V4M7 9l5-5 5 5M5 14v5h14v-5" /></svg>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold">{uploading.name}</div>
                    <div className="text-[13px] text-muted">{uploading.done >= uploading.size ? t('Checking it…') : t('Uploading, {{done}} of {{size}}. It’s checked as soon as it’s here.', { done: fileSize(uploading.done), size: fileSize(uploading.size) })}</div>
                  </div>
                  <button onClick={() => uploading.abort.abort()} className={`${secondaryButton} !h-9 !px-3.5 !text-sm`}>{t('Cancel')}</button>
                </div>
                <div className="mt-3 h-1 overflow-hidden rounded-pill bg-track" role="progressbar" aria-label={t('Uploading {{name}}', { name: uploading.name })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((uploading.done / Math.max(1, uploading.size)) * 100)}>
                  <div className="h-full rounded-pill bg-accent" style={{ width: `${Math.min(100, (uploading.done / Math.max(1, uploading.size)) * 100)}%` }} />
                </div>
              </div>
            ) : !settings.uploadsAllowed ? (
              <div role="note" className="mt-4 flex gap-3 rounded-14 border border-edge bg-surface px-4 py-3.5 text-sm leading-relaxed">
                <span className="mt-0.5 shrink-0 text-muted"><LockIcon size={16} /></span>
                <p>{instanceKnown
                  ? <Trans t={t}><strong>{{ instance }}’s Admins have turned off themes uploaded by servers.</strong> Pick one of the instance’s themes above, or ask an Admin to install yours for everyone; then it’s in the list for every server and in Appearance.</Trans>
                  : <Trans t={t}><strong>This instance’s Admins have turned off themes uploaded by servers.</strong> Pick one of the instance’s themes above, or ask an Admin to install yours for everyone; then it’s in the list for every server and in Appearance.</Trans>}</p>
              </div>
            ) : !locked && (
              settings.uploads.length >= settings.maxUploads
                ? <p className="mt-4 text-[13px] text-muted">{t('A server keeps {{count}} themes of its own at the most: replace or remove one to upload another.', { count: settings.maxUploads, defaultValue_one: 'A server keeps {{count}} theme of its own at the most: replace or remove it to upload another.' })}</p>
                : (
                  <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <button onClick={() => startUpload(null)} className={secondaryButton}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mr-2"><path d="M12 15V4M7 9l5-5 5 5M5 19h14" /></svg>
                      {settings.uploads.length ? t('Upload another…') : t('Upload a theme for this server…')}
                    </button>
                    <span className="text-[13px] text-muted">{t('A .zip with theme.json and its fonts, or a theme file alone. Up to {{size}}.', { size: fileSize(settings.maxBytes) })}</span>
                  </div>
                )
            )}
          </section>
        </div>
        <div className="hidden col-panes:sticky col-panes:top-0 col-panes:block">{preview}</div>
      </div>

      <SaveBar dirty={dirty && !locked} busy={busy} saved={saved} error={saveError} message={message} onSave={() => void save()} onUndo={() => { setDraft({ wears: settings.wears, partner: settings.partner }); setSaveError('') }} />

      {refused && (
        <Modal title={t('This theme can’t be used in {{server}}', { server: server.name })} onClose={() => setRefused(null)} width={560}>
          <p className="font-mono text-[13px] text-muted">{refused.fileName} · {fileSize(refused.bytes)}{refused.name ? ` · ${refused.name}` : ''}</p>
          <ul className="mt-4 space-y-2.5 text-[15px] leading-normal">
            {refused.checks.map((c) => (
              <li key={c.text} className="flex items-start gap-2.5">
                {icon(!c.ok ? CROSS : c.warning ? WARN : TICK, !c.ok ? 'text-danger' : c.warning ? 'text-warn' : 'text-ok')}
                <span><span className="sr-only">{`${!c.ok ? t('Failed:') : c.warning ? t('Warning:') : t('Passed:')} `}</span>{c.text}</span>
              </li>
            ))}
          </ul>
          <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-sm leading-relaxed text-danger-ink">
            <strong>{t('Not kept.')}</strong> {/* (the server says so since 0.9.20, the checks being in the app's language; an older one's by its English) */}{refused.contrast || refused.checks.some((c) => !c.ok && /contrast|hard to (read|see|tell)/i.test(c.text)) ? t('The same contrast checks Candr’s theme packs pass. Ask whoever made it for colors that pass.') : t('Ask whoever made it for a package that passes. {{server}} still wears what it wore.', { server: server.name })}
          </p>
          <div className="mt-6 flex justify-end"><button onClick={() => setRefused(null)} className={secondaryButton}>{t('Close')}</button></div>
        </Modal>
      )}
      {removing && (
        <Modal title={t('Remove {{name}}?', { name: removing.name })} onClose={() => setRemoving(null)}>
          <p className="text-[15px] leading-relaxed text-muted">{settings.wears === `server:${removing.id}`
            ? t('Its fonts are deleted, and {{server}} goes back to each member’s own theme. You can upload it again if it still passes the checks.', { server: server.name })
            : t('Its fonts are deleted. You can upload it again if it still passes the checks.')}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setRemoving(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button onClick={() => void remove(removing)} className={`${primaryButton} !bg-danger !text-on-danger`}>{t('Remove it')}</button>
          </div>
        </Modal>
      )}
      {choosingPartner && picked && otherKind && (
        <PartnerPicker picked={picked} kind={otherKind} themes={[...all.values()].filter((t) => themeKind(t.base) === otherKind)} current={draft.partner} accent={appearance.accent}
          onPick={(ref) => { setDraft((d) => ({ ...d, partner: ref })); setChoosingPartner(false) }} onClose={() => setChoosingPartner(false)} />
      )}
    </>
  )
}

/** One theme to pick: a small drawing, its name, and a sun or a moon for what it is to everyone. */
function ThemeCard({ label, sub, kind, look, on, disabled, why, name, onPick }: { label: string; sub?: string; kind: 'light' | 'dark' | null; look: Look | null; on: boolean; disabled: boolean; why: string | null; name: string; onPick: () => void }) {
  const { t } = useTranslation('admin')
  const whyId = useId()
  return (
    <span className="group relative block min-w-0">
      <button role="radio" aria-checked={on} aria-disabled={disabled || undefined} aria-describedby={why ? whyId : undefined} aria-label={name}
        onClick={disabled ? undefined : onPick}
        className={`glow relative block w-full min-w-0 rounded-2xl border-2 bg-surface p-2 text-left ${on ? 'border-accent' : 'border-line hover:border-edge'} ${disabled ? 'cursor-default' : ''}`}>
        <span className={why ? 'block opacity-45 grayscale' : 'block'}><ThemeDrawing look={look} h={64} /></span>
        <span className="mt-2 flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{label}</span>
          {kind && <span className="shrink-0 text-muted" title={kind === 'light' ? t('Light for everyone') : t('Dark for everyone')}>{kind === 'light' ? SUN : MOON}<span className="sr-only">{`, ${kind === 'light' ? t('light', { context: 'kind' }) : t('dark', { context: 'kind' })}`}</span></span>}
        </span>
        {why ? <span className="mt-0.5 flex items-start gap-1 text-xs font-semibold leading-snug text-danger-ink">{icon(WARN, '!mt-0 h-3.5 w-3.5')}{t('Fails a contrast check')}</span>
          : sub && <span className="mt-0.5 block truncate text-xs text-muted">{sub}</span>}
        {on && <span className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-accent text-on-accent"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={TICK} /></svg></span>}
      </button>
      {why && (
        <span id={whyId} role="tooltip" className="pointer-events-none absolute left-0 top-full z-20 mt-1.5 hidden w-[min(320px,80vw)] rounded-12 bg-ink px-3.5 py-3 text-[13px] leading-snug text-paper shadow-lift-1 group-hover:block group-focus-within:block">
          <strong className="block">{t('{{theme}} can’t be chosen', { theme: name })}</strong>{why}
        </span>
      )}
    </span>
  )
}

/** What the server wears (or will, once saved): its drawing, name and what it brings. */
function Wears({ theme, look, instance, instanceKnown }: { theme: (WornServerTheme & { author?: string | null; upload?: ServerThemeUpload }) | null; look: Look | null; instance: string; instanceKnown: boolean }) {
  const { t } = useTranslation('admin')
  // Where it comes from, then what it brings: two sentences side by side
  const upload = theme?.upload
  const about = !theme ? (instanceKnown ? t('{{instance}}’s default. Members see the server the way each has Slandr set: nobody’s look changes when they come in.', { instance })
    : t('This instance’s default. Members see the server the way each has Slandr set: nobody’s look changes when they come in.'))
    : theme.kind === 'built-in' ? `${t('Slandr’s own.')} ${brings(null, theme.base)}`
    : theme.kind === 'instance' ? `${theme.author ? t('Installed on {{instance}}, by {{name}}.', { instance, name: theme.author }) : t('Installed on {{instance}}.', { instance })} ${brings(theme.file, theme.base)}`
    : `${upload?.uploadedBy ? t('This server’s own, uploaded by {{name}} on {{date}}.', { name: upload.uploadedBy.name, date: longDate(upload.createdAt) }) : upload ? t('This server’s own on {{date}}.', { date: longDate(upload.createdAt) }) : t('This server’s own.')} ${brings(theme.file, theme.base)}`
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-3.5">
      <ThemeDrawing look={look} h={84} className="w-[150px] shrink-0 max-sm:w-[112px]" />
      <div className="min-w-0">
        <div className="text-[17px] font-semibold">{theme ? theme.name : t('Each member’s own theme')}</div>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{about}</p>
      </div>
    </div>
  )
}

/** A light theme's dark partner, or the reverse (asks 4): shown to members whose own theme is that kind. */
function PartnerRow({ picked, partner, otherKind, disabled, accent, onChange, onOff }: {
  picked: WornServerTheme; partner: WornServerTheme | null; otherKind: 'light' | 'dark'; disabled: boolean; accent: Parameters<typeof builtInLook>[1]; onChange: () => void; onOff: () => void
}) {
  const { t } = useTranslation('admin')
  const labelId = useId()
  // (the partner is always of the other kind: a light theme's is dark, a dark one's light)
  const toDark = otherKind === 'dark'
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3.5 rounded-2xl border border-line bg-surface p-3.5">
      {partner && <ThemeDrawing look={lookOf(partner, accent)} h={48} className="w-[84px] shrink-0" />}
      <div className="min-w-0 flex-1 basis-[220px]">
        <div id={labelId} className="text-[15px] font-semibold">{partner
          ? (toDark ? t('For members who use a dark theme: {{theme}}', { theme: partner.name }) : t('For members who use a light theme: {{theme}}', { theme: partner.name }))
          : (toDark ? t('For members who use a dark theme') : t('For members who use a light theme'))}</div>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
          {partner
            ? (toDark ? t('{{theme}} is light. Members whose own theme is Dark, Midnight or a dark one of their own see {{partner}} here instead.', { theme: picked.name, partner: partner.name })
              : t('{{theme}} is dark. Members whose own theme is Light or a light one of their own see {{partner}} here instead.', { theme: picked.name, partner: partner.name }))
            : (toDark ? t('Off: {{theme}} is {{theme}} for everyone. On, members whose own theme is dark see a dark theme you pick.', { theme: picked.name })
              : t('Off: {{theme}} is {{theme}} for everyone. On, members whose own theme is light see a light theme you pick.', { theme: picked.name }))}
        </p>
      </div>
      {partner && !disabled && <button onClick={onChange} className={`${secondaryButton} !h-9 !px-3.5 !text-sm`}>{t('Change…')}</button>}
      <Switch labelledBy={labelId} on={!!partner} disabled={disabled} onChange={(on) => (on ? onChange() : onOff())} />
    </div>
  )
}

function PartnerPicker({ picked, kind, themes, current, accent, onPick, onClose }: {
  picked: WornServerTheme; kind: 'light' | 'dark'; themes: WornServerTheme[]; current: ServerThemeRef | null; accent: Parameters<typeof builtInLook>[1]; onPick: (ref: ServerThemeRef) => void; onClose: () => void
}) {
  const { t } = useTranslation('admin')
  const dark = kind === 'dark'
  return (
    <Modal title={dark ? t('A dark theme beside {{theme}}', { theme: picked.name }) : t('A light theme beside {{theme}}', { theme: picked.name })} onClose={onClose} width={620}>
      <p className="text-[15px] text-muted">{dark ? t('Members whose own theme is dark see this one in its place.') : t('Members whose own theme is light see this one in its place.')}</p>
      <div role="radiogroup" aria-label={dark ? t('A dark theme') : t('A light theme')} className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {themes.map((one) => {
          const fails = one.fails.length > 0
          return (
            <ThemeCard key={one.ref} label={one.name} kind={themeKind(one.base)} look={lookOf(one, accent)} on={current === one.ref} disabled={fails} name={one.name}
              why={fails ? t('It fails {{count}} contrast checks.', { count: one.fails.length, defaultValue_one: 'It fails a contrast check.' }) : null} onPick={() => onPick(one.ref)} />
          )
        })}
      </div>
      <div className="mt-6 flex justify-end"><button onClick={onClose} className={secondaryButton}>{t('Cancel')}</button></div>
    </Modal>
  )
}

const TOKENS = new Set<string>(THEME_TOKEN_NAMES.map((t) => `--${t}`))
// A few messages for the preview: names as names, their times an evening's in your clock's way, their words yours
const SAMPLE: { name: string; color: string; at: [number, number]; text: string; react?: boolean }[] = [
  { name: 'Mara', color: '#e9a48f', at: [19, 58], text: tk('The shared drive is synced again.') },
  { name: 'Jonas', color: '#b9a5f2', at: [20, 10], text: tk('Confirmed on my end.'), react: true },
  { name: 'Priya', color: '#86d3c8', at: [20, 14], text: tk('I can take Thursday’s walkthrough.') },
]
const SAMPLE_REACTION = '👍 4' // i18n-english: an emoji and a number
/**
 * The server in a theme, small: its name, channels and a few messages, drawn in the theme's own values (its tokens,
 * corners and type on this box alone, as the page would wear them). With no theme: in the viewer's own.
 */
export function ThemePreview({ server, theme, tag, short }: { server: IconSource & { id: string }; theme: Pick<WornServerTheme, 'base' | 'file' | 'name'> | null; tag: ReactNode; short?: boolean }) {
  const { t } = useTranslation('admin')
  const channels = useServerStore((s) => s.channels[server.id])
  const names = (channels ?? []).filter((c) => c.type !== 'category').slice(0, 4)
  // A server whose channels aren't known yet: three made-up ones
  const rows = names.length ? names.map((c) => ({ name: c.name, voice: c.type === 'voice' || c.type === 'video' || c.type === 'stage' }))
    : [{ name: t('chat', { context: 'channel' }), voice: false }, { name: t('announcements', { context: 'channel' }), voice: false }, { name: t('lounge', { context: 'channel' }), voice: true }]
  const accent = useAppearance().accent
  const props: Record<string, string> = theme?.file ? placeProperties(theme.file, accent) : {}
  // A theme's own corners, type and backdrop only: what the page wears around the box (yours) is let go of here
  if (theme) for (const name of THEME_PROPERTIES) if (!(name in props) && !TOKENS.has(name)) props[name] = 'initial'
  // …and its type: Dark and Midnight don't name the app's faces (the root does), so yours would carry in
  if (theme) { props['--font-display'] ??= "'Newsreader', Georgia, serif"; props['--font-sans'] ??= "'Public Sans', system-ui, sans-serif" } // i18n-english: font names
  const d = theme?.file?.display
  const display = { fontFamily: 'var(--font-display)', fontWeight: d?.weight ?? 600, textTransform: d?.case === 'upper' ? 'uppercase' : undefined, letterSpacing: d?.tracking !== undefined ? `${d.tracking / 100}em` : undefined } as const
  // A backdrop behind the box, the columns over it as solid as the theme says, as the page draws them
  const backdrop = props['--backdrop'] && props['--backdrop'] !== 'initial' ? props['--backdrop'] : undefined
  const chatLayers = props['--backdrop-chat'] && props['--backdrop-chat'] !== 'initial' ? props['--backdrop-chat'] : undefined
  return (
    <div data-theme={theme ? theme.base : undefined} data-accent={theme ? accent : undefined} style={{ ...props, backgroundColor: 'rgb(var(--paper))', ...(backdrop && { backgroundImage: backdrop }) } as CSSProperties} aria-hidden="true"
      className="overflow-hidden rounded-2xl border border-edge text-ink" >
      <div className="flex h-[52px] items-center gap-2.5 border-b border-line bg-paper px-3.5">
        <ServerTile server={server} current={false} size={30} />
        <span className="min-w-0 flex-1 truncate text-[17px]" style={display}>{server.name}</span>
        <span className="shrink-0 rounded-pill bg-accent-soft px-2 py-0.5 text-[10px] font-bold uppercase tracking-[.06em] text-accent-ink">{tag}</span>
      </div>
      <div className={`grid grid-cols-[132px_minmax(0,1fr)] ${short ? 'h-[200px]' : 'h-[330px] max-sm:h-[280px]'}`}>
        <div className="border-r border-line p-2" style={{ background: 'rgb(var(--sidebar) / var(--sidebar-solid, 1))' }}>
          <div className="truncate px-1.5 pb-2 pt-1 text-[14px]" style={display}>{t('Channels')}</div>
          {rows.map((c, i) => (
            <div key={c.name} className={`flex h-8 items-center gap-1.5 rounded-9 px-2 text-[13px] ${i === 0 ? 'bg-selected font-semibold' : 'font-medium text-ink-soft'}`}>
              <span className="flex w-3.5 justify-center text-muted">{c.voice ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7" /></svg> : '#'}</span><span className="truncate">{c.name}</span>
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-col" style={{ backgroundColor: 'rgb(var(--paper) / var(--paper-solid, 1))', backgroundImage: chatLayers }}>
          <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line px-3.5"><span className="text-muted">#</span><span className="truncate text-[15px]" style={display}>{rows[0].name}</span></div>
          <div className="flex min-h-0 flex-1 flex-col justify-end gap-2.5 overflow-hidden px-3.5 py-2.5">
            {(short ? SAMPLE.slice(1) : SAMPLE).map((m) => (
              <div key={m.name} className="flex gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-avatar text-[11px] font-bold text-[#23211d]" style={{ background: m.color }}>{m.name[0]}</span>
                <div className="min-w-0">
                  <div className="flex items-baseline gap-1.5"><span className="text-[13px] font-bold">{m.name}</span><span className="text-[11px] text-muted">{clockTime(new Date(2026, 0, 15, m.at[0], m.at[1]))}</span></div>
                  <p className="text-[13px] leading-snug">{t(m.text)}</p>
                  {m.react && <span className="mt-1 inline-flex items-center gap-1 rounded-pill border border-accent bg-accent-soft px-1.5 text-[11px] font-semibold text-accent-ink">{SAMPLE_REACTION}</span>}
                </div>
              </div>
            ))}
          </div>
          <div className="shrink-0 px-3.5 pb-3">
            <div className="flex h-10 items-center rounded-10 border border-edge bg-surface pl-3 pr-1">
              <span className="flex-1 truncate text-[13px] text-muted">{t('Message {{channel}}', { channel: `#${rows[0].name}` })}</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-9 bg-accent text-on-accent">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 12l16-8-6 16-3-7-7-1z" /></svg>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
