import { useCallback, useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { SocketEvents, themeContrast, type ServerThemeUpload, type ThemeFile } from '@slandr/shared'
import type { IconSource } from '../../lib/serverIcon'
import { ServerTile } from '../../components/layout/ServerSwitcher'
import { ThemeDrawing, fileLook, useCardFonts } from '../../components/account/ThemeDrawing'
import { ThemePreview } from '../serverSettings/Theme'
import { useAppearance } from '../../lib/appearance'
import { newBadge } from '../../components/admin/SearchSharing'
import { inputClass, labelClass } from '../../components/ui/Modal'
import { sectionHeading } from '../../components/layout/SettingsPage'
import { andList, labelList, longDate } from '../../lib/clock'
import { storageSize } from '../../lib/bytes'
import { fileSize } from '../../lib/uploads'
import { api, ApiError } from '../../lib/api'
import { getSocket } from '../../lib/socket'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { Switch } from '../../components/ui/Switch'
import { Modal, dangerButton, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'

const BASE = import.meta.env.VITE_API_URL ?? ''
interface Installed { id: string; name: string; author: string | null; format: number; enabled: boolean; bytes: number; wearers: number; theme: ThemeFile; servers?: { id: string | null; name: string | null }[] }
// A theme a server uploaded for itself (0.9.18, part ten), with its server
// Without View servers the server isn't named (its name, icon and members come as null): it's "a server", and can still be removed
type ServerUpload = ServerThemeUpload & { server: IconSource & { id: string }; worn: boolean; members: number | null }
interface Checked { ok?: boolean; name: string | null; author: string | null; checks: { ok: boolean; text: string; warning?: boolean }[]; bytes: number; message?: string }
const hostOf = (url: string) => { try { return new URL(url).host } catch { return url } }
// A package's size: lib/uploads' fileSize, never under 1 KB ("1 KB" for a few hundred bytes, as before)
const kb = (bytes: number) => fileSize(bytes >= 1024 * 1024 ? bytes : Math.max(1024, bytes))
const TICK = 'M5 12.5l4.5 4.5L19 7.5', CROSS = 'M6 6l12 12M18 6L6 18', WARN = 'M12 4.5 21 20H3zM12 10.5v4.5M12 17.6v.1'
// Moving one (0.9.14): the buttons Appearance → Home's cards uses, and a handle to drag on a computer
const arrow = (d: string) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
const move = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-10 border border-edge text-ink hover:bg-hover disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent md:h-9 md:w-9'
const GRIP = [9, 15].flatMap((x) => [6, 12, 18].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.5" />))

/** How many contrast checks an install fails now (one installed before 0.9.13, or before a check added since) */
const failing = (theme: ThemeFile) => themeContrast(theme).filter((line) => !line.ok).length

/** What a theme is beyond its colors, in a few words. Each part twice: as the line begins and after a comma (never a translation capitalized). */
function about(theme: ThemeFile) {
  const t = i18n.getFixedT(null, 'admin')
  const bits: [string, string][] = []
  if (theme.corners) bits.push(theme.corners.control === 0 ? [t('Square corners'), t('square corners')] : [t('Its own corner shapes'), t('its own corner shapes')])
  if (theme.backdrop) bits.push([t('A backdrop'), t('a backdrop')])
  if (theme.glow) bits.push([t('A glow'), t('a glow')])
  if (theme.fonts?.length) bits.push(theme.fonts.length === 1 ? [t('Its own font'), t('its own font')] : [t('Its own fonts'), t('its own fonts')])
  return bits.length ? labelList(bits.map((bit, i) => bit[i === 0 ? 0 : 1])) : t('Colors only')
}

/**
 * POST a package as multipart. The answer is the checks (passed or not), or,
 * for anything else (a limit reached, a file too large, the server failing),
 * no checks and a sentence saying why, for the page's error line (0.9.16: an
 * answer without checks was drawn as if it had them, and took the page down).
 */
async function send(file: File, check: boolean): Promise<{ status: number; body: (Checked & { theme?: Installed }) | null; message: string }> {
  const form = new FormData()
  form.append('file', file, file.name)
  const res = await fetch(`${BASE}/api/instance/themes${check ? '?check=1' : ''}`, { method: 'POST', body: form, credentials: 'include' })
  const body = await res.json().catch(() => null) as (Partial<Checked> & { theme?: Installed; message?: string }) | null
  const message = body?.message ?? (res.status === 413 ? i18n.t('That package is too large.') : check ? i18n.t('The package couldn’t be checked. Try again.') : i18n.t('The theme couldn’t be installed. Try again.'))
  return { status: res.status, body: body && Array.isArray(body.checks) ? body as Checked & { theme?: Installed } : null, message }
}

/** /admin/themes (0.9.2): the themes everyone here can pick in Appearance. */
export default function AdminThemes() {
  const { t } = useTranslation('admin')
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const [themes, setThemes] = useState<Installed[] | null>(null)
  const [maxBytes, setMaxBytes] = useState(2 * 1024 * 1024)
  // The deployers' server (0.9.18), where themes are shared first: named by the newest release's notes, else nothing
  const [invite, setInvite] = useState<string | null>(null)
  const [error, setError] = useState('')
  // Servers' own themes (0.9.18, part ten): the switch, every server's uploads, and one being looked at or removed
  const [serverUploads, setServerUploads] = useState(true)
  const [serverMax, setServerMax] = useState(1024 * 1024)
  const [uploads, setUploads] = useState<ServerUpload[]>([])
  const [looking, setLooking] = useState<ServerUpload | null>(null)
  const [taking, setTaking] = useState<ServerUpload | null>(null)
  const [reason, setReason] = useState('')
  const accent = useAppearance().accent
  useCardFonts(uploads.map((u) => u.theme))
  const [picked, setPicked] = useState<{ file: File; result: Checked } | null>(null)
  const [removing, setRemoving] = useState<Installed | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  // The theme being dragged, read by the drop itself (state for drawing it; a drop can come before a render)
  const held = useRef<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  // Orders are saved one after another, so a quick second move never lands before the first
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const pending = useRef(0)
  // The button that moved a theme keeps focus as the row moves (or its other button, at an end)
  const refocus = useRef<{ id: string; up: boolean } | null>(null)

  const load = useCallback(() => {
    api.get<{ themes: Installed[]; maxBytes: number; deployersInvite: string | null; serverUploads: boolean; serverMaxBytes: number; serverThemes: ServerUpload[] }>('/api/instance/themes')
      .then((r) => { setThemes(r.themes); setMaxBytes(r.maxBytes); setInvite(r.deployersInvite ?? null); setServerUploads(r.serverUploads); setServerMax(r.serverMaxBytes); setUploads(r.serverThemes.map((u) => (u.server.name ? u : { ...u, server: { ...u.server, id: '', name: i18n.t('a server') } }))) })
      .catch(() => setError(i18n.t('Could not load the themes.')))
  }, [])
  useEffect(load, [load])
  // Another Admin installed, turned off, removed or reordered one (0.9.14); not while an order of ours is on its way
  useEffect(() => {
    const socket = getSocket()
    const onChanged = () => { if (pending.current === 0) load() }
    socket.on(SocketEvents.THEMES_CHANGED, onChanged)
    return () => { socket.off(SocketEvents.THEMES_CHANGED, onChanged) }
  }, [load])
  useEffect(() => {
    const want = refocus.current
    if (!want || !list.current) return
    refocus.current = null
    const row = [...list.current.children].find((li) => (li as HTMLElement).dataset.theme === want.id)
    const buttons = row ? [...row.querySelectorAll<HTMLButtonElement>('button[data-move]')] : []
    const same = buttons.find((b) => b.dataset.move === (want.up ? 'up' : 'down'))
    ;(same && !same.disabled ? same : buttons.find((b) => !b.disabled))?.focus()
  }, [themes])

  /** Put a theme before the one at `at` (the list's length: last), and save the whole order at once. */
  const place = (id: string, at: number) => {
    if (!themes) return false
    const from = themes.findIndex((one) => one.id === id)
    const to = at > from ? at - 1 : at
    if (from < 0 || to === from || to < 0 || to >= themes.length) return false
    const next = [...themes]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setThemes(next)
    setError('')
    setSaid(to < from
      ? t('{{name}} moved up, {{position}} of {{total}}.', { name: moved.name, position: to + 1, total: next.length })
      : t('{{name}} moved down, {{position}} of {{total}}.', { name: moved.name, position: to + 1, total: next.length }))
    pending.current += 1
    saving.current = saving.current.then(() => api.put('/api/instance/themes/order', { ids: next.map((x) => x.id) }))
      .catch((err) => { setError(err instanceof ApiError ? err.message : t('Could not save the order.')); load() })
      .finally(() => { pending.current -= 1 })
    return true
  }
  const shift = (theme: Installed, i: number, up: boolean) => {
    if (place(theme.id, up ? i - 1 : i + 2)) refocus.current = { id: theme.id, up }
  }

  const choose = async (file: File | undefined) => {
    if (!file) return
    setError('')
    if (file.size > maxBytes) return setError(t('A theme package is at most {{size}}.', { size: kb(maxBytes) }))
    const answer = await send(file, true).catch(() => null)
    if (input.current) input.current.value = ''
    if (!answer) return setError(t('The package couldn’t be checked. Check your connection and try again.'))
    if (!answer.body) return setError(answer.message)
    setPicked({ file, result: answer.body })
  }
  const install = async () => {
    if (!picked) return
    setBusy(true)
    setError('')
    const answer = await send(picked.file, false).catch(() => null)
    setBusy(false)
    if (answer?.status === 201) { setPicked(null); load(); return }
    // Refused for what's in it: its checks say why. Anything else (a limit, the server): the error line, and the package stays picked to try again.
    if (answer?.body) setPicked({ file: picked.file, result: { ...answer.body, ok: false } })
    else setError(answer ? answer.message : t('The theme couldn’t be installed. Check your connection and try again.'))
  }
  const act = async (fn: () => Promise<unknown>, failure: string) => {
    setError('')
    try {
      await fn()
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failure)
    }
  }
  const passes = !!picked?.result.ok && picked.result.checks.every((c) => c.ok)
  // A warning (0.9.13) never stops an install: a reader's accent draws weakly on this theme, which the Admin should know.
  const warnings = picked?.result.checks.filter((c) => c.ok && c.warning).length ?? 0
  // A server's name, or a stand-in when you can't see servers (its id is '' then): as an object or owner ("in a server",
  // "a server’s moderators"); a sentence it begins is a message of its own
  const serverOf = (u: ServerUpload) => (u.server.id ? u.server.name ?? '' : t('a server'))
  // What an installed theme's servers are, beside who uses it
  const wornBy = (servers: NonNullable<Installed['servers']>) => servers.length > 2 || servers.some((x) => !x.name)
    ? t('{{count}} servers wear it', { count: servers.length, defaultValue_one: '{{count}} server wears it' })
    : servers.length === 1 ? t('{{server}} wears it', { server: servers[0].name }) : t('{{servers}} wear it', { servers: andList(servers.map((x) => x.name ?? '')) })
  const usedBy = (theme: Installed) => !theme.enabled ? t('Not offered') : theme.wearers === 0 ? t('Nobody uses it yet')
    : t('{{count}} people use it', { count: theme.wearers, defaultValue_one: '{{count}} person uses it' })
  // A server's upload, in its line: when, its size and fonts, its format, who wears it
  const uploadedLine = (u: ServerUpload) => [
    u.uploadedBy ? t('Uploaded by {{name}} on {{date}}', { name: u.uploadedBy.name, date: longDate(u.createdAt) }) : t('Uploaded on {{date}}', { date: longDate(u.createdAt) }),
    u.fonts ? t('{{size}}, {{count}} fonts', { size: kb(u.bytes), count: u.fonts, defaultValue_one: '{{size}}, its own font' }) : t('{{size}}, colors only', { size: kb(u.bytes) }),
    t('format {{format}}', { format: u.format }),
    u.worn ? (u.members === null ? t('worn') : t('{{count}} members', { count: u.members, defaultValue_one: '{{count}} member' })) : t('kept, not worn'),
  ].join(' · ')

  return (
    <AdminLayout title={t('Themes')} subtitle={t('Themes everyone on {{instance}} can pick in Appearance, beside Light, Dark and Midnight.', { instance: name })}>
      <p className="mb-5 max-w-[680px] text-sm leading-relaxed text-muted">{t('A theme is a package of values, never code: colors, corner shapes, a backdrop, a glow and its fonts, all served from this instance. A package is checked before it’s installed.')}</p>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <input ref={input} type="file" accept=".zip,.json,.slandrtheme,application/zip,application/json" aria-label={t('Theme package')} className="sr-only" onChange={(e) => void choose(e.target.files?.[0])} />
        <button onClick={() => input.current?.click()} className={primaryButton}>{t('Install a theme…')}</button>
        <span className="text-sm text-muted">{t('A .zip with theme.json and its fonts, or a theme file alone. Up to {{size}}.', { size: kb(maxBytes) })}</span>
      </div>
      {themes && themes.length === 0 && (
        <EmptyState title={t('No themes installed yet')}>
          {invite && <Trans t={t}>New themes come first to <a href={invite} target="_blank" rel="noreferrer" className="font-semibold text-accent underline-offset-2 hover:underline">the deployers’ server</a> on {{ host: hostOf(invite) }}, where people who run Slandr share their own too.</Trans>}
        </EmptyState>
      )}
      {themes && themes.length > 0 && <p className="mb-1 text-[13px] text-muted">{t('Turning a theme off stops offering it and takes it off the people using it, who go back to their device’s theme. A theme installed here is worn on this instance only.')}</p>}
      <ul ref={list} className="divide-y divide-line"
        onDragOver={(e) => { if (held.current) e.preventDefault() }}
        onDrop={(e) => {
          e.preventDefault()
          // Before or after the row it's dropped on, by which half
          const row = (e.target as Element).closest<HTMLElement>('li[data-theme]')
          const i = row && themes ? themes.findIndex((one) => one.id === row.dataset.theme) : -1
          const at = i < 0 ? dropAt : e.clientY < row!.getBoundingClientRect().top + row!.offsetHeight / 2 ? i : i + 1
          if (held.current && at !== null) place(held.current, at)
          held.current = null; setDragId(null); setDropAt(null)
        }}>
        {themes?.map((one, i) => (
          <li key={one.id} aria-label={one.name} data-theme={one.id} className={`relative flex flex-wrap items-center gap-4 py-4 ${dragId === one.id ? 'opacity-40' : ''}`}
            onDragOver={(e) => {
              if (!held.current) return
              e.preventDefault()
              const r = e.currentTarget.getBoundingClientRect()
              setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
            }}>
            {dragId && dropAt === i && <span aria-hidden="true" className="absolute -top-0.5 left-0 right-0 z-10 h-[3px] rounded-full bg-accent" />}
            {dragId && dropAt === i + 1 && i === themes.length - 1 && <span aria-hidden="true" className="absolute -bottom-0.5 left-0 right-0 z-10 h-[3px] rounded-full bg-accent" />}
            {/* Dragging is the extra: the buttons do the same, by keyboard too */}
            {themes.length > 1 && (
              <span aria-hidden="true" draggable title={t('Drag to reorder')} data-grip
                className="-mr-2 hidden h-12 w-6 shrink-0 cursor-grab items-center justify-center text-muted hover:text-ink active:cursor-grabbing md:flex"
                onDragStart={(e) => {
                  held.current = one.id
                  setDragId(one.id)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', one.name)
                  const row = e.currentTarget.closest('li')
                  if (row) e.dataTransfer.setDragImage(row, 24, row.offsetHeight / 2)
                }}
                onDragEnd={() => { held.current = null; setDragId(null); setDropAt(null) }}>
                <svg width="12" height="24" viewBox="0 0 24 24" fill="currentColor">{GRIP}</svg>
              </span>
            )}
            <span aria-hidden="true" className="relative h-12 w-[72px] shrink-0 overflow-hidden rounded-lg border border-edge" style={{ background: one.theme.tokens.paper ? `rgb(${one.theme.tokens.paper})` : undefined }}>
              <span className="absolute bottom-2 left-2 h-3.5 w-[34px]" style={{ background: one.theme.tokens.accent ? `rgb(${one.theme.tokens.accent})` : 'rgb(var(--accent))', borderRadius: one.theme.corners?.pill ?? 7 }} />
            </span>
            <div className="min-w-0 flex-1 basis-[240px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold">{one.name}</span>
              </div>
              <p className="text-[13px] text-muted">{about(one.theme)} · {kb(one.bytes)}{one.author ? ` · ${t('by {{name}}', { name: one.author })}` : ''} · <span className="whitespace-nowrap">{t('format {{format}}', { format: one.format })}</span></p>
              {/* A theme installed before a contrast check it fails (0.9.18, part ten, board 18.82): no server can wear it */}
              {failing(one.theme) > 0 && <p className="text-[13px] font-semibold text-danger-ink">{t('Fails {{count}} contrast checks it was installed before: no server can wear it.', { count: failing(one.theme), defaultValue_one: 'Fails a contrast check it was installed before: no server can wear it.' })}</p>}
              <p className="text-[13px] text-muted">{usedBy(one)}{one.servers?.length ? ` · ${wornBy(one.servers)}` : ''}</p>
            </div>
            <span className="flex gap-2">
              <button data-move="up" onClick={() => shift(one, i, true)} disabled={i === 0} aria-label={t('Move {{theme}} up', { theme: one.name })} className={move}>{arrow('M6 15l6-6 6 6')}</button>
              <button data-move="down" onClick={() => shift(one, i, false)} disabled={i === themes.length - 1} aria-label={t('Move {{theme}} down', { theme: one.name })} className={move}>{arrow('M6 9l6 6 6-6')}</button>
            </span>
            <Switch on={one.enabled} label={t('Offer {{theme}} in Appearance', { theme: one.name })} onChange={(enabled) => void act(() => api.patch(`/api/instance/themes/${one.id}`, { enabled }), t('Could not save.'))} />
            <button onClick={() => setRemoving(one)} aria-label={t('Remove {{theme}}', { theme: one.name })} className={secondaryButton}>{t('Remove')}</button>
          </li>
        ))}
      </ul>
      {themes && themes.length > 0 && <p className="mt-2 text-[13px] text-muted">{t('People see them in this order, after Light, Dark and Midnight.')}</p>}
      <div className="relative"><p role="status" className="sr-only">{said}</p></div>
      <p className="mt-6 max-w-[680px] text-[13px] text-muted">{t('Anyone can make a theme: the format is in the API docs, under Themes. People can also load a theme file of their own in Appearance, for themselves only.')}</p>

      {/* Servers' own themes (0.9.18, part ten, board 18.78) */}
      <section aria-labelledby="server-themes-h" className="mt-8 border-t border-line pt-7">
        <h2 id="server-themes-h" className={`${sectionHeading} flex items-center`}>{t('Servers’ own themes')}{newBadge}</h2>
        <div className="mt-4 flex items-start justify-between gap-5">
          <div className="min-w-0">
            <div id="server-uploads-label" className="text-[15px] font-semibold">{t('Servers may upload their own')}</div>
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
              {serverUploads ? t('A server’s moderators with Manage server can upload a theme package for their server alone. It’s checked as your installs are, counts in Storage, and you can remove it below. Up to {{size}} each.', { size: storageSize(serverMax) })
                : t('Off: no server can upload a new theme or replace one. Those already uploaded stay worn until you or the server remove them.')}
            </p>
          </div>
          <Switch labelledBy="server-uploads-label" on={serverUploads} onChange={(on) => { setServerUploads(on); void act(() => api.put('/api/instance/themes/server-uploads', { on }), t('Could not save.')) }} />
        </div>
        <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2">
          <h3 className="text-[15px] font-semibold">{t('Servers wearing a theme they uploaded')}</h3>
          {uploads.length > 0 && <span className="text-[13px] text-muted">{uploads.some((u) => !u.server.id) ? t('{{count}} themes', { count: uploads.length, defaultValue_one: '{{count}} theme' }) : t('{{count}} servers', { count: new Set(uploads.map((u) => u.server.id)).size, defaultValue_one: '{{count}} server' })} · {t('{{size}}, under Themes in Storage', { size: kb(uploads.reduce((n, u) => n + u.bytes, 0)) })}</span>}
        </div>
        {uploads.length === 0 ? <p className="py-4 text-[13px] text-muted">{t('No server has uploaded a theme of its own.')}</p> : (
          <ul className="divide-y divide-line">
            {uploads.map((u) => (
              <li key={u.id} aria-label={t('{{theme}} in {{server}}', { theme: u.name, server: serverOf(u) })} data-server={u.server.id} className="flex flex-wrap items-center gap-4 py-4">
                <ThemeDrawing look={fileLook(u.theme, accent)} h={56} className="w-24 shrink-0" />
                <ServerTile server={u.server} current={false} size={36} />
                <div className="min-w-0 flex-1 basis-[240px]">
                  <div className="text-[15px]"><Trans t={t}><span className="font-semibold">{{ theme: u.name }}</span> <span className="text-muted">in</span> <span className="font-semibold">{{ server: serverOf(u) }}</span></Trans></div>
                  <p className="text-[13px] text-muted">{uploadedLine(u)}</p>
                  {u.fails.length > 0 && <p className="mt-0.5 text-[13px] font-semibold text-danger-ink">{t('Fails a contrast check: its members see their own theme.')}</p>}
                </div>
                <button onClick={() => setLooking(u)} aria-label={t('Look at {{theme}}', { theme: u.name })} className={secondaryButton}>{t('Look at it')}</button>
                <button onClick={() => { setReason(''); setTaking(u) }} aria-label={t('Remove {{theme}} from {{server}}', { theme: u.name, server: serverOf(u) })} className={`${secondaryButton} text-danger`}>{t('Remove')}</button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 max-w-[680px] text-[13px] text-muted">{t('Any server can also wear one of the themes above; that needs nothing from you. Removing a server’s theme puts it back on each member’s own, tells its moderators why, and deletes its fonts.')}</p>
      </section>

      {picked && (
        <Modal title={passes ? t('Install this theme?') : t('This theme can’t be installed')} onClose={() => setPicked(null)} width={540}>
          <p className="font-mono text-[13px] text-muted">{picked.file.name} · {kb(picked.file.size)}{picked.result.name ? ` · ${picked.result.name}` : ''}</p>
          <ul className="mt-4 space-y-2.5 text-[15px] leading-normal">
            {picked.result.checks.map((c) => (
              <li key={c.text} className="flex items-start gap-2.5">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`mt-0.5 shrink-0 ${!c.ok ? 'text-danger' : c.warning ? 'text-warn' : 'text-ok'}`}><path d={!c.ok ? CROSS : c.warning ? WARN : TICK} /></svg>
                <span><span className="sr-only">{!c.ok ? t('Failed:') : c.warning ? t('Warning:') : t('Passed:')} </span>{c.text}</span>
              </li>
            ))}
          </ul>
          {!passes && <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3.5 py-3 text-sm leading-relaxed text-danger-ink"><Trans t={t}><strong>Not installed.</strong> Ask whoever made it for a package that passes; nothing from this one was kept.</Trans></p>}
          {passes && warnings > 0 && <p className="mt-4 rounded-xl border border-edge bg-surface px-3.5 py-3 text-sm leading-relaxed text-ink-soft"><Trans t={t} count={warnings} tOptions={{ defaultValue_one: '<0>It can be installed.</0> A warning never stops a theme: this one says where some text, or an accent people here may have picked, will be harder to read with it.' }}><strong className="text-ink">It can be installed.</strong> A warning never stops a theme: these {{ count: warnings }} say where some text, or an accent people here may have picked, will be harder to read with it.</Trans></p>}
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setPicked(null)} className={secondaryButton}>{passes ? t('Cancel') : t('Close')}</button>
            {passes && <button onClick={() => void install()} disabled={busy} className={primaryButton}>{t('Install {{theme}}', { theme: picked.result.name ?? '' })}</button>}
          </div>
        </Modal>
      )}
      {looking && (
        <Modal title={t('{{theme}} in {{server}}', { theme: looking.name, server: serverOf(looking) })} onClose={() => setLooking(null)} width={560}>
          <ThemePreview server={looking.server} theme={{ base: looking.theme.base, file: looking.theme, name: looking.name }} tag={looking.name} />
          <p className="mt-3 text-[13px] text-muted">{looking.worn ? t('As {{server}}’s members see it.', { server: serverOf(looking) }) : t('Kept by {{server}}, not worn now.', { server: serverOf(looking) })}</p>
          <div className="mt-5 flex justify-end"><button onClick={() => setLooking(null)} className={secondaryButton}>{t('Close')}</button></div>
        </Modal>
      )}
      {taking && (
        <Modal title={t('Remove {{theme}} from {{server}}?', { theme: taking.name, server: serverOf(taking) })} onClose={() => setTaking(null)} width={540}>
          <p className="text-[15px] leading-relaxed text-muted">{`${!taking.worn
            ? t('It isn’t worn now; {{theme}}’s fonts are deleted.', { theme: taking.name, count: taking.fonts, defaultValue_one: 'It isn’t worn now; {{theme}}’s font is deleted.' })
            : taking.server.id
              ? t('{{server}} goes back to each member’s own theme, and {{theme}}’s fonts are deleted.', { server: taking.server.name, theme: taking.name, count: taking.fonts, defaultValue_one: '{{server}} goes back to each member’s own theme, and {{theme}}’s font is deleted.' })
              : t('A server goes back to each member’s own theme, and {{theme}}’s fonts are deleted.', { theme: taking.name, count: taking.fonts, defaultValue_one: 'A server goes back to each member’s own theme, and {{theme}}’s font is deleted.' })} ${taking.server.id
            ? t('{{server}}’s moderators see that an Admin removed it, with your reason if you give one. They can upload it again only if it passes the checks.', { server: taking.server.name })
            : t('A server’s moderators see that an Admin removed it, with your reason if you give one. They can upload it again only if it passes the checks.')}`}</p>
          <label htmlFor="theme-remove-reason" className={`${labelClass} mt-4`}>{t('Reason (optional, shown to {{server}}’s moderators)', { server: serverOf(taking) })}</label>
          <textarea id="theme-remove-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} className={`${inputClass} !h-24 py-3`} />
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setTaking(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button className={dangerButton} onClick={() => { const id = taking.id; setTaking(null); void act(() => api.delete(`/api/instance/server-themes/${id}`, { reason: reason.trim() || null }), t('Could not remove it.')) }}>{t('Remove it')}</button>
          </div>
        </Modal>
      )}
      {removing && (
        <Modal title={t('Remove {{theme}}?', { theme: removing.name })} onClose={() => setRemoving(null)}>
          <p className="text-sm leading-relaxed text-muted">{[
            t('It’s no longer offered, and its fonts are deleted.'),
            removing.wearers > 0 ? t('The {{count}} people using it go back to their device’s theme.', { count: removing.wearers, defaultValue_one: 'The person using it goes back to their device’s theme.' }) : t('Nobody is using it.'),
            ...(removing.servers?.length ? [removing.servers.some((x) => !x.name)
              ? t('The {{count}} servers wearing it go back to each member’s own theme.', { count: removing.servers.length, defaultValue_one: 'The server wearing it goes back to each member’s own theme.' })
              : t('{{servers}} go back to each member’s own theme.', { servers: andList(removing.servers.map((x) => x.name ?? '')), count: removing.servers.length, defaultValue_one: '{{servers}} goes back to each member’s own theme.' })] : []),
          ].join(' ')}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setRemoving(null)} className={secondaryButton}>{t('Cancel')}</button>
            <button className={dangerButton} onClick={() => { const id = removing.id; setRemoving(null); void act(() => api.delete(`/api/instance/themes/${id}`), t('Could not remove it.')) }}>{t('Remove it')}</button>
          </div>
        </Modal>
      )}
    </AdminLayout>
  )
}
