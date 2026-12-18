import { Fragment, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Accents, fixesAccent, isDarkTheme, type Accent } from '@slandr/shared'
import { ACCENT_COLORS } from '../../lib/brand'
import { useResolvedTheme } from '../../lib/appearance'
import { useThemePick } from '../../lib/themePick'
import { ThemeDrawing, builtInLook, fileLook, useCardFonts, type Look } from '../account/ThemeDrawing'
import { Card } from './Card'
import { Switch } from '../ui/Switch'

// The card holds twelve themes in all (four rows of three): the three built in, your own theme file if you have one,
// and as many of the instance's as fit; past that it sends you to Appearance for the rest.
const CARD_THEMES = 12
const tick = (size: number) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>

type Item = { key: string; label: string; note: string; look: Look; on: boolean; pick: () => void }
// The built-in themes' names stay as they are in every language, as ownThemeName (lib/serverThemes) keeps them
const BUILT_IN_NAMES = { light: 'Light', dark: 'Dark', midnight: 'Midnight' } // i18n-english: theme names

function Swatch({ i }: { i: Item }) {
  return (
    <button role="radio" aria-checked={i.on} aria-label={i.label} title={i.note} onClick={i.pick}
      className={`glow relative min-w-0 rounded-xl border-2 p-1 text-left ${i.on ? 'border-accent' : 'border-transparent hover:bg-hover'}`}>
      <ThemeDrawing look={i.look} h={48} />
      {i.on && <span className="absolute right-0 top-0 flex h-5 w-5 -translate-y-1/3 translate-x-1/3 items-center justify-center rounded-full bg-accent text-on-accent">{tick(12)}</span>}
      <span className={`mt-1 block truncate px-0.5 text-[13px] ${i.on ? 'font-bold' : 'font-medium'}`}>{i.label}</span>
    </button>
  )
}

/**
 * Themes (0.9.13): every theme you can wear here as a small drawing you
 * press, three to a row (Light, Dark, Midnight; then your own theme file and
 * the ones an Admin installed, under their heading), and the nine accents as
 * a row under them (five and four on a phone). A press puts it on and saves
 * it, as Appearance does. System is not here: an account following its
 * device says so beside the title, with the theme it's wearing marked;
 * pressing a drawing chooses that theme outright, and Appearance has the way
 * back to following the device, with the rest ("All of Appearance").
 *
 * A theme that fixes its own accent (all six accent tokens: every premium
 * theme does) rightly ignores the accent you pick, so a press on one changed
 * nothing on screen and nothing said why. Under such a theme the card says
 * so in one line and carries Appearance's switch, "Use my accent with
 * <theme>": on, the accents are live at once. A theme that leaves the accent
 * to you, or sets only part of it, shows neither.
 */
export function ThemesCard() {
  const { t } = useTranslation()
  const pick = useThemePick()
  // Each drawing's "Aa" in its theme's heading face (0.9.18, part ten; asks 16)
  useCardFonts(pick.offered.map((o) => o.theme))
  const resolved = useResolvedTheme()
  const a = pick.appearance
  const accent = a.accent
  const custom = a.theme === 'custom'
  const system = a.theme === 'system'
  const items: Item[] = [
    { key: 'light', label: BUILT_IN_NAMES.light, note: t('Warm paper, dark text'), look: builtInLook('light', accent), on: a.theme === 'light' || (system && resolved === 'light'), pick: () => void pick.choose({ theme: 'light' }) },
    { key: 'dark', label: BUILT_IN_NAMES.dark, note: t('Low-glare charcoal'), look: builtInLook('dark', accent), on: a.theme === 'dark' || (system && resolved === 'dark'), pick: () => void pick.choose({ theme: 'dark' }) },
    { key: 'midnight', label: BUILT_IN_NAMES.midnight, note: t('True black, vibrant accents'), look: builtInLook('midnight', accent), on: a.theme === 'midnight' || (system && resolved === 'midnight'), pick: () => void pick.choose({ theme: 'midnight' }) },
  ]
  const own: Item | null = pick.ownFile ? { key: 'own', label: pick.ownFile.name, note: t('Your theme file'), look: fileLook(pick.ownFile, accent, a.accentOverTheme), on: custom, pick: () => void pick.choose({ theme: 'custom' }) } : null
  const installed: Item[] = pick.offered.slice(0, CARD_THEMES - 3 - (pick.ownFile ? 1 : 0)).map((o) => ({ key: o.id, label: o.theme.name, note: pick.noteFor(o) || pick.from, look: fileLook(o.theme, accent, a.accentOverTheme), on: pick.wearing(o), pick: () => void pick.wear(o.id, o.theme) }))
  const worn = [...items, ...(own ? [own] : []), ...installed].find((i) => i.on)
  const dark = isDarkTheme(resolved)
  // The theme file on (yours or the instance's) when it fixes its accent; `mine` is "Use my accent with …"
  const fixed = custom && a.custom && fixesAccent(a.custom) ? a.custom : null
  const mine = a.accentOverTheme
  const past = pick.offered.length - installed.length
  const groups: { heading: ReactNode; items: Item[] }[] = [
    { heading: null, items: [...items, ...(own ? [own] : [])] },
    ...(installed.length ? [{ heading: pick.from, items: installed }] : []),
  ]
  return (
    <Card id="themes" title={t('Themes')} aside={system ? t('Following your device') : worn?.label ?? (custom ? a.custom?.name : undefined)}
      more={{ to: '/settings/appearance', label: past > 0 ? t('All {{count}} themes', { count: pick.offered.length + 3 }) : t('All of Appearance') }}>
      {pick.error && <p role="alert" className="border-t border-line px-4 py-2 text-sm text-danger md:px-5">{pick.error}</p>}
      <div role="radiogroup" aria-label={t('Theme')} className="grid grid-cols-3 gap-x-1 gap-y-1.5 border-t border-line px-2.5 py-3 md:px-3.5">
        {groups.map((g, n) => (
          <Fragment key={n}>
            {g.heading && <p className="col-span-full px-1.5 pt-1.5 text-xs font-semibold text-muted">{g.heading}</p>}
            {g.items.map((i) => <Swatch key={i.key} i={i} />)}
          </Fragment>
        ))}
      </div>
      <div className="border-t border-line px-4 py-3 md:px-5">
        <div className="mb-1.5 flex items-baseline justify-between"><h3 className="text-[13px] font-semibold">{t('Accent')}</h3><span className="text-[13px] text-muted">{t(ACCENT_COLORS[accent].name)}</span></div>
        <div role="group" aria-label={t('Accent')} aria-describedby={fixed && !mine ? 'home-accent-why' : undefined} className="-mx-1 grid grid-cols-5 gap-y-1 md:grid-cols-9">
          {Accents.map((id: Accent) => {
            const on = accent === id
            return (
              <button key={id} aria-pressed={on} aria-label={t(ACCENT_COLORS[id].name)} title={t(ACCENT_COLORS[id].name)} onClick={() => void pick.choose({ accent: id })} className="flex h-11 items-center justify-center md:h-10">
                {/* On Dark and Midnight the disc wears its own accent on the theme on screen, so it is the color a button will be (as Appearance draws them) */}
                {dark
                  ? <span data-theme={resolved} data-accent={id} className="flex h-7 w-7 items-center justify-center rounded-pill bg-accent text-on-accent" style={{ boxShadow: on ? '0 0 0 2px rgb(var(--surface)), 0 0 0 4px rgb(var(--ink))' : 'none' }}>{on && tick(14)}</span>
                  : <span className="flex h-7 w-7 items-center justify-center rounded-pill text-white" style={{ background: ACCENT_COLORS[id].light, boxShadow: on ? '0 0 0 2px rgb(var(--surface)), 0 0 0 4px rgb(var(--ink))' : 'none' }}>{on && tick(14)}</span>}
              </button>
            )
          })}
        </div>
        {fixed && (
          <div className="mt-2 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div id="home-accent-over-theme" className="text-[13px] font-semibold">{t('Use my accent with {{theme}}', { theme: fixed.name })}</div>
              <p id="home-accent-why" className="text-[13px] leading-snug text-muted">{mine ? t('Its buttons and links take {{accent}}.', { accent: t(ACCENT_COLORS[accent].name) }) : t('{{theme}} comes with its own accent.', { theme: fixed.name })}</p>
            </div>
            <Switch small labelledBy="home-accent-over-theme" on={mine} onChange={(accentOverTheme) => void pick.choose({ accentOverTheme })} />
          </div>
        )}
      </div>
    </Card>
  )
}
