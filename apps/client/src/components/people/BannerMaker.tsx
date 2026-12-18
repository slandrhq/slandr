import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BANNER_PATTERNS, BANNER_TEXT_MAX, bannerColors, mixHex, tk, type BannerDesign } from '@slandr/shared'
import { ChoiceDot, choiceGroup, choiceOption, radioKeys } from '../ui/Choice'
import { MadeBanner } from '../ui/MadeBanner'
import { inputClass, labelClass, primaryButton, reachPill, reachPillEdged, secondaryButton } from '../ui/Modal'

// The nine quick picks (0.7.7's banner colours): the accents' deep shades, which white text and avatars sit well on.
// Their names marked for the catalog (the accents' own), translated where they're drawn.
export const BANNER_COLORS = [
  { name: tk('Plum'), hex: '#7b1b4e' }, { name: tk('Violet'), hex: '#5b3e9a' }, { name: tk('Iris'), hex: '#3d4f9a' },
  { name: tk('Ocean'), hex: '#1f5f7a' }, { name: tk('Pine'), hex: '#2f6f5e' }, { name: tk('Moss'), hex: '#4f6420' },
  { name: tk('Ochre'), hex: '#7a5a0c' }, { name: tk('Amber'), hex: '#8a4b2d' }, { name: tk('Slate'), hex: '#434a58' },
]

const HEX = /^#[0-9a-f]{6}$/i
const KINDS = [{ kind: 'color', label: tk('Colour') }, { kind: 'gradient', label: tk('Gradient') }, { kind: 'pattern', label: tk('Pattern') }] as const
const PATTERN_NAMES: Record<(typeof BANNER_PATTERNS)[number], string> = { dots: tk('Dots'), grid: tk('Grid'), waves: tk('Waves'), stripes: tk('Stripes') }
const ANGLE_STEPS = [0, 45, 90, 135, 180]

/** What a new design starts as: a design kept from before, a banner colour chosen before 0.9.21, or Ocean. */
export function startingDesign(design: BannerDesign | null | undefined, color?: string | null): BannerDesign {
  if (design) return design
  return { kind: 'color', colors: [color && HEX.test(color) ? color.toLowerCase() : '#1f5f7a'] }
}

/**
 * Any colour (0.9.21): today's nine quick picks first, then any colour by its code, typed or picked
 * with the system's own picker. Contrast is handled where something sits over a banner, not by limiting colours.
 */
function ColourPick({ id, label, value, onPick }: { id: string; label: string; value: string; onPick: (hex: string) => void }) {
  const { t } = useTranslation()
  const [typed, setTyped] = useState<string | null>(null)
  const own = !BANNER_COLORS.some((c) => c.hex === value)
  return (
    <div role="group" aria-labelledby={id} className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-labelledby={id} className="flex flex-wrap items-center gap-2">
        {BANNER_COLORS.map((c) => (
          <button key={c.hex} type="button" role="radio" aria-checked={value === c.hex} aria-label={t(c.name)} title={t(c.name)} onClick={() => { setTyped(null); onPick(c.hex) }}
            className="h-11 w-11 rounded-pill border-2 border-paper md:h-8 md:w-8" style={{ background: c.hex, boxShadow: value === c.hex ? '0 0 0 2px rgb(var(--ink))' : '0 0 0 1px rgb(var(--edge))' }} />
        ))}
      </div>
      <span className={`flex h-11 items-center gap-2 rounded-10 border bg-surface pl-1.5 pr-2 md:h-9 ${own ? 'border-accent shadow-[0_0_0_1px_rgb(var(--accent))]' : 'border-edge'}`}>
        <input type="color" aria-label={t('Pick any colour for {{what}}', { what: label })} value={value} onChange={(e) => { setTyped(null); onPick(e.target.value.toLowerCase()) }}
          className="h-7 w-7 cursor-pointer rounded-md border-0 bg-transparent p-0 md:h-6 md:w-6" />
        <input aria-label={t('Colour code for {{what}}', { what: label })} value={typed ?? value.toUpperCase()} maxLength={7} spellCheck={false}
          onChange={(e) => { const v = e.target.value.trim(); setTyped(v); const hex = v.startsWith('#') ? v : `#${v}`; if (HEX.test(hex)) onPick(hex.toLowerCase()) }}
          onBlur={() => setTyped(null)} className="w-[76px] bg-transparent font-mono text-[13px] text-ink outline-none" />
      </span>
    </div>
  )
}

/**
 * Make a banner (0.9.21, board 21.1): a colour, a two-colour gradient with its angle, or a pattern (dots, grid, waves,
 * stripes) in a ground and a second colour at a scale, and an optional line of text, drawn as text over it. Nothing is
 * saved as it's picked (dragging the angle would save each step): Save banner keeps it. `preview` draws the banner where
 * it'll be seen (the profile card or the server's card, in light and dark), beside or above the maker.
 */
export function BannerMaker({ start, onSave, onCancel, preview, wide = false }: {
  start: BannerDesign
  onSave: (design: BannerDesign) => Promise<void>
  onCancel: () => void
  preview: (design: BannerDesign) => ReactNode
  wide?: boolean
}) {
  const { t } = useTranslation()
  const [d, setD] = useState<BannerDesign>(start)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [a, b] = bannerColors(d)
  const set = (change: Partial<BannerDesign>) => { setError(''); setD((was) => ({ ...was, ...change })) }
  const kind = (k: BannerDesign['kind']) => set({
    kind: k,
    // A gradient and a pattern start from a second colour: a lighter shade of the first, until it's changed
    colors: k === 'color' ? [a] : [a, d.colors[1] ?? mixHex(a, '#ffffff', k === 'gradient' ? 0.4 : 0.28)],
    ...(k === 'gradient' && d.angle === undefined && { angle: 120 }),
    ...(k === 'pattern' && !d.pattern && { pattern: 'dots', scale: 2 }),
  })
  const save = async () => {
    setBusy(true)
    setError('')
    // Only what its kind draws is kept
    const kept: BannerDesign = {
      kind: d.kind, colors: d.kind === 'color' ? [a] : [a, b],
      ...(d.kind === 'gradient' && { angle: d.angle ?? 120 }),
      ...(d.kind === 'pattern' && { pattern: d.pattern ?? 'dots', scale: d.scale ?? 2 }),
      ...(d.text?.trim() && { text: d.text.trim() }),
    }
    try { await onSave(kept) } catch (err) { setError(err instanceof Error && err.message ? err.message : t('Could not save the banner.')) } finally { setBusy(false) }
  }
  const angle = d.angle ?? 120

  const maker = (
    <div className={`min-w-0 rounded-14 border border-line bg-surface p-4 ${wide ? '' : 'md:w-[400px] md:shrink-0'}`}>
      <h3 id="maker-kind" className="mb-2 text-sm font-semibold">{t('Make one')}</h3>
      <div role="radiogroup" aria-labelledby="maker-kind" onKeyDown={radioKeys} className={`${choiceGroup} md:inline-flex`}>
        {KINDS.map((k) => (
          <button key={k.kind} type="button" role="radio" aria-checked={d.kind === k.kind} onClick={() => kind(k.kind)} className={`${choiceOption(d.kind === k.kind)} md:px-4`}>
            <ChoiceDot on={d.kind === k.kind} />{t(k.label)}
          </button>
        ))}
      </div>

      {d.kind === 'color' && (
        <>
          <h3 id="maker-colour" className="mb-2 mt-4 text-sm font-semibold">{t('Colour')}</h3>
          <ColourPick id="maker-colour" label={t('the banner')} value={a} onPick={(hex) => set({ colors: [hex] })} />
        </>
      )}

      {d.kind === 'gradient' && (
        <>
          <h3 id="maker-from" className="mb-2 mt-4 text-sm font-semibold">{t('From', { context: 'gradient' })}</h3>
          <ColourPick id="maker-from" label={t('where the gradient starts')} value={a} onPick={(hex) => set({ colors: [hex, b] })} />
          <h3 id="maker-to" className="mb-2 mt-3 text-sm font-semibold">{t('To', { context: 'gradient' })}</h3>
          <ColourPick id="maker-to" label={t('where the gradient ends')} value={b} onPick={(hex) => set({ colors: [a, hex] })} />
          <h3 id="maker-angle" className="mb-2 mt-4 text-sm font-semibold">{t('Angle')}</h3>
          <div className="flex flex-wrap items-center gap-3">
            <input type="range" min={0} max={359} step={1} value={angle} aria-labelledby="maker-angle" aria-valuetext={t('{{count}} degrees', { count: angle })}
              onChange={(e) => set({ angle: Number(e.target.value) })} className="w-40 accent-[rgb(var(--accent))]" />
            <span className="w-14 text-center text-sm tabular-nums">{t('{{count}}°', { count: angle })}</span>
            <div role="group" aria-label={t('Angle steps')} className="flex gap-1">
              {ANGLE_STEPS.map((step) => (
                <button key={step} type="button" aria-pressed={angle === step} aria-label={t('{{count}} degrees', { count: step })} onClick={() => set({ angle: step })}
                  className={`flex h-11 w-11 items-center justify-center rounded-9 border md:h-8 md:w-8 ${angle === step ? 'border-accent bg-accent-soft text-accent-ink' : 'border-edge hover:bg-hover'}`}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: `rotate(${step}deg)` }}><path d="M12 19V5M6 11l6-6 6 6" /></svg>
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      {d.kind === 'pattern' && (
        <>
          <h3 id="maker-pattern" className="mb-2 mt-4 text-sm font-semibold">{t('Pattern')}</h3>
          <div role="radiogroup" aria-labelledby="maker-pattern" onKeyDown={radioKeys} className="flex flex-wrap gap-3">
            {BANNER_PATTERNS.map((p) => (
              <button key={p} type="button" role="radio" aria-checked={d.pattern === p} onClick={() => set({ pattern: p })}
                className={`flex flex-col items-center gap-1.5 rounded-12 border p-1.5 text-[13px] font-medium ${d.pattern === p ? 'border-accent shadow-[0_0_0_1px_rgb(var(--accent))]' : 'border-edge hover:bg-hover'}`}>
                <MadeBanner design={{ kind: 'pattern', colors: [a, b], pattern: p, scale: 1 }} noText className="h-11 w-[76px] rounded-9" />
                {t(PATTERN_NAMES[p])}
              </button>
            ))}
          </div>
          <h3 id="maker-ground" className="mb-2 mt-4 text-sm font-semibold">{t('Ground')}</h3>
          <ColourPick id="maker-ground" label={t('the ground')} value={a} onPick={(hex) => set({ colors: [hex, b] })} />
          <h3 id="maker-ink" className="mb-2 mt-3 text-sm font-semibold">{t('Lines and dots')}</h3>
          <ColourPick id="maker-ink" label={t('the lines and dots')} value={b} onPick={(hex) => set({ colors: [a, hex] })} />
          {/* The scale on a slider, not three fixed sizes */}
          <label htmlFor="maker-scale" className="mb-2 mt-4 block text-sm font-semibold">{t('Size')}</label>
          <div className="flex items-center gap-3 text-[13px] text-muted">
            <span>{t('Small', { context: 'pattern' })}</span>
            <input id="maker-scale" type="range" min={1} max={3} step={0.25} value={d.scale ?? 2} onChange={(e) => set({ scale: Number(e.target.value) })} className="w-44 accent-[rgb(var(--accent))]" />
            <span>{t('Large', { context: 'pattern' })}</span>
          </div>
        </>
      )}

      {/* One line of text (board 21.1): drawn as text, read by the filters and a screen reader, never in a picture */}
      <label htmlFor="maker-text" className={`${labelClass} mt-4`}>{t('A line of text (optional)')}</label>
      <input id="maker-text" className={inputClass} maxLength={BANNER_TEXT_MAX} value={d.text ?? ''} onChange={(e) => set({ text: e.target.value })} placeholder={t('Up to {{count}} characters', { count: BANNER_TEXT_MAX })} />
      <p className="mt-1.5 text-[13px] leading-normal text-muted">{t('Centred over the banner as text, in the theme’s own lettering: read by screen readers and by the filters, and left out where the banner is shown too small to read it.')}</p>

      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={`${secondaryButton} ${reachPillEdged} h-9 px-3.5 text-[13px]`} onClick={onCancel}>{t('Cancel')}</button>
        <button type="button" disabled={busy} onClick={() => void save()} className={`${primaryButton} ${reachPill} h-9 px-4 text-[13px]`}>{t('Save banner')}</button>
      </div>
    </div>
  )
  return wide
    ? <div className="mt-5 space-y-5">{preview(d)}{maker}</div>
    : <div className="mt-5 flex flex-col gap-6 md:flex-row md:items-start">{maker}<div className="min-w-0 flex-1">{preview(d)}</div></div>
}
