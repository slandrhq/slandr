import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { BoneRows, BoneTiles, Bones, useSettle } from '../../components/ui/Bones'
import { useSearchParams } from 'react-router-dom'
import { EMOJI_NAME, type ServerEmoji } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { useEmojiStore } from '../../stores/emojiStore'
import { useGifStore, type Gif } from '../../stores/gifStore'
import { Modal, primaryButton, reach, reachPill, secondaryButton } from '../../components/ui/Modal'
import { Avatar } from '../../components/ui/Avatar'
import { ProviderMark } from '../../components/ui/ProviderButtons'
import { AnimImg } from '../../components/ui/AnimImg'
import { EmptyState } from '../../components/ui/EmptyState'
import { useSoundStore } from '../../stores/soundStore'
import { ServerSounds } from './Sounds'
import { ZipBar } from './ZipBar'
import { PageHeader } from '../../components/layout/SettingsPage'
import { shortDate } from '../../lib/clock'
import { useUnsaved } from '../../lib/leaveGuard'
import { sizeIn } from './sizes'

const TYPES = ['image/png', 'image/gif', 'image/webp']
const DISCORD = { kind: 'discord', name: 'Discord' } as const
const GIF_WORD = 'GIF' // i18n-english: a name, as written everywhere
const dateOf = shortDate
/** A file's name as an emoji name: "Wood Glue!.png" → "wood_glue". */
const nameFrom = (file: string) => file.replace(/\.[a-z0-9]+$/i, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)

/**
 * Server settings → Emoji, GIFs and sounds (0.7.7): the server's own emoji,
 * which everyone here uses in messages and reactions, its GIFs, and the
 * sounds on its soundboard (0.9.11). Manage emoji, GIFs and sounds adds,
 * renames and removes them, up to the server's limits.
 */
export function ServerEmojiPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const emoji = useEmojiStore((s) => s.byServer[serverId])
  const limit = useEmojiStore((s) => s.limit[serverId] ?? 100)
  const load = useEmojiStore((s) => s.load)
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [error, setError] = useState('')
  // ?tab=sounds: "Manage sounds" on a call's soundboard lands on that tab
  const [params] = useSearchParams()
  const asked = params.get('tab')
  const [tab, setTab] = useState<'emoji' | 'gifs' | 'sounds'>(asked === 'sounds' || asked === 'gifs' ? asked : 'emoji')
  // Ready at rest: only the tab that is shown waits, as its bones do (the list is not drawn under another tab)
  const settling = useSettle(tab === 'emoji' ? !!emoji : true)
  const sounds = useSoundStore((s) => s.byServer[serverId])
  const soundLimit = useSoundStore((s) => s.limit[serverId] ?? 48)
  const gifs = useGifStore((s) => s.byServer[serverId])
  const gifLimit = useGifStore((s) => s.limit[serverId] ?? 50)
  useEffect(() => { inBackground(load(serverId)); inBackground(useGifStore.getState().loadServer(serverId)); inBackground(useSoundStore.getState().load(serverId)) }, [serverId, load])
  const full = !!emoji && emoji.length >= limit

  const rename = async (e: ServerEmoji, name: string) => {
    setError('')
    try { await api.patch(`/api/servers/${serverId}/emoji/${e.id}`, { name }); await load(serverId); setRenaming(null) }
    catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t rename it.')) }
  }
  const remove = async (e: ServerEmoji) => {
    setError('')
    try { await api.delete(`/api/servers/${serverId}/emoji/${e.id}`); await load(serverId) }
    catch { setError(t('That didn’t remove it.')) }
  }

  return (
    <>
      <PageHeader tight title={t('Emoji, GIFs and sounds')}
        sub={tab === 'sounds'
          ? t('{{server}}’s own sounds, for its soundboard in calls. They play only in {{server}}.', { server: serverName })
          : t('{{server}}’s own emoji, for anyone here to use in messages and reactions. They can be used only in {{server}}.', { server: serverName })}
        action={tab === 'emoji' && <button type="button" onClick={() => setAdding(true)} disabled={full} className={primaryButton}>{t('Upload emoji')}</button>} />
      <div role="tablist" aria-label={t('Emoji, GIFs and sounds')} className="mb-5 mt-4 flex gap-1 border-b border-line">
        <button role="tab" aria-selected={tab === 'emoji'} onClick={() => setTab('emoji')} className={`h-11 border-b-2 px-3.5 text-[15px] font-semibold ${tab === 'emoji' ? 'border-accent' : 'border-transparent'}`}><Trans t={t}>Emoji <span className="font-medium text-muted">{{ made: emoji?.length ?? 0 }}<span className="hidden sm:inline"> of {{ limit }}</span></span></Trans></button>
        <button role="tab" aria-selected={tab === 'gifs'} onClick={() => setTab('gifs')} className={`h-11 border-b-2 px-3.5 text-[15px] font-semibold ${tab === 'gifs' ? 'border-accent' : 'border-transparent'}`}><Trans t={t}>GIFs <span className="font-medium text-muted">{{ made: gifs?.length ?? 0 }}<span className="hidden sm:inline"> of {{ limit: gifLimit }}</span></span></Trans></button>
        <button role="tab" aria-selected={tab === 'sounds'} onClick={() => setTab('sounds')} className={`h-11 border-b-2 px-3.5 text-[15px] font-semibold ${tab === 'sounds' ? 'border-accent' : 'border-transparent'}`}><Trans t={t}>Sounds <span className="font-medium text-muted">{{ made: sounds?.length ?? 0 }}<span className="hidden sm:inline"> of {{ limit: soundLimit }}</span></span></Trans></button>
      </div>
      {/* Many at once (0.9.12): a zip up, and everything down as one */}
      <ZipBar key={tab} serverId={serverId} serverName={serverName} kind={tab} count={tab === 'emoji' ? emoji?.length : tab === 'gifs' ? gifs?.length : sounds?.length} />
      {tab === 'sounds' ? <ServerSounds serverId={serverId} serverName={serverName} /> : tab === 'gifs' ? <ServerGifs serverId={serverId} serverName={serverName} gifs={gifs} limit={gifLimit} /> : <>
      {full && <p role="status" className="mb-4 rounded-xl bg-selected px-4 py-3 text-sm">{t('{{server}} has {{count}} of {{count}} emoji. Remove one to add another.', { server: serverName, count: limit, defaultValue_one: '{{server}} has {{count}} of {{count}} emoji. Remove it to add another.' })}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!emoji ? <Bones label={t('Loading emoji')}><div className="divide-y divide-line border-y border-line"><BoneRows picture={32} lines={1} row="min-h-14 items-center gap-4 py-2" /></div></Bones> : emoji.length === 0 ? (
        <EmptyState title={t('No emoji yet')}>{t('Upload a PNG, GIF or WebP and give it a name; people use it as :its_name:.')}</EmptyState>
      ) : (
        <ul aria-label={t('{{server}}’s emoji', { server: serverName })} className={`divide-y divide-line border-y border-line${settling ? ' settle-rows' : ''}`}>
          {emoji.map((e) => (
            <li key={e.id} className="flex min-h-14 flex-wrap items-center gap-4 py-2">
              <AnimImg src={e.url} alt="" className="h-8 w-8 object-contain" />
              {renaming === e.id ? (
                <RenameField emoji={e} onSave={(name) => void rename(e, name)} onCancel={() => setRenaming(null)} />
              ) : (
                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="truncate text-[15px] font-semibold">:{e.name}:</span>
                  {e.animated && <span className="rounded-pill bg-selected px-2 py-0.5 text-[11px] font-bold uppercase tracking-[.06em]">{t('Animated')}</span>}
                </span>
              )}
              <span className="flex items-center gap-2 text-sm text-ink-soft">
                {e.createdBy && <Avatar id={e.createdBy.id} name={e.createdBy.name} size={22} />}
                {/* An imported one says where it came from (0.9.19), not "Someone" */}
                {!e.createdBy && e.importedFrom === 'discord' && <ProviderMark provider={DISCORD} size={18} />}
                {e.createdBy?.name ?? (e.importedFrom === 'discord' ? t('Imported from Discord') : e.importedFrom === 'archive' ? t('Imported from an archive') : t('Someone'))} · {dateOf(e.createdAt)}
              </span>
              {renaming !== e.id && (
                <span className="flex gap-1">
                  <button type="button" onClick={() => setRenaming(e.id)} className="h-9 rounded-pill px-3 text-sm font-semibold hover:bg-hover">{t('Rename')}</button>
                  <button type="button" onClick={() => void remove(e)} aria-label={t('Remove {{name}}', { name: `:${e.name}:` })} className={`${reachPill} h-9 rounded-pill px-3 text-sm font-semibold text-danger hover:bg-danger-soft`}>{t('Remove')}</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[13px] text-muted">{t('Removing one keeps it in old messages as its :name:.')}</p>
      </>}
      {adding && <AddEmojiDialog serverId={serverId} onClose={() => setAdding(false)} />}
    </>
  )
}

function RenameField({ emoji, onSave, onCancel }: { emoji: ServerEmoji; onSave: (name: string) => void; onCancel: () => void }) {
  const { t } = useTranslation('admin')
  const [name, setName] = useState(emoji.name)
  // A new name typed and not saved: leaving asks first (0.9.18, 5d)
  useUnsaved(name !== emoji.name)
  const valid = EMOJI_NAME.test(name)
  return (
    <form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (valid) onSave(name) }}>
      <label className="sr-only" htmlFor={`rename-${emoji.id}`}>{t('New name for {{name}}', { name: `:${emoji.name}:` })}</label>
      <span className="text-muted">:</span>
      <input id={`rename-${emoji.id}`} autoFocus value={name} onChange={(e) => setName(e.target.value.toLowerCase())} onKeyDown={(e) => e.key === 'Escape' && onCancel()}
        className="h-9 min-w-0 flex-1 rounded-lg border border-edge bg-surface px-2.5 text-[15px] outline-none focus:border-accent" />
      <span className="text-muted">:</span>
      <button type="submit" disabled={!valid} className="h-9 rounded-pill bg-accent px-3.5 text-sm font-semibold text-on-accent disabled:opacity-50">{t('Save')}</button>
      <button type="button" onClick={onCancel} className="h-9 rounded-pill px-3 text-sm font-semibold hover:bg-hover">{t('Cancel')}</button>
    </form>
  )
}

/** Add an emoji: a picture, its previews at the sizes it shows, and its name. */
function AddEmojiDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const load = useEmojiStore((s) => s.load)
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  // A picture picked and not added: leaving (Back, closing the tab, the desktop app's Quit) asks first (0.9.18, 5d)
  useUnsaved(!!file)
  const pick = (f: File | undefined) => {
    setError('')
    if (!f) return
    if (!TYPES.includes(f.type)) return setError(t('Try a PNG, GIF or WebP.'))
    if (f.size > 1024 * 1024) return setError(t('That file is {{size}}. Emoji can be up to 1 MB.', { size: sizeIn(f.size / 1024 / 1024, 'megabyte', 1) }))
    setFile(f); setUrl(URL.createObjectURL(f)); if (!name) setName(nameFrom(f.name))
  }
  const valid = EMOJI_NAME.test(name)
  const save = async () => {
    if (!file || !valid) return
    setBusy(true); setError('')
    try { await api.uploadForm(`/api/servers/${serverId}/emoji`, { name }, file); await load(serverId); onClose() }
    catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t upload.')); setBusy(false) }
  }
  return (
    <Modal title={t('Add an emoji')} onClose={onClose} width={580}>
      <p className="mb-4 text-sm text-muted">{t('PNG, GIF or WebP, up to 1 MB. Animated ones can move for up to 5 seconds.')}</p>
      <div className="mb-5 flex flex-wrap items-center gap-5 rounded-14 border border-line bg-surface p-4">
        {url ? <img src={url} alt={t('The new emoji')} className="h-[72px] w-[72px] object-contain" />
          : <span className="flex h-[72px] w-[72px] items-center justify-center rounded-xl border border-dashed border-faint text-muted">?</span>}
        <div className="min-w-0 flex-1">
          {file && url ? (
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <span className="flex items-center gap-1">{t('In a message')} <img src={url} alt="" className="h-6 w-6 object-contain" /></span>
              <span className="flex h-[30px] items-center gap-1.5 rounded-pill border border-edge pl-1 pr-2"><img src={url} alt="" className="h-5 w-5 object-contain" /><b className="text-xs">1</b></span>
              <span className="flex items-center gap-1">{t('On its own')} <img src={url} alt="" className="h-11 w-11 object-contain" /></span>
            </div>
          ) : <p className="text-sm text-muted">{t('Choose a picture to see it at its sizes.')}</p>}
          <button type="button" onClick={() => picker.current?.click()} className={`${secondaryButton} mt-3 h-10 text-sm`}>{file ? t('Choose another') : t('Choose a picture')}</button>
          <input ref={picker} type="file" accept={TYPES.join(',')} className="sr-only" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
        </div>
      </div>
      <label htmlFor="emoji-name" className="mb-1.5 block text-sm font-semibold">{t('Name')}</label>
      <div className="flex items-center gap-1.5">
        <span className="text-muted">:</span>
        <input id="emoji-name" value={name} maxLength={32} onChange={(e) => setName(e.target.value.toLowerCase())}
          className="h-12 min-w-0 flex-1 rounded-10 border border-edge bg-surface px-4 text-[15px] outline-none focus:border-accent" />
        <span className="text-muted">:</span>
      </div>
      <p className="mt-1.5 text-[13px] text-muted"><Trans t={t}>Letters, numbers and _ only. People type <b className="text-ink">{{ name: `:${name || t('its_name')}:` }}</b> to use it.</Trans></p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" onClick={() => void save()} disabled={!file || !valid || busy} className={primaryButton}>{busy ? t('Adding…') : t('Add emoji')}</button>
      </div>
    </Modal>
  )
}

/** The server's own GIFs (0.7.7): in everyone's GIF picker here. */
function ServerGifs({ serverId, serverName, gifs, limit }: { serverId: string; serverName: string; gifs: Gif[] | undefined; limit: number }) {
  const { t } = useTranslation('admin')
  const loadServer = useGifStore((s) => s.loadServer)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const full = !!gifs && gifs.length >= limit
  const upload = async (file: File) => {
    setBusy(true); setError('')
    try { await api.uploadForm(`/api/servers/${serverId}/gifs`, { name: nameFrom(file.name).replace(/_/g, ' ') }, file); await loadServer(serverId) }
    catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t upload.')) }
    finally { setBusy(false) }
  }
  const remove = async (g: Gif) => {
    try { await api.delete(`/api/servers/${serverId}/gifs/${g.id}`); await loadServer(serverId) } catch { setError(t('That didn’t remove it.')) }
  }
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted">{t('Shown in the GIF picker for everyone in {{server}}. GIF, WebP or PNG, up to 10 MB; animations up to 10 seconds.', { server: serverName })}</p>
        <button type="button" disabled={full || busy} onClick={() => picker.current?.click()} className={`${primaryButton} disabled:opacity-50`}>{busy ? t('Uploading…') : t('Upload a GIF')}</button>
        <input ref={picker} type="file" accept="image/gif,image/webp,image/png" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
      </div>
      {full && <p role="status" className="mb-4 rounded-xl bg-selected px-4 py-3 text-sm">{t('{{server}} has {{count}} of {{count}} GIFs. Remove one to add another.', { server: serverName, count: limit, defaultValue_one: '{{server}} has {{count}} of {{count}} GIF. Remove it to add another.' })}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!gifs ? <Bones label={t('Loading GIFs')}><BoneTiles tiles={4} grid="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" tile="h-[194px]" /></Bones> : gifs.length === 0 ? (
        <EmptyState title={t('No GIFs yet')}>{t('Upload one, and everyone here finds it in their GIF picker.')}</EmptyState>
      ) : (
        <ul aria-label={t('{{server}}’s GIFs', { server: serverName })} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {gifs.map((g) => (
            <li key={g.id} className="overflow-hidden rounded-14 border border-line bg-surface">
              <AnimImg src={g.url} alt={g.alt ?? ''} className="block h-36 w-full object-cover" />
              <div className="flex items-center gap-2 px-3 py-2 text-[13px] text-ink-soft">
                <span className="min-w-0 flex-1 truncate">{g.alt || GIF_WORD}</span>
                <button type="button" onClick={() => void remove(g)} aria-label={g.alt ? t('Remove {{name}}', { name: g.alt }) : t('Remove this GIF')} className={`${reach} h-8 rounded-pill px-2.5 font-semibold text-danger before:inset-x-0 before:-inset-y-1.5 hover:bg-danger-soft`}>{t('Remove')}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
