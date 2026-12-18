import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Accents, BADGE_DESCRIPTION_MAX, BADGE_ICONS, BADGE_NAME_MAX, BUILTIN_BADGES, builtinBadgeLook, builtinBadgeNamed, type Accent, type Badge,
} from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { ACCENT_COLORS } from '../../lib/brand'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Textarea } from '../ui/Textarea'
import { useInstanceStore } from '../../stores/instanceStore'
import { BadgeCoin } from './BadgeCoin'
import { badgeBase } from './giving'

const PICTURE_TYPES = ['image/png', 'image/gif', 'image/webp']
const PICTURE_MAX = 1 << 20
// Format characters (zero-width, bidi controls): the server refuses them, so the field says so first
const INVISIBLE = /\p{Cf}/u

type Field = 'name' | 'description' | 'look' | 'picture' | 'form'

/**
 * Make a badge, or change a made one (0.9.19, part nine, boards 19.42-2, 19.42-3, 19.44-4, 19.48-2, 19.50-3): Pick an
 * icon (search the 48 by name, the grid, one of the nine colours, the badge at the sizes it shows) or Upload a picture
 * (PNG, GIF or WebP up to 1 MB, cut to a circle by the server, a moving one kept still); a name of up to 32 and words
 * of up to 100, counted as the server counts them (UTF-16 code units, as a field's maxLength does). The server's
 * refusals in plain words, under what they're about: a built-in badge's name or look, the word filter, the limit.
 */
export function MakeBadgeDialog({ serverId, place, badge, onDone, onClose }: {
  serverId: string | null
  /** The instance's name, or the server's */
  place: string
  /** Edit this one; none: make a new one */
  badge?: Badge
  onDone: (badge: Badge) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  // A colour's name: the accent's, in the app's language
  const colourName = (c: Accent) => t(ACCENT_COLORS[c].name)
  const [tab, setTab] = useState<'icon' | 'picture'>(badge?.picture ? 'picture' : 'icon')
  const [query, setQuery] = useState('')
  const [icon, setIcon] = useState<string | null>(badge?.icon ?? null)
  const [colour, setColour] = useState<Accent>(badge?.colour ?? 'pine')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(badge?.picture ?? null)
  const [name, setName] = useState(badge?.name ?? '')
  const [description, setDescription] = useState(badge?.description ?? '')
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const ids = { name: useId(), description: useId(), search: useId(), colour: useId(), hint: useId() }
  useEffect(() => () => { if (file && preview) URL.revokeObjectURL(preview) }, [file, preview])

  const q = query.trim().toLowerCase()
  // By its name as it's drawn (translated, once the shared package marks the icons' names) or in English
  const found = useMemo(() => (q ? BADGE_ICONS.filter((i) => t(i.name).toLowerCase().includes(q) || i.name.toLowerCase().includes(q) || i.id.includes(q)) : BADGE_ICONS), [q, t])
  // What's refused before asking: a built-in badge's name (both lists), and its look (a server's)
  const builtinName = builtinBadgeNamed(name)
  const builtinLook = serverId && tab === 'icon' ? builtinBadgeLook(icon, colour) : null
  const nameError = errors.name
    ?? (builtinName ? (serverId ? t('{{badge}} is one of {{instance}}’s own badges. Pick another name.', { badge: BUILTIN_BADGES[builtinName].name, instance: instanceName }) : t('{{badge}} is one of the built-in badges. Pick another name.', { badge: BUILTIN_BADGES[builtinName].name })) : null)
    ?? (INVISIBLE.test(name) ? t('A name can’t hold invisible characters.') : null)
  const lookError = errors.look ?? (builtinLook ? t('That’s {{badge}}’s look, one of {{instance}}’s own badges. Pick another colour or icon.', { badge: BUILTIN_BADGES[builtinLook].name, instance: instanceName }) : null)
  const look = tab === 'icon' ? { icon, colour, picture: null } : { icon: null, colour: null, picture: preview }
  const ready = !!name.trim() && !nameError && !lookError && (tab === 'icon' ? !!icon : !!preview) && !INVISIBLE.test(description)

  const choose = (f: File | undefined) => {
    if (!f) return
    if (!PICTURE_TYPES.includes(f.type)) { setErrors({ picture: t('Pick a PNG, GIF or WebP picture.') }); return }
    if (f.size > PICTURE_MAX) { setErrors({ picture: t('That picture is over 1 MB. Pick a smaller one.') }); return }
    if (file && preview) URL.revokeObjectURL(preview)
    setErrors({})
    setFile(f)
    setPreview(URL.createObjectURL(f))
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setErrors({})
    const base = badgeBase(serverId)
    const words = { name: name.trim(), description: description.trim() }
    // Whether the request that failed carried the picture: what the server refuses then, without naming a field, is it
    let withPicture = false
    try {
      let made: Badge
      if (!badge) {
        withPicture = tab !== 'icon'
        made = tab === 'icon'
          ? (await api.post<{ badge: Badge }>(base, { ...words, icon, colour })).badge
          : (await api.uploadForm<{ badge: Badge }>(base, words, file!)).badge
      } else {
        const lookChanged = tab === 'icon' && (icon !== badge.icon || colour !== badge.colour)
        // A new picture first: one the server refuses saves nothing, the words included
        if (tab === 'picture' && file) {
          withPicture = true
          await api.uploadForm<{ badge: Badge }>(`${base}/${badge.id}/picture`, {}, file, 'PUT')
          withPicture = false
        }
        made = (await api.patch<{ badge: Badge }>(`${base}/${badge.id}`, { ...words, ...(lookChanged && { icon, colour }) })).badge
      }
      onDone(made)
    } catch (err) {
      const body = err instanceof ApiError ? err.body : {}
      const message = err instanceof ApiError ? err.message : t('That didn’t save. Try again.')
      const code = String(body.code ?? '')
      // The field the server names (0.9.20: its words are in the app's language, so they can't be read for which), or
      // the picture when the request carried it; an older server's by its English
      const named = ['name', 'description', 'picture', 'look'].includes(String(body.field)) ? (String(body.field) as Field) : null
      const field: Field = named ?? (code === 'BUILTIN_LOOK' ? 'look'
        : code === 'WORD_FILTER' ? (/description/i.test(message) ? 'description' : 'name')
        : code === 'BUILTIN_NAME' || body.error === 'Taken' ? 'name'
        : code === 'BADGE_LIMIT' ? 'form'
        // (a picture's own refusals: a bad image, too large, the wrong kind; anything else, 429 say, is the form's)
        : (withPicture && err instanceof ApiError && [400, 413, 415, 422].includes(err.status)) || /picture|image|file/i.test(message) ? 'picture'
        : /description/i.test(message) ? 'description' : /\bname\b/i.test(message) ? 'name' : 'form')
      setErrors({ [field]: message })
      setBusy(false)
    }
  }

  const tabClass = (on: boolean) => `h-11 shrink-0 border-b-2 px-3.5 text-[15px] font-semibold ${on ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`
  return (
    <Modal title={badge ? t('Edit {{badge}}', { badge: badge.name }) : t('Make a badge')} onClose={onClose} width={640}>
      <form onSubmit={(e) => void save(e)} noValidate>
        <p className="-mt-2 mb-4 text-[15px] leading-normal text-ink-soft">
          {serverId ? t('For {{place}} only: members wear it on their card inside it.', { place }) : t('For anyone on {{place}}. Give it from its page, a person’s row in Users, or their card.', { place })}
        </p>
        <div role="tablist" aria-label={t('The badge’s picture')} className="mb-4 flex gap-1 border-b border-line">
          <button type="button" role="tab" aria-selected={tab === 'icon'} onClick={() => { setTab('icon'); setErrors({}) }} className={tabClass(tab === 'icon')}>{t('Pick an icon')}</button>
          <button type="button" role="tab" aria-selected={tab === 'picture'} onClick={() => { setTab('picture'); setErrors({}) }} className={tabClass(tab === 'picture')}>{t('Upload a picture')}</button>
        </div>

        {tab === 'icon' ? (
          <div role="tabpanel" aria-label={t('Pick an icon')}>
            <label className="flex h-11 items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input id={ids.search} aria-label={t('Search the icons')} placeholder={t('Search {{count}} icons by name', { count: BADGE_ICONS.length })} value={query} onChange={(e) => setQuery(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none" />
              {q && <span className="shrink-0 text-[13px]">{t('{{count}} found', { count: found.length })}</span>}
            </label>
            <div role="group" aria-label={t('Icons')} className={`mt-3 grid max-h-[232px] gap-1.5 sm:max-h-[304px] overflow-y-auto p-0.5 ${q ? 'grid-cols-4 sm:grid-cols-6' : 'grid-cols-6 sm:grid-cols-8'}`}>
              {found.map((i) => {
                const on = icon === i.id
                return (
                  <button key={i.id} type="button" aria-pressed={on} aria-label={t(i.name)} title={t(i.name)} onClick={() => { setIcon(i.id); setErrors({}) }}
                    className={`flex min-h-11 flex-col items-center justify-center gap-1 rounded-10 py-1 ${on ? 'bg-selected' : 'hover:bg-hover'}`}>
                    {on ? <BadgeCoin badge={{ icon: i.id, colour, picture: null }} size={36} /> : (
                      <span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-full bg-track text-ink-soft">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={i.d} /></svg>
                      </span>
                    )}
                    {q && <span className="px-1 text-center text-xs font-medium leading-tight">{t(i.name)}</span>}
                  </button>
                )
              })}
              {!found.length && <p className="col-span-full py-4 text-center text-sm text-muted">{t('No icon is called that.')}</p>}
            </div>
            <div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <div>
                <div id={ids.colour} className="mb-1.5 text-[13px] font-semibold text-muted">{t('Colour')} <span className="ml-1 text-ink">{colourName(colour)}</span></div>
                <div role="radiogroup" aria-labelledby={ids.colour} className="flex flex-wrap gap-1 sm:gap-1.5">
                  {Accents.map((c) => (
                    <button key={c} type="button" role="radio" aria-checked={colour === c} aria-label={colourName(c)} onClick={() => { setColour(c); setErrors({}) }}
                      className={`relative flex h-[30px] w-[30px] items-center justify-center rounded-full before:absolute before:-inset-x-0.5 before:-inset-y-[7px] before:content-[''] sm:h-9 sm:w-9 sm:before:-inset-1 ${colour === c ? 'shadow-[0_0_0_2px_rgb(var(--panel)),0_0_0_4px_rgb(var(--ink))]' : ''}`}
                      style={{ background: `rgb(var(--badge-${c}))` }}>
                      {colour === c && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgb(var(--panel))" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
                    </button>
                  ))}
                </div>
              </div>
              <AsItShows look={look} />
            </div>
            {lookError && <p role="alert" className="mt-2 text-sm font-medium text-danger">{lookError}</p>}
          </div>
        ) : (
          <div role="tabpanel" aria-label={t('Upload a picture')}>
            <input ref={picker} type="file" accept={PICTURE_TYPES.join(',')} className="hidden" aria-label={t('Choose a picture')} onChange={(e) => { choose(e.target.files?.[0]); e.target.value = '' }} />
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-14 border border-line p-4">
              {preview ? <BadgeCoin badge={look} size={72} /> : <span aria-hidden="true" className="h-[72px] w-[72px] rounded-full border-2 border-dashed border-edge" />}
              <div className="flex min-w-0 flex-col gap-2.5">
                {preview && <AsItShows look={look} labelled />}
                <button type="button" onClick={() => picker.current?.click()} className={`${secondaryButton} self-start`}>{preview ? t('Choose another') : t('Choose a picture')}</button>
              </div>
            </div>
            <p className="mt-1.5 text-[13px] text-muted">{t('PNG, GIF or WebP, up to 1 MB. It’s cut to a circle; a moving picture keeps its first frame.')}</p>
            {errors.picture && <p role="alert" className="mt-1 text-sm font-medium text-danger">{errors.picture}</p>}
          </div>
        )}

        <div className="mt-5 flex items-baseline justify-between">
          <label htmlFor={ids.name} className={labelClass}>{t('Name')}</label>
          <span className="text-xs text-muted">{t('{{used, number}} of {{max, number}}', { used: name.length, max: BADGE_NAME_MAX })}</span>
        </div>
        <input id={ids.name} value={name} maxLength={BADGE_NAME_MAX} autoComplete="off" onChange={(e) => { setName(e.target.value); setErrors({}) }}
          aria-invalid={!!nameError || undefined} aria-describedby={nameError ? `${ids.name}-error` : undefined}
          className={`${inputClass} ${nameError ? '!border-danger' : ''}`} />
        {nameError && <p id={`${ids.name}-error`} role="alert" className="mt-1 text-sm font-medium text-danger">{nameError}</p>}

        <div className="mt-4 flex items-baseline justify-between">
          <label htmlFor={ids.description} className={labelClass}>{t('Description')}</label>
          <span className="text-xs text-muted">{t('{{used, number}} of {{max, number}}', { used: description.length, max: BADGE_DESCRIPTION_MAX })}</span>
        </div>
        <Textarea id={ids.description} rows={2} value={description} maxLength={BADGE_DESCRIPTION_MAX} aria-describedby={ids.hint}
          aria-invalid={!!errors.description || undefined} onChange={(e) => { setDescription(e.target.value.replace(/\n/g, ' ')); setErrors({}) }} />
        <p id={ids.hint} className="mt-1 text-[13px] text-muted">{t('What people see when they point at it or tap it.')}</p>
        {errors.description && <p role="alert" className="mt-1 text-sm font-medium text-danger">{errors.description}</p>}
        {INVISIBLE.test(description) && <p role="alert" className="mt-1 text-sm font-medium text-danger">{t('A description can’t hold invisible characters.')}</p>}

        <p className="mt-4 text-[13px] text-muted">
          {serverId ? t('Given and taken by whoever holds Manage roles here. Each is written in the Audit log.') : t('Given and taken by Admins with Manage users. Each is written in the Audit log.')}
        </p>
        {errors.form && <p role="alert" className="mt-3 text-sm font-medium text-danger">{errors.form}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={!ready || busy} className={primaryButton}>{busy ? t('Saving…') : badge ? t('Save') : t('Make the badge')}</button>
        </div>
      </form>
    </Modal>
  )
}

/** The badge at the sizes it shows: a card's 28, its description's 40, Users' 20 */
function AsItShows({ look, labelled }: { look: { icon: string | null; colour: Accent | null; picture: string | null }; labelled?: boolean }) {
  const { t } = useTranslation()
  const sizes: [number, string][] = [[28, t('On a card')], [40, t('Its description')], [20, t('In Users')]]
  if (labelled) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted">
        {sizes.map(([size, label]) => <span key={size} className="flex items-center gap-2">{label}<BadgeCoin badge={look} size={size} /></span>)}
      </div>
    )
  }
  return (
    <div className="flex items-center gap-2.5">
      <span className="mr-1 text-[13px] font-semibold text-muted">{t('As it shows')}</span>
      {look.icon || look.picture ? sizes.map(([size]) => <BadgeCoin key={size} badge={look} size={size} />) : <span className="text-[13px] text-muted">{t('Pick an icon')}</span>}
    </div>
  )
}
